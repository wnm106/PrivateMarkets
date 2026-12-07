import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claimHow, figureTraced, foundHow, numbersIn, sectionFigureHow } from './narrative-figures';

describe('narrative figures', () => {
  it('reads the numbers in a figure as shown', () => {
    assert.deepEqual(numbersIn('$58.1M'), [58.1]);
    assert.deepEqual(numbersIn('1,250 bps and -36'), [1250, -36]);
  });

  it('marks a figure untraced only when its own block flagged one of its numbers', () => {
    const unmatched = [{ block: 'kpis', figure: '$58.1M' }];
    assert.equal(figureTraced('58.1', 'kpis', unmatched), false);
    assert.equal(figureTraced('58.1', 'table', unmatched), true, 'another block');
    assert.equal(figureTraced('58', 'kpis', unmatched), true, 'a different number');
  });

  it('says which section wrote the figure and what the check found', () => {
    const how = sectionFigureHow({ title: 'Company performance', verification: { checked: 4, matched: 3, unmatched: [{ block: 'kpis', figure: '10.6%' }] } });
    const flagged = how('10.6%', 'Revenue growth', 'kpis');
    assert.equal(flagged.title, 'Revenue growth');
    assert.match(flagged.formula, /could not find it/);
    assert.equal(flagged.rows?.[1].value, 'Not found in the evidence');
    assert.match(how('$42.0M', 'Revenue', 'kpis').formula, /found it/);
    assert.equal(sectionFigureHow({ title: 'Perspective' })('3.1x', 'Leverage', 'k').rows?.[1].value, 'Not run');
  });

  it("explains the reviewer's checked figures", () => {
    const check = { claim: 'LTM EBITDA $58.1M', found: '$58.0M at 2026-09-30', via: 'golden_numeric EBITDA_LTM', verdict: 'differs' as const };
    assert.match(claimHow(check, 'Bottom line').formula, /"Bottom line"/);
    assert.equal(foundHow(check).rows?.[0].value, 'golden_numeric EBITDA_LTM');
    assert.match(foundHow(check).rows?.[1].value ?? '', /^Differs/);
  });
});
