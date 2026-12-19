# Rattle リポジトリから読み取るエンジニアリングプラクティス

[anthropics/rattle](https://github.com/anthropics/rattle) (commit `3237c14`) を言語としてではなく「大規模なコードベースをどう運用しているか」の観点で読み、他のプロジェクトに持ち帰れるプラクティスを整理した。

- 方法: 観点ごとに 5 本の調査 (Bazel / agent 向けドキュメントと Skill / テスト / AnTT の Rust ワークスペースとゲート / ドキュメントと信頼性の運用) を並列に走らせ、主要な主張は元ファイルを grep して裏を取った
- ビルドも実行もしていない。以下は読んだ内容から整理したもの。「(推測)」と書いたものはファイルに書かれておらず、こちらの解釈
- 引用は原文の英語のまま短く載せる。パスはリポジトリのルートからの相対パス

## 0. 全体を貫く原則

個別のテクニックより、次の 6 つの考え方が全体に一貫しているのが一番の学びだった。

1. **「緑」の定義を 1 か所に固定する。** `antt/devloop.sh` の冒頭に "This script is what "green" means here: run it before every commit and every hand-off." とある。速いモードで回したときは、飛ばしたものを最後の行に必ず出す
2. **ルールは人の記憶ではなく機械に持たせる。** 依存の許可リスト、unsafe の個数、`debug_assert` の理由、ドキュメントに載せたコード片、生成ファイルの鮮度まで、すべてゲートで検査している。破ると止まるエラーメッセージには "Changing that is a design decision, not an edit." のように「なぜ止めたか」が書いてある
3. **テストそのものを疑う。** テストが空振りしていないかを検査する。具体的には、失敗テストが正しい理由で落ちているか、入力が 0 件で素通りしていないか、出力が本当に書かれたかを見る。テストツール自体のテストもある。さらに故障を埋め込んで、検査がどれだけ捕まえるかを測っている
4. **何を信頼しているかを明文化し、小さく保つ。** 信頼が必要な部分 (カーネル、定義、仕様) と機械が検査する部分 (証明、借用チェッカー) をディレクトリ単位で分ける。各フォルダの README の冒頭で、そのフォルダが信頼対象かどうかを宣言する
5. **限界を主張のすぐ隣に書く。** "(preliminary)"、"tested, not proved"、"We admit that this duplication is a little ugly" のように、限定条件を主張から切り離して引用できない書き方をしている。既知の穴、バグ台帳、「まだ見つかっていないバグの推定数」まで公開している
6. **読み手は AI エージェントである前提で書く。** CLAUDE.md→AGENTS.md→Skill という導線、grep で引ける見出し、トークン予算、ズルを禁じる規則があり、「エージェントが読みやすい形」までテストしている

---

## 1. AI エージェント向けドキュメントと Skill

### 1.1 入口の設計

| プラクティス | 根拠 |
|---|---|
| `CLAUDE.md` は `@AGENTS.md` の 1 行だけにし、実体は `AGENTS.md` に一本化する | `CLAUDE.md` |
| `AGENTS.md` は約 10 行の**振り分け表**にする。「書くファイルの種類 → 読む Skill」 | `\| To write \| Read \|` の表。`.rt` / `specs/` / `proofs/` なら `skills/rattle/SKILL.md` |
| 時間のかかる操作への警告は入口に書く | "The compiler has to be built from source first, which takes hours. Check for `rattle/build/rattle` before you start that." |
| Skill 同士は内容を重複させず、明示的に参照し合う | rattle Skill: "For AnTT's syntax and tactics, use the `antt` skill." |

### 1.2 SKILL.md の構造

- **frontmatter の description は「何をするか」と「いつ使うか」。** いつ使うかは拡張子・成果物・症状 (エラー名) で書く。例: "Write, prove and speed up Rattle programs (.rt files, with specs/ and proofs/ in AnTT). Use for contracts, loop invariants, open goals, proof errors and fast code under a fixed spec." `license: Apache-2.0` も付ける
- **本文は約 250 行に抑え、詳細は `references/` に逃がす。** 末尾に `| For | Read |` の表を置き、各参照ファイルを「いつ開くか」付きで案内する (`references/errors.md`, `large.md`, `lemmas.md`)
- **トークン予算と読み方を指示する。** "Read `rattle/docs/GUIDE.md` once (5,000 tokens). This page adds what the guide leaves you to find out… Search the long documents by heading, and don't read them whole."
- **完全に動く例を 1 つ、最初に示す。** BUILD、`.rt`、仕様、不変条件、証明が揃った "A whole crate" を載せている。規則は例の中のコメントとして書く
- **「何を真似ればいいか」の表を置く。** タスク → 実在するテスト済みのコードのパス。例: "Threads and locks → `rattle/tests/programs/counter`"

### 1.3 エージェントの振る舞いを形づくる

- **作業ループを番号付きで書く。** コマンド、出力のフィルタ (`grep -E '^error|^    goal'`)、完了条件 ("You are done when `bazel build` exits with 0. `.dev` gives no verdict") を明記し、速いフィードバックと最終判定を区別する
- **ズルを名指しで禁止する。** "Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`, `unproved` or `axioms`, unless you were asked to. If a claim can't be proved, say which goal is open and why." 報酬ハックの経路を塞いだうえで、正直に失敗する方法も示している
- **意味のない合格に注意させる。** "A contract can be too weak and still prove… break the body on purpose and check that the build refuses it." 最後にわざとバグを入れて確かめる (`large.md`: "Finish by planting bugs")
- **名前を推測させない。** "Never guess a name: copy it." 合わせて、ツールに正しい名前を列挙させる方法も教える (わざと間違えると、エラーがフィールド名の一覧を出す)
- **努力量と時間の期待値を書く。** "Open goals are normal… expect twenty runs or more. Under a time limit, read the clock with `date` instead of guessing"
- **計画しすぎず、小さく回す。** "Do not plan a whole file, or a whole proof, before checking… Prefer three quick checks to one long deliberation."
- **手戻りのコスト順に作業させる。** "Redoing proofs after a change of design is the largest avoidable cost." 証明の前に、まず動かして計測する。決まったことと未解決のことをメモファイルに残させる (外部記憶)

### 1.4 既に知っていることからの写像

- **「捨てるべき癖」の表を作る。** `| Lean or Agda | AnTT |` や "## Rust habits that fail" で、モデルが強く持っている誤った事前知識を狙い撃ちする
- **エラーにならずに意味が変わるミスは別枠で列挙する。** 例: "A pattern name that is no constructor in scope binds a variable and matches everything"。エラーメッセージが出ないので一番危ない
- **エラー表はメッセージの文言をキーにする。** `| Seen | Cause | Write |` の 3 列で、よく出るものから並べる。"Search this page for a few plain words of what you see"
- **一番多いエラーは 1 ブロックで消す。** "Missing imports are the most common error and unused ones are harmless, so paste this whole block into each file"
- **終了コードと出力の読み方を教える。** "Exit status: 0 accepted, 1 refused, 2 wrong call, 3 a limit was met. A `Parse` or `Layout` error voids the whole file… so fix it first." リソース上限 (3) を「証明が偽」と誤解させない

### 1.5 長いドキュメントの作り方 (AnTT primer)

- **見出しを grep 用に書く。** 他のシステムでの呼び名も見出しに入れる: "### 2.2 Holes `?` …(for `sorry`, `admit`)"。`rg -n '^#' docs/primer.md` がそのまま意味で引ける索引になる
- **最初の 1 画面は「5 つのコマンド」と「トピック → 節」の表だけにする**
- **短い版と細則版を同じ節番号で分ける。** `primer.md` に対して `primer-goals.md` / `primer-pitfalls.md` を置く

### 1.6 ドキュメントを嘘にしない (最も真似したい点)

`antt/crates/antt/tests/primer.rs` が primer を実際のツールに対して検査している。

- `every_antt_snippet_stands_in_a_checked_file`: 載っているコード片が実際に検査の通るファイルにある
- `the_goal_block_quoted_is_what_antt_prints`: 引用した出力が実際の出力と一致する
- `each_slip_gets_the_error_the_primer_names`: 「このミスはこのエラーになる」が本当にそうなる
- `the_names_the_primer_mentions_are_declared_where_it_says`: 言及したライブラリ名が、書かれた場所に実在する
- `the_primer_is_made_to_be_searched`: **最初の 1 画面は 3000 文字以下、本文の各行は 200 バイト以下**。「エージェントは 1 行ずつ検索して読む」ことを前提に、ドキュメントの形まで検査している

`front_page.rs` は、`overview.md` がすべてのキーワード・タクティク・コマンドを挙げていることと、リンク先が実在することを検査する。

ただし穴もある: `skills/` と `GUIDE.md` は機械的に検査されていない (調査では参照するテストが見つからなかった)。

---

## 2. テスト

### 2.1 失敗するべきテスト (negative test)

- **指定した理由で落ちなければ失敗扱いにする。** `rattle/tests/programs/variants.sh`: `# fails PROGRAM TITLE REASON... Each reason is text that the first error must have.` 最初のエラーにその文言が含まれるかを見る。`antt/fixtures/README.md`: "a must-reject program that fails for an unrelated reason has tested nothing."
- **壊したバリアントには、無害な双子を添える。** 同じ場所を無害に書き換えた版は証明が通ることも確かめる。

  ```sh
  edit $source 'if discriminant < 0.0' 'let least = 0.0; if discriminant < least'
  proves quadratic 'naming the least discriminant'
  edit $source 'if discriminant < 0.0' 'let least = -1.0; if discriminant < least'
  fails quadratic 'the square root of a number that may be negative' not_negative
  ```

  失敗が書き換えの「構文」ではなく「意味」から来ていることの証拠になる
- **書き換えヘルパーは、置換元が見つからなければ止まる。** `"$1 doesn't have: $2"`。ソースがずれて変異が当たらなくなっても、黙って何もテストしない事態を防ぐ
- **調べたい層で落ちるよう、後段のチェックを外す。** 「主張を変えたバリアントは証明で落ちるべきで、主張のテストで落ちてはいけない」

### 2.2 ゴールデンファイル

- **テスト対象のプログラムでゴールデンを再生成しない。** "Don't regenerate `expected.txt` with the compiler that it tests." そうするとバグごと記録してしまう
- **更新は環境変数による明示的な操作にし、差分を読ませる。** `ANTT_BLESS_REPORT_GOLDENS=1` と "READ the diff before committing: a golden is expected output argued in the fixture's comments, not whatever the checker printed"
- **実行ごとに変わる値は正規化し、その値は別のテストで固定する。** 時間やメモリはゼロにする。ステップ数は `schedule_oracle.rs` で、実行間で同じことを検査する
- **フィクスチャは自己記述的にする。** 1 行目に `-- expect: accept` / `-- expect: reject [Kind] <definition>`。期待の根拠はコメントで論じる ("the expectation is argued")
- **既知の失敗リストを作らない。** フィクスチャは、カーネルがそれに合うようになった変更と同じ変更で入れる。だからどのコミットでもゲートは緑で、入ったものは二度と退行しない

### 2.3 空振りを防ぐ

- **入力が空なら失敗させる。** 何も受理しない accept フィクスチャや空のツリーは失敗。`goldens.len() >= 4`。故障の件数が期待より少なければ赤
- **出力ファイルにプレースホルダーを置く。** `compare.sh` は出力先に `/usr/bin/true` をコピーしておき、`cmp` で同じままなら "nothing wrote" で失敗させる
- **テストツール自身のテスト** (`--cases` / `--self-test`) を、ツリーを検査する前に走らせる

### 2.4 オラクルと差分テスト

- **バックエンドとインタプリタの比較。** 出力を計算して表示するランダムプログラムで比べる。各 `program_test` は自動でインタプリタ版、baseline 版、O3 版も生成する
- **燃料の二分探索で、壊した最適化パスを特定する。** "A program is optimized with fuel for no pass, then for one, and so on. So the first budget that gives another result names the pass at fault."
- **フロントエンドは独立した別のコンパイラと比較した。** 約 26,000 本の生成プログラムで行っている
- **キャッシュ有無・スレッド数・ビルドモードによらず結果が同じかを見る。** 例: `incremental_oracle.rs` (cached == fresh)、`parallel_oracle.rs` (1 / 3 / 16 スレッドとランダムなスケジュール)、毎晩の「debug assertion あり / なし」の比較
- **ランダムプログラム生成器を使う。** 名前を小さなプールから取り、名前解決を衝突させる。拒否された行を消していけば、動くプログラムになる。生成器自身の死角 (浮動小数やスレッドがない等) も README に明記している

### 2.5 性質テストとミューテーションテスト

- **期待値なしで書ける性質テスト。**
  - `limit-ladder`: 正しい入力は、上限をどれだけ絞っても「拒否 (1)」にはならない (0 か 3)
  - `paste-back`: ツールが出力した項を貼り戻すと受理される ("AnTT's user is an agent")
  - `second-reading`: 付随的な選択を反転させて 2 回読み、結果が一致する
- **故障を埋め込んで、検査の検出率を測る。** `statement-faults` / `match-faults` は、環境変数で指定した故障だけを有効にするため、1 回のビルドで全ての変異を試せる。結果は `expected.tsv` と比べ、その更新には理由が必要。ゲートでは 1 秒未満の `--self-test` だけを走らせ、本番は毎晩
- 実績: 新しいカーネルに 7,081 個の故障を埋め込み、テストは 4,710 個を捕まえた。残りの多くは無害と論じ、約 160 個は未解決として記録している

### 2.6 速度と隔離

- **性能の退行は時間ではなくステップ数で検査する。** 決定的に再現できる。例: "54 kernel steps for each unit of the count's VALUE, 884,903 in all"
- **遅いテストを明示的に分ける。** `#[ignore = "a minute or more: devloop.sh runs it without --landing"]` という決まった文言を使う。ゲートは `ignore` の数がリストと一致するかを検査する。スキップリストへの追加は、レビューを通す 1 行の変更
- **並列ランナーは遅い順に起動する** (46 分 → 9.5 分)。タイミングに依存する assert は最後に単独で再実行し、その結果で判定する
- **未検証のコードを走らせるテストでは、サンドボックスを明示的な引数にする。** `: "${RUNNER:?must be a command that runs its arguments in a sandbox}"`。特殊なハードウェアが要るテストは `manual` タグで `//...` から外す
- **1 テスト 1 プロセス** (panic は abort なので、1 つが落ちても他の結果を隠さない)

### 2.7 AI エージェントによる攻撃と監査

- バグの大半は AI エージェントによる攻撃と監査で見つけている ("Nearly all rows were found by AI agents that attacked or read the code")
- 結果は数字と範囲つきで報告している。例: 「トレイトソルバーは約 420 本の小さなプログラムで攻撃した」「No person has read it line by line」「Every search has found something, so expect more」

---

## 3. Bazel

### 3.1 ルール設計

- **ステップごとに別の action にし、クレート間はインターフェイスだけを渡す。** "Compiling reads only the crate's source and its direct dependencies' interfaces, so an edit stops at the first crate whose interfaces stay the same." 生成物は `.rti` (インターフェイス) / `.rtb` (本体) / `.rtm` (MIR) / オブジェクトに分かれていて、Bazel の early cutoff が効く
- **公開マクロ 1 つが private rule 群を束ね、兄弟ターゲットを命名規約で作る。** `rattle_library` が `NAME.tests` / `NAME.dev` / `NAME.crate` などを生成する。補助ターゲットは `manual` にして `//...` を爆発させない
- **属性セットは dict の合成で共有する。** `_ATTRIBUTES = _STEP_ATTRIBUTES | _FUEL | FOREIGN_ATTRIBUTES | PROOF_ATTRIBUTES | {...}`
- **証明の検査を build action にする。** 検証済みバイナリは `OutputGroupInfo(_validation = checks)` で証明を引き込む。ライブラリでは validation にしない。理由がコメントにある: "These can't be validations, which Bazel would run for an unproved dependent too."
- **同じターゲットで速いビルドと完全な検証を切り替える。** `--output_groups=code` や `proved = False` を使う
- **不正な組み合わせは解析時に `fail()` する。** メッセージに直し方を書く ("so rename one")。宣言漏れもハードエラーにする (外部コードを使うのに `axioms` がない、等)

### 3.2 ハーメティック性と信頼

- **バージョンを固定する。** `.bazelversion` (9.3.1)、`MODULE.bazel.lock`、Rust nightly の全コンポーネントの sha256、`Cargo.lock` から読んだ sha256 で落とすサードパーティ
- **`.bazelrc` の設定:** `--incompatible_strict_action_env`、`--sandbox_default_allow_network=false`、`--test_output=errors`、`try-import %workspace%/user.bazelrc` (個人設定は gitignore)
- **`--define` の値を検証する。** `bazel/choice.bzl`: "A `--define` that takes only the listed values, so that a misspelled one doesn't build the default." タイポで黙ってデフォルトがビルドされるのを防ぐ
- **数値の上限は型付きの build setting にする。** `--//bazel:max_type_depth=256`。int フラグは 31 ビットしかないので文字列で受け、`isdigit()` で検証する
- **出力として宣言したキャッシュディレクトリは、Bazel が毎回空にする。** これで古い状態を残さない。"antt trusts the cache beside a step's output. Declaring it has Bazel empty it first."
- **自前の内容アドレスキャッシュ** (`bazel/checked.sh`):
  - キーはコンパイラと入力の sha256。`bazel-out/...` を `BIN/` に書き換えて、ルートモジュールでも依存でも同じキーになるようにする
  - 展開は防御的に行う。シンボリックリンク、特殊ファイル、絶対パス、`..` を拒否し、各エントリに埋め込んだキーを照合する
  - tar は再現可能に作る: `--sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner … | gzip -n`
- **アーキテクチャ上の規則を、生成したテストで強制する。** 信頼されるライブラリが `Proofs` を import していたら落とす (`bazel/trusted.bzl`)
- **レビュー範囲をディレクトリで決め、ビルドで守る。** `proofs/` と `lemmas/` には `.antt` 以外を置けない。"A review may skip proofs/ and most of lemmas/, so they may hold nothing that a build would run."
- **action ごとにリソースを宣言する。** `"cpu:%d"` と `"resources:memory:%d"` を、実測した値とその計算根拠のコメント付きで書く

### 3.3 開発ループ

- `bazel run //PKG:NAME.dev` は**ビルドグラフの外**にインクリメンタルなキャッシュを持つ。"No build reads what it writes, so no verdict rests on that cache." `flock` で排他し、ロジックのハッシュが変わればキャッシュを捨てる

### 3.4 ルール自体のテスト

- **aspect で action グラフを集め、何を実行するかを、実際には何もビルドせずに検査する** (`tests/rules/defs.bzl`、`attr_aspects = ["*"]`)。「unproved なら証明を走らせない」などのルールの意味を、安く守れる
- **外部モジュールからの利用をスモークテストする。** `tests/outside/MODULE.bazel` の `local_path_override(path = "../..")` を、ルートの `REPO.bazel` の `ignore_directories` から外す。`bazel build --nobuild` で解析だけ通す

### 3.5 ブートストラップ

- 段階的にセルフホストし、最後の 2 段 (stage4 と stage5) が `diff --recursive` で一致することを確認する
- コンパイラを敵対的とみなす。出力は通常ファイルだけ許し、脱出の試みそのものをテストする (`bootstrap/check-steps.sh`)
- フラグの出所を 1 つにする。`RUSTFLAGS=$(grep -o -- '-C[^"]*' bazel/rust.bzl | xargs)` で、Bazel と Cargo が同じフラグを使う
- 並列ジョブ数は `/proc/meminfo` から決める ("Each job takes up to 4 GiB")

---

## 4. Rust ワークスペースとゲート (`antt/`)

### 4.1 依存とレイヤ

- **workspace の依存テーブルを、そのまま外部クレートの許可リストにする。** "This table IS the allowlist: devloop.sh fails on any direct dependency of a member that is neither a member nor a key of this table" 外部クレートは 4 つ (libc, mimalloc, serde_json, num-bigint) だけ。各エントリに「誰が使い、誰が使ってはいけないか」のコメントがある
- **許可する依存グラフを、ゲートスクリプトに書く。** `cargo tree` の結果と完全一致で比べる: `crates/antt-terms MAY DEPEND ON antt-appendvec ALONE … Changing that is a design decision, not an edit.`
- **信頼対象のカーネルは小さく分け、ときにわざと重複させる。** 検証済みカーネルは他の antt クレートを一切リンクしない。比較相手とコードを共有しないため
- **クレート境界で情報隠蔽を強制する。** `antt-matches` は他のクレートを依存に持たず、1 つのトレイトに対してジェネリックで、`#![forbid(unsafe_code)]`。「このコードは項を覗けない」という設計規則を、コンパイラに証明させている
- **グローバル状態を禁止する。** `static`、`thread_local!`、`std::env`、`std::fs` を grep で検出する。"sessions in one process must not see each other. Pass the state as an argument."
- **各クレートの `lib.rs` 冒頭を地図にする。** そのクレートが何か、何として信頼されるか、モジュール → ドキュメントの表、用語集

### 4.2 unsafe・lint・プロファイル

- **unsafe は名前を付けたファイルに閉じ込め、個数を数える。** workspace は `unsafe_code = "deny"`、各ルートは `#![forbid(unsafe_code)]`。unsafe は `src/raw.rs` だけ。`term.rs` の `unsafe` がちょうど 4 個かどうかをゲートが grep で検査する
- **Miri の結果を記録し、古くなっていないか検査する。** `crates/antt-appendvec/miri-checked` に、クレートのファイル・プロファイル・libc / rustc のバージョンの SHA-256 を記録している。ゲートは毎回 Miri を走らせず、キーが変わったら落とす。"a claim by whoever ran it, which the gate checks for staleness and cannot check for truth"
- **プロファイルを正しさ寄りにする。**
  - release でも `overflow-checks = true`
  - unsafe 層だけは release でも `debug-assertions = true`
  - dev は `opt-level = 1` (深い再帰でスタックが溢れるため) と `debug = 0` (テストのディスク使用量が 150 GB から 25 GB に減った)
- **ビルドの変種は Cargo feature ではなく、独自の cfg で作る。** 変種ごとに `tools/cfg/NAME.toml` を置き、`--config` で渡す。`RUSTFLAGS` がセットされていたらゲートは実行を拒否する (黙って上書きされるため)
- **lint の `allow` には理由を書く。** 例: "The kernel should keep no method only for a lint, since an auditor has to read every method."

### 4.3 debug_assert の規律

- `docs/debug-only-checks.md` の規則: "if the condition were false here, what is the worst that a build without debug assertions goes on to do? If that is a silent wrong answer, the check should run in every build."
- すべての `debug_assert` に、表の 1 行で理由を付ける。最悪の結果は記号で書く: K (カーネルが捕まえる) / P (後で panic する) / R (正しい入力が拒否される) / D (文書化された例外) / O (昇格待ち)
- 数え方は行単位ではなく、囲んでいる関数などの項目単位にして、無関係な編集で表が揺れないようにする
- debug 専用のコードは、判定もレポートもキャッシュも変えてはいけない

### 4.4 資源上限

- **スタックの予算は引数で必ず渡す値にする。** `StackBudget` には "has no default: the caller chooses"。深い再帰は abort ではなくエラーで返す
- **LLVM IR の呼び出しグラフから再帰を監査する** (`tools/recursion-audit`)。各サイクルは、スタックを確認するか、ループに直すか、理由付きで `allowed.txt` に載せる。古くなった例外も失敗にする
- **プロセスのメモリは別スレッドで監視する。** 上限を超えたら終了するが、"That is never a verdict on a text." 終了コードで「拒否 (1)」と「上限到達 (3)」を区別する

### 4.5 ゲート (`devloop.sh`)

- モードは「全部」「`--landing` (速い)」「`--kernel`」「1 クレート」「`FMT_CHECK=1`」
- 長いステップは、別のターゲットディレクトリを持つバックグラウンドのレーンで並列に走らせ、ログは順番どおりに結合する
- チェックアウトごとにターゲットディレクトリを分け (パスのハッシュ)、キャッシュは毎回空にする
- ほかの検査: どの `mod` からも宣言されていない `.rs`、理由なしのアドレス取得 (`// (address: WHY)` が必要)、生成ファイルの鮮度、doc テスト
- **ユーザーの明示的な許可だけで作れる型** (`TrustedAdmission::granted_by_the_user()`)。ゲートは、テスト以外で 3 か所を超えて呼ばれていないかを見る。"An edit can evade a grep" と、ただの仕掛け線であることも明記している

### 4.6 監査ツール (`antt/tools/`)

| ツール | 何を検査・実行するか |
|---|---|
| `debug-only-places` | すべての `debug_assert` に理由の行がある |
| `recursion-audit` | すべての再帰が、スタック確認・ループ・理由付きの例外のどれかになっている |
| `invisible-characters` | 禁止する不可視文字の表を生成して検査する |
| `words` | レキサーのキーワード表とエディタの文法が一致する |
| `american` | 英文・識別子・ファイル名の綴りがアメリカ式 |
| `codes-page` | エラーコードのドキュメントを、エラー宣言から生成する |
| `carry-nat` / `carry-text` | ライブラリファイルがジェネレータの出力と一致する |
| `statement-faults` / `match-faults` | 故障を埋め込み、どの検査が捕まえるかを採点する (毎晩) |
| `second-reading` | 付随的な選択を反転させて 2 回読み、一致するかを見る |
| `sketch-sweep` | 各節を穴にして、変更前後のビルドを比べる |
| `paste-back` | 表示されたゴールや項を貼り戻すと受理されるか |
| `long-mismatches` | エラーが、両辺の食い違う位置を示しているか |
| `limit-ladder` | 上限を絞っても、正しい入力が「拒否」にならない |
| `nesting-floor` | 56,000 段の入れ子を受理できる (スタックフレームの肥大化を検知) |
| `par-tests` | 遅い順の並列テストランナー。自身の失敗やシグナル処理も検査する |
| `front-page` | `overview.md` に載せる数値を再計算し、日付付きで更新する |
| `tidy` | カーネルが扱う項が変わらない場合に限り、整形する |

これらが捕まえるミスは、ドキュメントとコードのずれ、古くなった生成物、スタック溢れのような abort 系の失敗、上限下での誤判定、エラーメッセージの退行、そして**検査そのものの死角**。

---

## 5. ドキュメントと信頼性の運用

### 5.1 README の型

- 約 150 個の README が共通の見出しを使う: **Big ideas** / **Reading order** / **Limits** / **What is trusted** / **What is proved** / **Words** (用語表)
- Big ideas は「太字の主張 1 文 + 平易な 1〜3 文」。太字だけ拾えば要約になる
- Reading order は表で書く: `| Library | Depends on | Read | Then skim |`。信頼が必要な定義から読ませる
- **冒頭で信頼の有無を宣言する。** 例 (借用チェッカー): "It isn't trusted: a mistake here costs a good program or a missing proof, never a false theorem."

### 5.2 要約と詳細の二層

- `THREAT_MODEL.md` (67 行) → `THREAT_MODEL_DETAILS.md` (392 行)、`overview.md` → `what-accepted-says.md`、`refinement/README.md` → `DETAILS.md` のように、短い要約から詳細へアンカーでリンクする
- 脅威モデルの節は固定する: 保証すること / 信頼するもの / 機械の前提 / 外部コード / 公理 / 既知の穴 / 既知のバグ / テスト。詳細版にはさらに「主張しないこと」(What isn't claimed) と「誤解を招く契約とその直し方」がある

### 5.3 健全性の台帳

`antt/docs/soundness-record.md` は、検証系としては異例なほど正直な台帳になっている。

- 行ごとに ID (`E3`, `C104`) を振り、`| # | found | what was accepted | kind | fixed / open |` の列で記録する。種別は F (偽の命題を受理) / S (古い・意図と違う) / N (規則が強制されていない) / Q (問い合わせが誤答)
- 層 × 月の集計表に「ユーザーが踏んだ数」と「未解決の数」の列がある
- 自身の限界も書いている: "Faults cured before 2026-11-02 were not all kept, so the counts are lower bounds."
- 「網」(各テスト手法の検出率) と「網が薄い場所」の表がある
- **まだ見つかっていない誤りを推定している:** "150 to 200 wrong yeses (their ranges run from 60 to 600)"
- 不変条件に I1〜I18 の番号を振り、定義は 1 か所にまとめ、他の文書は番号で参照する
- 古くなったページは冒頭でそう宣言する: "**This page is of the old kernel** as it stood until December."
- ドキュメント中の数値はスクリプトで再計算し、日付を埋め込む: `counted on <!--counted-->2026-12-16<!----> by tools/front-page/counts.py`

### 5.4 証拠のレベル

- `x86-model/x86/docs/CLAIM.md` は冒頭に "## Main limits" を置く: "**Tested, not proved.**" "**One-sided.**" "**Not free of errors.**"
- 主張ごとに証拠のレベルを付ける (`manual` / `measured`)。前提には番号 (A38 など) を振る。「Tested: only the server parts」「Never tested: Haswell…」のように、テストした範囲としていない範囲を明記する
- `COVERAGE.md` はモデルの振る舞いを 4 つに分ける: Modelled / Stuck / Looser than a manual / Narrower than a manual

### 5.5 文体

- 冒頭に状態のバナーを置く: "Research preview. Not maintained and not accepting contributions." と `> [!WARNING]`
- 短い平叙文。著者は "we"。専門用語より平易な語を選ぶ傾向がある ("a wrong yes" など。明文化されたスタイルガイドは見つからなかった)
- 用語は初出を太字にするか、Words 表で定義する
- 機械が守らせている文体ルールは綴り (`american`) だけ。primer の 1 行 200 バイト制限もテストされている

### 5.6 リポジトリ構成とライセンス表記

- クレートを `src/` (コード)、`specs/` (契約の語彙)、`lemmas/` (公開補題)、`proofs/` (証明) に分ける。**レビューするのは `specs/` と `lemmas/` だけでよく、`proofs/` は機械が検査する**。`specs/` から `proofs/` への依存は禁止
- 移植したコードは `third_party/PROJECT/<同じパス>` に実体を置き、使う場所へシンボリックリンクする (antt だけで 638 本)。`cp -rL` で実体を持つコピーが作れる
- 自前のファイルには `Copyright 2026 Anthropic PBC` と `SPDX-License-Identifier: Apache-2.0`。移植したファイルは上流のヘッダを残し、`Modified by Anthropic, 2026-12-13` を追記する
- NOTICE は階層にする: ルートの `NOTICE` から各サブプロジェクトの NOTICE を指す。サブの NOTICE には「上流 / ライセンス / バージョン / 使用箇所」の表

---

## 6. シェルスクリプト

- ヘッダ: `#!/bin/bash`、著作権、SPDX、そして大文字で書いた 1 行の使い方 (`# Takes NAME FOLDER PATH..`)
- `set -euo pipefail`。多くは `shopt -s inherit_errexit` と `export LC_ALL=C` も付ける (ハッシュを決定的にするため `LC_ALL=C sort`)
- 一時ファイルは `mktemp` と `trap 'rm -rf …' EXIT` で片付ける
- エラーは `error: …` を `>&2` に出し、直し方を 1 行添える。例: "Unpack the release's there, or build with --define checked=off to check it yourself."
- 防御的な書き方: `"${bin:?}/$result"`、`cat --`、`xargs -d '\n'`
- 終了コードの表を文書にする (`run_tests.sh` の 50/51/52/132/133 など)

---

## 7. 持ち帰りチェックリスト

検証言語を作らなくても、すぐ使えそうなものから並べる。

**エージェント向け**
- [ ] `CLAUDE.md` は `@AGENTS.md` の 1 行にし、`AGENTS.md` は「ファイルの種類 → 読むもの」の振り分け表にする。時間のかかる操作の警告も入口に書く
- [ ] SKILL.md は約 250 行に収め、詳細は `references/` に置く。description には拡張子とエラー名を入れる
- [ ] 作業ループ、完了条件、「ズルの禁止リスト」、「正直な失敗の仕方」を明記する
- [ ] 「他言語から来た人が持つ癖」の表、エラー文言をキーにした `| Seen | Cause | Write |` の表を作る
- [ ] ドキュメントのコード片・引用した出力・言及した名前を、テストで実物と突き合わせる。最初の 1 画面の長さと行の長さも検査する

**テスト**
- [ ] 失敗テストには期待するエラーの文言を指定し、別の理由で落ちたら失敗にする
- [ ] 壊したバリアントの隣に、無害な双子を置く
- [ ] ゴールデンはテスト対象で再生成しない。更新は `BLESS=1` と差分レビューで行う
- [ ] 入力 0 件や出力なしで素通りしたら失敗にする
- [ ] 性能テストはステップ数などの決定的なカウンタで書く
- [ ] 遅いテストのスキップリストは数を検査し、速いモードの最後に「飛ばしたもの」を出す
- [ ] 余力があれば、故障を埋め込んで検査の検出率を測る

**ビルドとゲート**
- [ ] 「緑」の定義を 1 本のスクリプトに集める。メッセージには「なぜ止めたか」を書く
- [ ] 外部依存の許可リストと、許可する依存グラフをゲートで完全一致で検査する
- [ ] `--define` などの設定値を検証し、タイポでデフォルトがビルドされるのを防ぐ
- [ ] 重い検査 (Miri など) は結果のハッシュを記録し、古くなったら落とす
- [ ] `debug_assert` に理由を付け、「黙って誤答になるなら常時 assert」の規則を置く
- [ ] Bazel では、ルールの意味を aspect による action グラフのテストで守り、外部モジュールからの利用をスモークテストする

**ドキュメントと信頼**
- [ ] フォルダごとの README に共通の見出し (Big ideas / Reading order / Limits / What is trusted) を使う
- [ ] 要約と DETAILS の二層にする。「主張しないこと」の節を作る
- [ ] バグ・健全性の台帳に ID、種別、発見日、解決状況を持たせる。数値はスクリプトで再計算し、日付を付ける
- [ ] 限定条件は主張と同じ文に書く

## 主な参照先

| 観点 | ファイル |
|---|---|
| Agent / Skill | `AGENTS.md`, `CLAUDE.md`, `skills/rattle/SKILL.md`, `skills/rattle/references/*.md`, `skills/antt/SKILL.md`, `antt/docs/primer.md`, `antt/crates/antt/tests/primer.rs` |
| テスト | `rattle/tests/programs/variants.sh`, `antt/fixtures/README.md`, `antt/crates/antt/tests/report.rs`, `rattle/compiler/test-harness/compare.sh`, `rattle/tests/defs.bzl`, `rattle/tests/random/README.md`, `antt/tools/statement-faults/README.md` |
| Bazel | `rattle/.bazelrc`, `rattle/MODULE.bazel`, `rattle/bazel/{rules,proofs,checked,choice,limits,trusted,dev}.bzl`, `rattle/bazel/checked.sh`, `rattle/tests/rules/defs.bzl`, `rattle/tests/outside/`, `rattle/bootstrap.sh` |
| Rust / ゲート | `antt/Cargo.toml`, `antt/devloop.sh`, `antt/docs/debug-only-checks.md`, `antt/docs/parallelism.md`, `antt/tools/*/README.md` |
| ドキュメント / 信頼 | `rattle/docs/THREAT_MODEL*.md`, `antt/docs/soundness-record.md`, `antt/docs/soundness-ledger.md`, `antt/docs/overview.md`, `x86-model/x86/docs/{CLAIM,COVERAGE}.md` |
