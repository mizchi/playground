"""抄訳の章ファイルを検証する。

使い方:
    python3 scripts/check.py                       # 形式だけ確かめる
    python3 scripts/check.py --source <英文の dir>  # 数値を原文と照合する
    python3 scripts/check.py --chapters 3,4,5      # 一部の章だけ

確かめること:
  - 章ファイル book/chNN.md があり、章題・原題・著者・原典の行がある
  - 「この章のあらまし」「この章の要点」「セキュリティ実務への手がかり（類推）」がこの順にある
  - 分量が目安（原著の本文の語数 × 0.7〜0.9 字、最低 3,500 字）から大きく外れていない
  - (--source があれば) 訳文に出てくる 2 桁以上の数値が、原文の本文にも出てくる

形式の誤りはエラー（終了コード 1）、分量と数値は警告として出す。
数値の警告は機械的な照合なので、「19世紀」(nineteenth century) のように
原文では数字で書かれていないものも出る。一つずつ原文を見て判断する。
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

KAKARI = "## セキュリティ実務への手がかり（類推）"
YOTEN = "## この章の要点"
ARAMASHI = "> **この章のあらまし**"

NUM = re.compile(r"\d+(?:[,.]\d+)*")


def numbers(text):
    out = set()
    for m in NUM.finditer(text):
        tok = m.group(0).replace(",", "")
        tok = tok.rstrip(".")
        if "." not in tok and len(tok) < 2:
            continue
        out.add(tok)
    return out


def body_for_numbers(ja):
    """数値照合の対象にする部分: メタデータ行と手がかりの節を除いた本文。"""
    lines = ja.splitlines()
    keep = []
    for ln in lines:
        if ln.startswith("# 第") or ln.startswith("- 原題") or ln.startswith("- 著者") or ln.startswith("- 原典"):
            continue
        keep.append(ln)
    text = "\n".join(keep)
    k = text.find(KAKARI)
    if k >= 0:
        text = text[:k]
    # 章・図・表・節の番号、訳注の中の参照は照合しない
    text = re.sub(r"第\d+章", "", text)
    text = re.sub(r"(原著の)?(図|表)\d+", "", text)
    text = re.sub(r"https?://\S+", "", text)
    return text


def check_chapter(ch, path, source_dir):
    errors, warns = [], []
    if not os.path.exists(path):
        return [f"ファイルがない: {path}"], []
    ja = open(path, encoding="utf-8").read()
    first = ja.splitlines()[0] if ja else ""
    want = f"# 第{ch['num']}章 {ch['title_ja']}"
    if first.strip() != want:
        errors.append(f"1行目が「{want}」でない: 「{first.strip()}」")
    for head in ("- 原題：", "- 著者：", "- 原典："):
        if not re.search(r"^" + re.escape(head), ja, re.M):
            errors.append(f"「{head}」の行がない")
    if ch["doi"] not in ja:
        errors.append(f"原典の DOI {ch['doi']} がない")
    if ch["title_en"] not in ja:
        warns.append(f"原題「{ch['title_en']}」が原著の表記と一致しない")
    pos = []
    for mark in (ARAMASHI, YOTEN, KAKARI):
        i = ja.find(mark)
        if i < 0:
            errors.append(f"「{mark}」がない")
        pos.append(i)
    if all(p >= 0 for p in pos) and not (pos[0] < pos[1] < pos[2]):
        errors.append("あらまし・要点・手がかりの順序が違う")
    if KAKARI in ja:
        after = ja[ja.find(KAKARI) + len(KAKARI):]
        if re.search(r"^## ", after, re.M):
            errors.append("手がかりの節の後ろに別の ## 節がある（手がかりは最後に置く）")
        if "類推" not in after[:300]:
            warns.append("手がかりの節の冒頭に「原著の内容ではなく類推である」旨の断りがない")
    for bad in ("## Abstract", "## Keywords", "## Introduction", "## References"):
        if bad in ja:
            errors.append(f"英語の見出し「{bad}」が残っている")

    # 分量（手がかりの節を除く）
    main = ja[: ja.find(KAKARI)] if KAKARI in ja else ja
    chars = len(re.sub(r"\s", "", main))
    lo = max(3500, int(ch["body_words"] * 0.7))
    hi = int(ch["body_words"] * 0.9)
    if chars < int(lo * 0.85):
        warns.append(f"分量が少ない: {chars} 字（目安 {lo}〜{max(hi, lo)} 字）")
    elif chars > int(max(hi, lo) * 1.3):
        warns.append(f"分量が多い: {chars} 字（目安 {lo}〜{max(hi, lo)} 字）")

    # 数値の照合
    if source_dir:
        src_path = os.path.join(source_dir, f"ch{ch['num']:02d}.md")
        if not os.path.exists(src_path):
            warns.append(f"原文がない: {src_path}")
        else:
            src = open(src_path, encoding="utf-8").read()
            src_nums = numbers(src)
            missing = sorted(numbers(body_for_numbers(ja)) - src_nums, key=lambda x: (len(x), x))
            if missing:
                warns.append("原文に見当たらない数値: " + ", ".join(missing))
    return errors, warns, chars


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--book", default=os.path.join(ROOT, "book"))
    ap.add_argument("--source", default=None, help="extract.py が出力した英文 Markdown の dir")
    ap.add_argument("--chapters", default=None, help="カンマ区切りの章番号")
    args = ap.parse_args()

    meta = json.load(open(os.path.join(HERE, "chapters.json"), encoding="utf-8"))
    chapters = meta["chapters"]
    if args.chapters:
        want = {int(x) for x in args.chapters.split(",")}
        chapters = [c for c in chapters if c["num"] in want]

    n_err = 0
    total = 0
    for ch in chapters:
        path = os.path.join(args.book, f"ch{ch['num']:02d}.md")
        res = check_chapter(ch, path, args.source)
        errors, warns = res[0], res[1]
        chars = res[2] if len(res) > 2 else 0
        total += chars
        status = "ERROR" if errors else ("WARN" if warns else "OK")
        print(f"第{ch['num']}章 {status} {chars}字")
        for e in errors:
            print(f"  [エラー] {e}")
        for w in warns:
            print(f"  [警告] {w}")
        n_err += bool(errors)
    print(f"合計 {total} 字（手がかりの節を除く）、エラーのある章 {n_err}")
    sys.exit(1 if n_err else 0)


if __name__ == "__main__":
    main()
