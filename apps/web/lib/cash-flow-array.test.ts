import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { excelFormula, excelText, orderFlows } from './cash-flow-array';

const flows = [
  { date: '2025-06-30', amount: 4.25, label: 'Interest', sub: 'Loan B' },
  { date: '2024-01-15', amount: -100, label: 'Purchase', sub: 'Loan A' },
  { date: '2025-06-30', amount: -20, label: '=Draw', sub: 'Loan\tB\nsleeve' },
];

describe('cash flow array', () => {
  it('runs in date order, money in first on a shared day', () => {
    assert.deepEqual(orderFlows(flows).map((flow) => flow.amount), [-100, -20, 4.25]);
  });

  it('pastes as dates and unrounded amounts under one header, with no cell read as a formula', () => {
    assert.deepEqual(excelText(flows).split('\r\n'), [
      'Date\tAmount\tCash flow\tRecord',
      '2024-01-15\t-100\tPurchase\tLoan A',
      "2025-06-30\t-20\t'=Draw\tLoan B sleeve",
      '2025-06-30\t4.25\tInterest\tLoan B',
    ]);
  });

  it('gives the formula over exactly the pasted rows', () => {
    assert.equal(excelFormula(flows.length), '=XIRR(B2:B4, A2:A4)');
    assert.equal(excelFormula(flows.length, 'MOIC'), '=SUMIF(B2:B4,">0")/-SUMIF(B2:B4,"<0")');
  });
});
