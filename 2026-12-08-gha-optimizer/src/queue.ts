// The coordinator of a queue plan: hands out the suite's files one at a time, in a fixed order
// (longest first by the history), to whichever lane asks first. It logs every request with its
// time, so the run's timeline can be rebuilt. A real one would be a small service keyed by the
// workflow run; here it listens on the loopback interface for one emulated run.
//
//   POST .../left?job=t1   -> files a new job could still take (a job asks before its setup)
//   POST .../ready {job, lane}
//   POST .../claim {job, lane}   -> {file}, {file: null} when nothing is left, {file: null, wait: true}: ask again
//   POST .../done {job, lane, file, ms, laneMs, ok}   -> {last: true, total, failed} once every file has a result
//   POST .../beat {job}   (with a lease)
//   POST .../reported {job}   the lane that posted the commit status says so
//   POST .../result   -> {total, results, failed, reported}: for the watchdog workflow
//
// The coordinator holds no GitHub credentials: the lane that gets `last` posts the suite's result
// as a commit status with the workflow's own token (runner/queue-run.mjs), so the result does not
// wait for jobs that the cloud picks up late.
//
// With a lease (leaseMs), a job that has not been heard from (beat, claim or done) for leaseMs
// loses the files it holds: they go back to the front of the queue. A lane that finds the queue
// empty while files are still out waits (its claim is parked) and takes the first that comes
// back; when every file has a result, the waiting lanes are told that nothing is left. A job that
// asks `left` while files are out and no lane is waiting counts them, so that someone is there to
// take them if they come back. The first result of a file counts; a later one (from a job that
// lost its lease but was alive) is logged as a duplicate.
//
// Under a lease, the waiting lanes are let go only once the lane that brought the last result
// says it posted the status (`reported`). If it does not within reportMs (it was lost on the way),
// the first waiting lane gets {file: null, report: {total, failed}} and posts the status instead;
// with no lane waiting, `left` counts 1, so that a job that starts later does. A run that ends
// without a status is left to the watchdog workflow, which asks `result`.
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { leaseTickMs, parkMs, reportMs as defaultReportMs } from './model.ts';

export interface QueueEvent {
  /** ms from the run's start; a claim's is when it was answered */
  t: number;
  kind: 'left' | 'ready' | 'claim' | 'done' | 'last' | 'beat' | 'expire' | 'reported' | 'handoff' | 'result';
  job: string;
  lane?: number;
  file?: string | null;
  left?: number;
  ms?: number;
  laneMs?: number;
  ok?: boolean;
  /** claim: when it was asked, if it was parked */
  asked?: number;
  /** claim: answered "ask again" */
  wait?: boolean;
  /** done: a file that already had a result */
  dup?: boolean;
}

export interface CoordinatorOptions {
  latencyMs?: number;
  /** 0 or unset: no lease, a lane that finds the queue empty ends */
  leaseMs?: number;
  /** the plan posts a commit status (under a lease, the waiting lanes wait for it to be posted) */
  report?: boolean;
  /** how long the lane that hands in the last result has to say it posted the status (default reportMs) */
  reportMs?: number;
  /** called for every logged event (the emulator injects failures from it) */
  onEvent?: (e: QueueEvent) => void;
}

export interface Coordinator {
  url: string;
  events: QueueEvent[];
  /** set the run's start (performance.now()), from which event times count */
  start(t0: number): void;
  close(): Promise<void>;
}

