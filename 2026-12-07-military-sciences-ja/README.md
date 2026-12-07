# 2026-12-07-military-sciences-ja

*Handbook of Military Sciences*（A. M. Sookermany 編、Springer、2026年、CC BY 4.0）全50章を日本語に抄訳し、読み物として整理する実験。

きっかけは Qiita の記事「[軍事科学のハンドブック全50章をClaudeに読ませて、セキュリティ運用のスキル9本にしてみた](https://qiita.com/01rabbit/items/7f4f6e41d6f72eb910c8)」である。記事のスキル集 [military-sciences-skills](https://github.com/01rabbit/military-sciences-skills) を訳語と実務への当てはめの参考にしつつ、元の本そのものを日本語で読めるようにした。

## 読む

入口は [book/README.md](book/README.md)（目次）。

- [この読み物について](book/introduction.md)：原著の紹介、構成、この抄訳の作り方、読み方
- [セキュリティ実務から読む](book/security-reading-guide.md)：スキル集の9本が答える問いごとの、章の読み順
- 各部の扉（`book/partNN.md`）と各章（`book/chNN.md`）
- [用語集](book/glossary.md)
- [スキル集と原著の食い違い](notes/skills-discrepancies.md)
- [スキル集への Issue の下書き](notes/issue-draft.md)

各章は「あらまし → 本文（抄訳）→ 要点 → セキュリティ実務への手がかり（類推）」の形にそろえてある。手がかりの節だけは原著の内容ではなく、訳者による類推である。

## 作り方

1. 原著の EPUB から、各章の本文を英文の Markdown として取り出す（`scripts/extract.py`）。参考文献は除き、表は本文に展開する。
2. 各章を原文から日本語に抄訳する。分量は原文の本文の語数 × 0.7〜0.9 字を目安にした（全訳のおよそ3分の1）。文体と訳語は [TRANSLATION_GUIDE.md](TRANSLATION_GUIDE.md) にそろえた。
3. 形式と分量を検証し、訳文の数値を原文と突き合わせる（`scripts/check.py`）。
4. 目次と用語集を作る（`scripts/build_index.py`、`scripts/build_glossary.py`）。

```bash
python3 scripts/extract.py <EPUB を展開した dir> <英文の出力先 dir>
```

```bash
python3 scripts/check.py --source <英文の出力先 dir>
```

```bash
python3 scripts/build_index.py
```

```bash
python3 scripts/build_glossary.py
```

`extract.py` は pandoc を使う。EPUB は Springer の原典ページ（https://doi.org/10.1007/978-3-030-27279-1 ）から入手できる。EPUB と取り出した英文はリポジトリに含めていない。

## 結果

- 全50章の抄訳ができた。本文は合計約30.7万字（手がかりの節を除く。原著の本文は約34.7万語）。各章の手がかりの節が合計約2.7万字、序文、部の扉、案内のページ、用語集が合計約4.2万字ある。
- `scripts/check.py` の結果は、全章でエラー0、分量の警告0。数値の警告は65件残っているが、各訳者がすべて原文と突き合わせた。残したのは、原文が語で書いている数（nineteenth century → 19世紀、1.3 million → 130万人など）か、訳注に書いた数である。
- 原文の誤りや矛盾とみられる箇所が見つかった章には、訳注を合計23か所入れた。たとえば、コソボでの作戦の終了日（第5章）、核兵器禁止条約の採択年（第26章）、国連憲章第51条の位置（第25章）である。
- EPUB からの抽出で、セル内に段落を含む表4つが空になる不具合があった。`extract.py` に代わりの変換を足して直し、訳にも反映した。
- 手がかりの節を書くためにスキル集と原著を突き合わせたところ、意味が変わっている記述が21件、留保が落ちて断定が強くなっている記述が20件ほど見つかった。[notes/skills-discrepancies.md](notes/skills-discrepancies.md) にまとめた。スキル集の作者に知らせる Issue の下書きを [notes/issue-draft.md](notes/issue-draft.md) に置いた（まだ投稿していない）。

### 進め方の記録

- 章を15のまとまりに分け、それぞれを別の AI エージェントが並行して訳した。各エージェントは原文を全部読み、[TRANSLATION_GUIDE.md](TRANSLATION_GUIDE.md) の訳語と文体に従い、`check.py` で検証してから終えた。
- 初稿は多くの章で目安を大きく超えた（1.5倍前後の章が多かった）。各エージェントは事例と固有名を削って目安に収めた。論の流れ、主な数値、だれの主張かは残すようにした。
- 部の扉、案内のページ、用語集は、訳し終えた章をもとに後から書いた。

### 限界

- 抄訳なので、原著の細かな論証、事例の一部、注、参考文献は省いている。図は収録していない。
- 訳は AI によるもので、誤訳や読み違いがありうる。数値は機械的に照合したが、文意の照合は各訳者の読みに頼っている。引用や重要な判断の前には原典を確かめてほしい。
- 手がかりの節は訳者の類推であり、原著の内容ではない。

## 出典とライセンス

原著は CC BY 4.0 で、この読み物も CC BY 4.0 で提供する。各章の著者と著作権者、加えた変更は [NOTICE.md](NOTICE.md) にまとめた。この読み物は、原著の著者、編者、出版社とは関係がない。
