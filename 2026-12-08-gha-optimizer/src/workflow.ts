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
import type { CloudModel, Plan } from './model.ts';
import { runnerOf } from './model.ts';

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

export interface EmulationOptions {
  /** the coordinator's URL, written into the workflow (on GitHub: a repository variable) */
  queueUrl?: string;
  /** per job, a sleep after the local setup that stands for the cloud's setup (only in the emulation) */
  setupMs?: Record<string, number>;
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
    const env = j.queue ? `\n      QUEUE_URL: ${url}\n      QUEUE_JOB: ${j.id}` : '';
    const check = j.queue
      ? `
      - id: ${STEP.queue}
        name: anything left in the queue?
        run: echo "left=$(curl -fsS -X POST "$QUEUE_URL/left?job=$QUEUE_JOB")" >> "$GITHUB_OUTPUT"`
      : '';
    return `  ${j.id}:
    runs-on: ${j.runner}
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
