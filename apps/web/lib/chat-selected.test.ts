import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitScreenJson } from './screen-fit';
import { selectedValueBlock, splitSelected } from './chat-selected';

const selected = {
  key: 'stmt-1:DEPRECIATION_AMORTIZATION',
  label: 'Depreciation and amortization · Brightwater Health Jun 2026',
  record: 'Brightwater Health Jun 2026',
  entityId: 'stmt-1',
  attributeCode: 'DEPRECIATION_AMORTIZATION',
  attribute: 'Depreciation and amortization',
  value: '1.2m',
  asOfDate: '2026-12-15',
  knowledgeDate: null,
  sources: {
    prevailingSource: 'Borrower financials pack',
    competingValues: [{ source: 'Borrower financials pack', value: '1.2m', precedenceRank: 1 }],
  },
};

// A deal page publishes every tab (Financials holds every line of every period), past the screen budget
// even after each list is cut to 25 items, so the fitter's last resort cuts the end, where `selected` is.
const bigScreen = {
  page: 'Project Brightwater',
  tabs: Array.from({ length: 16 }, (_, t) => ({
    label: `Tab ${t}`,
    purpose: 'x',
    data: Array.from({ length: 400 }, (_, i) => ({ line: `Line ${i}`, values: Array.from({ length: 40 }, (_, p) => p * i * 1001) })),
  })),
  selected,
};

test('a large screen used to lose the selection to the size cut', () => {
  const { json } = fitScreenJson(bigScreen, 40000);
  assert.equal(json.includes('DEPRECIATION_AMORTIZATION'), false);
});

test('the selection is split out of the screen data and kept whole', () => {
  const { rest, selected: picked } = splitSelected(bigScreen);
  assert.equal('selected' in rest, false);
  const block = selectedValueBlock(picked);
  assert.match(block, /## Selected value: Depreciation and amortization · Brightwater Health Jun 2026/);
  assert.match(block, /Never say that nothing is selected/);
  assert.match(block, /Borrower financials pack/);
  assert.match(block, /get_field_lineage with entityId "stmt-1" and attributeCode "DEPRECIATION_AMORTIZATION"/);
});

test('a worked-out figure is answered from its parts', () => {
  const block = selectedValueBlock({ label: 'Gross MOIC · 1.4x', figure: 'Gross MOIC', value: '1.4x', workedOut: 'Value / In', parts: [{ label: 'In', value: '10' }] });
  assert.match(block, /workedOut and parts/);
  assert.doesNotMatch(block, /get_field_lineage/);
});

test('no selection, no block', () => {
  assert.equal(selectedValueBlock(splitSelected({ page: 'x' }).selected), '');
});
