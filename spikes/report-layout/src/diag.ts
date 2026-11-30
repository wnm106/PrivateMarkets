// npx tsx src/diag.ts <code> <pdf>: baseline and width differences by font size, worst width lines.
import fs from 'node:fs';
import { layoutLines, pdfLines } from './measure.ts';
const [code, file] = process.argv.slice(2);
const rep = JSON.parse(fs.readFileSync(`out/${code}.layout.json`, 'utf8'));
const ref = layoutLines(rep);
const got = (await pdfLines(`out/${file}`)).lines;
const norm = (s: string) => s.replace(/\s+/g, '');
const by = new Map<number, { dy: number[]; dw: number[] }>();
const worst: Array<[number, string, number]> = [];
const used = new Set<number>();
for (const r of ref) {
  let best = -1, bd = Infinity;
  got.forEach((g, i) => { if (!used.has(i) && g.page === r.page && norm(g.text) === norm(r.text)) { const d = Math.abs(g.baseline - r.baseline) + Math.abs(g.x - r.x); if (d < bd) { bd = d; best = i; } } });
  if (best < 0 || bd > 60) continue;
  used.add(best);
  const g = got[best];
  const e = by.get(r.size) ?? { dy: [], dw: [] }; by.set(r.size, e);
  e.dy.push(g.baseline - r.baseline); e.dw.push(g.width - r.width);
  worst.push([g.width - r.width, r.text.slice(0, 50), r.size]);
}
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
for (const [size, e] of [...by.entries()].sort((a, b) => a[0] - b[0])) console.log(`size ${size}: n=${e.dy.length} dy median ${med(e.dy).toFixed(2)} min ${Math.min(...e.dy).toFixed(2)} max ${Math.max(...e.dy).toFixed(2)} | dw median ${med(e.dw).toFixed(2)} max ${Math.max(...e.dw.map(Math.abs)).toFixed(2)}`);
worst.sort((a, b) => Math.abs(b[0]) - Math.abs(a[0]));
console.log(worst.slice(0, 6).map((w) => `${w[0].toFixed(2)}pt @${w[2]}: ${w[1]}`).join('\n'));
