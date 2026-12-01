/**
 * Writers. Each draws the laid-out report as given. "ours" mode hands the
 * application our line breaks (and turns its own wrapping off); "theirs" mode
 * hands it the unbroken text and lets it wrap, to measure whether it would
 * have broken the lines where we did.
 */
import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import {
  AlignmentType,
  Document,
  FrameAnchorType,
  HeightRule,
  LineRuleType,
  Packer,
  Paragraph,
  SectionType,
  ShadingType,
  TextRun,
} from 'docx';
import type { LaidReport, TextBox } from './model.ts';
import { FEATURES, FONT_FAMILY, FONT_FILES } from './text.ts';

export type BreakMode = 'ours' | 'theirs';

/** Points to move a text box up so the application's baseline lands on ours, by `font|size|lineHeight`. */
export type Calibration = Record<string, number>;
export const styleKey = (st: { font: string; size: number; lineHeight: number }) => `${st.font}|${st.size}|${st.lineHeight}`;
const shiftFor = (cal: Calibration | undefined, box: TextBox) => cal?.[styleKey(box.style)] ?? 0;

// ---------------------------------------------------------------------------
// PDF: the reference
// ---------------------------------------------------------------------------

export async function writePdf(report: LaidReport, path: string): Promise<void> {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: report.code } });
  for (const [key, file] of Object.entries(FONT_FILES)) doc.registerFont(key, file);
  const out = fs.createWriteStream(path);
  doc.pipe(out);
  for (const page of report.pages) {
    doc.addPage({ size: [page.width, page.height], margin: 0 });
    for (const box of page.boxes) {
      if (box.kind === 'rect') {
        doc.rect(box.x, box.y, box.w, box.h).fill(`#${box.fill}`);
        continue;
      }
      doc.font(box.style.font).fontSize(box.style.size).fillColor(`#${box.style.color}`);
      for (const line of box.lines) {
        if (!line.text) continue;
        doc.text(line.text, line.x, line.baseline, { lineBreak: false, baseline: 'alphabetic', features: FEATURES as any });
      }
    }
  }
  doc.end();
  await new Promise<void>((resolve, reject) => {
    out.on('finish', () => resolve());
    out.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// PowerPoint
// ---------------------------------------------------------------------------

const IN = (pt: number) => pt / 72;
const PPT_ALIGN = { left: 'left', right: 'right', center: 'center' } as const;

export async function writePptx(report: LaidReport, path: string, mode: BreakMode, cal?: Calibration): Promise<void> {
  const pptx = new PptxGenJS();
  const first = report.pages[0];
  pptx.defineLayout({ name: 'REPORT', width: IN(first.width), height: IN(first.height) });
  pptx.layout = 'REPORT';
  for (const page of report.pages) {
    const slide = pptx.addSlide();
    for (const box of page.boxes) {
      if (box.kind === 'rect') {
        slide.addShape('rect' as any, { x: IN(box.x), y: IN(box.y), w: IN(box.w), h: IN(Math.max(box.h, 0.25)), fill: { color: box.fill }, line: { type: 'none' } as any });
        continue;
      }
      if (!box.lines.some((l) => l.text)) continue;
      const opts: any = {
        x: IN(box.x),
        y: IN(box.y - shiftFor(cal, box)),
        w: IN(box.w),
        h: IN(Math.max(box.h, box.style.lineHeight)),
        margin: 0,
        fontFace: FONT_FAMILY,
        fontSize: box.style.size,
        bold: box.style.font === 'bold',
        italic: box.style.font === 'italic',
        color: box.style.color,
        align: PPT_ALIGN[box.style.align],
        valign: 'top',
        lineSpacing: box.style.lineHeight,
        paraSpaceBefore: 0,
        paraSpaceAfter: 0,
        fit: 'none',
        wrap: mode === 'theirs',
      };
      if (mode === 'ours') {
        const runs = box.lines.map((l, i) => ({ text: l.text, options: { breakLine: i < box.lines.length - 1 } }));
        slide.addText(runs as any, opts);
      } else {
        slide.addText(box.source, opts);
      }
    }
  }
  // pptxgenjs writes kern="1200" (kern text of 12pt and up) into the defaults; Word, Chromium and our measurement do not kern.
  const zip = await JSZip.loadAsync((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/(presentation|slideMasters\/.*|slideLayouts\/.*)\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name)!.async('string')).replace(/kern="\d+"/g, 'kern="0"'));
  }
  fs.writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// ---------------------------------------------------------------------------
// Word: fixed layout, every box an absolutely positioned frame
// ---------------------------------------------------------------------------

const TW = (pt: number) => Math.round(pt * 20);
const WORD_ALIGN = { left: AlignmentType.LEFT, right: AlignmentType.RIGHT, center: AlignmentType.CENTER } as const;

function wordText(box: TextBox, mode: BreakMode, cal?: Calibration): Paragraph {
  const slack = mode === 'ours' ? 2 : 0; // a little extra width so Word never re-wraps our lines
  const slackLeft = box.style.align === 'right' ? slack : box.style.align === 'center' ? slack / 2 : 0;
  const runStyle = {
    font: FONT_FAMILY,
    size: Math.round(box.style.size * 2),
    bold: box.style.font === 'bold',
    italics: box.style.font === 'italic',
    color: box.style.color,
  };
  const children =
    mode === 'ours'
      ? box.lines.map((l, i) => new TextRun({ ...runStyle, text: l.text, break: i > 0 ? 1 : 0 }))
      : [new TextRun({ ...runStyle, text: box.source })];
  return new Paragraph({
    frame: {
      type: 'absolute',
      position: { x: TW(box.x - slackLeft), y: TW(box.y - shiftFor(cal, box)) },
      width: TW(box.w + slack),
      height: TW(Math.max(box.h, box.style.lineHeight)),
      rule: HeightRule.EXACT,
      anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
    } as any,
    alignment: WORD_ALIGN[box.style.align],
    spacing: { line: TW(box.style.lineHeight), lineRule: LineRuleType.EXACT, before: 0, after: 0 },
    children,
  });
}

export async function writeDocx(report: LaidReport, path: string, mode: BreakMode, cal?: Calibration): Promise<void> {
  const sections = report.pages.map((page) => ({
    properties: {
      type: SectionType.NEXT_PAGE,
      page: {
        size: { width: TW(page.width), height: TW(page.height) },
        margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 },
      },
    },
    children: page.boxes.map((box) => {
      if (box.kind === 'text') return wordText(box, mode, cal);
      return new Paragraph({
        frame: {
          type: 'absolute',
          position: { x: TW(box.x), y: TW(box.y) },
          width: TW(box.w),
          height: Math.max(TW(box.h), 1),
          rule: HeightRule.EXACT,
          anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
        } as any,
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: box.fill },
        spacing: { line: Math.max(TW(box.h), 1), lineRule: LineRuleType.EXACT, before: 0, after: 0 },
        children: [new TextRun({ text: '', size: 2 })],
      });
    }),
  }));
  const doc = new Document({ sections, compatibility: { version: 15 } as any });
  fs.writeFileSync(path, await Packer.toBuffer(doc));
}

