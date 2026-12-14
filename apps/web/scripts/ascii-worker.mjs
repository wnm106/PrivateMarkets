#!/usr/bin/env node
/**
 * Keeps the deployed Worker script one byte per character.
 *
 * V8 holds a script's source in memory for as long as the Worker runs, and it stores the
 * whole source at two bytes per character as soon as one character in it is above U+00FF.
 * The Worker is one ~58 MB script, so a handful of characters such as "–", "€", "’" or "✓"
 * cost about 58 MB of the 128 MB a Worker may use, and long assistant turns ran out
 * ("Worker exceeded memory limit", shown as "The reply was cut off before it finished").
 *
 * Wrangler's bundler (esbuild) already writes strings and plain template literals as ASCII,
 * but it copies regular expression literals and tagged template literals as they are. This
 * script runs after `opennextjs-cloudflare build` and before `opennextjs-cloudflare deploy`,
 * and rewrites each character above U+00FF in the built server code as a \u escape, which
 * means the same thing, in the places where an escape is read the same way:
 *
 * - regular expression literals, strings, plain template literals, identifiers and comments;
 * - String.raw templates, whose text the code turns into a RegExp or runs as script, where
 *   ’ matches or reads as the character it names.
 *
 * Another tagged template keeps its characters, because its tag sees the raw text, and the
 * script says where. Usage: node scripts/ascii-worker.mjs [dir] [--check]
 * (--check only reports and exits 1 if anything is left to escape).
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const acorn = require('acorn');

/** Characters that make V8 store a string at two bytes per character. */
const WIDE = /[^\u0000-ÿ]/u;
const SKIP_DIRS = new Set(['assets', 'cache']);
const CODE_FILE = /\.(c|m)?js$/;

/** The \u escape for one character (a code point); `braces` for a u- or v-flag regex. */
function escapeCodePoint(codePoint, braces) {
  if (codePoint <= 0xffff) return `\\u${codePoint.toString(16).padStart(4, '0')}`;
  if (braces) return `\\u{${codePoint.toString(16)}}`;
  const offset = codePoint - 0x10000;
  return `\\u${(0xd800 + (offset >> 10)).toString(16)}\\u${(0xdc00 + (offset & 0x3ff)).toString(16)}`;
}

/**
 * Rewrites the wide characters of one token's source text. A character written as an identity
 * escape (a backslash before it, "\–") becomes its \u escape without the backslash.
 */
export function escapeWide(text, braces = false) {
  let out = '';
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index);
    const width = codePoint > 0xffff ? 2 : 1;
    if (codePoint <= 0xff) {
      out += text[index];
      index += width;
      continue;
    }
    let slashes = 0;
    for (let back = out.length - 1; back >= 0 && out[back] === '\\'; back -= 1) slashes += 1;
    if (slashes % 2 === 1) out = out.slice(0, -1);
    out += escapeCodePoint(codePoint, braces);
    index += width;
  }
  return out;
}

function tokenize(source, sourceType, onToken, onComment) {
  const options = {
    ecmaVersion: 'latest',
    sourceType,
    allowHashBang: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowImportExportEverywhere: true,
    onComment,
  };
  for (const token of acorn.tokenizer(source, options)) onToken(token);
}

/**
 * Escapes the wide characters of one file's source. Returns the new source, how many
 * characters were escaped, and where wide characters were left (tagged templates, or a file
 * that could not be read as JavaScript).
 */
