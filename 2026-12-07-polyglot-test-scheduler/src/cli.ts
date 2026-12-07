// pts: polyglot test scheduler.
//
//   node src/cli.ts discover                       list units per suite (cached in .pts/units.json)
//   node src/cli.ts plan  [--strategy S] [--cores N] [--own-browser] [--admit F,F,...]
//   node src/cli.ts run   [--strategy S] [--cores N] [--own-browser] [--admit F,F,...] [--no-learn]
//   node src/cli.ts analyze                        bottleneck report from history
//   node src/cli.ts bench [--reps N]               experiments for the README
//
// S = sequential | parallel | optimized (default optimized)
// --admit: admission caps the optimizer may pick from, as multiples of the core count
//          (default 1,1.5,2,inf). --admit 1 = rigid list scheduling, never oversubscribe.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Adapter } from './adapters.ts';
import { adapterFor } from './adapters.ts';
import { execute } from './executor.ts';
import type { RunResult } from './executor.ts';
import { History } from './history.ts';
import type { Config, Plan, Strategy, Unit } from './model.ts';
import { lowerBound, makeBatches, plan as makePlan } from './planner.ts';
import type { PlanContext } from './planner.ts';
import { chromeTrace, planGantt, runGantt, summarizePlan } from './report.ts';

const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const stateDir = join(root, '.pts');

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    strategy: { type: 'string', default: 'optimized' },
    cores: { type: 'string' },
    config: { type: 'string', default: join(root, 'pts.config.json') },
    'own-browser': { type: 'boolean', default: false },
    'no-learn': { type: 'boolean', default: false },
    reps: { type: 'string', default: '2' },
    admit: { type: 'string', default: '1,1.5,2,inf' },
    quiet: { type: 'boolean', default: false },
  },
});

function findChromium(): string | undefined {
  if (process.env.PTS_CHROMIUM) return process.env.PTS_CHROMIUM;
  const base = '/opt/pw-browsers';
  if (!existsSync(base)) return undefined;
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const d of dirs) {
    const p = join(base, d, 'chrome-linux64', 'chrome');
    if (existsSync(p)) return p;
  }
  return undefined;
}

interface Setup {
  config: Config;
  adapters: Map<string, Adapter>;
  history: History;
  variant: (suite: string) => string;
  ctx: (cfg?: Config) => PlanContext;
  chromium?: string;
}

async function setup(opts: { ownBrowser: boolean; cores?: number }): Promise<Setup> {
  const raw = JSON.parse(readFileSync(flags.config!, 'utf8')) as Config;
  const chromium = findChromium();
  // --own-browser: Playwright workers launch their own Chromium (Playwright's default),
  // so the suite no longer waits for the shared browser service.
  const config: Config = {
    ...raw,
    cores: opts.cores ?? raw.cores,
    services: raw.services.map((s) => (s.kind === 'browser' ? { ...s, executablePath: s.executablePath ?? chromium } : s)),
    suites: raw.suites.map((s) =>
      opts.ownBrowser && s.adapter === 'playwright' ? { ...s, services: (s.services ?? []).filter((n) => n !== 'browser') } : s,
    ),
  };
  const adapters = new Map(config.suites.map((s) => [s.name, adapterFor(s.adapter, root)]));
  const history = new History(join(stateDir, 'history.json'));
  const variant = (suite: string) => {
    const s = config.suites.find((x) => x.name === suite)!;
    return opts.ownBrowser && s.adapter === 'playwright' ? `${suite}|own-browser` : suite;
  };
  const units = await discover(config, adapters, false);
  const ctx = (cfg = config): PlanContext => ({
    config: cfg,
    units,
    est: history.estimates(cfg, variant, (suite) => adapters.get(suite)!.perUnitOverheadPriorMs),
  });
  return { config, adapters, history, variant, ctx, chromium };
}

async function discover(config: Config, adapters: Map<string, Adapter>, refresh: boolean): Promise<Map<string, Unit[]>> {
  const cache = join(stateDir, 'units.json');
  if (!refresh && existsSync(cache)) {
    return new Map(Object.entries(JSON.parse(readFileSync(cache, 'utf8')) as Record<string, Unit[]>));
  }
  const entries = await Promise.all(
    config.suites.map(async (s) => {
      const paths = await adapters.get(s.name)!.discover(join(root, s.cwd));
      return [s.name, paths.map((path) => ({ suite: s.name, path }))] as const;
    }),
  );
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(cache, JSON.stringify(Object.fromEntries(entries), null, 2) + '\n');
  return new Map(entries);
}

const parseAdmit = (v: string) => v.split(',').map((x) => (x.trim() === 'inf' ? Infinity : Number(x)));

