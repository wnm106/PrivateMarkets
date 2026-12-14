import { describe, expect, it } from 'vitest';
import { deskJournalLines, formLinesOf, journalDesk, journalDeskTabs, parseJournalCsv, waitsForApproval, JOURNAL_ITEMS, type DeskJournal, type JournalDeskView } from './journal-desk';

const ACCOUNTS = [
  { code: '1000', name: 'Cash' },
  { code: '1100', name: 'Interest receivable', isControl: true },
  { code: '1200', name: 'Cost', isControl: true },
  { code: '6000', name: 'Expenses', isHeader: true },
  { code: '6100', name: 'Audit fees' },
  { code: '2100', name: 'Accrued expenses' },
];

const journal = (over: Partial<DeskJournal>): DeskJournal => ({
  key: 'mj:1', bookId: 'B1', date: '2026-11-30', description: 'Audit accrual', status: 'ACTIVE', version: 1, debits: 5000, currency: 'EUR', positionId: null,
  basis: null, reversesOn: null, reversalOf: null, autoReversal: false, adjustment: false, scheduleId: null, batch: null, templateKey: null, recordedAt: '2026-11-30T10:00:00Z',
  lines: [{ account: '6100', amount: 5000, name: 'Audit fees' }, { account: '2100', amount: -5000, name: 'Accrued expenses' }], documents: [],
  enteredBy: 'u1', enteredByName: 'Ann', enteredAt: '2026-11-30T10:00:00Z', approvedByName: null, approvedAt: null, rejectedByName: null, rejectionNote: null,
  voidedByName: null, voidedAt: null, voidReason: null, ...over,
});

function view(over: Partial<JournalDeskView> = {}, me = 'u2'): JournalDeskView {
  return {
    date: '2026-12-14',
    desk: {
      to: '2026-12-14', knowledge: null, me, adjustable: ['1100'],
      settings: [{ clientId: 'C1', approvalRequired: true, journalApprovalOver: 1000, canChange: true }],
      books: [{ bookId: 'B1', clientId: 'C1', canManage: true, canApprove: true, bases: ['GAAP', 'CASH'], startsOn: '2026-01-01', lockedThrough: '2026-10-31', positions: ['P1'] }],
      count: 3,
      journals: [
        journal({ key: 'mj:1' }),
        journal({ key: 'mj:2', status: 'PROPOSED', description: 'Legal' }),
        journal({ key: 'mj:3', status: 'CANCELLED', rejectedByName: 'Bob', rejectionNote: 'Wrong account', enteredBy: 'u2' }),
      ],
      scheduled: [journal({ key: 'mj:1:rev', date: '2027-01-01', reversalOf: 'mj:1', autoReversal: true, description: 'Reversal: Audit accrual' })],
      drafts: [{ id: 'd1', bookId: 'B1', date: null, description: '', lines: [], options: {}, createdBy: me, createdByName: 'Me', updatedAt: '2026-12-01T00:00:00Z', documents: [] }],
      templates: [],
    },
    schedules: [{
      id: 's1', clientId: 'C1', bookId: 'B1', name: 'Audit', kind: 'FIXED', debitAccount: '6100', creditAccount: '2100', amount: 1000, frequency: 'MONTHLY', startsOn: '2026-10-01', endsOn: null,
      cap: null, basis: null, currency: null, status: 'ACTIVE', note: null, enteredBy: 'u1', enteredByName: 'Ann', enteredAt: '2026-10-01T00:00:00Z', decidedByName: 'Bob', decidedAt: null,
      decisionNote: null, endedByName: null, endReason: null, stoppedOn: null, canManage: true,
      periods: [
        { periodEnd: '2026-10-31', amount: 1000, booked: 'ACTIVE', key: 'k1' },
        { periodEnd: '2026-11-30', amount: 1000, booked: null, key: 'k2' },
        { periodEnd: '2026-12-31', amount: 1000, booked: null, key: 'k3' },
      ],
    }],
    pending: [{ id: 'p1', clientId: 'C1', bookId: 'B1', kind: 'CAPITAL_EVENT', summary: 'Call 1m', date: '2026-12-01', amount: 1000000, status: 'PROPOSED', enteredBy: 'u1', enteredByName: 'Ann', enteredAt: '2026-12-01T00:00:00Z', decidedByName: null, decidedAt: null, note: null, canManage: true, canApprove: true }],
    names: { B1: 'Fund One', P1: 'Loan A' },
    currencies: { B1: 'EUR' },
    accounts: ACCOUNTS,
    ...over,
  };
}

