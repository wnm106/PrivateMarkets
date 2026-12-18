import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { activeMention, fmtPar, parseAmount, parseChat } from '@surfaces/clo/src/lib/hypo-parse';
import { sortHypoTests } from '@surfaces/clo/src/lib/hypo-view';

describe('parseAmount', () => {
  it('reads units, signs and dollar marks', () => {
    assert.equal(parseAmount('5M'), 5_000_000);
    assert.equal(parseAmount('$5m'), 5_000_000);
    assert.equal(parseAmount('-3M'), -3_000_000);
    assert.equal(parseAmount('-$3M'), -3_000_000);
    assert.equal(parseAmount('$-3M'), -3_000_000);
    assert.equal(parseAmount('2.5mm'), 2_500_000);
    assert.equal(parseAmount('750k'), 750_000);
    assert.equal(parseAmount('1,250,000'), 1_250_000);
    assert.equal(parseAmount('1bn'), 1_000_000_000);
  });
  it('refuses an amount with no unit under 1,000, and anything else', () => {
    assert.equal(parseAmount('5'), null);
    assert.equal(parseAmount('five'), null);
    assert.equal(parseAmount('0M'), null);
  });
});

describe('parseChat', () => {
  it('reads several trades from one line, as the user typed them', () => {
    const r = parseChat('@BrightwaterTLB $5M, @Cedar healthTLA -3M');
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.trades, [
      { query: 'BrightwaterTLB', par: 5_000_000, max: false, price: null },
      { query: 'Cedar healthTLA', par: -3_000_000, max: false, price: null },
    ]);
  });
  it('reads trades on separate lines and without commas', () => {
    const r = parseChat('@Alpha 1M\n@Beta -2M @Gamma 500k');
    assert.deepEqual(r.trades.map((t) => [t.query, t.par]), [['Alpha', 1_000_000], ['Beta', -2_000_000], ['Gamma', 500_000]]);
  });
  it('reads max, a price and a side word', () => {
    const r = parseChat('@Alpha max, @Beta 2M at 99.5, @Gamma sell 1M');
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.trades, [
      { query: 'Alpha', par: null, max: true, price: null },
      { query: 'Beta', par: 2_000_000, max: false, price: 99.5 },
      { query: 'Gamma', par: -1_000_000, max: false, price: null },
    ]);
  });
  it('reads a price after or before the size, in every way it is typed', () => {
    const one = (t: string) => { const r = parseChat(t); assert.deepEqual(r.problems, [], t); return r.trades[0]; };
    const want = { query: 'Juniper Vale Holdings Term Loan B', par: -2_000_000, max: false, price: 99 };
    for (const t of [
      '@Juniper Vale Holdings Term Loan B -2m at 99',
      '@Juniper Vale Holdings Term Loan B -2m @ 99',
      '@Juniper Vale Holdings Term Loan B -2m @99',
      '@Juniper Vale Holdings Term Loan B -2m 99',
      '@Juniper Vale Holdings Term Loan B 99 -2m',
      '@Juniper Vale Holdings Term Loan B at 99 -2m',
      '@Juniper Vale Holdings Term Loan B @ 99 -2m',
      '@Juniper Vale Holdings Term Loan B sell 2M at 99',
      '@Juniper Vale Holdings Term Loan B at 99 sell 2M',
      '@Juniper Vale Holdings Term Loan B $-2M px 99',
    ]) assert.deepEqual(one(t), want, t);
    assert.deepEqual(one('@Alpha max at 98.25'), { query: 'Alpha', par: null, max: true, price: 98.25 });
    assert.deepEqual(one('@Alpha 1,250,000 101.5'), { query: 'Alpha', par: 1_250_000, max: false, price: 101.5 });
    assert.deepEqual(parseChat('@Alpha 5M at @ 99.5, @Beta 99 -2M @Gamma 1M').trades.map((t) => [t.query, t.par, t.price]),
      [['Alpha', 5_000_000, 99.5], ['Beta', -2_000_000, 99], ['Gamma', 1_000_000, null]]);
  });
  it('keeps a name that ends in a number when it was picked from the list', () => {
    assert.deepEqual(parseChat('@Northgate TLB 2 5M', ['Northgate TLB 2']).trades[0], { query: 'Northgate TLB 2', par: 5_000_000, max: false, price: null });
    assert.deepEqual(parseChat('@northgate tlb 2 99 5M', ['Northgate TLB 2']).trades[0], { query: 'northgate tlb 2', par: 5_000_000, max: false, price: 99 });
    assert.deepEqual(parseChat('@Cedar CLO 2027 5M').trades[0], { query: 'Cedar CLO 2027', par: 5_000_000, max: false, price: null });
  });
  it('says what is wrong with a price or a missing size', () => {
    const [noSize] = parseChat('@Alpha 99').problems;
    assert.match(noSize, /reads as a price, but there is no size/);
    assert.match(noSize, /@Alpha 2M at 99/);
    assert.match(parseChat('@Alpha 5M at 500').problems[0], /“500” for @Alpha is not a price/);
    assert.match(parseChat('@Alpha lots').problems[0], /@Name -3M at 99/);
  });
  it('reports what it could not read and keeps the rest', () => {
    const r = parseChat('@Alpha 5, @Beta 2M');
    assert.equal(r.trades.length, 1);
    assert.equal(r.trades[0].query, 'Beta');
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /Alpha/);
  });
  it('reads the commands', () => {
    assert.deepEqual(parseChat('clear').command, { kind: 'clear' });
    assert.deepEqual(parseChat('Undo').command, { kind: 'undo' });
    assert.deepEqual(parseChat('remove @Alpha').command, { kind: 'remove', query: 'Alpha' });
  });
  it('asks for an @ when there is none', () => {
    assert.equal(parseChat('buy some Alpha').problems.length, 1);
  });
});

