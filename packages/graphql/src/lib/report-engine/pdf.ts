/**
 * The PDF writer: every box drawn where the layout put it, every line placed at
 * its baseline, fonts embedded and subset. It never breaks or moves text. Node only.
 */
import PDFDocument from 'pdfkit';
import type { LaidReport } from './model';
import { FEATURES, type FontFiles } from './typesetter';

export async function writePdf(report: LaidReport, fonts: FontFiles, info: { title: string; subject?: string } = { title: report.code }): Promise<Uint8Array> {
  // No default font: pdfkit would load its built-in Helvetica from its package
  // folder, which a Cloudflare Worker does not have. Every line names its own font.
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, font: null as unknown as string, info: { Title: info.title, Subject: info.subject ?? '', Creator: 'Tapestry report builder' } });
  doc.registerFont('regular', Buffer.from(fonts.regular));
  doc.registerFont('bold', Buffer.from(fonts.bold));
  doc.registerFont('italic', Buffer.from(fonts.italic ?? fonts.regular));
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
      doc.font(box.style.font).fontSize(box.style.size).fillColor(`#${box.style.color}`);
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
