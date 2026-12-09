import { describe, expect, it } from 'vitest';
import { positionAccrualTerms } from './accruals';
import { computeLedger } from './ledger';
import { cents, money } from './money';
import { positionRolls, type RollforwardData } from './rollforward';
import type { SegmentRow } from './position-tabs';
import { STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_EVENT_TYPES, STANDARD_POSTING_RULES } from './standard-setup';
import type { AccountingEvent } from './types';
import { Workings, type Working, type WorkingLine, type WorkingSource } from './working';

const gaap = STANDARD_BASES.find((basis) => basis.code === 'GAAP')!;
const FROM = '2026-02-01';
const TO = '2026-02-28';
const event = (id: string, typeCode: string, date: string, amount: number, face: number | null = null, kind = 'TEST'): AccountingEvent => ({
  id, typeCode, bookId: 'B1', positionId: 'P1', effectiveDate: date, settleDate: date, amount, face, currency: 'USD', source: { kind, id: null },
});
const terms = positionAccrualTerms({
  positionId: 'P1', name: 'Loan', startDate: '2025-12-31', coupon: null, nonAccrual: false, maturity: '2027-01-01', security: null,
  contracts: [{ id: 'C1', attributes: { CONTRACT_RATE_TYPE: 'FIXED', CONTRACT_FIXED_RATE: '10', CONTRACT_DAY_COUNT: 'ACT_360' } }],
});

/** A discounted loan with a purchase, a sale and a coupon, run through the ledger and read back as the database does. */
function source(): WorkingSource {
  const result = computeLedger({
    basis: gaap, bookId: 'B1', policies: [], rules: STANDARD_POSTING_RULES, eventTypes: STANDARD_EVENT_TYPES, accountMap: STANDARD_ACCOUNT_MAP, accounts: STANDARD_ACCOUNTS,
    events: [
      event('open:B1:P1', 'OPENING', '2025-12-31', 980_000, 1_000_000, 'OPENING_BALANCE'),
      event('cf:buy', 'BUY', '2026-01-15', 495_000, 500_000),
      event('cf:int', 'INTEREST', '2026-02-05', 9_000),
      event('cf:sell', 'SELL', '2026-02-10', 600_000, 600_000),
    ],
    accrual: { from: '2026-01-01', through: TO, terms: new Map([['P1', terms]]), market: { curves: [], flat: null } },
  });
  const all: WorkingLine[] = result.entries.flatMap((entry) => entry.lines.map((line) => ({
    bookId: 'B1', entryId: entry.key, accountingDate: entry.accountingDate, adjustsDate: entry.adjustsDate, kind: entry.kind, status: 'COMPUTED', eventId: entry.eventId,
    description: entry.description, account: line.account, positionId: line.positionId, cause: line.cause, amount: line.amount,
  })));
  // The roll-forward as accounting_rollforward reads it: lines before the period by account, those in it by account and cause.
  const opening = new Map<string, number>();
  const moves = new Map<string, number>();
  for (const line of all) {
    if (line.accountingDate < FROM) opening.set(line.account, money((opening.get(line.account) || 0) + line.amount));
    else if (line.accountingDate <= TO) moves.set(`${line.account}|${line.cause}`, money((moves.get(`${line.account}|${line.cause}`) || 0) + line.amount));
  }
  const rollforward: RollforwardData = {
    basis: 'GAAP', from: FROM, to: TO,
    opening: [...opening].map(([account, amount]) => ({ bookId: 'B1', positionId: 'P1', account, amount })),
    moves: [...moves].map(([key, amount]) => ({ bookId: 'B1', positionId: 'P1', account: key.split('|')[0], cause: key.split('|')[1], amount })),
    faceOpening: [{ bookId: 'B1', positionId: 'P1', face: money(result.faceMoves.filter((move) => move.date < FROM).reduce((acc, move) => acc + move.face, 0)) }],
    faceMoves: result.faceMoves.filter((move) => move.date >= FROM && move.date <= TO).map((move) => ({ bookId: 'B1', positionId: 'P1', cause: move.cause, face: move.face })),
    books: [],
  };
  return {
    basis: 'GAAP', from: FROM, to: TO, bookId: 'B1', accounts: STANDARD_ACCOUNTS, accountMap: STANDARD_ACCOUNT_MAP,
    holders: [{ bookId: 'B1', positionId: 'P1', name: 'Loan' }],
    rollforward,
    lines: all.filter((line) => line.accountingDate >= FROM),
    broughtForward: [...opening].map(([account, amount]) => ({ bookId: 'B1', positionId: 'P1', account, amount })),
    segments: result.segments.map((segment) => ({ ...segment, bookId: 'B1' }) as SegmentRow),
    amortization: result.amortization.map((row) => ({ ...row, bookId: 'B1' })),
    contracts: new Map([['C1', 'Fixed 10%']]),
  };
}

const total = (working: Working) => money(working.rows.filter((row) => typeof row.value === 'number' && !row.label.startsWith('=')).reduce((acc, row) => acc + (row.value as number), 0));