// ---------------------------------------------------------------------------
// HTML preview: our layout drawn by the browser, the way the preview would be
// ---------------------------------------------------------------------------

export function previewHtml(report: LaidReport, ascentFor: (box: TextBox) => number, cal?: Calibration): string {
  const pages = report.pages
    .map((page) => {
      const boxes = page.boxes
        .map((box) => {
          if (box.kind === 'rect') return `<div style="position:absolute;left:${box.x}pt;top:${box.y}pt;width:${box.w}pt;height:${box.h}pt;background:#${box.fill}"></div>`;
          const font = `font-weight:${box.style.font === 'bold' ? 700 : 400};font-style:${box.style.font === 'italic' ? 'italic' : 'normal'};font-size:${box.style.size}pt;color:#${box.style.color}`;
          return box.lines
            .filter((l) => l.text)
            .map((l) => {
              // line-height:0 makes the line box collapse onto the baseline; the span's top is then baseline - ascent.
              const top = l.baseline - ascentFor(box) - shiftFor(cal, box);
              const bind = box.bind ? ` data-attr="${box.bind}"` : '';
              return `<div class="l"${bind} style="left:${l.x.toFixed(3)}pt;top:${top.toFixed(3)}pt;${font}">${escapeHtml(l.text)}</div>`;
            })
            .join('');
        })
        .join('');
      return `<section class="page" style="width:${page.width}pt;height:${page.height}pt">${boxes}</section>`;
    })
    .join('');
  const first = report.pages[0];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${first.width}pt ${first.height}pt; margin: 0 }
html,body { margin:0; padding:0 }
.page { position:relative; overflow:hidden; break-after:page }
.l { position:absolute; white-space:pre; font-family:'${FONT_FAMILY}'; line-height:0; font-kerning:none; font-variant-ligatures:none; font-feature-settings:"kern" 0,"liga" 0,"calt" 0 }
</style></head><body>${pages}</body></html>`;
}

export function previewSvgHtml(report: LaidReport): string {
  const pages = report.pages
    .map((page) => {
      const items = page.boxes
        .map((box) => {
          if (box.kind === 'rect') return `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" fill="#${box.fill}"/>`;
          const font = `font-weight:${box.style.font === 'bold' ? 700 : 400};font-style:${box.style.font === 'italic' ? 'italic' : 'normal'};font-size:${box.style.size}px;fill:#${box.style.color}`;
          const bind = box.bind ? ` data-attr="${box.bind}"` : '';
          return box.lines
            .filter((l) => l.text)
            .map((l) => `<text x="${l.x.toFixed(3)}" y="${l.baseline.toFixed(3)}" style="${font}"${bind}>${escapeHtml(l.text)}</text>`)
            .join('');
        })
        .join('');
      // One SVG unit is one point: the viewBox is the page in points, drawn at the page's size in points.
      return `<svg class="page" xmlns="http://www.w3.org/2000/svg" width="${page.width}pt" height="${page.height}pt" viewBox="0 0 ${page.width} ${page.height}">${items}</svg>`;
    })
    .join('');
  const first = report.pages[0];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: ${first.width}pt ${first.height}pt; margin: 0 }
html,body { margin:0; padding:0 }
.page { display:block; break-after:page }
text { font-family:'${FONT_FAMILY}'; white-space:pre; font-kerning:none; font-variant-ligatures:none; font-feature-settings:"kern" 0,"liga" 0,"calt" 0; text-rendering:geometricPrecision }
</style></head><body>${pages}</body></html>`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
