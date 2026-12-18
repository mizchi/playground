# mizchi/skills と Rattle のプラクティスの比較

[mizchi/skills](https://github.com/mizchi/skills) (commit `e8f89aa`, 2026-12-18) を、[PRACTICES.md](PRACTICES.md) と [PRACTICES-2.md](PRACTICES-2.md) で整理した Rattle のプラクティスと突き合わせた。

- 方法: リポジトリを読み取り専用で浅くクローンし、`AGENTS.md`、`.jev-lint/`、`docs/`、`scripts/`、CI、各スキルを読んだ。パターンの出現数は grep で数えた
- lint・意味レビュー・評価は実行していない (モデル API のキーが要る)
- 数え方: 保守対象のスキルは `_deprecated/`・`_experiments/`・`tools/` を除いた 44 個。パターンは各スキルのフォルダ全体 (`SKILL.md` と `references/`) の `.md` を grep した。正規表現による概数で、取りこぼしもありうる

## 結論

**スキル集の「運用」(検査・鮮度・評価・CI の安全性) は、Rattle と同じ水準か、それ以上にできている。** 特に、外部 API の変化を追う鮮度検査、モデルによる意味的な一貫性 lint、英日の翻訳ずれの検査、fork からの PR で secret を渡さない境界は、Rattle にはない。

一方で、**個々のスキルの「中身」に Rattle の書き方を入れる余地が大きい**。取り入れる価値が高い順に:

1. スキル内のコード片・テンプレート・コマンドを、実物で検査する (Rattle の primer テスト)
2. 「ズルの禁止」と「正直な失敗の仕方」を、テストや CI を扱うスキルに入れる
3. 完了条件・エラー表・「モデルの古い癖」表を、各スキルの標準的な部品にする
4. スキルの長さと形を、決定的なチェックで守る

---

## 1. すでに Rattle と同じ考え方でできていること

| Rattle のプラクティス | mizchi/skills での対応 |
|---|---|
| 「緑」の定義を 1 か所に固定し、落とした理由を書く | CI (`skills.yml`) で frontmatter 検査、README 生成物の鮮度 (`gen-skill-readme.rb --check`)、同梱資源の同期 (`sync-skill-resources.mjs --check`)、lint の replay を回している |
| 生成物の鮮度を検査する | README とバンドルした資源を `--check` で検査している |
| 失敗テストは「正しい理由で」落ちること。無害な双子を置く | jev-lint の規則には、誤検知リスクのフィクスチャ (clean)・見逃しリスクのフィクスチャ (bad)・無関係な対照を必須にしている。「三つの易しい正例・負例や、暗黙の clean では足りない」と `AGENTS.md` に明記し、`pnpm lint:rule-cases` で検査する |
| 閾値を緩めて隠さない | "Do not raise thresholds or add ignore directives to hide a finding; preserve a demonstrated false positive as a labelled calibration case." (`.jev-lint/README.md`) |
| 空振りを成功扱いしない | 対象がなければ `not-applicable` とし、「判定済み」とは報告しない。取得の失敗・証拠不足・未回答は正常終了にしない。古い成功レポートで取得失敗を隠さない (`docs/skill-review-ci.md`, `docs/skill-freshness.md`) |
| 終了コードで「指摘あり」と「判定できなかった」を分ける | 0 = 変更なし / 1 = 候補あり / 3 = 未完了 (`docs/skill-freshness.md`)。Rattle の 0 / 1 / 3 とほぼ同じ構造 |
| 書いている間は見せないテストを用意する | `formal/evals/drift-guard/holdout.yaml`: "kept outside the main eval set so prompt tuning can be checked against unseen maintenance cases" |
| 主張にどう知ったかのタグを付ける | `mizchi-mode`: "label claims as measured, inferred or guess" |
| 高くつく操作の前に確認させる | plan → check の二段構え。plan はモデルへの問い合わせなし |
| 自動で承認しない | 「本文は自動書き換え・自動承認しない」「CI では基準を自動承認しない」 |
| 詳細は references に逃がし、入口は振り分け表にする | `performance`、`skills`、`frontend` などは `\| Task \| Guide \|` の表だけの短い入口 (8〜27 行) で、詳細は `references/` にある |
| ズルをしない (一部) | `mizchi-mode`: "Do not skip the test because it is costly."、"Targets are finished, not approximated … or report exactly why it cannot be." |
| 日付付きの数値 | "At introduction this selects 76 maintained skills" のように、時点を限定して書いている (現在の保守対象は 44 個、英日ペアは 6 組) |

## 2. mizchi/skills の方が進んでいる点

Rattle は単一の言語処理系なので、これらの課題をそもそも持たない。スキル集に固有の強み。

- **上流の鮮度監視** (`skill-freshness`): npm / Hex のメタデータ、GitHub の release、公式文書のダイジェストを比べる。変化があれば、取得した公式の証拠と該当する節を突き合わせる。「モデルの記憶だけで API の正誤を判断させない」。Actions が内蔵する Node のバージョンまで検査する
- **意味的な一貫性 lint** (jev-lint): description と本文の矛盾、同じ条件で衝突する指示、用語の揺れを検査する。cutoff は較正済みで、3 回の平均で判定し、オフラインの replay もできる
- **英日の翻訳ずれの検査**: 文書全体の比較に加えて、frontmatter だけを本文を文脈にして比べ、起動条件のずれを検出する
- **CI の権限境界**: `pull_request_target` を使わず、fork からの PR には secret を渡さない。SKILL 本文は `git show` でデータとして取り出すだけで、実行しない
- **プロンプトの経験的な評価** (`waxa-eval` / `empirical-prompt-tuning` / `task-based-eval`): Self-report、反復をまたぐ ledger、収束の判定、ホールドアウト

---

## 3. 取り入れられそうな点

### P1. スキル内のコード片・テンプレート・コマンドを実物で検査する

**Rattle:** `antt/crates/antt/tests/primer.rs` が、primer に載せたコード片が実際に検査を通るか、引用した出力が実際の出力と一致するか、言及した名前が実在するかをテストしている。

**mizchi/skills の現状:**
- 長いテンプレートを本文に持つスキルがある: `gleam` (652 行。Wisp + Mist の雛形、justfile と CI のテンプレート)、`justfile`、`chezmoi-management`、`rust` のコマンド列
- これらを実行して確かめる仕組みは見当たらない。鮮度検査は上流の変化を検知するが、「書いてあるコードが今も動くか」は見ていない (`docs/skill-review-ci.md` 自身が「意味検査の成功だけで外部 API の鮮度や実行互換性が保証されたとは扱わない」と書いている)
- `gleam/assets/test` と `bazel-build-cache/assets/polyglot/tests` はあるが、CI (`skills.yml`) では走っていない。CI で回しているのは cloudflare のヘルパーと `skills/tests` だけ

**提案:**
- 本文のコードブロックに印を付けて抽出し、実行かコンパイルをする (例: ` ```gleam test` のような印、または `assets/` の実ファイルを本文に埋め込む生成方式)
- 既存の `assets/**/test` を CI に足す。ツールチェーンが重いもの (Gleam、Bazel) は、鮮度検査と同じく日次のジョブに回す
- Rattle と同じく、「本文のコード片が `assets/` の検査済みファイルの抜粋であること」を検査するのが最も安い (`sync-skill-resources.mjs --check` の延長でできる)

### P1. 「ズルの禁止」と「正直な失敗」を、テストや CI を扱うスキルに入れる

**Rattle:** "Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`, `unproved` or `axioms`, unless you were asked to. If a claim can't be proved, say which goal is open and why." さらに「意味のない合格」への警告として、わざと壊して検査が落ちることを確かめさせる。

**mizchi/skills の現状:** テストを弱めたり飛ばしたりして通すことを名指しで禁じているのは、`formal`、`mizchi-mode`、`nodejs` などごく一部。`rust`、`e2e`、`refactoring`、`github-develop` のように、エージェントが「テストを通す」立場になるスキルには見当たらない。ユーザーのグローバルな CLAUDE.md に同じ規則があるのかもしれないが、それはこのリポジトリからは見えない。スキルを他人に配布すると、その規則は付いていかない。

**提案:** テスト・lint・CI・型検査を扱うスキルに、次の 3 行程度の共通ブロックを入れる。

- 通すために、テストの削除・skip・期待値の書き換え・閾値の引き下げ・lint の抑制をしない (頼まれた場合を除く)
- 通せなかったら、何が落ちていて、なぜかを報告して止まる
- 修正が本当に効いているかは、修正を一度戻してテストが落ちることで確かめる

jev-lint の `text/description-body-contract` の隣に、「このブロックがあるか」を決定的なチェックで足すこともできる。

### P2. 完了条件を明記する

**Rattle:** "You are done when `bazel build` exits with 0. `.dev` gives no verdict" のように、速いフィードバック用のコマンドと最終判定を区別している。

**現状:** 「何をもって終わりか」を明記しているスキルは 44 個中 7 個程度。`rust` は検証コマンドを並べているが、「どれが通れば完了か」は書いていない。

**提案:** 作業系のスキル (rust, nodejs, gleam, moonbit, e2e, cloudflare, bazel-build-cache など) に「完了条件」を 1 行置く。速いループ用のコマンドと、最後に必ず走らせるコマンドを分けて書く。

### P2. エラー表と「モデルの古い癖」表を標準の部品にする

**Rattle:** エラーメッセージの文言をキーにした `| Seen | Cause | Write |` の表を、頻度順に並べる (`skills/rattle/references/errors.md`)。モデルが強く持っている誤った事前知識は「捨てるべき癖」の表で直接狙う (`| Lean or Agda | AnTT |`, "Rust habits that fail")。

**現状:**
- エラー表らしきものを持つのは 9 個程度 (cloudflare, moonbit, nodejs, formal, security など)
- `AGENTS.md` の管理方針は「普段使うモデルの知識にまだ含まれていない、新しいツール・API・挙動」をスキルにするというもので、これは「古い癖を捨てさせる」表と相性がよい。しかし、その形の表として明示しているスキルは少ない

**提案:** 新しい API を扱うスキル (gleam, moonbit, oxcaml, hyperfine 2.x, Node 24, Cloudflare) に `| モデルが書きがち (旧) | 今の書き方 | 出典・バージョン |` の表を置く。出典の列は、鮮度検査の監視対象と結び付けられる。

### P2. スキルの長さと形を、決定的なチェックで守る

**Rattle:** SKILL.md は約 250 行で、残りは references に置く。primer は「最初の 1 画面は 3000 文字以下、本文の各行は 200 バイト以下」をテストしている。

**現状:** 300 行を超える SKILL.md が 5 個ある: `gleam` 652、`oss-maintainer-persona` 450、`formal` 338、`chezmoi-management` 326、`mizchi-blog-style` 325。短い入口スキルが多い中で、ばらつきが大きい。frontmatter の検証器 (`validate-skill-frontmatter.rb`) は本文の長さを見ていない。

**提案:** 本文の行数に上限を設ける (例: 300 行)。超える場合は理由を frontmatter かリストに書かせる。`gleam` はテンプレート類を `references/` か `assets/` に出すと、P1 のテストとも両立する。

### P3. lint の検出率をミューテーションで測る

**Rattle:** `statement-faults` などで故障を埋め込み、検査網が何割捕まえるかを測る ("'No fault of that kind is known' says little by itself.")。

**現状:** jev-lint の規則には bad フィクスチャがあり、replay で較正を確かめている。ただし、実在するスキルに矛盾を埋め込んで、規則の検出率を測る仕組みは見当たらない。

**提案:** 実スキルのコピーに、description と本文の矛盾や、衝突する指示を機械的に埋め込み、各規則の検出率を記録する (`case-coverage.json` の延長)。cutoff を動かしたときに、誤検知だけでなく見逃しの変化も見えるようになる。

### P3. 各スキルの検証レベルを表示する

**Rattle:** x86 モデルは証拠のレベル (`manual` / `measured`) を分け、「Tested: only the server parts」「Never tested: …」と範囲を書く。各フォルダの README も、冒頭で信頼対象かどうかを宣言する。

**提案:** 生成している README (またはカタログ) に、スキルごとの検証状況の列を足す。

| 列 | 例 |
|---|---|
| 行動評価 | eval あり / ホールドアウトあり / なし (現状 eval を持つのは formal, skills, nano-rewrite, task-based-eval) |
| 鮮度監視 | 監視リストに入っているか (現状 20 スキル) |
| 同梱物のテスト | CI で回る / 手元のみ / なし |
| 最終確認日 | 鮮度検査で承認した日 |

利用者は、どのスキルをどこまで信じてよいかを判断できる。

### P3. 「何を真似ればいいか」の表

**Rattle:** `| Threads and locks | rattle/tests/programs/counter |` のように、タスクから実在するテスト済みのコードへの対応表を置く。

**提案:** `assets/` に動く例を持つスキル (cloudflare, bazel-build-cache, oss-maintainer の example-project, gleam) で、本文から「この作業ならこのファイルを写す」と案内する。P1 で assets をテストすれば、「テスト済みの手本」になる。

### P3. 数値を自動で再計算する

**Rattle:** `counted on <!--counted-->2026-12-16<!----> by tools/front-page/counts.py` のように、ドキュメント中の数値をスクリプトで更新し、日付を埋め込む。

**現状:** "At introduction this selects 76 maintained skills and 16 Japanese companions" のように時点を限定しているのは誠実だが、現状 (44 個と 6 組) とは離れている。

**提案:** 件数は `gen-skill-readme.rb` などで生成し、`--check` で鮮度を検査する。

---

## 4. 取り入れなくてよいもの

- **Bazel や二重カーネル、自前の内容アドレスキャッシュ**: 規模と目的が違う。スキル集では、決定的なチェックとモデルによる検査の二層で足りている
- **ファイルの種類で振り分ける AGENTS.md**: Rattle の `AGENTS.md` はプロジェクトを使う側のための振り分け表。mizchi/skills の `AGENTS.md` は保守者向けのメモで、役割が違う。振り分けは各スキルの入口表が既に担っている

## 次の一手の候補

効果と手間のバランスで並べると:

1. テスト系のスキルに「ズルの禁止」ブロックを入れる (文面だけで済み、効果が大きい)
2. `gleam/assets/test` などの既存テストを CI か日次ジョブに足す
3. 本文の行数の上限チェックを `validate-skill-frontmatter.rb` に足す
4. 作業系のスキルに完了条件を 1 行ずつ足す

なお、このセッションから mizchi/skills には push できない (読み取り専用で取得した)。変更を入れるなら、push 権限で接続し直すか、手元で作業する必要がある。
