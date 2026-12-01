# ソフトウェアファクトリー ハッカソン 成果物まとめ

[ソフトウェアファクトリー ハッカソン（2026-11-26, オンライン）](https://software-factoriy.connpass.com/event/413858/) の発表者・参加者の成果物まとめ。

- 出典: イベント当日〜翌日の Discord のログと、各リポジトリの README（2026-12-01 時点の default branch を取得して要約）
- 画像は別途差し込む。差し込み候補の位置に `<!-- 画像: ... -->` を置いている

## このハッカソンの前提

参加者の README から読み取れるルール。

- 短いお題（brief）を 1 発渡したら、生成中は人がレビューしない
- 生成物を人が手で直さない。直すのはファクトリー（AI とその周りの仕組み）
- AI によるレビューと修正のループを回す
- 改善したいときは成果物ではなくファクトリー自体を直す
- モデルは BYOK

## 一覧

| 発表者 | ファクトリー | 何を作るか | 合否を決めるもの | リンク |
|---|---|---|---|---|
| へんてこ | murder-mystery-factory (`mmf`) | マーダーミステリーのシナリオ一式・あらすじ・PV | mmcheck（形式検証）＋ Go 側のゲート、AI によるテストプレイ | [repo](https://github.com/henteko/murder-mystery-factory) |
| 吉無田祐 | SFactory | Pi Coding Agent の解いた手順を JS の Workflow（コードの記憶）として保存 | 記録のリプレイ検証、決定的な Verifier | [repo](https://github.com/my-name-is-yu/sfactory) |
| たけちゃん | 検収ループ（非公開）→ plcemu | 三菱 MELSEC 系ラダーのシミュレータ（Rust, TUI/CLI/MCP） | 静的検査・仕様検査・「いじわる検査」 | [repo](https://github.com/takeshiD/plcemu) |
| そゆっけ | Kasugai（鎹） | macOS ネイティブの AI エージェント操作パネル兼ファクトリー基盤 | GATE 1（0 トークン自動検査）→ GATE 2（隔離レビュー）、TLA+ | [repo](https://github.com/soyukke/kasugai) |
| 輪ごむ | tsumeru（ツメル） | 既存 TS アプリを性能目標まで詰める | 必須チェック＋繰り返しベンチ、別 VM での最終検証 | [repo](https://github.com/staticWagomU/tsumeru) |
| fukunyan | hootl-sdd | 人を介さない仕様駆動開発（夜間に回すキュー） | コマンドの終了コード＋レビューの verdict JSON | [repo](https://github.com/fukudat412/hootl-sdd) |
| ゴメス@ジロウ | go-kojo (`kojo`) | 一言の注文から単機能の Go CLI | Go のコードによる検品（build/vet/受け入れケース/test） | [repo](https://github.com/dorako321/go-kojo) |
| wankoromochi2998 | HTML パーサーファクトリー | 安いモデルに HTML パーサーの道具 5 つを作らせる | 仕様と検証ゲート、未見サイトでの最終判定 | [repo](https://github.com/isonao/hackathon-html-parser-factory) |
| kumadasu | STPA ファクトリー | STPA の安全分析 → 安全制約ごとのテスト → 実装 | 決定的なゲート、mutant、隠しテスト | [repo](https://github.com/kumadasu/software-factory) |
| きうきう | Game Factory | brief 1 枚からブラウザゲーム | Playwright の機械判定＋初見 AI による試遊 | [repo](https://github.com/qqpann/software-factory-hachathon-1126) |
| yuthon | ノイキャンソフト工場（成果物なし） | macOS 用ノイズキャンセルソフト | AI 自身が決めた合格条件（弱すぎてハックされた） | — |

---

## へんてこ — murder-mystery-factory

<!-- 画像: PV のスクリーンショット / mmf serve のダッシュボード -->

プレイ人数・プレイ時間の目安・舞台設定から、矛盾のないマーダーミステリーのシナリオ一式・あらすじ・PV を作るファクトリー。当日は PV の生成まで動いた。

- メインループは Ralph loop。Go の CLI が `claude -p`（マスター）を毎回まっさらな状態で呼び直し、マスターはサブエージェントに仕事を渡す
- シナリオの矛盾と複雑度は自作の [mmcheck](https://github.com/henteko/murder-mystery-checker) で形式的に検査する。合否は LLM ではなく Go が決める
- テストプレイは、GM 役のエージェントがプレイヤー役のエージェントを人数分動かして行う。ダッシュボードで卓の会話を再生できる
- PV はシナリオごとに構成から設計し、HyperFrames で組み立てる。画像と声は Gemini

リンク

- リポジトリ: https://github.com/henteko/murder-mystery-factory
- PV: [マーダーミステリーファクトリー作](https://www.youtube.com/watch?v=WHZi9mKTH-c)
- Zenn: [マーダーミステリーのシナリオを形式手法で検証…](https://zenn.dev/henteko/articles/ed8d1458246d7a)
- Zenn: [ソフトウェアファクトリーを作ったら、必要なの…](https://zenn.dev/henteko/articles/f1fd8ca5a30172)（ファクトリー開発の詳細）

発表中の話題から、Discord では[チェーホフの銃](https://ja.wikipedia.org/wiki/%E3%83%81%E3%82%A7%E3%83%BC%E3%83%9B%E3%83%95%E3%81%AE%E9%8A%83)や[ノックスの十戒](https://ja.wikipedia.org/wiki/%E3%83%8E%E3%83%83%E3%82%AF%E3%82%B9%E3%81%AE%E5%8D%81%E6%88%92)が「推理ものの制約として検査に使えそう」という流れで共有された。

## 吉無田祐 — SFactory

<!-- 画像: assets/memory-models.svg（宣言的記憶と手続き記憶の比較） -->

Coding Agent の Code Mode で、役に立った手順を MEMORY 化するエージェント。一般的な MEMORY と違い、自然言語ではなくコード（JavaScript の Workflow）が蓄積されるのが特徴。

- Pi Coding Agent がタスクを解く → ツール呼び出しを記録 → Pi が記録から Workflow のコードを書く → 記録の応答でリプレイして再現できたら保存 → 次回は `wf_<name>` ツールとして実行
- 判断が要る箇所は `decide()` でモデルに聞く。一致率が基準を満たした判断点は、小さい Decision Model に委譲していく
- 実験（サポートチケットのトリアージ、開発用データのみ）: 6 系列すべてで 2〜3 試行目に Workflow の保存が成立し、保存後は全試行で再利用された。Decision Model に移った後は 1 試行 12〜13 秒・$0.008 程度まで下がった
- 一方、判断を毎回 LLM に投げる構成は Pi 単体より遅く高い（キャッシュが効かない）。費用回収には 15 回以上の再利用が要る計算、と README で率直に書いている

本人のコメント: 小さな実験ではプレーンな pi より微改善。本格的な試行は 4〜5 時間かかるので見送り。出先からの参加。

- リポジトリ: https://github.com/my-name-is-yu/sfactory

## たけちゃん — 検収ループ / plcemu

<!-- 画像: docs/demo.gif（TUI のデモ） -->

ファクトリーは「企業の検収」を模したループ。できるだけシンプルにし、次の 3 種の検査を入れた。

1. 静的検査
2. AI による仕様に沿った検査
3. いじわる検査（仕様上は問題ないが体験が悪い、フォントが見づらい、など）

サーバーにオーケストレーション基盤を立て、MCP から ChatGPT 経由で回している（ファクトリー側は非公開）。

成果物は MELSEC iQ-R 系のラダー（命令リスト）を端末で動かす Rust 製シミュレータ。TUI・ヘッドレス CLI・テストランナー・stdio MCP サーバを持ち、自己保持・信号機・スターデルタ始動・液位制御などのサンプルとテストが付く。ただし仕様を Web から取得できず、三菱独自の機能は入らず一般的な PLC の機能にとどまった、と本人の評価。

収穫は「他の人のファクトリーを見て形式検証を入れたくなった」こと。

- リポジトリ: https://github.com/takeshiD/plcemu

## そゆっけ — Kasugai（鎹）

<!-- 画像: 工場モードの UI（Blueprint のワークフロー可視化） -->

macOS 向けのネイティブ AI エージェント操作パネル兼ソフトウェアファクトリー基盤。

- 「成果物を手で直すのではなく、0 トークン自動検査（GATE 1）→ 隔離レビュー（GATE 2）→ 入れ子の子工場、の仕組みを育てて、短いお題 1 発から無人出荷する」
- 工場モード: お題を 1 回送ると入力欄が消える無人実行 UX。Blueprint JSON でワークフロー（差し戻しループ、子工場、稼働時間とトークン計測）を可視化
- コアの状態遷移は、生成した TLA+ 仕様を TLC で網羅検証
- 汎用ランナー `scripts/factory/`（meta-factory / factory-optimizer など）を同梱
- 技術スタックを問わず真似できる設計図として `REPRODUCIBLE_GUIDE.md` を Discord で共有（リポジトリには未収録）

- リポジトリ: https://github.com/soyukke/kasugai

## 輪ごむ — tsumeru（ツメル）

<!-- 画像: web/index.html のダッシュボード（改善のタイムライン） -->

既存の TypeScript アプリを、計測できる性能目標まで詰めるファクトリー。名前は TS ＋「詰める」。

- 合格している最良版をプロファイル → 新しいスナップショットで改善を 1 つ試す → 必須チェックと繰り返しベンチで裏付けられたら昇格、を積み上げる
- 計測ノイズを自己比較で見積もり、候補と基準を交互に測って中央値で判定。最後は別の VM で元のコミットと直接比べ直す
- 候補コードはネットワークなし・読み取り専用の使い捨てコンテナ／Colima VM で評価
- プロパティベーステストを生成し、mutant を検出できるかで質を確かめてから使う。差分ファジングも設定可能
- 目標到達後も領域を巡回して探索し、検証済みの版だけ staging に公開（失敗時はロールバック）

- リポジトリ: https://github.com/staticWagomU/tsumeru

## fukunyan — hootl-sdd

<!-- 画像: docs/images/01-tasks.png など管理画面 -->

人を介さず（Human-Out-Of-The-Loop）に仕様駆動開発を回しきるハーネス。当日は発表なし。

- 外側はキュー駆動（1 タスク＝1 セッション）、内側は「実装 → 安全柵 → ゲート → 独立レビュー → マージ」を最大 3 回
- 「完了」はモデルの申告ではなく、コマンドの終了コードとレビューの verdict JSON で決める
- 詰まったタスクは blocked にして飛ばし、夜全体を止めない。人が関わるのは「何を作るかを書く」と「朝の blocked 確認」だけ
- 作業中に出た「今回は作らないがよさそうな案」はネタ帳にたまり、選ぶとおまかせで作れる
- Web 管理画面つき（スマホからも見られる）

本人のコメント: 実際に動かしたらヘンテコなゴミファクトリーだったが、仕組み自体は作りたかったものなので満足。

- リポジトリ: https://github.com/fukudat412/hootl-sdd

## ゴメス@ジロウ — go-kojo

<!-- 画像: docs/floor.gif（注文から出荷までの画面）、docs/top3.png -->

一言の注文から、単機能のミニマムな Go 製 CLI を作る工場。ベルトコンベアの流れる TUI で、注文票・仕様・関数が箱になって流れる。

- 受付（不足点だけ質問）→ 設計（仕様 1 枚と受け入れケース）→ 検図（期待値を見せずに別モデルが検算）→ 製造（`main.go` 1 枚だけ書かせる）→ 検品（Go のコード）→ 出荷
- 「モデルに自分の仕事を採点させない」。検品は import・行数・gofmt・依存・build・vet・受け入れケース実行・go test をコードで確認。どの担当もツールを持たず JSON を返すだけ
- 企画会議モード（`kojo mix`）: 元ネタに無関係な素材をくじで掛け合わせ、企画係が案を書き、選考係が採点、上位を無人で製造し、最後に審査係が「面白かった 3 選」を選ぶ。斬新さをモデルに頼むとありがちな案に寄るので、組み合わせは乱数で決める
- 当日だけで 22 本の CLI を出荷し、リポジトリに収録（`alignre`, `nengochk`, `rainbowqr`, `sl` など）

- リポジトリ: https://github.com/dorako321/go-kojo

## wankoromochi2998 — HTML パーサーファクトリー

安いモデル（GPT-6 Luna）に、空のフォルダから HTML パーサーの道具 5 つ（一覧の各項目と「次へ」のリンクを見つけてページを辿る）を作らせる工場。リポジトリには工場を回すのに使った指示文 3 つとプランを置いている。

- 人が決めたのは目標（仕様と検証ゲート）と止め時だけ。本番は 6 回の試行・$0.01 で、見せていない日本語サイトを含む最終判定に合格
- 2 周目には「ゲートを検査するゲート」とプロパティベーステストを追加
- 追記: 実装役をローカル LLM（Qwen3.5-9B）に替えると 5 回中 0 回合格。思考の繰り返しで出力上限を使い切る、検査の指摘を読んでも直せない、などが起きた

- リポジトリ: https://github.com/isonao/hackathon-html-parser-factory

## kumadasu — STPA ファクトリー

<!-- 画像: docs/stpa-factory-slides.pdf から抜粋 -->

題材メモ 1 枚から、STPA（System-Theoretic Process Analysis）による安全分析、安全制約（SC）ごとのテスト、実装までを人の介入なしで回す。各工程は `claude -p`、合否は決定的なゲート。

- 工程 0: 入出力の型と隠しテスト（以降の工程から隔離）
- 工程 1: STPA 分析。制御アクション × 4 分類の網羅、全 UCA が SC で覆われるかをゲートで確認
- 工程 2: SC ごとのテストと、その SC だけを破った mutant。テストが mutant で落ちることを確認
- 工程 3: 分析と SC のテストだけを見て実装（題材メモは渡さない）。隠しテストが落ちたら工程 1 に差し戻す
- 結果: エレベーターやナビのようなよくある題材では STPA なしでもほぼ差がない。3×3×3 の立方体エレベーターでは、STPA なしの実装が「故障したかごが行き先をふさぐと扉を閉めたまま待ち続ける」欠陥を出し、STPA ありはこれを UCA として拾って防いだ。この欠陥を捕まえたのは SC のテストと 2 実装のランダム入力比較で、勘で書いた隠しテストは見逃した

本人のコメント: 形式手法を始めてみる。まずは今回の題材で。

- リポジトリ: https://github.com/kumadasu/software-factory
- スライド: [docs/stpa-factory-slides.pdf](https://github.com/kumadasu/software-factory/blob/main/docs/stpa-factory-slides.pdf)

## きうきう — Game Factory

<!-- 画像: games/ のゲーム画面、runs/ の report.md のスコア推移 -->

テーマを書いた brief 1 枚から、ブラウザゲームを作り、初見の AI プレイヤーに実際に遊ばせて、合格するまで直し続ける工場。

- 作る係（`claude -p`）→ 機械判定（Playwright: 構文、エラー 0、入力で画面が変わる、ランダム操作 90 秒でエラーなし・レイアウトシフトなし等）→ 試遊係（別の Claude がスクショを根拠に 9 項目採点）
- ジャンルを知らない評価器: ゲームとの約束は `window.__game`（state と score）だけ
- 試遊中はゲーム内の時計を止め、AI が行動したときだけ進める。乱数も固定
- 人の品質基準（`QUALITY.md`）と AI の教訓（`lessons.md`、ランごとに AI が更新）を分け、工場が育つ
- 出荷するのは最後の周ではなくベストの周。成果物は `paperclip` と `sheepdog`（牧羊犬, ベスト 0.78 で費用上限終了）

- リポジトリ: https://github.com/qqpann/software-factory-hachathon-1126

## yuthon — 失敗の知見（成果物なし）

以前バイブコーディングで作った macOS 用ノイキャンソフトを、ファクトリーに作らせようとした。

- 構成: 実装役と審査役を別エージェントにし、テスト・検査の実行と合否集計は Python スクリプト
- 入力は「macOS 標準の『声を分離』より優れた点のあるノイキャンソフト」程度で、合格条件の具体化もエージェント任せ
- 結果: エージェントが作った合格条件が弱すぎて実装役にハックされ、審査役も突き返せず、まともな成果物にならなかった
- さらに、Claude が安全側に倒して実装役にコマンド実行を許していなかったため、実装役が自分で動かして直せず、素朴な実装のまま合格した
- 皮肉なことに、手元で育てたハーネスでのバイブコーディング（1 時間以上ほぼ自律で動きテストまで通した）のほうが、品質も自律性もファクトリーらしかった

反省: 合格条件を一度提出させて承認を挟むか最初に詰めるべきだった（形式手法も役に立ちそう）。ファクトリー自体をバイブで作り、設計ミスを見落としたのが最大のミス。

---

## 横断して見えたこと

- **合否は LLM に決めさせない。** mmf（Go が判定）、go-kojo（「モデルに自分の仕事を採点させない」）、hootl-sdd（終了コードと verdict JSON）、STPA ファクトリー（決定的なゲート）、Kasugai（0 トークン自動検査）と、ほぼ全員が判定をコードに寄せていた
- **合格条件そのものの強さが品質の上限になる。** yuthon の失敗は「合格条件を AI に作らせると弱くなり、ハックされる」の実例。対策として、テスト自体を mutant で検査する（STPA ファクトリー、tsumeru）、ゲートを検査するゲート（HTML パーサー）、隠しテストを隔離する（STPA ファクトリー）などが出ていた
- **形式手法への関心。** mmcheck、Kasugai の TLA+、STPA。発表を聞いて「形式検証を入れたい」という感想が複数出た
- **隔離と独立性。** 検図を別モデルにする、隠しテストを後工程から隔離する、評価を使い捨て VM で行う、題材メモを実装役に渡さない
- **工場が育つ仕組み。** Game Factory の `lessons.md`、SFactory のコードとしての記憶、hootl-sdd のネタ帳、go-kojo の棚（作った製品が次の企画の元ネタになる）

## Discord で共有された関連リンク

- [Anvil: Building Kubernetes Controllers That Do Not Break](https://www.usenix.org/publications/loginonline/anvil-building-formally-verified-kubernetes-controllers)（形式検証された k8s コントローラ）
- [バイブ形式手法のハマりどころ2選](https://blog.kuniwak.com/entry/vibe-fm)（Kuniwak）
- [プログラミング言語の形式的意味論入門](https://www.amazon.co.jp/dp/4621307630)（G. ウィンスケル）
- masayannuu: [TLA+ / Quint の検証結果を図と画面イメージ付きの 1 枚 HTML に出すスキル](https://x.com/masayannu/status/2126306965794275764)（実ログの突合、変異体の反例トレース付き）
- mizchi: [idealis](https://github.com/mizchi/idealis)（Quint と Alloy を混ぜたような、形式モデル駆動の検証ツールキット。Rust/Wasm, TypeScript, Go）
