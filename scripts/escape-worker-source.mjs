// Run after `opennextjs-cloudflare build` and before deploying (apps/web cf:deploy).
//
// V8 keeps a script's source in the isolate's heap: one byte per character when every
// character is Latin-1, two bytes when even one is not. The web Worker's source is about
// 57 MB, and a few hundred characters in it (a "–" in a regular expression, a "€" in a
// String.raw template, a "✓" in a comment) made V8 keep all of it at two bytes: 112 MB of
// a Worker's 128 MB before the first request. The isolate then ran out of room after a
// request or two, so Cloudflare kept starting new ones, and nearly every request paid a
// cold start of several seconds.
//
// esbuild (which OpenNext and Wrangler both run) already writes non-ASCII characters in
// plain strings as \u escapes, but not in regular expressions, raw templates or comments.
// This writes those as escapes too, with the same meaning, so the source stays one byte a
// character. It fails if it finds a character it cannot write safely, so a new one is
// fixed here rather than quietly doubling the Worker's memory again.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const acorn = require('acorn');

const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../apps/web/.open-next', import.meta.url)));
const WIDE = /[^\x00-\xff]/;
const WIDE_ALL = /[^\x00-\xff]/g;

/** Every .js/.mjs/.cjs file the Worker can load: everything but the static assets. */
function serverFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (full === path.join(root, 'assets')) continue;
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...serverFiles(full));
    else if (/\.(m|c)?js$/.test(name)) out.push(full);
  }
  return out;
}

const unit = (code) => `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
/** A character as \u escapes of its UTF-16 code units (a pair for one outside the BMP). */
const units = (ch) => Array.from({ length: ch.length }, (_, i) => unit(ch.charCodeAt(i))).join('');

/**
 * Rewrites the wide characters in one piece of source text where a \u escape means the
 * same as the character: string literals, cooked template text and regular expressions.
 * A character written with an identity escape ("\–") loses that backslash first.
 */
function escapeText(text, { unicodeRegex = false } = {}) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    if (!WIDE.test(ch)) {
      out += ch;
      i += ch.length;
      continue;
    }
    let slashes = 0;
    for (let j = out.length - 1; j >= 0 && out[j] === '\\'; j -= 1) slashes += 1;
    if (slashes % 2 === 1) out = out.slice(0, -1);
    out += unicodeRegex && ch.length === 2 ? `\\u{${ch.codePointAt(0).toString(16).toUpperCase()}}` : units(ch);
    i += ch.length;
  }
  return out;
}

const isStringRaw = (tag) =>
  tag?.type === 'MemberExpression' && !tag.computed &&
  tag.object?.type === 'Identifier' && tag.object.name === 'String' &&
  tag.property?.type === 'Identifier' && tag.property.name === 'raw';

/** Visits every node, property keys and import names included (acorn-walk skips those). */
function everyNode(root, visit) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    visit(node);
    for (const key in node) {
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) if (item && typeof item.type === 'string') stack.push(item);
      } else if (value && typeof value === 'object' && typeof value.type === 'string') {
        stack.push(value);
      }
    }
  }
}

function parse(source) {
  const options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
  const comments = [];
  try {
    return { ast: acorn.parse(source, { ...options, sourceType: 'module', onComment: comments }), comments };
  } catch {
    comments.length = 0;
    return { ast: acorn.parse(source, { ...options, sourceType: 'script', onComment: comments }), comments };
  }
}

function escapeFile(file) {
  const source = readFileSync(file, 'utf8');
  if (!WIDE.test(source)) return { changed: 0, left: [] };
  const { ast, comments } = parse(source);
  const edits = [];

  for (const comment of comments) {
    if (WIDE.test(comment.value)) {
      edits.push({ start: comment.start, end: comment.end, text: source.slice(comment.start, comment.end).replace(WIDE_ALL, '?') });
    }
  }
  const rawTemplates = new Set();
  const taggedTemplates = new Set();
  everyNode(ast, (node) => {
    if (node.type !== 'TaggedTemplateExpression') return;
    taggedTemplates.add(node.quasi);
    if (isStringRaw(node.tag)) rawTemplates.add(node.quasi);
  });
  everyNode(ast, (node) => {
    if (node.type === 'Literal' && (typeof node.value === 'string' || node.regex)) {
      const raw = source.slice(node.start, node.end);
      if (WIDE.test(raw)) edits.push({ start: node.start, end: node.end, text: escapeText(raw, { unicodeRegex: /[uv]/.test(node.regex?.flags || '') }) });
    }
    if (node.type === 'Identifier' || node.type === 'PrivateIdentifier') {
      // A name may be written with \u escapes too: \u0410 is the same name as А.
      const raw = source.slice(node.start, node.end);
      if (WIDE.test(raw)) edits.push({ start: node.start, end: node.end, text: escapeText(raw, { unicodeRegex: true }) });
    }
    if (node.type === 'TemplateLiteral') {
      for (const quasi of node.quasis) {
        const raw = source.slice(quasi.start, quasi.end);
        if (!WIDE.test(raw)) continue;
        if (!taggedTemplates.has(node)) {
          edits.push({ start: quasi.start, end: quasi.end, text: escapeText(raw) });
        } else if (rawTemplates.has(node)) {
          // String.raw keeps escapes as written, but joins substitutions in cooked: the
          // character goes in as a substitution of a string holding it.
          // One written after a backslash ("\\–") is left, and reported below: the backslash
          // would escape the substitution's "$".
          edits.push({
            start: quasi.start,
            end: quasi.end,
            text: raw.replace(/[\ud800-\udbff][\udc00-\udfff]|[^\x00-\xff]/g, (ch, at) => {
              const slashes = raw.slice(0, at).match(/\\*$/)[0].length;
              return slashes % 2 ? ch : '${"' + units(ch) + '"}';
            }),
          });
        }
      }
    }
  });

  // A shorthand property ({ А }) is one name seen twice, as key and value.
  const once = [...new Map(edits.map((edit) => [edit.start, edit])).values()].sort((a, b) => b.start - a.start);
  let out = source;
  for (const edit of once) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  const left = [];
  for (const match of out.matchAll(WIDE_ALL)) {
    left.push(`${path.relative(root, file)}: "${match[0]}" in ${JSON.stringify(out.slice(Math.max(0, match.index - 50), match.index + 20))}`);
    if (left.length >= 5) break;
  }
  if (once.length) writeFileSync(file, out);
  return { changed: once.length, left };
}

let files = 0;
let edits = 0;
const left = [];
for (const file of serverFiles(root)) {
  const result = escapeFile(file);
  if (result.changed) files += 1;
  edits += result.changed;
  left.push(...result.left);
}
if (left.length) {
  console.error(`escape-worker-source: these characters could not be written as escapes, so V8 would keep the whole Worker at two bytes a character:\n${left.join('\n')}`);
  process.exit(1);
}
console.log(`escape-worker-source: ${edits} literal(s) and comment(s) in ${files} file(s) written as escapes; the Worker's source is all one-byte`);
