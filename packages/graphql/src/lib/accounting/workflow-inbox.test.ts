import { describe, expect, it } from 'vitest';
import { overlappingTerms, workflowInbox, type InboxInput } from './workflow-inbox';
import { booksNotManaged, checksOf, historyOf, summaryOf, workflowTabs, type WorkflowsView } from './workflow-tabs';
import { lockedOver, workflowInputOf, type WorkflowBatch } from './workflow-store';
import { planPaydown, type ContractOnFile, type Holding, type RollCandidate } from './workflows';
import type { AccountingBookSummary } from './tabs';

const contract = (id: string, attributes: Record<string, string>, securityId = 'S1'): ContractOnFile => ({
  id, name: id, securityId, securityName: securityId === 'S1' ? 'Bluewater Marine' : 'Quillon Health', maturityDate: '2031-07-31', attributes, bookIds: ['B1'],
});
const book = (bookId: string, name: string, extra: Partial<AccountingBookSummary> = {}): AccountingBookSummary => ({
  bookId, bookCode: bookId, bookName: name, basis: 'GAAP', mode: 'SHADOW', startsOn: '2025-12-31', lockedThrough: null, positionOverrides: 0,
  lastRun: { finishedAt: '2026-12-07T08:00:00Z', events: 10, entries: 20, adjustments: 0, flags: 0 }, eventsSinceRun: 0, canManage: true, ...extra,
});
const batch = (id: string, extra: Partial<WorkflowBatch> = {}): WorkflowBatch => ({
  id, kind: 'GLOBAL_PAYDOWN', title: `Paydown ${id}`, effectiveDate: '2026-12-04', params: { securityId: 'S1' }, legs: [], records: { created: [], changed: [] }, bookIds: ['B1'],
  status: 'BOOKED', error: null, createdBy: null, createdByName: 'Bill', createdAt: '2026-12-04T17:21:00Z', bookedAt: '2026-12-04T17:21:00Z',
  rolledBackBy: null, rolledBackByName: null, rolledBackAt: null, rollbackReason: null, rollbackRecords: null, ...extra,
});
const roll = (contractId: string, endDate: string): RollCandidate => ({
  contractId, contractName: contractId, securityId: 'S2', securityName: 'Quillon Health', label: 'SOFR + 7.50%', effectiveDate: '2026-09-30', endDate,
  baseRate: 'SOFR_COMPOUNDED', fixing: 3.9, spreadBps: 750, resetMonths: 3, nextEnd: '2027-03-31', bookIds: ['B1'],
});

const input = (extra: Partial<InboxInput> = {}): InboxInput => ({
  date: '2026-12-07',
  books: [book('B1', 'Halyard SCF II', { lastRun: { finishedAt: '2026-12-07T08:00:00Z', events: 1, entries: 1, adjustments: 0, flags: 39 } }), book('B2', 'Bond Test Fund')],
  facilities: [{ securityId: 'S1', holders: [{ bookId: 'B1' }] }, { securityId: 'S2', holders: [{ bookId: 'B1' }, { bookId: 'B1' }] }],
  contracts: [],
  rolls: [roll('C9', '2026-12-31')],
  receivables: [
    { bookId: 'B1', bookName: 'Halyard SCF II', positionId: 'P1', securityId: 'S3', securityName: 'Atlas Industrial Rentals', basis: 'GAAP', interestReceivable: -118800 },
    { bookId: 'B1', bookName: 'Halyard SCF II', positionId: 'P1', securityId: 'S3', securityName: 'Atlas Industrial Rentals', basis: 'CASH', interestReceivable: -10 },
    { bookId: 'B1', bookName: 'Halyard SCF II', positionId: 'P2', securityId: 'S1', securityName: 'Bluewater Marine', basis: 'GAAP', interestReceivable: 371841.66 },
  ],
  batches: [batch('X1', { status: 'ROLLED_BACK', rolledBackAt: '2026-12-04T17:22:00Z', rollbackReason: 'Test of the workflow rollback' })],
  ...extra,
});

