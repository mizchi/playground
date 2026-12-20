"""Verus のソースの行を「実行されるコード」と「仕様・証明」に分けて数える (おおまかな数え方)。"""
import re, sys

def classify(text):
    lines = [l for l in text.splitlines() if l.strip() and not l.strip().startswith('//')]
    exe = spec = 0
    ghost_depth = 0      # spec fn / proof fn / proof { } / assert ... by { } の中
    clause = False       # requires / ensures / invariant / decreases の続き
    for l in lines:
        t = l.strip()
        opens, closes = t.count('{'), t.count('}')
        if ghost_depth:
            spec += 1
            ghost_depth += opens - closes
            continue
        if re.match(r'(pub )?(open |closed )?(spec|proof|broadcast proof) fn', t) or t.startswith('proof {') \
                or t.startswith('assert') or t.startswith('let ghost') or t.startswith('global ') \
                or 'Ghost(' in t:
            spec += 1
            ghost_depth += opens - closes
            continue
        if re.match(r'(requires|ensures|invariant|decreases)\b', t):
            clause = True; spec += 1; continue
        if clause:
            if t == '{' or t.startswith('{'):
                clause = False; exe += 1
            else:
                spec += 1
            continue
        exe += 1
    return exe, spec

def section(text, start, end):
    a = text.index(start); b = text.index(end, a)
    return text[a:b]

for path in sys.argv[1:]:
    src = open(path).read()
    body = section(src, 'verus! {', '} // verus!')
    sort = section(src, "// 5. Lean", "pub fn sort_bench")
    print(path.split('/')[-1], 'all:', classify(body), 'sort section:', classify(sort))
