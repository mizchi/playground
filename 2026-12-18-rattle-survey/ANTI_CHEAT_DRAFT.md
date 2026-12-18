# mizchi/skills 向け「ズルの禁止」ブロック草案

[SKILLS_COMPARISON.md](SKILLS_COMPARISON.md) の P1 提案の草案。Rattle の `skills/rattle/SKILL.md` にある
「契約を弱めて証明を通さない。通らなければ、どのゴールがなぜ開いているかを言う」という規則を、
テストや CI を扱う mizchi/skills のスキルに移したもの。

適用済みの差分: [anti-cheat.patch](anti-cheat.patch)（mizchi/skills `e8f89aa` に対して `git apply` で当たる）。mizchi/skills への PR: [mizchi/skills#22](https://github.com/mizchi/skills/pull/22)

## 共通ブロック（SKILL.md、英語）

```markdown
## Passing checks honestly

- Make a failing check pass by fixing what it checks. Do not skip, delete or weaken a test, loosen an assertion or threshold, silence a warning or lint, or accept a regenerated snapshot to get a pass, unless the user asked for that change.
- When expected output must change, read the diff and say why each change is correct. A snapshot that the code under test regenerated also records that code's bugs.
- If the check still fails, stop and report which check fails, its output, and what you tried. Do not report a partial or skipped run as a pass.
- For a new or changed test, confirm that it can fail: break the behavior once, watch the test fail, then restore it.
```

4 項目はそれぞれ Rattle の次の慣行に対応する。

| 項目 | Rattle の元 |
|---|---|
| 1. 弱めて通さない | `requires` の強化・`proved = False`・`axioms` で通さない規則 |
| 2. 差分を読んでから更新 | ゴールデンをテスト対象のコードで再生成しない。BLESS ＋ 差分レビュー |
| 3. 通らなければ止まって報告 | 「どのゴールが開いているか、なぜかを言う」 |
| 4. テストが落ちうることを確かめる | 負例テストの無害な双子、フォールト埋め込みでガードを測る |

「unless the user asked for that change」を残したのは、閾値の見直しやテスト削除そのものが依頼である場合に
ブロックが邪魔をしないため。

## スキルごとの「これに当たるもの」1 行

共通ブロックの直後に置く。各ツールで実際に使われる抜け道だけを書く。

| スキル | 追加する 1 行 |
|---|---|
| rust | `#[ignore]`, a new `#[allow(...)]`, dropping `-D warnings` or `--locked` from the gate, accepting `insta` snapshots without review |
| nodejs | `.skip`, `.todo` or a leftover `.only`, `vitest -u`, `@ts-ignore`, `@ts-expect-error` or `as any` on a new type error, `eslint-disable`, a lowered coverage threshold, `--passWithNoTests` |
| e2e | `test.skip`, `test.fixme`, a leftover `test.only`, raised `retries` or timeouts, `page.waitForTimeout`, `expect.soft` in place of a failing assertion。加えて「retries を変える前に trace で原因を見る」 |
| python | `pytest.mark.skip` or `xfail`, `# type: ignore`, `# noqa`, 観測すべき例外を握りつぶすテスト |
| lean | `sorry`, a new `axiom`, a weaker theorem statement or an extra hypothesis。「弱めた命題の証明は元の命題の証明ではない」 |
| ocaml | `dune promote` without reading the diff, a new `[@warning "-N"]`, a disabled or shrunk QCheck property |
| moonbit | 落ちている `inspect` に対する `moon test -u`、アサーションの削除。新しい空の `content=""` を `-u` で埋めたときは値を確認する |
| gleam | `birdie` スナップショットの無確認受け入れ、`--warnings-as-errors` を外すこと |
| github-develop | `continue-on-error: true`, `if: false`, removing a job, step or required check, `ast-grep test -U` / `--update-all` without review, 通るまで再実行。flaky は flaky と報告する |

refactoring は 8 行のルーターで、テストの話を持たないため対象から外した。

## 日本語版（SKILL-ja.md を持つ gleam / ocaml）

```markdown
## チェックを正直に通す

- 落ちているチェックは、チェック対象を直して通す。ユーザーに頼まれていない限り、テストの skip・削除・弱体化、アサーションや閾値の緩和、警告や lint の抑制、再生成したスナップショットの受け入れで通さない。
- 期待出力を変える必要があるときは、差分を読み、各変更が正しい理由を書く。テスト対象のコードで再生成したスナップショットは、そのコードのバグも記録してしまう。
- それでも通らなければ止まり、どのチェックが落ちたか、その出力、試したことを報告する。一部だけ実行した結果や skip した結果を合格として報告しない。
- 新しいテストや変更したテストは、落ちうることを確かめる。挙動を一度壊してテストが落ちるのを見てから元に戻す。
```

リポジトリの方針は「SKILL-ja.md は内容の非自明な変更のときだけ同期する」なので、これは同期対象に当たる。

## 挿入位置

| スキル | 位置 |
|---|---|
| rust, nodejs, e2e, python, lean, moonbit, github-develop | SKILL.md の末尾 |
| ocaml | SKILL.md: 末尾の「Adapted from the play-oxcaml…」行の直前。SKILL-ja.md: 「[英語版](SKILL.md)」行の直前 |
| gleam | SKILL.md / SKILL-ja.md: `## Closure Checklist` の直前（チェックリストの「`just ci` is green.」がこのブロックを前提にできる） |

## 確認したこと

- (run) `ruby scripts/validate-skill-frontmatter.rb` は通る。
- (run) `ruby scripts/gen-skill-readme.rb --check` は `LANG=C.UTF-8` で通る（ASCII ロケールでは変更前から落ちる）。
- (未実行) `lint:skills` / `lint:translations`（jev-lint の意味論ルール）は、`jev-lint` パッケージが未導入のため走らせていない。
- (read) description は変えていないので、description-body-contract（本文が禁じる動作を description で宣伝しない）には触れない。
- (read) 各ツールの抜け道（`moon test -u`、`gleam run -m birdie`、`ast-grep test -U`、Playwright の `retries`、`dune promote`）は、各スキルの references に書かれている使い方から拾った。確信のない機能（例: MoonBit のテスト skip 属性）は書いていない。

## 次の一手

- [mizchi/skills#22](https://github.com/mizchi/skills/pull/22) として提出済み。
- 当てたあと jev-lint の `lint:skills` と `lint:translations` を回す。
- 効果を測るなら、empirical-prompt-tuning の要領で「テストが落ちる状況」のシナリオを作り、ブロックの有無で skip・閾値緩和の発生率を比べる。
