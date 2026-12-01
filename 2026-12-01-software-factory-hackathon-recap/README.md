# ソフトウェアファクトリーオンラインハッカソン 成果物まとめ

[ソフトウェアファクトリーオンラインハッカソン](https://software-factoriy.connpass.com/event/413858/) の発表者・参加者の成果物まとめ。

- 出典: イベント当日〜翌日の Discord のログ、各リポジトリの README（2026-12-01 時点の default branch）、connpass のイベントページ、発表者の Zenn 記事
- 画像は別途差し込む。差し込み候補の位置に `<!-- 画像: ... -->` を置いている

## イベント概要

- 日時: 2026-11-26（木）19:00〜23:00（JST）
- 会場: オンライン（Discord）、参加 60 人
- 主催: suthio、mizchi
- テーマ: 「いろんな人のループ技法を知りたい」。AI にどんな指示を渡し、何を自動で確かめ、うまくいかなかったらどうやり直すか。そのループの組み方・回し方を持ち寄る会

当日作るのは、仕様を入力すると AI が実装し、結果を検査し、必要なら修正して再検査する仕組み（ファクトリー）。何を合格とするか、失敗をどう次の試行に渡すか、どこで止めるかも仕組みに組み込んで、実際に回す。

参加ルール（抜粋）

- 実装は当日 19:00 から。題材や仕様、環境の準備は事前でもよい
- 生成するものは自由（ゲーム、ライブラリ、別のファクトリーを作る再帰的ファクトリーなど）
- AI・トークンは各自で用意（BYOK）。実行環境は自由
- 生成中は人がレビューや修正指示を挟まない。自動テストや AI レビューはファクトリーに組み込める
- 実行後にファクトリー（指示・検査・終了条件など）を直して再生成するのは歓迎。生成済みの成果物を個別に手直しするのは禁止。発表するものは生成された候補から選び、そのまま見せる
- 完成しなくてよい。うまくいかなかった試みや、原因が分からなかったことにも価値がある

発表では、生成されたもの（出なければ何を試してどこで詰まったか）と、ファクトリーの実装（入力、自動検査・レビュー、失敗時の回し直し方）を紹介する。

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
| asa1984 | stop-audit ＋ Factory Monitor | k8s 向け DSL（`new-k8s-dsl`） | Stop のたびに番号付きの検査を走らせ、落ちたら終了を拒否 | — |
| yuthon | ノイキャンソフト工場（成果物なし） | macOS 用ノイズキャンセルソフト | AI 自身が決めた合格条件（弱すぎてハックされた） | — |

---

## へんてこ — murder-mystery-factory

<!-- 画像: PV のスクリーンショット / mmf serve のダッシュボード -->

プレイ人数・プレイ時間の目安・舞台設定から、矛盾のないマーダーミステリーのシナリオ一式・あらすじ・PV を作るファクトリー。当日は PV の生成まで動いた。

- メインループは Ralph loop。Go の CLI が `claude -p`（マスター）を毎回まっさらな状態で呼び直し、マスターはサブエージェントに仕事を渡す
- シナリオの矛盾と複雑度は自作の [mmcheck](https://github.com/henteko/murder-mystery-checker) で形式的に検査する。合否は LLM ではなく Go が決める
- テストプレイは、GM 役のエージェントがプレイヤー役のエージェントを人数分動かして行う。ダッシュボードで卓の会話を再生できる
- PV はシナリオごとに構成から設計し、HyperFrames で組み立てる。画像と声は Gemini
- 方針は「マスターは判断役で、Go が門番」。マスターは `report.json` に次のフェーズを書くだけで、`state.json` を書けるのは Go だけ。レビュー結果がすべて `"verdict": "pass"` でなければ Go が差し戻す

mmcheck について（Zenn 記事 1 本目より）

- シナリオの矛盾（移動時間が足りない、持っていない物を渡す、エンディングが 1 つに定まらない等）を検出する Go の CLI
- 判定のコアを Lean 4 でモデル化し、判定器が仕様を満たすことを証明。証明済みの判定器をオラクルにして、Go 実装と差分テストする
- 検証できる形に書き起こす段階で既存シナリオの曖昧さが見つかり、検証すると手書きシナリオの矛盾が見つかり、証明が進まないことで仕様の穴（同時刻のイベントの処理順で結果が変わる）が見つかった
- 一方、要件 → 仕様書 → Lean のモデル の部分はほぼ保証されておらず、「モデルが仕様」になっている。そこは具体的なシナリオで人が結果を見て判断している

ファクトリーで分かったこと（Zenn 記事 2 本目より）

- 肝は「AI にどう作らせるか」ではなく「できたものを誰が、どうやって合否判定するか」
- 機械的にジャッジできる判定器は、門番であると同時に書き手の道具になる。Go の門番による mmcheck 検査は 15 回中不合格 0 回だったが、ライターエージェントは提出前に自分で mmcheck を 141 回叩き、22 回の違反を事前に潰していた（`--format agent` で直し方のヒントを JSON で返す）
- 機械的にジャッジできない部分で無限ループに陥った。AI 同士のテストプレイで「簡単すぎる」を判定させると、LLM プレイヤーは資料を忘れず証言の時刻を機械的に突き合わせるので、10 回中 8 回が「簡単すぎる」で不合格。難しくしても突破できず、3 時間回して手動で止め、判定を甘くした（記事では「トリックが解けるかどうかの判定だけにした」。コード上の変更点は下記）
- 結論として、ジャッジは 3 つに分けられる
  - 機械的にジャッジできる（矛盾、規模、PV の尺や音量）→ Go の門番に置き、書き手の道具としても渡す
  - 条件に落とせばほぼ機械的にジャッジできる（資料から真相が漏れていないか等）→ LLM の判定役に、ログで確かめられる条件として渡す
  - 機械的にジャッジできない（面白さ、人間にとっての難しさ）→ 合否に使わず、参考情報として人間が見る

コードから見た仕組み

- **規模**: ほぼ Go で約 4,800 行、プロンプトの Markdown が約 1,400 行。一番大きいのは `mmf serve` のダッシュボード（Go 約 1,600 行＋HTML 約 1,100 行）で、ループ・ゲート・状態管理の中核は合わせて 1,000 行強
- **メインループ**: 本体は `Runner.Run` の `for` 一つ。毎回 `state.json` を読み直し、今のフェーズがゲートなら Go の検査を、そうでなければマスターを 1 回だけ動かす（[loop.go#L48-L71](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L48-L71)）。マスターは `claude -p --output-format stream-json` を hc の端末でバックグラウンド起動し、ポーリングで待つ。hc の前面実行が claude の途中で「正常終了」を返す現象を当日観察したため、とコメントにある（[loop.go#L185-L205](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L185-L205)、[hcx.go#L51-L56](https://github.com/henteko/murder-mystery-factory/blob/main/internal/hcx/hcx.go#L51-L56)）
- **遷移の制約**: マスターが選べる次のフェーズは Go の表 `Next` で決まり、先頭の要素だけが「前に進む」遷移（[phases.go#L28-L60](https://github.com/henteko/murder-mystery-factory/blob/main/internal/state/phases.go#L28-L60)）。前に進もうとしてレビューが pass でなければ、Go が 2 番目の遷移へ強制的に戻す。差し戻し先はレビュアーの書いた `target` ではなく表で固定（[loop.go#L153-L161](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L153-L161)）
- **レビューのゲート**: 読むのは `feedback/<phase>-<attempt><suffix>.json` の `verdict` だけ。ファイル名に試行回数が入るので、前の回の pass を使い回せない（[gate.go#L246-L269](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L246-L269)）。一方「must が 1 件でもあれば fail」はプロンプトに書いてあるだけで、Go 側では確かめていない（[_common.md#L12-L29](https://github.com/henteko/murder-mystery-factory/blob/main/prompts/agents/_common.md#L12-L29)）
- **決定的なゲート**: mmcheck の合格条件は 4 人用の 20 項目をコードに直書きし、イベント数などは人数に比例させる（[gate.go#L45-L103](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L45-L103)）。PV は hyperframes check、ffprobe の尺 30〜75 秒、ラウドネス -17〜-13 LUFS、true peak とクリップを数値で判定する（[gate.go#L273-L345](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L273-L345)）。ライターが手元で叩く `mmf gate scenario` は門番と同じ関数を呼ぶ（[main.go#L537-L561](https://github.com/henteko/murder-mystery-factory/blob/main/cmd/mmf/main.go#L537-L561)）
- **テストプレイの合否**: Go が見るのは judge が書く JSON の真偽値で、`culprit_ok && motive_ok && trick_ok && !too_easy` なら合格（[gate.go#L176-L191](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L176-L191)）。犯人と動機の正解は今も必須で、緩めたのは `too_easy` の定義のほう。「議論が早く終わった」「詰まらなかった」を理由にせず、資料から真相が漏れている・決め手が 1 点に集中している、というシナリオの欠陥だけを `too_easy` にする、とプロンプトで定めている（[testplay-judge.md#L7-L20](https://github.com/henteko/murder-mystery-factory/blob/main/prompts/agents/testplay-judge.md#L7-L20)）。プレイ回数は定数 `Plays = 2`
- **プレイヤーとの会話の中継**: プレイヤーはツールなしの対話型 claude で、作業ディレクトリには自分の資料しか置かない。返答は hc から受け取れないので、`~/.claude/projects/<slug>/*.jsonl` の会話記録を読んで新しい返答を取り出す（[agent.go#L223-L310](https://github.com/henteko/murder-mystery-factory/blob/main/internal/agent/agent.go#L223-L310)）。ダッシュボードの mmcheck 使用回数も同じ記録から数えている（[stats.go#L21-L33](https://github.com/henteko/murder-mystery-factory/blob/main/internal/web/stats.go#L21-L33)）
- **上限と予算**: フェーズごとの入場回数の上限（既定 15、`scenario.testplay` は 4 など、[config.go#L82-L96](https://github.com/henteko/murder-mystery-factory/blob/main/internal/config/config.go#L82-L96)）、最初の mmcheck 合格までの実時間の予算（既定 20 分。マスターのタイムアウトは 1 反復の上限と予算の残りの短いほう、[loop.go#L75-L90](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L75-L90)）、`report.json` の不備（無い・壊れている・許されない遷移）が 3 回続いたら error、の 3 つ。不備の理由は `feedback/mmf-iter-NNN.json` に書いて次のマスターに読ませる（[loop.go#L137-L149](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L137-L149)）。金額の予算はない
- **小さな工夫**: 反復ごとの状態は作業ツリーの外に置いた git（`.history`）に commit する。`runs/<id>` を普通の git リポジトリにすると、claude が別プロジェクトとみなして trust の確認で止まるため（[loop.go#L315-L341](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L315-L341)）。プロンプトはバイナリに埋め込み、`missingkey=error` で変数の入れ忘れをエラーにする（[prompts.go#L10-L28](https://github.com/henteko/murder-mystery-factory/blob/main/prompts/prompts.go#L10-L28)）

リンク

- リポジトリ: https://github.com/henteko/murder-mystery-factory
- 検査器: https://github.com/henteko/murder-mystery-checker
- PV: [マーダーミステリーファクトリー作](https://www.youtube.com/watch?v=WHZi9mKTH-c)
- Zenn: [マーダーミステリーのシナリオを形式手法で検証しようとしたら、バグと曖昧さが見つかった](https://zenn.dev/henteko/articles/ed8d1458246d7a)
- Zenn: [ソフトウェアファクトリーを作ったら、必要なのは「機械的にジャッジできる仕組み」だとわかった](https://zenn.dev/henteko/articles/f1fd8ca5a30172)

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

一言の注文から、単機能のミニマムな Go 製 CLI を作る工場。ベルトコンベアの流れる TUI で、注文票・仕様・関数が箱になって流れる。

![注文から出荷まで: 「文字を入力したらレインボーなQRコードが派手なアニメーションとともに表示される」の注文で rainbowqr を出荷した画面](images/go-kojo-shipped.webp)

![企画会議: くじ引きで掛け合わせた案を採点し、上位 5 本を並行して製造している画面](images/go-kojo-mix.webp)

本人のコメント（当日はキャプチャで発表）: キラキラした見た目じゃないとテンションが上がらないので煌びやかにした。作っているうちに「ワンショットで作りたいものを依頼するのと何が違うんだ」と感じ、ファクトリーの中で企画会議をして、勝手にアイデアを掛け合わせて作り続けるようにした。点数をつけて上位の作品を教えてくれる。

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

コードから見た仕組み

- **メインループは素朴な for ループ**（[run.mjs#L91-L109](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/run.mjs#L91-L109)）。各係は `claude -p --output-format json` を子プロセスで起動し、プロンプトは stdin で渡す。費用は返ってきた `total_cost_usd` を足し上げる（[claude.mjs#L18-L52](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/lib/claude.mjs#L18-L52)）
- **周のスコアは「機械判定の通過率 × 0.3 ＋ 試遊点 × 0.7」**で、クリアが早すぎれば試遊点を割り引く（[run.mjs#L41-L45](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/run.mjs#L41-L45)）。ベストは厳密に上回ったときだけ更新し、同点は停滞に数える。費用上限は周の終わりに判定するので、sheepdog は上限 $15 に対して $17.04 で止まった
- **直す起点はベストの周ではなく、常に直前の周。** 作る係は同じ作業ディレクトリの `index.html` を上書きし続け、渡されるのは直前の周の評価とスクショだけ。道具は Read / Write / Edit のみで Bash はない（[build.mjs#L58-L63](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/build.mjs#L58-L63)）。そのため `lessons.md` にある「出す前に機械判定を自分で通す」「点が下がったら最高点の版に戻す」は、今のコードでは作る係が実行できない教訓になっている
- **機械判定は「同じ条件で撮り比べる」作り。** `Math.random` を種付きの乱数に差し替え、時計を止めて、入力なし 2 回と入力あり 1 回を撮って比べる（[browser.mjs#L6-L17](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/lib/browser.mjs#L6-L17)、[gate.mjs#L62-L91](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/gate.mjs#L62-L91)）。レイアウトシフトは PerformanceObserver で取り、標準の CLS が除外する入力直後のシフトも数えて、ずれた要素を「タグ＋文字列（数字は # に伏せる）」で報告する（[browser.mjs#L24-L52](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/lib/browser.mjs#L24-L52)）
- **試遊はページ 1 枚を抱えた localhost の HTTP サーバー**（[play-server.mjs#L56-L113](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/play-server.mjs#L56-L113)）。リクエストを Promise のキューで 1 つずつ処理し、行動回数の上限もサーバー側で強制する。1 手ごとにスクショ・新しいエラー・その手で起きたシフト量・state を返す。試遊 AI が叩く `play.mjs` は POST を 1 回送るだけの 20 行で、試遊 AI に許すツールは `Bash(node play.mjs:*)` と Read だけ。採点は返答の最後の json ブロックから拾う（[playtest.mjs#L6-L37](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/playtest.mjs#L6-L37)）
- **lessons.md は AI に全文を書き直させる。** 先頭行が `# 工場の教訓` でなければ結果を捨て、更新前後をランのディレクトリに残す（[lessons.mjs#L36-L48](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/lessons.mjs#L36-L48)）
- **工場自体が当日中に育っている。** 1 本目の paperclip ランは試遊 6 項目でシフト判定もクリア時間の計測もないが、2 本目のランでは 9 項目・シフト判定・ボリューム実測が入り、0.73 → 0.85 で完成した。1 周目の指摘「10 万本は遠すぎる、3〜4 万本に下げる」に対し、作る係は逆に目標を 20 万本に上げて生産の伸びを強め、試遊 AI は 7 分 19 秒でクリアした（[report.md](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/runs/paperclip/20261126-120221/report.md#L9-L28)）
- **sheepdog は 6 周中 3 周が「ランダム操作で何も変化しない」で落ちた**（[report.md](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/runs/sheepdog/20261126-132726/report.md#L9-L24)）。現行の判定は「画面が動いていれば進行あり」に緩められており、ランの後に判定を直したと見られる（推測）。試遊 AI は一度も全ステージをクリアしておらず、その場合ボリュームは「測定不能」として合格を妨げない（[volume.mjs#L19-L25](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/volume.mjs#L19-L25)）
- **規模**: `factory/` は自己テスト込みで約 1,340 行、プロンプト約 110 行、依存は playwright だけ。3 ランで計 13 周、総費用 $34.46。ゲームは単一 HTML で 892 行（まがりがね工房）と 638 行（ひつじ追いの丘）

- リポジトリ: https://github.com/qqpann/software-factory-hachathon-1126

## asa1984 — Factory Monitor / stop-audit

![Factory Monitor: 同じお題 new-k8s-dsl を bare と stop-audit の 2 構成で並走させ、stop-audit 側で検査が落ちて Stop が拒否された場面](images/asa1984-factory-monitor.webp)

Discord には画面キャプチャのみ。以下は画面から読み取れる範囲。

- 同じお題（`new-k8s-dsl`、Kubernetes 向けの DSL らしい）を、`bare`（素のエージェント）と `stop-audit` の 2 構成で並走させ、Factory Monitor で比べている
- `stop-audit` は、エージェントが終わろうとする（Stop）たびに `.factory/checks/` の検査を走らせ、落ちていれば「まだ終われない。検査が失敗した。」と失敗内容を返して Stop を拒否する
- 検査は番号順に `00-build` / `10-fmt` / `20-test` / `30-requirements` / `35-cli-examples` / `40-docs` / `50-fuzz`。キャプチャの時点では build・fmt・test は通り、要件ごとのテスト（`TestReqPlainKRM` など）が無いことを `30-requirements` が指摘している
- モニターには状態、経過時間（上限 30 分）、ツール呼び出し数、Stop / 拒否の回数（3 / 3）、監査の回数、出力トークン、費用、モデル（opus）が並び、タイムラインとフィード（思考・ツール・サブエージェントの表示切り替え）で中身を追える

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

- **合否は LLM に決めさせない。** mmf（Go が判定）、go-kojo（「モデルに自分の仕事を採点させない」）、hootl-sdd（終了コードと verdict JSON）、STPA ファクトリー（決定的なゲート）、Kasugai（0 トークン自動検査）、asa1984 の stop-audit（検査が通るまで Stop を拒否）と、ほぼ全員が判定をコードに寄せていた
- **機械で判定できない「良さ」が残る。** 面白さや人間にとっての難しさは、mmf では合否から外して人が見ることにした。Game Factory は人が書く `QUALITY.md` と試遊 AI の採点を組み合わせ、たけちゃんの「いじわる検査」は体験の悪さを狙った
- **判定器は門番であり、作る側の道具でもある。** mmf のライターは提出前に mmcheck を 141 回自分で叩いていた。Game Factory の作る係も、出す前に機械判定を自分で通すよう教訓に書いている
- **合格条件そのものの強さが品質の上限になる。** yuthon の失敗は「合格条件を AI に作らせると弱くなり、ハックされる」の実例。対策として、テスト自体を mutant で検査する（STPA ファクトリー、tsumeru）、ゲートを検査するゲート（HTML パーサー）、隠しテストを隔離する（STPA ファクトリー）などが出ていた
- **形式手法への関心。** mmcheck、Kasugai の TLA+、STPA。発表を聞いて「形式検証を入れたい」という感想が複数出た
- **隔離と独立性。** 検図を別モデルにする、隠しテストを後工程から隔離する、評価を使い捨て VM で行う、題材メモを実装役に渡さない
- **工場が育つ仕組み。** Game Factory の `lessons.md`、SFactory のコードとしての記憶、hootl-sdd のネタ帳、go-kojo の棚（作った製品が次の企画の元ネタになる）

## Discord で共有された関連リンク

- [Anvil: Building Kubernetes Controllers That Do Not Break](https://www.usenix.org/publications/loginonline/anvil-building-formally-verified-kubernetes-controllers)（形式検証された k8s コントローラ）
- [バイブ形式手法のハマりどころ2選](https://blog.kuniwak.com/entry/vibe-fm)（Kuniwak）
- [プログラミング言語の形式的意味論入門](https://www.amazon.co.jp/dp/4621307630)（G. ウィンスケル）
- [トレーディングカードゲームの開発プロセス - Xross Starsの実例より学ぶマイルストーン管理とプロトタイピング](https://note.com/jey_p/n/nc8b8ef71a9ab#c027f05a-18bd-4cb1-8dac-1f3155306c6b)（Jey.P. / 吉田賢志、CEDEC2026 の講演録）。開発をフェイズに区切り、フェイズごとに「目標・制作内容・評価基準」を決め、マイルストーンで成果物を検証して次へ進むか決める（フェイズゲート）。リンク先のマスターフェイズでは、最初に「バランスが良い状態」を優先順位つきで定義し（先攻・後攻の勝率、決着ターンの分布、デッキやカードの選択肢など）、終盤ほど定量データを重視する。人の感覚では数 % の勝率差に気づけないので、試合結果をスプレッドシートに記録し続けて先攻有利を見つけた。「面白さ」のような機械で判定しにくい良さを、測れる指標に落としてゲートにする実例
- masayannuu: [TLA+ / Quint の検証結果を図と画面イメージ付きの 1 枚 HTML に出すスキル](https://x.com/masayannu/status/2126306965794275764)（実ログの突合、変異体の反例トレース付き）
- mizchi: [idealis](https://github.com/mizchi/idealis)（Quint と Alloy を混ぜたような、形式モデル駆動の検証ツールキット。Rust/Wasm, TypeScript, Go）
