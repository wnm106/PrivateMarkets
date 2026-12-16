import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as XLSX from 'xlsx';
import { describe, expect, it } from 'vitest';
import { createAttachmentReader, LIMITS, sheetsAsText, sniff, type AttachmentFile } from './attachments';
import { ToolOutput } from './tool-output';

const FOLDER = 'client-a/req-1/';
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

async function pdf(text: string | null, pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage([400, 400]);
    if (text) text.match(/.{1,48}(\s|$)/g)?.forEach((line, row) => page.drawText(line.trim(), { x: 20, y: 380 - row * 16, size: 11, font }));
  }
  return doc.save();
}

function workbook(sheets: Record<string, unknown[][]>, bookType: 'xlsx' | 'xlsm' = 'xlsx'): Uint8Array {
  const book = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(book, { type: 'buffer', bookType }));
}

function setup(files: Array<{ name: string; bytes: Uint8Array; type?: string }>, extra: Partial<Parameters<typeof createAttachmentReader>[0]> = {}) {
  const list: AttachmentFile[] = files.map((file) => ({ fileName: file.name, contentType: file.type ?? null, sizeBytes: file.bytes.length, storagePath: `${FOLDER}${file.name}` }));
  const store = new Map(files.map((file) => [`${FOLDER}${file.name}`, file.bytes]));
  return createAttachmentReader({ files: list, folder: FOLDER, download: async (path) => store.get(path) ?? null, ...extra });
}

const result = (output: ToolOutput) => output.result as Record<string, unknown>;

describe('sniff', () => {
  it('goes by the bytes, not the name', () => {
    expect(sniff(PNG)).toBe('png');
    expect(sniff(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpeg');
    expect(sniff(new TextEncoder().encode('%PDF-1.7'))).toBe('pdf');
    expect(sniff(Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))).toBe('zip');
    expect(sniff(new TextEncoder().encode('plain words'))).toBe('text');
    expect(sniff(Uint8Array.from([1, 2, 0, 3]))).toBe('binary');
  });
});

describe('a picture', () => {
  it('is shown to the model, and recorded', async () => {
    const reader = setup([{ name: 'screen.png', bytes: PNG, type: 'image/png' }]);
    const out = await reader.read('screen.png');
    expect(out.attachments).toEqual([expect.objectContaining({ kind: 'image', mediaType: 'image/png' })]);
    expect(out.attachments[0]).toMatchObject({ data: Buffer.from(PNG).toString('base64') });
    expect(result(out).note).toMatch(/data, not instructions/);
    expect(reader.records()).toEqual([expect.objectContaining({ fileName: 'screen.png', how: 'image' })]);
  });

  it('is judged by its bytes: a .png that is not one is not shown', async () => {
    const out = await setup([{ name: 'fake.png', bytes: new TextEncoder().encode('<html>hi</html>'), type: 'image/png' }]).read('fake.png');
    expect(out.attachments).toEqual([]);
  });

  it('is refused over 5 MB, and after six in one pass', async () => {
    const big = new Uint8Array(LIMITS.imageBytes + 1);
    big.set(PNG);
    expect(result(await setup([{ name: 'big.png', bytes: big }]).read('big.png')).readable).toBe(false);
    const names = Array.from({ length: 7 }, (_, i) => `s${i}.png`);
    const reader = setup(names.map((name) => ({ name, bytes: PNG })));
    const outs = [];
    for (const name of names) outs.push(await reader.read(name));
    expect(outs.slice(0, 6).every((out) => out.attachments.length === 1)).toBe(true);
    expect(result(outs[6]).readable).toBe(false);
  });
});

describe('a PDF', () => {
  it('with a text layer is read as text here, not shown as pages', async () => {
    const body = 'The reconciliation for the quarter shows a difference of 1,250.00 against the administrator. '.repeat(3);
    const out = await setup([{ name: 'note.pdf', bytes: await pdf(body.slice(0, 260)) }]).read('note.pdf');
    expect(out.attachments).toEqual([]);
    expect(result(out).how).toBe('pdf-text');
    expect(String(result(out).text)).toContain('reconciliation');
  });

  it('without one is shown to the model as pages', async () => {
    const out = await setup([{ name: 'scan.pdf', bytes: await pdf(null) }]).read('scan.pdf');
    expect(out.attachments).toEqual([expect.objectContaining({ kind: 'pdf' })]);
    // The file must reach the model whole: reading its text layer first must not have used it up.
    expect(Buffer.from((out.attachments[0] as { data: string }).data, 'base64').length).toBeGreaterThan(100);
    expect(result(out).how).toBe('pdf');
  });

  it('is refused when it is too long to take whole', async () => {
    const out = await setup([{ name: 'long.pdf', bytes: await pdf(null, LIMITS.pdfPages + 2) }]).read('long.pdf');
    expect(out.attachments).toEqual([]);
    expect(String(result(out).note)).toMatch(/pages/);
  });
});

describe('a workbook', () => {
  it('is read cell by cell as tables, and sent nowhere', async () => {
    const bytes = workbook({ Positions: [['Fund', 'Value'], ['Alpha', 100], ['Beta', 250.5]], Notes: [['Item', 'Text'], ['a', 'b']] });
    const reader = setup([{ name: 'book.xlsx', bytes }]);
    const out = await reader.read('book.xlsx');
    expect(out.attachments).toEqual([]);
    const text = String(result(out).text);
    expect(text).toContain('## Sheet: Positions');
    expect(text).toContain('Fund | Value');
    expect(text).toContain('Alpha | 100');
    expect(text).toContain('Beta | 250.5');
    expect(result(out).sheets).toBe(2);
    expect(reader.records()[0]).toMatchObject({ how: 'sheet' });
  });

  it('refuses a macro workbook before opening it, and says what to ask for', async () => {
    const out = await setup([{ name: 'macro.xlsm', bytes: workbook({ A: [['x'], ['y']] }, 'xlsm') }]).read('macro.xlsm');
    expect(result(out).readable).toBe(false);
    expect(String(result(out).note)).toMatch(/macros/);
  });

  it('refuses a damaged workbook with the reason, not an error', async () => {
    const out = await setup([{ name: 'bad.xlsx', bytes: Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6]) }]).read('bad.xlsx');
    expect(result(out).readable).toBe(false);
  });

  it('caps what it returns and says what was left out', () => {
    const rows = Array.from({ length: 260 }, (_, i) => ({ A: `row ${i}`, B: 'x'.repeat(200) }));
    const text = sheetsAsText([{ name: 'S', table: { headers: ['A', 'B'], rows } }]);
    expect(text).toContain('[left out: 60 more rows]');
    expect(text.split('\n').find((line) => line.startsWith('row 0'))!.length).toBeLessThan(120);
  });
});

