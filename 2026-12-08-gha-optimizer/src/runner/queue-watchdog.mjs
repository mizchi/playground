// The watchdog of a queue plan: a separate workflow (on: workflow_run, completed) that runs when
// the plan's run ended without success, and posts the queue's commit status if the run did not.
// It asks the coordinator for the suite's results: every file has one -> success or failure as the
// lanes would have posted; some have none (a runner was lost without a lease) -> failure; the
// coordinator does not answer -> error. So the required check never stays pending.
//
//   QUEUE_RESULT_URL    the coordinator's result endpoint for the run
//   QUEUE_STATUSES_URL  GET: the commit's statuses (to see whether the run posted one)
//   QUEUE_STATUS_URL    POST: the commit status, with QUEUE_TOKEN
//   RUN_STARTED_AT      the run's start: a status from before it is an earlier attempt's
//
// Plain JavaScript (no build step): the emulator copies it into the repository under test.
const env = process.env;
const auth = { authorization: `Bearer ${env.QUEUE_TOKEN ?? ''}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' };
const context = 'tests (queue)';

const listed = await fetch(env.QUEUE_STATUSES_URL, { headers: auth }).then((r) => (r.ok ? r.json() : []));
const since = Date.parse(env.RUN_STARTED_AT ?? '') || 0;
const posted = listed.find((s) => s.context === context && Date.parse(s.created_at) >= since);
if (posted) {
  console.log('WATCHDOG present', posted.state);
  process.exit(0);
}
const result = await fetch(env.QUEUE_RESULT_URL, { method: 'POST' })
  .then((r) => (r.ok ? r.json() : null))
  .catch(() => null);
const body = !result
  ? { state: 'error', description: 'no result: the queue coordinator did not answer' }
  : result.results < result.total
    ? { state: 'failure', description: `${result.results} of ${result.total} files have a result (a runner was lost?)` }
    : { state: result.failed ? 'failure' : 'success', description: `${result.total} files, ${result.failed} failed (posted by the watchdog)` };
const r = await fetch(env.QUEUE_STATUS_URL, { method: 'POST', headers: auth, body: JSON.stringify({ context, ...body }) });
console.log('WATCHDOG', body.state, r.status);
process.exit(r.ok ? 0 : 1);
