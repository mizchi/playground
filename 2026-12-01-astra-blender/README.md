# Astra と Blender のモデリング検証

## 地形を遊ぶ

峠の向こうの観測塔へ歩ける。尾根を越えるか、水場へ迂回するかで足跡と体力が変わる。[探索ゲーム](http://127.0.0.1:4173/trail.html) · [BotWの開発者発表と講演図版](reports/botw-field-design.md) · [試作の実測](web/trail/README.md)

## 1,024 km 四方の地形を生成する

Astra が生成した高山・峡谷・火山群島を同じ座標系で探索できる。地表と詳細度を切り替え、256 km 先の地形と比べられる。Blender に持ち込むときは、現在地を中心とする 4 km 四方か、詳細度を保った全域を頂点カラー付き OBJ で保存する。

[地形アトラスを開く](http://127.0.0.1:4173/terrain.html) · [生成方法と実測](web/terrain/README.md) · [9景の比較画像](web/checks/evidence/terrain/comparison.jpg)

## ブラウザで9モデルを操作する

[Astra Model Lab を開く](http://127.0.0.1:4173/) · [9モデルの一覧と画像による検証結果](web/README.md)

人物・自然物・人工物を3作ずつ収録した。ドラッグで回転し、33フレームの動作を再生・コマ送りできる。「検証画像」では Blender の4視点と見比べられる。ローカルサーバーは `pnpm --dir web install --frozen-lockfile` のあと `just web` で起動する。

## 人物・自然物・人工物の比較

ダンサーの両脚 IK、シダの葉のしなり、デスクランプのヒンジを同じ33フレームで比較した。保存したモデルで、靴底の滑り、根元と葉先の変位、軸受けのずれと光の方向を測った。[3体の比較動画](categories/output/comparison.mp4) · [各モデル・目標・実測値](categories/README.md)

## スカルプト・リグ・IK・モーション

GPT-6.2 Astra でキツネの顔を彫り、前足でホタルに触れるモーションを作った。生成前に決めた形状と動作の14項目を、保存後のモデルで検査した。[目標と実測の比較](character/README.md) · [動画](character/output/reach.mp4) · [編集用モデル](character/output/fox.blend)

## 寸法付きの取付プレート

GPT-6.2 Astra が生成した Python を Blender 5.0.1 で実行し、外寸 80 × 50 × 6 mm の取付板を作った。初回の実行で指定位置に4つの穴が貫通し、保存後に1穴を 8 mm 移動すると形状も追従した。

[調査報告とベストプラクティス](<reports/Astra と Blender のモデリング検証.md>) · [Blender で開く](sample/plate.blend) · [上面図](sample/top.png) · [実測 JSON](sample/measurements.json)

![生成した四穴の取付プレートの斜視図](sample/oblique.png)

### 取付プレートの再現

このディレクトリで次を実行すると、`sample/` のモデル、2視点の PNG、測定結果を再生成する。Blender は PATH または macOS の標準インストール先から起動する。別の実行ファイルを使う場合は環境変数 `BLENDER` にそのパスを指定する。

```sh
just reproduce
```

寸法と編集したい箇所を依頼に書き、保存したファイルを開き直して評価済みの形状を測る。今回は貫通と穴周囲の材料をレイで調べ、上面と斜視から見た目も確認した。[生成・検査スクリプト](trial.py)
