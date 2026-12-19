# このリポジトリでの作業

Tiny Rattle は、Rattle (anthropics/rattle) の作り方を小さな言語 Tiny で真似たサンプルプロジェクトです。Tiny は Rust にも TypeScript にも似ていない小さな言語なので、Tiny のコードやテストを書く前に skill を読んでください。

| 書くもの | 読むもの |
|---|---|
| Tiny のプログラム、テストケース (`.tiny`)、エラーコード、埋め込む故障 | [skills/tiny/SKILL.md](skills/tiny/SKILL.md) |
| フロントエンドや最適化の TypeScript | [README.md](README.md) の「構成」と「何を信頼しているか」、参照実装なら [reference/README.md](reference/README.md) |

ビルドはありません。Node.js 22.18 以上で `npm ci` の後、`npm run check` が 1 分以内に終わります。変更の後は毎回走らせてください。
