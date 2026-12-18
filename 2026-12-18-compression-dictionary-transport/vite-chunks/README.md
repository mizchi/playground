# Vite のチャンク分割と Compression Dictionary Transport

観測記録を扱う React アプリを JavaScript で作り、実際の `vite build` で生成した minify 済みチャンクを測った。Rollup の `manualChunks` で React・React DOM・Scheduler を `vendor` に、日付や数値の整形、絞り込み・集計、フォーム検証、共通 UI を `shared` に分けた。初期画面は entry と両チャンクを取得する。Dashboard（観測一覧・レビュー）、Editor（Markdown 編集・プレビュー）、Charts（集計・可視化）、Settings（設定・バックアップ）は、利用者が選んだときに `import()` で読み込む。Markdown 処理の `marked` は Editor に入る。[Vite のチャンク分割](https://v7.vite.dev/guide/build#chunking-strategy)

実測環境は Node.js **v24.7.0**、Vite **7.1.9**、React / React DOM **19.1.0**、`@vitejs/plugin-react` **4.6.0**、Rollup **4.52.4**、esbuild **0.25.12**、marked **15.0.12**。実測時はサンドボックスで npm レジストリの名前解決が失敗したため、ローカルにキャッシュされていた公開パッケージを使って `npm install` を実行した。

## 実行方法

このディレクトリで実行する。計測には Python と、共有辞書 API を備えた libbrotli が必要。

```sh
export PATH="$HOME/.local/share/mise/shims:$PATH"
(cd app && npm install && npm run build)
python3 measure.py
python3 vite_verify.py --in-memory
```

`measure.py` は通常ビルドを `out/v1/` に保存する。ソースを一時ディレクトリにコピーし、元の `node_modules` を共有して変更版をビルドする。各バリアントを `out/v2-route/` と `out/v2-shared/` に保存し、転送サイズとバイト単位の復元結果を [results.json](results.json) に出力する。通常版は `app/dist/` からも参照できる。

```sh
python3 vite_server.py 8378                  # http://localhost:8378
python3 vite_server.py 8378 --dist out/v1
python3 vite_verify.py --tcp                # 待受ソケットが使える環境向け
```

`vite_server.py` は B-vendor の HTTP デモ。起動時に vendor 以外のアセットの辞書付き表現を生成する。`/assets/vendor.js` は長期キャッシュと `Use-As-Dictionary` を返す。JavaScript のリクエストでは `Accept-Encoding` の `dcb`、`Available-Dictionary` のハッシュ、`Dictionary-ID: "vendor"` がそろうと `Content-Encoding: dcb` を返す。それ以外は元のファイルを返す。比較表の通常 Brotli は計測用。verify はメモリー上で HTTP リクエストとレスポンスを処理し、辞書の広告、正しい辞書での復元、ハッシュや ID の不一致、`dcb;q=0` のフォールバックを確認した。TCP 配信はコントローラ側で別途 `vite_verify.py --tcp` を実ソケットで実行し **21 PASS / 0 FAIL** を確認した。ブラウザーの辞書キャッシュ挙動だけはこの実測の範囲外。固定名の `vendor.js` はデモ用で、長期キャッシュを使って内容も更新する配信では URL のバージョン管理が必要になる。[RFC 9842](https://www.rfc-editor.org/rfc/rfc9842.html)

## v1 の出力

サイズはすべてバイト。通常 Brotli と辞書付き Brotli はともに品質 11。各 `.dcb` に `ff 44 43 42` と辞書の SHA-256 を合わせた 36 B のヘッダーを含める。HTTP ヘッダーとネットワークのオーバーヘッドは集計から除く。

| 名前 | Raw | `.br` |
| --- | ---: | ---: |
| index（entry） | 3,923 | 1,525 |
| vendor | 186,494 | 50,427 |
| shared | 10,572 | 3,800 |
| Dashboard | 8,388 | 2,858 |
| Editor | 46,289 | 13,502 |
| Charts | 8,213 | 3,273 |
| Settings | 8,367 | 2,883 |
| **JavaScript 合計** | **272,246** | **78,268** |
| index.html | 541 | 187 |
| index.css | 4,234 | 1,296 |

## A. 専用辞書

全 JavaScript チャンクを 64 B の窓で 16 B ずつ走査する。SHA-256 と窓の内容が一致し、少なくとも 2 個の別チャンクにある窓だけを重複なく連結する。上限は 131,072 B（128 KiB）。対象チャンク以外にも出所があるブロックだけを辞書に採用できる。このビルドでは条件に合う窓は **0 件**で、生成した辞書は **0 B**、辞書自体の `.br` は **1 B** だった。

| 遅延ルート | Raw | `.br` | A `.dcb` | 削減量 |
| --- | ---: | ---: | ---: | ---: |
| Dashboard | 8,388 | 2,858 | 2,894 | −36 |
| Editor | 46,289 | 13,502 | 13,538 | −36 |
| Charts | 8,213 | 3,273 | 3,309 | −36 |
| Settings | 8,367 | 2,883 | 2,919 | −36 |
| **合計** | **71,257** | **22,516** | **22,660** | **−144** |

全ルートを一度ずつ取得する単位を 1 訪問とし、削減量が正の場合に `ceil(辞書の .br / 1 訪問あたりの削減量)` で損益分岐を求めた。今回は毎回 144 B 増えるため **損益分岐なし**。辞書を最初に取得する分も含めると、初回の全ルート取得は通常 Brotli より 145 B 多い。

## B. 取得済みチャンクを辞書に再利用

entry・vendor・shared は初回表示に必要なので、B-vendor と B-shared の追加辞書転送はともに **0 B**。

| 遅延ルート | Raw | `.br` | B-vendor `.dcb` | 削減量 | B-shared `.dcb` | 削減量 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dashboard | 8,388 | 2,858 | 2,900 | −42 | 2,646 | 212 |
| Editor | 46,289 | 13,502 | 13,449 | 53 | 13,387 | 115 |
| Charts | 8,213 | 3,273 | 3,274 | −1 | 3,084 | 189 |
| Settings | 8,367 | 2,883 | 2,878 | 5 | 2,679 | 204 |
| **合計** | **71,257** | **22,516** | **22,501** | **15** | **21,796** | **720** |

## C. 旧版チャンクで新版を圧縮

`v2-route` では Dashboard の見出しだけを変更した。`v2-shared` では `src/shared/format.js` のロケールを `en-US` から `en-GB` に変えた。各版を v1 から別々に作り、ファイル名のハッシュを除いた名前でチャンクを対応づけた。バイトが変わったチャンクごとに、対応する v1 のバイト列を辞書にした。

| ビルド | 変化したチャンク | 新版 Raw | 新版 `.br` | C `.dcb` | 削減量 |
| --- | --- | ---: | ---: | ---: | ---: |
| v2-route | Dashboard | 8,394 | 2,860 | 79 | 2,781 |
| v2-route | index | 3,923 | 1,522 | 74 | 1,448 |
| **v2-route** | **合計** | **12,317** | **4,382** | **153** | **4,229** |
| v2-shared | Charts | 8,213 | 3,275 | 69 | 3,206 |
| v2-shared | Dashboard | 8,388 | 2,856 | 69 | 2,787 |
| v2-shared | Editor | 46,289 | 13,498 | 69 | 13,429 |
| v2-shared | Settings | 8,367 | 2,886 | 69 | 2,817 |
| v2-shared | index | 3,923 | 1,521 | 118 | 1,403 |
| v2-shared | shared | 10,572 | 3,799 | 86 | 3,713 |
| **v2-shared** | **合計** | **85,752** | **27,835** | **480** | **27,355** |

ルート変更では、Dashboard のハッシュ付き URL を参照する entry も変わった。共通コードの変更では shared の URL が変わり、それを参照する全ルートと entry に波及した。v2-route の未変更 JS は Charts・Editor・Settings・shared・vendor、v2-shared の未変更 JS は vendor。キャッシュ済みなら、未変更の JS と CSS の更新転送は **0 B**。

辞書付き Brotli の復元は A・B-vendor・B-shared がそれぞれ **4 PASS / 0 FAIL**、C の v2-route が **2 PASS / 0 FAIL**、v2-shared が **6 PASS / 0 FAIL**。総計 **20 PASS / 0 FAIL**。

## シナリオ別の総転送量

初回表示は HTML・CSS・entry・vendor・shared の通常 Brotli と、必要なら A の辞書を含む。遅延読み込みは初回表示後に全ルートを各一度開く場合。C は初回のクライアントに旧版がないため通常 Brotli で始まる。

| 方式 | 初回表示 | うち追加辞書 | その後に全ルート | 初回＋全ルート |
| --- | ---: | ---: | ---: | ---: |
| 通常 Brotli | 57,235 | 0 | 22,516 | 79,751 |
| A | 57,236 | 1 | 22,660 | 79,896 |
| B-vendor | 57,235 | 0 | 22,501 | 79,736 |
| B-shared | 57,235 | 0 | 21,796 | 79,031 |
| C（旧版なし） | 57,235 | 0 | 22,516 | 79,751 |

更新では v1 の全ルートを取得済みとし、変更後にそれらを再訪したときの本文を集計した。entry の URL が変わるため、両バリアントで更新された `index.html` も通常 Brotli で加えた。C では旧版を再転送せず、キャッシュ済みのバイト列を使う。

| 更新 | 更新 HTML の `.br` | 通常 Brotli 合計 | C の `.dcb`＋HTML `.br` | 削減量 |
| --- | ---: | ---: | ---: | ---: |
| v1 → v2-route | 185 | 4,567 | 338 | 4,229 |
| v1 → v2-shared | 187 | 28,022 | 667 | 27,355 |

## 結果の読み方

この構成では **小さな更新に C が最も効いた**。ハッシュの波及で再取得が必要になっても、大半のバイトを旧版から再利用できる。配信で同じ効果を得るには、旧版が辞書として利用可能で、新版 URL に対して対応する旧版のハッシュをクライアントが送れることが条件になる。

初回訪問後の遅延ロードでは、追加費用のない **B-shared** が全ルートで容量を削減した。アプリの共通関数や UI がルートのコードに近い辞書になったと考えられる。vendor は全体で 15 B の削減にとどまり、Dashboard と Charts では 36 B のヘッダーを含めると通常 Brotli を下回れなかった。通常 Brotli と辞書付きの圧縮本体との差が小さいチャンクほど、この固定費の影響を受ける。

A はこの固定窓の条件で辞書候補を得られず、各応答のヘッダーと辞書の追加転送分だけ増えた。Rollup が共通モジュールを別チャンクに集約する構成では、実装が関連していてもチャンク同士にアラインメントのそろった長い完全一致が残りにくい。この結果は採用した抽出手順とこのビルドに対するもの。
