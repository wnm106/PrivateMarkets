import { describe, expect, it } from 'vitest';
import { journalTotals, planJournal } from './workflow-journal';
import { planGlobalActivity, type Holding } from './workflows';
import type { Account, AccountMapRow, EventType, PostingRule } from './types';

const holding = (bookId: string, positionId: string, face: number): Holding => ({
  bookId, bookName: `Fund ${bookId}`, bookCode: bookId, positionId, positionName: `Position ${positionId}`,
  securityId: 'S1', securityName: 'Term Loan B', securityCode: 'TLB', currency: 'USD', face,
  bases: [
    { basis: 'GAAP', face, cost: face * 0.98, amortization: face * 0.01, unrealized: 0, interestReceivable: face * 0.02 },
    { basis: 'CASH', face, cost: face * 0.98, amortization: 0, unrealized: 0, interestReceivable: 0 },
  ],
});

const account = (code: string, name: string): Account => ({ code, name } as Account);
const accounts = [account('1000', 'Cash'), account('1100', 'Interest receivable'), account('1200', 'Investments at cost'), account('4000', 'Interest income'), account('4200', 'Realized gain')];
const map = (role: string, code: string): AccountMapRow => ({ role, account: code, basis: null, bookId: null } as AccountMapRow);
const accountMap = [map('CASH', '1000'), map('INTEREST_RECEIVABLE', '1100'), map('INVESTMENT_COST', '1200'), map('INTEREST_INCOME', '4000'), map('REALIZED_GAIN', '4200')];
const rule = (eventType: string, basis: string | null, lineNo: number, role: string, side: 'DEBIT' | 'CREDIT', amountKey: string): PostingRule => ({ eventType, basis, lineNo, role, side, amountKey, cause: eventType } as PostingRule);
const rules = [
  // Interest received settles the receivable on GAAP and is income on Cash.
  rule('INTEREST', null, 1, 'CASH', 'DEBIT', 'INCOME'), rule('INTEREST', null, 2, 'INTEREST_RECEIVABLE', 'CREDIT', 'INCOME'),
  rule('INTEREST', 'CASH', 1, 'CASH', 'DEBIT', 'INCOME'), rule('INTEREST', 'CASH', 2, 'INTEREST_INCOME', 'CREDIT', 'INCOME'),
  rule('BUY', null, 1, 'INVESTMENT_COST', 'DEBIT', 'COST'), rule('BUY', null, 2, 'CASH', 'CREDIT', 'COST'),
  rule('PAYDOWN', null, 1, 'CASH', 'DEBIT', 'PROCEEDS'), rule('PAYDOWN', null, 2, 'INVESTMENT_COST', 'CREDIT', 'COST_RELIEVED'),
  rule('PAYDOWN', null, 3, 'INVESTMENT_COST', 'CREDIT', 'AMORTIZATION_RELIEVED'), rule('PAYDOWN', null, 4, 'REALIZED_GAIN', 'CREDIT', 'GAIN'),
];
const type = (code: string, effect: string, cashflowTypes: string[]): EventType => ({ code, label: code, level: 'POSITION', effect, cashflowTypes } as EventType);
const setup = { eventTypes: [type('INTEREST', 'INCOME', ['INTEREST']), type('BUY', 'BUY', ['PURCHASE', 'DRAW']), type('PAYDOWN', 'PAYDOWN', ['PAYDOWN']), type('TRANSFER_OUT', 'CARRY_OUT', ['TRANSFER_OUT'])], rules, accountMap, accounts };
const holdings = [holding('A', 'P1', 300), holding('B', 'P2', 100)];
const facility = { name: 'TLB', outstandingOnFile: null };

describe('journal entries a plan books', () => {
  it('posts interest received to the receivable on GAAP and to income on Cash', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST', amount: 8 }, holdings, facility);
    const journal = planJournal(plan, setup);
    expect(journal.entries.map((entry) => [entry.bookName, entry.basis])).toEqual([['Fund A', 'GAAP'], ['Fund A', 'CASH'], ['Fund B', 'GAAP'], ['Fund B', 'CASH']]);
    expect(journal.entries[0].lines).toEqual([
      { account: '1000', accountName: 'Cash', role: 'CASH', debit: 6, credit: 0 },
      { account: '1100', accountName: 'Interest receivable', role: 'INTEREST_RECEIVABLE', debit: 0, credit: 6 },
    ]);
    expect(journal.entries[1].lines[1]).toMatchObject({ account: '4000', credit: 6 });
    expect(journalTotals(journal).find((row) => row.basis === 'GAAP' && row.account === '1000')).toMatchObject({ debit: 8, credit: 0 });
  });

  it('posts a draw into cost and a paydown out of it with its gain, each entry in balance', () => {
    const draw = planJournal(planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'DRAW', amount: 40 }, holdings, facility), setup);
    expect(draw.entries[0].lines).toEqual([
      { account: '1200', accountName: 'Investments at cost', role: 'INVESTMENT_COST', debit: 30, credit: 0 },
      { account: '1000', accountName: 'Cash', role: 'CASH', debit: 0, credit: 30 },
    ]);
    const paydown = planJournal(planGlobalActivity({ securityId: 'S1', date: '2026-12-01', amount: 40 }, holdings, facility), setup);
    const gaap = paydown.entries.find((entry) => entry.bookId === 'A' && entry.basis === 'GAAP')!;
    // 30 of 300: cost 29.40 and amortization 0.30 relieved, a gain of 0.30.
    expect(gaap.lines.map((line) => [line.account, line.debit, line.credit])).toEqual([['1000', 30, 0], ['1200', 0, 29.4], ['1200', 0, 0.3], ['4200', 0, 0.3]]);
    for (const entry of [...draw.entries, ...paydown.entries]) {
      expect(Math.abs(Math.round(entry.lines.reduce((sum, line) => sum + line.debit - line.credit, 0) * 100))).toBe(0);
    }
  });

  it('keeps to the bases a book keeps, and names what the run works out', () => {
    const plan = planGlobalActivity({ securityId: 'S1', date: '2026-12-01', activity: 'INTEREST', amount: 8 }, holdings, facility);
    const journal = planJournal(plan, setup, new Map([['A', ['GAAP']], ['B', ['CASH']]]));
    expect(journal.entries.map((entry) => `${entry.bookId}:${entry.basis}`)).toEqual(['A:GAAP', 'B:CASH']);
    const carried = planJournal({ ...plan, flows: plan.flows.map((flow) => ({ ...flow, type: 'TRANSFER_OUT' })) }, setup);
    expect(carried.entries).toEqual([]);
    expect(carried.notes.join(' ')).toMatch(/the run works its entries out/);
    expect(planJournal({ ...plan, flows: plan.flows.map((flow) => ({ ...flow, type: 'UNHEARD_OF' })) }, setup).notes[0]).toMatch(/No event type/);
  });
});
