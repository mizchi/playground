// The emulator's stand-in for the GitHub API: takes the commit status and the request to cancel
// the workflow run that a queue plan's last lane sends, and logs when they came. A cancel request
// is handed to the emulator, which then stops the run's jobs (emulator.ts, race). It lists the
// commit's statuses for the watchdog workflow, and logs who posted each one (by the token).
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ApiEvent {
  /** ms from the run's start */
  t: number;
  kind: 'status' | 'cancel' | 'list';
  state?: string;
  description?: string;
  /** the token's name: the workflow's own (a lane) or the watchdog's */
  by?: string;
}

export interface FakeGitHub {
  url: string;
  events: ApiEvent[];
  start(t0: number): void;
  close(): Promise<void>;
}

export async function startFakeGitHub(onCancel: (t: number) => void): Promise<FakeGitHub> {
  const events: ApiEvent[] = [];
  const statuses: { context: string; state: string; description: string; created_at: string }[] = [];
  let t0 = performance.now();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const t = performance.now() - t0;
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      const by = (req.headers.authorization ?? '').replace(/^Bearer /, '');
      if (req.method === 'POST' && /\/repos\/[^/]+\/[^/]+\/statuses\/[^/]+$/.test(path)) {
        const b = JSON.parse(body || '{}');
        events.push({ t, kind: 'status', state: b.state, description: b.description, by });
        statuses.unshift({ context: b.context, state: b.state, description: b.description, created_at: new Date().toISOString() });
        res.statusCode = 201;
      } else if (req.method === 'GET' && /\/commits\/[^/]+\/statuses$/.test(path)) {
        events.push({ t, kind: 'list', by });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(statuses));
        return;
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
