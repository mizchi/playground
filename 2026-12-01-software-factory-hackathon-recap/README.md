# ソフトウェアファクトリーオンラインハッカソン 成果物まとめ

[ソフトウェアファクトリーオンラインハッカソン](https://software-factoriy.connpass.com/event/413858/) の発表者・参加者の成果物まとめ。

- 出典: イベント当日〜翌日の Discord のログ、各リポジトリの README（2026-12-01 時点の default branch）、connpass のイベントページ、発表者の Zenn 記事
- 画像は別途差し込む。差し込み候補の位置に `<!-- 画像: ... -->` を置いている
- 読み物としての開催レポートは [article.md](article.md)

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
| mizchi（主催） | TRPG ファクトリー（factory-playground） | 一言から 1 話完結の TRPG シナリオ | 引用 ID の照合つき LLM 採点、席ごとの感想、整合性監査、評価器の較正 | [repo](https://github.com/mizchi/factory-playground) |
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
- **レビューのゲート**: 読むのは `feedback/<phase>-<attempt><suffix>.json` の `verdict` だけ。ファイル名に試行回数が入るので、前の回の pass を使い回せない（[gate.go#L246-L269](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L246-L269)）。「must が 1 件でもあれば fail」という規則はプロンプトで伝え、Go は verdict の値を受け取る分担になっている（[_common.md#L12-L29](https://github.com/henteko/murder-mystery-factory/blob/main/prompts/agents/_common.md#L12-L29)）
- **決定的なゲート**: mmcheck の合格条件は 4 人用の 20 項目をコードに直書きし、イベント数などは人数に比例させる（[gate.go#L45-L103](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L45-L103)）。PV は hyperframes check、ffprobe の尺 30〜75 秒、ラウドネス -17〜-13 LUFS、true peak とクリップを数値で判定する（[gate.go#L273-L345](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L273-L345)）。ライターが手元で叩く `mmf gate scenario` は門番と同じ関数を呼ぶ（[main.go#L537-L561](https://github.com/henteko/murder-mystery-factory/blob/main/cmd/mmf/main.go#L537-L561)）
- **テストプレイの合否**: Go が見るのは judge が書く JSON の真偽値で、`culprit_ok && motive_ok && trick_ok && !too_easy` なら合格（[gate.go#L176-L191](https://github.com/henteko/murder-mystery-factory/blob/main/internal/gate/gate.go#L176-L191)）。犯人と動機の正解は今も必須で、緩めたのは `too_easy` の定義のほう。「議論が早く終わった」「詰まらなかった」を理由にせず、資料から真相が漏れている・決め手が 1 点に集中している、というシナリオの欠陥だけを `too_easy` にする、とプロンプトで定めている（[testplay-judge.md#L7-L20](https://github.com/henteko/murder-mystery-factory/blob/main/prompts/agents/testplay-judge.md#L7-L20)）。プレイ回数は定数 `Plays = 2`
- **プレイヤーとの会話の中継**: プレイヤーはツールなしの対話型 claude で、作業ディレクトリには自分の資料しか置かない。返答は hc から受け取れないので、`~/.claude/projects/<slug>/*.jsonl` の会話記録を読んで新しい返答を取り出す（[agent.go#L223-L310](https://github.com/henteko/murder-mystery-factory/blob/main/internal/agent/agent.go#L223-L310)）。ダッシュボードの mmcheck 使用回数も同じ記録から数えている（[stats.go#L21-L33](https://github.com/henteko/murder-mystery-factory/blob/main/internal/web/stats.go#L21-L33)）
- **上限と予算**: フェーズごとの入場回数の上限（既定 15、`scenario.testplay` は 4 など、[config.go#L82-L96](https://github.com/henteko/murder-mystery-factory/blob/main/internal/config/config.go#L82-L96)）、最初の mmcheck 合格までの実時間の予算（既定 20 分。マスターのタイムアウトは 1 反復の上限と予算の残りの短いほう、[loop.go#L75-L90](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L75-L90)）、`report.json` の不備（無い・壊れている・許されない遷移）が 3 回続いたら error、の 3 つ。不備の理由は `feedback/mmf-iter-NNN.json` に書いて次のマスターに読ませる（[loop.go#L137-L149](https://github.com/henteko/murder-mystery-factory/blob/main/internal/loop/loop.go#L137-L149)）。上限は回数と時間で管理している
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

コードから見た仕組み

- **規模と配線**: 全部 TypeScript で約 5,500 行。Pi 拡張の本体（`extensions/sfactory/`）は約 1,860 行で、実験基盤 `experiments/` のほうが大きい（約 2,400 行）。1 つの Pi 拡張がイベントフックとツールを登録するだけで成り立つ。`tool_result` フックがツール呼び出しを記録し、2 回以上呼んだ実行だけを `.pi/traces/` に書き出す（[index.ts#L185-L206](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L185-L206)）。副作用かどうかは Pi のツール注釈 `readOnlyHint` だけで決め、注釈のないツールは副作用扱い（[index.ts#L121-L122](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L121-L122)）。Workflow を書く専用の生成器はなく、Pi 本体のモデルが [SKILL.md](https://github.com/my-name-is-yu/sfactory/blob/main/skills/workflow-compile/SKILL.md?plain=1#L98-L106) に従って書く
- **保存を促すのは命令ではなく通知**: 新しい依頼を過去のトレースと文字バイグラムの Jaccard 係数で比べ、0.5 以上なら「まとめれば次は安い」という一文を会話に差し込む（[index.ts#L139-L172](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L139-L172)）。文字の 2-gram なので空白のない日本語でも拾える。コメントは "A nudge, not a router"
- **保存ゲートは決定的な論理積**: リプレイ中のツール呼び出しには記録した応答だけで答え、照合キーは「ツール名＋キーをソートした正規化 JSON」の完全一致（[replay.ts#L72-L117](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/replay.ts#L72-L117)）。合格は「実行が ok」「記録された副作用の再現漏れ 0」「判断の食い違い 25% 以下」のすべて（[replay.ts#L197-L211](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/replay.ts#L197-L211)）。保存済みのフィクスチャも全部リプレイし、1 つでも落ちれば `NOT SAVED`
- **「記録と一致する判断を探す」は総当たり探索**: 手作業の記録には decide() の答えがなく副作用しか残らない。実行が止まったら直前の副作用より後の判断だけを容疑者にし、新しい判断から選択肢を入れ替えて再実行、先まで進んだ組み合わせを採用する（[replay.ts#L162-L195](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/replay.ts#L162-L195)）。上限は再実行 200 回・1 回の探索で 64 通り。LLM の答えは（判断点, state）ごとにキャッシュするので、探索しても LLM 呼び出しは増えない。冒頭のコメントは、ゲートが確かめるのは「記録を再現できる答え方がある」ことで「LLM がいまその答えを出す」ことではない、と明言している（[replay.ts#L8-L14](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/replay.ts#L8-L14)）
- **QuickJS の安全策**: Pi の `CodemodeSandbox` で、メモリ 256MB・ツール 200 回・decide/ask 合計 200 回・5 分（[engine.ts#L51-L56](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/engine.ts#L51-L56)）。escalate や予算超過では AbortController で VM ごと止め、その後の呼び出しも弾くので、スクリプトが try/catch で握りつぶせない（[engine.ts#L61-L79](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/engine.ts#L61-L79)）。workflow.js の SHA-256 が違えば実行拒否、ツールスキーマのハッシュが違えば拒否して candidate に戻す（[index.ts#L388-L406](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L388-L406)）
- **decide() と Decision Model**: LLM には structured output を使わず `{"answer": "<label>"}`（無ければ null）で答えさせ、本文から JSON を抜いて決定的に検査する。null は Workflow 全体を止める（[decide.ts#L159-L189](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/decide.ts#L159-L189)）。委譲の閾値は `calibrate()` が決め、20 件以上のサンプルを信頼度順に並べて「一致率 95% 以上かつ全体の 30% 以上を残せる最小の信頼度」を選ぶ。満たせなければ LLM 担当に戻る（[decide.ts#L26-L33](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/decide.ts#L26-L33)、[L130-L144](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/src/decide.ts#L130-L144)）。閾値に下限は設けておらず、README の「0.49 と 0.14 まで下がった」は較正データで全件が一致したことの表れ。未見データでの検証は README 自身も次の課題に挙げている。委譲後も 10 回に 1 回は LLM が監査する
- **状態遷移と引き継ぎ**: candidate → probation → trusted（3 回連続成功）。失敗で 1 段落ち、escalate は「扱えない入力を断るのは正しい」として連続成功を崩さない（[index.ts#L450-L469](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L450-L469)）。失敗時は「すでに適用した副作用（繰り返すな）」を列挙して残りを Pi に引き継ぐ（[index.ts#L343-L374](https://github.com/my-name-is-yu/sfactory/blob/main/extensions/sfactory/index.ts#L343-L374)）
- **採点と隔離**: Verifier は初期・期待・最終状態の 3 つを比べ、触ってはいけないチケットの変化（巻き添え）も数える（[task.ts#L83-L152](https://github.com/my-name-is-yu/sfactory/blob/main/experiments/tasks/tickets/task.ts#L83-L152)）。正解データの隔離はプロンプト任せではなく、runner が read を試行ディレクトリに制限し bash と write を外す（[runner.ts#L140-L157](https://github.com/my-name-is-yu/sfactory/blob/main/experiments/lib/runner.ts#L140-L157)）。ask() で生成した文はリプレイで再現できないので ignore に入れる決まりで、返信の下書きのような生成部分はリプレイ検証の対象から外す設計になっている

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

コードから見た仕組み（生成物 plcemu。ファクトリー本体は非公開）

- **規模**: Rust で約 1,970 行（`engine.rs` 871 行、`tui.rs` 366 行など）。依存は serde・serde_json・ratatui の 3 つだけで、CLI パーサも MCP SDK も使わない。成功 0・シミュレーション異常 1・入力の誤り 2 の終了コードと、エラー時も stdout に `{"ok":false,...}` を出す作りで、機械から呼ばれる前提になっている（[main.rs#L18-L27](https://github.com/takeshiD/plcemu/blob/main/src/main.rs#L18-L27)）
- **スキャンサイクル**: `Plc::scan()` が入力イメージを X に一括コピー → ラングを上から実行 → 時刻を `scan_ms` だけ進める（[engine.rs#L665-L687](https://github.com/takeshiD/plcemu/blob/main/src/engine.rs#L665-L687)）。壁時計を見ないので、CLI・テスト・MCP で結果が再現する。命令リストはそのままスタックマシンで解釈し、MPS/MRD/MPP は別スタックで分岐点を保存する（[engine.rs#L689-L728](https://github.com/takeshiD/plcemu/blob/main/src/engine.rs#L689-L728)）
- **境界の扱い**: タイマは最初のスキャンでは加算しない（「経過時間＝スキャン時間×(実行回数−1)」）。16bit の加減算はラップ、乗算は 2 ワード格納、0 除算は演算エラーでラッチ。それぞれ単体テストで固定している（[tests.rs#L96-L177](https://github.com/takeshiD/plcemu/blob/main/src/tests.rs#L96-L177)）。一方、読込時の静的検査は「各ラングに出力命令がある」ことだけで、先頭の AND のような構造エラーは実行時まで分からない（[format.rs#L50-L52](https://github.com/takeshiD/plcemu/blob/main/src/format.rs#L50-L52)）
- **CI の否定テスト**: fmt・`clippy -D warnings`・単体テスト・全サンプルのテストに加え、わざと落ちる `failing.test.json` が「成功してしまったら CI を落とす」（[ci.yml#L13-L19](https://github.com/takeshiD/plcemu/blob/main/.github/workflows/ci.yml#L13-L19)）。テストランナーが本当に失敗を検出できるかを確かめている
- **MCP サーバは自前の 70 行**: 標準入力を 1 行 1 JSON-RPC で読み、`simulate`・`run_tests`・`check_program` を CLI と同じ関数で処理する。`program` はファイルパスでもインライン JSON でもよく、LLM がその場で書いたラダーを試せる（[main.rs#L168-L228](https://github.com/takeshiD/plcemu/blob/main/src/main.rs#L168-L228)）
- **ファクトリーの痕跡**: ルートの [order.json](https://github.com/takeshiD/plcemu/blob/main/order.json) はスキーマ名 `kenshu-loop/order@1` の発注書で、R1〜R11 の要件（goal / constraint、must 付き）と対象外が並び、「GitHub への push と紹介スライドは発注者側が担当」と役割分担まで書いてある。`.gitignore` には `.kenshu/` がある。要件と成果物はほぼ 1 対 1 で、R2 が三菱資料との相違表（[docs/melsec-compat.md](https://github.com/takeshiD/plcemu/blob/main/docs/melsec-compat.md)）、R9 が tmux でキーを送って GIF を撮る [record-demo.sh](https://github.com/takeshiD/plcemu/blob/main/scripts/record-demo.sh) に対応する

- リポジトリ: https://github.com/takeshiD/plcemu

## そゆっけ — Kasugai（鎹）

<!-- 画像: 工場モードの UI（Blueprint のワークフロー可視化） -->

macOS 向けのネイティブ AI エージェント操作パネル兼ソフトウェアファクトリー基盤。

- 「成果物を手で直すのではなく、0 トークン自動検査（GATE 1）→ 隔離レビュー（GATE 2）→ 入れ子の子工場、の仕組みを育てて、短いお題 1 発から無人出荷する」
- 工場モード: お題を 1 回送ると入力欄が消える無人実行 UX。Blueprint JSON でワークフロー（差し戻しループ、子工場、稼働時間とトークン計測）を可視化
- コアの状態遷移は、生成した TLA+ 仕様を TLC で網羅検証
- 汎用ランナー `scripts/factory/`（meta-factory / factory-optimizer など）を同梱
- 技術スタックを問わず真似できる設計図として `REPRODUCIBLE_GUIDE.md` を Discord で共有（リポジトリには未収録）

コードから見た仕組み

- **規模とプロセス構成**: Swift 約 37,500 行、Kizu 約 11,700 行が中心で、ファクトリーランナー（.mjs 4 本）は約 3,700 行。アプリが `node <runner> run ...` を子プロセスで起動し、ランナーは進捗を `trace.json` にアトミックに書き、アプリが 0.8 秒ごとに読み直す（[FactoryModels.swift#L1179-L1264](https://github.com/soyukke/kasugai/blob/main/app/Sources/FactoryModels.swift#L1179-L1264)）。逆向きはランナーが Unix ソケットでアプリにエージェントのスレッドを作らせる。ファイルをメッセージバスにしているので、アプリを再起動してもランナーは走り続ける
- **エージェントの起動**: ソケットに `launch` → `wait`（30 秒ずつ、`auto_approve:true`）→ `read` を送る（[meta-factory.mjs#L149-L209](https://github.com/soyukke/kasugai/blob/main/scripts/factory/meta-factory.mjs#L149-L209)）。承認待ちは自動で許可される。既定モデルは opencode 経由の glm。トークン量は API の実測ではなく文字数からの見積もりで、`tokens_estimated:true` を付けている
- **差し戻すと工場の設計からやり直す**: 1 工場モードの 1 周は、設計エージェントが専用工場（`blueprint.json`・`spec.json`・`lint.mjs`）を書く → 工場を検査 → 実装エージェントが作品を作る → GATE 1 → GATE 2。レビューの `factory_improvements` は工場側へ、`issues` は作品側へ返る（[meta-factory.mjs#L645-L952](https://github.com/soyukke/kasugai/blob/main/scripts/factory/meta-factory.mjs#L645-L952)）
- **GATE 1 の lint も LLM が書く**: 工場ごとの `lint.mjs` を生成させ、`fetch(` や外部 URL がないこと、`--self-test`（正常サンプルが通り、壊したサンプルが落ちる）が通ることを要求する（[meta-factory.mjs#L450-L509](https://github.com/soyukke/kasugai/blob/main/scripts/factory/meta-factory.mjs#L450-L509)）。続く CDP 検査はヘッドレス Chrome でスクショを撮り、同じ Chrome の canvas で縮小して輝度の標準偏差・黒画素の比率を計算する。画像ライブラリを使わずブラウザ自身に解析させている（[check-artifact-cdp.mjs#L149-L200](https://github.com/soyukke/kasugai/blob/main/scripts/factory/check-artifact-cdp.mjs#L149-L200)）。クリック前後の差分は画面表示に使い、合否には含めていない。Chrome が見つからない環境ではこの検査を飛ばして先へ進む
- **GATE 2 の「隔離」はセッションの分離**: レビュアーは新しく起動したスレッドで、実装側の会話履歴を持たない（cwd は同じ run ディレクトリ）。合否は `score >= min_review_score` で決める。レビューの返答が JSON として読めなかったときは仮の点数（84）で先へ進むので、ここを不合格側に倒すとさらに堅くなりそう（[meta-factory.mjs#L850-L858](https://github.com/soyukke/kasugai/blob/main/scripts/factory/meta-factory.mjs#L850-L858)）
- **量産モードは GATE 1 中心**: お題に「3 個」「5 工場」のような数があると量産モードになり、最大 4 並列で製造して全候補に GATE 1 をかける。「独立レビュー」の段では LLM を呼ばず、GATE 1 の合格率から点数（`70 + 合格率×22`）を出して速さを優先している（[meta-factory.mjs#L1106-L1108](https://github.com/soyukke/kasugai/blob/main/scripts/factory/meta-factory.mjs#L1106-L1108)）
- **入れ子の子工場**: メタ工場が生成した工場は正規化され、カタログの「採用する」で工場一覧にコピーされ、同じランナーで実行できる。組込みの「ゲーム工場」は子工場 `mv-music` を持つ定義だが、子工場の実行を記録するランナーは公開リポジトリにはまだ入っておらず、UI 側が先に表示の準備をしている段階
- **工場改善工場（factory-optimizer.mjs）**: 山登り法。変異役に「仮説を 1 つだけ」入れたパッチを書かせ、`0.65×品質 + 0.2×GATE 1 − 時間ペナルティ − トークンペナルティ` が前回の最良を上回れば KEEP して工場の正本を上書きする（[factory-optimizer.mjs#L358-L368](https://github.com/soyukke/kasugai/blob/main/scripts/factory/factory-optimizer.mjs#L358-L368)）。各世代の計測は 1 回なので、複数回測って平均を取れば KEEP / REVERT の判断がさらに安定しそう
- **TLA+ の対象はアプリ側の状態機械**: Swift の `FactoryRunMachine`（8 状態 × 11 イベント）と Kizu のターン・セッションの状態機械を、全組の遷移表として JSON に出し、TLA+ に変換する。生成し直した結果とコミット済みの .tla がずれたら CI で落とす（[machine-tla](https://github.com/soyukke/kasugai/blob/main/scripts/machine-tla#L144-L171)）。不変条件に加えて `never*` という到達可能性の証人を置き、違反が出る（＝その状態に到達できる）ことを期待する。不変条件が中身のない真になって「検証したつもり」になるのを防ぐ工夫（[spec-verify#L36-L64](https://github.com/soyukke/kasugai/blob/main/core/scripts/spec-verify#L36-L64)）
- **Kizu**: リポジトリにあるのは処理系ではなく、Kizu で書いた Kasugai のコア。処理系は `kugi.toml` で GitHub から取ってくる。`kizu build --emit obj` で `kasugai.o` を出し、Swift が `@_silgen_name` でリンクする。標準ライブラリの `std::machine` が遷移関数から表を作り、上の TLA+ 生成に流れ込む（[main.kizu#L49-L79](https://github.com/soyukke/kasugai/blob/main/core/spec/src/main.kizu#L49-L79)）

- リポジトリ: https://github.com/soyukke/kasugai

## 輪ごむ — tsumeru（ツメル）

<!-- 画像: web/index.html のダッシュボード（改善のタイムライン） -->

既存の TypeScript アプリを、計測できる性能目標まで詰めるファクトリー。名前は TS ＋「詰める」。

- 合格している最良版をプロファイル → 新しいスナップショットで改善を 1 つ試す → 必須チェックと繰り返しベンチで裏付けられたら昇格、を積み上げる
- 計測ノイズを自己比較で見積もり、候補と基準を交互に測って中央値で判定。親との比較を通った候補は、そのたびに別の評価環境で元のコミットと比べ直す
- 候補コードはネットワークなし・読み取り専用の使い捨てコンテナ／Colima VM で評価
- プロパティベーステストを生成し、mutant を検出できるかで質を確かめてから使う。差分ファジングも設定可能
- 目標到達後も領域を巡回して探索し、検証済みの版だけ staging に公開（失敗時はロールバック）

コードから見た仕組み

- **規模**: 本体は TypeScript で `src/` 13 ファイル・約 1,380 行、ランタイム依存は zod だけ。git・tar・docker・colima は child_process から呼ぶ。ダッシュボード（`web/`）のほうが本体より大きい。テストは Codex を呼ばず、決定的な偽 proposer で「棄却された仮説が次の依頼に渡るか」「挙動の同じ mutant を検出成功に数えないか」を確かめる（[propose.mjs#L8-L56](https://github.com/staticWagomU/tsumeru/blob/main/test/fixtures/propose.mjs#L8-L56)）
- **メインループ**: `cli.ts` の `run()` の for 文で、1 反復＝proposer 呼び出し 1 回＝候補 1 つ（[cli.ts#L151-L285](https://github.com/staticWagomU/tsumeru/blob/main/src/cli.ts#L151-L285)）。対象リポジトリを `git clone --local` し、起点を `git archive` の tar にして、提案と評価のたびに新しいディレクトリへ展開する。元のチェックアウトには触らない。仮説なしや重複も 1 回に数えるので、`maxCandidates` は実質モデル呼び出し回数の上限
- **Codex の起動**: `codex --ask-for-approval never exec --ignore-user-config --ignore-rules --ephemeral --sandbox read-only --output-schema <schema> ...`。スキーマは zod から生成し、返ってきた最後のメッセージを zod で parse し直す二重チェック。環境変数はホワイトリスト（[author.ts#L8-L34](https://github.com/staticWagomU/tsumeru/blob/main/src/author.ts#L8-L34)）。提案はファイル全文の置換（最大 20 ファイル）で、テスト・fixture・設定・型定義のパスはスキーマの段階で弾く（[config.ts#L8-L14](https://github.com/staticWagomU/tsumeru/blob/main/src/config.ts#L8-L14)）
- **判定**: `paired()` は偶数回目を基準→候補、奇数回目を候補→基準の順で測り、ペアごとの改善率の中央値を取る。ノイズは起点を起点自身と比べたときの改善率の絶対値の「最大値」。採用の閾値は `max(ノイズ, minImprovementPercent)` で、標準偏差や検定は使わない保守的な作り（[evaluate.ts#L99-L122](https://github.com/staticWagomU/tsumeru/blob/main/src/evaluate.ts#L99-L122)、[cli.ts#L212-L221](https://github.com/staticWagomU/tsumeru/blob/main/src/cli.ts#L212-L221)）。ノイズは最初に 1 回測ったきりで、best が更新されても測り直さない
- **昇格は 2 段**: 親との比較を通った候補は、そのたびに `vms.withFinal()` で別の評価環境を立て、checks をやり直して元の起点と比べ直す。新しい VM になるのは Colima runner のときだけで、local / docker では同じ環境で別プロセスが動く（[vm.ts#L41-L65](https://github.com/staticWagomU/tsumeru/blob/main/src/vm.ts#L41-L65)）。昇格すると全領域の失敗回数をリセットして巡回し直す（[search.ts#L9-L43](https://github.com/staticWagomU/tsumeru/blob/main/src/search.ts#L9-L43)）
- **「候補が悪い」と「評価が成立しない」を分ける**: checks の失敗は棄却、タイムアウト・出力 2MB 超・Docker 起動失敗・計測 JSON の不正は評価エラー。同じ親・同じ領域で評価エラーが 2 回たまると、その領域は探索完了に数えず、run は search-incomplete で終わって公開されない。子プロセスはプロセスグループごと SIGKILL で止める（[process.ts#L25-L67](https://github.com/staticWagomU/tsumeru/blob/main/src/process.ts#L25-L67)）。設定ファイルや出力先が対象リポジトリの中にあると起動を拒否し、評価条件を候補に触らせない
- **プロパティテストを自前で生成**: fast-check などは使わず、LLM には `properties[{name, body}]` と `mutants[{find, replace, ...}]` を返させ、body をシード固定の線形合同法を供給するラッパーに埋め込む。各ケースで乱数と assert を 1 回以上使ったかも確かめる。mutant は find がちょうど 1 回現れるときだけ適用し、「割り当てた property が落ちた」ときだけ killed と数える。1 つでも生き残れば insufficient-verification で止まる（[properties.ts#L31-L147](https://github.com/staticWagomU/tsumeru/blob/main/src/properties.ts#L31-L147)）
- **公開は write-ahead ジャーナル**: アダプタに要求を流す前に子プロセスの PID を `release.json` に書き、`recover` は本体とアダプタの PID が両方終わっていることを確かめてから staging を照合する。deploy / rollback には常に `expected` を付けて compare-and-swap を求める（[release.ts#L64-L177](https://github.com/staticWagomU/tsumeru/blob/main/src/release.ts#L64-L177)）
- **README・設計書との関係**: 「直近 5 件の試行を渡す」のは `--stop-at-target` のときだけで、既定の探索モードでは同じ領域・同じ親の試行を件数制限なしで渡す（[cli.ts#L171](https://github.com/staticWagomU/tsumeru/blob/main/src/cli.ts#L171)）。設計書にある OSS 計測ツールの自動選択、中断からの再開、障害時の再試行は今後の拡張として残っている（README も future work としている）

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

コードから見た仕組み

- **規模**: Python 標準ライブラリだけ（依存なし）。本体は約 4,100 行だが、夜間ループの核（runner / queue / guard / gates / agents / gitops）は合わせて約 770 行で、Web 管理画面（`web.py` 1,045 行）や新規アプリ作成・ひな形カタログのほうが大きい。テスト関数は 59 個（README に書かれた「6 passed」の頃から大きく増えている）
- **メインループ**: `Runner.run` が `ThreadPoolExecutor` で concurrency 本のワーカーを立て、各ワーカーがロックの中で `claim_next` してタスクを処理する（[runner.py#L49-L89](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/runner.py#L49-L89)）。止まるのは期限・件数上限・停止・「取れるタスクがなく running も 0」のとき。依存先が blocked になった後続は todo のまま取り出されず、夜は静かに終わる
- **差し戻しで渡るのは文字列だけ**: `create_worktree` は毎回 `task/<ID>` ブランチを消して main の最新から作り直す（[gitops.py#L28-L35](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/gitops.py#L28-L35)）。前回のコードは残らず、次の試行にはゲート出力の末尾 4,000 字・安全柵の違反・レビューの指摘が「前回の試行からの差し戻し（最優先で対応すること）」としてプロンプトに入る（[runner.py#L230-L238](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/runner.py#L230-L238)）。前回のコードを渡して直させる go-kojo とは対照的
- **エージェントの起動**: `run_agent` はベンダーを知らず、`hootl.toml` のコマンド配列をそのまま実行してプロンプトを stdin で渡す（[agents.py#L25-L46](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/agents.py#L25-L46)）。既定は計画が `claude -p --model opus`、実装が `claude -p --model sonnet --max-turns 80 --settings <権限>`、レビューが `codex exec --sandbox read-only`（[base.toml#L14-L32](https://github.com/fukudat412/hootl-sdd/blob/main/stacks/_common/base.toml#L14-L32)）。権限設定にはハーネス自身と `~/.config/hootl` への拒否を毎回必ず足し、採点する側を書き換えられないようにしている（[stacks.py#L196-L238](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/stacks.py#L196-L238)）
- **安全柵の範囲**: 見るのは `git diff --name-status --no-renames base..HEAD` と差分本文だけ。変更なし・保護パスの変更・許可パス外の変更・テストの削除・`it.skip` や `@ts-ignore` などの追加を違反にする（[guard.py#L25-L54](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/guard.py#L25-L54)）。既存テストの期待値の書き換えのように判断が要るものは、レビューの「期待値が実装の写しなら fail」という基準に任せる分担になっている
- **verdict の読み取り**: 正規表現で `"verdict": "pass|fail"` を含むブロックを全部拾い、後ろから `json.loads` を試して最初に読めたものを採る。プロンプトの見本も正規表現には掛かるが JSON として読めないので捨てられる。読めなければ fail（[agents.py#L69-L82](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/agents.py#L69-L82)）。判定が返らないときは実装をやり直さず、レビューだけを 20 秒おきに最大 3 回再実行し、レビュー役の不調を実装の失点にしない（[runner.py#L165-L194](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/runner.py#L165-L194)）
- **承認の代わりの機械の確認**: おまかせでは、仕様の凍結は `## やること` 見出しの有無、計画は stdout から `{"id"` で始まる行だけを拾い、id の重複・件数上限・存在しない依存・依存の輪（DFS）・空の受け入れ条件を確かめる（[specs.py#L139-L176](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/specs.py#L139-L176)）
- **ネタ帳は 1 行のプロトコル**: エージェントは出力に `::idea {"title":..., "body":...}` を書くだけでよく、read-only のレビュー役でも案を出せる。タイトルから作った key を UNIQUE にして、一度捨てた案は二度と入らない（[ideas.py#L131-L144](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/ideas.py#L131-L144)）
- **今後の伸びしろ**: `merge_to_main` は `--no-ff` マージをロックで直列化し、衝突したら abort する（[gitops.py#L93-L107](https://github.com/fukudat412/hootl-sdd/blob/main/hootl/gitops.py#L93-L107)）。並列（concurrency 2 以上）で回すときは、マージ後の main でもう一度ゲートを走らせると、別々に合格した変更の組み合わせまで確かめられそう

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

コードから見た仕組み

- **規模**: すべて Go。本体（`cmd/`・`internal/`）は約 5,800 行で、うち TUI（bubbletea 製のベルトコンベア画面）が約 2,350 行と 4 割を占める。工場の頭脳（受付・設計・検図・製造・検品・企画会議）は約 2,300 行
- **モデルとの接点は 1 か所**: `internal/engine` が「プロンプトと JSON Schema を入れると JSON 値が 1 つ出てくる」形に絞ってある。呼び出しは `claude -p --safe-mode --tools "" --output-format json --no-session-persistence --json-schema …` で、`structured_output` だけを使う（[engine.go#L91-L97](https://github.com/dorako321/go-kojo/blob/main/internal/engine/engine.go#L91-L97)）。作業ディレクトリは空の一時フォルダ、環境変数は 8 個だけ通す。`kojo demo` の偽エンジンはスキーマ文字列から役を見分けて録画を返し、ビルドと検品は本物が走る
- **モデルはファイルに触れない**: 製造係は `{status: ok|cannot|dispute, reason, main_go}` を返し、工場がそれを `main.go` に書く（[factory.go#L106-L110](https://github.com/dorako321/go-kojo/blob/main/internal/factory/factory.go#L106-L110)）。`dispute` は「受け入れケースが振る舞いと矛盾している」と製造係が異議を出す出口。go.mod や受け入れケースから作る表駆動の `main_test.go` はテンプレートから生成するので、テスト改ざんの検出が要らない構造になっている（[main_test.go.tmpl](https://github.com/dorako321/go-kojo/blob/main/internal/mold/templates/main_test.go.tmpl#L51-L69)）
- **手直しは前回のコードを渡す**: 前回の `main.go` 全文と、落ちたゲートの Detail と Hint を付けて最大 2 回。最後の 1 回だけ救援モデルに替わる（[factory.go#L187-L190](https://github.com/dorako321/go-kojo/blob/main/internal/factory/factory.go#L187-L190)）。出力には `format.Source` を機械的に当て、「スタイルを手直しの理由にしない」
- **検品**: import（`os/exec`・`syscall`・`unsafe` などを禁止。ここで落ちたら何もダウンロードも実行もしない）→ 行数・gofmt → 依存 → build → vet → 受け入れケース → go test の順（[inspect.go#L53-L93](https://github.com/dorako321/go-kojo/blob/main/internal/inspect/inspect.go#L53-L93)）。全製品共通の契約として `-h` に "Usage:"、`-version` が 1 行、未知のフラグで exit 2、の 3 件を足す。ケースは空の一時フォルダ・最小限の環境変数・10 秒で実行し、標準入力を待って止まる製品を落とす
- **検図は期待値を見せずに解かせる**: 仕様から期待値を抜いた版を検図係に渡してケースごとの exit と stdout を導かせ、設計側の期待値の判定関数（検品で実際の出力に当てるのと同じもの）を検図の答えに当てる。どちらが正しいかはモデルに聞かない（[order.go#L415-L469](https://github.com/dorako321/go-kojo/blob/main/internal/order/order.go#L415-L469)）。乱数や時刻が絡むケースは除外し、食い違いがあれば設計係に 1 回だけ戻す
- **対話と無人の差**: 対話モードでは製造の失敗が会話に積まれ、受付を飛ばして設計係に直行し、直した仕様を人がもう一度承認する。無人の `order.Auto` は受付の質問に推奨の選択肢（先頭）で答え、企画会議では製造に落ちたらディレクトリごと消して終わる（[mix.go#L312-L364](https://github.com/dorako321/go-kojo/blob/main/internal/mix/mix.go#L312-L364)）
- **企画会議のくじと選抜**: 棚の製品と内蔵の定番 7 件を交互に並べ、52 件の素材を重複なく割り当てる（シードは起動時刻）。選考の点数は `2×面白い + 2×作れる + 使う + 新しい`（[mix.go#L72](https://github.com/dorako321/go-kojo/blob/main/internal/mix/mix.go#L72)）で並べ、「作れる」が 3 以上の案だけを上から採る。採った案は goroutine で並行製造する。回数の上限は「目標本数 ÷ 1 回の本数 + 3」回で、1 本もできない回が 2 回続いたら打ち切る
- **生成物**: `sl` は 6 行の静止画を exact で固定した仕様で、本家のように走るアニメーションではなく静止画になっている（「`main.go` 1 枚、全画面は作らない」の制約に丸めた結果）。`alignre` は全角を 2 桁と数えて正規表現の一致位置を揃え、実用になる出来

- リポジトリ: https://github.com/dorako321/go-kojo

## wankoromochi2998 — HTML パーサーファクトリー

安いモデル（GPT-6 Luna）に、空のフォルダから HTML パーサーの道具 5 つ（一覧の各項目と「次へ」のリンクを見つけてページを辿る）を作らせる工場。リポジトリには工場を回すのに使った指示文 3 つとプランを置いている。

- 人が決めたのは目標（仕様と検証ゲート）と止め時だけ。本番は 6 回の試行・$0.01 で、見せていない日本語サイトを含む最終判定に合格
- 2 周目には「ゲートを検査するゲート」とプロパティベーステストを追加
- 追記: 実装役をローカル LLM（Qwen3.5-9B）に替えると 5 回中 0 回合格。思考の繰り返しで出力上限を使い切る、検査の指摘を読んでも直せない、などが起きた

指示文から見た仕組み（工場のループやゲートのコードは非公開。Markdown 4 ファイル計 568 行で、うち半分ほどは参考に渡した練習サイトの HTML）

- **仕様は「ゲートが機械的に確かめられる形」で書かれている。** 「answer.json を読むな」を追跡する代わりに、ソースに `answer` という語があれば（コメントでも）不合格にする。外部 URL の文字列も同じ（[02#L174-L181](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L174-L181)）。planner はちょうど 1 回呼ぶ、一覧ページ以外は取得しない、例外で落とさず 8 種類の終了コードのどれかで終える、と観測できる振る舞いで縛っている（[02#L141-L172](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L141-L172)）
- **LLM に選ばせる部分を番号の選択にまで絞っている。** 候補に番号を振り、先頭は必ず `no: 0`（該当なし）。plan の出力は `{"items": n, "next": m}` の整数だけで、`"1"` や `true` は壊れた計画として扱う（[02#L94-L139](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L94-L139)）。当日の planner はルール版だが、「後で LLM 版に差し替える。入出力は同じ」と明記。ページを辿るのは決定的なコードが受け持つ
- **何を直すかはゲートが決め、止め時は事前に固定。** 落ちた検査から依存順（fetch → list_links → list_groups → plan_rule → run_plan）に従って直す対象を機械的に選ぶ。実装役には仕様全文・今の 5 ファイル・練習サイト 1 ページ目・そのツールの直近 3 回の要点・ゲートの返した文（失敗は先頭 5 件まで）を渡し、1 ファイルだけを丸ごと書かせる（[02#L20-L29](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L20-L29)）。止めるのは全ゲート合格、同じ失敗の指紋が 3 回、試行 15 回、費用 $0.5（呼ぶ前に、あと 1 回分を足して超えるかを見る）のいずれか（[02#L31-L37](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L31-L37)）
- **汎化は例ではなく仕様で担保。** 日本語版の変種（「次へ」、相対パス）は工場のループに見せず最終判定にだけ使った。それでも通ったのは、仕様の「次へ」の規則に `次`・`前`・`›`・`«` などが最初から含まれていたから（[02#L135-L139](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L135-L139)）。一覧の候補から header・nav・footer・aside を外す規則は、正解データ作りの段階でフッターのリンク列を一覧と誤認した名残（[01#L58-L60](https://github.com/isonao/hackathon-html-parser-factory/blob/main/01_golden.md?plain=1#L58-L60)）
- **2 周目は「ゲートを検査する」。** 比較演算子の入れ替え・定数 ±1・and/or 入れ替え・条件反転・return None の 5 種で変異体を作り、ゲートが 162 個中 103 個（64%）を見抜けることを確かめた。見逃しから「次へ」を文字で探す規則が一度も試されていなかったと分かり、12 行の表を足して 72% に上げた（[03#L16-L31](https://github.com/isonao/hackathon-html-parser-factory/blob/main/03_round2_harness_plan.md?plain=1#L16-L31)）。ゲート自体を検査することで、仕様のうちまだ試されていない部分を見つけられる、という実例になっている
- **細部**: 本番の 1〜5 回目は G0 の「ファイルが無い」に導かれてツールを 1 つずつ作っただけで、動かして採点したのは 5 つ揃った 5 回目が初めて（[02#L39-L41](https://github.com/isonao/hackathon-html-parser-factory/blob/main/02_factory_to_luna.md?plain=1#L39-L41)）。試行上限は指示文では 15 回、Qwen の追記では 12 回となっており、追記の実験では設定を変えたのかもしれない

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

コードから見た仕組み

- **規模**: TypeScript で `factory/` の非テストコードは約 660 行、プロンプトは 100 行弱、ランタイム依存なし。自己テストは偽エージェント（fixture をコピーするだけ）で差し戻しや停止を検証する（[orchestrator.test.ts#L12-L32](https://github.com/kumadasu/software-factory/blob/main/factory/orchestrator.test.ts#L12-L32)）
- **メインループ**: `runFactory()` の内部関数 `stage()` が「工程 1 回分」で、作業ディレクトリを作り直す → その工程の入力だけをコピー → `claude -p` → 成果物を `art/` に拾う → ゲート、を最大 3 回。ゲートが返したエラー文を次の試行のプロンプト末尾に「前回の試行で見つかった問題」として足す（[orchestrator.ts#L51-L112](https://github.com/kumadasu/software-factory/blob/main/factory/orchestrator.ts#L51-L112)）。隠しテストによる差し戻しは 2 回まで。最悪で `claude -p` 30 回
- **claude -p の起動**: `--permission-mode acceptEdits`、ツールは Read / Write / Edit / Glob / Grep と `Bash(npx vitest:*)`・`Bash(npx tsc:*)` だけ。エージェントは自分でテストと型検査を回して直せる。隠しテストは `--settings` の deny で `private/` を読めなくして隔離する。`terminal_reason === "api_error"` なら利用上限などとみなし、試行が残っていても即停止（[agent.ts#L18-L56](https://github.com/kumadasu/software-factory/blob/main/factory/lib/agent.ts#L18-L56)）。上限に達した後も 3 回試行して失敗した経験から足したもの
- **LLM 出力は「決まった名前のファイル」で受ける**: 応答本文は読まず、`analysis.json`・`SC-n.test.ts`・`mutant.SC-n.ts`・`impl.ts` だけを正規表現で拾う。実装は `initialState()` と `step(state, event)` の純粋関数に固定し、テストは 14 行の固定 harness 経由でしか呼ばない。この固定があるから、mutant・実装・隠しテストを同じ場所で差し替えられる（[harness.ts#L1-L14](https://github.com/kumadasu/software-factory/blob/main/factory/runtime/harness.ts#L1-L14)）
- **G1（STPA の形式検査）**: 参照先の実在、制御アクション × 4 分類の全セルが UCA か理由つきの対象外で埋まること、全 UCA が SC で覆われること、SC が interface の output を必ず参照することなどを手書きで検査する（[g1.ts#L16-L84](https://github.com/kumadasu/software-factory/blob/main/factory/gates/g1.ts#L16-L84)）。UCA や SC の文面の妥当性は見ず、表の穴埋めと参照の整合を機械的に保証するゲート
- **G2 / G3**: G2 は SC ごとに mutant を `impl.ts` として置いて Vitest を走らせ、テストが「落ちる」ことを要求する。結果ファイルがない・テスト 0 件・assertion 0 件の失敗は crashed として「落ちた」と区別する（[run-gates.ts#L43-L89](https://github.com/kumadasu/software-factory/blob/main/factory/gates/run-gates.ts#L43-L89)）。「1 か所だけ変える」はプロンプトでの指示にとどめており、practice-log には、まるごと書き直した mutant が通った例も記録されている。工程 3 には題材メモを渡さず、拾うのも `impl.ts` だけなので、テストを書き換えても効かない
- **差し戻しで渡すのはテストの title だけ**: テストコードも失敗メッセージも渡さず、「満たされなかった期待:『…』」として工程 1 に入れる。そのため工程 0 では「タイトルは不具合の症状ではなく、正しい振る舞いの側を日本語 1 文で書く」と指示している（[holdout.md#L21-L23](https://github.com/kumadasu/software-factory/blob/main/factory/prompts/holdout.md#L21-L23)）。当初は「次の症状が観察された」と渡して意味が反転し、3 周とも同じ症状で落ちたため改めた（[practice-log.md#L49-L58](https://github.com/kumadasu/software-factory/blob/main/docs/practice-log.md#L49-L58)）
- **今後の伸びしろ**: G3 は隠しテストを `scratch/g3-holdout/` にコピーして実行する（[run-gates.ts#L83-L88](https://github.com/kumadasu/software-factory/blob/main/factory/gates/run-gates.ts#L83-L88)）。このコピーも実行後に片付けると、隠しテストの隔離がより確実になりそう。最後の `final.test.ts` の結果は `finalPassed` として記録し、全体の合否とは分けて扱っている。README の「2 つの実装をランダムな入力列で突き合わせる比較」は、手元で別に行ったものと思われる（スクリプトはリポジトリに含まれていない）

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
- **直す起点はベストの周ではなく、常に直前の周。** 作る係は同じ作業ディレクトリの `index.html` を上書きし続け、渡されるのは直前の周の評価とスクショだけ。道具は Read / Write / Edit のみで Bash はない（[build.mjs#L58-L63](https://github.com/qqpann/software-factory-hachathon-1126/blob/main/factory/build.mjs#L58-L63)）。`lessons.md` には「出す前に機械判定を自分で通す」「点が下がったら最高点の版に戻す」という教訓が育っており、作る係にゲートの実行や過去の版を渡せるようにすれば、この教訓をそのまま活かせそう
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

## mizchi — factory-playground（TRPG ファクトリー）

<!-- 画像: 発表スライド 2 枚目（『潮目に残る署名』の試遊ログ抜粋） -->

主催者枠。「こういう卓で遊びたい」という一言から 1 話完結の TRPG シナリオを作り、AI の GM・NPC・PC に初見で遊ばせ、席ごとの感想と編集者の講評を根拠に改稿する「TRPG ファクトリー」を発表した。同じリポジトリに、ボードゲーム版や自律実装の監督ループなどの実験が同居している。

- リポジトリ: https://github.com/mizchi/factory-playground
- スライド: [TRPGファクトリーの作り方.pptx](https://github.com/mizchi/factory-playground/blob/main/reports/slides/TRPG%E3%83%95%E3%82%A1%E3%82%AF%E3%83%88%E3%83%AA%E3%83%BC%E3%81%AE%E4%BD%9C%E3%82%8A%E6%96%B9.pptx)（11 枚。出発点の 2 実装比較 → 依頼・生成・試遊と改稿 → 役ごとの情報の分け方 → 採点 → 失敗例 → 分岐比較 → 「楽しかった」の表 → ライブデモ）

コードから見た仕組み

- **ループは `playtest()` の for 文 1 本。** 作者がシナリオ・各席の手札・秘密の勝利条件を 1 回で書く → 場面ごとに NPC → 各 PC → GM → 各席の感想 → 整合性監査 → 編集者の講評 → 判定（[生成](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/run.mts#L94-L111)・[試遊](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/run.mts#L181-L226)・[評価](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/run.mts#L228-L258)）。30 分・2 人卓で 1 稿 18 呼び出し
- **役ごとに渡す情報をコードで組む。** PC には自分の手札・自分の過去の予想・公開ログだけ（[run.mts#L194-L196](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/run.mts#L194-L196)）、GM には設定で選んだ範囲の真相（[checkpoint.mts#L39-L48](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/checkpoint.mts#L39-L48)）。CLI は毎回ツールなし・セッションを残さずに起動する（[agent.mts#L43-L69](https://github.com/mizchi/factory-playground/blob/main/templates/factory/agent.mts#L43-L69)）
- **LLM 出力は「全キーが文字列の JSON」で受ける。** キー一覧から JSON Schema を組み、Codex は `--output-schema`、Claude Code は `--json-schema`、Pi はスキーマをプロンプトに添えて parse する。空欄は例外（[agent.mts#L28-L41](https://github.com/mizchi/factory-playground/blob/main/templates/factory/agent.mts#L28-L41)）
- **採点は LLM、根拠の照合はコード。** 編集者は各指標を `PASS|発言ID|理由` で返し、コードが ID の実在を確かめる（[quality.mts#L22-L33](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/quality.mts#L22-L33)）。体験の評価では「判断材料 → PC の一手 → GM の帰結」を原文で 3 件引用させ、ID の種類・時系列・原文の一致を検査する（[experience.mts#L28-L53](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/experience.mts#L28-L53)）。PC 同士の創発も「別の席の提案 < 応答 < 帰結」の順になっているかを見る（[session.mts#L43-L51](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/session.mts#L43-L51)）
- **席ごとの採点。** 納得感・楽しさ・緊張感・手応えを固定の選択肢と発言 ID 付きで各席に答えさせ、根拠を照合できなければ UNVERIFIED、1 席でも最良以外なら FAIL（[seat-review.mts#L33-L55](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/seat-review.mts#L33-L55)）
- **整合性監査。** GM の描写ごとに「真相・先行する描写の ID・両立・情報不足」から選ばせる（[continuity.mts#L19-L37](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/continuity.mts#L19-L37)）
- **止め時。** 根拠を照合できなければ `CHECK_ASSESSMENT`、全指標 PASS・創発あり・矛盾なしで `READY_FOR_HUMAN`、それ以外は `NEEDS_EDIT`。未達の指標と引用を作者に返し、「別の物語に差し替えない」改稿を頼む。改稿は既定 1 回（[run.mts#L244-L292](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/run.mts#L244-L292)）。合格しても「人が遊ぶ候補」になるだけで、最後の判断は人に残している
- **評価器を較正する。** 正解が分かっている対照例（交渉が効く卓 / 放送が上書きする卓、規則を選ぶ前に知る / 後で知る、など）を編集者に判定させ、外れたら終了コード 1（[calibrate.mts#L13-L45](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/calibrate.mts#L13-L45)）
- **同じ一手を別の GM で裁く。** GM 裁定の直前を保存して分岐でき、比較役は二卓を無作為に A/B に割り付け、台本以外の条件が違えば比較を拒否する（[gm-review.mts#L53-L58](https://github.com/mizchi/factory-playground/blob/main/templates/trpg/gm-review.mts#L53-L58)）

他の実験

- **対戦ボードゲーム**: お題から 7 形式の 2 人対戦ルールを生成する。合法手の全列挙で狙いの局面に到達できるかを先に調べ、LLM 同士で先手を替えて 2 局。編集者の挙げた証拠が、機械の拾った局面と一致したときだけ合格（[run.mts#L90-L137](https://github.com/mizchi/factory-playground/blob/main/templates/boardgame/run.mts#L90-L137)）
- **schedule-task**: 受注計画 CLI を型検査 → 18 問の監査 → 2 観点のセルフレビューで回す。heartbeat 版は監視中に LLM を呼ばず、監督が `finish` と答えても検査が通っていなければ `resume` に読み替える（[heartbeat.ts#L28-L68](https://github.com/mizchi/factory-playground/blob/main/prototypes/schedule-task/heartbeat.ts#L28-L68)）。親子パイプラインでは Codex の監督から Pi・Codex の担当へ指示と共有メモを配る
- **汎用テンプレート**: 生成 → 機械検査 → 引用付き独立レビューの最小構成（[run.mts#L22-L53](https://github.com/mizchi/factory-playground/blob/main/templates/factory/run.mts#L22-L53)）
- **Factory Factory**: 子工場を増やして惑星を緑化する Three.js シミュレーター。シード 7・100 日で、増殖だけなら 46 基・緑化 0、両立させると 33 基・84 区画（[README](https://github.com/mizchi/factory-playground/blob/main/prototypes/factory-factory/README.md#L33-L40)）
- **2 実装の比較**: laiso/agent-sessions と addyosmani/factory から「作業者が応答を終えたこと」と「成果物が要求を満たすこと」を別々に確かめる技法を取り出した。スライドではこれが TRPG 版の出発点になっている（[report](https://github.com/mizchi/factory-playground/blob/main/reports/%E3%82%BD%E3%83%95%E3%83%88%E3%82%A6%E3%82%A7%E3%82%A2%E3%83%95%E3%82%A1%E3%82%AF%E3%83%88%E3%83%AA%E3%83%BC%20%E5%AE%9F%E8%A3%85%E6%AF%94%E8%BC%83.md#L3)）

<!-- 画像: Factory Factory の画面 -->

reports から読み取れる結果

- **五つの試遊**: 同じ港の設定で 5 つの仕掛けを試し、2 本が初稿で試遊候補、3 本は改稿後も要改稿。負けても楽しめた席は、自分の提案が拒まれた結果を見届けていた。徒労感が残った席は、自分の案に返事がないまま日没を迎えていた（[report](https://github.com/mizchi/factory-playground/blob/main/reports/TRPG%E4%BA%94%E3%81%A4%E3%81%AE%E8%A9%A6%E9%81%8A.md#L5-L13)）
- **GM 演出台本の比較**: 2 作品 × 4 条件 = 8 卓。匿名の編集者が情景を高く評価した版でも、当事者の席が楽しめるとは限らなかった。短縮版の台本を採用したが、各条件 1 回で人間にとっての楽しさは未検証と明記している（[report](https://github.com/mizchi/factory-playground/blob/main/reports/GM%E6%BC%94%E5%87%BA%E5%8F%B0%E6%9C%AC%E3%81%AE%E6%AF%94%E8%BC%83%E8%A9%A6%E9%81%8A.md#L21-L34)）
- **ボードゲーム設計と評価**: 試作前の調査。「評価器にも対照が要る」とし、勝率などはまだ測っていない（[report](https://github.com/mizchi/factory-playground/blob/main/reports/%E5%AF%BE%E6%88%A6%E3%83%9C%E3%83%BC%E3%83%89%E3%82%B2%E3%83%BC%E3%83%A0%20%E8%A8%AD%E8%A8%88%E3%81%A8%E8%A9%95%E4%BE%A1.md#L51-L63)）

<!-- 画像: 発表スライド 10 枚目（「楽しかった」と答えた席の表） -->

---

## 横断して見えたこと

- **合否は LLM に決めさせない。** mmf（Go が判定）、go-kojo（「モデルに自分の仕事を採点させない」）、hootl-sdd（終了コードと verdict JSON）、STPA ファクトリー（決定的なゲート）、Kasugai（0 トークン自動検査）、asa1984 の stop-audit（検査が通るまで Stop を拒否）と、ほぼ全員が判定をコードに寄せていた
- **機械で判定できない「良さ」が残る。** 面白さや人間にとっての難しさは、mmf では合否から外して人が見ることにした。Game Factory は人が書く `QUALITY.md` と試遊 AI の採点を組み合わせ、たけちゃんの「いじわる検査」は体験の悪さを狙った
- **判定器は門番であり、作る側の道具でもある。** mmf のライターは提出前に mmcheck を 141 回自分で叩いていた。Game Factory の作る係も、出す前に機械判定を自分で通すよう教訓に書いている
- **合格条件そのものの強さが品質の上限になる。** yuthon の失敗は「合格条件を AI に作らせると弱くなり、ハックされる」の実例。対策として、テスト自体を mutant で検査する（STPA ファクトリー、tsumeru）、ゲートを検査するゲート（HTML パーサー）、隠しテストを隔離する（STPA ファクトリー）、正解の分かっている対照例で LLM の評価器を較正する（TRPG ファクトリー）などが出ていた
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
