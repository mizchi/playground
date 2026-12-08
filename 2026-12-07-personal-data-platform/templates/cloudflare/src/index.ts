/**
 * pdp の入口になる Worker (cf 版のテンプレート)。
 *
 *   POST/GET/DELETE /mcp   MCP (streamable HTTP)。コンテナの pdp にそのまま渡す
 *   PUT /inbox/<name>      元ファイル (CSV など) を送る。コンテナが検査して、通れば R2 の inbox/ に置く。
 *                          通らなければ 422 と理由が返る
 *   POST /ingest           取り込みを今すぐ走らせる (?reprocess=1 で古いパイプラインの分も)
 *   GET /healthz           Worker が動いているか (認証なし、中身は返さない)
 *   cron                   毎日、取り込みを走らせる
 *
 * /healthz 以外は Authorization: Bearer <MCP_TOKEN> が要る。
 * Worker は State (R2 と Basin Catalog) に触らない。読み書きはすべてコンテナの pdp がやる。
 * 手元で動かすときは PDP_ORIGIN (例: http://127.0.0.1:8765) を .dev.vars に書くと、コンテナの代わりに
 * 手元の `pdp mcp --http` に渡す。
 *
 * コンテナは Durable Object (PdpContainer) が起こす。Durable Object の scheduling (cloudflare.config.ts の
 * schedulingPolicy: "durable-object") と、ctx.container の API を直接使う (@cloudflare/containers は使わない)。
 */
import { DurableObject } from "cloudflare:workers";

const PORT = 8080; // コンテナの中で `pdp mcp --http 0.0.0.0:8080 --allow-ingest` が動く (../../Dockerfile)
const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000; // 使われなければ 15 分で止まる。次のリクエストで起きる
const READY_TIMEOUT_MS = 90 * 1000; // 起きるまで待つ時間 (イメージが 1 GB ある)
const DRAIN_TIMEOUT_MS = 60 * 1000; // イメージを替えるとき、途中のリクエストが終わるのを待つ時間
const SIGTERM = 15;
const INSTANCE = "basic"; // 1/4 vCPU、1 GiB
const INBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(csv|json|jsonl)$/;

/** コンテナに渡す環境変数。PDP_ で始まる設定と秘密をそのまま渡す (手元用の PDP_ORIGIN は除く)。 */
export function containerEnv(env: object): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith("PDP_") && key !== "PDP_ORIGIN" && typeof value === "string") out[key] = value;
  }
  return out;
}

export class PdpContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      // デプロイなどで Durable Object だけが起き直したとき、止まるまでの時間を設定し直す
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
    }
  }

  async fetch(request: Request): Promise<Response> {
    // 同時に来たリクエストは、起動と待ち合わせを 1 つにまとめる
    this.starting ??= this.startAndWait().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container!.getTcpPort(PORT).fetch(forwarded);
  }

  private async startAndWait(): Promise<void> {
    const container = this.ctx.container;
    if (!container) throw new Error("PdpContainer にコンテナがない (cloudflare.config.ts の containers を見る)");
    // デプロイで新しいイメージになっても、動いているコンテナは古いイメージのまま (schedulingPolicy: "durable-object")。
    // 起こしたときのイメージを覚えておき、違えば止めて起こし直す。デプロイで Durable Object は起き直すが、
    // 前の Durable Object が渡したリクエスト (取り込みなど) が、まだコンテナで動いているかもしれない。
    // そこで先に SIGTERM を送る。uvicorn は新しい接続を断り、途中のリクエストを終えてから止まる。
    // DRAIN_TIMEOUT_MS 待っても止まらなければ destroy する (取り込みは 1 ファイルずつのコミットなので、切れても壊れない)
    const image = container.images.pdp;
    if (container.running && (await this.ctx.storage.get<string>("image")) !== image) {
      console.log("pdp のイメージが変わったので、コンテナを起こし直す");
      const stopped = container.monitor().then(
        () => true,
        () => true,
      );
      container.signal(SIGTERM);
      const drained = await Promise.race([stopped, scheduler.wait(DRAIN_TIMEOUT_MS).then(() => false)]);
      if (!drained) {
        console.log(`pdp のコンテナが ${DRAIN_TIMEOUT_MS / 1000} 秒で止まらないので、destroy する`);
        await container.destroy();
        await stopped;
      }
    }
    if (!container.running) {
      await this.ctx.storage.put("image", image);
      container.start({
        image,
        instance: INSTANCE,
        enableInternet: true, // Basin Catalog と R2 に出る
        env: containerEnv(this.env),
      });
      this.ctx.waitUntil(
        container
          .monitor()
          .then(() => console.log("pdp のコンテナが止まった"))
          .catch((error) => console.error("pdp のコンテナが落ちた", error)),
      );
    }
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        const r = await port.fetch("http://container/healthz", { signal: AbortSignal.timeout(2000) });
        await r.body?.cancel();
        if (r.ok) return;
        lastError = new Error(`/healthz が ${r.status}`);
      } catch (error) {
        lastError = error;
      }
      await scheduler.wait(500);
    }
    throw new Error(`pdp のコンテナが ${READY_TIMEOUT_MS / 1000} 秒で起きなかった`, { cause: lastError });
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** 長さが違っても、中身の比較にかかる時間が変わらないようにする。 */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function authorized(request: Request, env: Env): Promise<boolean> {
  if (!env.MCP_TOKEN) return false; // 設定し忘れたら全部断る
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token !== "" && (await sameSecret(token, env.MCP_TOKEN));
}

/** pdp (コンテナか、手元では PDP_ORIGIN) にリクエストを渡す。認証ヘッダは渡さない。 */
async function toPdp(request: Request, env: Env & { PDP_ORIGIN?: string }, path: string): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete("authorization");
  const init: RequestInit = {
    method: request.method,
    headers,
    body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body,
  };
  if (env.PDP_ORIGIN) {
    return fetch(new URL(path, env.PDP_ORIGIN), init);
  }
  return env.PDP.getByName("pdp").fetch(new Request(new URL(path, "http://pdp"), init));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return json({ ok: true });
    if (!(await authorized(request, env))) return json({ error: "unauthorized" }, 401);

    if (url.pathname === "/mcp") {
      return toPdp(request, env, "/mcp");
    }
    if (url.pathname === "/ingest" && request.method === "POST") {
      return toPdp(request, env, "/ingest" + url.search);
    }
    const m = url.pathname.match(/^\/inbox\/([^/]+)$/);
    if (m && request.method === "PUT") {
      const name = decodeURIComponent(m[1]);
      if (!INBOX_NAME.test(name)) return json({ error: "file name must look like money_2026-12.csv" }, 400);
      return toPdp(request, env, `/inbox/${encodeURIComponent(name)}`);
    }
    return json({ error: "not found" }, 404);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      toPdp(new Request("http://pdp/ingest", { method: "POST" }), env, "/ingest").then(async (r) =>
        console.log("ingest", r.status, await r.text()),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