describe('overlapping terms', () => {
  it('flags two live contracts in one currency that cover the same days, and leaves an open-ended one alone', () => {
    const pairs = overlappingTerms([
      contract('A', { CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_END_DATE: '2026-12-31' }),
      contract('B', { CONTRACT_EFFECTIVE_DATE: '2026-10-01', CONTRACT_END_DATE: '2027-03-31' }),
      contract('C', { CONTRACT_EFFECTIVE_DATE: '2027-03-31' }),
      contract('D', { CONTRACT_EFFECTIVE_DATE: '2026-10-01', CONTRACT_END_DATE: '2026-12-31', CONTRACT_STATUS: 'CANCELLED' }),
      contract('E', { CONTRACT_EFFECTIVE_DATE: '2026-10-01', CONTRACT_END_DATE: '2026-12-31', CONTRACT_KIND: 'ADJUSTMENT' }),
      contract('F', { CONTRACT_EFFECTIVE_DATE: '2026-10-01', CONTRACT_END_DATE: '2026-12-31', CONTRACT_CURRENCY: 'EUR' }),
    ]);
    expect(pairs.map((pair) => [pair.first.id, pair.second.id, pair.from, pair.to, pair.days])).toEqual([['A', 'B', '2026-10-01', '2026-12-31', 91]]);
  });
});

describe('workflow inbox', () => {
  it('lists a roll due, one negative accrual per position, and the flags by book', () => {
    const inbox = workflowInbox(input());
    expect(inbox.attention.map((row) => row.label)).toEqual(['Roll due', 'Negative accrual', 'Flags']);
    expect(inbox.attention[0]).toMatchObject({ due: '2026-12-31 · 24 days', next: { label: 'Start contract roll', target: { kind: 'workflow', workflow: 'CONTRACT_ROLL', contractId: 'C9' } } });
    expect(inbox.attention[1].why).toContain('(118,800.00)');
    expect(inbox.attention[1].next.target).toEqual({ kind: 'position', bookId: 'B1', positionId: 'P1', tab: 'accruals' });
    expect(inbox.attention[2].subject).toBe('Halyard SCF II · 39');
    expect(inbox.tiles).toMatchObject({ dueIn30Days: { count: 1 }, needsReview: { count: 2 }, drafts: { count: 0 }, standing: { count: 0 }, rolledBack: { count: 1 } });
  });

  it('counts each book\'s facilities once, and a book holding none as nil', () => {
    const inbox = workflowInbox(input());
    expect(inbox.books.map((row) => [row.book, row.facilities, row.flags])).toEqual([['Bond Test Fund', 0, 0], ['Halyard SCF II', 2, 39]]);
  });

  it('marks a roll that has ended with nothing after it as overdue', () => {
    const inbox = workflowInbox(input({ rolls: [roll('C1', '2026-11-30')] }));
    expect(inbox.attention[0]).toMatchObject({ signal: 'ROLL_OVERDUE', daysLeft: -7 });
  });

  it('gives the last booking of each workflow on its card', () => {
    const inbox = workflowInbox(input());
    expect(inbox.starts.find((row) => row.kind === 'GLOBAL_PAYDOWN')?.last).toMatchObject({ status: 'rolled back', day: '2026-12-04' });
    expect(inbox.starts.find((row) => row.kind === 'CONTRACT_ROLL')?.due).toEqual({ count: 1, by: '2027-01-06' });
  });
});

const holding = (positionId: string, face: number): Holding => ({
  bookId: 'B1', bookName: 'Halyard SCF II', bookCode: 'B1', positionId, positionName: positionId, securityId: 'S1', securityName: 'Bluewater Marine', securityCode: 'BW', currency: 'USD', face,
  bases: [{ basis: 'GAAP', face, cost: face, amortization: 0, unrealized: -50, interestReceivable: 0 }],
});

