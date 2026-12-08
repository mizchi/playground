/**
 * pdp の入口になる Worker。
 *
 *   POST/GET/DELETE /mcp   MCP (streamable HTTP)。コンテナの pdp にそのまま渡す
 *   PUT /inbox/<name>      元ファイル (CSV など) を送る。コンテナが検査して、通れば R2 の inbox/ に置く。
 *                          通らなければ 422 と理由が返る (iOS のショートカットなどで、送った場で分かる)
 *   POST /ingest           取り込みを今すぐ走らせる (?reprocess=1 で古いパイプラインの分も)
 *   GET /healthz           Worker が動いているか (認証なし、中身は返さない)
 *   cron                   毎日、取り込みを走らせる
 *
 * /healthz 以外は Authorization: Bearer <MCP_TOKEN> が要る。
 * Worker は State (R2 と Basin Catalog) に触らない。読み書きはすべてコンテナの pdp がやる。
 * 開発中は PDP_ORIGIN (例: http://127.0.0.1:8765) を .dev.vars に書くと、コンテナの代わりに手元の
 * `pdp mcp --http` に渡す。
 */
import { Container, getContainer } from "@cloudflare/containers";

export interface Env {
  PDP: DurableObjectNamespace<PdpContainer>;
  MCP_TOKEN: string;
  PDP_BASIN_CATALOG_URI: string;
  PDP_BASIN_WAREHOUSE: string;
  PDP_BASIN_TOKEN: string;
  PDP_R2_ACCOUNT_ID: string;
  PDP_R2_ACCESS_KEY: string;
  PDP_R2_SECRET_KEY: string;
  PDP_RAW_BUCKET?: string;
  PDP_ORIGIN?: string;
}

/** コンテナの中で `pdp mcp --http 0.0.0.0:8080 --allow-ingest` が動く (../Dockerfile)。 */
export class PdpContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "15m"; // 使われなければ止まる。次のリクエストで起きる (数秒かかる)
  enableInternet = true; // Basin Catalog と R2 に出る

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    this.envVars = {
      PDP_BACKEND: "basin",
      PDP_BASIN_CATALOG_URI: env.PDP_BASIN_CATALOG_URI,
      PDP_BASIN_WAREHOUSE: env.PDP_BASIN_WAREHOUSE,
      PDP_BASIN_TOKEN: env.PDP_BASIN_TOKEN,
      PDP_R2_ACCOUNT_ID: env.PDP_R2_ACCOUNT_ID,
      PDP_R2_ACCESS_KEY: env.PDP_R2_ACCESS_KEY,
      PDP_R2_SECRET_KEY: env.PDP_R2_SECRET_KEY,
      PDP_RAW: `r2://${env.PDP_RAW_BUCKET ?? "pdp"}`,
    };
  }
}

const INBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(csv|json|jsonl)$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** 長さが違っても、中身の比較にかかる時間が変わらないようにする。 */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all(
    [a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))),
  );
  return crypto.subtle.timingSafeEqual(x, y);
}

async function authorized(request: Request, env: Env): Promise<boolean> {
  if (!env.MCP_TOKEN) return false; // 設定し忘れたら全部断る
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return token !== "" && (await sameSecret(token, env.MCP_TOKEN));
}

/** pdp (コンテナか、開発中は PDP_ORIGIN) にリクエストを渡す。認証ヘッダは渡さない。 */
async function toPdp(request: Request, env: Env, path: string): Promise<Response> {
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
  return getContainer(env.PDP).fetch(new Request(new URL(path, "http://pdp"), init));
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
