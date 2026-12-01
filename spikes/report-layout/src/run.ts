/**
 * npm run spike [-- build|office|chromium|measure ...]   (default: all, in order)
 *
 * build     lay out each sample report; write our PDF, PowerPoint or Word (ours and theirs), preview HTML
 * office    open each .pptx/.docx in PowerPoint or Word and save it as PDF
 * chromium  print the preview HTML (our layout) and the flow HTML (Chromium's own layout) to PDF
 * measure   compare every PDF with our layout, by line and by pixel; write out/results.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { allReports } from './reports.ts';
import { previewHtml, previewSvgHtml, writeDocx, writePdf, writePptx, type Calibration } from './writers.ts';
import { flowHtml } from './flow-html.ts';
import { compare, layoutLines, pdfLines, pixelDiff, type Fidelity } from './measure.ts';
import { metrics } from './text.ts';
import type { LaidReport } from './model.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', 'out');
const CHROME = 'C:/Users/billm/AppData/Local/ms-playwright/chromium-1217/chrome-win64/chrome.exe';

const stages = process.argv.slice(2);
const want = (s: string) => stages.length === 0 || stages.includes(s);
fs.mkdirSync(OUT, { recursive: true });
const out = (f: string) => path.join(OUT, f);

const reports = allReports();

/**
 * Calibration (CALIBRATE=1 on measure writes it; build reads it): each application's
 * baseline offset by font|size|lineHeight, measured from its own PDFs.
 */
type Kind = 'pptx' | 'docx' | 'preview';
const CAL_FILE = out('calibration.json');
const calibration: Record<Kind, Calibration> = fs.existsSync(CAL_FILE) && process.env.NO_CAL !== '1' ? JSON.parse(fs.readFileSync(CAL_FILE, 'utf8')) : { pptx: {}, docx: {}, preview: {} };
const runLabel = process.env.RUN_LABEL ?? 'run';

/** Preview calibration: CSS puts the baseline (ascent - descent) / 2 below the top of a zero-height line. */
const previewAscent = Number(process.env.PREVIEW_ASCENT_SCALE ?? '1');
const ascentFor = (box: { style: { font: any; size: number } }) => {
  const m = metrics(box.style.font, box.style.size);
  return ((m.ascent - m.descent) / 2) * previewAscent;
};

if (want('build')) {
  for (const r of reports) {
    const rep = r.report;
    const t0 = performance.now();
    fs.writeFileSync(out(`${rep.code}.layout.json`), JSON.stringify(rep));
    await writePdf(rep, out(`${rep.code}.ours.pdf`));
    if (rep.canvas === 'deck') {
      await writePptx(rep, out(`${rep.code}.ours.pptx`), 'ours', calibration.pptx);
      await writePptx(rep, out(`${rep.code}.theirs.pptx`), 'theirs', calibration.pptx);
    } else {
      await writeDocx(rep, out(`${rep.code}.ours.docx`), 'ours', calibration.docx);
      await writeDocx(rep, out(`${rep.code}.theirs.docx`), 'theirs', calibration.docx);
      fs.writeFileSync(out(`${rep.code}.flow.html`), flowHtml(r.spec!));
    }
    fs.writeFileSync(out(`${rep.code}.preview.html`), previewHtml(rep, ascentFor, calibration.preview));
    fs.writeFileSync(out(`${rep.code}.svg.html`), previewSvgHtml(rep));
    console.log(`${rep.code}: ${rep.pages.length} ${rep.canvas === 'deck' ? 'slides' : 'pages'}, events ${JSON.stringify(r.events)}, ${(performance.now() - t0).toFixed(0)} ms to write`);
  }
}