describe('checks and history', () => {
  const view = (extra: Partial<WorkflowsView> = {}): WorkflowsView => {
    const inbox = workflowInbox(input({ contracts: [
      contract('A', { CONTRACT_EFFECTIVE_DATE: '2026-01-01', CONTRACT_END_DATE: '2026-12-31' }),
      contract('B', { CONTRACT_EFFECTIVE_DATE: '2026-10-01', CONTRACT_END_DATE: '2027-03-31' }),
    ] }));
    return {
      date: '2026-12-07', books: [], facilities: [], rolls: [], window: { from: '2026-10-23', to: '2027-01-21' },
      batches: [...input().batches], inbox, locks: [{ bookId: 'B1', bookName: 'Halyard SCF II', basis: 'GAAP', lockedThrough: null, lastRunOn: '2026-12-07' }],
      approval: [], approvers: [], ...extra,
    };
  };
  const plan = planPaydown({ securityId: 'S1', date: '2026-12-07', amount: 1_000_000 }, [holding('P2', 25_300_000)], { name: 'Bluewater Marine', outstandingOnFile: null });

  it('says the period is open, the day is already computed, the facility overlaps and a like booking was rolled back', () => {
    const texts = checksOf(plan, view()).map((row) => `${row.level}: ${row.text}`);
    expect(texts.some((line) => line.startsWith('ok: Period open'))).toBe(true);
    expect(texts.some((line) => line.startsWith('warn: 2026-12-07 is already computed'))).toBe(true);
    expect(texts.some((line) => line.includes('overlapping contracts'))).toBe(true);
    expect(texts.some((line) => line.includes('was booked and rolled back on 2026-12-04'))).toBe(true);
  });

  it('warns that a locked day can never be rolled back, and the summary says rollback is closed', () => {
    const locked = view({ locks: [{ bookId: 'B1', bookName: 'Halyard SCF II', basis: 'GAAP', lockedThrough: '2026-12-31', lastRunOn: null }] });
    expect(checksOf(plan, locked).some((row) => row.level === 'warn' && row.text.includes('can never be rolled back'))).toBe(true);
    expect(summaryOf(plan, locked).rollback).toBe('Closed: 2026-12-07 is locked');
    expect(summaryOf(plan, view())).toMatchObject({ cashIn: 1_000_000, booksTouched: 1, rollback: 'Open until 2026-12-07 locks' });
  });

  it('refuses a rollback over a locked day, on an engine basis only', () => {
    const books = [{ bookId: 'B1', bookName: 'H', basis: 'GAAP', mode: 'SHADOW', lockedThrough: '2026-12-04' }, { bookId: 'B1', bookName: 'H', basis: 'TAX', mode: 'REPORTING_ONLY', lockedThrough: '2026-12-31' }];
    expect(lockedOver(books, { bookIds: ['B1'], effectiveDate: '2026-12-04' }).map((row) => row.basis)).toEqual(['GAAP']);
    expect(lockedOver(books, { bookIds: ['B1'], effectiveDate: '2026-12-05' })).toEqual([]);
  });

  it('works out the median time to rollback and publishes all seven tabs', () => {
    expect(historyOf(view()).tiles.medianMinutesToRollback).toEqual({ minutes: 1, min: 1, max: 1 });
    const tabs = workflowTabs(view(), plan);
    expect(Object.keys(tabs)).toEqual(['inbox', 'newLoan', 'globalPaydown', 'contractRoll', 'crossTransfer', 'restructuring', 'interestShortfall', 'nonAccrual', 'history']);
    expect((tabs.globalPaydown.data as { check: { checks: unknown[] } }).check.checks.length).toBeGreaterThan(0);
    expect(Object.values(workflowTabs(null)).every((tab) => tab.data === null)).toBe(true);
  });
});

