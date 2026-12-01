# Astra Model Lab

1,024 km 四方を生成する地形アトラスも同じサーバーで動く。[ブラウザで探索](http://127.0.0.1:4173/terrain.html) · [3地形の実測と比較画像](terrain/README.md)

人物・自然物・人工物を3作ずつ選んで動かせるローカルの3Dプレイグラウンド。各 GLB は Astra が生成した Blender シーンから書き出した。ドラッグで回転、スクロールまたはピンチで拡大縮小できる。再生速度、フレーム、視点、床グリッドを切り替えられる。「検証画像」には同じモデルの Blender レンダーを4枚載せた。画像をクリックすると拡大する。[画面](checks/evidence/desktop.jpg) · [モバイル表示](checks/evidence/mobile.jpg)

## モデルと実測

各クリップは 24 fps、33フレーム。寸法は元の Blender シーンの評価後の形状から求めた。ビューアではモデルごとに表示倍率を合わせている。

| 分類 | モデル | 動作・実測 |
| --- | --- | --- |
| 人物 | [チェロ奏者](../categories/output/cellist/cellist.blend) | 椅子に座って運弓。弓は 103 mm 往復 |
| 人物 | [配達員](../categories/output/porter/porter.blend) | 両手で小包を支えて 152 mm 持ち上げる |
| 人物 | [ダンサー](../categories/output/human/human.blend) | プリエで骨盤が 167 mm 下がり、靴底の滑りは 0 mm |
| 自然物 | [ポピー](../categories/output/poppy/poppy.blend) | 開花で4枚の花弁の幅が 47.8 mm から 135.6 mm に変化 |
| 自然物 | [クラゲ](../categories/output/jelly/jelly.blend) | 傘の幅が 202.7 mm から 158.1 mm へ 22% 収縮 |
| 自然物 | [シダ](../categories/output/fern/fern.blend) | 主葉の先端が 62.7 mm 移動 |
| 人工物 | [蛇腹カメラ](../categories/output/bellows/bellows.blend) | レンズ前板が 47 mm 前進し、蛇腹も 47 mm 伸びる |
| 人工物 | [卓上扇風機](../categories/output/fan/fan.blend) | 羽根が一回転。中間で 180°、ケージは固定 |
| 人工物 | [デスクランプ](../categories/output/lamp/lamp.blend) | 光源が 196.4 mm 下がり、光軸は鉛直を保つ |

## 画像を使った確認

各モデルで正面（1フレーム）、斜め（17）、側面（17）、背面寄り（9）を撮影した。Blender と Chromium/WebGL で各36枚。動きについては、同じ斜め視点で開始・中間・終了の画像も比較した。9モデルとも中間ではピクセルに変化があり、開始と終了のブラウザ画像は一致した。

| 分類 | Blender のレンダー | 実際のブラウザのスクリーンショット |
| --- | --- | --- |
| 人物 | [人物・4視点](checks/evidence/blender-people.jpg) | [人物・4視点](checks/evidence/browser-people.jpg) |
| 自然物 | [自然物・4視点](checks/evidence/blender-nature.jpg) | [自然物・4視点](checks/evidence/browser-nature.jpg) |
| 人工物 | [人工物・4視点](checks/evidence/blender-objects.jpg) | [人工物・4視点](checks/evidence/browser-objects.jpg) |

- **人物**　初稿の肩口が角ばって見えたため、チェロ奏者と配達員の袖のつなぎ目を調整した。配達員の奥側の指は斜め前からは小包に隠れる。側面に回すと手と荷物の位置が見やすい。
- **自然物**　開花前後の花弁と、シダを横から見たときの葉の重なりを確認した。クラゲの真珠色の傘と細い触手は明るい床で埋もれたため、WebGL の背景を青灰色に変更した。傘には不透明な材質を使用した。
- **人工物**　カメラの革の折り目に稜線を加えた。扇風機は側面から羽根とモーターの間隔が見えるよう、モーターの位置と後部ガードの開口を調整した。ランプの照射面はブラウザのスタジオで白飛びしたため、プレビュー内のスポット光量を調整した。

上記は撮影した姿勢・視点での目視結果。全角度・全フレームの自動干渉検査は行っていない。

## 起動・再生成

Node.js 24 と pnpm を使用する。実験ディレクトリ `2026-12-01-astra-blender` で起動する。

```sh
pnpm --dir web install --frozen-lockfile
just web
```

[ローカルのプレイグラウンド](http://127.0.0.1:4173/) を開く。URL の末尾を `#poppy` などのモデル ID にすると直接選択できる。GLB と画像は同梱してあるので、閲覧時に Blender は不要。

- `just web-model bellows` は Blender でモデルを生成し、別プロセスで実測してから GLB と検証用画像を書き出す。別のモデルは [catalog.json](catalog.json) の ID を指定する。
- `just web-check` は専用のローカルサーバーを起動し、Playwright の Chromium でモデル選択、再生、コマ送り、速度変更、回転、視点リセット、画像拡大、GLB 保存、モバイル幅を検査する。実行には Playwright の Chromium と Python の Pillow が必要。[ブラウザ検査](checks/browser.mjs)
- `pnpm --dir web build` は静的配信用のファイルを `web/dist/` に出力する。