describe('journal desk', () => {
  it('says where each journal stands and what the reader may do', () => {
    const desk = journalDesk(view())!;
    const byKey = Object.fromEntries(desk.journals.map((row) => [row.key, row]));
    expect(byKey['mj:1'].standing).toBe('BOOKED');
    // Already reversed by its automatic reversal: no second reversal.
    expect(byKey['mj:1'].actions).toEqual(['VOID', 'COPY']);
    expect(byKey['mj:2'].actions).toEqual(['APPROVE', 'REJECT', 'COPY']);
    expect(byKey['mj:3'].standing).toBe('REJECTED');
    expect(byKey['mj:1:rev'].standing).toBe('SCHEDULED');
    expect(byKey['mj:1:rev'].actions).toEqual([]);
    expect(desk.books[0]).toMatchObject({ name: 'Fund One', currency: 'EUR', positions: [{ positionId: 'P1', name: 'Loan A' }] });
  });

  it('keeps the entrant from approving their own journal', () => {
    const desk = journalDesk(view({}, 'u1'))!;
    const row = desk.journals.find((item) => item.key === 'mj:2')!;
    expect(row.actions).toEqual(['VOID', 'COPY']);
    expect(desk.inbox.myWaiting.map((item) => item.key)).toEqual(['mj:2']);
    expect(desk.inbox.myPostings).toHaveLength(1);
    expect(desk.inbox.postingsToApprove).toHaveLength(0);
  });

  it('lists the inbox: approvals, rejections, drafts and periods due', () => {
    const desk = journalDesk(view())!;
    expect(desk.inbox.waitingForMe.map((row) => row.key)).toEqual(['mj:2']);
    expect(desk.inbox.rejectedMine.map((row) => row.key)).toEqual(['mj:3']);
    expect(desk.inbox.drafts).toHaveLength(1);
    expect(desk.inbox.postingsToApprove[0].actions).toEqual(['APPROVE', 'REJECT']);
    const schedule = desk.schedules[0];
    expect(schedule).toMatchObject({ dueCount: 1, dueTotal: 1000, bookedCount: 1, bookedTotal: 1000, nextPeriod: { periodEnd: '2026-12-31', amount: 1000 } });
    expect(schedule.actions).toEqual(['END', 'BOOK_DUE']);
  });

  it('publishes every tab, null data before the read', () => {
    const empty = journalDeskTabs(null);
    expect(Object.keys(empty)).toEqual([...JOURNAL_ITEMS]);
    expect(Object.values(empty).every((tab) => tab.data === null && tab.label && tab.purpose)).toBe(true);
    const tabs = journalDeskTabs(view());
    expect((tabs.inbox.data as { counts: Record<string, number> }).counts).toMatchObject({ journalsToApprove: 1, postingsToApprove: 1, schedulesDue: 1, drafts: 1, rejected: 1 });
    expect((tabs.adjust.data as { adjustableAccounts: unknown[] }).adjustableAccounts).toEqual([{ code: '1100', name: 'Interest receivable' }]);
    expect((tabs.history.data as { count: number }).count).toBe(3);
  });
});

