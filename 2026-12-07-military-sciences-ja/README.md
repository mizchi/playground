# 2026-12-07-military-sciences-ja

*Handbook of Military Sciences*（A. M. Sookermany 編、Springer、2026年、CC BY 4.0）全50章を日本語に抄訳し、読み物として整理する実験。

きっかけは Qiita の記事「[軍事科学のハンドブック全50章をClaudeに読ませて、セキュリティ運用のスキル9本にしてみた](https://qiita.com/01rabbit/items/7f4f6e41d6f72eb910c8)」である。記事のスキル集 [military-sciences-skills](https://github.com/01rabbit/military-sciences-skills) を訳語と実務への当てはめの参考にしつつ、元の本そのものを日本語で読めるようにした。

## 読む

入口は [book/README.md](book/README.md)（目次）。

- [この読み物について](book/introduction.md)：原著の紹介、構成、この抄訳の作り方、読み方
- [セキュリティ実務から読む](book/security-reading-guide.md)：スキル集の9本が答える問いごとの、章の読み順
- 各部の扉（`book/partNN.md`）と各章（`book/chNN.md`）
- [用語集](book/glossary.md)

各章は「あらまし → 本文（抄訳）→ 要点 → セキュリティ実務への手がかり（類推）」の形にそろえてある。手がかりの節だけは原著の内容ではなく、訳者による類推である。

## 作り方

1. 原著の EPUB から、各章の本文を英文の Markdown として取り出す（`scripts/extract.py`）。参考文献は除き、表は本文に展開する。
2. 各章を原文から日本語に抄訳する。分量は原文の本文の語数 × 0.7〜0.9 字を目安にした（全訳のおよそ3分の1）。文体と訳語は [TRANSLATION_GUIDE.md](TRANSLATION_GUIDE.md) にそろえた。
3. 形式と分量を検証し、訳文の数値を原文と突き合わせる（`scripts/check.py`）。
4. 目次を作る（`scripts/build_index.py`）。

```bash
python3 scripts/extract.py <EPUB を展開した dir> <英文の出力先 dir>
```

```bash
python3 scripts/check.py --source <英文の出力先 dir>
```

```bash
python3 scripts/build_index.py
```

`extract.py` は pandoc を使う。EPUB は Springer の原典ページ（https://doi.org/10.1007/978-3-030-27279-1 ）から入手できる。EPUB と取り出した英文はリポジトリに含めていない。

## 結果

（翻訳が終わったら書く）

## 出典とライセンス

原著は CC BY 4.0 で、この読み物も CC BY 4.0 で提供する。各章の著者と著作権者、加えた変更は [NOTICE.md](NOTICE.md) にまとめた。この読み物は、原著の著者、編者、出版社とは関係がない。
