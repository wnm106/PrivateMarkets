import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeSource, escapeWide } from '../scripts/ascii-worker.mjs';

/** Runs a snippet that returns a value, so the escaped source can be checked against the original. */
const run = (source: string) => new Function(`return (${source});`)();

const WIDE = /[^\u0000-ÿ]/u;

test('escapes wide characters where the escape means the same thing', () => {
  const cases = [
    '/[€–—]/.test("a – b")',
    '"x € y".replace(/[$€£¥\\s]/g, "")',
    '/^[−-]/.test("−5")',
    '/😀/u.test("hi 😀")',
    '/[😀]/u.test("😀")',
    '/😀/.test("😀")',
    '/\\–/.test("–")',
    'RegExp(String.raw`q[1-4]\\s*[\'’]?`, "i").test("Q3’")',
    '`a – ${`b ${1 + 1} —`} c`',
    '"a\\–b"',
    '[/a/, "…" /* note — here */, 2 / 1]',
    '{ a: `x ${ { b: 1 }.b } –` }.a',
    '{ А: "A", Ж: "K" }.Ж',
    '(() => { const π = 3; return π; })()',
  ];
  for (const source of cases) {
    const { source: out, escaped, left } = escapeSource(source);
    assert.equal(left.length, 0, source);
    assert.ok(escaped > 0, source);
    assert.ok(!WIDE.test(out), `still wide: ${out}`);
    assert.deepEqual(run(out), run(source), source);
  }
});

test('leaves a template with another tag as it is and says so', () => {
  const source = 'tag`x – y`';
  const result = escapeSource(source);
  assert.equal(result.source, source);
  assert.equal(result.escaped, 0);
  assert.equal(result.left.length, 1);
});

test('leaves narrow source alone', () => {
  const source = 'const a = "€ £ · –".length; /[£]/.test("£")';
  const narrow = source.replace(/[^\u0000-ÿ]/gu, '');
  assert.deepEqual(escapeSource(narrow), { source: narrow, escaped: 0, left: [] });
});

test('drops the backslash of an identity escape', () => {
  const bs = '\\';
  assert.equal(escapeWide(`${bs}–`), `${bs}u2013`);
  assert.equal(escapeWide(`${bs}${bs}–`), `${bs}${bs}${bs}u2013`);
  assert.equal(escapeWide('😀', true), `${bs}u{1f600}`);
  assert.equal(escapeWide('😀'), `${bs}ud83d${bs}ude00`);
});
