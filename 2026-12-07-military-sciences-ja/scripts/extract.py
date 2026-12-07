"""Convert each chapter XHTML in spine order to cleaned Markdown (body only)."""
import sys, re, os, subprocess, json, html
from xml.etree import ElementTree as ET
root, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
ns = {'o': 'http://www.idpf.org/2007/opf'}
t = ET.parse(os.path.join(root, 'OEBPS/package.opf')).getroot()
items = {i.get('id'): i.get('href') for i in t.find('o:manifest', ns)}

def table_fallback(raw):
    """XHTML の表を、行とセルの文字だけを取り出した GFM の表にする。"""
    raw = raw.replace('\u00a0', ' ')
    def text(x):
        x = re.sub(r'</p>\s*<p[^>]*>', ' / ', x)
        return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', x))).strip().replace('|', '\\|')
    cap = re.search(r'<caption>(.*?)</caption>', raw, re.S)
    rows = []
    for tr in re.findall(r'<tr[^>]*>(.*?)</tr>', raw, re.S):
        cells = [text(c) for c in re.findall(r'<t[hd][^>]*>(.*?)</t[hd]>', tr, re.S)]
        if cells:
            rows.append(cells)
    if not rows:
        return text(raw)
    width = max(len(r) for r in rows)
    rows = [r + [''] * (width - len(r)) for r in rows]
    out = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * width]
    out += ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]
    if cap:
        out += ['', text(cap.group(1))]
    return '\n'.join(out) + '\n'

meta = []
for ir in t.find('o:spine', ns):
    href = items[ir.get('idref')]
    if not re.search(r'_Chapter\.xhtml$', href):
        continue
    p = os.path.join(root, 'OEBPS', href)
    md = subprocess.run(['pandoc', '-f', 'html', '-t', 'gfm-raw_html', '--wrap=none', p],
                        capture_output=True, text=True, check=True).stdout.replace('\u00a0', ' ')
    m = re.search(r'^# (\d+)\. (.+)$', md, re.M)
    num, title = int(m.group(1)), m.group(2).strip()
    copyright_ = re.search(r'^©\s*(.+?)\s*$', md, re.M).group(1)
    doi = re.search(r'<(https://doi.org/[^>]+)>', md).group(1)
    head, body = md[m.end():], None
    # authors line = first non-empty line after title
    rawx = open(p, encoding='utf-8').read().replace('\u00a0', ' ')
    def clean(x):
        return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', x))).strip()
    names = [clean(x) for x in re.findall(r'<span class="AuthorName">(.*?)</span>', rawx, re.S)]
    authors = ', '.join(dict.fromkeys(names))
    affs = list(dict.fromkeys(clean(x) for x in re.findall(r'<div class="AffiliationText">(.*?)</div>', rawx, re.S)))
    a = head.find('## Abstract')
    body = head[a:] if a >= 0 else head
    cr = re.search(r'^## Cross-References\s*$', body, re.M)
    r = re.search(r'^## (References|Bibliography)\s*$', body, re.M)
    if cr and (not r or cr.start() < r.start()):
        body_end = cr.start()
    else:
        body_end = r.start() if r else len(body)
    refs = body[r.end():] if r else ''
    body = body[:body_end]
    oa = body.find('[![Logo: Creative Commons')
    if oa >= 0:
        body = body[:oa]
    def inline_table(mt):
        tp = os.path.join(root, 'OEBPS/html', mt.group(2))
        tmd = subprocess.run(['pandoc', '-f', 'html', '-t', 'gfm-raw_html', '--wrap=none', tp],
                             capture_output=True, text=True, check=True).stdout.replace('\u00a0', ' ')
        if not re.search(r'^\|', tmd, re.M):
            # pandoc が表を raw HTML として捨てた場合（セル内に段落が複数あるなど）は自前で組む
            tmd = table_fallback(open(tp, encoding='utf-8').read())
        tmd = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', tmd)
        return f"[{mt.group(1)}]\n\n" + tmd.strip() + "\n"
    body = re.sub(r'^\[(Table \d+)\]\((Table_[\d_]+\.xhtml)\)\s*$', inline_table, body, flags=re.M)
    body = re.sub(r'\[([^\]]*)\]\((?:Table_[\d_]+|470784_[^)]*)\.xhtml[^)]*\)', r'\1', body)
    # strip citation links: [2018](#CR41) -> 2018 ; other internal anchors
    body = re.sub(r'\[([^\]]*)\]\(#[^)]*\)', r'\1', body)
    body = re.sub(r'\n{3,}', '\n\n', body).strip() + '\n'
    words = len(body.split())
    fn = f"ch{num:02d}.md"
    hdr = f"<!-- ch {num} | {title} | {authors} | (c) {copyright_} | {doi} -->\n# {num}. {title}\n\n**Authors:** {authors}\n\n**Affiliations:** " + " / ".join(affs) + "\n\n"
    open(os.path.join(out, fn), 'w').write(hdr + body)
    open(os.path.join(out, f"ch{num:02d}.refs.md"), 'w').write(refs)
    meta.append(dict(num=num, title=title, authors=authors, affiliations=affs, copyright=copyright_, doi=doi, href=href, body_words=words))
json.dump(meta, open(os.path.join(out, 'meta.json'), 'w'), ensure_ascii=False, indent=1)
tot = sum(x['body_words'] for x in meta)
for x in meta: print(x['num'], x['body_words'], x['copyright'], '|', x['authors'][:70])
print('TOTAL body words', tot)
