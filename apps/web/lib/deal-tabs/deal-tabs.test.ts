import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closingFigures, closingTab } from './closing';
import { syndicateBook, syndicateTab } from './syndicate';
import { outcome } from './common';
import { scheduleWindow } from './servicing';

const tranches = [
  { id: 't1', name: 'Term Loan', size: 100, instrumentType: 'LOAN' },
  { id: 't2', name: 'Warrant', size: 5, instrumentType: 'WARRANT', equityLinked: true },
];
const rows = [
  { fundId: 'f1', fundName: 'Fund I', level: 'PORTFOLIO', cells: [{ trancheId: 't1', amount: 40 }] },
  { fundId: 'f1a', fundName: 'Fund I sleeve', level: 'SUB_PORTFOLIO', cells: [{ trancheId: 't1', amount: 40 }] },
];

describe('deal tab stories', () => {
  it('books the syndicate on debt tranches, our hold from portfolios only', () => {
    const book = syndicateBook({
      tranches,
      rows,
      seats: [{ id: 's1', name: 'Bank A', house: false, role: 'Participant', order: 1, documents: 'Not issued', lenderType: 'Bank', funds: [] }],
      orders: [{ id: 'o1', seatId: 's1', trancheId: 't1', ordered: 50, allocated: 30 }],
    });
    assert.equal(book.facility, 100);
    assert.equal(book.ourTotal, 40);
    assert.equal(book.otherTotal, 30);
    assert.equal(book.gap, 30);
    const tab = syndicateTab(book, 'Launched');
    assert.equal(tab.label, 'Syndicate');
    assert.deepEqual((tab.data as { tranches: unknown[] }).tranches, [{ name: 'Term Loan', size: 100, ours: 40, outside: 30, ordered: 90 }]);
  });

  it('counts closing conditions overdue and blocked at the As Of date', () => {
    const conditions = [
      { id: 'c1', title: 'Legal opinion', workstream: 'LEGAL', owner: 'COUNSEL', due: '2026-11-01', status: 'OPEN', link: '', order: 1 },
      { id: 'c2', title: 'KYC', workstream: 'DILIGENCE', owner: 'DEAL_TEAM', due: '2026-12-01', status: 'BLOCKED', link: '', order: 2 },
      { id: 'c3', title: 'Board approval', workstream: 'DILIGENCE', owner: 'DEAL_TEAM', due: '2026-10-01', status: 'COMPLETE', link: '', order: 3 },
    ];
    const flows = [{ id: 'p1', fundName: 'Fund I', cash: 10, line: 5, call: 0, status: 'APPROVED' }];
    const figures = closingFigures({ conditions, flows, closeDate: '2026-11-30', asOfDate: '2026-11-15' });
    assert.equal(figures.overdue, 1);
    assert.equal(figures.blocked, 1);
    assert.equal(figures.complete, 1);
    assert.equal(figures.onTrack, false);
    assert.equal(figures.awayLabel, '15 days away');
    const data = closingTab({ conditions, documents: [], flows, closeDate: '2026-11-30', figures }).data as { funded: number; timing: string };
    assert.equal(data.funded, 15);
    assert.equal(data.timing, '15 days away');
  });

  it('turns a query result into a load outcome', () => {
    assert.deepEqual(outcome({ aborted: true }, () => 1), { aborted: true });
    assert.deepEqual(outcome({ error: { message: 'no' } }, () => 1), { error: 'no' });
    assert.deepEqual(outcome({}, () => 1), { value: 1 });
  });

  it('shows the last year of actual months and two years of forecast once closed', () => {
    assert.deepEqual(scheduleWindow({ closeDate: '2023-10-09', asOfDate: '2026-12-11', live: true }), { months: 63, showFrom: '2025-12' });
    assert.deepEqual(scheduleWindow({ closeDate: '2026-06-15', asOfDate: '2026-12-11', live: true }), { months: 31, showFrom: '2026-06' });
    assert.deepEqual(scheduleWindow({ closeDate: '2027-01-14', asOfDate: '2026-12-11', live: false }), {});
  });
});

describe('compliance tab with nothing saved on the deal', () => {
  it('tells the assistant the funds are scored as they stand, without the deal', async () => {
    const { complianceTab, complianceView, NOTHING_SAVED_NOTE } = await import('./compliance');
    const funds = [{ fundId: 'f1', fundName: 'Harbor Senior Income', parentFundId: null, level: 'PORTFOLIO' }];
    const board = {
      rules: [{ id: 'r1', ruleCode: 'ISSUER', ruleName: 'Issuer cap', ruleCategory: 'CONCENTRATION', resultUnit: 'PERCENT', limitDirection: 'MAX', groupByAttributeCode: null }],
      results: [{ id: 'x1', ruleId: 'r1', anchorEntityId: 'f1', groupByValue: null, computedValue: 0.04, hardLimitValue: 0.05, softLimitValue: null, status: 'PASS' }],
      dealResultIds: [],
      nothingSaved: true,
    } as any;
    const view = complianceView({ board, funds, selectedId: 'f1', query: '', category: 'ALL', bucket: 'all', sort: 'utilisation' });
    const tab = complianceTab({ view });
    assert.equal((tab.data as any).nothingSaved, true);
    assert.equal((tab.data as any).note, NOTHING_SAVED_NOTE);
    assert.equal((tab.data as any).tally.total, 1);
    const saved = complianceTab({ view: complianceView({ board: { ...board, nothingSaved: false }, funds, selectedId: 'f1', query: '', category: 'ALL', bucket: 'all', sort: 'utilisation' }) });
    assert.equal((saved.data as any).note, null);
  });
});
