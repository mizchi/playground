// Writes ERRORS.md from the declarations in spec/findings.ts, or checks that it
// is up to date. Usage: node tools/codes.ts --write | --check

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FINDINGS } from '../spec/findings.ts';

const path = join(import.meta.dirname, '..', 'ERRORS.md');
const PHASES = { syntax: '構文', names: '名前', types: '型', compiler: 'compiler だけが検査するもの' };

function page(): string {
  const out = [
    '# Tiny のエラーコード',
    '',
    '*`node tools/codes.ts --write` が `spec/findings.ts` の宣言から作る。`npm run check` は食い違うと失敗するので、手で編集しない。*',
    '',
    'エラーは型付きのデータで、コードは一意で、改名しない。テストとツールは文言ではなくコードで照合する。',
    '`node bin/tiny.ts check --json` はコードとフィールドを JSON で出し、テキストの表示はその描画にすぎない。',
    '表示では直し方 (advice) を先に、見つけたこと (says) を後に出す。`‹…›` はフィールドの値が入る所。',
    '',
  ];
  for (const [phase, title] of Object.entries(PHASES)) {
    out.push(`## ${title}`, '', '| コード | 見つけたこと | フィールド | 表示 |', '|---|---|---|---|');
    for (const [code, d] of Object.entries(FINDINGS)) {
      if (d.phase !== phase) continue;
      const fields = Object.fromEntries(Object.keys(d.fields).map((k) => [k, `‹${k}›`]));
      const named = Object.entries(d.fields).map(([k, v]) => `\`${k}\`: ${v}`).join('; ') || '—';
      const shown = `${d.advice(fields)} (${d.says(fields)})`.replaceAll('|', '\\|');
      out.push(`| \`${code}\` | ${d.means} | ${named} | ${shown} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

const mode = process.argv[2];
if (mode === '--write') {
  writeFileSync(path, page());
} else if (mode === '--check') {
  let now = '';
  try { now = readFileSync(path, 'utf8'); } catch { /* missing */ }
  if (now !== page()) {
    console.log('ERRORS.md is out of date: run node tools/codes.ts --write');
    process.exit(1);
  }
} else {
  console.log('usage: node tools/codes.ts --write | --check');
  process.exit(2);
}