describe('drafts and maker-checker', () => {
  const batches = [
    batch('D1', { status: 'DRAFT', isMine: true, input: { kind: 'GLOBAL_PAYDOWN', input: {} } }),
    batch('D2', { status: 'DRAFT', isMine: true, requestedAt: '2026-12-06T10:00:00Z', decisionNote: 'Wrong amount', decidedByName: 'Dana' }),
    batch('A1', { status: 'AWAITING_APPROVAL', createdByName: 'Sam', canApprove: true, approverName: 'Bill', requestedAt: '2026-12-07T09:00:00Z' }),
    batch('A2', { status: 'AWAITING_APPROVAL', isMine: true, canApprove: false }),
    batch('B1', { createdBy: 'u1', approvedBy: 'u2', approvedByName: 'Dana' }),
    batch('B2', { createdBy: 'u1' }),
    batch('R1', { status: 'ROLLED_BACK', rolledBackAt: '2026-12-04T17:30:00Z', input: { kind: 'GLOBAL_PAYDOWN', input: {} } }),
  ];

  it('counts your drafts and every booking awaiting approval, and lists what is yours to approve or was sent back', () => {
    const inbox = workflowInbox(input({ batches, approvalRequired: true }));
    expect(inbox.tiles.drafts.count).toBe(2);
    expect(inbox.tiles.awaitingApproval).toMatchObject({ count: 2, yours: 1, on: true });
    expect(inbox.attention.slice(0, 2).map((row) => [row.signal, row.subject])).toEqual([['AWAITING_APPROVAL', 'Paydown A1'], ['SENT_BACK', 'Paydown D2']]);
    expect(inbox.attention[0].next.target).toEqual({ kind: 'workflow', workflow: 'GLOBAL_PAYDOWN', batchId: 'A1' });
    // Drafts and bookings awaiting approval are not bookings: not standing, not recent.
    expect(inbox.tiles.standing.count).toBe(2);
    expect(inbox.recent.map((row) => row.id)).not.toContain('D1');
  });

  it('counts bookings a second person approved, offers to reopen a rolled back booking with inputs, and keeps open ones out of the tiles', () => {
    const inbox = workflowInbox(input({ batches }));
    const shown: WorkflowsView = {
      date: '2026-12-07', books: [], facilities: [], rolls: [], window: { from: '2026-10-23', to: '2027-01-21' }, batches, inbox, locks: [],
      approval: [{ clientId: 'C', approvalRequired: true, canChange: true, updatedAt: null, updatedByName: null }], approvers: [{ userId: 'u2', name: 'Dana', clientId: 'C' }],
    };
    const history = historyOf(shown);
    expect(history.tiles.bookings.count).toBe(3);
    expect(history.tiles.approvedBySecondPerson).toMatchObject({ count: 1, of: 3, on: true });
    expect(history.bookings.find((row) => row.id === 'R1')?.reopenable).toBe(true);
    expect(history.bookings.find((row) => row.id === 'A1')).toMatchObject({ open: true, status: 'Awaiting approval', canApprove: true });
    expect(summaryOf(plan(), shown).approver).toBe('A second person: ask for approval');
    const approve = (workflowTabs(shown).globalPaydown.data as { approve: { makerChecker: boolean; awaitingApproval: unknown[]; yourDrafts: unknown[] } }).approve;
    expect(approve).toMatchObject({ makerChecker: true });
    expect([approve.awaitingApproval.length, approve.yourDrafts.length]).toEqual([2, 2]);
  });
});

function plan() {
  return planPaydown({ securityId: 'S1', date: '2026-12-07', amount: 1_000_000 }, [holding('P2', 25_300_000)], { name: 'Bluewater Marine', outstandingOnFile: null });
}

describe('what the assistant checks before it offers to book', () => {
  it('names the books a plan touches that the reader may not book on', () => {
    const books = [
      { bookId: 'B1', bookCode: 'B1', bookName: 'Halyard SCF II', bases: ['GAAP'], canManage: true, lockedThrough: null },
      { bookId: 'B2', bookCode: 'B2', bookName: 'Bond Test Fund', bases: ['GAAP'], canManage: false, lockedThrough: null },
    ];
    const leg = (bookId: string, bookName: string) => ({ key: bookId, bookId, bookName, positionId: null, positionName: '', securityName: '', what: '', face: null, amount: null, sharePct: null, detail: null });
    expect(booksNotManaged({ bookIds: ['B1'], legs: [leg('B1', 'Halyard SCF II')] }, { books })).toEqual([]);
    expect(booksNotManaged({ bookIds: ['B1', 'B2'], legs: [] }, { books })).toEqual(['Bond Test Fund']);
    // A book the reader cannot see at all is named from the plan's own leg, else by its id.
    expect(booksNotManaged({ bookIds: ['B3', 'B4'], legs: [leg('B3', 'Hidden Fund')] }, { books })).toEqual(['Hidden Fund', 'B4']);
  });

  it('takes a workflow by its kind and input, and refuses one that is not a workflow or is missing its lists', () => {
    expect(workflowInputOf('GLOBAL_PAYDOWN', { securityId: 'S1', date: '2026-12-04', amount: 100 })).toEqual({ kind: 'GLOBAL_PAYDOWN', input: { securityId: 'S1', date: '2026-12-04', amount: 100 } });
    expect(() => workflowInputOf('MAGIC', {})).toThrow(/no workflow MAGIC/);
    expect(() => workflowInputOf('GLOBAL_PAYDOWN', null)).toThrow(/input/);
    expect(() => workflowInputOf('CONTRACT_ROLL', {})).toThrow(/rolls/);
    expect(() => workflowInputOf('CROSS_TRANSFER', { fromBookId: 'B1' })).toThrow(/items/);
  });
});
