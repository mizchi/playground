// Markdown tables from a bench JSON: node probes/summarize-bench.ts .pts/bench-*.json
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const b = JSON.parse(readFileSync(file, 'utf8')) as { rows: any[]; gantts: Record<string, string>; analysis: string };
const s = (ms: number) => (ms / 1000).toFixed(1);
const median = (xs: number[]) => {
  const ys = [...xs].sort((a, c) => a - c);
  const m = Math.floor(ys.length / 2);
  return ys.length % 2 ? ys[m] : (ys[m - 1] + ys[m]) / 2;
};
const group = (rows: any[], key: (r: any) => string) => {
  const g = new Map<string, any[]>();
  for (const r of rows) g.set(key(r), [...(g.get(key(r)) ?? []), r]);
  return g;
};

console.log('### learning\n\n| run | actual | estimated | lower bound |\n|---|---:|---:|---:|');
for (const r of b.rows.filter((r) => r.exp === 'learn')) console.log(`| ${r.label} | ${s(r.wallMs)}s | ${s(r.estMs)}s | ${s(r.lbMs)}s |`);

console.log('\n### strategies\n\n| strategy | actual (median) | runs | estimated | lower bound | shapes |\n|---|---:|---|---:|---:|---|');
const strat = b.rows.filter((r) => r.exp === 'strategy');
const base = median(strat.filter((r) => r.label === 'sequential').map((r) => r.wallMs));
for (const [label, rs] of group(strat, (r) => r.label)) {
  const m = median(rs.map((r) => r.wallMs));
  const sh = rs[0].search ? Object.entries(rs[0].search.shapes).map(([k, v]: any) => `${k} ${v.m}x${v.k}`).join(', ') + `; admit=${rs[0].search.admitFactor === null ? '∞' : rs[0].search.admitFactor + 'C'}` : '';
  console.log(`| ${label} | **${s(m)}s** (×${(base / m).toFixed(2)}) | ${rs.map((r) => s(r.wallMs)).join(' / ')} | ${s(median(rs.map((r) => r.estMs)))}s | ${s(rs[0].lbMs)}s | ${sh} |`);
}

console.log('\n### drivers (playwright, no CPU work)\n\n| setup | wall (median) | batches only | browser service startup | runs |\n|---|---:|---:|---:|---|');
const drv = b.rows.filter((r) => r.exp === 'driver' && !r.warmup);
for (const [label, rs] of group(drv, (r) => r.label)) {
  const bs = rs.map((r) => r.browserStartupMs).filter((x) => x !== null);
  console.log(`| ${label} | ${(median(rs.map((r) => r.wallMs)) / 1000).toFixed(2)}s | ${(median(rs.map((r) => r.batchSpanMs)) / 1000).toFixed(2)}s | ${bs.length ? (median(bs) / 1000).toFixed(2) + 's' : '-'} | ${rs.map((r) => (r.wallMs / 1000).toFixed(2)).join(' / ')} |`);
}

console.log('\n### analysis\n\n```\n' + b.analysis + '\n```');
for (const [k, g] of Object.entries(b.gantts)) console.log(`\n#### ${k}\n\n\`\`\`\n${g}\n\`\`\``);
