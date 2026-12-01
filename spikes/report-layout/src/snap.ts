// npx tsx src/snap.ts <pdf> <page> <png>: render one page to a PNG to look at.
import fs from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PNG } from 'pngjs';
const [file, n, png] = process.argv.slice(2);
const doc: any = await getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 } as any).promise;
const page = await doc.getPage(Number(n));
const viewport = page.getViewport({ scale: 1.4 });
const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
await page.render({ canvasContext: context, canvas, viewport }).promise;
const img = context.getImageData(0, 0, canvas.width, canvas.height);
const out = new PNG({ width: canvas.width, height: canvas.height }); out.data.set(img.data);
fs.writeFileSync(png, PNG.sync.write(out));
console.log(`${doc.numPages} pages; wrote ${png}`);
