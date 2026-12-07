"""book/glossary.md（用語集）を作り直す。

使い方: python3 scripts/build_glossary.py

用語は二つの出どころから集める。
  1. TRANSLATION_GUIDE.md の訳語表（分野別）
  2. 各章の本文で、太字の訳語に原語を添えた箇所（例: **戦略文化**（strategic culture））
どちらも、訳語が本文に出てくる章を数えて、章へのリンクを付ける。
「セキュリティ実務への手がかり（類推）」の節は数えない。
"""
import json
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BOOK = os.path.join(ROOT, "book")
KAKARI = "## セキュリティ実務への手がかり（類推）"
MAX_LINKS = 8


def load_chapters():
    meta = json.load(open(os.path.join(HERE, "chapters.json"), encoding="utf-8"))
    texts = {}
    for c in meta["chapters"]:
        p = os.path.join(BOOK, f"ch{c['num']:02d}.md")
        if not os.path.exists(p):
            continue
        t = open(p, encoding="utf-8").read()
        k = t.find(KAKARI)
        texts[c["num"]] = t[:k] if k >= 0 else t
    return meta, texts


def split_alts(s):
    return [x.strip() for x in re.split(r"\s*[／]\s*|\s+/\s+", s) if x.strip()]


def strip_paren(s):
    """訳語の比較用に、括弧書きの補足を落とす。"""
    return re.sub(r"[（(][^）)]*[）)]", "", s).strip()


def guide_terms():
    text = open(os.path.join(ROOT, "TRANSLATION_GUIDE.md"), encoding="utf-8").read()
    sec = text[text.find("## 訳語表"):text.find("## セキュリティ実務への手がかり（類推）の書き方")]
    out = []  # (category, en, ja)
    cat = None
    for line in sec.splitlines():
        m = re.match(r"^### (.+)$", line)
        if m:
            cat = m.group(1).strip()
            continue
        m = re.match(r"^\| (.+?) \| (.+?) \|$", line)
        if not m or m.group(1) in ("原語", "---") or set(m.group(1)) <= set("-"):
            continue
        ens, jas = split_alts(m.group(1)), split_alts(m.group(2))
        if len(ens) == len(jas):
            pairs = list(zip(ens, jas))
        else:
            pairs = [(m.group(1), m.group(2))]
        for en, ja in pairs:
            out.append((cat, en, ja))
    return out


BOLD = re.compile(r"\*\*([^*（]{1,40})\*\*（([A-Za-z][^）]{1,60})）|\*\*([^*（]{1,40})（([A-Za-z][^）]{1,60})）\*\*")


def bold_terms(texts):
    seen = {}
    for n in sorted(texts):
        for m in BOLD.finditer(texts[n]):
            ja = (m.group(1) or m.group(3)).strip()
            en = (m.group(2) or m.group(4)).strip()
            key = ja
            if len(strip_paren(ja)) < 2:  # 「力」のような1字の語は本文のどこにでも当たるので載せない
                continue
            if key not in seen:
                seen[key] = (ja, en, n)
    return list(seen.values())


def chapters_with(term, texts):
    keys = [strip_paren(t) for t in split_alts(term)] or [term]
    keys = [k for k in keys if len(k) >= 2]
    hits = [n for n in sorted(texts) if any(k in texts[n] for k in keys)]
    return hits


def links(nums):
    shown = nums[:MAX_LINKS]
    s = "、".join(f"[{n}](ch{n:02d}.md)" for n in shown)
    if len(nums) > MAX_LINKS:
        s += f" ほか{len(nums) - MAX_LINKS}章"
    return s or "—"


def main():
    meta, texts = load_chapters()
    partof = {c["num"]: c["part"] for c in meta["chapters"]}
    parts = {p["num"]: p for p in meta["parts"]}
    out = ["# 用語集", ""]
    out.append("この読み物で使った主な訳語と原語の対応である。「出てくる章」は、その訳語が本文（手がかりの節を除く）に出てくる章で、数字を押すとその章へ移る。")
    out.append("")
    out.append("前半の「訳語表の用語」は、全章で訳語をそろえるために先に決めたものである。後半の「各部の主な概念」は、各章で太字にして原語を添えた概念を、最初に出てくる章の部ごとに並べたものである。")
    out.append("")
    out.append("`scripts/build_glossary.py` が生成する。手で編集しない。")
    out.append("")
    out.append("## 訳語表の用語")
    out.append("")
    cat = None
    guide_ja = set()
    for c, en, ja in guide_terms():
        if c != cat:
            out.append(f"### {c}")
            out.append("")
            out.append("| 訳語 | 原語 | 出てくる章 |")
            out.append("|---|---|---|")
            cat = c
        guide_ja.add(strip_paren(ja))
        hits = chapters_with(ja, texts)
        if hits:  # 本文に出てこない訳語は載せない
            out.append(f"| {ja} | {en} | {links(hits)} |")
    out.append("")
    out.append("## 各部の主な概念")
    out.append("")
    by_part = {}
    for ja, en, n in bold_terms(texts):
        if strip_paren(ja) in guide_ja:
            continue
        by_part.setdefault(partof[n], []).append((ja, en, n))
    for pn in sorted(by_part):
        p = parts[pn]
        out.append(f"### 第{p['roman']}部 {p['title_ja']}")
        out.append("")
        out.append("| 用語 | 原語 | 出てくる章 |")
        out.append("|---|---|---|")
        for ja, en, n in sorted(by_part[pn], key=lambda x: (x[2], x[0])):
            out.append(f"| {ja} | {en} | {links(chapters_with(ja, texts))} |")
        out.append("")
    # 表の前後に空行を入れる
    text = "\n".join(out)
    text = re.sub(r"\|\n(### )", r"|\n\n\1", text)
    text = re.sub(r"\n{3,}", "\n\n", text).rstrip() + "\n"
    open(os.path.join(BOOK, "glossary.md"), "w", encoding="utf-8").write(text)
    n_rows = text.count("\n| ") - text.count("\n| 訳語 |") - text.count("\n| 用語 |")
    print(f"wrote book/glossary.md ({n_rows} rows)")


if __name__ == "__main__":
    main()
