/**
 * The PDF writer: every box drawn where the layout put it, every line placed at
 * its baseline, fonts embedded and subset. It never breaks or moves text. Node only.
 */
import PDFDocument from 'pdfkit';
import type { LaidReport } from './model';
import { FEATURES, fontId, type FontFiles } from './typesetter';

/** `fonts`: the families the layout measured with, the house family first (TypeSetter.families). */
export async function writePdf(report: LaidReport, fonts: FontFiles | FontFiles[], info: { title: string; subject?: string } = { title: report.code }): Promise<Uint8Array> {
  const families = Array.isArray(fonts) ? fonts : [fonts];
  const house = families[0].family;
  // No default font: pdfkit would load its built-in Helvetica from its package
  // folder, which a Cloudflare Worker does not have. Every line names its own font.
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, font: null as unknown as string, info: { Title: info.title, Subject: info.subject ?? '', Creator: 'Tapestrai report builder' } });
  for (const f of families) {
    doc.registerFont(fontId(f.family, 'regular'), Buffer.from(f.regular));
    doc.registerFont(fontId(f.family, 'bold'), Buffer.from(f.bold));
    doc.registerFont(fontId(f.family, 'italic'), Buffer.from(f.italic ?? f.regular));
  }
  const known = new Set(families.map((f) => f.family));
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on('end', () => resolve());
    doc.on('error', reject);
  });
  for (const page of report.pages) {
    doc.addPage({ size: [page.width, page.height], margin: 0 });
    for (const box of page.boxes) {
      if (box.kind === 'rect') {
        doc.rect(box.x, box.y, box.w, box.h).fill(`#${box.fill}`);
        continue;
      }
      if (box.kind === 'path') {
        if (box.points.length < 2) continue;
        doc.save();
        doc.moveTo(box.points[0][0], box.points[0][1]);
        for (const [x, y] of box.points.slice(1)) doc.lineTo(x, y);
        doc.lineWidth(box.width).lineJoin('round').lineCap('round');
        if (box.dash) doc.dash(box.dash, { space: box.dash });
        doc.stroke(`#${box.stroke}`);
        doc.restore();
        continue;
      }
      const family = box.style.family && known.has(box.style.family) ? box.style.family : house;
      doc.font(fontId(family, box.style.font)).fontSize(box.style.size).fillColor(`#${box.style.color}`);
      for (const line of box.lines) {
        if (!line.text) continue;
        doc.text(line.text, line.x, line.baseline, { lineBreak: false, baseline: 'alphabetic', features: FEATURES as any });
      }
    }
  }
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}
