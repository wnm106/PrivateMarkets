import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { activeMention, fmtPar, parseAmount, parseChat } from '@surfaces/clo/src/lib/hypo-parse';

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
