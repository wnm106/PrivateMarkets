import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isCalculationUnused, unusedCalculationReason } from './calc-outcome';

describe('whether the record uses the calculation', () => {
  it('does not when another source supplies the value', () => {
    assert.equal(isCalculationUnused('8246576.18', 'internal'), true);
    assert.equal(isCalculationUnused('10', 'manual'), true);
  });

  it('does when the calculation supplies the value', () => {
    assert.equal(isCalculationUnused('10', 'derived'), false);
    assert.equal(isCalculationUnused('10', 'CALCULATED'), false);
  });

  it('has nothing to set it aside when the record has no value', () => {
    assert.equal(isCalculationUnused('—', 'manual'), false);
    assert.equal(isCalculationUnused('', 'internal'), false);
    assert.equal(isCalculationUnused('10', ''), false);
  });
});

describe('why the calculation is not used', () => {
  const source = { sourceCode: 'internal', sourceName: 'Internal Systems' };

  it('names the inputs with no stored value', () => {
    const components = [
      { attributeName: 'Share / Unit Quantity', value: null },
      { attributeName: 'Price', value: '' },
    ];
    assert.equal(
      unusedCalculationReason({ components, formulaValue: '', ...source }),
      'Share / Unit Quantity and Price have no stored value, so the formula has no result.',
    );
    assert.equal(
      unusedCalculationReason({ components: [components[1], { attributeName: 'Units', value: '5' }], formulaValue: '', ...source }),
      'Price has no stored value, so the formula has no result.',
    );
  });

  it('names an input read from many records once, and only when none has a value', () => {
    const blank = { attributeName: 'Market Value', value: null };
    assert.equal(
      unusedCalculationReason({ components: [blank, blank], formulaValue: '', ...source }),
      'Market Value has no stored value, so the formula has no result.',
    );
    assert.equal(
      unusedCalculationReason({ components: [blank, { attributeName: 'Market Value', value: '1' }], formulaValue: '', ...source }),
      'The formula has no result for this date.',
    );
  });

  it('gives the result the record sets aside', () => {
    assert.equal(
      unusedCalculationReason({ components: [], formulaValue: '90', sourceCode: 'manual', sourceName: 'Manual Entry' }),
      'A manual entry overrides the calculation. The formula works out to 90, which this record does not use.',
    );
    assert.equal(
      unusedCalculationReason({ components: [], formulaValue: '90', ...source }),
      'The record takes its value from Internal Systems. The formula works out to 90, which this record does not use.',
    );
  });
});
