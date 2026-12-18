/**
 * Turns what a website or a connector tool returned into what a designed home widget shows
 * (docs/HOME_WIDGETS.md, "Widgets you design"). Pure: the fetch and the tool call happen in
 * apps/web/app/api/home/widget-source/route.ts. What comes back is text from outside Tapestrai: it is
 * shown as text, never as markup, and only http(s) links are kept.
 */
import { atPath, type WidgetColumn } from './home-widget-designs';

export interface OutsideRow {
  label: string;
  value?: string | number | null;
  href?: string;
  cells?: Record<string, string | number | null>;
}

export interface OutsideRead {
  /** Where it came from, as the person allowed it: a host, or a connection and tool. */
  source: string;
  readAt: string;
  title?: string;
  value?: string | number | null;
  rows?: OutsideRow[];
  problem?: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function decodeText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (match, code: string) => {
      const lower = code.toLowerCase();
      if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 32);
      if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10) || 32);
      return ENTITIES[lower] ?? match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function link(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(decodeText(raw), base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function tag(block: string, name: string): string | undefined {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? match[1] : undefined;
}

/** Headlines from an RSS or Atom feed, or an HTML page's headings and longer links. */
export function headlines(body: string, base: string, limit: number): { title?: string; rows: OutsideRow[] } {
  const rows: OutsideRow[] = [];
  const seen = new Set<string>();
  const add = (label: string, href?: string) => {
    const text = decodeText(label).slice(0, 200);
    if (!text || seen.has(text) || rows.length >= limit) return;
    seen.add(text);
    rows.push(href ? { label: text, href } : { label: text });
  };
  const feedTitle = tag(body, 'title');
  const items = body.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const item of items) add(tag(item, 'title') || '', link(tag(item, 'link'), base));
  const entries = body.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const entry of entries) {
    const href = entry.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1];
    add(tag(entry, 'title') || '', link(href, base));
  }
  if (items.length || entries.length) return { title: feedTitle ? decodeText(feedTitle) : undefined, rows };
  // An HTML page: its headings, with the link inside each, then its longer links.
  const page = body.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ');
  for (const match of page.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const href = match[1].match(/<a[^>]*href=["']([^"']+)["']/i)?.[1];
    add(match[1], link(href, base));
  }
  if (rows.length < limit) {
    for (const match of page.matchAll(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      if (decodeText(match[2]).length >= 30) add(match[2], link(match[1], base));
    }
  }
  return { title: feedTitle ? decodeText(feedTitle) : undefined, rows };
}

function scalar(value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return JSON.stringify(value).slice(0, 200);
}

/** Rows, or one figure, out of JSON by the design's dotted paths. */
export function fromJson(
  json: unknown,
  data: { items?: string; label?: string; value?: string; columns?: WidgetColumn[] },
  limit: number,
): { value?: string | number | null; rows?: OutsideRow[]; problem?: string } {
  const found = atPath(json, data.items);
  if (!Array.isArray(found)) {
    if (data.value) {
      const value = scalar(atPath(found, data.value));
      return value === null ? { problem: `There is nothing at ${data.items ? `${data.items}.` : ''}${data.value}.` } : { value };
    }
    return { problem: data.items ? `${data.items} is not a list.` : 'The answer is not a list: say where the rows are (items).' };
  }
  const rows = found.slice(0, limit).map((item, index) => {
    const label = scalar(data.label ? atPath(item, data.label) : typeof item === 'object' ? null : item);
    const row: OutsideRow = { label: label === null ? `Row ${index + 1}` : String(label) };
    if (data.value) row.value = scalar(atPath(item, data.value));
    if (data.columns) row.cells = Object.fromEntries(data.columns.map((column) => [column.field, scalar(atPath(item, column.field))]));
    return row;
  });
  return { rows };
}

/** A tool's answer as JSON: its structured content, else its text when that parses. */
export function toolJson(result: { structured?: unknown; text?: string }): unknown {
  if (result.structured !== undefined) return result.structured;
  if (typeof result.text === 'string') {
    try {
      return JSON.parse(result.text);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
