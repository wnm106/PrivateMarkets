import { describe, expect, it } from 'vitest';
import { computeRun, type RunInputs, type Setup } from './run';
import { manualJournalDraft, manualJournalsStory, type ManualJournalRead } from './manual-journals';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES, STANDARD_ROLES } from './standard-setup';

const journal = (extra: Partial<ManualJournalRead>): ManualJournalRead => ({
  key: 'mj:1', date: '2026-11-20', description: 'Accrue audit fee', status: 'ACTIVE', version: 1, debits: 125.5, positionId: null,
  lines: [{ account: '5000', name: 'Fund expenses', amount: 125.5 }, { account: '2100', name: 'Accrued expenses', amount: -125.5 }],
  enteredBy: 'ann', enteredByName: 'Ann', enteredAt: '2026-11-21T10:00:00Z', approvedByName: null, approvedAt: null, rejectedByName: null, rejectionNote: null, voidedByName: null, voidedAt: null, voidReason: null, ...extra,
});

describe('manualJournalsStory', () => {
  it('is null with nothing read', () => {
    expect(manualJournalsStory(null, null)).toBeNull();
  });

  it('says where each journal stands and what the reader may do', () => {
    const story = manualJournalsStory({ approvalRequired: true, canManage: true, me: 'ann', count: 5, journals: [
      journal({ key: 'a' }),
      journal({ key: 'b', status: 'PROPOSED' }),
      journal({ key: 'c', status: 'PROPOSED', enteredBy: 'bea', enteredByName: 'Bea' }),
      journal({ key: 'd', status: 'CANCELLED', voidedByName: 'Ann', voidReason: 'Booked twice' }),
      journal({ key: 'e', status: 'CANCELLED', rejectedByName: 'Bea', rejectionNote: 'Use 5100' }),
    ] }, '2026-11-30')!;
    expect(story.rows.map((row) => [row.status, row.actions])).toEqual([
      ['Booked', ['VOID']],
      ['Waiting for approval', ['VOID']],
      ['Waiting for approval', ['APPROVE', 'REJECT']],
      ['Voided', []],
      ['Rejected', []],
    ]);
    expect(story.rows[1].waitingOn).toBe('You entered this journal. A second person approves it.');
    expect(story.rows[0]).toMatchObject({ onLockedDay: true, debits: 125.5, lines: [{ account: '5000', debit: 125.5, credit: null }, { account: '2100', debit: null, credit: 125.5 }] });
    expect(story.rows[4].note).toBe('Use 5100');
    expect(story.counts).toEqual({ all: 5, waiting: 2, booked: 1, voided: 2 });
    expect(story.bookedDebits).toBe(125.5);
  });

  it('gives a reader no step', () => {
    const story = manualJournalsStory({ approvalRequired: false, canManage: false, me: 'zed', count: 1, journals: [journal({})] }, null)!;
    expect(story.rows[0].actions).toEqual([]);
    expect(story.rows[0].onLockedDay).toBe(false);
  });
});

describe('manualJournalDraft', () => {
  const chart = [{ code: '5000' }, { code: '2100' }, { code: '1200', isControl: true }, { code: '1', isHeader: true }];
  const line = (account: string, debit = '', credit = '') => ({ account, debit, credit });

  it('turns debits and credits into signed lines that balance', () => {
    expect(manualJournalDraft([line('5000', '125.50'), line('2100', '', '125.5'), line('', '', '')], chart)).toEqual({
      lines: [{ account: '5000', amount: 125.5 }, { account: '2100', amount: -125.5 }], debits: 125.5, credits: 125.5, difference: 0, problem: null,
    });
  });

  it('says what stops a journal', () => {
    expect(manualJournalDraft([line('5000', '10')], chart).problem).toBe('A journal needs at least two lines.');
    expect(manualJournalDraft([line('5000', '10'), line('2100', '', '9')], chart).problem).toBe('The journal does not balance: debits less credits is 1.00.');
    expect(manualJournalDraft([line('1200', '10'), line('2100', '', '10')], chart).problem).toMatch(/control account/);
    expect(manualJournalDraft([line('1', '10'), line('2100', '', '10')], chart).problem).toMatch(/heading/);
    expect(manualJournalDraft([line('9999', '10'), line('2100', '', '10')], chart).problem).toMatch(/not in the chart/);
    expect(manualJournalDraft([line('5000', '10', '10'), line('2100', '', '10')], chart).problem).toMatch(/a debit or a credit, not both/);
  });
});

describe('the engine posts a manual journal as written', () => {
  it('books account codes given as roles, on the day named', () => {
    const setup: Setup = { bases: STANDARD_BASES, eventTypes: STANDARD_EVENT_TYPES, accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP, rules: STANDARD_POSTING_RULES, policies: [], roles: STANDARD_ROLES.map((code) => ({ code, label: code })) };
    const inputs: RunInputs = {
      clientId: 'C1', bookId: 'B1', basis: 'CASH', lockedThrough: null, setup, posted: [],
      coverage: [{ basis: 'CASH', positionId: null, mode: 'SHADOW', startsOn: '2026-01-01' }],
      events: [{ id: 'mj:1', typeCode: 'MANUAL', bookId: 'B1', positionId: null as unknown as string, effectiveDate: '2026-02-10', settleDate: '2026-02-10', amount: 125.5, face: null, currency: 'USD',
        lines: [{ role: '5000', amount: 125.5 }, { role: '2100', amount: -125.5 }], source: { kind: 'MANUAL_JOURNAL', id: 'mj:1', label: 'Accrue audit fee' } }],
    };
    const run = computeRun(inputs);
    const entry = run.entries.find((item) => item.kind === 'MANUAL');
    expect(run.flags.filter((flag) => flag.eventId === 'mj:1')).toEqual([]);
    expect(entry).toMatchObject({ accountingDate: '2026-02-10', description: 'Accrue audit fee' });
    expect(entry!.lines.map((line) => [line.account, line.amount])).toEqual([['5000', 125.5], ['2100', -125.5]]);
  });
});
