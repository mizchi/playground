// A plan as a GitHub Actions workflow: one job per runner, each checks out the repository,
// installs the dependencies (with the npm cache in actions/cache) and runs its test files.
// The same file runs on GitHub (runs-on picks the runner type) and in actrun (the emulator
// pins each job to the runner's cores). Each job prints one UNIT line per test file.
import type { CloudModel, Plan } from './model.ts';
import { runnerOf } from './model.ts';

const quote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

export function workflowYaml(plan: Plan, cloud: CloudModel): string {
  const jobs = plan.jobs.map((j) => {
    runnerOf(cloud, j.runner);
    const args = (j.shard ? `--shard=${j.shard.index}/${j.shard.count}` : j.files.map(quote).join(' ')) + (j.workers ? ` --maxWorkers=${j.workers}` : '');
    return `  ${j.id}:
    runs-on: ${j.runner}
    env:
      npm_config_cache: .npm-cache
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/cache@v4
        with:
          path: .npm-cache
          key: npm-v1
      - run: npm ci --no-audit --no-fund
      - run: |
          npx vitest run ${args} --reporter=json --outputFile=vitest.json || status=$?
          node -e "for (const f of require('./vitest.json').testResults) console.log('UNIT', f.name, f.endTime - f.startTime, f.status)"
          exit \${status:-0}
`;
  });
  return `# plan ${plan.name}\nname: ${JSON.stringify(plan.name)}\non: [push, workflow_dispatch]\njobs:\n${jobs.join('')}`;
}

/** The step of a job that runs the tests (the 5th), for reading its log in the run record. */
export const TEST_STEP = 5;