export async function startCoordinator(order: string[], opts: CoordinatorOptions = {}): Promise<Coordinator> {
  const { latencyMs = 0, leaseMs = 0, report = false, reportMs = defaultReportMs, onEvent } = opts;
  const files = [...order];
  const events: QueueEvent[] = [];
  const done = new Map<string, boolean>();
  /** files out on a lane, with who has them */
  const held = new Map<string, { job: string; lane: number }>();
  const heard = new Map<string, number>();
  const parked: { job: string; lane: number; asked: number; res: ServerResponse; timer: NodeJS.Timeout }[] = [];
  /** who is to post the commit status, since when, and whether it said it did */
  let reporter: { job: string; lane: number; at: number } | undefined;
  let reported = false;
  const failedCount = () => [...done.values()].filter((ok) => !ok).length;
  const complete = () => done.size === order.length;
  /** every file has a result and the status is still to be posted (only waited for under a lease) */
  const unreported = () => !!leaseMs && report && complete() && !reported;
  const overdue = (t: number) => unreported() && !!reporter && t - reporter.at > reportMs;
  let t0 = performance.now();
  const now = () => performance.now() - t0;
  const log = (e: QueueEvent) => {
    events.push(e);
    onEvent?.(e);
  };
  const reply = (res: ServerResponse, out: unknown) =>
    setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    }, latencyMs);
  const outstanding = () => [...held.keys()].filter((f) => !done.has(f)).length;
  const give = (job: string, lane: number, asked: number, res: ServerResponse) => {
    const file = files.shift()!;
    held.set(file, { job, lane });
    const t = now();
    log({ t, kind: 'claim', job, lane, file, ...(t - asked > 1 ? { asked } : {}) });
    reply(res, { file });
  };
  // the parked lanes: hand them files that came back, or the status when its lane is overdue, or
  // let them go when every file has a result and the status is posted
  const serveParked = () => {
    while (parked.length && files.length) {
      const p = parked.shift()!;
      clearTimeout(p.timer);
      give(p.job, p.lane, p.asked, p.res);
    }
    if (overdue(now()) && parked.length) {
      const p = parked.shift()!;
      clearTimeout(p.timer);
      const t = now();
      log({ t, kind: 'handoff', job: p.job, lane: p.lane, file: null, asked: p.asked });
      reporter = { job: p.job, lane: p.lane, at: t };
      reply(p.res, { file: null, report: { total: order.length, failed: failedCount() } });
    }
    if (outstanding() === 0 && files.length === 0 && !unreported())
      for (const p of parked.splice(0)) {
        clearTimeout(p.timer);
        log({ t: now(), kind: 'claim', job: p.job, lane: p.lane, file: null, asked: p.asked });
        reply(p.res, { file: null });
      }
  };
  const tick = leaseMs
    ? setInterval(() => {
        const t = now();
        for (const [file, h] of [...held]) {
          if (done.has(file) || t - (heard.get(h.job) ?? 0) <= leaseMs) continue;
          held.delete(file);
          files.unshift(file);
          log({ t, kind: 'expire', job: h.job, lane: h.lane, file });
        }
        serveParked();
      }, leaseTickMs)
    : undefined;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const b = body ? JSON.parse(body) : {};
      const t = now();
      const job: string = b.job ?? u.searchParams.get('job') ?? '?';
      heard.set(job, t);
      if (u.pathname.endsWith('/left')) {
        // with a lease, files out count while no lane waits to take them if they come back, and so
        // does an overdue status
        const left = files.length + (leaseMs && parked.length === 0 ? outstanding() + (overdue(t) ? 1 : 0) : 0);
        log({ t, kind: 'left', job, left });
        reply(res, left);
      } else if (u.pathname.endsWith('/ready')) {
        log({ t, kind: 'ready', job, lane: b.lane });
        reply(res, {});
      } else if (u.pathname.endsWith('/beat')) {
        log({ t, kind: 'beat', job });
        reply(res, {});
      } else if (u.pathname.endsWith('/reported')) {
        reported = true;
        log({ t, kind: 'reported', job, lane: b.lane });
        reply(res, {});
        serveParked();
      } else if (u.pathname.endsWith('/result')) {
        log({ t, kind: 'result', job });
        reply(res, { total: order.length, results: done.size, failed: failedCount(), reported });
      } else if (u.pathname.endsWith('/claim')) {
        if (files.length) give(job, b.lane, t, res);
        else if (overdue(t)) {
          log({ t, kind: 'handoff', job, lane: b.lane, file: null });
          reporter = { job, lane: b.lane, at: t };
          reply(res, { file: null, report: { total: order.length, failed: failedCount() } });
        } else if (leaseMs && (outstanding() > 0 || unreported())) {
          const timer = setTimeout(() => {
            const i = parked.findIndex((p) => p.res === res);
            if (i < 0) return;
            parked.splice(i, 1);
            log({ t: now(), kind: 'claim', job, lane: b.lane, file: null, asked: t, wait: true });
            reply(res, { file: null, wait: true });
          }, parkMs);
          parked.push({ job, lane: b.lane, asked: t, res, timer });
        } else {
          log({ t, kind: 'claim', job, lane: b.lane, file: null });
          reply(res, { file: null });
        }
      } else if (u.pathname.endsWith('/done')) {
        const first = !done.has(b.file);
        log({ t, kind: 'done', job, lane: b.lane, file: b.file, ms: b.ms, laneMs: b.laneMs, ok: b.ok, ...(first ? {} : { dup: true }) });
        let out: unknown = {};
        if (first) {
          done.set(b.file, !!b.ok);
          // a file that came back but is done after all need not run again
          const i = files.indexOf(b.file);
          if (i >= 0) files.splice(i, 1);
        }
        if (held.get(b.file)?.job === job) held.delete(b.file);
        if (first && done.size === order.length) {
          const failed = failedCount();
          out = { last: true, total: order.length, failed };
          reporter = { job, lane: b.lane, at: t };
          log({ t, kind: 'last', job, lane: b.lane, ok: failed === 0 });
        }
        reply(res, out);
        serveParked();
      } else {
        res.statusCode = 404;
        reply(res, {});
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    events,
    start: (t) => {
      t0 = t;
      heard.clear();
    },
    close: () => {
      clearInterval(tick);
      for (const p of parked.splice(0)) {
        clearTimeout(p.timer);
        p.res.end('{}');
      }
      return new Promise((r) => server.close(() => r()));
    },
  };
}