describe('how an accounting figure is worked out', () => {
  const src = source();
  const workings = new Workings(src);
  const roll = positionRolls(src.rollforward!, src.accounts, src.accountMap)[0];
  const balance = (key: string) => roll.balances.find((row) => row.key === key)!;

  it('opens interest accrued on the stretches the engine accrued, each face x rate x day-count fraction', () => {
    const accrued = balance('interestReceivable').moves.accrued;
    const working = workings.of({ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }, 'Interest accrued', accrued)!;
    // One cause, interest income: it opens straight on the stretches.
    expect(working.formula).toMatch(/^All of it is Interest income/);
    const stretches = working;
    expect(stretches.rows.length).toBeGreaterThan(1);
    expect(stretches.rows[0].sub).toMatch(/× 10% × 0\.\d+ \(\d+ days, Actual\/360\)/);
    expect(cents(total(stretches))).toBe(cents(accrued));
    // A stretch opens on its inputs, the fixed rate bound to the contract it came from.
    const inputs = stretches.rows[0].how!();
    const rate = inputs.rows.find((row) => row.label === 'Fixed rate')!;
    expect(rate.source).toMatchObject({ entityId: 'C1', domainCode: 'INTEREST_CONTRACT', code: 'CONTRACT_FIXED_RATE' });
    expect(inputs.rows.some((row) => row.label === '= Accrued')).toBe(true);
  });

  it('rolls a balance from its opening through each movement to its closing', () => {
    const closing = balance('interestReceivable').closing;
    const working = workings.of({ kind: 'balance', balance: 'interestReceivable', at: 'closing' }, 'Interest receivable', closing)!;
    expect(working.rows[0].label).toMatch(/^Opening/);
    expect(total(working)).toBe(closing);
    expect(working.rows.map((row) => row.label)).toContain('Received');
  });

  it('gives what a key adds up to, and sums the movements a cause filter keeps', () => {
    const closing = balance('interestReceivable').closing;
    expect(workings.valueOf({ kind: 'balance', balance: 'interestReceivable', at: 'closing' })).toBe(closing);
    const received = workings.of({ kind: 'balance', balance: 'interestReceivable', at: 'closing', causes: ['INTEREST_RECEIVED'] }, 'Received', null);
    expect(received).not.toBeNull();
    expect(received!.value).toBeLessThan(0);
  });

  it('opens GAV on fair value and the receivables, each of which opens in turn', () => {
    const gav = money(['cost', 'amortization', 'unrealized', 'interestReceivable', 'pikReceivable', 'feeReceivable'].reduce((acc, key) => acc + balance(key).closing, 0));
    const working = workings.of({ kind: 'balance', balance: 'gav', at: 'closing' }, 'GAV', gav)!;
    expect(total(working)).toBe(gav);
    expect(working.rows.every((row) => row.how)).toBe(true);
  });

  it('opens accretion on the amortization stretches and P&L by cause, income positive', () => {
    const pnl = workings.of({ kind: 'pnl', group: 'total' }, 'P&L', roll.pnlTotal)!;
    expect(total(pnl)).toBe(roll.pnlTotal);
    const accretion = pnl.rows.find((row) => row.label === 'Accretion and amortization')!;
    const stretches = accretion.how!();
    expect(stretches.title).toBe('Discount accreted');
    expect(stretches.rows[0].sub).toMatch(/effective yield|spread evenly/);
  });

  it('opens a cash cause on its entry, and the entry on its lines, which add to nil', () => {
    const received = workings.of({ kind: 'cash', flow: 'received' }, 'Cash received', 9_000)!;
    expect(total(received)).toBe(9_000);
    // Interest received has one cause, so it opens on its entries.
    const entries = received.rows[0].how!();
    const entry = entries.rows[0].how!();
    expect(entry.title).toMatch(/2026-02-05/);
    expect(money(entry.rows.reduce((acc, row) => acc + (row.value as number), 0))).toBe(0);
  });

  it('opens a trial balance account on its opening, debits and credits', () => {
    const working = workings.of({ kind: 'account', account: src.rollforward!.moves.find((move) => move.cause === 'INTEREST_RECEIVED' && move.amount < 0)!.account, at: 'closing' }, 'Interest receivable', null)!;
    expect(working.rows.map((row) => row.label)).toEqual([expect.stringMatching(/^Opening/), 'Debits', 'Credits']);
    const credits = working.rows[2].how!();
    expect(credits.rows.map((row) => row.label)).toContain('Interest received');
  });

  it('says by how much the rows miss the figure rather than hide it', () => {
    const accrued = balance('interestReceivable').moves.accrued;
    const working = workings.of({ kind: 'balance', balance: 'interestReceivable', at: 'accrued' }, 'Interest accrued', money(accrued + 0.05))!;
    expect(working.rows.at(-1)).toMatchObject({ label: 'Not in the rows above', value: 0.05 });
  });
});
