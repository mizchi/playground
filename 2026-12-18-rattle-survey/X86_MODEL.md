# x86-model: Rattle の定理が最後に立つ機械のモデル

[anthropics/rattle](https://github.com/anthropics/rattle) の `x86-model/` (commit `3237c14`) を読んだメモ。Rattle のバックエンドの定理 `IsCompiledFrom` は、このモデルの上の「Linux プロセス」について述べられている。

[PRACTICES-2.md](PRACTICES-2.md) §8「形式モデルの作り方」で扱った話題は繰り返さない。具体的には、片側のシミュレーションという主張の形、前提 A1〜A49 の番号付け、`manual` / `measured` という証拠のレベル、`Choice` と `Profile`、理由付きの stuck、エラッタの一覧、デモの弱さの公表の 7 つだ。ここではモデルの構造、プロセス層、実行器、Lean と AnTT の二重化、Rattle との接続を扱う。

出典は主に次の文書。パスは `x86-model/` からの相対パス。

- `README.md`
- `x86/README.md`
- `x86/antt/README.md`
- `x86/docs/{CLAIM,THEOREMS,COVERAGE,MEMORY,GUESTS,ERRATA}.md`
- `x86-user/README.md`
- `x86-user/antt/README.md`
- `x86-user/docs/{CLAIM,COVERAGE}.md`
- `x86-run/README.md`
- `x86-run/docs/{DETAILS,BOOT}.md`
- `x86-demo/README.md`
- `x86-examples/README.md`

ほかに Rattle 側の `rattle/docs/THREAT_MODEL_DETAILS.md` と `rattle/compiler/backend/refinement/linux/specs/Executable.antt` を参照した。文書に書いていない理由を補った所には (推測) と付けた。

## 1. 全体像

| フォルダ | 中身 | 言語 | 規模 (`.lean` / `.antt` の行数) |
|---|---|---|---|
| `x86` | 機械: デコーダ、エンコーダ、命令、メモリ順序、ページング、割り込み、仮想マシン | Lean, AnTT | Lean 約 6.1 万行、AnTT 約 10.7 万行 |
| `x86-user` | Linux の下のプロセス。機械の命令とメモリの上に載る | Lean, AnTT | Lean 約 1.8 万行、AnTT 約 3.0 万行 |
| `x86-run` | バイナリをモデルの上で実行し、Linux をブートする | Lean | 約 6 千行 |
| `x86-demo` | 小さな式言語の検証済みコンパイラ | Lean | 約 4 千行 |
| `x86-examples` | Linux、Doom、GCC、Java、Python、nginx、Lean をモデル上で動かすスクリプト | sh | |

行数は commit `3237c14` で `wc -l` を取ったもの。正本は Lean で、AnTT 版は同じファイル名と名前で写したもの (§6)。

## 2. 機械 (`x86`)

### 2.1 命令は「要求の木」

- 命令の意味は `Prog` という木だ (`x86/lean/X86/Machine/Prog.lean`)。
  - 節点は機械の残りへの要求で、「このアドレスを変換せよ」「このバイトを読め」「数を 1 つ選べ」などがある。
  - 節点には、ありうる答えごとに部分木がぶら下がる。
  - 葉は、新しいレジスタ、例外、停止 (HLT など)、ホストとゲストの切り替え、stuck のどれか。
- 型としては `ret` / `exit` / `ask` の 3 構成子からなる自由モナドで、`ask (q : Req) (k : q.Ans → Prog α)` が節点にあたる。
- 機械は 1 ステップに 1 つの要求に答える。異なるプロセッサのステップは交互に進むので、1 命令の要求と要求の間に、他のプロセッサが割り込める。
- README は、この設計を有限の interaction tree (Xia ら, POPL 2020) と呼び、同じ形の Rocq のフレームワークとして ArchSem (POPL 2026) を挙げている。

```
bytes ──decode──▶ instruction ──meaning──▶ tree of requests
                                                  │ one request per step
    processor 0   …   processor n−1  ◀────────────┘
memory = bytes + for each processor and device, a store buffer and code fetched early
```

(推測) こう書くと、命令ごとの意味、並行実行での割り込みの粒度、インタプリタを 1 つの定義から得られる。§2.4 の `InterpreterExact` は、この利点を定理にしたものと読める。

### 2.2 モデル化する範囲

- **モード:** 64 ビット、互換、保護、仮想 8086、リアル。
- **メモリ:** write-back のメモリ、すべてのページングモード、保護キー、アドレスタグ (LAM と UAI)、LASS。
- **割り込み:** x2APIC、FRED、ユーザー割り込み。
- **命令:** AVX10.2、APX、AMX まで。
- **仮想化:** VMX と SVM。どちらも 2 段目のページテーブルを持つ。
- **モデル化しないもの:** デバイスメモリ (つまり xAPIC と I/O APIC)、write-back 以外のメモリ型、マシンチェック、SMM。
- **stuck の扱い:** ユーザーコードが stuck になる条件は数えるほどしかない。トランザクションの開始、同期なしに書き換えたコードの実行などだ。カーネルのコードは、キャッシュの無効化、MTRR の変更などでも stuck になる (`x86/docs/COVERAGE.md`)。

### 2.3 構成 (configuration)

`x86 cfg` の `cfg` は、プロセッサ・RAM・プロファイルを決める。デコード表 `Decode/Map` は Intel XED から導いたもの。読む順番は README にあり、`Model` から始まって `Theory/Theorems` と `Chip/Claim` で終わる。

### 2.4 定理 (Lean と AnTT の両方で証明)

| 定理 | 内容 |
|---|---|
| `RunsAreEx86` | 参照モデル Ex86 (バイト単位の x86-TSO に、非テンポラルストアと文字列ストアを加えたもの) が、実行のデータアクセスを追える |
| `MemoryIsEx86` | メモリ系だけを取り出しても同じことが言える。両ベンダーが許す 2 つの選択の下では、逆向きも成り立つ |
| `Ex86IsTso` | セル単位で見ると、Ex86 は公刊された x86-TSO と同じものを許す |
| `ProfileMonotone` | プロファイルを広げても、ステップが増えるだけ |
| `SubsetMonotone` | デバイスがメモリに触れなければ、命令の少ない stuck しない機械は、大きい機械の無限の実行を追える |
| `InterpreterExact` | インタプリタは、機械とまったく同じステップを踏む |
| `EncodeDecodes` ほか | エンコーダが書いたバイトはその命令にデコードされる。エンコーダが失敗するのは、どのバイト列もその命令にデコードされないときだけ。ポータブルなバイト列は、どちらのベンダーでも同じ命令になる |

`x86/docs/THEOREMS.md` は、各定理が言っていないことを並べている。たとえば次の 3 つだ。

- 機械が参照モデルの許す挙動に実際に到達する、という定理はない。
- 「x86 の実行は x86-TSO だ」と直接述べる定理もない。`RunsAreEx86` と `Ex86IsTso` から導くことは、利用者に任されている。
- 公平な実行が存在するとは言っていない。

### 2.5 主張

主張は「実システムがすることは、最初の stuck か前提の破れまで、`x86 cfg` のどれかの実行もする」という片側のシミュレーションで、テストはしたが証明はしていない (PRACTICES-2 §8)。

この主張は Linux を検証するには足りない。`x86/docs/CLAIM.md` には "No valid profile lets stock Linux be proved correct" とある。素の Linux は stuck になるコードを走らせるうえ、どの有効なプロファイルが許すよりも多くを前提にしているからだ。

## 3. プロセス (`x86-user`)

### 3.1 構造

- プロセスはスレッドの集まりで、各スレッドが `x86` の命令の木を共有メモリの上で走らせる。
- 機械から 2 つの部品を差し替える。
  - アドレス変換には、アドレス空間が答える。
  - システムコール・フォールト・割り込み・シグナルの時点で、カーネルの仕様が処理を引き継ぐ。
- この `Step` は `x86` の `Step` とは別物で、両者を結ぶ定理はない。`x86` の実行についての定理は、プロセスには及ばない。

### 3.2 カーネルはパラメータ

- OS は `Interface` と `Kernel` を与える。`Linux.kernel A scope` は Linux 6.18 が意図する振る舞いで、`A` はアロケータ、`scope` はモデルに含めるプロセスの範囲を表す。
- README には "This is an interface. Programs are proved against it, and an operating system has to be shown separately to match it. Nothing here proves that of any system." とある。
- `x86-user/docs/CLAIM.md` も「どのリリースも一致するとは主張しない」と書いている。

### 3.3 開いた系を「世界」と「アロケータ」で閉じる

**世界 (world)** は I/O オートマトンで、次のことをする。

- プロセスの要求を聞いて返答し、RDTSC と RDRAND に答える。
- 自分でもステップを踏む。シグナルを送る、タイマーを満了させる、スタックを伸ばす、マップしたファイルを書き換える、などだ。
- 世界の選び方で証明の範囲が決まる。README は "a proof says nothing of code for an error, short count or signal that the world never gives" と書いている。

**アロケータ** はパラメータで、選択肢がある。

- `Allocator.any`: Linux がしうる選び方をすべて許す。
- `limited`: ページ数に上限を設け、デマンドページングにする。
- `grantingUpTo`: 上限の範囲内なら、ほとんどの要求を拒まない。
- 拒否はトレースに現れる。ただし「拒否されたから、メモリが足りなかった」とは結論できない。

**スコープ** は、`fork` した子や `execve` したプログラムを、モデルに含めるか世界の側に置くかを決める。

**ファイル記述子の扱い** は細かい。複数のスレッドが同時に `open` / `close` / `accept` / `pipe` を呼ぶと、どの番号が返りうるかを、`othersHeld`、`seen`、`overtaken`、`reused` という場合分けで定めている。

### 3.4 プログラムについての命題

`Correct x86Isa h allocator scope world file launch post` は、おおよそ次のことを言う。

- `file` はロードできる。
- Linux がホスト `h` 上でどうロードしても、アロケータと世界が何をしても、プロセスはモデルの範囲内にとどまる。
- 公平な実行はすべて終わり、終わったときの世界・トレース・終了状態が `post` を満たす。

この命題は 3 つの部品からなる。

| 部品 | 内容 |
|---|---|
| `Defined` | 到達するどの状態も `Modelled` (モデルが扱う範囲) にある |
| `Partial` | 加えて、終わった状態は `post` を満たす |
| `Total` | 加えて、公平な実行は終わる |

`SubsetSuffices` は、命令の部分集合の中で `Defined` なプロセスは全命令 `x86Isa` の下でも `Defined` で、各実行 (公平な実行も含む) が部分集合の中の実行で追える、という定理だ。Rattle の定理が x86-64-v3 の部分集合 (`KeepsToSubset`) を使っているのは、この形に合わせたもの (推測)。

### 3.5 主張と、モデルに含まれないもの

- `x86-user/docs/CLAIM.md` の主張も片側のシミュレーションで、Linux 上でテストしたが証明はしていない。前提は系列ごとに番号が振られている: チップ (L1〜)、ハイパーバイザ、カーネル、起動、資源、プログラム (L20)、プラットフォーム、世界 (U1〜U13)。
- `x86-user/docs/COVERAGE.md` は、ロードできないファイル (32 ビットのプログラムなど) と、`Defined` でないプログラムを列挙している。後者の例:
  - INT n、CLI / STI、ポート I/O。
  - セグメント記述子の読み出し。
  - 同期なしに書き換えたコードの実行。

  C ライブラリの起動処理が `Defined` だとは主張していない。

## 4. 実行器 (`x86-run`)

### 4.1 プロセスとして実行する

- Linux の実行ファイルを `x86-user` のプロセスとして走らせ、手元のマシンを世界にする。Sapphire Rapids のサーバーで毎秒約 25 万命令。
- 型で到達可能性を持ち歩く。メインループは `Reached` 型の値を保持していて、それは「起点からモデルの `Step` で到達した状態」を意味する。`quickKernel_eq` は、実行器のカーネルが `Linux.kernel` と等しいことを証明している。
- ただし `Reached` は、ホストに何を尋ね何を受け取ったかは述べない。したがって出力と終了状態は証明されていない。1 回の実行はゲストの正しさについて何も言わない。
- ホストの shim を使う。外の世界に関わるシステムコールは、代理のプロセスがホスト上で実行する。代理プロセスは Landlock と `confine.c` で閉じ込めるが、"Confinement is best effort"。

### 4.2 ブートする (`--boot`)

- `x86` の機械全体を、リセットから走らせる。
- ボードは次のとおり。
  - プロセッサ: Sapphire Rapids (VMX あり) か Zen 4 (SVM あり) の機能の一部。
  - ファームウェア: リセット番地に 23 命令。
  - デバイス: 8259、8254、16550 の 3 つ。
- 試験したのは Linux 7.0 で、6.12 と 7.2 もブートする。デバイスメモリをモデル化していないので I/O APIC がなく、ファームウェアが x2APIC を有効にする。
- 実行エンジンは 2 つある。
  - 既定の `Fast`: デコード結果と変換をキャッシュし、命令の定義はモデル自身のものを使う。
  - `--interpreter`: プロセッサの 1 ステップごとにモデルのインタプリタを 1 回呼ぶ。10 倍以上遅い。
- 証明されているのは、得られた状態が `x86 cfg` とデバイスがリセットから共に到達するもので、`cfg` が計測済みの系列に対して `Config.Exact` であること。ただし、この構成とちょうど一致する実システムは存在しない。

## 5. デモと実例

- **`x86-demo`:** 64 ビット整数の式を Linux 実行ファイルにコンパイルし、値を出力させる。
  - 定理 `CompilerCorrect` は `x86-user` のプロセスについて述べられ、Lean でだけ証明されている (AnTT 版はない)。
  - 前提は、書き込みがすべて成功し、外から何も作用しない世界、公平な実行などだ。
  - README は、式に入力がないので「値を自分で計算して埋め込むコンパイラでも成り立つ」と自分の定理の穴を指摘している。
- **`x86-examples`:**

| 例 | 内容 | 命令数 | 分 |
|---|---|---|---|
| `linux` | Linux 7.0 を 4 プロセッサでシェルまでブート | 5,200 万 | 9 |
| `kvm` | 同じカーネルが VM の中で 2 つ目の Linux をブート | 4,800 万 | 15 |
| `doom` | Doom で 70 フレーム描画 | 2.5 億 | 15 |
| `gcc` | GCC がレイトレーサをビルドして実行 | 2.3 億 | 14 |
| `java` | OpenJDK の JIT とコレクタ | 1.5 億 | 11 |
| `lean` | Lean がこのモデルについての証明を検査 | 7.2 億 | 50 |
| `nginx` | TLS 1.3 で応答する Web サーバー | 4,300 万 | 3 |
| `python` | スレッド、SQLite、NumPy を使う CPython | 3.4 億 | 17 |

これらの実例はメモリ順序を試していない。プロセスはストアを直接メモリに書き、ブートしたプロセッサは順番に走って、交代の前にストアバッファを空にするからだ。

## 6. Lean と AnTT の二重化

- **正本は Lean。** AnTT 版はファイルごと、名前ごとに写している。`Insn`、`Decode`、`Syntax`、`Virt` の大半は機械的に写したもの。
- **意味の一致は検査していない。** "No check here shows that a definition means the same as its Lean twin, and the runner uses the Lean."
  - Rattle 側も "We test its Lean version and assume that the AnTT version is equivalent" と書いている (`rattle/docs/THREAT_MODEL.md`)。
  - つまり、実チップと突き合わせてテストされているのは Lean 版で、Rattle の定理が使うのは AnTT 版だ。
- **論理の違いで、命題の強さが変わる** (`x86/antt/README.md`)。
  - Lean の `Prop` は AnTT では型になる。`∃` は名前付きの第 1 成分を持つ `×`、`∨` は `⊎` になり、切り詰めは使わない。
  - そのため、ステップはデータになり、存在の証明は証拠を組み立てる。ある実行が `Fair` であることを示すのは Lean より難しい。各時刻を名指しし、どちらの側かを選ばなければならないからだ。
  - 状態と述語は `Type 0` にあるので、型や述語を量化できない。
  - 実システムについての主張は、Lean と同様に古典論理で読む。
- **公理を検査する。**
  - Lean のビルドは、`propext`、`Classical.choice`、`Quot.sound` 以外の公理を使うモジュールを拒否する (`Proofs/Proved`)。`bv_decide` が公理を足すことがあり、それも拒否される。
  - AnTT 版は公理を 1 つも許可していない。
- **AnTT 版で行数が増える。** `x86` では Lean の約 1.75 倍になる。`Init` と `Std` で Lean のコアライブラリの必要な部分を定義し直していることと、エンコーダの証明を Lean から証明項として書き出していること (`Proofs/Encode/Terms`) が効いている (推測)。

## 7. Rattle との接続

- `rattle/compiler/backend/refinement/linux/specs/Executable.antt` は、`X86.Isa` の `x86Isa`、`X86User.Linux.Kernel` の `kernel`、`X86User.Machine.Properties` の `Defined` / `Run` / `Run-Fair`、`World`、`Allocator`、`Host` を import して、`IsCompiledFrom` を述べている。Rattle の最上位の定理は、§3 のプロセスモデルの言葉で書かれている。
- `rattle/docs/THREAT_MODEL_DETAILS.md` の "The machine" が、Rattle 側の前提を書いている。
  - x86-64-v3 のプロセッサと、意図どおりに動く Linux。
  - `SIGKILL` などで殺されたら、そこまでしか保証しない。
  - 「データ用のページは、そのスレッドに約束されたものしか使わない」と「新しいメモリは、マップする呼び出しが戻ってから使う」の 2 つは証明済み。これらが `x86-user/docs/CLAIM.md` の L20 を満たす、という議論は機械検査されていない。
- `asm fn` については、`logic/assembly` が各命令とそのバイト列について述べることを、バックエンドの証明が x86 モデルに照らして検査する (`rattle/docs/THREAT_MODEL_DETAILS.md`)。
- 2026 年 12 月の AI エージェントによる監査は、AnTT とこのモデルを対象外にしている。

## 8. 学べること

PRACTICES-2 §8 に加えて、次の点が読み取れる。

1. **OS は「インターフェイス」として仕様化し、実際の OS との一致は別に示す。** カーネルをパラメータにすれば、プログラムの証明は Linux の実装に依存しない。どのリリースも一致するとは主張しない、と明記している。
2. **環境の非決定性を、世界とアロケータというパラメータに追い出す。** 証明が「どの環境で成り立つか」が型に出る。逆に、世界が起こさないエラーのコードについては何も言わない、という限界も同時に明確になる。
3. **命令を要求の木で書き、1 つの定義から意味・並行性・インタプリタを得る。** `InterpreterExact` でインタプリタと機械の一致を証明し、実行器は `Reached` という型で到達可能性を持ち歩く。実際のソフトウェアを走らせることが、そのまま仕様の妥当性のテストになる。
4. **何が証明済みで何が信頼かを、実行器ごとに分けて書く。** `x86-run` の README は「証明されていること」(状態は到達可能) と「信頼すること」(ホストとのやり取り、shim、Lean のコンパイラ) を別の節に分けている。
5. **2 つの証明系で同じモデルを持つ代償を書く。** 正本を 1 つに決め、もう一方は機械的に写す。意味の一致は前提として明記し、論理の違い (切り詰めがない、`Type 0`) が命題の強さにどう効くかも書く。
6. **公理の使用をビルドのゲートにする。** 許す公理を 3 つに固定し、自動化タクティク (`bv_decide`) が足す公理まで拒否する。`lake build --wfail` なら `sorry` もどこにも残せない。

## 参照先

リンクは commit `3237c14` に固定してある。

| 観点 | ファイル |
|---|---|
| 全体 | [`x86-model/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/README.md) |
| 機械 | [`x86-model/x86/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/README.md), [`x86-model/x86/lean/X86/Machine/Prog.lean`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/lean/X86/Machine/Prog.lean) |
| 機械の主張と限界 | [`x86-model/x86/docs/CLAIM.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/docs/CLAIM.md), [`x86-model/x86/docs/THEOREMS.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/docs/THEOREMS.md), [`x86-model/x86/docs/COVERAGE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/docs/COVERAGE.md) |
| メモリ順序 | [`x86-model/x86/docs/MEMORY.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/docs/MEMORY.md) |
| AnTT 版 | [`x86-model/x86/antt/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86/antt/README.md), [`x86-model/x86-user/antt/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-user/antt/README.md) |
| プロセス | [`x86-model/x86-user/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-user/README.md), [`x86-model/x86-user/docs/CLAIM.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-user/docs/CLAIM.md), [`x86-model/x86-user/docs/COVERAGE.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-user/docs/COVERAGE.md) |
| 実行器 | [`x86-model/x86-run/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-run/README.md), [`x86-model/x86-run/docs/DETAILS.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-run/docs/DETAILS.md), [`x86-model/x86-run/docs/BOOT.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-run/docs/BOOT.md) |
| デモと実例 | [`x86-model/x86-demo/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-demo/README.md), [`x86-model/x86-examples/README.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/x86-model/x86-examples/README.md) |
| Rattle との接続 | [`rattle/compiler/backend/refinement/linux/specs/Executable.antt`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/linux/specs/Executable.antt), [`rattle/docs/THREAT_MODEL_DETAILS.md`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL_DETAILS.md) |