async function runOnce(st: Setup, strategy: Strategy, opts: { learn: boolean; quiet: boolean; label?: string; admit?: number[] }) {
  const plan = makePlan(st.ctx(), strategy, { admitFactors: opts.admit ?? parseAdmit(flags.admit!) });
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${strategy}${opts.label ? '-' + opts.label : ''}`;
  const runDir = join(stateDir, 'runs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'plan.json'), JSON.stringify(plan, null, 2));
  const epoch = Date.now();
  const result = await execute({
    root,
    runId,
    runDir,
    config: st.config,
    plan,
    history: st.history,
    adapters: st.adapters,
    variant: st.variant,
    learn: opts.learn,
    env: st.chromium ? { PTS_CHROMIUM: st.chromium } : {},
    log: (l) => opts.quiet || console.error(`  [${((Date.now() - epoch) / 1000).toFixed(1).padStart(5)}s] ${l}`),
  });
  if (opts.learn) st.history.save();
  writeFileSync(join(runDir, 'result.json'), JSON.stringify(result, null, 2));
  writeFileSync(join(runDir, 'trace.json'), JSON.stringify(chromeTrace(result, epoch)));
  for (const b of result.batches) if (b.error) console.error(`!! ${b.batch.id} exit=${b.code}\n${b.error}`);
  return { plan, result, runDir };
}

function analyze(st: Setup): string {
  const ctx = st.ctx();
  const out = ['suite        units  work    per-invocation  per-unit  overhead share  (of core-time at k=1, one batch)'];
  for (const s of st.config.suites) {
    const us = ctx.units.get(s.name) ?? [];
    const ov = st.history.data.overhead[st.variant(s.name)];
    const work = us.reduce((a, u) => a + (st.history.data.units[`${s.name}:${u.path}`]?.ms ?? 0), 0);
    const a = ov?.a ?? NaN;
    const b = ov?.b ?? NaN;
    const over = a + b * us.length;
    out.push(
      `${s.name.padEnd(12)} ${String(us.length).padStart(5)}  ${(work / 1000).toFixed(1).padStart(5)}s  ${(a / 1000).toFixed(2).padStart(13)}s  ${b.toFixed(0).padStart(6)}ms  ${((over / (over + work)) * 100).toFixed(0).padStart(13)}%`,
    );
  }
  const svc = Object.entries(st.history.data.services).map(([n, v]) => `${n} ${v.ms.toFixed(0)}ms`).join(', ');
  out.push(`service startup: ${svc || '(none observed)'}`);
  return out.join('\n');
}

async function main() {
  const cmd = positionals[0] ?? 'plan';
  const cores = flags.cores ? Number(flags.cores) : undefined;
  const strategy = flags.strategy as Strategy;

  if (cmd === 'discover') {
    const raw = JSON.parse(readFileSync(flags.config!, 'utf8')) as Config;
    const adapters = new Map(raw.suites.map((s) => [s.name, adapterFor(s.adapter, root)]));
    const units = await discover(raw, adapters, true);
    for (const [s, us] of units) console.log(`${s.padEnd(12)} ${us.length} units`);
    return;
  }

  const st = await setup({ ownBrowser: flags['own-browser']!, cores });

  if (cmd === 'plan') {
    const p = makePlan(st.ctx(), strategy, { admitFactors: parseAdmit(flags.admit!) });
    console.log(summarizePlan(p));
    console.log(planGantt(p));
    return;
  }

  if (cmd === 'analyze') {
    console.log(analyze(st));
    return;
  }

  if (cmd === 'run') {
    const { plan, result, runDir } = await runOnce(st, strategy, { learn: !flags['no-learn'] && strategy !== 'parallel', quiet: flags.quiet! });
    console.log(summarizePlan(plan));
    console.log(`actual ${(result.wallMs / 1000).toFixed(1)}s (estimated ${(plan.estMakespanMs / 1000).toFixed(1)}s), ok=${result.ok}`);
    console.log(runGantt(result));
    console.log(`trace: ${join(runDir, 'trace.json')}`);
    process.exitCode = result.ok ? 0 : 1;
    return;
  }

  if (cmd === 'bench') {
    await bench(st, Number(flags.reps));
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

/**
 * Experiments:
 *  1. learn: three optimized runs to fill the history (priors -> measurements).
 *  2. strategies: sequential / parallel / optimized (rigid and with admission search), interleaved.
 *  3. drivers: Playwright alone without CPU work, shared browser vs a browser per worker.
 */
async function bench(st: Setup, reps: number) {
  const rows: Record<string, unknown>[] = [];
  const record = (exp: string, label: string, plan: Plan, r: RunResult) => {
    const search = (plan as { search?: unknown }).search;
    rows.push({ exp, label, strategy: r.strategy, wallMs: Math.round(r.wallMs), estMs: Math.round(plan.estMakespanMs), lbMs: Math.round(plan.lowerBound.ms), ok: r.ok, search });
    console.error(`${exp.padEnd(10)} ${label.padEnd(24)} actual ${(r.wallMs / 1000).toFixed(1)}s  est ${(plan.estMakespanMs / 1000).toFixed(1)}s  lb ${(plan.lowerBound.ms / 1000).toFixed(1)}s ok=${r.ok}`);
  };
  console.error('# 1. learning (history starts from priors)');
  for (let i = 0; i < 3; i++) {
    const { plan, result } = await runOnce(st, 'optimized', { learn: true, quiet: true, label: `learn${i}` });
    record('learn', `optimized #${i + 1}`, plan, result);
  }
  console.error('# 2. strategies');
  const gantts: Record<string, string> = {};
  const variants: { label: string; strategy: Strategy; admit?: number[] }[] = [
    { label: 'sequential', strategy: 'sequential' },
    { label: 'parallel', strategy: 'parallel' },
    { label: 'optimized (rigid, admit=C)', strategy: 'optimized', admit: [1] },
    { label: 'optimized (admit searched)', strategy: 'optimized', admit: [1, 1.5, 2, Infinity] },
  ];
  for (let i = 0; i < reps; i++) {
    for (const v of variants) {
      const { plan, result } = await runOnce(st, v.strategy, { learn: false, quiet: true, label: `rep${i}`, admit: v.admit });
      record('strategy', v.label, plan, result);
      gantts[v.label] = `${summarizePlan(plan)}\nactual ${(result.wallMs / 1000).toFixed(1)}s\n${runGantt(result)}`;
    }
  }
  // Drivers: Playwright alone with the CPU work removed (PTS_BURN_SCALE=0), so what is
  // left is runner + driver overhead. Shared browser service vs a browser per worker,
  // for one invocation with 4 workers and for 4 invocations with 1 worker each.
  console.error('# 3. drivers (playwright only, PTS_BURN_SCALE=0)');
  const shapes = [{ m: 1, k: 4 }, { m: 4, k: 1 }];
  for (let i = 0; i < reps + 2; i++) {
    for (const own of [false, true]) {
      for (const shape of shapes) {
        const st2 = await setup({ ownBrowser: own, cores: st.config.cores });
        const only: Config = { ...st2.config, suites: st2.config.suites.filter((s) => s.adapter === 'playwright') };
        const ctx2 = st2.ctx(only);
        const batches = makeBatches(ctx2, only.suites[0], shape);
        const plan: Plan = { strategy: 'optimized', cores: only.cores, admitCores: only.cores, batches, schedule: [], estMakespanMs: 0, lowerBound: lowerBound(ctx2) };
        const label = `${own ? 'browser per worker' : 'shared browser'} ${shape.m}x${shape.k}`;
        const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-driver-${own ? 'own' : 'shared'}-${shape.m}x${shape.k}-${i}`;
        const runDir = join(stateDir, 'runs', runId);
        mkdirSync(runDir, { recursive: true });
        const r = await execute({
          root, runId, runDir, config: only, plan, history: st2.history, adapters: st2.adapters, variant: st2.variant,
          learn: false, env: { ...(st2.chromium ? { PTS_CHROMIUM: st2.chromium } : {}), PTS_BURN_SCALE: '0' }, log: () => {},
        });
        const span = Math.max(...r.batches.map((b) => b.endMs)) - Math.min(...r.batches.map((b) => b.startMs));
        const browser = r.services.find((x) => x.name === 'browser');
        const warmup = i < 2;
        rows.push({ exp: 'driver', label, own, shape, wallMs: Math.round(r.wallMs), batchSpanMs: Math.round(span), browserStartupMs: browser ? Math.round(browser.readyMs - browser.startMs) : null, ok: r.ok, warmup });
        console.error(`driver     ${label.padEnd(26)} wall ${(r.wallMs / 1000).toFixed(2)}s batches ${(span / 1000).toFixed(2)}s${browser ? ` (browser service ${((browser.readyMs - browser.startMs) / 1000).toFixed(2)}s)` : ''} ok=${r.ok}${warmup ? ' (warm-up)' : ''}`);
      }
    }
  }
  const out = join(stateDir, `bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(out, JSON.stringify({ rows, gantts, analysis: analyze(await setup({ ownBrowser: false, cores: st.config.cores })) }, null, 2));
  for (const [s, g] of Object.entries(gantts)) console.log(`\n## ${s}\n${g}`);
  console.log(`\nbench written to ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
