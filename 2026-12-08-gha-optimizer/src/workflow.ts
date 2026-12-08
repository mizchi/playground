// A plan as a GitHub Actions workflow: one job per runner, each checks out the repository,
// installs the dependencies (with the npm cache in actions/cache) and runs its test files.
// The same file runs on GitHub (runs-on picks the runner type) and in actrun (the emulator
// pins each job to the runner's cores). Each job prints one UNIT line per test file.
//
// A queue job asks the coordinator first whether any file is left; if none is, it skips the
// setup and ends (a late runner costs its queue wait, not a setup). Otherwise its lanes take files
// from the coordinator until it is empty (runner/queue-run.mjs, committed as .github/queue-run.mjs).
// On GitHub the coordinator is a service the runners can reach: QUEUE_URL is a repository
// variable, and the run's id keeps runs apart.
//
// With plan.report = status (or cancel), the lane that finishes the last file posts the suite's
// result as a commit status "tests (queue)" with the job's token (and then cancels the run's other
// jobs). Make that status the required check, not the jobs' own checks.
import type { CloudModel, Plan } from './model.ts';
import { beatMs, runnerOf } from './model.ts';

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

export interface EmulationOptions {
  /** the coordinator's URL, written into the workflow (on GitHub: a repository variable) */
  queueUrl?: string;
  /** per job, a sleep after the local setup that stands for the cloud's setup (only in the emulation) */
  setupMs?: Record<string, number>;
  /** the GitHub API's base URL (the emulator's stand-in) */
  githubApi?: string;
}

/** the step ids the emulator reads */
export const STEP = { queue: 'queue', setup: 'emulated-setup', test: 'test' };

export function workflowYaml(plan: Plan, cloud: CloudModel, emu: EmulationOptions = {}): string {
  const url = emu.queueUrl ?? '${{ vars.QUEUE_URL }}/${{ github.run_id }}-${{ github.run_attempt }}';
  const jobs = plan.jobs.map((j) => {
    runnerOf(cloud, j.runner);
    const when = j.queue ? `\n        if: steps.${STEP.queue}.outputs.left != '0'` : '';
    const sleep = emu.setupMs?.[j.id];
    const emulatedSetup = sleep === undefined ? '' : `
      - id: ${STEP.setup}
        name: the cloud's setup (only in the emulation)${when}
        run: sleep ${(sleep / 1000).toFixed(3)}`;
    const test = j.queue
      ? `node .github/queue-run.mjs --workers ${j.workers ?? '$(nproc)'}`
      : `npx vitest run ${j.shard ? `--shard=${j.shard.index}/${j.shard.count}` : j.files.map(quote).join(' ')}${j.workers ? ` --maxWorkers=${j.workers}` : ''} --reporter=json --outputFile=vitest.json || status=$?
          node -e "for (const f of require('./vitest.json').testResults) console.log('UNIT', f.name, f.endTime - f.startTime, f.status)"
          exit \${status:-0}`;
    const api = emu.githubApi;
    const report = j.queue && plan.report && plan.report !== 'run';
    const reportEnv = !report
      ? ''
      : api
        ? `\n      QUEUE_STATUS_URL: ${api}/repos/fixture/repo/statuses/emulated\n      QUEUE_TOKEN: emulated${plan.report === 'cancel' ? `\n      QUEUE_CANCEL_URL: ${api}/repos/fixture/repo/actions/runs/1/cancel` : ''}`
        : `\n      QUEUE_STATUS_URL: \${{ github.api_url }}/repos/\${{ github.repository }}/statuses/\${{ github.event.pull_request.head.sha || github.sha }}\n      QUEUE_TOKEN: \${{ github.token }}${plan.report === 'cancel' ? '\n      QUEUE_CANCEL_URL: ${{ github.api_url }}/repos/${{ github.repository }}/actions/runs/${{ github.run_id }}/cancel' : ''}`;
    const permissions = report ? `\n    permissions:\n      contents: read\n      statuses: write${plan.report === 'cancel' ? '\n      actions: write' : ''}` : '';
    const lease = j.queue && plan.leaseMs ? `\n      QUEUE_BEAT_MS: ${beatMs(plan.leaseMs)}` : '';
    const env = j.queue ? `\n      QUEUE_URL: ${url}\n      QUEUE_JOB: ${j.id}${lease}${reportEnv}` : '';
    const check = j.queue
      ? `
      - id: ${STEP.queue}
        name: anything left in the queue?
        run: echo "left=$(curl -fsS -X POST "$QUEUE_URL/left?job=$QUEUE_JOB")" >> "$GITHUB_OUTPUT"`
      : '';
    return `  ${j.id}:
    runs-on: ${j.runner}${permissions}
    env:
      npm_config_cache: .npm-cache${env}
    steps:${check}
      - uses: actions/checkout@v4${when}
      - uses: actions/setup-node@v4${when}
        with:
          node-version: 22
      - uses: actions/cache@v4${when}
        with:
          path: .npm-cache
          key: npm-v1
      - run: npm ci --no-audit --no-fund${when}${emulatedSetup}
      - id: ${STEP.test}${when}
        run: |
          ${test}
`;
  });
  return `# plan ${plan.name}\nname: ${JSON.stringify(plan.name)}\non: [push, workflow_dispatch]\njobs:\n${jobs.join('')}`;
}
