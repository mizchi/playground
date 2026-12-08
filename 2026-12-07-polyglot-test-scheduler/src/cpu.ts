// CPU accounting from /proc (Linux), to learn how many cores a busy worker of
// a suite really uses (its CPU weight w).
//
// The planner used to assume a batch with k workers keeps k cores busy for its
// whole life. That is wrong in two separate ways, and they must be learned
// separately because only one of them depends on the shape:
//
//   - how many workers are busy: at the start only the runner itself works,
//     near the end LPT_k leaves workers without files. The planner already
//     knows this from its own estimate: the batch's busy worker-time is
//     O + sum(d) out of k * T. Run alone, vitest at k=3 used 2.9 cores on
//     average and go at k=4 used 2.5, not 3 and 4.
//   - how many cores a busy worker uses: a Playwright worker also drives a
//     browser renderer (w > 1), an agentic E2E worker mostly waits for the
//     model API (w < 1). This is w, and it does not depend on k.
//
// For a batch that ran for T ms:
//
//   w = CPU / (r * busy)
//
//   CPU   CPU time of the batch's process tree, exact: the runner is started
//         under a shell that, after the runner exits, reads its own cutime and
//         cstime, which include every descendant that was waited for (forks
//         that lived 100ms included). Plus the batch's share of the CPU of the
//         shared services it used (the browser's renderers work for it).
//   busy  busy worker-time as observed: the runner's overhead (T minus LPT_k of
//         the reported unit times) plus the sum of the reported unit times.
//   r     the batch's progress rate under the planner's processor-sharing
//         model, mean of min(1, C / demand(t)), where demand(t) adds up the
//         cores the live batches *wanted*. Wanted cores are measured here:
//         (cpu + run-queue wait) / T, from /proc/<pid>/task/<tid>/schedstat
//         (the ratio cpu / (cpu + wait) of the sampled threads, applied to
//         the exact CPU). Under contention every observed time is stretched
//         by 1 / r; r * busy is the busy time the batch would have had alone.
//   (the executor computes r and w once all batches have finished)
//
// Plain CPU / (k * T) would be wrong exactly when it matters: on a saturated
// machine the CPU a batch gets says nothing about how much it wanted. The
// run-queue wait does (8 busy loops on 4 cores: cpu 3.97 cores, cpu + wait
// 7.98 cores).
//
// A worker blocked on the disk is neither on a CPU nor waiting for one, so it
// looks like a worker that waits for an API: w < 1. That is right for the
// agentic suite and wrong for a cold page cache (the first run after a boot
// reads node_modules, the Python and Go toolchains and Chromium from disk). The
// machine's I/O pressure (PSI, /proc/pressure/io, "some": time during which at
// least one task was stalled on I/O) tells them apart, and the executor does
// not learn from a batch that ran while the machine was stalled on the disk.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';

export const procAvailable = existsSync('/proc/self/schedstat') && existsSync('/proc/self/stat');

export const CLK_TCK = (() => {
  try {
    return Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100;
  } catch {
    return 100;
  }
})();
const ticksToMs = (t: number) => (t * 1000) / CLK_TCK;

/** Fields of /proc/<pid>/stat after the command name, which may contain spaces and parentheses. */
export function statFields(line: string): string[] {
  return line.slice(line.lastIndexOf(')') + 2).trim().split(/\s+/);
}
// statFields(...)[i] is field i + 3 of proc(5): ppid = 4, utime = 14, stime = 15, cutime = 16, cstime = 17
const PPID = 1;
const UTIME = 11;

/** utime + stime + cutime + cstime of one process, in ms. */
export function cpuMsOfStat(line: string): number {
  const f = statFields(line);
  return ticksToMs(Number(f[UTIME]) + Number(f[UTIME + 1]) + Number(f[UTIME + 2]) + Number(f[UTIME + 3]));
}

/**
 * Wrap argv so that the CPU time of its whole process tree lands in statFile
 * when it exits. The exit code is passed through.
 */
export function wrapForCpu(argv: string[], statFile: string): string[] {
  return ['/bin/sh', '-c', '"$@"; rc=$?; cat /proc/$$/stat > "$0"; exit $rc', statFile, ...argv];
}

