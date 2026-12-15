/**
 * The text of an agent notice file, kept line by line so the notice reader (notice-reader.ts) can tell a
 * label from its value. A PDF with a text layer keeps its lines and table cells (tabs between cells);
 * HTML keeps its table rows as "cell | cell"; an email keeps its subject and sender and the text of its
 * body (the plain part, else the HTML part). A scan, a picture or a Word file has no text this server
 * reads itself: it is refused with a reason, as the document pipeline refuses it (docs/DOCUMENTS.md).
 */
import { decodeBytes, readHtml, UnreadableDocument } from '../document-content/read';
import { extractPdfPages } from '../import-intake/pdf-text';

export interface NoticeText {
  text: string;
  /** An email's subject and sender, read as part of the notice. */
  subject: string | null;
  from: string | null;
  sentAt: string | null;
  format: 'pdf' | 'html' | 'email' | 'text';
}

const isPdf = (bytes: Uint8Array) => bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

function decodeQuotedPrintable(value: string): string {
  return value.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function decodePart(body: string, encoding: string): string {
  if (/base64/i.test(encoding)) {
    try { return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8'); } catch { return body; }
  }
  if (/quoted-printable/i.test(encoding)) return decodeQuotedPrintable(body);
  return body;
}

/** Headers of one part of an email, unfolded. */
function headersOf(block: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) map.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return map;
}

/** An email's text: the plain part of its body, else its HTML part read as text, with its subject and sender. */
export function emailText(source: string): NoticeText {
  const split = source.search(/\r?\n\r?\n/);
  const head = headersOf(split < 0 ? source : source.slice(0, split));
  let body = split < 0 ? '' : source.slice(split).replace(/^\r?\n\r?\n/, '');
  const type = head.get('content-type') || 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (boundary) {
    const parts = body.split(`--${boundary}`).map((part) => part.replace(/^\r?\n/, '')).filter((part) => part.trim() && !part.startsWith('--'));
    const read = parts.map((part) => {
      const at = part.search(/\r?\n\r?\n/);
      const headers = headersOf(at < 0 ? part : part.slice(0, at));
      return { type: headers.get('content-type') || 'text/plain', encoding: headers.get('content-transfer-encoding') || '', body: at < 0 ? '' : part.slice(at).replace(/^\r?\n\r?\n/, '') };
    });
    const plain = read.find((part) => /text\/plain/i.test(part.type));
    const html = read.find((part) => /text\/html/i.test(part.type));
    if (plain) body = decodePart(plain.body, plain.encoding);
    else if (html) body = readHtml(decodePart(html.body, html.encoding)).body;
    else body = '';
  } else {
    body = decodePart(body, head.get('content-transfer-encoding') || '');
    if (/text\/html/i.test(type)) body = readHtml(body).body;
  }
  return { text: body.replace(/\r\n/g, '\n').trim(), subject: head.get('subject') || null, from: head.get('from') || null, sentAt: head.get('date') || null, format: 'email' };
}

/** Email headers start the source, and every line before the first blank one is a header. */
function looksLikeEmail(source: string): boolean {
  if (!/^(from|to|subject|date|message-id|received|mime-version|return-path|delivered-to):/i.test(source)) return false;
  const at = source.search(/\r?\n\r?\n/);
  if (at < 0) return false;
  return source.slice(0, at).split(/\r?\n/).every((line) => /^[A-Za-z][A-Za-z0-9-]*:/.test(line) || /^[ \t]/.test(line));
}

/** The text of a notice file. Throws UnreadableDocument with a reason a person can act on. */
export async function noticeText(fileName: string, mediaType: string | null | undefined, bytes: Uint8Array): Promise<NoticeText> {
  const lower = fileName.toLowerCase();
  const media = (mediaType || '').toLowerCase();
  let out: NoticeText;
  if (lower.endsWith('.pdf') || media === 'application/pdf' || isPdf(bytes)) {
    const pages = await extractPdfPages(new Uint8Array(bytes));
    const text = pages.join('\n').trim();
    if (text.replace(/\s/g, '').length < 80) throw new UnreadableDocument('The PDF has no selectable text, so it looks like a scan. Ask the agent for the PDF with text, or paste the notice\'s words.');
    out = { text, subject: null, from: null, sentAt: null, format: 'pdf' };
  } else if (/\.(html?|xhtml)$/.test(lower) || media.includes('html')) {
    out = { text: readHtml(decodeBytes(bytes)).body, subject: null, from: null, sentAt: null, format: 'html' };
  } else if (/\.(eml|msg)$/.test(lower) || media === 'message/rfc822') {
    if (lower.endsWith('.msg')) throw new UnreadableDocument('An Outlook .msg file cannot be read here. Save the email as .eml, or paste its words.');
    out = emailText(decodeBytes(bytes));
  } else if (/\.(txt|text|md)$/.test(lower) || media.startsWith('text/')) {
    const source = decodeBytes(bytes);
    out = looksLikeEmail(source) ? emailText(source) : { text: source.replace(/\r\n/g, '\n').trim(), subject: null, from: null, sentAt: null, format: 'text' };
  } else {
    throw new UnreadableDocument('Use a PDF with selectable text, an email (.eml), an HTML page or a text file. A scan or a Word file needs the outside reader, which notices do not use yet.');
  }
  if (!out.text.trim()) throw new UnreadableDocument('The file has no text.');
  return out;
}

/** A notice pasted as words: read as an email when it starts with email headers. */
export function pastedNoticeText(source: string): NoticeText {
  return looksLikeEmail(source) ? emailText(source) : { text: source.replace(/\r\n/g, '\n').trim(), subject: null, from: null, sentAt: null, format: 'text' };
}