describe('journal form lines', () => {
  const line = (account: string, debit: string, credit: string, position = '') => ({ account, debit, credit, position });
  it('books a balanced journal on accounts that take postings', () => {
    const out = deskJournalLines([line('6100', '500', ''), line('2100', '', '500')], ACCOUNTS);
    expect(out.problem).toBeNull();
    expect(out.lines).toEqual([{ account: '6100', amount: 500 }, { account: '2100', amount: -500 }]);
  });
  it('refuses a control account outside an adjustment, and an unbalanced journal', () => {
    expect(deskJournalLines([line('1100', '5', ''), line('1000', '', '5')], ACCOUNTS).problem).toMatch(/control account/);
    expect(deskJournalLines([line('6000', '5', ''), line('1000', '', '5')], ACCOUNTS).problem).toMatch(/heading/);
    expect(deskJournalLines([line('6100', '5', ''), line('2100', '', '4')], ACCOUNTS).problem).toMatch(/does not balance/);
  });
  it('lets an adjustment move an adjustable control account by position', () => {
    const adjust = { adjustable: ['1100'] };
    expect(deskJournalLines([line('1100', '', '5'), line('6100', '5', '')], ACCOUNTS, adjust).problem).toMatch(/which position/);
    expect(deskJournalLines([line('1200', '', '5', 'P1'), line('6100', '5', '')], ACCOUNTS, adjust).problem).toMatch(/control account/);
    expect(deskJournalLines([line('6100', '5', ''), line('2100', '', '5')], ACCOUNTS, adjust).problem).toMatch(/at least one position/);
    const ok = deskJournalLines([line('1100', '', '5', 'P1'), line('6100', '5', '')], ACCOUNTS, adjust);
    expect(ok.problem).toBeNull();
    expect(ok.lines[0]).toEqual({ account: '1100', amount: -5, position: 'P1', subledger: true });
  });
  it('turns lines back into a form, and round for a reversal', () => {
    expect(formLinesOf([{ account: '6100', amount: 5 }, { account: '2100', amount: -5 }], true)).toEqual([
      { account: '6100', debit: '', credit: '5', memo: '', position: '' },
      { account: '2100', debit: '5', credit: '', memo: '', position: '' },
    ]);
  });
});

describe('journal files', () => {
  it('groups rows into journals by ref', () => {
    const csv = 'Ref,Date,Description,Account,Debit,Credit,Memo,Basis,Reverses On\nA1,2026-11-30,Audit,6100,"1,000.00",,Q4,gaap,2026-12-01\nA1,2026-11-30,,2100,,1000,,,\nA2,2026-11-30,Legal,6100,250,,,,\nA2,2026-11-30,Legal,1000,,250,,,\n';
    const out = parseJournalCsv(csv, ACCOUNTS);
    expect(out.problems).toEqual([]);
    expect(out.journals).toHaveLength(2);
    expect(out.journals[0]).toMatchObject({ ref: 'A1', description: 'Audit', options: { basis: 'GAAP', reversesOn: '2026-12-01' } });
    expect(out.journals[0].lines).toEqual([{ account: '6100', amount: 1000, memo: 'Q4' }, { account: '2100', amount: -1000 }]);
    expect(out).toMatchObject({ lines: 4, debits: 1250 });
  });
  it('lists every problem with its row', () => {
    const csv = 'ref,date,description,account,debit,credit\nA1,30/11/2026,Audit,6100,5,\nA2,2026-11-30,X,1100,5,\nA3,2026-11-30,Y,6100,5,\nA3,2026-11-30,Y,2100,,4\n';
    const out = parseJournalCsv(csv, ACCOUNTS);
    expect(out.problems).toEqual([
      'Row 2: the date 30/11/2026 is not YYYY-MM-DD.',
      'Row 3: 1100 takes no postings by hand.',
      'Journal A3: does not balance by 1.00.',
    ]);
    expect(parseJournalCsv('ref,date\n', ACCOUNTS).problems[0]).toBe('The file has no description column.');
  });
});

describe('waitsForApproval', () => {
  it('reads a posting kept for a second person', () => {
    expect(waitsForApproval({ status: 'PROPOSED', pendingId: 'p1' })).toMatch(/Journals > Inbox/);
    expect(waitsForApproval({ status: 'ACTIVE' })).toBeNull();
    expect(waitsForApproval(null)).toBeNull();
  });
});
