/**
 * Formatted replies on a support request.
 *
 * The support agent writes its replies as HTML. A reply is kept twice: the
 * HTML, cleaned here, and a plain-text copy for the assistant, search, and
 * anything that cannot draw HTML. The page cleans it again before drawing it,
 * so a row written by any other route is held to the same list.
 *
 * Nothing is trusted. A tag not on the list is dropped and its text kept; a
 * script or style element is dropped with what is inside it; an attribute not
 * on the list is dropped; a link goes only to http, https, mailto, a path or an
 * anchor. Tags are balanced, so a reply cannot leave one open over the page.
 * This module has no dependency, so the worker, the API and the browser share it.
 */

/** Tags a reply may use, and the attributes each may carry. */
const ALLOWED: Record<string, readonly string[]> = {
  p: [],
  br: [],
  hr: [],
  strong: [],
  b: [],
  em: [],
  i: [],
  u: [],
  code: [],
  pre: [],
  blockquote: [],
  h3: [],
  h4: [],
  h5: [],
  ul: [],
  ol: [],
  li: [],
  table: [],
  thead: [],
  tbody: [],
  tr: [],
  th: [],
  td: [],
  a: ['href', 'title'],
};

const VOID = new Set(['br', 'hr']);
/** Elements dropped together with everything inside them. */
const DROP_WITH_CONTENT = ['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'textarea', 'select'];
const MAX_DEPTH = 24;

export const SUPPORT_HTML_TAGS: readonly string[] = Object.keys(ALLOWED);

const ENTITY = /&(?:amp|lt|gt|quot|#39|nbsp);/y;

function escapeText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '&') {
      ENTITY.lastIndex = i;
      const known = ENTITY.exec(text);
      if (known) {
        out += known[0];
        i += known[0].length - 1;
      } else out += '&amp;';
    } else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else out += ch;
  }
  return out;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** A link target that may be followed, or null. Control characters and whitespace are removed first, as browsers do. */
export function safeHref(raw: string): string | null {
  const value = decodeEntities(raw)
    .replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, '')
    .slice(0, 2000);
  if (!value) return null;
  if (/^(https?:\/\/|mailto:)/i.test(value)) return value;
  if (/^[#/]/.test(value) && !value.startsWith('//')) return value;
  return null;
}

/** Attributes of one start tag, as written: name="value", name='value', name=value, or a bare name. */
function readAttributes(source: string): Record<string, string> {
  const found: Record<string, string> = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const name = match[1].toLowerCase();
    if (!(name in found)) found[name] = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return found;
}

/** Returns the reply with only the allowed markup left. Always safe to put in a page. */
export function sanitizeSupportHtml(input: string): string {
  const html = String(input ?? '').replace(/\u0000/g, '');
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>/g;
  const open: string[] = [];
  let out = '';
  let last = 0;
  let skipping: string | null = null;
  let match: RegExpExecArray | null;

  const text = (value: string) => {
    if (!skipping) out += escapeText(value);
  };

  while ((match = tag.exec(html))) {
    text(html.slice(last, match.index));
    last = match.index + match[0].length;
    if (!match[2]) continue; // a comment, doctype or processing instruction

    const closing = match[1] === '/';
    const name = match[2].toLowerCase();

    if (skipping) {
      if (closing && name === skipping) skipping = null;
      continue;
    }
    if (DROP_WITH_CONTENT.includes(name)) {
      if (!closing && !/\/\s*$/.test(match[3])) skipping = name;
      continue;
    }
    if (!(name in ALLOWED)) continue; // the tag goes, its text stays

    if (closing) {
      const at = open.lastIndexOf(name);
      if (at === -1) continue; // nothing of that kind is open
      while (open.length > at) out += `</${open.pop()}>`;
      continue;
    }

    if (VOID.has(name)) {
      out += `<${name}>`;
      continue;
    }
    if (open.length >= MAX_DEPTH) continue;

    const given = readAttributes(match[3]);
    let attributes = '';
    for (const allowed of ALLOWED[name]) {
      const value = given[allowed];
      if (value === undefined) continue;
      if (allowed === 'href') {
        const href = safeHref(value);
        if (href) attributes += ` href="${escapeAttribute(href)}" rel="noopener noreferrer" target="_blank"`;
      } else {
        attributes += ` ${allowed}="${escapeAttribute(decodeEntities(value).slice(0, 300))}"`;
      }
    }
    out += `<${name}${attributes}>`;
    open.push(name);
  }
  text(html.slice(last));
  while (open.length > 0) out += `</${open.pop()}>`;
  return out.trim();
}

/** What a reader of the plain text sees: blocks on their own lines, list items bulleted, links with their address. */
export function supportHtmlToText(html: string): string {
  const clean = sanitizeSupportHtml(html);
  const withLinks = clean.replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_all, href: string, label: string) => {
    const plain = label.replace(/<[^>]+>/g, '').trim();
    const address = decodeEntities(href);
    return plain && plain !== address ? `${plain} (${address})` : address;
  });
  return decodeEntities(
    withLinks
      .replace(/<li>/g, '\n- ')
      .replace(/<\/(?:p|h3|h4|h5|ul|ol|blockquote|pre|table)>/g, '\n\n')
      .replace(/<\/tr>/g, '\n')
      .replace(/<\/t[hd]>/g, '\t')
      .replace(/<(?:br|hr)>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
