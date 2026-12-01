import { describe, expect, it } from 'vitest';
import { compileExpressionText } from './expression-text';
import { evalExpression, type Expression } from './expression-library';

describe('expression text', () => {
  it('compiles a calculated attribute as it always has', () => {
    expect(compileExpressionText('QUANTITY * PRICE')).toEqual({ op: 'mul', args: [{ ref: 'QUANTITY' }, { ref: 'PRICE' }] });
    expect(evalExpression(compileExpressionText('ROUND(A / B, 2)') as Expression, { A: 10, B: 3 })).toBe(3.33);
  });

  it('keeps dotted names and comparisons off unless asked for', () => {
    expect(() => compileExpressionText('positions.MARKET_VALUE')).toThrow();
    expect(() => compileExpressionText('A > B')).toThrow();
  });

  it('reads dotted names for report formulas', () => {
    expect(compileExpressionText('SUM(positions.MARKET_VALUE) / statement.NAV_BS_NET_ASSETS', { dottedNames: true })).toEqual({
      op: 'div',
      args: [{ fn: 'SUM', args: [{ ref: 'positions.MARKET_VALUE' }] }, { ref: 'statement.NAV_BS_NET_ASSETS' }],
    });
    expect(compileExpressionText('positions.iss.SECTOR', { dottedNames: true })).toEqual({ ref: 'positions.iss.SECTOR' });
  });

  it('reads comparisons and logic, lower in precedence than arithmetic', () => {
    expect(compileExpressionText('A + 1 >= B AND C <> "x" OR D', { comparisons: true })).toEqual({
      fn: 'OR',
      args: [
        {
          fn: 'AND',
          args: [
            { fn: 'GE', args: [{ op: 'add', args: [{ ref: 'A' }, { const: 1 }] }, { ref: 'B' }] },
            { fn: 'NE', args: [{ ref: 'C' }, { const: 'x' }] },
          ],
        },
        { ref: 'D' },
      ],
    });
    expect(compileExpressionText('IF(A < 0, "fell", "rose")', { comparisons: true })).toEqual({
      fn: 'IF',
      args: [{ fn: 'LT', args: [{ ref: 'A' }, { const: 0 }] }, { const: 'fell' }, { const: 'rose' }],
    });
  });
});
