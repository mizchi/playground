# Rattle の言語設計の工夫

[anthropics/rattle](https://github.com/anthropics/rattle) (commit `3237c14`) を、言語設計の視点で読み直したメモ。[README.md](README.md) の「言語としての Rattle」と [PRACTICES-2.md](PRACTICES-2.md) の §6「言語設計の理由」で扱った基本 (契約の構文、線形型、panic=abort、単相化は任意、名前付き impl の概要など) は繰り返さず、その先の工夫を集めた。

出典は主に次の文書。パスはリポジトリの `rattle/` からの相対パス。

- `docs/REFERENCE.md`
- `docs/GUIDE.md`
- `docs/MACROS.md`
- `RELATED_WORK.md`
- `compiler/proving/statements/README.md` (契約リファレンス)
- `library/core/README.md`
- `tests/programs/orders/README.md`
- `compiler/borrowck/README.md`
- `logic/assembly/README.md`
- §12 だけはバックエンドの文書 (§12 の冒頭に列挙)

文書に書いていない理由を補った所には (推測) と付けた。

## 全体像

Rattle の言語設計は、次の 4 つの方針でほぼ説明できる。

1. **一つの意味に糖衣を重ねる。** 契約は「実行についての述語」1 つで、`requires` や `#[total]` はその書き方の一つにすぎない (§1)。
2. **証明にしか要らないものも、言語の要素として書かせる。** ゴースト引数、ゴーストフィールド、スナップショット、ゴースト状態を、型や値として書く (§5)。
3. **起こりうることは型か契約に出す。** IO、停止、panic、ヒープ枯渇、キャンセル、NaN、ハッシュ衝突を、暗黙の前提にせず書かせる (§2〜§4, §7)。
4. **信頼するものを小さくし、信頼しない部品を明示する。** 借用チェッカーやクロージャの推論は間違っても嘘の定理にならない位置に置く (§10)。

## 1. 契約は 1 つの `spec`、句は糖衣

関数の契約は、実行 (run) についての任意の述語 `spec` 1 つで表される。`requires`、`ensures`、`#[total]` などの書き方は、すべてこの `spec` に脱糖される (`compiler/proving/statements/README.md`)。

```rattle
fn divide(x: u8, y: u8) -> u8
    spec {
        λ run. total (λ _ _ _. no_effects) (λ _ _ y. 0 < y) run (λ _ x y result. result ≡ x / y)
            × partial (λ _ _ _. any_effects) (λ _ _ _. ⊤) run (λ _ _ y _. 0 < y)
    }
```

`partial allows pre run post` は 3 つの条件を取る。

- `allows`: 呼び出しがしてよい操作
- `pre`: 事前条件
- `post`: 戻ったときに成り立つ条件

`total` は `partial` に「停止する」を加え、`total_if` は「ある条件の下で停止する」を加える。

| 書いたもの | 脱糖後 |
|---|---|
| 何も書かない | `partial any_effects ⊤ run ⊤` |
| `requires { P }`, `ensures { Q }` | `partial any_effects P run Q` |
| `panics_only_if { K }` を追加 | `partial (panics_only_if K) P run Q` |
| `total_if { T }` を追加 | `total_if T (panics_only_if K) P run Q` |
| `ghost x: { X }` | spec 全体を `(x : X) → ..` で包む |

工夫は次の 3 つ。

- **複数の triple を並べられる。** 上の `divide` は「`y > 0` なら停止して商を返す」と「どの入力でも、戻るなら `y > 0` だった」の 2 つを持つ。呼び出し側はゴースト引数 `triple` でどちらを使うか選ぶ。
- **条件はパラメータを名前で束縛する。** 1 つの λ で全パラメータを名前か `_` で並べさせるので、パラメータの順序を入れ替えても契約の意味は変わらない。
- **マークも同じ意味論に落ちる。** `#[total]` は「境界 (bound) のメソッドがすべて停止するなら停止する」という `total_if` に脱糖される。ジェネリックな関数の停止性は、渡された impl の停止性に条件付きになる。

## 2. 効果 (effect) を契約で書く

### 2.1 何も書かなければ IO しない

契約を書かない関数は「未定義動作なし、引数か static 経由以外の IO なし」を意味する。IO をするには `#[unconfined]` が必要になる。デフォルトを「何でもしてよい」でなく「IO しない」にしたのが出発点。

`#[total]` は IO を含まない。システムコールはブロックしうるので、停止を約束できないからだ。外部関数の公理が「戻る」と言っている場合だけ例外になる。

### 2.2 効果の上限と、モジュール単位の許可表

契約は「何をしてよいか」の上限も書ける。

```rattle
fn len(&self) -> usize
    ensures { result ≡ length self.now }
    spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }
```

禁止できる効果は次のとおり。

- panic
- システムコール
- スレッドの起動
- wait と wake
- ページのマップ・再マップ・アンマップ
- ヒープ枯渇による abort

メモリへの書き込みとアトミック操作は制限の対象外になる。

関数ごとに書く代わりに、クレートの `specs/Allows.antt` にモジュールのパスごとの許可を表で書ける。

| 許可 | 加える効果 |
|---|---|
| `no_more` | なし |
| `heap_aborts` | ヒープ枯渇による abort |
| `fallible_allocations` | ページの操作、wait と wake |
| `allocations` | 上の 2 つ |
| `calls_named [ "openat", "close" ]` | `allocations` と、名前を挙げたシステムコール |
| `unrestricted` | 何でも |

呼び出し先の許可が呼び出し元以下なら、新しい証明責務は生じない。そうでなければ `-effects` というゴールが出る。ケーパビリティをコードの位置ごとに割り当てる仕組みに近い (推測)。

ヒープ枯渇も効果として扱う。`try_` 系のメソッドだけを使えば、「ヒープ枯渇で abort しない」を `limited_to` で証明できる (`tests/programs/allowing/frugal`)。

### 2.3 IO を「システムコールの列」として書く

IO の契約は、そのスレッドが発行したシステムコールのログについての述語として書く。`cat` の例 (`tests/programs/cat/src/main.rt`) から一部を引く。

```rattle
fn write_all(mut bytes: &[u8]) -> Result<(), Errno>
    requires io { specs.Behind io.old bytes.now × (length bytes.now ≤ 4096) }
    always io { specs.Own specs.Copying io.log }
    ensures io { elim result [ Ok _ ↦ specs.Behind io.new [] | Err _ ↦ specs.HasFailed io.new ] }
```

| 句 | 意味 |
|---|---|
| `requires io` | ここまでの呼び出し側のシステムコールについての条件 |
| `always io` | この関数のシステムコール 1 回ごとに成り立つ条件 |
| `ensures io` | 戻ったときのシステムコール列についての条件 |

`always io` は「途中で落ちても、それまでの出力は正しい」を表す。入力が終わらないかもしれない `cat` のような、停止しないプログラムの正しさを書くのに要る形だ。

## 3. 停止と panic を型と契約に載せる

- **マークはクレートのデフォルトにできる。** `#![total]` や `#![never_panics]` をクレートに付け、関数ごとに `total_if` や `panics_only_if` で上書きする。`#![total(derives)]` は、人やマクロが本体を書いた関数を除き、標準の derive・定数・static 内のクロージャだけを total にする。
- **関数ポインタの型が「停止するか」を持つ。** パラメータ `step` には `step-fn-is_total` という真偽値が付き、total な呼び出しはそれが `true` であることを示す。
- **`dyn` は「停止するか」を値として持つ。** `dyn` の値には `CallsEnd` と `CallsNeverPanic` が付き、そのまま格納したり返したりできる。
- **async の「停止」は「各 poll が戻る」の意味。** future が完了することは意味しない。`Future` トレイトのゴースト member `suspends` は「次の poll は必ず pending」を表し、それを await するループの回では減少量 (measure) が減らなくてよい。
- **スレッドローカルの生存も契約に入る。** total な呼び出しは、到達するスレッドローカルが破棄されていないこと (`AreAlive`) を要求する。コンパイラは本体から一覧を推論し、契約に加える。そのため本体を編集すると契約が変わる。

## 4. 参照: `now` / `old` / `new`

`&mut` の契約は `x.old` (呼び出し時の値) と `x.new` (借用が終わる時の値) で書く。`x.new` は「将来の値」を先に名前にしたもので、RustHornBelt の prophecy (参照の最後の値の観測) から来ている (`RELATED_WORK.md`)。

```rattle
pub fn push(&mut self, value: T)
    ensures { self.new ≡ self.old ++ [ value ] }
```

これで `&mut` を受け取る関数を「古い値から新しい値への関数」として書ける。分離論理を書かずに、関数型の仕様で済む。ただし、`requires*` のような星付きの句 (ownership を扱う句) では `x.new` を使えない。

## 5. 証明にしか要らないものを言語に入れる

### 5.1 ゴースト引数・ゴーストフィールド・ゴースト member

| 要素 | 書き方 | 用途 |
|---|---|---|
| ゴーストフィールド | `ghost even: { n % 2 ≡ 0 }` | 型の不変条件 |
| ゴースト引数 | `ghost limit: { ℕ }` | 呼び出し側の `proofs/Invariants.antt` が値を与える |
| トレイトのゴースト member | `ghost value: { Self → ℕ };` | 各 impl が定義し、契約から参照する |
| `prove!` | `prove! { left + right < 256 };` | 本体の途中の事実をゴールにする |

ゴースト引数の値は呼び出し側のソースではなく、`Invariants.antt` (証明側) に書く。実行時のコードに証明用の値が混ざらない。

### 5.2 `Slot<T>` と `Seen<T>`

- **`Slot<T>`** は「`T` 1 個分の場所、フラグなし」。実行時には中身があるかどうかを持たず、契約からは `Option T` に見える。部分的に埋まったバッファを、`MaybeUninit` を使わず安全なコードで書ける。`take` は「中身がある」を `requires` で要求する。

  ```rattle
  pub struct Stack<T> {
      slots: [Slot<T>; 8],
      len: usize,
      ghost packed: { len ≤ 8 × specs.AreFullIn slots 0 len },
  }
  ```

- **`Seen<T>`** はサイズ 0 のスナップショット。`let before = Seen::of(&x)` で、そのときの値を証明のために残す。フィールドに持てるので、コードがもう持っていない値について不変条件を書ける。

  ```rattle
  pub struct Countdown {
      start: Seen<u32>,
      left: u32,
      ghost within: { left ≤ start.1 },
  }
  ```

どちらも「実行時のコストはゼロで、証明には情報がある」型だ。

### 5.3 ゴースト状態をサイズ 0 の値で持つ

`std::algebra` の `Element<A>` は、利用者が定義する代数 (Iris の resource algebra) のゴースト状態を、サイズ 0 の値として持ち回る (`library/core/src/algebra.rt`)。

- `split` で 2 つに分け、`join` で合わせる。
- 「同じ名前の部分は常に合成できる」が、型の不変条件になっている。
- 実行時には何もしない。

`tests/programs/keyed/in_order` では、これを使ってチャネルが 0, 1, 2 をこの順に 1 回ずつ届けることを証明している。並行プログラムの証明に要るゴースト状態を、分離論理の外ではなく、普通の値の受け渡しとして書けるのが工夫だ。

### 5.4 抽象化の境界: モデルと隠れた読み手

- **モデル** (`impl Model`) は、型が契約からどう見えるかを決める。`Vec` はリストに見える。
- **他のクレートからは任意の読み手で証明される。** private フィールドを持つ公開型は、「任意の読み方 (reader)」に対して証明される (hidden part)。他のクレートは内部表現に依存した証明を書けない。
- **セルの中は契約から見えない。** `Cell`、`RefCell`、`Mutex`、アトミック、`Weak` の中身は見えないので、どの 2 つも等しく見える。内部可変性を契約に持ち込まない。

## 6. 線形型と非同期の組み合わせ

線形型 (デフォルト) を、非同期のキャンセルと組み合わせている。

- **`Drop` を持たない future は `finish` で使い切る。** `Future` トレイトには Rust にない `finish(pin self)` がある。`Drop` を持つ future は、完了前に drop すればキャンセルになる。`Drop` を持たない future は drop できないので、完了させて `finish` するしかない。「キャンセルできない future」を型で表せる。
- **キャンセル時の事後条件を書ける。** `canceled { next.new ≡ next.old }` は「完了前に drop されたら、これが成り立つ」を表す。2 枚のチケットを取る処理が「2 枚取るか、1 枚も取らないか」であることを証明している (`tests/programs/cancel`)。
- **線形の値は `await` をまたげない。** future がそこで drop されうるからだ。
- **`match` も線形の値を使い切る必要がある。** すべての腕が線形のフィールドを取る必要があり、panic する腕も例外ではない。`for` ループはイテレータを drop するので、線形の要素は `while let` で取る。
- **本体のない `drop` を書ける。** `fn drop(&mut self);` と書くと「フィールドを drop するだけ」の宣言になり、パターンで型を分解することを許したまま、drop に独自の境界や契約を付けられる。
- **`lock()` と `join()` に `unwrap()` が要らない。** unwind がないので、ロックの poisoning も起きない (推測)。

## 7. トレイトに法則を持たせる

### 7.1 名前付き impl と、順序を持つ型

`impl Ord for Point as ByX` で、同じトレイトの impl を複数持てる。

- **型が impl を持つかどうかは、型の側が選ぶ。** `#[keyed_by(Ord)] struct Set<T: Ord>` は、型が impl を保持すると宣言する。`Set<ByX>` と `Set<Point>` は別の型になり、集合のメソッドは型に入っている順序で動く。
- **宣言しない型は、呼び出しごとに impl を選ぶ。** 文書は「ソートはそうあるべき」と書いている。順序が中身の整合性に関わる型 (集合やマップ) と、呼び出しのたびに順序を選べばよい関数 (ソート) を分けている。
- **出典:** Haskell の named instances (Kahl & Scheffczyk 2001)、OCaml の modular implicits (「コレクションの型に順序を含める」)、coherent explicit dictionary application (`RELATED_WORK.md` の compiler/traits)。
- **2 つの impl が混ざる使い方は拒否する。** たとえば `T: Ord + PartialOrd` で、片方が名前付き impl、もう片方がデフォルト impl になる使い方は書けない。

### 7.2 法則の証明と、契約の意味を証明に決めさせない仕組み

- 手書きの `PartialEq` や `Ord` は、計算する関数を `specs/Impls.antt` に書き、法則 (推移律など) を `proofs/Impls.antt` で証明する。
- **証明は不透明な定義に入る。** 証明の値は不透明な定義に格納され、その型は証明より先に決まる。文書の言葉では「no proof picks what a contract means」で、証明の書き方次第で契約の意味が変わることはない。

### 7.3 その他、Rust と変えたトレイト

| 変更 | 内容 |
|---|---|
| `clone` は元と等しいとは限らない | 各 impl の `is_clone` が関係を述べ、デフォルトでは何も言わない。等しさが必要なら `ExactClone` 境界を使う |
| `clone_from` は final | 全体を clone してから古い値を drop する。バッファは再利用しない |
| `Iterator` の上書きできるメソッドを制限 | 上書きできるのは `size_hint`, `nth`, `nth_back`, `count`, `last` だけ。後の 4 つは `next` と一致することの証明が要る |
| `FnMut` と `FnOnce` はスーパートレイトではない | impl で `Fn` から `FnMut`、`Drop` 付きの `FnMut` から `FnOnce` を与える |
| `final` メソッド | impl ごとの再検証を避ける。大きなトレイトで impl が継承したメソッドを毎回証明するとメモリを食うため |
| 演算子トレイトの member `gives` | 演算子が何を返すかを、トレイトの member で述べる |
| 関数の名前を渡すとクロージャになる | その関数の契約をそのまま持つクロージャとして扱う |

## 8. 数値

- **演算子は証明責務を生み、実行時チェックはしない。** README で紹介済み。
- **符号付き整数は契約の中で `ℤ` になる。** 演算子も `<ℤ`、`+ℤ` と別にする。符号なしは `ℕ`。
- **NaN は型で許す。** NaN を許す値は `std::num::MaybeNan<f64>` で表す。期待される型が `MaybeNan` のときは、接尾辞のない浮動小数リテラルが `MaybeNan` になる。そのため `m * 2.0` は書けるが、`2.0 * m` は書けない。
- **SIMD は逆に証明不要。** 整数はラップし、各レーンは NaN になりうる。ベクトルのコードを書きやすくするための線引きだ。
- **証明はターゲットに依存しない。** すべての契約とゴールは `ThisTarget` をインスタンス引数に取る。クレートが `#![targets("x86_64-linux")]` を宣言しない限り、`usize` が 32 ビットでも成り立つ証明が求められる。
- **初等関数が最近接丸めで証明されている。** `f64::exp_nearest` などは、最も近い浮動小数を返すことが、難しいケースの探索なしで証明されている。これは言語より標準ライブラリの成果。

## 9. 型とメモリ表現

### 9.1 動的サイズ型の代わりに「形 (form)」

`str`、`[T]`、`dyn Trait` は型ではない。それでも `Box<str>` や `AsRef<[u8]>` を書けるように、ライブラリの型に「形」を名乗らせる属性がある (`library/core/README.md`)。

| 属性 | 意味 |
|---|---|
| `#[str_form(X)]` | `G<str>` は `X` を意味する |
| `#[slice_form(X)]` | `G<[T]>` は `X<T>` を意味する |
| `#[dyn_form(X)]` | `G<dyn Trait>` は `X<dyn Trait>` を意味する |

すべての型にサイズがあるので、ジェネリクスを実行時にレイアウトする設計 (単相化は任意) が成り立つ。代わりに `AsRef<str>` は `AsStr` という別のトレイトになる。

### 9.2 ジェネリクスの共有と、その代償

- ジェネリック関数は 1 回だけコンパイルし、型のサイズとメソッドを実行時の表で渡せる。Swift の witness table と同じ考え方。
- 型の入れ子の深さに上限 (デフォルト 128) がある。深すぎる型は実行時に abort する。
- **証明は深さについて単調に成り立つ。** クレートの証明は「そのビルドの深さ以上のすべての深さ」で成り立つ。上限の違うビルドを混ぜてもよい範囲が決まっている。

### 9.3 アロケータは「解放する権利」を発行する

`Allocator` はブロックを貸すとき、そのアドレス・サイズ・アラインメントについて「解放する権利」を 1 つ発行する。

- 実装が台帳 (ledger) を隠している限り、権利は偽造できない。
- これで use-after-free などが起きないことを、`specs/Lemmas/Unsafe/Allocator/Safety.antt` で証明している。
- 出典は StarMalloc (OOPSLA 2024)。

### 9.4 再帰型は証明系の帰納型に写す

互いに参照し合う型の組 (ring) は、AnTT の帰納型の 1 ブロックになる。契約はパターンマッチで書け、仕様は再帰で書ける。

- `Box` は中身そのものとして扱う。
- AnTT の帰納型はリストや `Option` の中で再帰できないので、`Vec<Node>` には `Node-list` という複製の型を作る。
- それ以外の形で再帰する型 (マップや参照を経由するなど) は `Unseen` になる。契約は値を比べられるだけで、中は見えない。

## 10. 安全な抜け道と、信頼しない部品

### 10.1 抜け道も言語の外に出さない

- **`asm fn`: 機械語と参照実装に同じ契約を満たさせる。** 機械語は AnTT の項 (命令のリスト) として書くので、関数で展開・生成できる。参照実装は Rattle で書く。契約が「答えは 1 つ」と言うので、両者は `requires` の下で一致する。証明なしのビルドとインタプリタは参照実装を走らせる。文書の言葉では「It is no way out of the language」で、引数以外には触れない。
- **`unsafe` の意味を変えた。** 「借用チェッカーでは足りないので、論理で安全性を示す場所」を表す。生ポインタのコードは `requires*` / `ensures*` で ownership を書き、分離論理で手書き証明する。
- **Rust ダイアレクトから段階的に入れる。** `.rs` ファイルは契約なしで安全性だけ証明される。最初の契約を書くときは、1 つの型や関数だけを小さな `.rt` ファイルに移し、残りをそれに対して検証できる。
- **コンパイル時の計算は実行し、証明しない。** 定数の初期化は実行し、最終値が型の不変条件を満たすことだけを確かめる。`unproved` モジュールの関数も、コンパイル時の定数計算からなら呼べる。

### 10.2 契約はマクロで外から注入できない

マクロは契約を書ける。ただし、次のことはできない (`docs/MACROS.md`)。

- 他のクレートの契約を書く
- 呼び出し側から句を受け取る
- 句の種類を呼び出し側に選ばせる

その結果、**あるクレートの契約はすべてそのクレートのソースにある**。何が約束されているかを知るには、そのクレートの契約と `specs/` を読めば足りる。

### 10.3 信頼しない部品を明示する

- **借用チェッカーは信頼ベースの外にある。** 「ここでの間違いは、正しいプログラムを拒むか証明が欠けるかのどちらかで、嘘の定理にはならない」(`compiler/borrowck/README.md`)。最終的な安全性は AnTT が検査する証明で決まる。
- **クロージャの推論も信頼しない。** 関数の中にとどまるクロージャの事前条件と事後条件は本体から推論するが、その結果は信頼しない。書かれた句を書き換えることもない。
- **コンパイラ自身が Rattle で書かれている。** `compiler/` 以下の `.rt` は 4,858 ファイル、`.rs` は 63。契約リファレンスの実装は「panic する呼び出しを持たない」とある。借用チェッカーは前段の誤りで不正な入力が来ても panic せず、`Error::IllFormed` を返す。
- **諦めを名指しする。** マクロ展開、定数評価、impl の探索は停止しないかもしれないので、上限に達するとクレートを拒否する。そのエラーは、上限を上げるオプション名を示す。

## 11. 小さいが効いている工夫

- **ハッシュ衝突は 2 つの入力を名指しして書かせる。** `result ≡ file ⊎ Collision` (どこかで衝突がある) は常に真なので、何も言っていない。`Collide result file` (この 2 つが異なり、ハッシュが同じ) と書かせる。
- **名前付きの事後条件。** `ensures sum { .. }` は呼び出し側の事実の中で `.ensures.sum` になる。
- **契約が見る名前は固定されている。** `max` や `Option` はクレートで定義しても prelude のものを指し、import は既存の名前の意味を変えられない。読み手が名前の意味を取り違えない。
- **パラメータに AnTT の予約語を使うときは `«data»` と書く。** Rust の識別子と証明系の予約語の衝突を、引用で解決する。
- **`Mutex<T, Leveled>` のロック中は、すべての呼び出しが total でなければならない。** そのため、同じロックの再取得や、ロック中の `Waker` の起動・drop を、証明が捕まえる。
- **panic のテキストは値を表示しない。** だから `unwrap` に `Debug` が要らない。

## 12. 証明の対象 (MIR) と、検証付きのバックエンド

ここは言語の外側の話だが、言語設計を強く縛っているので扱う。出典は次の文書。

- `logic/semantics/README.md`
- `docs/THREAT_MODEL.md`
- `compiler/proving/statements/README.md`
- `compiler/backend/README.md`
- `compiler/backend/refinement/README.md`
- `compiler/backend/passes/optimize/README.md`
- `compiler/backend/codegen/common/interface/README.md`
- `compiler/backend/codegen/optimizing/README.md`
- `compiler/backend/codegen/optimizing/passes/README.md`

### 12.1 なぜ MIR で証明するのか

一番大きな理由は、**証明とコンパイルが同じ成果物を共有する**ことだ。`logic/semantics/README.md` の冒頭で、MIR は "the language that source is lowered to, proved in and compiled from" と定義されている。

- **証明はソースではなく MIR について述べる。** front end の正しさは best effort で、一部のプログラムを黙って誤ってコンパイルする (`docs/THREAT_MODEL.md`)。その場合は「意図と違うプログラム」を検証したことになる。それでも証明は、front end が出した MIR については正しい。実行されるのはその MIR なので、バックエンドの定理とつながる。
- **意味論を小さく保てる。** lifetime、drop、クロージャ、`Box`、アロケータ、`join` は MIR に持たせず、ライブラリに任せている。
- **ジェネリクスを 1 回で証明できる。** MIR はジェネリクスをコピーせず、型・定数・witness を引数に取る。単相化後の IR や機械語で証明すると、インスタンスごとの証明になる。
- **関数単位で証明できる。** 関数の意味は木で、呼び出しはその節点の 1 つにすぎない。そのため、関数の意味は他の関数本体に依存しない。
- **target をパラメータにしている。** ポインタのサイズ、バイト順、アトミックの最大幅などは target が与える。
- **1 つの意味論を 3 か所で共有する。** 証明器、バックエンドの定理、インタプリタが同じ意味論を使う。バックエンドは MIR インタプリタと突き合わせて fuzz されている (`docs/THREAT_MODEL.md`)。
- (推測) **表層の構文を変えても論理側を触らずに済む。** `RELATED_WORK.md` が MIR (Rust RFC 1211)、MiniRust、Miri を挙げているように、Rust 系の検証研究の多くもこの水準で行われている。

代償もある。

- **front end は信頼する部品 (TCB) になる。** AI エージェントによる監査では、front end・foreign code 対応・契約に数十件のバグが見つかった (`docs/THREAT_MODEL.md`)。
- **MIR の詳細が契約に漏れる。** MIR のフィールドには名前がないので、`x-mir` や `x-model` はフィールドの並び順で値を指す。フィールドを並べ替えると、これらが指す値も変わる。そのため `impl Model` を持つ型は public なフィールドを先に宣言しなければならない (`compiler/proving/statements/README.md`)。

### 12.2 バックエンドの定理

`compiler/backend/refinement/README.md` は `IsCompiledFrom` を次のように定める。

- **内容:** 実行ファイルのどの fair run にも、MIR の fair run が対応する。各スレッドは同じシステムコールを同じ順で出し、同じ終わり方をする。実行は無限に続きうるので、安全性に加えて停止性とデッドロックがないことも保たれる。
- **適用範囲:** fault しない MIR (検証済みのプログラム) に限る。foreign code を含むプログラムは対象外。
- **前提:** x86-64/Linux のモデルを信頼する。そのモデルの Lean 版はテストされている。ほかに x86-64-v3 のプロセッサ、Linux 6.18、スレッドが飢餓にならないことを前提にする。
- **限界:** スタックやテーブルの不足による abort は、どの呼び出しでも起きてよい。システムコールの結果として外界がどうなるかは扱わない。

コード生成器は 3 つある。dev 用の `codegen/quick`、O3 用の `codegen/optimizing`、退避先の `codegen/baseline` だ。3 つは ABI・リンカ・定理 (`IsBuiltFrom`) を共有しているので、生成したコードを混ぜられる。`proved = False` のビルドはクレート単位でコンパイルされ、定理は付かない。

dev ビルドは Cranelift と同じ「速いデバッグビルド」の役割を担っているが、それでも定理を保っている。(推測) Rattle がバックエンドまで自作した理由はここにある。

### 12.3 Cranelift で同じことはできるか

「同じこと」には 2 通りの読み方がある。

| 読み方 | 実現性 | 得られるもの |
|---|---|---|
| CLIF を証明の対象にする | 不向き | CLIF は単相化済みの SSA で、型はマシン型、メモリ操作は生の load / store。所有権もゴーストもない。メモリ安全性を示すには生ポインタ上の分離論理が要り、ジェネリクスはインスタンスごとに証明することになる。§12.1 で挙げた利点がすべて裏返る |
| Cranelift を MIR の後段バックエンドにする | すぐ作れる (rustc_codegen_cranelift と同じ形) | 「MIR では証明済み、機械語への変換は信頼する」水準になる。Rattle の分類では `proved = False` や foreign code を含むビルドと同じ扱いで、`IsCompiledFrom` は付かない |

Cranelift 側の検証は進んでいるが、どれも部分的だ。 出典は [Crocus の論文](https://par.nsf.gov/biblio/10546563)、[`cranelift/isle/veri` の README](https://cocalc.com/github/bytecodealliance/wasmtime/blob/main/cranelift/isle/veri/README.md)、[Arrival の発表ページ](https://2025.splashcon.org/details/OOPSLA/69/Scaling-Instruction-Selection-Verification-against-Authoritative-ISA-Semantics)、[講義スライド](https://charlesaverill.github.io/teaching/Certified_Compilers.pdf) (2026-12-19 に Web 検索で確認)。

- **Crocus (ASPLOS 2024):** ISLE の lowering rule を 1 本ずつ SMT で検証する。対象は aarch64 の Wasm 1.0 整数演算で、CVE を含む既知のバグ 3 件を再現した。各項に人が書いた仕様が要る。
- **Arrival (OOPSLA 2025):** ベンダーが出している機械可読な ISA 仕様から検証用の仕様を導き、命令選択の検証を広げた。新しいバグも見つけている。
- **regalloc2 の checker と Proof-Carrying Code (未確認、記憶による):** checker はレジスタ割り当ての結果を記号的に検査し、fuzzing で使われる。Proof-Carrying Code は Wasm のヒープ外アクセスがないことを確認する。
- **turtle-rocq (2026 年の講義スライド):** CLIF を CompCert の Cminor に変換し、CompCert に後段を任せる提案。ただしその場合、コードを生成するのは Cranelift ではなくなる。

足りないもの:

- CLIF の完全な形式意味論
- mid-end、レジスタ割り当て、命令エンコード、ABI、リンカ、ランタイムを通した合成
- 停止性・並行性・システムコール列の保存

(推測) 両者は目標が違う。Cranelift は複数のアーキテクチャへの対応とコンパイル速度を重視し、検証の主な目的は Wasm サンドボックスを破られないことに置いている。Rattle は対象を x86-64/Linux に絞り、停止性まで含めた振る舞い全体を保存する。

### 12.4 形式化を前提にした最適化 IR: O3 の Mid と Low

O3 は MIR を最適化したあと、Mid と Low という自前の IR を 2 つ通して x86-64 にする。そこから設計原則を拾う。この節のパスは `compiler/backend/codegen/` からの相対パス。

1. **意味論を先に決め、小さくする。**
   - Mid では、レジスタは 1 語を持つ。メモリは平坦なバイト列。
   - 命令の効果は `nothing` / `set` / `havoc` / `write` の 4 種類だけ (`optimizing/ir/mid/specs/Meaning.antt`)。
   - 未定義動作は stuck の 1 種類で、LLVM の undef / poison に当たる層はない。
   - 外から分からないもの (関数の領域がどこにあるか、havoc が何を残すか、呼んだ先が何を返すか) は量化して扱う。NaN のビットのようにプロセッサが選ぶ値は、`Floats` というレコードの引数にまとめる (`optimizing/run/specs/Run.antt`)。
2. **IR が 2 つでも、意味論と refinement は 1 つ。**
   - Mid と Low は同じ意味論を共有し、すべてのパスが同じ `⊑` で語られる。
   - lowering (MIR → Mid) と emission (Low → バイト列) の 2 つの半分は `Boundary` で接続する。間にはどんな refinement の連鎖を挟んでもよいことが、合成定理で示されている (`common/interface/README.md`)。
3. **`⊑` は無限に続く実行も扱う。** ソースが無限に回り得るときだけ、ターゲットも無限に回ってよい。そのため「何もしないループを消す」最適化は、止まることを確かめられたときに限られる (`optimizing/passes/loops/src/counted.rt`)。
4. **探索は信頼せず、検査器だけを証明する。**
   - レジスタ割り当て `alloc` は信頼しない探索で、`check_alloc` が結果を検査する。Rideau & Leroy の検査方式に従う。
   - `check_rename` と `check_reshape` は、名前の付け替えやブロックの変形を元の関数と照合する。
   - `simplify` の各ステップは新しい関数を作り、検査に通ったときだけ採用する。任意のステージが失敗すれば取り消し、関数ごと baseline に回すこともできる。
   - どこをインライン化するかはヒューリスティクスに任せている (`AreDerived`)。switch の lowering では LLVM の閾値を 3 つそのまま使っている (`optimizing/NOTICE`)。信頼しない部品なら、外から自由に借りられる。
5. **スレッドをパスから見えなくする。** atomic・スレッドローカル・ポインタへの cast は「呼び出し」として扱い、同期点を呼び出しに限る。メモリモデルの複雑さは呼び出しの境界に閉じ込められ、各パスは逐次プログラムとして証明すればよい。
6. **最適化を 2 層に分ける。**
   - 型と構造が要る最適化は MIR から MIR への書き換えにする: 特殊化、インライン化、`promote` (スタック上の変数をローカルへ移す)、`split` (構造体をフィールドごとのローカルに分ける)。
   - これらは `IsRewrite` と `optimizing_composes` によって `IsBuiltFrom` を保ち、どのバックエンドでも使える。
   - 語単位の最適化 (GVN、ループの versioning、ベクトル化) は Mid で行う。
7. **投機は「total line」で制御する。** stuck し得ない命令を total line と呼び、「早く実行しても消してもよい」とする。poison を使わず、投機してよい命令を分類で決めている。

この設計の代償:

- **値の寿命の情報が落ちる。** Mid は「この記憶域はもう終わった」と表せない。そのため、最後の store を消す最適化は 256 バイト以下の記憶域に限られる。意味論を小さくしたことの直接のコストだ。
- **定理が弱めになる。**
  - コンパイラは処理を断ってもよく、メモリ不足になっても止まらなくてもよい。
  - 末尾呼び出しを jump にするので、O0 では abort する無限再帰が O3 では回り続ける。
- **対象を絞っている。** ターゲットは x86-64-v3 だけで、語は 64 ビット固定。証明が及ばない構文や大きすぎる関数は baseline に回る。

(推測) これを一般化すると、自前の IR は次の順で作るのがよい。

1. 構文より先に、意味論の 5 点を決める: 値の領域 (語と平坦なバイト列か、型付きか)、未定義動作 (stuck だけか、poison も入れるか)、非決定性 (量化するか)、観測 (呼び出しと戻り、システムコール)、無限に続く実行の扱い。
2. 意味論をインタプリタとして実装し、fuzz する。
3. `⊑` を 1 つだけ定義し、合成定理を最初に証明する。
4. パスは「信頼しない最適化器」と「検査器」の組で作る。検査器は最初は記号実行や SMT で済ませ、あとから証明に置き換えていける。
5. 証明済みの単純な生成器を、必ず退避先として持つ。

CompCert や CakeML は IR を多く積み、1 つ 1 つの変換を単純に保つ (記憶による)。Rattle は MIR・Mid・Low の 3 つに抑え、各パスの複雑さを検査器で吸収している。初期コストが低いのは後者だろう。

## 横断的なまとめ

| パターン | 例 |
|---|---|
| 一つの意味論に糖衣を重ねる | `spec` と各種の句、マークのクレート単位のデフォルト |
| 能力を値やトークンで表す | アロケータの「解放する権利」、`Element<A>`、効果の許可表 |
| 実行時コストゼロで、証明には情報を残す | `Slot<T>`、`Seen<T>`、ゴースト引数とフィールド、サイズ 0 のゴースト状態 |
| 何が起こりうるかを型に出す | `MaybeNan`、関数ポインタの total フラグ、`dyn` の `CallsEnd`、`finish` を要求する future |
| 選択を誰が持つかを型に決めさせる | `#[keyed_by]` 付きの型だけが impl を保持する |
| 証明が契約の意味を変えられないようにする | 不透明な証明、マクロからの契約注入の禁止、名前の意味の固定 |
| 信頼しない部品を明示する | 借用チェッカー、クロージャの推論、コンパイル時計算 |
| 探索は信頼せず、検査器だけを証明する | レジスタ割り当てと `check_alloc`、`simplify` の各ステップ (§12.4) |
| 難しい部分を境界に閉じ込める | スレッドは呼び出しでだけ同期する、意味論は MIR に 1 つ (§12) |
| 先行研究を明記して借りる | `RELATED_WORK.md` が機能ごとに出典と「何を借りたか」を 1 行で書く |

`RELATED_WORK.md` で各機能の出典をたどれる。

| 機能 | 出典 |
|---|---|
| `x.new` | RustHornBelt |
| ジェネリクスの実行時受け渡し | Swift (Pestov & McCall) |
| ピン留めを言語に組み込む | withoutboats の Pinned Places |
| ロックのレベル | Leino らの deadlock-free locks |
| ゴースト状態 | Iris |
| `&mut` のゴースト名 | RefinedRust |
| ポインタの provenance | MiniRust |
| NaN のビットを選択として扱う | Rust の RFC 3514 |
| 名前付き impl | Kahl & Scheffczyk |
| レジスタ割り当ての検査 | Rideau & Leroy |
| 2 つのメモリの間の関係、シミュレーション | CompCert、Concurrent CompCert |

## 主な参照先

リンクは commit `3237c14` に固定してある。

| 観点 | ファイル |
|---|---|
| 言語の規則 | [`rattle/docs/REFERENCE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/REFERENCE.md), [`rattle/docs/GUIDE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/GUIDE.md) |
| 契約の意味論 | [`rattle/compiler/proving/statements/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/proving/statements/README.md) |
| 標準ライブラリの設計 | [`rattle/library/core/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/core/README.md), [`rattle/library/core/src/future.rt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/core/src/future.rt), [`rattle/library/core/src/algebra.rt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/core/src/algebra.rt) |
| 名前付き impl | [`rattle/tests/programs/orders/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/orders/README.md) |
| マクロ | [`rattle/docs/MACROS.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/MACROS.md) |
| 借用チェッカー | [`rattle/compiler/borrowck/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/borrowck/README.md) |
| `asm fn` | [`rattle/logic/assembly/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/assembly/README.md) |
| 例 | [`cat`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/cat/src/main.rt), [`cancel`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/cancel/src/main.rt), [`keyed/in_order`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/keyed/in_order/src/main.rt) |
| MIR の意味論 | [`rattle/logic/semantics/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/semantics/README.md) |
| 脅威モデル | [`rattle/docs/THREAT_MODEL.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md) |
| バックエンド | [`rattle/compiler/backend/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/README.md), [`rattle/compiler/backend/refinement/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md), [`rattle/compiler/backend/passes/optimize/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/passes/optimize/README.md) |
| O3 の IR とパス | [`rattle/compiler/backend/codegen/optimizing/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/codegen/optimizing/README.md), [`rattle/compiler/backend/codegen/common/interface/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/codegen/common/interface/README.md), [`rattle/compiler/backend/codegen/optimizing/passes/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/codegen/optimizing/passes/README.md) |
| 出典 | [`rattle/RELATED_WORK.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/RELATED_WORK.md) |
