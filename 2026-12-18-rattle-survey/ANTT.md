# AnTT: Rattle の証明系はなぜ Agda ではないのか

Rattle の契約と証明を書く証明支援系 AnTT を、Agda と比べながら読んだメモ。対象は [anthropics/rattle](https://github.com/anthropics/rattle) の commit `3237c14`。

[README.md](README.md) で扱った概要 (cubical type theory であること、Mathlib の翻訳、Aeneas による検証) と、[PRACTICES.md](PRACTICES.md) / [PRACTICES-2.md](PRACTICES-2.md) で扱った話題 (エージェント向けのメッセージ、終了コード、「捨てるべき癖」の表) は繰り返さない。

出典は主に次の文書。パスはリポジトリのルートからの相対パス。

- `antt/README.md`
- `antt/docs/overview.md` (README の長い版。信頼ベースと他のシステムとの比較がある)
- `antt/NOTICE.md`
- `skills/antt/SKILL.md`
- `rattle/README.md` (Bootstrapping)
- `rattle/docs/THREAT_MODEL.md`

文書が理由を明言していない所は、設計目標と Agda との差から読み取り、(推測) と付けた。

## 1. AnTT とは

- 述語的な Cartesian cubical type theory を実装した証明支援系で、Rust で書かれている。
- 直接の着想元は Cubical Agda と cooltt。ほかに redtt、cctt、smalltt、elaboration-zoo に負っている (`antt/NOTICE.md`)。
- overview は自身を "a small Agda with Rust's modules and tactics as terms" と要約している。
- 構文は Agda に近いが、`AGENTS.md` は "Neither is Rust, Lean or Agda" と念を押している。

## 2. なぜ Agda ではないのか

### 2.1 型検査とは別のカーネルが要る

- overview の比較表では、Cubical Agda の行は「カーネルなし。型検査器が 52,925 行」で、別の実装による再検査も「なし」となっている。
- AnTT には、エリミネータだけを使いメタ変数を持たない小さなカーネルがある。エラボレータやタクティクが作った項は、すべてこのカーネルが検査し直す。
- エラボレータ (約 41 万行) に誤りがあっても、型の合わない項はカーネルを通らない。ただし、どの命題が証明されたことになるかは変わりうる。
- Rattle が借用チェッカーと証明生成器を信頼ベースから外せるのは、この再検査があるからだ (`rattle/docs/THREAT_MODEL.md`: "The borrow checker and proof generator are not trusted, since AnTT checks their output")。
- 遅いが証明済みのカーネル (`kernels/proved`) もある。Rust のコードを Charon と Aeneas で Lean に移し、「公理を使わずに受理した定義の集まりにはモデルがあり、⊥ を証明しない」ことを証明した。証明自体は未公開。
- (推測) Rust で書いたことが、Aeneas を通すこの経路を可能にしている。

### 2.2 利用者はエージェント

- README には "designed for large-scale verification projects consisting primarily of agent-authored code" とある。
- 暗黙引数とインスタンスの解決は、注釈が増えても予測しやすいアルゴリズムを選んでいる。
- 推論は Miller パターンに限り、"by design no guess outside a tactic's call"。
- タクティクは双方向型検査の検査規則か合成規則として実装され、項の位置に書く。Lean と違い、書き換わるゴール状態を持たない。

### 2.3 規模

- 宣言単位のタスクとしてスレッドプールで並列に検査する。キャッシュも宣言単位で、依存先が変わらなければ再検査を省く (early cut-off)。
- 定義は既定で不透明 (opaque) にしている。予期せず展開されると、その宣言のキャッシュが使えなくなるからだ。
- Mathlib のほぼ全部 (23 万を超える定理) の翻訳を、16 コアで約 6 分で検査する (暫定値)。
- 古い版の Rattle のロジック (5 万 2 千宣言) は、空のキャッシュから 8 並列で 1 分以内に検査できた。

### 2.4 ライブラリとして組み込める

- AnTT は Rust のライブラリで、ホストがモジュール・構文・タクティクをプラグインとして足せる。
- `rattle` の実行ファイルは AnTT を静的リンクしている。
- ブートストラップでは、AnTT で書いた小さな Rattle コンパイラ (参照用のフロントエンドと、単純で検証済みのバックエンド) を AnTT が実行し、本物のコンパイラをビルドする。
- 最終的な `rattle` 実行ファイル自体は検証されていない。それに自分のバックエンドの証明を検査させないよう、その証明を AnTT 単体で検査し直す (`rattle/README.md` の Bootstrapping)。

### 2.5 (推測) Lean ではなく cubical を選んだ理由

- cubical type theory では、関数外延性 `fun_ext` が公理ではなく定理になる。
- AnTT には `Prop` がないので、∃ は Σ の切り詰め `∥ … ∥₁` で表す。
- Rattle のロジック・標準ライブラリ・コンパイラは公理を 1 つも使っていない (`rattle/docs/THREAT_MODEL.md`: "Our logic, standard library and compiler don't opt into any")。
- commit `3237c14` の `rattle/` 以下を grep すると、`fun_ext` を含む `.antt` / `.rt` ファイルは 269、`∥` を含むものは 141 ある。`ua ` を含むものは 7 で、univalence 自体はほとんど使われていない。
- まとめると、公理を使わずに外延性と商が手に入り、しかも閉じた項が計算できる (だからブートストラップでプログラムを実行できる)。この組み合わせが cubical を選ぶ理由だと読める。

## 3. Agda からの変更点

### 3.1 足したもの

| 機能 | 中身 |
|---|---|
| 別のカーネル | エリミネータだけでメタ変数を持たない。`antt-core` が完成した項を再検査し、`--kernel both` なら 2 つのカーネルの両方で検査する |
| 証明済みのカーネル | 2.1 を参照 |
| 項としてのタクティク | `rw`, `simp`, `grw`, `omega`, `cc`, `grind`, `grind_qf`, `search`, `hlevel`, `reify`, `first_of`。`ring` と `linarith` はタクティクではなく、AnTT で書いたソルバー (`lib/solver`) |
| 展開の制御 | Gratzer らの controlled unfolding。定義は既定で不透明で、`unfolding`、`unfold … in`、`abbrev`、`unfoldable` で開く。README は、Lean の `opaque` やモジュールより柔軟で、`@[irreducible]` のような場当たり的なヒントでもないと説明している |
| ネイティブ拡張 | 大きな自然数・文字・文字列を Rust で計算する。意味は AnTT のモジュール `Prim.Native.<Name>` が定め、Rust の実装がそれと一致することは契約として信頼する。カーネルは Rust の答えをモジュールの定義と照合しない (`antt/docs/native-extensions.md`) |
| 公理の管理 | `axiom` は、プロジェクトが名前で許可しない限り拒否される。公理に依存する判定は `accepted` ではなく `accepted:with-axioms` になり、`antt report` が一覧を出す。排中律と選択公理は組み込みだが、使うにはオプトインが要る |
| モジュール | Rust 風の `use`, `from`, `pub`, `mod`。名前付きブロック、適用されたモジュール、マウントしたライブラリ |
| 空の型での η | 添字も構成子も持たないデータ型 (⊥ など) の要素どうし、`¬ A` の証明どうしは定義的に等しい。`Prop` の証明無関係性の一部を代わりに担う |
| cooltt と Cavallo–Harper から | cofibration、extension type、V 型、添字付き高次帰納型 (商と切り詰め) |
| 道具 | `report` (JSON 出力)、`interface` (段階的なビルド用)、`lsp`、`fmt`、`antt-core` |

### 3.2 変えたもの

- **区間:** Cartesian の区間を使い、接続 (connection) と反転を持たない。Cubical Agda は De Morgan 区間を使う (記憶による。overview に書かれているのは、AnTT がこの 2 つを持たないことだけ)。
- **再帰:** 関数はエリミネータに翻訳されるので、カーネルは停止性・正値性・網羅性の検査器を持たない。データ型の宣言の文法が、厳密に正のデータ型しか書けないようにしている。許される再帰は構造的再帰だけで、それ以外は `WellFounded.fix` か fuel を使う。
- **推論:** 2.2 を参照。
- **構文:** `λ x. e`、`◌+◌`、`[ 1, 2 ]` (空白が必須)、`Type 0` (累積性なし)、`(x : A) × P x`、`p.0`、`elim e [ … ]`。全体の対応表は `skills/antt/SKILL.md` にある。

### 3.3 外したもの

overview は外したものを 3 種類に分けている。

| 区分 | 外したもの |
|---|---|
| 設計上の判断 | `Prop` と証明無関係性、K と UIP、累積性、接続と反転、型強制、タクティクスクリプト、マクロとリフレクション、`with`、コパターン、`deriving` (代わりに `hlevel` を使う) |
| 未実装 | 帰納・帰納型、帰納・再帰型、AnTT で書くタクティク |
| 回避策がある | 入れ子型 (相互再帰の複製か、ライブラリの不動点)、余帰納 (M 型)、一般再帰 (整礎再帰か fuel)、Lean からの取り込み (手で移植するか、別の翻訳器を使う) |

入れ子型を書けないことは Rattle の言語設計に表れている。`Vec<Node>` を持つ型は `Node-list` という複製の型を使って表す ([LANGUAGE_DESIGN.md](LANGUAGE_DESIGN.md) §9.4)。

## 4. 代償として書かれていること

- **新しすぎる:**
  - AnTT 自体は 3 か月目のシステム。
  - 本番用のカーネル、証明済みのカーネル、エラボレータの中核は、どれも「数日」しか経っていない。
  - 人がカーネルを 1 行ずつ読んだことはない。
- **"wrong yes" の記録:**
  - 8 月 31 日以降、幹のブランチで 591 件見つかった。数は下限。
  - そのうち偽の命題が検査を通ったのは 31 件で、内訳はカーネル 5 件 (本番 4、旧 1)、エラボレータ 5 件、キャッシュ経由 21 件。8 件が未解決。
- **理論全体の無矛盾性:**
  - V 型と合成型の規則、空の型での η、各部分の組み合わせは、どの公刊済みの定理にも含まれていない。
  - そのため、全体が無矛盾だと述べる定理はない。
  - 排中律と選択公理がこの規則と無矛盾であることも、「期待される」だけで証明されていない。
- **キャッシュが一番弱い:** 重要な判定には、空のキャッシュフォルダか `--no-cache` を使うよう勧めている。

## 5. AnTT から学べること

1. **「探索は信頼せず、検査器だけを信頼する」をすべての層で繰り返す。**
   - エラボレータとタクティクに対するカーネル。
   - 借用チェッカーと証明生成器に対する AnTT。
   - O3 の探索に対する証明済みの検査器 ([LANGUAGE_DESIGN.md](LANGUAGE_DESIGN.md) §12.4)。
   - ブートストラップの最後に、証明を AnTT 単体で検査し直すこと。
   - どれも de Bruijn 基準を何度も適用したものだ。
2. **速い実装と、遅いが証明済みの実装を並べて差分テストする。**
   - 本番用の `kernels/judge` と証明済みの `kernels/proved` は、140 万問で同じ判定を出した (後者が答えなかった 8 問を除く)。
   - バックエンドの baseline と O3、参照用のフロントエンドも同じ構図だ。
3. **検査器そのものをミューテーションテストし、弱いところも数字で出す。**
   - 古いカーネルに仕込んだ 1,553 個の欠陥のうち、1,537 個を検出した。
   - エラボレータでは、仕込んだバグが効いた 112 件のうち 41 件を何も検出できず、そのうち 25 件は書かれたとおりに読むと偽の命題を受理した。
4. **信頼ベースを行数つきで表にし、他のシステムも同じ基準で比べる。**
   - overview は "Hold the alternative to the same bar" と書き、Lean・Agda・Verus のカーネルの規模、健全性の記録、再検査の手段を同じ表に並べている。
   - Lean には 25 の外部検査器があり、この点では "the strongest here" だと認めている。
5. **インクリメンタルビルドのキャッシュも健全性の一部として扱う。**
   - 偽の命題 31 件のうち 21 件がキャッシュ経由だった。
   - 定義を既定で不透明にしているのは、抽象化のためだけでなく、キャッシュを効かせるためでもある。
6. **型理論は、使う側の要求から選ぶ。**
   - Rattle が必要としたのは、公理なしの外延性と商、計算できる閉じた項、小さなカーネル、Rust からの組み込みだった。
   - (推測) その要求に合う既製の証明系がなかったので、自作したと読める。

## 参照先

リンクは commit `3237c14` に固定してある。

| 観点 | ファイル |
|---|---|
| 概要と特徴 | [`antt/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/README.md) |
| 信頼ベース、攻撃の記録、他のシステムとの比較 | [`antt/docs/overview.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/overview.md), [`antt/docs/soundness-record.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/soundness-record.md), [`antt/docs/soundness-ledger.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/soundness-ledger.md) |
| 着想元 | [`antt/NOTICE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/NOTICE.md), [`antt/docs/sources.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/sources.md) |
| Agda / Lean との書き方の差 | [`skills/antt/SKILL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/skills/antt/SKILL.md) |
| ネイティブ拡張の契約 | [`antt/docs/native-extensions.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/native-extensions.md) |
| 並列検査とキャッシュ | [`antt/docs/parallelism.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/docs/parallelism.md) |
| Rattle 側の信頼とブートストラップ | [`rattle/docs/THREAT_MODEL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md), [`rattle/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/README.md) |
