/**
 * Measuring fidelity. Text is read back out of each PDF with its positions,
 * grouped into lines, and every line our layout placed is looked for in the
 * other file: same page, same words. Then pages are rasterized and compared
 * pixel by pixel.
 */
import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import type { LaidReport } from './model.ts';

export interface PdfLine {
  page: number;
  text: string;
  x: number;
  baseline: number;
  width: number;
  size: number;
  /** font|size|lineHeight, on our layout's own lines. */
  key?: string;
}

async function open(path: string) {
  return getDocument({ data: new Uint8Array(fs.readFileSync(path)), verbosity: 0 } as any).promise;
}

export async function pdfLines(path: string): Promise<{ pages: number; lines: PdfLine[] }> {
  const doc = await open(path);
  const lines: PdfLine[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const height = page.view[3] - page.view[1];
    const content = await page.getTextContent();
    const items = (content.items as any[])
      .filter((i) => typeof i.str === 'string' && i.str.trim() !== '')
      .map((i) => ({ str: i.str as string, x: i.transform[4] as number, baseline: height - (i.transform[5] as number), width: i.width as number, size: Math.hypot(i.transform[2], i.transform[3]) }))
      .sort((a, b) => a.baseline - b.baseline || a.x - b.x);
    let cur: PdfLine | null = null;
    for (const it of items) {
      const gap = cur ? it.x - (cur.x + cur.width) : 0;
      if (cur && Math.abs(it.baseline - cur.baseline) < 1 && gap < Math.max(4, it.size * 0.45) && gap > -it.size) {
        cur.text += gap > it.size * 0.12 ? ` ${it.str}` : it.str;
        cur.width = it.x + it.width - cur.x;
      } else {
        if (cur) lines.push(cur);
        cur = { page: p - 1, text: it.str, x: it.x, baseline: it.baseline, width: it.width, size: it.size };
      }
    }
    if (cur) lines.push(cur);
  }
  return { pages: doc.numPages, lines };
}

const norm = (s: string) => s.replace(/\s+/g, '');

/** Our layout's own lines, as the reference. */
export function layoutLines(report: LaidReport): PdfLine[] {
  const out: PdfLine[] = [];
  report.pages.forEach((page, p) => {
    for (const box of page.boxes) if (box.kind === 'text') for (const l of box.lines) if (l.text.trim()) out.push({ page: p, text: l.text, x: l.x, baseline: l.baseline, width: l.width, size: box.style.size, key: `${box.style.font}|${box.style.size}|${box.style.lineHeight}` });
  });
  return out;
}

export interface Fidelity {
  pagesRef: number;
  pagesOut: number;
  lines: number;
  /** Share of our lines found in the output with the same words on the same page. */
  sameBreaks: number;
  dyMedian: number;
  dyP95: number;
  dyMax: number;
  /** After removing the one constant offset (median), what is left. */
  dyResidualP95: number;
  dxMedian: number;
  dxP95: number;
  dwP95: number;
  /** A few lines that were not found, to show what went wrong. */
  missing: string[];
  /** Median baseline offset by font|size|lineHeight. */
  byKey: Record<string, number>;
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

export function compare(ref: PdfLine[], out: PdfLine[], pagesRef: number, pagesOut: number): Fidelity {
  const used = new Set<number>();
  const byPage = new Map<number, number[]>();
  out.forEach((l, i) => byPage.set(l.page, [...(byPage.get(l.page) ?? []), i]));
  const dys: number[] = [];
  const dxs: number[] = [];
  const dws: number[] = [];
  const missing: string[] = [];
  const keyed = new Map<string, number[]>();
  for (const r of ref) {
    const key = norm(r.text);
    let best = -1;
    let bestD = Infinity;
    for (const i of byPage.get(r.page) ?? []) {
      if (used.has(i) || norm(out[i].text) !== key) continue;
      const d = Math.abs(out[i].baseline - r.baseline) + Math.abs(out[i].x - r.x);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > 60) {
      if (missing.length < 6) missing.push(`p${r.page + 1}: "${r.text.slice(0, 70)}"`);
      continue;
    }
    used.add(best);
    dys.push(out[best].baseline - r.baseline);
    if (r.key) keyed.set(r.key, [...(keyed.get(r.key) ?? []), out[best].baseline - r.baseline]);
    dxs.push(out[best].x - r.x);
    dws.push(out[best].width - r.width);
  }
  const med = pct(dys, 0.5);
  const abs = (xs: number[]) => xs.map(Math.abs);
  return {
    pagesRef,
    pagesOut,
    lines: ref.length,
    sameBreaks: dys.length / Math.max(1, ref.length),
    dyMedian: med,
    dyP95: pct(abs(dys), 0.95),
    dyMax: Math.max(0, ...abs(dys)),
    dyResidualP95: pct(abs(dys.map((d) => d - med)), 0.95),
    dxMedian: pct(dxs, 0.5),
    dxP95: pct(abs(dxs), 0.95),
    dwP95: pct(abs(dws), 0.95),
    missing,
    byKey: Object.fromEntries([...keyed.entries()].map(([k, v]) => [k, pct(v, 0.5)])),
  };
}

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

async function renderPage(doc: any, n: number, scale: number): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale });
  const factory = doc.canvasFactory;
  const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, canvas, viewport }).promise;
  const img = context.getImageData(0, 0, canvas.width, canvas.height);
  return { data: img.data, width: canvas.width, height: canvas.height };
}

/** Share of pixels that differ, per page, and a diff image of the worst page. */
export async function pixelDiff(refPath: string, outPath: string, diffPrefix: string, scale = 1.5): Promise<{ perPage: number[]; worst: number }> {
  const a = await open(refPath);
  const b = await open(outPath);
  const pages = Math.min(a.numPages, b.numPages);
  const perPage: number[] = [];
  let worst = -1;
  let worstImg: { png: PNG; ra: any; rb: any } | null = null;
  for (let p = 1; p <= pages; p++) {
    const ra = await renderPage(a, p, scale);
    const rb = await renderPage(b, p, scale);
    const width = Math.min(ra.width, rb.width);
    const height = Math.min(ra.height, rb.height);
    const crop = (r: typeof ra) => {
      if (r.width === width && r.height === height) return r.data;
      const outData = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) outData.set(r.data.subarray(y * r.width * 4, y * r.width * 4 + width * 4), y * width * 4);
      return outData;
    };
    const png = new PNG({ width, height });
    const differing = pixelmatch(crop(ra), crop(rb), png.data, width, height, { threshold: 0.2 });
    const share = differing / (width * height);
    perPage.push(share);
    if (share > (worst < 0 ? -1 : perPage[worst])) {
      worst = p - 1;
      worstImg = { png, ra: { ...ra, data: crop(ra), width, height }, rb: { ...rb, data: crop(rb), width, height } };
    }
  }
  if (worstImg) {
    fs.writeFileSync(`${diffPrefix}.diff.png`, PNG.sync.write(worstImg.png));
    const toPng = (r: any) => {
      const png = new PNG({ width: r.width, height: r.height });
      png.data.set(r.data);
      return PNG.sync.write(png);
    };
    fs.writeFileSync(`${diffPrefix}.ref.png`, toPng(worstImg.ra));
    fs.writeFileSync(`${diffPrefix}.out.png`, toPng(worstImg.rb));
  }
  return { perPage, worst };
}