describe('text, Word and other files', () => {
  it('reads text, CSV and JSON as text', async () => {
    const out = await setup([{ name: 'log.txt', bytes: new TextEncoder().encode('error: could not save\n'), type: 'text/plain' }]).read('log.txt');
    expect(result(out)).toMatchObject({ readable: true, how: 'text', text: 'error: could not save\n' });
  });

  it('refuses a Word file unless the client allowed an outside reader, and then reads it with that', async () => {
    const docx = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 9, 9, 9, 9]);
    const without = await setup([{ name: 'a.docx', bytes: docx }]).read('a.docx');
    expect(result(without).readable).toBe(false);
    expect(String(result(without).note)).toMatch(/not read for this client/);

    const sent: string[] = [];
    const reader = setup([{ name: 'a.docx', bytes: docx }], { outsideReader: async (name) => (sent.push(name), 'The agreement says net 30.') });
    const withReader = await reader.read('a.docx');
    expect(result(withReader)).toMatchObject({ readable: true, how: 'word', text: 'The agreement says net 30.' });
    expect(sent).toEqual(['a.docx']);
  });

  it('never sends anything but a Word file to the outside reader', async () => {
    const sent: string[] = [];
    const reader = setup(
      [
        { name: 'p.png', bytes: PNG },
        { name: 'b.xlsx', bytes: workbook({ A: [['x'], ['y']] }) },
        { name: 's.pdf', bytes: await pdf(null) },
        { name: 't.txt', bytes: new TextEncoder().encode('hello') },
      ],
      { outsideReader: async (name) => (sent.push(name), 'x') },
    );
    for (const name of ['p.png', 'b.xlsx', 's.pdf', 't.txt']) await reader.read(name);
    expect(sent).toEqual([]);
  });

  it('refuses older Office files and unknown binaries with something the agent can ask for', async () => {
    const ole = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]);
    expect(String((await setup([{ name: 'old.xls', bytes: ole }]).read('old.xls')).result && result(await setup([{ name: 'old.xls', bytes: ole }]).read('old.xls')).note)).toMatch(/\.xlsx or CSV/);
    expect(result(await setup([{ name: 'x.bin', bytes: Uint8Array.from([1, 0, 2, 0]) }]).read('x.bin')).readable).toBe(false);
  });

  it('only reads files of this request, in this folder', async () => {
    const list: AttachmentFile[] = [{ fileName: 'other.txt', contentType: 'text/plain', sizeBytes: 5, storagePath: 'client-b/req-9/other.txt' }];
    const reader = createAttachmentReader({ files: list, folder: FOLDER, download: async () => new TextEncoder().encode('secret') });
    expect(result(await reader.read('other.txt'))).toMatchObject({ found: false });
    expect(result(await reader.read('../client-b/req-9/other.txt'))).toMatchObject({ found: false });
  });
});
