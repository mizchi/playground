# Compression Dictionary Transport の Separate Dictionary 実験

Compression Dictionary Transport（CDT）は、クライアントが取得済みの辞書を HTTP レスポンスの圧縮・展開に使う仕組み。サーバーは `Use-As-Dictionary` で辞書を登録できることを伝え、クライアントは対象 URL への後続リクエストで辞書の SHA-256 を `Available-Dictionary` に載せる。サーバーは対応する辞書を使った Shared Brotli (`dcb`) や Zstandard (`dcz`) を返せる。[RFC 9842（2025 年 9 月）](https://www.rfc-editor.org/rfc/rfc9842.html)

Chrome / Edge 130 以降はフラグ不要で既定有効。Firefox は以前 `network.http.dictionaries.enable` の設定で有効化する機能だったが、161 で既定有効になった。Safari の安定版は未対応（2026-12-18 時点）。[ブラウザー互換性](https://caniuse.com/wf-compression-dictionary-transport)、[Firefox 161 開発者向けリリースノート](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/161#http)

**Delta Compression** は同一リソースの旧版を辞書にして新版を配信する。**Separate Dictionary** は独立した辞書を配信して、複数のページで共有する。この実験では、共通の head、ナビゲーション、フッターを持つ `/entries/` の記事 3 ページに一つの辞書を使う。[Jxck の Separate Dictionary 実装](https://blog.jxck.io/entries/2026-04-21/compression-dictionary-transport.html)

## ファイルと実行方法

- `samples.py` は共通テンプレートと本文が異なる 3 記事、および `/` を生成する。
- `build.py` は `dist/index.html`、`dist/dictionary.dict`、`dist/entries/` の HTML・`.br`・`.dcb` を生成する。`dist/` は再生成できるため Git の対象外。
- `brotli_codec.py` は `ctypes` で `libbrotlienc` と `libbrotlidec` の共有辞書 API を呼ぶ。
- `server.py` は Python 標準ライブラリの `http.server` で事前生成済みデータを配信する。辞書条件が合わない場合は HTML を返す。`.br` はサイズ比較用。
- `verify.py` は一時ポートにサーバーを起動し、標準の `http.client` で検証して終了する。ソケットが使えない環境では `--in-memory` で同じ HTTP ハンドラーとレスポンスパーサーを検証できる。

このディレクトリで実行する。ビルドと検証には Python 3 と、共有辞書 API がある Brotli C ライブラリ 1.1 以降が必要。実測は Python 3.12.3 と環境にあった `libbrotlienc` / `libbrotlidec` 1.1.0 を使用した。PyPI への接続は環境で制限されていたため、Python パッケージのインストールは不要な構成にした。

```sh
python3 build.py
python3 server.py  # http://localhost:8377。引数または PORT で変更可能。
```

検証には手動起動は不要。

```sh
python3 verify.py
python3 verify.py --in-memory  # TCP を開けない環境向け
```

辞書の中身は、生成した記事 HTML 3 ページの UTF-8 バイト列に共通する最長の先頭部分と、先頭部分を除いた残りに共通する最長の末尾部分を、その順に区切りなしで連結したもの。通常 Brotli と辞書付き Brotli はともに品質 11。`.dcb` は `ff 44 43 42`、辞書の SHA-256（32 バイト）、辞書付き Brotli ストリームの順に並べる。

## 実測

| 記事 | HTML (B) | `.br` (B) | `.dcb` (B) |
| --- | ---: | ---: | ---: |
| `/entries/fog.html` | 1,669 | 617 | 210 |
| `/entries/terns.html` | 1,671 | 599 | 216 |
| `/entries/tides.html` | 1,680 | 617 | 217 |
| 合計 | 5,020 | 1,833 | 643 |

`.dcb` は各ファイルの 36 バイトヘッダー込み。辞書取得済みなら、3 記事の `.dcb` 本体の合計は `.br` より 1,190 B（64.9%）小さい。辞書 1,310 B も一度加えると 1,953 B で、`.br` の合計より 120 B 多い。いずれも HTTP ヘッダー、`/`、辞書を取得する前のページ転送を除く。

`python3 build.py` は全記事で通常 Brotli と辞書付き Brotli の復元を確認した。`python3 verify.py --in-memory` は **13 PASS / 0 FAIL**。辞書の広告と取得、通常 HTML、全 3 記事の DCB ヘッダーとバイト単位の復元、不一致・不正ヘッダーでのフォールバックを確認した。Codex のサンドボックス内ではソケットが制限され TCP 版は起動できなかったが、通常のシェルで再実行した `python3 verify.py`（loopback TCP）も **13 PASS / 0 FAIL** だった（2026-12-18 にコントローラが再検証）。curl でも `Link`、`Use-As-Dictionary`、`Content-Encoding: dcb` と `Vary` の各ヘッダーを個別に確認した。

## Vite チャンク分割での追加実験

実際の `vite build`（Vite 7.1.9 / React 19.1.0）でチャンク分割したアプリで、専用辞書・取得済みチャンクの再利用・旧版チャンクによる差分の 3 パターンを測った追加実験は [vite-chunks/README.md](vite-chunks/README.md) にある。要約すると、初回ロードでは取得済み shared チャンクの再利用が全ルートで 720 B 削減にとどまり、専用辞書は共通ブロックが抽出できず損益分岐なし。一方、版の更新では旧版を辞書にする差分が最も効き、ルート 1 本の変更で 4,567 B → 338 B、shared の変更で 28,022 B → 667 B になった。

## 制約

- 実ブラウザーは HTTPS などのセキュアコンテキストが必要。このデモはローカル用の `http://localhost` を使う。辞書と対象リソースは同一オリジンで、1 リクエストにつき辞書を一つ選ぶ。[RFC 9842](https://www.rfc-editor.org/rfc/rfc9842.html)、[MDN のセキュアコンテキスト](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)
- CDT のネイティブ対応や透過配信を提供するサーバー・CDN はまだ限られる。Cloudflare では透過配信を提供している。[Cloudflare Shared dictionaries](https://developers.cloudflare.com/speed/optimization/content/shared-dictionaries/)
- Chrome などの実ブラウザーは未検証。実施した検証は Python で HTTP 交換を再現したもので、ブラウザーによる辞書の取得やキャッシュは測っていない。
