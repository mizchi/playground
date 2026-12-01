# Blender 上で生成と検査を繰り返す方法

## どの経路で Astra の出力を動かすか

### Takeaway

最初の試験では Astra に生成スクリプトを書かせ、Blender のバージョンと起動コマンドを記録する。同じ仕様・初期状態で再実行しやすい。すでに人が編集中のシーンを見ながら調整する場面では、ビューポートを取得できる MCP アドオンも候補になる。[Blender 5.0 CLI](https://docs.blender.org/manual/en/5.0/advanced/command_line/arguments.html) ／ [Blender Codex MCP の実装者による説明](https://github.com/webita/blender-codex-mcp)

### Cited Findings

- `blender --background --factory-startup --python-exit-code 1 --python generate.py`。バックグラウンドで動かし、ユーザーの起動用 `startup.blend` を読み飛ばし、Python の未捕捉例外を終了コードに伝える。この順で指定する。Blender は引数を左から評価する。工場出荷時のシーンにある Cube などは生成側で明示的に扱う。[CLI の引数と評価順](https://docs.blender.org/manual/en/5.0/advanced/command_line/arguments.html)
- 第三者製 Blender Codex MCP は、起動中の Blender にアドオンで接続し、オブジェクト情報・ビューポート画像の取得と Python 実行を公開している。画像取得には表示可能な 3D ビューポートが要る。外部の生成サービスや素材検索もオプションとして実装されている。[実装の機能と制約](https://github.com/webita/blender-codex-mcp)

### Inferences

- 初回の評価は空のシーンと自作ジオメトリから始める。既成アセットを利用した回を設ける場合は入力を記録する。対話型の変更も採用したものをスクリプトに戻し、別プロセスから再生できることを確認する。[CLI](https://docs.blender.org/manual/en/5.0/advanced/command_line/arguments.html) ／ [MCP の機能](https://github.com/webita/blender-codex-mcp)

### Gaps

- MCP 経由の成功率と CLI 経由の成功率の差は未測定。アドオン作者による機能説明から、Astra による作品品質の向上量は導けない。

## どの構造なら後から編集できるか

### Takeaway

単位、軸、原点、外寸、後で変えるパラメータを依頼に書く。部品ごとの基本形状に Modifier を残せば、実物を開いて操作できる。多数の反復や配置には Geometry Nodes、頂点・辺・面の接続そのものを変える操作には BMesh が使える。[Modifiers](https://docs.blender.org/manual/en/5.0/modeling/modifiers/introduction.html) ／ [Geometry Nodes Modifier](https://docs.blender.org/manual/en/5.0/modeling/modifiers/geometry_nodes.html) ／ [BMesh](https://docs.blender.org/api/5.0/bmesh.html)

### Cited Findings

- Modifier の順序は完成形に影響する。Apply すると元メッシュに結果を書き込み、その Modifier は消える。Geometry Nodes のグループ入力は、同じグループを共有したままオブジェクトごとに値を変えられる。[Modifier Stack](https://docs.blender.org/manual/en/5.0/modeling/modifiers/introduction.html) ／ [グループ入力](https://docs.blender.org/manual/en/5.0/modeling/modifiers/geometry_nodes.html)
- BMesh は面・辺の接続情報と、分割、溶解などのトポロジー編集を扱う。面積、境界辺、多様体辺、接続する面の向きも API で検査できる。[BMesh 概要](https://docs.blender.org/api/5.0/bmesh.html) ／ [BMesh Types](https://docs.blender.org/api/5.0/bmesh.types.html)

### Inferences

- 例として「幅を 80 mm から 100 mm に変更、穴中心は端から 8 mm を維持」と依頼し、変更後の形状を測る。変更伝播、再生成の容易さ、開いた `.blend` 内で直接できる編集を別々に記録すれば、作者がスクリプトを持つ場合と利用者が完成ファイルだけを持つ場合の違いも分かる。[Modifier の編集と適用](https://docs.blender.org/manual/en/5.0/modeling/modifiers/introduction.html)

### Gaps

- これらは Blender が用意する操作。Astra が有機的な曲面やアニメーション用のエッジループを許容品質で設計できるかは別の試験を要する。

## 何を見て合否を決めるか

### Takeaway

正投影で外形を比較し、斜めから厚みと部品同士の関係を見る。外寸・穴・面の接続は完成形のメッシュを測る。配布用ファイルが要件なら、書き出し後に読み込み直して同じ条件で点検する。[正投影](https://docs.blender.org/manual/en/5.0/editors/3dview/navigate/projections.html) ／ [評価後のメッシュ](https://docs.blender.org/api/5.0/bpy.types.Depsgraph.html) ／ [glTF 入出力](https://docs.blender.org/manual/en/5.0/addons/import_export/scene_gltf2.html)

### Cited Findings

- ビューポートを正投影にしてもレンダーカメラの投影は変わらない。寸法比較用の画像ではカメラ側も Orthographic に設定する。[投影の設定](https://docs.blender.org/manual/en/5.0/editors/3dview/navigate/projections.html)
- `obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()` で Modifier 反映後の形状を取得できる。元オブジェクトの `to_mesh()` は Modifier を反映しない。一時メッシュは使用後、取得元の評価済みオブジェクトの `to_mesh_clear()` で解放する。[Depsgraph の公式例](https://docs.blender.org/api/5.0/bpy.types.Depsgraph.html)
- glTF 出力では四角面と多角形が三角形になり、UV の継ぎ目などで頂点数が増える場合がある。Apply Modifiers オプションは評価後のメッシュを出力する。[Blender 5.0 の glTF エクスポーター](https://docs.blender.org/manual/en/5.0/addons/import_export/scene_gltf2.html)

### Inferences

- 貫通穴なら各中心で板厚方向にレイを通し、穴の周囲に材料があることも確かめる。閉じた単一部品を要求する場合には非多様体辺数のほか、分離した殻の数も検査する。これにより穴が描いてあるだけの平板や、閉じた部品が浮いているモデルを見分けられる。衣服の開口部など、意図した境界を持つ対象には別の基準を設ける。[評価済み形状へのレイキャスト](https://docs.blender.org/api/5.0/bpy.types.Object.html#bpy.types.Object.ray_cast) ／ [境界と接続面](https://docs.blender.org/api/5.0/bmesh.types.html)
- 配布時は編集元の `.blend` と実行スクリプトを保持し、GLB を新しいシーンに読み込み直して外寸・向き・材質と可視部品を点検する。元ファイルとの頂点数の完全一致を合格条件にすると正当な三角形化も失敗に数えてしまう。[glTF メッシュとマテリアル](https://docs.blender.org/manual/en/5.0/addons/import_export/scene_gltf2.html)

### Gaps

- 自己交差、薄肉、見た目の好ましさは辺の多様体検査だけでは判別できない。今回扱う用途に必要な項目を仕様に足す。
