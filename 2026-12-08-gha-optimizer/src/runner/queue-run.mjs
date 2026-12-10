// Run test files from a shared queue: one vitest instance per lane (worker), each lane takes the
// next file from the coordinator when it is free, so a job that starts late or runs slow simply
// takes fewer files. vitest runs one test run at a time per instance, so the lanes are separate
// instances (each with one worker) in this process.
//
//   QUEUE_URL=http://host:port QUEUE_JOB=t1 node queue-run.mjs [--workers K]
//
// Prints one line per file: UNIT <path> <ms in vitest> <status> <ms in the lane>, like the static jobs.
//
// The lane whose result completes the suite (the coordinator answers `last`) reports it, so that the
// result does not wait for the jobs the cloud picks up late:
//   QUEUE_STATUS_URL  POST a commit status there (context "tests (queue)") with QUEUE_TOKEN
//   QUEUE_CANCEL_URL  then POST there to cancel the rest of the workflow run (jobs still queued)
//
// Under a lease (QUEUE_BEAT_MS), the process beats every QUEUE_BEAT_MS so that the coordinator
// keeps its files; a lane whose claim comes back with `wait` (files are out that may come back)
// asks again. A claim may come back with `report` instead: the lane that had the last result did
// not say it posted the status, so this one posts it. A lane that fails to post the status exits
// with an error, so that the run fails and the watchdog workflow runs.
// Plain JavaScript (no build step): the emulator copies it into the repository under test.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createVitest } from 'vitest/node';

const { values } = parseArgs({ options: { workers: { type: 'string', default: '1' } } });
const url = process.env.QUEUE_URL;
const job = process.env.QUEUE_JOB ?? 'job';
if (!url) throw new Error('QUEUE_URL is not set');

async function post(path, body) {
  const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

let failed = false;
let reportFailed = false;
const beat = Number(process.env.QUEUE_BEAT_MS ?? 0);
if (beat > 0) setInterval(() => post('/beat', { job }).catch(() => {}), beat).unref();

async function report({ total, failed: n }, lane) {
  const auth = { authorization: `Bearer ${process.env.QUEUE_TOKEN ?? ''}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
  if (process.env.QUEUE_STATUS_URL) {
    const body = { state: n ? 'failure' : 'success', context: 'tests (queue)', description: `${total} files, ${n} failed` };
    const r = await fetch(process.env.QUEUE_STATUS_URL, { method: 'POST', headers: auth, body: JSON.stringify(body) }).catch((e) => ({ ok: false, status: String(e) }));
    console.log('STATUS', body.state, r.status);
    if (!r.ok) {
      reportFailed = true;
      return;
    }
    await post('/reported', { job, lane });
  }
  if (process.env.QUEUE_CANCEL_URL) {
    const r = await fetch(process.env.QUEUE_CANCEL_URL, { method: 'POST', headers: auth });
    console.log('CANCEL', r.status);
  }
}
async function lane(i) {
  const vitest = await createVitest('test', { watch: false, maxWorkers: 1, reporters: [] });
  const project = vitest.getRootProject();
  await post('/ready', { job, lane: i });
  for (;;) {
    const { file, wait, report: duty } = await post('/claim', { job, lane: i });
    if (wait) continue;
    if (duty) {
      await report(duty, i);
      continue;
    }
    if (!file) break;
    const path = resolve(file);
    const t0 = performance.now();
    const result = await vitest.runTestSpecifications([project.createSpecification(path)]);
    const laneMs = performance.now() - t0;
    // the result lists every module the instance has run so far
    const m = result.testModules.find((x) => x.moduleId === path);
    const state = m ? m.state() : 'missing';
    const ms = m ? m.diagnostic().duration : 0;
    const ok = state === 'passed' && result.unhandledErrors.length === 0;
    if (!ok) failed = true;
    console.log('UNIT', file, Math.round(ms), ok ? 'passed' : state, Math.round(laneMs));
    const answer = await post('/done', { job, lane: i, file, ms, laneMs, ok });
    if (answer.last) await report(answer, i);
  }
  await vitest.close();
}

await Promise.all(Array.from({ length: Number(values.workers) }, (_, i) => lane(i)));
process.exit(failed || reportFailed ? 1 : 0);
