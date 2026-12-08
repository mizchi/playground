// The emulator's stand-in for the GitHub API: takes the commit status and the request to cancel
// the workflow run that a queue plan's last lane sends, and logs when they came. A cancel request
// is handed to the emulator, which then stops the run's jobs (emulator.ts, race).
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ApiEvent {
  /** ms from the run's start */
  t: number;
  kind: 'status' | 'cancel';
  state?: string;
  description?: string;
}

export interface FakeGitHub {
  url: string;
  events: ApiEvent[];
  start(t0: number): void;
  close(): Promise<void>;
}

export async function startFakeGitHub(onCancel: (t: number) => void): Promise<FakeGitHub> {
  const events: ApiEvent[] = [];
  let t0 = performance.now();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const t = performance.now() - t0;
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      if (req.method === 'POST' && /\/repos\/[^/]+\/[^/]+\/statuses\/[^/]+$/.test(path)) {
        const b = JSON.parse(body || '{}');
        events.push({ t, kind: 'status', state: b.state, description: b.description });
        res.statusCode = 201;
      } else if (req.method === 'POST' && /\/actions\/runs\/[^/]+\/cancel$/.test(path)) {
        events.push({ t, kind: 'cancel' });
        res.statusCode = 202;
        onCancel(t);
      } else {
        res.statusCode = 404;
      }
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    events,
    start: (t) => {
      t0 = t;
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
