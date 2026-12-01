/**
 * Run the example reports from the bound data:
 *  1. lay out every subject with its template;
 *  2. calibrate: print one line in every text style the reports use through
 *     Word and PowerPoint, measure where each application puts the baseline,
 *     and keep the offsets (what a theme would store);
 *  3. write each subject's PDF, and its PowerPoint (decks) or Word (documents),
 *     plus the preview data (layout and bindings) the viewer reads;
 *  4. open every Office file in Office, save it as PDF, and measure it against ours.
 *
 *   npx tsx src/examples/render.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PDFDocument } from 'pdf-lib';
import { layoutDeck, layoutDocument, SLIDE_H, SLIDE_W, text } from '../layout.ts';
import type { LaidReport, TextStyle } from '../model.ts';
import { styleKey, writeDocx, writePdf, writePptx, type Calibration } from '../writers.ts';
import { compare, layoutLines, pdfLines, pixelDiff } from '../measure.ts';
import { DATA_DIR, type BoundSubject } from './extract.ts';
import { icDeck } from './ic-deck.ts';
import { investorReport } from './investor.ts';
import { positionsReport } from './positions.ts';
import type { Binding } from './bindings.ts';

const ROOT = path.resolve(import.meta.dirname, '../../out/examples');
const FILES = path.join(ROOT, 'files');
const CAL = path.join(ROOT, 'calibration');
const VIEW = path.join(ROOT, 'viewer', 'data');
for (const d of [FILES, CAL, VIEW]) fs.mkdirSync(d, { recursive: true });
const OFFICE = path.resolve(import.meta.dirname, '../office-export.ps1');
const office = (dir: string) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OFFICE, '-Dir', dir], { encoding: 'utf8', timeout: 900000 });

const TEMPLATES: Record<string, { name: string; domain: string; canvas: 'deck' | 'document' }> = {
  'ic-deck': { name: 'Investment Committee review', domain: 'DEAL', canvas: 'deck' },
  investor: { name: 'Report to investors', domain: 'FUND', canvas: 'document' },
  positions: { name: 'Schedule of investments', domain: 'FUND', canvas: 'document' },
};

interface Run {
  template: string;
  bound: BoundSubject;
  report: LaidReport;
  bindings: Record<string, Binding>;
  events: Record<string, number>;
  ms: number;
}

// 1. Lay out --------------------------------------------------------------------
const runs: Run[] = [];
for (const file of fs.readdirSync(DATA_DIR).filter((f) => f.endsWith('.json')).sort()) {
  const bound: BoundSubject = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
  const t0 = performance.now();
  let report: LaidReport;
  let bindings: Record<string, Binding>;
  let events: Record<string, number>;
  if (bound.template === 'ic-deck') {
    const out = icDeck(bound);
    const laid = layoutDeck(`ic-deck-${bound.subject.code}`, out.slides);
    ({ report } = laid);
    events = laid.events;
    bindings = out.bindings;
  } else {
    const out = bound.template === 'investor' ? investorReport(bound) : positionsReport(bound);
    const laid = layoutDocument(out.spec);
    ({ report } = laid);
    events = laid.events as any;
    bindings = out.bindings;
  }
  runs.push({ template: bound.template, bound, report, bindings, events, ms: performance.now() - t0 });
}
console.log(`laid out ${runs.length} reports`);

// 2. Calibrate every text style the reports use --------------------------------
const styles = { deck: new Map<string, TextStyle>(), document: new Map<string, TextStyle>() };
for (const r of runs) for (const p of r.report.pages) for (const bx of p.boxes) if (bx.kind === 'text') styles[r.report.canvas].set(styleKey(bx.style), { ...bx.style, align: 'left', color: '1B2430' });
const sheet = (canvas: 'deck' | 'document'): LaidReport => {
  const [w, h] = canvas === 'deck' ? [SLIDE_W, SLIDE_H] : [612, 792];
  const pages: LaidReport['pages'] = [];
  let page = { width: w, height: h, boxes: [] as any[] };
  let y = 40;
  for (const st of styles[canvas].values()) {
    if (y + st.lineHeight * 2 > h - 40) {
      pages.push(page);
      page = { width: w, height: h, boxes: [] };
      y = 40;
    }
    page.boxes.push(text(`Calibration ${styleKey(st)} Hxgjy 0123456789`, st, 40, y, w - 80));
    page.boxes.push(text(`Second line ${styleKey(st)}\nkeeps the spacing`, st, 40 + (w - 80) / 2, y, (w - 80) / 2));
    y += st.lineHeight * 2 + 10;
  }
  pages.push(page);
  return { code: `calibration-${canvas}`, canvas, pages };
};
const calibration: { pptx: Calibration; docx: Calibration } = { pptx: {}, docx: {} };
{
  const deckSheet = sheet('deck');
  const docSheet = sheet('document');
  for (const f of fs.readdirSync(CAL)) fs.rmSync(path.join(CAL, f));
  await writePptx(deckSheet, path.join(CAL, 'sheet.pptx'), 'ours');
  await writeDocx(docSheet, path.join(CAL, 'sheet.docx'), 'ours');
  console.log(office(CAL).trim());
  for (const [kind, rep, file] of [['pptx', deckSheet, 'sheet.pptx.pdf'], ['docx', docSheet, 'sheet.docx.pdf']] as const) {
    const got = await pdfLines(path.join(CAL, file));
    const f = compare(layoutLines(rep), got.lines, rep.pages.length, got.pages);
    calibration[kind] = f.byKey;
    console.log(`calibrated ${Object.keys(f.byKey).length} ${kind} styles; lines found ${(f.sameBreaks * 100).toFixed(0)}%`);
  }
  fs.writeFileSync(path.join(ROOT, 'calibration.json'), JSON.stringify(calibration, null, 2));
}

// 3. Write the files and the preview data --------------------------------------
for (const f of fs.readdirSync(FILES)) fs.rmSync(path.join(FILES, f));
const catalog: any[] = [];
for (const r of runs) {
  const code = r.report.code;
  const t0 = performance.now();
  await writePdf(r.report, path.join(FILES, `${code}.pdf`));
  if (r.report.canvas === 'deck') await writePptx(r.report, path.join(FILES, `${code}.pptx`), 'ours', calibration.pptx);
  else await writeDocx(r.report, path.join(FILES, `${code}.docx`), 'ours', calibration.docx);
  const writeMs = performance.now() - t0;
  const values = Object.values(r.bindings);
  const na = r.report.pages.reduce((s, p) => s + p.boxes.filter((bx) => bx.kind === 'text' && bx.source === 'n/a').length, 0);
  fs.writeFileSync(
    path.join(VIEW, `${code}.json`),
    JSON.stringify({ code, template: r.template, templateName: TEMPLATES[r.template].name, domain: TEMPLATES[r.template].domain, subject: r.bound.subject, dates: r.bound.dates, readAs: r.bound.readAs, report: r.report, bindings: r.bindings, events: r.events }),
  );
  catalog.push({
    code, template: r.template, templateName: TEMPLATES[r.template].name, domain: TEMPLATES[r.template].domain, subject: r.bound.subject,
    pages: r.report.pages.length, canvas: r.report.canvas, bindings: values.length, derived: values.filter((v) => v.kind === 'derived').length,
    notAvailable: na, events: r.events, layoutMs: Math.round(r.ms), writeMs: Math.round(writeMs),
  });
  console.log(`${code}: ${r.report.pages.length} ${r.report.canvas === 'deck' ? 'slides' : 'pages'}, ${values.length} bound values, ${na} not available, layout ${r.ms.toFixed(0)} ms, write ${writeMs.toFixed(0)} ms, events ${JSON.stringify(r.events)}`);
}
fs.writeFileSync(path.join(VIEW, 'catalog.json'), JSON.stringify(catalog, null, 2));

// The population run as one book: every deal's deck in one PDF.
{
  const book = await PDFDocument.create();
  for (const r of runs.filter((x) => x.template === 'ic-deck')) {
    const src = await PDFDocument.load(fs.readFileSync(path.join(FILES, `${r.report.code}.pdf`)));
    for (const p of await book.copyPages(src, src.getPageIndices())) book.addPage(p);
  }
  fs.writeFileSync(path.join(FILES, 'ic-deck-book.pdf'), await book.save());
  console.log(`book: ${book.getPageCount()} slides`);
}

// 4. Through Office, and measured against ours ---------------------------------
console.log(office(FILES).trim().split('\n').length, 'files exported by Office');
const rows: string[] = [];
for (const r of runs) {
  const code = r.report.code;
  const ext = r.report.canvas === 'deck' ? 'pptx' : 'docx';
  const got = await pdfLines(path.join(FILES, `${code}.${ext}.pdf`));
  const f = compare(layoutLines(r.report), got.lines, r.report.pages.length, got.pages);
  const px = await pixelDiff(path.join(FILES, `${code}.pdf`), path.join(FILES, `${code}.${ext}.pdf`), path.join(ROOT, 'calibration', `diff-${code}`));
  const worst = Math.max(0, ...px.perPage);
  rows.push(`| ${code} | ${ext === 'pptx' ? 'PowerPoint' : 'Word'} | ${f.pagesOut} / ${f.pagesRef} | ${(f.sameBreaks * 100).toFixed(1)}% | ${f.dyP95.toFixed(2)} | ${f.dxP95.toFixed(2)} | ${(worst * 100).toFixed(2)}% |`);
  console.log(rows[rows.length - 1], f.missing.length ? `missing: ${f.missing.slice(0, 2).join(' | ')}` : '');
}
fs.writeFileSync(
  path.join(ROOT, 'fidelity.md'),
  ['| Report | Office | Pages (Office / ours) | Lines where ours were | Baseline p95 (pt) | Start p95 (pt) | Pixels differing, worst page |', '|---|---|---|---|---|---|---|', ...rows].join('\n') + '\n',
);
console.log('done');
