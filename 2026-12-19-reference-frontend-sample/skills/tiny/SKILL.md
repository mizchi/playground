---
name: tiny
description: Write Tiny programs and their tests (.tiny cases, verdict cases, variants), add a finding code, or plant a fault in Tiny Rattle. Use for any change to tests/, spec/findings.ts or tools/faults/.
---

# Tiny とそのテストを書く

言語の規則は [RULES.md](../../RULES.md)、エラーコードは [ERRORS.md](../../ERRORS.md) にあります。このページは、そこに書いていない作業の手順と、してはいけないことを書きます。

## ループ

1. 1 ファイルを試すときは `node bin/tiny.ts check FILE` を使う。終了コードは 0 受理、1 拒否 (プログラムの誤り)、2 コマンドの誤り、3 判定なし (上限・undecided・バグ)。
2. 判定が知りたいだけなら `--json` を付ける。エラーのコードとフィールドが出る。
3. 両方のフロントエンドで試すときは `--front reference` も付けて走らせる。MIR を見るなら `mir`、実行するなら `run`。最適化は `--opt`。
4. 変更を終えたら `npm run check` が 0 で終わることを確かめる。故障の表に関わる変更なら `npm run faults` も走らせる。

## テストケースを足す

- 動くプログラムは `tests/programs/<分類>/NAME.tiny` に置く。1 行目に `//= 出力… returns N` を書く。期待値は、プログラムを読んで自分で計算して書く。
- 判定のケースは `tests/verdicts/<分類>/NAME.tiny` に置く。`//= ` 行に参照実装の判定 (`valid` / `invalid: コード` / `undecided: 理由` / `no_fuel: 上限`) を、`//~ ` 行に compiler の判定 (`limit: 上限` も取る) を書く。
- 壊した変種は `tests/variants.ts` の `VARIANTS` に足す。必ず無害な双子と組にする。双子は同じ場所を、意味を変えずに書き換えたもの。
- `//=`・`//~`・`//!` 以外の `//x` 行は、テストが「読まれない行」として落とす。

## エラーコードを足す

1. `spec/findings.ts` の `FINDINGS` に宣言を足す。コードは kebab-case で、一度出したら改名しない。`advice` は、それだけで意味が通る命令文 1 つにする。
2. 両方のフロントエンドが同じ場合に同じコードを出すようにする。compiler だけが検査するものは `phase: 'compiler'` にし、`reference/README.md` の「検査しないこと」にも書く。
3. `node tools/codes.ts --write` で ERRORS.md を作り直す。手で編集しない。
4. そのコードを期待する判定のケースを足す。どのケースも期待しないコードがあると `npm test` が落ちる。

## 故障を埋める

`tools/faults/faults.ts` に、ファイル・置換元・置換先を足す。置換元はファイルにちょうど 1 回現れる文字列にする。`npm run faults -- --write` で `tools/faults/expected.tsv` を書き直したら、差分を読み、行ごとに「なぜその検査が見つけるのか (見つけないのか)」を説明できることを確かめる。「誰も見つけない」行は、無害だと論じるか、見つけるテストを足す。

## してはいけないこと

頼まれない限り、次のことをして検査を通さない。通らないなら、何が通らないかをそのまま報告する。

- テストされている側の出力を写して `//=` 行や `expected.tsv` を作り直すこと。それではバグごと記録してしまう。
- ケースを消すこと、`run.ts` の約束 (「compiler が受理するものを参照実装は `invalid` と言わない」など) を弱めること。
- 参照実装の誤りを直さずに、`//! fault:` と「既知の誤り」に足して済ませること。足すのは、直さないと決めたときだけにする。
- `spec/` を緩めて通すこと。`spec/` は信頼する部分で、テストではなく読むことで守っている。
