import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cashFlowFunction, cashFlowLines, formatReturn, type ListedCashFlow } from './calc-cash-flows';

const base = {
  recordId: 'r1', recordName: 'Loan A', recordDomainCode: 'POSITION',
  attributeCode: 'MARKET_VALUE', attributeName: 'Market Value', dateAttributeCode: null, dateAttributeName: null,
};

describe('calculation cash flows', () => {
  it('knows which formulas are solved from cash flows', () => {
    assert.equal(cashFlowFunction({ fn: 'XIRR', args: [] }), 'XIRR');
    assert.equal(cashFlowFunction('{"fn":"moic"}'), 'MOIC');
    assert.equal(cashFlowFunction({ op: 'add', args: [] }), null);
    assert.equal(cashFlowFunction(null), null);
  });

  it('writes a return as a percent or a multiple', () => {
    assert.equal(formatReturn('0.1130330460', 'XIRR'), '11.3%');
    assert.equal(formatReturn('1.2', 'MOIC'), '1.20x');
    assert.equal(formatReturn('0.5', null), '');
  });

  it('names a period value by its date, and reads it on that date', () => {
    const flows: ListedCashFlow[] = [{ ...base, kind: 'OPENING', date: '2025-12-31', amount: -100 }];
    const [line] = cashFlowLines(flows, '2026-12-01');
    assert.equal(line.label, 'Opening market value');
    assert.equal(line.sub, 'Loan A');
    assert.equal(line.source?.asOfDate, '2025-12-31');
    assert.equal(line.dateSource, undefined);
  });

  it('ties a flow and its date to the record, read at the period end', () => {
    const flows: ListedCashFlow[] = [{
      ...base, kind: 'FLOW', date: '2026-03-31', amount: 4, recordId: 'c1', recordDomainCode: 'CASH_FLOW',
      attributeCode: 'CASHFLOW_INVESTOR_AMOUNT', attributeName: 'Investor Amount', dateAttributeCode: 'CASHFLOW_DATE', dateAttributeName: 'Date',
    }];
    const [line] = cashFlowLines(flows, '2026-12-01');
    assert.equal(line.label, 'Investor Amount');
    assert.deepEqual([line.source?.entityId, line.source?.attributeCode, line.source?.asOfDate], ['c1', 'CASHFLOW_INVESTOR_AMOUNT', '2026-12-01']);
    assert.equal(line.dateSource?.attributeCode, 'CASHFLOW_DATE');
  });
});
