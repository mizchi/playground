# Astra の出力、Blender での作例、独立評価

## Astra は何を出力できるか

### Takeaway

実験対象を GPT-6.2 Astra（`gpt-6.2-astra`）とする。API の画像入力で図面やプレビューを読ませ、テキスト出力で生成した Python を Blender に渡す構成が取れる。[OpenAI モデル仕様](https://developers.openai.com/api/docs/models/gpt-6.2-astra)

### Cited Findings

- 公式仕様には、テキストおよび画像入力、テキスト出力、関数呼び出しとツール利用が記載されている。手元の Codex 用ドキュメントでも同じ識別子を確認した。[OpenAI モデル仕様](https://developers.openai.com/api/docs/models/gpt-6.2-astra)

### Inferences

- 「Astra 単体」は、Blender を一度も実行する前のスクリプトまでを採点単位にできる。「Astra ＋ Blender」は、実行結果・レンダー・測定値を見て修正した最終成果物を採点する。最初のコードを別に保存すれば、同じ指示から実行と修正で何が改善したか測れる。

### Gaps

- モデル仕様からは、個々の課題に対して正しいメッシュを作れる確率や、修正に必要な回数は分からない。

## どこまで作れた公開例があるか

### Takeaway

GPT-6.2 Astra の公式例には、車体のモデリングからサスペンションの動きを Blender で可視化するところまで含まれる。[OpenAI の 6.2 発表、Driving simulation 節](https://openai.com/index/introducing-gpt-6-2-astra-sol/#computer-use-and-interactive-web-design)

### Cited Findings

- OpenAI は 6.2 Astra に山道を走る車の挙動の可視化を依頼した。モデルが車体の 3D モデルを作り、タイヤとサスペンションの運動を計算する Python ソルバーを書き、結果を Blender でアニメーションにしたと報告している。[GPT-6.2 Astra の公式デモ](https://openai.com/index/introducing-gpt-6-2-astra-sol/#computer-use-and-interactive-web-design)
- 別の事例として、6.2 発表前の住宅制作記事には `bpy` による建物・家具・照明・カメラの生成工程がある。著者はまず間取りを確かめ、屋根を隠したソリッド表示で内部を点検し、接写でシンクの法線の不具合を見つけた。周囲の森には Poly Haven の既存樹木等を使った。記事は 6.2 の測定値として扱わない。[OpenAI の住宅制作記録](https://developers.openai.com/blog/architectural-visualization-with-astra)

### Inferences

- 植物や家具を含む作例では、新規作成した形状と配置した既存アセットを記録する。検査カメラは「曲面の陰影を見る」「背面から開口を見る」など、要求に合わせて置ける。

### Gaps

- 車のデモから同じモデルを一度で再現できる割合、試行回数、物理量の実測との誤差は読み取れない。紹介映像を製造精度や物理精度の証拠にするには追加検証が要る。

## 実験の成功条件をどう設計するか

### Takeaway

独立研究 BlenderWorld は旧世代の GPT-6-Astra を含む 13 エージェントを同じ 223 課題に各 1 回試した。GPT-6-Astra の総合平均は 79.9/100、全チェック項目を満たした課題は 94/223 件（42.2%）。視覚品質を含む平均点と、全要件を満たした割合は意味が違う。[BlenderWorld、§4–5・付録 E](https://arxiv.org/abs/2610.23986)

### Cited Findings

- 各課題には自然言語の制作依頼があり、一部に画像・動画や寸法・材質等の仕様ファイルが付く。78 件がテキスト、145 件が視覚資料付き。Codex 上の GPT-6-Astra はシェル、画像確認、Blender MCP 等を使い、編集可能な `.blend` と指定されたメディアを提出した。生成中のエージェントには採点表を見せていない。[BlenderWorld、§3.1・5.1](https://arxiv.org/abs/2610.23986)
- 採点側は 8 視点のレンダーとシーン内部を調べ、課題ごとの二値基準（計 2,651 件）と、形状の比率・配置・材質等を含む 8 軸の視覚品質をモデルで評価した。総合点は要件適合点と視覚品質点を同じ重みで集約する。Perfect は当該課題の全二値基準を満たした割合を指す。[BlenderWorld、§3.3–5.2](https://arxiv.org/abs/2610.23986)
- 旧世代 Astra の具体的な失敗では、人物の写真を平面に貼り、提出カメラでは人が見えても側面では消えた。この失敗は論文の付録 E.8 で同モデルに帰属されている。[BlenderWorld、付録 E.8](https://arxiv.org/abs/2610.23986)

### Inferences

- 今回の次段では、寸法付き小物、複数部品の組立、参照画像からの有機形状の順に、課題ごとに初回出力と修正後を保存して比較できる。寸法・部品数・接触はシーンから計測し、正面・側面・背面で輪郭を確認する。キャラクター用なら屈曲時の潰れと UV の伸びを別に検査する。

### Gaps

- このプレプリントが扱うのは GPT-6-Astra。GPT-6.2 Astra の全要件合格率や、リグ・UV・製造用形状の合格率はこの数字から推定できない。