export function escapeSource(source) {
  if (!WIDE.test(source)) return { source, escaped: 0, left: [] };
  let edits = null;
  let error = null;
  for (const sourceType of ['module', 'script']) {
    const found = [];
    const tokens = [];
    try {
      tokenize(
        source,
        sourceType,
        (token) => tokens.push(token),
        (_block, text, start, end) => {
          if (WIDE.test(text)) found.push({ start, end, braces: false });
        },
      );
    } catch (err) {
      error = err;
      continue;
    }
    // Open templates (with their tag), ${ } substitutions and braces, so a template nested in
    // another's substitution is told apart from the one around it.
    const stack = [];
    const left = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const label = token.type.label;
      const top = stack[stack.length - 1];
      if (label === '`') {
        if (top?.kind === 'template') {
          stack.pop();
        } else {
          // The tag is the expression just before the opening backtick: String.raw, or anything else.
          const before = tokens[index - 1];
          const isRaw = before?.type.label === 'name' && before.value === 'raw'
            && tokens[index - 2]?.type.label === '.' && tokens[index - 3]?.type.label === 'name' && tokens[index - 3]?.value === 'String';
          const tagged = Boolean(before) && ['name', ')', ']', '`'].includes(before.type.label)
            && !(before.type.label === 'name' && ['return', 'typeof', 'void', 'delete', 'yield', 'await', 'in', 'of', 'case'].includes(before.value));
          stack.push({ kind: 'template', tag: tagged ? (isRaw ? 'raw' : 'other') : 'none' });
        }
        continue;
      }
      if (label === '${' || label === '{' || label === '#{') {
        stack.push({ kind: 'brace' });
        continue;
      }
      if (label === '}') {
        if (top?.kind === 'brace') stack.pop();
        continue;
      }
      const templateTag = top?.kind === 'template' ? top.tag : null;
      const text = source.slice(token.start, token.end);
      if (!WIDE.test(text)) continue;
      if (label === 'regexp') {
        found.push({ start: token.start, end: token.end, braces: /[uv]/.test(token.value.flags) });
      } else if (label === 'string') {
        found.push({ start: token.start, end: token.end, braces: false });
      } else if (label === 'name' || label === 'privateId') {
        // An identifier may be written with \u escapes too (\u{...} for a character past U+FFFF).
        found.push({ start: token.start, end: token.end, braces: true });
      } else if (label === 'template' || label === 'invalidTemplate') {
        if (templateTag === 'other') left.push(token.start);
        else found.push({ start: token.start, end: token.end, braces: false });
      } else {
        left.push(token.start);
      }
    }
    edits = { found, left };
    break;
  }
  if (!edits) {
    const left = [];
    for (let index = 0; index < source.length; index += 1) if (source.charCodeAt(index) > 0xff) left.push(index);
    return { source, escaped: 0, left, error };
  }
  let out = '';
  let at = 0;
  let escaped = 0;
  for (const edit of edits.found.sort((a, b) => a.start - b.start)) {
    if (edit.start < at) continue;
    const text = source.slice(edit.start, edit.end);
    escaped += [...text].filter((char) => char.codePointAt(0) > 0xff).length;
    out += source.slice(at, edit.start) + escapeWide(text, edit.braces);
    at = edit.end;
  }
  out += source.slice(at);
  return { source: out, escaped, left: edits.left };
}

function* codeFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* codeFiles(path);
    } else if (CODE_FILE.test(name)) {
      yield path;
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const root = args.find((arg) => !arg.startsWith('--')) ?? '.open-next';
  let files = 0;
  let escaped = 0;
  const left = [];
  for (const path of codeFiles(root)) {
    const source = readFileSync(path, 'utf8');
    const result = escapeSource(source);
    if (!result.escaped && !result.left.length) continue;
    files += 1;
    escaped += result.escaped;
    if (result.left.length) {
      const line = (offset) => source.slice(0, offset).split('\n').length;
      left.push(`${relative(root, path)}: ${result.left.length} left${result.error ? ` (not read as JavaScript: ${result.error.message})` : ''}, first on line ${line(result.left[0])}`);
    }
    if (!check && result.escaped) writeFileSync(path, result.source);
  }
  const verb = check ? 'would escape' : 'escaped';
  console.log(`ascii-worker: ${verb} ${escaped} wide characters in ${files} files under ${root}.`);
  for (const entry of left) {
    // A GitHub Actions warning, so a deploy that keeps a wide character says so.
    console.log(`::warning title=Worker script stays two bytes per character::${entry}`);
  }
  if (check && (escaped || left.length)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
