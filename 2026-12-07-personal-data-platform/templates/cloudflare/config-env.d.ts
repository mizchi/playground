// cloudflare.config.ts は Node で読まれる。Worker の型 (.cloudflare/types) と同じ設定で型を見るので、
// config が使う Node の API だけをここで宣言する (@types/node は Worker の型とぶつかる)。
declare module "node:fs" {
  export function existsSync(path: URL): boolean;
  export function readFileSync(path: URL, encoding: "utf8"): string;
}
interface ImportMeta {
  readonly url: string;
}
