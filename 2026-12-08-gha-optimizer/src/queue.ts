// The coordinator of a queue plan: hands out the suite's files one at a time, in a fixed order
// (longest first by the history), to whichever lane asks first. It logs every request with its
// time, so the run's timeline can be rebuilt. A real one would be a small service keyed by the
// workflow run; here it listens on the loopback interface for one emulated run.
//
//   POST .../left?job=t1   -> files not yet handed out (a job asks before its setup)
//   POST .../ready {job, lane}
//   POST .../claim {job, lane}   -> {file} or {file: null} when the queue is empty
//   POST .../done {job, lane, file, ms, laneMs, ok}   -> {last: true, total, failed} once every file has a result
//
// The coordinator holds no GitHub credentials: the lane that gets `last` posts the suite's result
// as a commit status with the workflow's own token (runner/queue-run.mjs), so the result does not
// wait for jobs that the cloud picks up late.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface QueueEvent {
  /** ms from the run's start */
  t: number;
  kind: 'left' | 'ready' | 'claim' | 'done' | 'last';
  job: string;
  lane?: number;
  file?: string | null;
  left?: number;
  ms?: number;
  laneMs?: number;
  ok?: boolean;
}

export interface Coordinator {
  url: string;
  events: QueueEvent[];
  /** set the run's start (performance.now()), from which event times count */
  start(t0: number): void;
  close(): Promise<void>;
}

export async function startCoordinator(order: string[], latencyMs = 0): Promise<Coordinator> {
  const files = [...order];
  const events: QueueEvent[] = [];
  const done = new Map<string, boolean>();
  let t0 = performance.now();
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const u = new URL(req.url ?? '/', 'http://x');
      const b = body ? JSON.parse(body) : {};
      const t = performance.now() - t0;
      let out: unknown = {};
      if (u.pathname.endsWith('/left')) {
        out = files.length;
        events.push({ t, kind: 'left', job: u.searchParams.get('job') ?? '?', left: files.length });
      } else if (u.pathname.endsWith('/ready')) {
        events.push({ t, kind: 'ready', job: b.job, lane: b.lane });
      } else if (u.pathname.endsWith('/claim')) {
        const file = files.shift() ?? null;
        out = { file };
        events.push({ t, kind: 'claim', job: b.job, lane: b.lane, file });
      } else if (u.pathname.endsWith('/done')) {
        events.push({ t, kind: 'done', job: b.job, lane: b.lane, file: b.file, ms: b.ms, laneMs: b.laneMs, ok: b.ok });
        const first = !done.has(b.file);
        if (first) done.set(b.file, !!b.ok);
        if (first && done.size === order.length) {
          const failed = [...done.values()].filter((ok) => !ok).length;
          out = { last: true, total: order.length, failed };
          events.push({ t, kind: 'last', job: b.job, lane: b.lane, ok: failed === 0 });
        }
      } else {
        res.statusCode = 404;
      }
      setTimeout(() => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(out));
      }, latencyMs);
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