export function readWrappedCpuMs(statFile: string): number | undefined {
  try {
    return cpuMsOfStat(readFileSync(statFile, 'utf8'));
  } catch {
    return undefined;
  }
}

interface ProcRow {
  ppid: number;
  cpuMs: number;
}

function procTable(): Map<number, ProcRow> {
  const rows = new Map<number, ProcRow>();
  for (const name of readdirSync('/proc')) {
    if (name.charCodeAt(0) < 48 || name.charCodeAt(0) > 57) continue;
    try {
      const line = readFileSync(`/proc/${name}/stat`, 'utf8');
      const f = statFields(line);
      rows.set(Number(name), { ppid: Number(f[PPID]), cpuMs: cpuMsOfStat(line) });
    } catch {
      // the process exited between readdir and read
    }
  }
  return rows;
}

function treeOf(root: number, table: Map<number, ProcRow>): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, r] of table) children.set(r.ppid, [...(children.get(r.ppid) ?? []), pid]);
  const out: number[] = [];
  const stack = table.has(root) ? [root] : [];
  while (stack.length) {
    const p = stack.pop()!;
    out.push(p);
    stack.push(...(children.get(p) ?? []));
  }
  return out;
}

/** SIGKILL a process and everything below it (the wrapper shell alone would leave the runner behind). */
export function killTree(root: number) {
  const pids = procAvailable ? treeOf(root, procTable()) : [root];
  for (const p of pids.reverse()) {
    try {
      process.kill(p, 'SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** Total time, in ms, during which some task was stalled on I/O since boot (PSI), or undefined without PSI. */
export function ioStallMs(): number | undefined {
  try {
    const m = /^some .*total=(\d+)/m.exec(readFileSync('/proc/pressure/io', 'utf8'));
    return m ? Number(m[1]) / 1000 : undefined;
  } catch {
    return undefined;
  }
}

function machineTicks(): { busy: number; total: number } {
  const f = readFileSync('/proc/stat', 'utf8').split('\n', 1)[0].trim().split(/\s+/).slice(1).map(Number);
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0); // user nice system idle iowait irq softirq steal
  return { busy: total - f[3] - f[4], total };
}

export interface BatchCpu {
  /** CPU of the batch's own tree, exact (from the wrapper), if it could be read. */
  cpuMs?: number;
  /** CPU of shared services attributed to this batch (split by worker count among the batches using them). */
  serviceCpuMs: number;
  /** Sampled thread time on a CPU and waiting for one. Short-lived threads are partly missed; only the ratio is used. */
  sampledCpuMs: number;
  sampledWaitMs: number;
  /** sampledCpu / (sampledCpu + sampledWait), or undefined if too little was sampled to say */
  share?: number;
  /** average cores the batch wanted over its life: (cpu + service cpu) / (T * share) */
  demandCores?: number;
  /** time during the batch's life when the machine was stalled on I/O (PSI some, machine-wide), if PSI is available */
  ioStallMs?: number;
  /** cores per busy worker (set by the executor once the run is over: it needs the runner's report and every batch's demand) */
  weight?: number;
}

export interface CpuSample {
  t: number;
  /** cores busy on the whole machine */
  busyCores: number;
  /** per live batch: cores wanted (on a CPU or waiting for one) */
  demand: Record<string, number>;
  /** share of the interval when the machine was stalled on I/O (PSI some), if available */
  ioStall?: number;
}

interface TrackedBatch {
  root: number;
  services: string[];
  workers: number;
  threads: Map<string, [number, number]>;
  cpuNs: number;
  waitNs: number;
  serviceCpuMs: number;
  io0?: number;
}

const MIN_SAMPLED_MS = 100;

export class CpuSampler {
  readonly samples: CpuSample[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private batches = new Map<string, TrackedBatch>();
  private services = new Map<string, { root: number; lastMs?: number }>();
  private lastMachine?: { busy: number; total: number };
  private lastIo?: number;
  private lastT = 0;
  private cpus = availableParallelism();
  /** wall time spent reading /proc, to check the sampler stays cheap */
  overheadMs = 0;
  ticks = 0;

  private now: () => number;
  private intervalMs: number;

  constructor(now: () => number, intervalMs = 200) {
    this.now = now;
    this.intervalMs = intervalMs;
  }

  start() {
    this.lastMachine = machineTicks();
    this.lastIo = ioStallMs();
    this.lastT = this.now();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  addService(name: string, pid: number) {
    this.services.set(name, { root: pid });
  }

  addBatch(id: string, pid: number, services: string[], workers: number) {
    this.tick();
    this.batches.set(id, { root: pid, services, workers, threads: new Map(), cpuNs: 0, waitNs: 0, serviceCpuMs: 0, io0: ioStallMs() });
  }

  /** Call when the batch's root process has exited. */
  finishBatch(id: string, wallMs: number, cpuMs: number | undefined): BatchCpu {
    this.tick();
    const b = this.batches.get(id)!;
    this.batches.delete(id);
    const sampledCpuMs = b.cpuNs / 1e6;
    const sampledWaitMs = b.waitNs / 1e6;
    const share = sampledCpuMs + sampledWaitMs >= MIN_SAMPLED_MS ? sampledCpuMs / (sampledCpuMs + sampledWaitMs) : undefined;
    // too little sampled to measure a share means the batch hardly wanted a CPU: it did not wait either
    const demandCores = cpuMs !== undefined && wallMs > 0 ? (cpuMs + b.serviceCpuMs) / (wallMs * (share ?? 1)) : undefined;
    const io1 = ioStallMs();
    const ioStall = b.io0 !== undefined && io1 !== undefined ? io1 - b.io0 : undefined;
    return { cpuMs, serviceCpuMs: b.serviceCpuMs, sampledCpuMs, sampledWaitMs, share, demandCores, ioStallMs: ioStall };
  }

  tick() {
    const t0 = performance.now();
    const t = this.now();
    const dt = t - this.lastT;
    const table = procTable();
    const demand: Record<string, number> = {};

    for (const [id, b] of this.batches) {
      let dCpu = 0;
      let dWait = 0;
      for (const pid of treeOf(b.root, table)) {
        let tids: string[];
        try {
          tids = readdirSync(`/proc/${pid}/task`);
        } catch {
          continue;
        }
        for (const tid of tids) {
          try {
            const [cpu, wait] = readFileSync(`/proc/${pid}/task/${tid}/schedstat`, 'utf8').split(' ').map(Number);
            const key = `${pid}/${tid}`;
            const [pc, pw] = b.threads.get(key) ?? [0, 0];
            dCpu += Math.max(0, cpu - pc);
            dWait += Math.max(0, wait - pw);
            b.threads.set(key, [cpu, wait]);
          } catch {
            // thread exited
          }
        }
      }
      b.cpuNs += dCpu;
      b.waitNs += dWait;
      if (dt > 0) demand[id] = (dCpu + dWait) / 1e6 / dt;
    }

    for (const [name, s] of this.services) {
      const ms = treeOf(s.root, table).reduce((a, p) => a + table.get(p)!.cpuMs, 0);
      const delta = s.lastMs === undefined ? 0 : Math.max(0, ms - s.lastMs);
      s.lastMs = ms;
      const users = [...this.batches.values()].filter((b) => b.services.includes(name));
      const workers = users.reduce((a, b) => a + b.workers, 0);
      for (const b of users) b.serviceCpuMs += (delta * b.workers) / workers;
    }

    const m = machineTicks();
    const io = ioStallMs();
    if (this.lastMachine && m.total > this.lastMachine.total && dt > 0) {
      const busyCores = ((m.busy - this.lastMachine.busy) / (m.total - this.lastMachine.total)) * this.cpus;
      const ioStall = io !== undefined && this.lastIo !== undefined ? Math.min(1, (io - this.lastIo) / dt) : undefined;
      this.samples.push({ t, busyCores, demand, ...(ioStall !== undefined ? { ioStall } : {}) });
    }
    this.lastMachine = m;
    this.lastIo = io;
    this.lastT = t;
    this.overheadMs += performance.now() - t0;
    this.ticks++;
  }
}
