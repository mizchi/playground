# Rattle リポジトリから読み取るプラクティス (続き)

[PRACTICES.md](PRACTICES.md) (Bazel / Skill / テスト / ゲート / ドキュメント) の続きとして、残りの 8 つの観点を整理した。対象は [anthropics/rattle](https://github.com/anthropics/rattle) のコミット `3237c14`。

- 方法: 観点を 6 本の調査にまとめて並列に走らせ、主要な引用と数値は元ファイルを grep して確認した。ビルドも実行もしていない
- 「(推測)」と書いたものはファイルに書かれておらず、こちらの解釈。引用は原文の英語のまま短く載せる

| # | 観点 | 一言で |
|---|---|---|
| 1 | 仕様の書き方 | 遅くて読める参照実装を仕様にし、自由度と「主張しないこと」を明記する |
| 2 | AI エージェントの開発への組み込み | 書くのも攻撃するのもエージェント。人は主張を読み、「まだ誰も読んでいない」ことを公表する |
| 3 | エラーメッセージと開発体験 | メッセージは型付きデータで、読み手はエージェント。貼り戻せるか、ずれの位置を指せるかを計測する |
| 4 | 性能とベンチマーク | チューニングに使っていないデータで測り、相手は最良の状態で比べ、負けたケースも載せる |
| 5 | コンパイラの内部構造と設計記録 | 賢い解析は信頼せず、出力を検査する。設計判断は捨てた案と根拠まで残す |
| 6 | 言語設計の理由 | 証明のしやすさ・コンパイル速度・信頼ベースの小ささの 3 つで説明できる |
| 7 | 他言語の資産の取り込み | 翻訳器は信頼せず、結論の命題だけを自前で約 50 行で書く |
| 8 | 形式モデルの作り方 | 片側の主張にし、モデル化しない部分は stuck として明示し、証拠のレベルを分ける |

---

## 1. 仕様の書き方

仕様駆動開発で「仕様は人、実装は AI」とする場合にそのまま使える内容が多い。

### 1.1 仕様の形を選ぶ

- **離散的な領域では、小さくて遅い実行可能な参照実装を仕様にする。**
  - exprc はインタプリタを仕様にしている: "We define the semantics of the language with an interpreter, which is ordinary Rattle code."
  - zlib は "a compact and slow reference decoder, which is about 500 lines of ordinary Rattle code that follows the RFCs" を仕様にしている
  - 読めて、実行できて、テストできる。新しい形式体系を信頼してもらう必要がない
- **生成側は、消費側を通して仕様にする。** エンコーダの正しさは「参照デコーダで元に戻ること」で書く: `ensures decodes { twin.decode (take result out.new) ≡ Some data.now }`。必要な参照実装は 1 つで済み、圧縮アルゴリズムは自由に選べる
- **厳密に計算できない領域では、許される出力の「集合」を仕様にする。** レイトレーサの仕様は実行できない。実数と無限集合を扱い、"each computation describes the set of results that it is allowed to produce"。契約は `ensures { result ∈ picture (3 ÷ 100_000) net scene.now }`
- **計算方法ではなく、受け入れ条件を書く。** "the specification does not contain an algorithm for intersecting rays with the scene. Instead, it non-deterministically chooses an intersection and then requires that no object blocks the ray before that point." これで BVH・SIMD・スレッドは実装側の選択になる
- **仕様が与える自由度を全部列挙する。** レイトレーサは "the specification allows implementations to deviate from an exact ray-tracer in four ways" と明記している。Skill にも "Note what it leaves free: order, algorithm, layout and rounding." とある。隠れた自由度から誤答が入り込む (推測)

### 1.2 仕様を小さく保ち、信頼する範囲を絞る

- **最上位の定理は 1 行にし、読むべきファイルを名指しする。** exprc の定理は `ensures { Prints result (twin.interpret expr) }`。"To believe the theorem, a reader needs to read `src/lib.rt`, `src/expr.rt` and `specs/Process.antt`."
- **仕様のコピー (twin) は、原本と機械的に結び付けて、信頼しなくて済むようにする。** "If the twin disagreed with the interpreter on any expression, the first contract would fail to prove, so the Rattle code remains the source of truth." AI が仕様を言い換えたり翻訳したりしたら、必ず原本と突き合わせるべき (推測)
- **インターフェイスの契約は 1 か所で定義し、複数の実装で共有する。** zlib の 3 実装は `common/specs/Claims.antt` の同じ定理を証明する。"swapping implementations is a choice in `BUILD.bazel`, and no proof above them changes."
- **仕様の語彙は、平易な英語の 1 行コメント付きの小さな述語から組み立てる。** 例: "-- The output is a prefix of the input, and at most one buffer behind." レビューする人はコメントを読み、形式的な記述はその裏付けになる
- **性質ごとに名前付きの節にする。** `ensures decodes` / `ensures short` / `ensures window`。失敗したときに 1 つの性質を指せ、呼び出し側も使う性質だけを引用できる

### 1.3 エラー・部分性・資源・状態

- **エラーを含む結果のすべての場合を書く。区別のコストが高いところは、意図的に曖昧さを残す。** `decompress` は `Ok` / `Invalid` / `TooSmall` をそれぞれ規定する。一方で "The contract also allows `TooSmall` for any malformed stream."
- **「返ったら成り立つ (ensures)」「返る (total)」「panic しない」「入力の範囲 (requires)」を別々に決める。** 例: `sin` は小さい角度に限った `requires` を持ち、任意の角度向けには "a slightly weaker claim" の版を別に用意している
- **IO は、システムコールの記録 (log) に対する仕様として書く。** 2 種類の条件を分ける。zlib: "`OnCourse` holds at every point of an execution, even one that fails or aborts, and `Exits` holds when the program returns."
  - 毎ステップで成り立つ不変条件 (`always io`): 途中で abort しても成り立つ
  - 終了時の条件 (`ensures io`)
  これで「クラッシュしても誤ったバイトは書いていない」ことまで言える
- **格納方法ではなく、意味を仕様にする。** "Give each of its stages a contract on what its result means, and not on how it is stored … Give a structure that is only for speed a `Model` that forgets it."

### 1.4 層に分ける

- **理想モデル → 理想化された仕様 → 実装と層を分け、層の間を定理でつなぐ。つながりが保証しないことも書く。** "the specification converges to the rendering equation, and each implementation refines the specification … they do not bound the error of an individual image."
- **最上位の主張を、プログラムの段階に沿って分解する。** 各段階の契約が局所的な受け入れ条件になる。例: exprc の `evaluate` と `link`

### 1.5 わざと仕様にしないもの

- **ヒューリスティックには機能仕様を付けず、その出力を狭い検査の関門に通す。** zlib の `plan` には `ensures` が一つもない。"A final pass follows the plan and compares each match against the input … A poor heuristic can then produce a larger stream, but never a wrong one." 後から検査できない部分だけを、シミュレーションで証明する
- 品質と正しさを分けられるので、ヒューリスティックは証明をやり直さずにいくらでも調整できる

### 1.6 中身のない仕様や誤解を招く仕様を避ける

- **最初に主張を固める。「怠惰な、あるいは敵対的な実装が何を返しても通ってしまうか」を問う。** "Ask what a lazy or hostile program could return and still meet it, such as one that ignores an IO error." AI が書いた仕様をレビューするときの問いとしてそのまま使える
- **バグを埋め込んで仕様の強さを測る。** 壊したバリアントは固有の理由で落ち、隣の無害な書き換えは通ること (仕様に対するミューテーションテスト)
- **主張そのものをテストで固定し、仕様が拒否すべき例も証明する。** `its_claim = refl` ("This fails if `main` loses a mark or a clause.") と `cannot_stop_there : ¬ specs.IsDone [ empty_read ]`
- **仕様そのものを、独立した情報源で検査する。**
  - レイトレーサの仕様は、ε = 0 で教科書の二次方程式の解と一致し、密閉した部屋に光が漏れないことを証明している
  - zlib の参照実装は "cannot be proven, so we test it against zlib"
- **形式化の途中で見つけた前提は、検査器付きの事前条件にする。** 「面を共有する形状は同じ材質」という前提を置いたところ、`town` シーンに違反が 64 か所見つかった。保守的で、正しさが証明された検査器を通したシーンだけを受け付ける
- **書式としては正しいのに何も言っていない仕様に注意する。** 典型的な罠:
  - パターンの名前が定数に一致せず、新しい変数を束縛してしまう (`Some LIMIT` は任意の `Some` に一致する)
  - 常に真になる「または」(`result ≡ file ⊎ Collision`)
  - 誰も満たせない、あるいは自己矛盾した `requires`
  - 実装の定数を引用した主張 (コードを変えると主張も変わる)
- **作者の言い換えを信用しない。** 必要な主張は自分で書いて確かめる: "write a program that calls the function, with an `ensures` of your own."

### 1.7 「主張しないこと」を書く

- 仕様の README に、満たしても意味のない実装も含めて書く。例: "`cp/named`, `reopen`, `replace` … claim only which calls they may make, so a `main` that does nothing and exits with 0 meets their claims."
- `main` の契約がプログラムの公開された主張のすべてになる。`replace/durable` は、仕様の英語のヘッダに既知の穴まで書いている: "It doesn't sync the directory, so a crash may undo the rename."

### 1.8 進め方

素直な版を先に書き、仕様に関数単位で沿わせる。証明の前にテストする。速い版にも同じ契約の文面を使う。"Write the plain version first. It follows the spec function by function, and gives you lemmas and an oracle. The fast version gets the same contract text."

---

## 2. AI エージェントの開発への組み込み

### 2.1 エージェントがしたこと

- **信頼が必要な中核も、エージェントが短期間で書いた。**
  - 新しいカーネルは "in hours, from the rule pages, the source of the reference checker …, a one-page design, and half of the suite below" で書かれた
  - エラボレータの中核は "in a day, from the specification and the tests"
  - 先に仕様・規則のページ・テストを用意し、それを材料にエージェントに書かせ、旧実装をオラクルにして検査する流れになっている
- **バグはエージェントによる攻撃と監査で見つけている。** "Nearly all rows were found by AI agents that attacked or read the code, on made-up text."
  - 攻撃はキャンペーン単位で、規模を数字で残している。例: "about 420 small programs"、"about 230 programs, which tried axioms, holes, known paradoxes"、"over a thousand false claims"
  - 2026 年 12 月には、エージェントがツリーのほぼ全体を読み、フロントエンドのバグを約 40 件見つけた
- **メタ理論の証明 (Agda / Lean)、数学の翻訳、x86 モデルのレッドチーミングもエージェントが担っている。** 一般化リーマン予想の Lean 版は "written by Claude (AI)"
- **攻撃の頻度を段階的に変える。** "daily from Sep 3 to Oct 15, then on risky changes"。それとは別に、毎晩の機械的な検査を回し続ける

### 2.2 書き手がエージェントであることを前提にした安全策

- **独立したカーネルを 2 つ持ち、さらに別実装を判定役に使う。** ただし独立性の限界も書いている: "so it is no independent judge where its theorem is silent"
- **書いている間は見せないテストを用意する。** "1.4 million with the old kernel's verdicts, half of them not in view while it was written"。見えるテストへの過学習を防ぐ
- **故障を埋め込んで、検査網の強さを測る。** "'No fault of that kind is known' says little by itself. This tool measures instead what would happen if there were one"
- **ツール自身に対照実験と下限を持たせる。** "a run over fewer is RED"、"`CONTROL DID NOT BITE`"、"24 of 24 controls fired"。測定スクリプトが空振りで通る、というエージェントにありがちな失敗への対策 (推測)
- **付随的な選択を反転させて 2 回読む** (`second-reading`)。順序に依存する挙動は、エージェントの書いたコードを読んでも見つけにくい
- **過去の攻撃で使った入力を回帰テストの資産にする。** 94,552 テキスト、310 万宣言
- **証明の作者を「敵」とみなす。** "The adversary is the author of `proofs/`, who may be wrong, lazy or looking for a shortcut within the language." 言語の側で穴や公理を禁じ、Skill でも同じことを言う
- **ゲートの結果は「走らせた人の主張」として扱う。** 短いモードで回したときは、最後に何を飛ばしたかを出す
- **人が見るべき規則には、そう明記する。** 例: "No program checks this rule: a reviewer does."、"Adding an entry is a reviewed, one-line change"

### 2.3 人が担うことと、人が読んでいない範囲の公表

- **主張と契約は人が読む。証明は機械が検査する。** "You still need to review the contracts and specifications, including any `lemmas/` that they import."。数学なら約 50 行の命題を人が読む
- **人が読んだ範囲を正直に書く。** 例: "no person has read the kernel line by line"、"We have only read that change once … the proved kernel's not at all"。台帳には「やっていないこと」の行がある: "a proof; a reading by a person; months of use"
- **同じ系統のモデルが書いて、同じ系統が攻撃していることの限界を認める。** "agents of one family of models; from Oct 14 to Nov 27 the attacks went less deep by our reading (not measured)"

### 2.4 記録の仕方

- バグの種別 (F/S/N/Q) と数え方を固定し、件数は下限として扱う
- 残っている誤りは 3 つの独立した推定で幅を持たせて出す: "150 to 200 wrong yeses (their ranges run from 60 to 600)"。攻撃するエージェントには既知の台帳を渡し、新しい穴に向かわせる
- **主張ごとに、どう知ったかのタグを付ける。** "'(run)' says that a run showed it, '(read)' that it was read in the code, '(argued)' that it rests on an argument alone"。エージェントが書いた文章で、証拠と単なる断定を区別できる

### 2.5 利用者がエージェントであることに合わせた設計

- 予測しやすいソルバーを選ぶ ("we favor more predictable algorithms at the cost that the user must sometimes provide additional annotations")。Lean と違い、可変なゴール状態を持たない
- 出力をそのまま貼り戻せるようにし、それを計測する (3.4 節)
- primer は "for an agent that has never seen AnTT" として書く

---

## 3. エラーメッセージと開発体験

### 3.1 メッセージは型付きのデータ

- **メッセージは値として持ち、英文はそこから生成する。** "What AnTT KNEW when it made a message stays a value that a caller can match on. A whole name is one unit and may be a string; a sentence is not." `matter/` 以下で `String` や `format!` を使ったらテストが拒否する
- **各メッセージに、二度と改名しない kebab-case のコードを付ける。フィールドも文字列ではなく型を持つ。** 例: `ShownTerm`、`NamedItem`
- **文字列からデータへの移行は段階的に行う。** `ElabError::of_checked(span, finding, || old_message)` で新旧のメッセージを実行時に比べ、次の変更で旧版を消す。未移行の箇所の数はテストで固定する
- **直し方を最初に、それだけで意味が通る命令文で書く。** "'take it out' … open a message with a riddle; 'take clause 2 out' does not."
- **エラーを組み立てるコードは cold にし、関数の外に出す。** 深い再帰を扱うので、診断のコードがスタックフレームを太らせ、受理できる入れ子の深さが減ることまで計測している

### 3.2 エラーコードの文書を生成する

- エラーの種類ごとのページ (89 個) を、ソースの宣言と doc コメントから生成し、手で編集すると `devloop.sh` が落とす
- ページは 1 つ 20,000 文字を超えないように分割する。分割の境目は件数ではなく明示的に名前で決める。件数で決めると "two changes could pass a count together, merge cleanly, and leave the pages stale"

### 3.3 「あなたの誤り」と「上限に達した」を分ける

- 終了コードで分ける: 0 受理 / 1 拒否 (直すのはあなた) / 2 呼び出し方の誤り / 3 判定不能 (上限に達したか AnTT のバグ)
- 判定の値も分ける: `rejected:user` / `rejected:elaborator-bug` / `out-of-memory` / `step-limit` など。上限に達したときは、それを引き上げるフラグの名前を出す
- 利用者のコードが正しいのに「あなたが悪い」とは言わない

### 3.4 貼り戻せる出力と、食い違いの位置

- **出力は、そのまま貼れる形で出す。必要な import も添える。** `(to paste this, add: …)` を出す。足りないパターンは書くべき節として列挙し、`Scope` エラーは追加すべき `use` 行を最大 3 候補出す
- **両辺が食い違う位置を指し、省略はバイト数付きで明示する。** `…[168 bytes]…` と表示し、"such a text does not paste back" と注記する
- **出力を短く保つ。** "Everything a command prints stays in your context." 受理した宣言については何も出さない
- **JSON のレポートが本当のインターフェイスで、テキストはその描画にすぎない。** "the text is meant to hold nothing that the JSON lacks"

### 3.5 メッセージの品質を計測する

| ツール | 測るもの |
|---|---|
| `paste-back` | 表示したシグネチャ・ゴール・拒否・助言を貼り戻すと受理されるか ("AnTT's user is an agent … A print that can't be read back is bad.") |
| `long-mismatches` | 1 トークンのミスを埋め込み、エラーが食い違いの位置を指せたかを 4 段階で分類する。1,504 件中 1,133 件で指せた。分類を知らない読み手に 30 件を読ませると、26 件で分類が一致した |
| `sketch-sweep` | 節を穴にして新旧のビルドを比べる。最初の発見は、ある変更で 4 つの正しい下書きが 100 万ステップ未満から 5,000 万ステップの上限に達するようになったこと |
| `shown-private` | 規則が厳しくなったとき、エラーメッセージを読んでコードを自動修正する (どの直し方を選ぶかは作者が決めるので、差分を読ませる) |

### 3.6 エディタとフォーマッタ

- エディタ用の文法は、レキサーが書き出す単語表から生成し、レキサーとの一致を検査する
- LSP は薄く作る。言語について何も知らず、シングルスレッドで、"the simplest thing that is correct"
- フォーマッタは gofmt 型にする ("one canonical output, zero options")。構文解析の安定性、冪等性、レイアウトが 1 つに定まることを、生成したプログラムで性質テストする
- `tidy` は、カーネルが扱う項が変わらない場合に限って書き換える
- Rattle のフォーマッタは「出力が入力と同じトークン列・同じ抽象構文である」ことの検査を証明している。一方で "The layout rules have no spec, so changing one needs no new proof but its safety."

### 3.7 開発ループと計測ツール

- 速い反復モードごとに、何を保証するかを書く: `.dev` (変更分だけ再検査、判定なし)、`--unproved --incremental --watch` (保証なし)
- O3 では、最適化を諦めた関数・パス・理由を `--notes` で出す
- tracer / frames / profile / stack-depth は、どれも「証明の対象外」と明記している。実行ファイルのコピーを使い、元のプログラムは変えない

---

## 4. 性能とベンチマーク

### 4.1 数値の扱い

- **数値には暫定であることと、古くなりうる理由を付ける。** "All figures here are preliminary … run again before you quote one." "**Costs move within days here. Measure again on the tip before you engineer anything.**"
- **目標と実測を区別する。** "10x faster debug builds than Rust" や "<100ms" は "aims for" と書かれた目標で、リポジトリ内に実測値は見つからなかった

### 4.2 公平な比較

- **チューニング用と評価用のデータを分け、漏れがあれば開示する。** "we report results on a held-out set of 42 public files that we did not tune on." ただし "we timed most of them before the last changes … One change came from those timings" とも書いている
- **偏りを両方向に列挙する。** 「相手に有利な点」(こちらは毎回アロケートする、プロファイルなしでビルドした) と「こちらに有利な点」(Zen 5 でチューニングした) を並べている
- **比較相手は最良の状態で比べ、出荷時の状態も並べる。**
  - libdeflate は GCC と Clang の速い方を使い、`-O3 -march=native -flto` と、このベンチマークのプロファイル付きでビルドしている
  - lean-zip は出荷時の版と PGO 版の両方を載せている
- **同じ仕事どうしを比べ、出力が一致することも確かめる。** チェックサムを外した raw deflate で比べ、すべての計測呼び出しの出力を検査する。Embree は完全なレンダラーではないので、こちらのパストレーサの C++ 移植版を比較対象にしている

### 4.3 計測の方法

- **学習効果とキャッシュの影響を管理する。** "No process codes a file twice, since the branch predictor and the allocator would learn it"。同じファイルを繰り返す warm な計測と、新しいプロセスでの fresh な計測を両方報告する
- **統計の取り方を明記し、ばらつきも出す。** 中央値の中央値、入力をまたいだ幾何平均、繰り返しの順序の入れ替え。"Speeds moved by about 5% either way between repeats."
- **共有マシンでは前後に並べて測り、範囲で示す。** 負荷に影響されない指標 (ピークメモリ、カーネルのステップ数) を併用する
- **マシンの状態と入力をすべて記録する。** `lscpu`、transparent huge pages、CPU のスケーリング設定、バイナリの sha256、計測前後の負荷。入力は SHA-256 で固定する
- **取得・ビルド・計測を 1 本のスクリプトにまとめ、そのコストも書く** ("about 35 hours of one core")。ベンチマークは CI の外に置き、コミットメッセージに書いた数値を再現できるようにする

### 4.4 負けを載せる

- "On fresh 4 KiB pieces, every codec but lean-zip is faster than all of ours." 小さいシーンでは Embree の 1.2〜1.6 倍かかる。信頼につながり、次に取り組む場所も示す

### 4.5 速さと正しさを分ける

- **速度だけに効く入力は、挙動を変えられない設計にする。** プロファイルについて "a stale or wrong one costs only speed"。特殊化については "No choice can make code wrong."
- **ヒューリスティックは証明の外に置く。** 下手な分割は描画を遅くするだけで、誤らせはしない
- **速くしてから証明する。** "Run, test and time before proving." "Measure each trick alone, and drop what is within noise before proving it." 証明は一番高くつくので、効かない最適化には使わない
- **素直な版と速い版を同じ契約で並べる。** 速さの代償として、証明の手間がどれだけ増えるかが見える

### 4.6 定数と予算

- 調整する定数は、計測してから決め、その計測を文書に残す (`THREAD_START_MICROS`: 48 コアでスレッドの作成に約 35 µs、回収に約 35 µs)
- スタック予算のテストは、厳密な値を固定せず、余裕のある下限で守る。"No test pins a frame's size: such a test would break at every move of the toolchain."
- 計測ツール自身のコストと弱点も書く。tracer のプローブは 1 回 36 ns。frames の推定は "about 97%" で、"A timer's sample lands just after the slow instruction"

---

## 5. コンパイラの内部構造と設計記録

### 5.1 構造

- **各パスの README の節を揃える。** Big ideas / What is proved / What the proofs don't show / Limits / Reading order
- **解析パスは信頼せず、出力を検査する。** 借用チェッカーは "It isn't trusted: a mistake here costs a good program or a missing proof, never a false theorem." 賢い解析を入れても、失うのは完全性だけで、健全性は失わない
- **入力は境界で一度だけ検査し、後段の読み手が失敗しないようにする。** "This crate tests them once, and then its readers can't fail."
- **最適化の選択は信頼せず、結果を検証する。** "The last step compares. It works out the MIR that the executable has to be the code of, so hints, plans and object files needn't be trusted." 3 つのコード生成器は "one ABI, one linker and one theorem" を共有するので、互いに混ぜたり、代わりに使ったりできる
- **インクリメンタル化の仕組み:**
  - 関数本体は別に構文解析する
  - 位置は項目の先頭からの相対で数える ("editing another item changes no body")
  - クエリエンジンは red-green 方式で、"A query never waits for another"
  - `.rti` にはジェネリックとインラインの本体だけを残す
- **Zig 流の data-oriented design で、再帰を使わない。** 型は表へのインデックスで、構文木は 1 本の詰まった配列。"Nothing recurses … So code can nest to any depth."。スレッド間で interner を共有しない
- **素直な参照フロントエンドを持つ。** 速さより読みやすさを優先し、AnTT で書いて、既知の欠陥の一覧も持つ

### 5.2 設計判断の記録 (`antt/docs/parallelism.md`)

- 問い → 調査 (Lean の実装をソースの行番号まで引用) → 提案 → 分岐点 → 決定 → 実装後の計測、の順で書く
- 「独立した 2 つの分析が同じ形に至り、1 か所で分岐した」という書き方をする
- **捨てた案も残す。** "*A road not taken: each block an arena of its own.*"
- 決定は記号付きで列挙する: "The rulings: (a) appendable while read … (b) … (c) …"
- 最終的にどちらの案でもない形で決着したことも記録する: "*Closed another way than either variant.*"
- **作らなかったものにも理由を書く。** "Not built, by choice: the `loom` model … reversible by a `cfg(loom)` test file."
- **各主張をテストに結び付ける** (`schedule_oracle.rs` を `-j` 1 / 4 / 16 / 64 で回す)
- 仕様には番号付きの原則 ("**Forced solutions only.**" "**Wait, never retry**") と、変わらない節番号を付ける。コードのコメントは節番号を引用し、コードと仕様を双方向にたどれるようにする

---

## 6. 言語設計の理由 (Rust との差分)

| 選択 | 内容 | 理由 |
|---|---|---|
| デフォルトで線形型 | `Drop` で affine、`Copy` で複製可。線形型の値は `await` をまたげない | ロックのガードやトークンのような義務を証明できる (推測)。ダイアレクトでは `implicit_drop` を有効に戻す |
| panic は abort | unwind しない。`SIGILL` で終了 | MIR と証明に unwind の分岐がなく、借用チェッカーとバックエンドが単純になる (推測) |
| 単相化は任意 | Swift のように、1 回コンパイルしてサイズとメソッドを実行時に渡せる | 検証が 1 回で済み、コンパイルが速い。代償として、巨大な型や深すぎる型は実行時に abort しうる |
| 動的サイズ型なし | `&[T]` や `Box<dyn Trait>` は 2 ワードのライブラリ構造体 | 実行時にレイアウトを決めるので、すべての `T` にサイズが必要 |
| Pin を言語に組み込み | フィールドに `pin` を付ける | 安全性を `unsafe` な API ではなく型検査で強制する |
| 名前付き impl | `impl Ord for Point as ByX`。`Set<ByX>` と `Set<Point>` は別の型 | newtype を作らずに複数の法則を満たす実装を持て、coherence も保てる |
| クロージャの契約 | `F: Fn(u8)` の呼び出しには `requires` の証明が要る。`Unconditional` で外せる | 高階関数のコードを証明可能に保つ |
| `Mutex<T, Leveled>` | 上位のレベルから順にロックすることを証明すれば、デッドロックしない | 必要なときだけ証明のコストを払う (Leino らの手法) |
| `Relaxed` を acquire/release 扱い | `Relaxed` がなく、フェンスは `SeqCst` だけ。エイリアスのモデルもない | プログラム論理が単純になり、x86-TSO ではほぼコストがない (推測) |
| SIMD の演算は証明不要 | 整数はラップし、各レーンは NaN になりうる | ベクトルのコードを書きやすく保つ |
| Rust ダイアレクト = 設定の表 | モジュールごとの設定のレコード。edition で埋め、ダイアレクトで上書きする。後段のパスは設定しか見ない | 段階的に導入でき、各設定は実装ファイルを指す 1 つの真偽値。検証される中核はダイアレクトによらず同じ |
| 法則のある比較とゆるい比較を分ける | ダイアレクトの `PartialEq` などは `LooseOrd` を意味する | 証明は trait の法則に頼れ、既存の Rust コードも壊さない |

設計の理由は、ほぼ次の 3 つで説明できる (推測)。

- **証明のしやすさ:** 線形型、panic=abort、エイリアスのモデルなし、`Relaxed` を acquire/release 扱い、ダイアレクトを脱糖で実現
- **コンパイル速度:** ジェネリクスの共有、本体の分離、red-green エンジン、平たい表
- **信頼ベースの小ささ:** 信頼しない解析とその検査、最適化の事後検証

解決していないトレードオフは、README の Open questions に隠さず並べている。

---

## 7. 他言語の資産の取り込み

- **結論の命題だけを、取り込み先の言語で小さく書き、翻訳器を信頼しなくて済むようにする。** "We state the hypothesis in about 50 lines over AnTT's own real numbers, so you don't have to trust Lean or our translator." 翻訳器のバグは検査を失敗させるだけで、誤った結果を通すことはできない。取り込む量が 1.4 GB あっても、信頼する範囲は人が読める量に収まる
- **ソースのテキストではなく、エラボレート済みやコンパイル済みの形から翻訳する。** Lean はコンパイル済みの宣言のダンプから、Agda は "elaborated internal syntax" から翻訳する。暗黙の引数やインスタンスは解決済みなので、2 つ目のフロントエンドを書かずに済む
- **厳密な版と読みやすい版の 2 つを作り、両者の一致を検査する。** 厳密な版について "all but one of some 516,000 passed"。最後の比較 (`held`) は "a test by a translator that nothing has checked, not a proof" と、証明ではないことを明記している
- **意味の違いと、本体を差し替えた定義を一覧にする。** 「何が意味を固定しているか」の列を付ける (例: `Real.pi` は `cos_pi_div_two` で特徴づける)
- **件数・カバー範囲・資源を全部出す。** "88 of 230,940 theorems"。ターゲットごとに時間・メモリ・ディスクを載せ、公開サイトからは実行していないことも書く
- **1 本のスクリプトで、名前付きのターゲットと単一の判定を出す。** 小さな `small` ターゲットがある。失敗が成功に読み違えられないよう、`PASSED` と終了コード 0 はすべてが通ったときだけ出す
- **取り込み用の補助ファイルは素朴な表にする** (名前の対応、綴り、上書き、開く/閉じるのリスト)。再生成しても手作業の修正が残る
- **検査が通ったものだけをコミットし、通らなかったものは理由付きの作業リストにする。** 例: 2,613 件生成、2,531 件受理、43 件拒否
- **目的に応じて移植の深さを選ぶ。** 基盤となるライブラリは公理なしで手移植し、上流の行を引用する ("`Insert.lean:83`")。Mathlib 全体は古典論理の公理を使って自動移植する
- **他プロジェクトの定理は「骨格だけ」借り、自前の小さな参照仕様で証明し直す。** その仕様は本物 (zlib) に対してテストする
- **2 つの言語で書いたモデルは、片方を正とし、もう片方をファイル単位で写す。両者の差は前提として書く。** "No check here shows that a definition means the same as its Lean twin". 脅威モデルにも "assume that the AnTT version is equivalent" と明記している

---

## 8. 形式モデルの作り方 (x86 / Linux)

- **主張は片側のシミュレーションにする。** "whatever a real system does, some run of `x86 cfg` does too, up to the first stuck state or failed assumption." 過大近似は証明にとって安全。逆向きは成り立たないことも明記している ("One-sided")
- **主張の冒頭に "Main limits" を置く。** "**Tested, not proved.**" "**Not free of errors.**" "**Silent on side channels.**" "**Not enough to confine a guest.**"
- **マニュアルより強い前提には番号を振る (A1〜A49)。** 主題ごとの対応表を作り、ソフトウェアが破りうる前提には † を付ける。Linux 側は L / U などの系列に分け、下流の主張は使う番号を引用する
- **証拠のレベルを 2 つに分ける。** `manual` (ベンダーのマニュアル) と `measured` (チップでのテストで確定させた結果)。確定の基準を数字で書く: "settled for a family on 20 distinct cases and none against... and a race on 10,000 rounds"
- **非決定性は名前付きの `Choice` で表す。** `Profile` で never / may / always を選び、チップごとの `Standing` で絞り込む。各選択肢はマニュアルの節を引用する。チップ系列への特化は「より狭いプロファイル」にすぎず、プロファイルを広げると遷移が増えるだけであることを定理 (`ProfileMonotone`) で示している
- **モデル化しない挙動は、未定義ではなく、理由付きの `stuck` にする。** `| stuck (reason : Unmodelled)`。証明は「プログラムが stuck にならない」ことを示すので、推測に頼らずに済む
- **カバー範囲の文書を 4 つの節に分ける。** Modelled / Stuck / Looser than a manual / Narrower than a manual
  - Looser は安全だが、証明の妨げになりうる
  - Narrower は前提ではない。チップがそれを外れたら主張が偽になる
- **教科書のモデル (x86-TSO) からの逸脱を目録にする。** 各項目に、モデルでどう扱うか (Choice / 固定の規則 / 前提 / stuck) を書く
- **モデルに入れなかったチップのバグ (エラッタ) を一覧にする。** 回避策のあるものとないものに分ける
- **各定理が何を言っていないかを書く。** "No theorem says that the machine reaches what the reference allows." エンコーダとデコーダが同じ誤りを共有すれば証明は通ってしまうので、そこは XED と実チップを証拠にしている
- **独立した複数の方法で検証する。**
  - 実チップでのファズ
  - objdump や XED との比較
  - Linux 6.18 の実ビルドとの比較 (1 ラウンドで 5 万回以上のシステムコール)
  - Claude によるレッドチーミング
  - **規則をわざと壊したモデルでデモを走らせ、デモがテストとして弱いことを自ら確認して公表している:** "many runs still passed. None noticed when arithmetic never set the parity flag."
- **実行可能なモデルを作って実ソフトウェアを走らせる。ただし、それが何を示すかに限定を付ける。** インタプリタはセマンティクスと一致することが証明されている (`InterpreterExact`)。一方で "A run shows that the model can run the program, not that the program is correct"
- **小さな end-to-end の利用例を付ける。** x86-demo の検証済みコンパイラは、前提を全部列挙し、自分の定理の穴まで指摘している ("the theorem would also hold of a compiler that works out the value itself")
- **証明していない事実の出所を NOTICE に書く。** XED のデータ、Linux や KVM のソース、チップの出力に合わせて決めた定数

---

## 横断的なまとめ

8 つの観点を通して見えるのは、前回の 6 原則 ([PRACTICES.md](PRACTICES.md) の 0 節) を補う次の考え方。

1. **信頼する部分と、検査すれば足りる部分を分ける。** 賢いもの (解析、最適化、ヒューリスティック、翻訳器、AI が書いたコード) は信頼せず、出力を小さな検査器に通す。失敗しても損をするのは完全性や速さだけで、正しさは損なわない
2. **人が読むのは小さな主張だけにする。** 最上位の定理は 1 行。数学の命題は 50 行。読むべきファイルを名指しする
3. **「言っていないこと」を言う。** 主張しないこと、意味のない実装でも満たせること、テストした範囲としていない範囲、人が読んでいない範囲、負けたベンチマーク
4. **品質を数で測る。** メッセージを貼り戻せるか、食い違いを指せるか、検査網が故障を何割捕まえるか、残っている誤りの推定、ベンチマークのばらつき
5. **エージェントを書き手、攻撃者、読み手のすべてとして設計する。** 見せないテスト、敵対的な作者の想定、貼り戻せる出力、短い出力

## 持ち帰りチェックリスト (追加分)

**仕様**
- [ ] 遅くて読める参照実装を仕様にし、最上位の主張は 1 行にする。読むべきファイルを名指しする
- [ ] 許される自由度 (順序・アルゴリズム・丸め・許容誤差) を列挙する
- [ ] 「怠惰な、あるいは敵対的な実装でも通るか」を問い、わざとバグを入れて仕様が拒否するか確かめる
- [ ] ヒューリスティックには仕様を付けず、狭い検査の関門に通す
- [ ] 「主張しないこと」を書く

**AI エージェント**
- [ ] 仕様・規則・テストを先に用意し、テストの半分はエージェントに見せない
- [ ] 攻撃と監査はキャンペーン単位で行い、規模・発見数・取り逃しを記録する
- [ ] 主張に (run) / (read) / (argued) のタグを付ける。人が読んでいない範囲を公表する

**エラーと開発体験**
- [ ] メッセージは型付きのデータとし、改名しないコードを付ける。テキストは描画にすぎない
- [ ] 終了コードで「あなたの誤り」「上限」「ツールのバグ」を分ける
- [ ] 出力は貼り戻せる形にし、貼り戻せる率を計測する

**性能**
- [ ] チューニング用と評価用のデータを分け、偏りを両方向に書き、負けも載せる
- [ ] 比較相手は最良の状態でビルドし、出力の一致を検査する
- [ ] マシンの状態と入力のハッシュを記録し、1 本のスクリプトで再現できるようにする
- [ ] 速度だけに効く入力は、挙動を変えられない設計にする

**設計記録**
- [ ] 問い・先行例の調査・捨てた案・決定・実装後の計測を残し、主張はテストに結び付ける

## 主な参照先

| 観点 | ファイル |
|---|---|
| 仕様 | `rattle/examples/{exprc,zlib,ray_tracer}/README.md`, `skills/rattle/references/large.md`, `rattle/docs/THREAT_MODEL_DETAILS.md` (Contracts that mislead), `rattle/tests/programs/README.md` |
| AI エージェント | `antt/docs/soundness-record.md`, `rattle/docs/THREAT_MODEL_DETAILS.md` (How it has been tested), `antt/tools/{statement-faults,second-reading,paste-back}/README.md`, `antt/docs/native-extensions.md` |
| エラーと開発体験 | `antt/docs/elaborator/messages-as-data.md`, `antt/docs/elaborator/codes/`, `antt/docs/primer-goals.md` §2.5, `antt/tools/long-mismatches/README.md`, `rattle/tools/format/README.md`, `antt/crates/antt-lsp/src/lib.rs` |
| 性能 | `rattle/examples/zlib/benchmark/README.md`, `antt/bench/README.md`, `antt/docs/slow-checks.md`, `antt/tools/nesting-floor/floor.py`, `rattle/compiler/backend/README.md` |
| コンパイラと設計記録 | `rattle/compiler/*/README.md`, `rattle/compiler/engine/src/lib.rt`, `antt/docs/parallelism.md`, `antt/docs/elaborator/README.md` |
| 言語設計 | `rattle/docs/GUIDE.md`, `rattle/docs/REFERENCE.md`, `rattle/tests/dialect/README.md`, `rattle/tests/programs/orders/README.md`, `rattle/RELATED_WORK.md` |
| 取り込み | `antt/mathlib/{README,GUIDE,DETAILS,TRUST}.md`, `antt/mathlib/tools/translate/README.md`, `antt/tools/agda2antt/README.md`, `antt/port/*/README.md` |
| 形式モデル | `x86-model/x86/docs/{CLAIM,COVERAGE,MEMORY,ERRATA,THEOREMS}.md`, `x86-model/x86-user/docs/CLAIM.md`, `x86-model/x86-run/README.md`, `x86-model/x86-examples/README.md` |