describe('fmtPar', () => {
  it('reads par back', () => {
    assert.equal(fmtPar(5_000_000), '$5M');
    assert.equal(fmtPar(-3_000_000), '-$3M');
    assert.equal(fmtPar(750_000), '$750K');
  });
});

it('activeMention is the name being typed after the last @, until a size starts', () => {
  const m = (t: string, c = t.length) => activeMention(t, c);
  assert.deepEqual(m('@juni'), { start: 1, end: 5, query: 'juni' });
  assert.equal(m('@Juniper Vale TLB')?.query, 'Juniper Vale TLB');
  assert.equal(m('@Juniper Vale TLB $5M, @ced')?.query, 'ced');
  assert.equal(m('@Juniper Vale TLB $5'), null);
  assert.equal(m('@Juniper Vale TLB -3M'), null);
  assert.equal(m('@Juniper Vale TLB max'), null);
  assert.equal(m('@Juniper Vale TLB sell 3M'), null);
  assert.equal(m('@Juniper Vale TLB $5M at @ 99.5'), null);
  assert.equal(m('no mention here'), null);
  assert.equal(m('@Juniper Vale TLB $5M, @ced', 6)?.query, 'Junip');
});

it('sortHypoTests lists new breaches, then worse, then better, then unchanged', () => {
  const t = (name: string, verdict: string, scenarioStatus = 'PASS', groupByValue: string | null = null) => ({ name, verdict, scenarioStatus, groupByValue });
  const order = sortHypoTests([
    t('unchanged', 'UNCHANGED'), t('better', 'IMPROVES', 'FAIL'), t('still failing', 'UNCHANGED', 'FAIL'), t('worse group', 'DETERIORATES', 'FAIL', 'Retail'),
    t('cured', 'CURED'), t('breach', 'NEW_BREACH', 'FAIL'), t('worse', 'DETERIORATES', 'FAIL'),
  ]).map((x) => x.name);
  assert.deepEqual(order, ['breach', 'worse', 'worse group', 'cured', 'better', 'still failing', 'unchanged']);
});
