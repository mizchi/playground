"""book/README.md（目次）を scripts/chapters.json から作り直す。

使い方: python3 scripts/build_index.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BOOK = os.path.join(ROOT, "book")


def main():
    meta = json.load(open(os.path.join(HERE, "chapters.json"), encoding="utf-8"))
    ch = {c["num"]: c for c in meta["chapters"]}
    out = []
    out.append("# 軍事科学ハンドブック 日本語抄訳\n")
    out.append("*Handbook of Military Sciences*（A. M. Sookermany 編、Springer、2026年、CC BY 4.0）全50章の日本語抄訳。"
               "原典: https://doi.org/10.1007/978-3-030-27279-1\n")
    out.append("## はじめに\n")
    out.append("- [この読み物について](introduction.md)")
    out.append("- [序文（編者）](preface.md)")
    out.append("- [セキュリティ実務から読む](security-reading-guide.md)\n")
    for p in meta["parts"]:
        part_file = f"part{p['num']:02d}.md"
        out.append(f"## [第{p['roman']}部 {p['title_ja']}]({part_file})\n")
        for n in p["chapters"]:
            c = ch[n]
            out.append(f"- [第{n}章 {c['title_ja']}](ch{n:02d}.md) — *{c['title_en']}*（{c['authors']}）")
        out.append("")
    out.append("## 付録\n")
    out.append("- [用語集](glossary.md)")
    out.append("- [翻訳の決まり](../TRANSLATION_GUIDE.md)")
    out.append("- [出典とライセンス](../NOTICE.md)\n")
    open(os.path.join(BOOK, "README.md"), "w", encoding="utf-8").write("\n".join(out))
    print("wrote book/README.md")


if __name__ == "__main__":
    main()
