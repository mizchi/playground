// pdp を Cloudflare に立てる (cf CLI の設定)。
// Worker が入口 (認証、元ファイルの受け取り、cron) で、Durable Object が 1 つのコンテナ (pdp) を起こして渡す。
// データは R2 の Iceberg (Basin Catalog)。コンテナはリポジトリの Dockerfile から作る (context/ と pipelines/ を焼き込む)。
//
// アカウントやカタログの値は setup.sh が settings.json に書く (秘密は書かない)。
// settings.json がなくても `cf build` は通る (仮の値になる)。
import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, defineContainer, exports, triggers } from "cf/config";

type Settings = {
  accountId?: string;
  bucket?: string;
  catalogUri?: string;
  warehouse?: string;
  domain?: string; // 例: pdp.example.com (Cloudflare にあるゾーン)。なければ workers.dev の URL
};
const file = new URL("./settings.json", import.meta.url);
const s: Settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
const bucket = s.bucket ?? "pdp";

const pdp = defineContainer({
  name: "pdp",
  schedulingPolicy: "durable-object",
  images: {
    // ビルドの文脈はこの実験のディレクトリ (.dockerignore もそこにある)
    pdp: { dockerfile: "../../Dockerfile", buildContext: "../.." },
  },
});

export default defineConfig({
  ...(s.accountId ? { accountId: s.accountId } : {}),
  worker: {
    name: "pdp",
    compatibilityDate: "2026-12-01",
    entrypoint: "./src/index.ts",
    workersDev: !s.domain,
    ...(s.domain ? { domains: [s.domain] } : {}),
    observability: { enabled: true },
    // 毎日 03:17 (JST) に取り込む
    triggers: [triggers.scheduled({ schedule: "17 18 * * *" })],
    env: {
      PDP: bindings.durableObject({ worker: "pdp", exportName: "PdpContainer" }),
      // 入口の Bearer トークン (MCP クライアントと元ファイルのアップロード)
      MCP_TOKEN: bindings.secret(),
      // ここから下の PDP_* は、そのままコンテナの環境変数になる (src/index.ts の containerEnv)
      PDP_BACKEND: bindings.text("basin"),
      PDP_BASIN_CATALOG_URI: bindings.text(s.catalogUri ?? "https://catalog.cloudflarestorage.com/<account_id>/pdp"),
      PDP_BASIN_WAREHOUSE: bindings.text(s.warehouse ?? "<account_id>_pdp"),
      PDP_R2_ACCOUNT_ID: bindings.text(s.accountId ?? "<account_id>"),
      PDP_RAW: bindings.text(`r2://${bucket}`),
      // Basin Catalog と R2 の API トークン、その S3 API の鍵 (トークンの id と、値の SHA-256)
      PDP_BASIN_TOKEN: bindings.secret(),
      PDP_R2_ACCESS_KEY: bindings.secret(),
      PDP_R2_SECRET_KEY: bindings.secret(),
    },
    exports: {
      PdpContainer: exports.durableObject({ storage: "sqlite", container: pdp }),
    },
  },
  containers: [pdp],
});
