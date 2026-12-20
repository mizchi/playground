# Rattle から学べること (3): 証明の組み立て・ライブラリ・ツールチェーン

[PRACTICES.md](PRACTICES.md) と [PRACTICES-2.md](PRACTICES-2.md) の続き。これまでのメモで読んでいなかった次の領域を読んだ。

- プログラム論理 (`rattle/logic/`)
- 標準ライブラリとアロケータ (`rattle/library/`)
- コンパイラ内部の小さな部品
- 開発用ツール
- ブートストラップ用の検証済みバックエンド
- 例題 (`rattle/examples/rounding`, `chunks`)

対象は [anthropics/rattle](https://github.com/anthropics/rattle) の commit `3237c14`。

- 方法: 各ディレクトリの README を読み、引用と数値は元のファイルで確認した。ビルドも実行もしていない。
- 「(推測)」はファイルに書かれていない、こちらの解釈。
- PRACTICES-2 で扱った話題 (ロックのレベルの概要、ツールが証明の対象外であること、移植の運用、stage 4 と 5 の一致) は繰り返さない。

| # | 観点 | 一言で |
|---|---|---|
| 1 | 証明の組み立て | 最終定理は論理に依存させず、証明は「導出のデータ」と「一度だけ証明した検査器」に分ける |
| 2 | 活性・IO・非同期 | 終わること、システムコール、`await` を、どれも特別扱いせず資源やログとして扱う |
| 3 | ライブラリの契約 | 「証明していないこと」と「どの契約も排除しないこと」を一覧にする |
| 4 | アロケータ | 実用的な速さのアロケータを証明し、証明できない量 (メモリと時間) は計測値として書く |
| 5 | コンパイラの小さな部品 | 一度検査したら読み手が失敗しない型、証明した安全性と証明していない一致の区別 |
| 6 | ツール | 各ツールについて「間違っていたら何が起きるか」を書く |
| 7 | 小さく検証したバックエンド | 全部を単純にして、ヒントは信頼せず、未対応のものは定理が許す形で失敗させる |
| 8 | 例題 | 難しい場合の一覧を信頼せず、証明検査の中で探索する |

---

## 1. 証明の組み立て

### 1.1 プログラムについての最終定理は、論理に依存させない

`rattle/logic/guarantees/README.md`:

- 検証済みのプログラムには `IsVerified` という命題が 1 つだけ付く。内容は「クレートが MIR の型検査を通り、リンクしたプログラムが `main` の主張を守る」こと。
- この命題は MIR の意味論だけで定義されている。そのため、分離論理や他の契約に誤りがあっても、`main` の句がそれを引用していない限り、命題は偽にならない ("a mistake in the logic, or in any other contract, can't make it false, unless `main`'s clauses cite it")。
- 信頼するものの一覧も README にある。命題そのもの、リンクするシステムコールの表、ローダ、`main` の句の読み方、MIR の引用の仕方。逆に、分離論理のトリプルは信頼ベースに含まれない。
- その他の関数の契約は論理の言葉で述べられ、各クレートの定理が扱う。最終定理と一緒に信頼する必要はない。

(推測) 大きなプログラム論理を信頼ベースに入れずに済ませる構成で、検証系を作るときに一番真似しやすい。

### 1.2 証明生成器は「導出のデータ」を出し、検査器を一度だけ証明する

`rattle/logic/checker/README.md`:

- 生成された証明は、導出を項ではなくデータとして検査器に渡す。検査器は各規則が適用できるかを調べ、書き手に残るゴールを読み出す。
- 検査器は `../typing` の補題から一度だけ証明されている。そのため関数の定理は普通のトリプルになり、検査器に言及しない。各規則は手書きの証明でも使える。
- 設計の要点:
  1. **状態は補題そのものの状態。** 記号的な部分はない。変数は木 (`Rules/Keyed`) に入れてあり、変数が増えてもステップのコストはほとんど増えない。
  2. **型は番号。** 関数ごとに型の表を持ち、利用者の型は検査器に何も要求しない。
  3. **ステップからコードを出す。** `Lowering` がステップを MIR に変換し、その MIR が関数の MIR と計算上一致することを確かめる。検査器は MIR をパースしない。
  4. **値と所有権を分ける。** ゴールはラベルの位置で切り、それぞれを小さく保つ。
- 新しいステップを足すには、`Lowering`、`Rules/StepRules`、`Goals` への 1 節と、`Proofs/Steps` の `IsSound` を書く。

(推測) 証明の生成と検査を「証明済みの検査器 + データ」に分けると、証明項が大きくならず、生成器は信頼しなくてよくなる。

### 1.3 借用の状態を文脈に持ち、prophecy を使わない

`rattle/logic/typing/README.md` と `rattle/logic/README.md`:

- **文脈は借用チェッカーの状態そのもの。** 各変数に「出ているかもしれない貸し出し」の木を持たせる。規則の条件は借用チェッカーと同じで、計算で判定できる。合流点では木に追加するだけなので、場合分けが要らない。
- **`&mut` にはゴースト名を付ける。** 貸し出した値を、ゴースト名の「最後の値」の関数として表す。`&mut` を手放すと「最後の値 = 今の値」という事実が加わる。所有権が最後の値に依存しないので、prophecy は要らない。
- **文と文の間では、どの借用も開いていない。** 部分が貸し出されている `&mut` は「駐車 (parked)」させる。そのため寿命はどの順で終わってもよく、文脈を coroutine に保存できる。
- **共有の貸し出しは葉まで押し下げる。** 全体と部分を同時に共有でき、どちらの貸し出しが先に終わってもよい。
- **共有は遅延させる。** 共有された場所は、誰かが中を見るまで完全な借用のままにしておく。そのため、どの仕様も型の法則を通す必要がない。

---

## 2. 活性・IO・非同期

### 2.1 「終わること」を資源として扱う

`rattle/logic/README.md`、`rattle/logic/checker/README.md`、`rattle/library/std/README.md`:

- **スレッドの「勘定 (account)」:** スレッドが負っているもの (起こすべき相手など) と、終わらないスレッドを起動する権利の持ち分を、1 つの値にまとめる。
- **約束は約束した者を縛る:** 起こす義務を負ったスレッド (レベル付きのロックを持っているスレッドなど) は、partial なコードの中でも自由にループ・再帰・待機できない。したがって、後退が有限回の公平な実行では、total な呼び出しは返る。`main` や他のスレッドが何を主張していても変わらない。
- **終わらないスレッドは誰でも起動できるが、`main` が責任を持つ:** 起動すると子の名前で `running` の持ち分が残る。子は「自分は終わる」と約束しない限り、それを取り戻せない。
- **`join` はロックとして数える:** 同じレベルの仕組みで、`join` によるデッドロックも排除する。
- **検査器での扱い:** 借りがある間は勘定をゴースト変数として持つ。借りがある状態で終わる周回では、ループの測度 (measure) が下がらなければならない。

(推測) 停止性とデッドロックがないことを、論理の外の別の解析ではなく、所有権と同じ枠組みの資源として扱っている。

### 2.2 システムコールを名前で知らない

- **論理が名前で知るシステムコールは、panic 用の `report` だけ。** 要求と返答をログに記録し、`read` や `write` の意味はライブラリが定義する。
- **リンク時の照合:** クレートは自分が使うシステムコールを宣言し、リンクがプラットフォームの表と照合する。
- **ログはセッションに分けて所有する。** `File`、`StdinSession`、`StdoutSession` が、それぞれログの自分の部分を持つ。
- **薄いラッパーは生成する:** `os::linux` のラッパーは各システムコールに 1 つずつあり、`generate-linux.sh` がシグネチャから本体と証明を生成する。
  - `io` 句を持つ呼び出し側には、「この呼び出しをした」という契約を見せる。
  - それ以外の呼び出し側には `Made` だけを見せる。「そういう呼び出しならこの結果を返しうる」という意味で、呼び出しが起きたことは言わない。

### 2.3 推論の仕方そのものを定理で正当化する

`rattle/logic/reordering/README.md`:

- 問題: Linux は `close` が返る前に記述子を解放するので、別のスレッドが先に同じ番号を受け取りうる。完了した呼び出しだけを見る主張からは、両方のファイルが開いているように見える。
- 解決: どの実行も「各 `close` が即座に返答する」ように並べ替えられることを示し、主張は `close` をその要求の時点で数えても成り立つ、と定理にした。
- 限界も書いてある: foreign code がないこと、`ensures` は `main` が返る場合だけ、など。

### 2.4 `async fn` は直線のコードとして証明する

`rattle/logic/futures/README.md`、`rattle/logic/coroutines/README.md`:

- `await` は、キャンセルされうる呼び出しとして扱う。`canceled` 句は、各 `await` と最初の poll の前で満たすべきゴールになる。
- 状態ごとの不変条件は誰も書かない。中断中の future は「その `await` での検査器の状態」を所有し、型は導出から求める。
- 証明の対象は状態機械自身の MIR。生成・poll・完了・drop の 4 つの普通の関数として扱う。
- 定理 `coroutine_implements` が 1 つあり、「各ラベルは証明を始めてもよい場所」という考えから、再開と drop の契約を導く。

### 2.5 foreign code の契約は仮説として扱う

`rattle/logic/foreign/README.md`:

- foreign 関数には MIR がない。任意の木として扱い、その契約は「木についての仮説」になる。
- 判定は「各 foreign 関数が契約を守るなら、MIR は `main` の主張を守る」という形になる。
- 注意点も明記している。
  - 矛盾した契約は存在しない。オーバーフローする木はどんな契約も満たすからだ。したがって偽の契約を捕まえる仕組みはなく、その場合の判定は実際のコードについて何も言わない。
  - 実際のコードは、木が表すもの以外にも、自前のメモリ・スレッド・システムコールを持つ。

---

## 3. ライブラリの契約: 「証明していないこと」を一覧にする

`rattle/library/std/README.md` には、「What isn't proved」と「No contract rules out」の節がある。

- **証明していないことの例:**
  - `format!` が何を出すかを言うのは、オプションのない穴で、impl が `shows` を述べている場合だけ。
  - `copy` や `read_to_end` などのループは、終わることを証明していない。
  - 証明のないモジュールは BUILD ファイルに並べてあり、そこに到達しうるプログラムには判定が出ない。
- **どの契約も排除しないことの例:**
  - 割り当てられたはずの要求を拒むアロケータ。
  - レベルのない `Mutex` が永遠にロックを解かないこと。
  - `Arc` の所有者数を安全側に数え間違えて、`make_mut` が常に複製すること。
  - spawn に指定したサイズと違うスタック。
- **ゴーストメンバーは既定で何も言わない:** `Read` / `Write` などの各メソッドには `read_gives` のようなゴーストメンバーがあり、既定値は何も約束しない。「読んだバイト数はバッファの長さ以下」のような性質は、impl が明示したときだけ成り立つ。
- **失敗は型に出す:** `try_` メソッドは `Err` を返し、それ以外は abort する。アロケータは total で、システムコールもスレッドの起動もしない。アロケータのクレートは `specs/Allows.antt` に `fallible_allocations` を書く必要がある。
- **スレッドローカルのデストラクタは total だが、実行は best effort:** 証明は「どれかが飛ばされる」場合も許さなければならない (`rattle/library/os/README.md`)。

(推測) 契約の網羅性を、文書の上で正直に区切っている。利用者は「この性質は契約にないので、自分で仮定するしかない」と判断できる。

---

## 4. アロケータ: 実用的な設計を証明し、量は計測で語る

`rattle/library/heap/README.md`:

- **設計:**
  - スレッドごとのヒープを持ち、どのスレッドからでも free できる。
  - セグメント、ページ、他のスレッドから free されたブロックのリストという構成。
  - 終了したスレッドのセグメントを他のスレッドに貸し出す。
  - huge page を使う。
  - (推測) 構成は mimalloc に近い。
- **安全性の要:** free する権利は不透明な値で、`allocate` だけが作れる。この値は、ブロックの残りと、ページとセグメントのヘッダの持ち分を所有する。
- **他スレッドからの free は持ち主を待たない:** リストの先頭を交換してからリンクを書く。持ち主はその間スピンしうるが、これはレベル 0 のロックを待つこととして数える。
- **限界の節が長く、具体的:**
  - "No proof bounds memory or time. The sizes here are arguments and measurements."
  - 空のセグメントは最大 64 個 (128 MiB) 保持する。
  - スレッドが保持するブロックは最大 1,040 MiB になりうる。
  - 終了したスレッドが残したブロックの扱いは、自分のページより遅い。計測値は作業の種類によって 1.4 倍から最大 3.6 倍。
  - リークを排除する契約はない。大きなリークは `tests/stress/measure.sh` が捕まえる。
- **小さなアロケータも契約が明快:**
  - `arena`: 自分が所有する寿命でブロックを貸し出すので、`reset` と `drop` はリークしたブロックも含めて全バイトを取り戻せる。`allocate` が total なのは、top が下がるだけで上がらないから (`specs/Falling.antt`)。
  - `bump`: 解放は何もしない。

---

## 5. コンパイラの小さな部品

### 5.1 一度検査したら、読み手が失敗しない型を渡す

`rattle/compiler/known/README.md`:

- エラボレーションより後のパスは、前のパスが間違えたかもしれない項目や本体を読む。`known` はそれを一度だけ検査し、`Admitted` や `Declared` といったハンドルを返す。以降の読み手は失敗しない。
- 受理する範囲は `specs/Admissible.antt` が正確に記述する。ただし、エラボレーションがその範囲の本体しか出さないことは証明されておらず、拒否は「まだ開いている失敗の経路」として残っていると書いている。

(推測) "parse, don't validate" を、検証済みのコンパイラの内部で使っている。

### 5.2 インタプリタ: 安全性は証明し、意味論との一致は証明しない

`rattle/compiler/interpreter/README.md`:

- 用途は 3 つ: バックエンドなしで lowering をテストする、バックエンドの参照にする、まだ証明していないプログラムの未定義動作を探す。
- 意味論が開けたままにしている選択は、すべてシードで決める。
- インタプリタ自身の安全性は証明済みで、`specs/Holding.antt` が保持している不変条件を述べる。意味論との一致は証明していない。
- コンパイラは定数の計算にインタプリタを信頼している。ただし、プログラムの証明は「その値を持つ MIR」について述べるので、計算が誤っていても証明が偽になるわけではない。
- 「探索しないこと」(短い read、スタック枯渇、ある文の途中でのスレッド切り替えなど) と、「意味論と違う点」をそれぞれ一覧にしている。
- ファイル構成は意味論のライブラリに合わせ、各ファイルが対応する意味論のファイルを名指しする。

---

## 6. ツール: 間違っていたら何が起きるかを書く

PRACTICES-2 §3.7 は「ツールは証明の対象外」とだけ書いた。各 README は、誤りの影響の大きさまで書いている。

| ツール | 間違っていたら | 出典 |
|---|---|---|
| `float-constants` | 何も起きない。core の証明がすべての定数を実際の関数と照合する ("Nothing trusts it") | `rattle/tools/float-constants/README.md` |
| `profile` | 古いプロファイルは少し遅くなるだけ ("costs a little speed, and nothing else") | `rattle/tools/profile/README.md` |
| `stack-depth` | 再帰の上限のリストを信頼していて、何も答えを証明しない ("It has no spec, so nothing proves its answers") | `rattle/tools/stack-depth/README.md` |
| `frames` | 記録用のコンパイラは証明されていないので、出力からは判定を取らない。コピーを解析するものはすべてサンドボックスで動かす | `rattle/tools/frames/README.md` |

`frames` の仕組みも参考になる。インライン化されたフレームを、どのパスも運ばない。代わりにフックが各パスの前後の関数を出力し、diff のように行を対応付ける。新しいパスを足してもフックは要らない。生成したプログラムでは、関数が分かっている命令の約 97% に正しいフレームが付く。フレームは推測だと明記している。

---

## 7. 小さく検証したバックエンド (ブートストラップ)

`rattle/bootstrap/README.md` と `rattle/bootstrap/BACKEND.md`:

- **段階:** stage 1 では、AnTT が AnTT で書いた小さな Rattle コンパイラを実行する。参照用のフロントエンドが MIR を作り、`bootstrap/backend/` が実行ファイルにする。
- **同じ定理:** このバックエンドは本体と同じ `IsCompiledFrom` で検証されていて、素の AnTT が証明を直接検査する。どの Rattle バイナリにも依存しない。
- **小さく保つ工夫:**
  - ジェネリクスは `main` から全部特殊化するので、表はすべて定数になる。
  - ローカル変数はすべてメモリに置く。ほとんどの文は「メモリのバイトの関数」を意味する小さな語の言語の命令になる。その言語から x86-64 への証明は 1 つだけで、他の証明は命令を見ない。
  - **ヒントは信頼しない。** どこに何を置くかは `Survey` とシェルが出すヒントで決めるが、定理はどんなヒントについても成り立つ。不要な項目が入ると、メモリを食うだけ。
  - ランタイムはコンパイラ自身のもので、仕様から組み立てる。
- **未対応のものは、定理が許す形で失敗させる:** 対応していない浮動小数点演算や 128 ビットの一部の演算を含む関数は、開始時にオーバーフローして黙って `SIGTRAP` で止まる。定理はオーバーフローを許しているので、証明は壊れない。
- **並列化:** 実行ファイルは断片ごとに別々の AnTT プロセスで計算し、連結したものが `IsCompiledFrom` を満たす。
- **信頼するもの:** 参照用のフロントエンド (その MIR が fault しないことは示していない)、定理の主張と MIR の意味論と x86・Linux モデル、AnTT とそのツールチェーン、ビルドを動かすシェルスクリプト。

(推測) 「全部を単純にし、性能のための判断はヒントにして信頼しない」という作り方は、O3 の「探索は信頼せず検査を証明する」([LANGUAGE_DESIGN.md](LANGUAGE_DESIGN.md) §12.4) の、最小版にあたる。

---

## 8. 例題

### 8.1 正しく丸めた `f32` の関数 (`rattle/examples/rounding`)

- 17 個の関数が、すべての引数について、実際の値に最も近い `f32` を返すことを証明している。指数・対数・双曲線関数とその逆関数、逆三角関数、立方根だ。`sin` / `cos` / `tan` は、大きさ 6.5 までの角度について。
- core のメソッドは 2^52 分の 1 以内の値を丸めるので、外すのはタイに極めて近い場合だけ。実際にこの範囲で 31 個の引数で外し、`src/lib.rt` がそれを直している。
- 証明の要点は「ほかに外す点がない」ことで、AnTT は証明を検査しながら探索して示す ("No list of hard cases is trusted")。
  - 曲線を区間に切り、弦の周りの細い帯で覆う。
  - 帯の中の格子点をユークリッドの互除法で列挙する。
  - 見つかった各点で core のモデルを実行し、どちら向きに丸まるかを確かめる。
  - 探索には CPU 時間で 2〜3 分かかる。古いカーネルでは長すぎて検査できなかった。

(推測) 「難しい場合の一覧」を外部ツールで作って信頼する代わりに、探索そのものを証明の一部にしている。

### 8.2 チャンクごとの並列処理 (`rattle/examples/chunks`)

- `each_chunk` は、スライスのチャンクごとにスレッドを起動してクロージャを走らせ、すべてのチャンクについてクロージャの事後条件を保証する。
- `thread::join` の契約が両方のクロージャの事後条件を持つので、安全なコードだけで書ける。終わることは証明していない。

---

## 持ち帰りチェックリスト (追加分)

- [ ] 最終的な主張は、最小の意味論だけで定義する。プログラム論理は、その主張を示す道具にとどめる
- [ ] 証明の生成器は導出をデータで出し、検査器を一度だけ証明する
- [ ] 停止やデッドロックがないことは、所有権と同じ枠組みの資源 (勘定、レベル) として扱う
- [ ] 外界は名前ではなくログで扱い、意味はライブラリで定義する。薄いラッパーは生成する
- [ ] 推論を簡単にする言い換え (`close` を要求時に数える) は、定理で正当化する
- [ ] ライブラリの README に「証明していないこと」と「どの契約も排除しないこと」を並べる
- [ ] インターフェイスのゴーストメンバーは、既定で何も約束しない
- [ ] 証明できない量 (メモリ、時間) は計測値として書き、そう明記する
- [ ] 内部の受け渡しは「一度検査したら読み手が失敗しない」型にする
- [ ] 安全性は証明し、仕様との一致は証明していない、という区別を明記する
- [ ] ツールごとに「間違っていたら何が起きるか」を書く
- [ ] 性能のための判断はヒントにして、定理を「どんなヒントでも成り立つ」形にする
- [ ] 未対応の機能は、定理が許す失敗 (オーバーフローなど) に落とす
- [ ] 外部ツールの出力 (難しい場合の一覧など) を信頼する代わりに、探索を証明の中で行う

## 主な参照先

リンクは commit `3237c14` に固定してある。

| 観点 | ファイル |
|---|---|
| 論理の全体像 | [`rattle/logic/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/README.md) |
| 最終定理 | [`rattle/logic/guarantees/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/guarantees/README.md) |
| 検査器と型付け規則 | [`rattle/logic/checker/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/checker/README.md), [`rattle/logic/typing/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/typing/README.md) |
| 並べ替え・非同期・foreign | [`rattle/logic/reordering/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/reordering/README.md), [`rattle/logic/futures/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/futures/README.md), [`rattle/logic/foreign/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/logic/foreign/README.md) |
| 標準ライブラリ | [`rattle/library/std/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/std/README.md), [`rattle/library/os/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/os/README.md) |
| アロケータ | [`rattle/library/heap/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/heap/README.md), [`rattle/library/arena/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/arena/README.md), [`rattle/library/alloc/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/library/alloc/README.md) |
| コンパイラの部品 | [`rattle/compiler/known/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/known/README.md), [`rattle/compiler/interpreter/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/interpreter/README.md) |
| ツール | [`rattle/tools/float-constants/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tools/float-constants/README.md), [`rattle/tools/profile/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tools/profile/README.md), [`rattle/tools/stack-depth/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tools/stack-depth/README.md), [`rattle/tools/frames/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tools/frames/README.md) |
| ブートストラップ | [`rattle/bootstrap/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/bootstrap/README.md), [`rattle/bootstrap/BACKEND.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/bootstrap/BACKEND.md) |
| 例題 | [`rattle/examples/rounding/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/examples/rounding/README.md), [`rattle/examples/chunks/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/examples/chunks/README.md) |
