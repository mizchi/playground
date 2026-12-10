// The e2e tests' fixture: with PTS_COVERAGE_DIR set, each test's JS coverage (V8, from Chromium)
// goes to a file there, with the test it belongs to, in the shape NODE_V8_COVERAGE writes.
import { test as base } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export const test = base.extend<{ coverage: void }>({
  coverage: [
    async ({ page }, use, info) => {
      const dir = process.env.PTS_COVERAGE_DIR;
      if (dir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await use();
      if (!dir) return;
      const result = await page.coverage.stopJSCoverage();
      mkdirSync(dir, { recursive: true });
      const file = relative(process.cwd(), info.file);
      writeFileSync(
        join(dir, `${info.testId}.json`),
        JSON.stringify({ test: { file, name: info.titlePath.slice(1), ms: info.duration }, result: result.map(({ source: _, ...s }) => s) }),
      );
    },
    { auto: true },
  ],
});
export { expect } from '@playwright/test';