if (want('office')) {
  const script = path.join(HERE, 'office-export.ps1');
  console.log(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Dir', OUT], { encoding: 'utf8', timeout: 300000 }));
}

if (want('chromium')) {
  const browser = await chromium.launch({ executablePath: CHROME });
  const page = await browser.newPage();
  for (const r of reports) {
    const code = r.report.code;
    for (const kind of r.report.canvas === 'deck' ? ['preview', 'svg'] : ['preview', 'svg', 'flow']) {
      await page.goto(pathToFileURL(out(`${code}.${kind}.html`)).href);
      await page.evaluate(() => (document as any).fonts.ready);
      await page.pdf({ path: out(`${code}.${kind}.pdf`), preferCSSPageSize: true, printBackground: true });
    }
    console.log(`chromium: ${code}`);
  }
  await browser.close();
}

if (want('measure')) {
  const rows: Array<{ report: string; output: string; f: Fidelity; pixels?: { mean: number; max: number } }> = [];
  const measured: Record<Kind, Map<string, number[]>> = { pptx: new Map(), docx: new Map(), preview: new Map() };
  for (const r of reports) {
    const rep: LaidReport = r.report;
    const ref = layoutLines(rep);
    const candidates = [
      ['Our PDF (pdfkit)', `${rep.code}.ours.pdf`],
      ['Preview in Chromium, HTML (our layout)', `${rep.code}.preview.pdf`],
      ['Preview in Chromium, SVG text (our layout)', `${rep.code}.svg.pdf`],
      ...(rep.canvas === 'deck'
        ? [
            ['PowerPoint, our line breaks', `${rep.code}.ours.pptx.pdf`],
            ['PowerPoint, its own wrapping', `${rep.code}.theirs.pptx.pdf`],
          ]
        : [
            ['Word fixed, our line breaks', `${rep.code}.ours.docx.pdf`],
            ['Word fixed, its own wrapping', `${rep.code}.theirs.docx.pdf`],
            ['Chromium laying out itself', `${rep.code}.flow.pdf`],
          ]),
    ];
    for (const [label, file] of candidates) {
      if (!fs.existsSync(out(file))) {
        console.log(`skip ${file}: not produced`);
        continue;
      }
      const got = await pdfLines(out(file));
      const f = compare(ref, got.lines, rep.pages.length, got.pages);
      let pixels;
      if (!file.endsWith('.ours.pdf')) {
        const d = await pixelDiff(out(`${rep.code}.ours.pdf`), out(file), out(file.replace(/\.pdf$/, '')));
        pixels = { mean: d.perPage.reduce((s, x) => s + x, 0) / Math.max(1, d.perPage.length), max: Math.max(0, ...d.perPage) };
      }
      rows.push({ report: rep.code, output: label, f, pixels });
      const kind: Kind | null = file.endsWith('.ours.pptx.pdf') ? 'pptx' : file.endsWith('.ours.docx.pdf') ? 'docx' : file.endsWith('.preview.pdf') ? 'preview' : null;
      if (kind) for (const [k, v] of Object.entries(f.byKey)) measured[kind].set(k, [...(measured[kind].get(k) ?? []), v]);
      console.log(`${rep.code} | ${label}: pages ${f.pagesOut}/${f.pagesRef}, same breaks ${(f.sameBreaks * 100).toFixed(1)}%, dy median ${f.dyMedian.toFixed(2)} p95 ${f.dyP95.toFixed(2)} residual p95 ${f.dyResidualP95.toFixed(2)}, dx p95 ${f.dxP95.toFixed(2)}, dw p95 ${f.dwP95.toFixed(2)}${pixels ? `, pixels differing mean ${(pixels.mean * 100).toFixed(2)}% max ${(pixels.max * 100).toFixed(2)}%` : ''}`);
      if (f.missing.length && f.sameBreaks < 1) console.log(`   not found: ${f.missing.join(' | ')}`);
    }
  }
  const fmt = (n: number) => n.toFixed(2);
  const md = [
    '| Report | Output | Pages (out / ours) | Lines broken the same | Baseline offset, median (pt) | Baseline p95 (pt) | Left to fix after one offset, p95 (pt) | Start x p95 (pt) | Line width p95 (pt) | Pixels differing, mean / worst page |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map(
      ({ report, output, f, pixels }) =>
        `| ${report} | ${output} | ${f.pagesOut} / ${f.pagesRef} | ${(f.sameBreaks * 100).toFixed(1)}% | ${fmt(f.dyMedian)} | ${fmt(f.dyP95)} | ${fmt(f.dyResidualP95)} | ${fmt(f.dxP95)} | ${fmt(f.dwP95)} | ${pixels ? `${(pixels.mean * 100).toFixed(2)}% / ${(pixels.max * 100).toFixed(2)}%` : 'reference'} |`,
    ),
  ].join('\n');
  fs.writeFileSync(out(`results.${runLabel}.md`), md + '\n');
  fs.writeFileSync(out(`results.${runLabel}.json`), JSON.stringify(rows, null, 2));
  console.log(`\nwrote ${out(`results.${runLabel}.md`)}`);
  if (process.env.CALIBRATE === '1') {
    const next = structuredClone(calibration);
    for (const kind of Object.keys(measured) as Kind[])
      for (const [k, v] of measured[kind]) next[kind][k] = (next[kind][k] ?? 0) + v.reduce((a, b) => a + b, 0) / v.length;
    fs.writeFileSync(CAL_FILE, JSON.stringify(next, null, 2));
    console.log(`wrote ${CAL_FILE}`);
  }
}
