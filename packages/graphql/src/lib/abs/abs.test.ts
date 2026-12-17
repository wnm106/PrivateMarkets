import { describe, expect, it } from 'vitest';
import { monthlyRate, poolMonths, projectLine, resolveAssumptions, type PoolLine } from './collateral';
import { paymentDateFor, runNoteWaterfall, type NoteClass, type VehicleTerms } from './waterfall';
import { buildAbsStructure, NO_PAGE_INPUTS, type AbsInputs, type NoteInput, type VehicleInput } from './structure';

const flat = (pct: number) => () => pct / 100;
const NONE = { cprPct: null, cdrPct: null, severityPct: null, recoveryLagMonths: null };

const line = (over: Partial<PoolLine> = {}): PoolLine => ({
  id: 'l1', name: 'Line', type: 'RESIDENTIAL_MORTGAGE', balance: 1_000_000, originalBalance: 1_000_000, balanceDate: '2026-10-31',
  couponPct: 6, floating: false, marginBps: null, indexFloorPct: null, remainingTermMonths: 360, amortTermMonths: null, ioMonthsRemaining: 0,
  lockoutMonthsRemaining: 0, loanCount: 10, ltvPct: 70, fico: 720, dscr: null, propertyType: null, delinquent60Pct: 0,
  cprPct: null, cdrPct: null, severityPct: null, recoveryLagMonths: null, ...over,
});

const note = (over: Partial<NoteInput> = {}): NoteInput => ({
  id: 'A', code: 'A', name: 'Class A', priority: 1, residual: false, fixed: true, couponPct: 5, spreadBps: null, indexFloorPct: null,
  originalBalance: 800_000, balance: 800_000, balanceDate: '2026-11-25', deferrable: false, legalFinal: '2056-12-25', rating: 'AAA', price: 100, ...over,
});

const terms = (over: Partial<VehicleTerms> = {}): VehicleTerms => ({
  frequencyMonths: 1, paymentDay: 25, servicingFeeBps: 25, trusteeFeeBps: 2, principalPay: 'SEQUENTIAL', ocTriggerPct: null, cleanupCallPct: null,
  originalPoolBalance: 1_000_000, exerciseCall: false, poolSeverityPct: 30, ...over,
});

const vehicle = (over: Partial<VehicleInput> = {}): VehicleInput => ({
  id: 'v', code: 'V', name: 'Vehicle', kind: 'RMBS', currency: 'USD', closingDate: '2025-03-01', frequencyMonths: 1, paymentDay: 25, servicingFeeBps: 25,
  trusteeFeeBps: 2, principalPay: 'SEQUENTIAL', ocTriggerPct: null, cleanupCallPct: null, originalPoolBalance: 1_000_000, assumptions: NONE, termsFrom: {}, ...over,
});

describe('collateral', () => {
  it('turns an annual rate into the monthly rate that compounds to it', () => {
    expect(1 - Math.pow(1 - monthlyRate(10), 12)).toBeCloseTo(0.10, 10);
    expect(monthlyRate(0)).toBe(0);
  });

  it('amortizes a level-pay mortgage to zero with no defaults or prepayment', () => {
    const l = line({ remainingTermMonths: 12, balance: 120_000 });
    const p = projectLine(l, resolveAssumptions(l, NONE, { cprPct: 0, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }), flat(4));
    expect(p.months).toHaveLength(12);
    const principal = p.months.reduce((s, m) => s + m.scheduled + m.prepaid, 0);
    expect(principal).toBeCloseTo(120_000, 4);
    expect(p.months[11].end).toBeCloseTo(0, 6);
    // Level payment: interest + principal the same every month.
    const pay = p.months.map((m) => m.interest + m.scheduled);
    expect(Math.max(...pay) - Math.min(...pay)).toBeLessThan(0.01);
  });

  it('pays a commercial loan interest-only, then a balloon at maturity, with no prepayment in lockout', () => {
    const l = line({ type: 'COMMERCIAL_MORTGAGE', balance: 1_000_000, remainingTermMonths: 24, amortTermMonths: 360, ioMonthsRemaining: 12, lockoutMonthsRemaining: 24 });
    const p = projectLine(l, resolveAssumptions(l, NONE, { cprPct: 20, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }), flat(4));
    expect(p.months.slice(0, 12).every((m) => m.scheduled === 0 && m.prepaid === 0)).toBe(true);
    expect(p.months[12].scheduled).toBeGreaterThan(0);
    expect(p.months.every((m) => m.prepaid === 0)).toBe(true);
    const last = p.months[23];
    expect(last.balloon).toBeGreaterThan(950_000);
    expect(last.end).toBeCloseTo(0, 6);
  });

  it('defaults at the CDR and realizes recovery and loss after the lag', () => {
    const l = line({ remainingTermMonths: 120 });
    const p = projectLine(l, resolveAssumptions(l, NONE, { cprPct: 0, cdrPct: 12, severityPct: 40, recoveryLagMonths: 6 }), flat(4));
    const m1 = p.months[0];
    expect(m1.defaulted).toBeCloseTo(1_000_000 * monthlyRate(12), 6);
    expect(p.months[6].recovered).toBeCloseTo(m1.defaulted * 0.6, 6);
    expect(p.months[6].loss).toBeCloseTo(m1.defaulted * 0.4, 6);
    expect(p.months.slice(0, 6).every((m) => m.loss === 0)).toBe(true);
    // Every dollar is accounted for: principal paid + losses = the starting balance.
    const out = p.months.reduce((s, m) => s + m.scheduled + m.prepaid + m.recovered + m.loss, 0);
    expect(out).toBeCloseTo(1_000_000, 3);
  });

  it('floats at the index plus the margin, with the floor', () => {
    const l = line({ floating: true, couponPct: null, marginBps: 350, indexFloorPct: 2, remainingTermMonths: 24, type: 'COMMERCIAL_MORTGAGE', ioMonthsRemaining: 24 });
    const p = projectLine(l, resolveAssumptions(l, NONE, { cprPct: 0, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }), flat(1.5));
    expect(p.months[0].ratePct).toBeCloseTo(5.5, 10);
    expect(p.months[0].interest).toBeCloseTo(1_000_000 * 0.055 / 12, 6);
  });

  it('takes the page over the line over the vehicle over the default', () => {
    const l = line({ cprPct: 7 });
    const a = resolveAssumptions(l, { ...NONE, cdrPct: 2, cprPct: 9 }, { ...NONE, severityPct: 50 });
    expect(a.cprPct).toEqual({ value: 7, from: 'LINE' });
    expect(a.cdrPct).toEqual({ value: 2, from: 'VEHICLE' });
    expect(a.severityPct).toEqual({ value: 50, from: 'PAGE' });
    expect(a.recoveryLagMonths).toEqual({ value: 12, from: 'DEFAULT' });
  });
});

describe('note waterfall', () => {
  const months = (over: Partial<PoolLine> = {}, a = { cprPct: 10, cdrPct: 0, severityPct: 30, recoveryLagMonths: 6 }) => {
    const l = line(over);
    return poolMonths([projectLine(l, resolveAssumptions(l, NONE, a), flat(4))]);
  };

  it('pays on day 25 of the month after the collection period, on a business day', () => {
    expect(paymentDateFor('2026-11-30', 25)).toBe('2026-12-25');
    expect(paymentDateFor('2027-03-31', 25)).toBe('2027-04-26'); // Sunday the 25th moves to Monday
  });

  it('pays sequentially: the junior class gets no principal until the senior is retired', () => {
    const run = runNoteWaterfall({
      months: months(),
      notes: [note(), note({ id: 'B', code: 'B', name: 'Class B', priority: 2, couponPct: 7, originalBalance: 100_000, balance: 100_000, deferrable: true }), note({ id: 'E', code: 'E', name: 'Residual', priority: 9, residual: true, balance: 100_000 })],
      terms: terms(), indexAt: flat(4),
    });
    const firstB = run.periods.findIndex((p) => (p.notes.find((n) => n.id === 'B')?.principal ?? 0) > 0);
    const aDone = run.periods.findIndex((p) => (p.notes.find((n) => n.id === 'A')?.end ?? 1) === 0);
    expect(aDone).toBeGreaterThan(0);
    expect(firstB).toBeGreaterThanOrEqual(aDone);
    const paidA = run.periods.reduce((s, p) => s + (p.notes.find((n) => n.id === 'A')?.principal ?? 0), 0);
    expect(paidA).toBeCloseTo(800_000, 2);
    // A's interest is its balance x 5% x 30/360.
    expect(run.periods[0].notes[0].interestDue).toBeCloseTo(800_000 * 0.05 / 12, 6);
  });

  it('adds up: collections in = fees + notes + equity out', () => {
    const run = runNoteWaterfall({
      months: months({}, { cprPct: 8, cdrPct: 2, severityPct: 40, recoveryLagMonths: 6 }),
      notes: [note(), note({ id: 'B', code: 'B', priority: 2, couponPct: 7, originalBalance: 100_000, balance: 100_000, deferrable: true }), note({ id: 'E', code: 'E', priority: 9, residual: true, balance: 100_000 })],
      terms: terms(), indexAt: flat(4),
    });
    for (const p of run.periods) {
      const inflow = p.interestAvailable + p.principalAvailable;
      const outflow = p.fees.servicing + p.fees.trustee - p.fees.shortfall + p.notes.reduce((s, n) => s + n.interestPaid + n.principal, 0) + p.equity.total;
      expect(outflow).toBeCloseTo(inflow, 4);
    }
  });

  it('defers and capitalizes a junior class\'s interest when collections fall short, and writes it down for losses', () => {
    const run = runNoteWaterfall({
      months: months({}, { cprPct: 0, cdrPct: 40, severityPct: 80, recoveryLagMonths: 3 }),
      notes: [note({ couponPct: 6 }), note({ id: 'B', code: 'B', priority: 2, couponPct: 12, originalBalance: 150_000, balance: 150_000, deferrable: true })],
      terms: terms({ servicingFeeBps: 200 }), indexAt: flat(4),
    });
    const b = run.periods.flatMap((p) => p.notes.filter((n) => n.id === 'B'));
    expect(b.some((n) => n.writedown > 0)).toBe(true);
  });

  it('turbos the senior class when the OC test fails', () => {
    const run = runNoteWaterfall({
      months: months({}, { cprPct: 0, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }),
      notes: [note({ balance: 900_000, originalBalance: 900_000 }), note({ id: 'E', code: 'E', priority: 9, residual: true, balance: 100_000 })],
      terms: terms({ ocTriggerPct: 115 }), indexAt: flat(4),
    });
    const p1 = run.periods[0];
    expect(p1.ocPass).toBe(false);
    expect(p1.ocCure).toBeGreaterThan(0);
    expect(p1.equity.interest).toBe(0);
  });

  it('pays pro rata while the vehicle pays pro rata and the test passes', () => {
    const run = runNoteWaterfall({
      months: months({}, { cprPct: 10, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }),
      notes: [note({ balance: 600_000, originalBalance: 600_000 }), note({ id: 'B', code: 'B', priority: 2, couponPct: 6, balance: 200_000, originalBalance: 200_000 })],
      terms: terms({ principalPay: 'PRO_RATA' }), indexAt: flat(4),
    });
    const [a, b] = run.periods[0].notes;
    expect(a.principal / b.principal).toBeCloseTo(3, 6);
  });

  it('calls the deal at the clean-up level and pays the notes off', () => {
    const run = runNoteWaterfall({
      months: months({}, { cprPct: 25, cdrPct: 0, severityPct: 0, recoveryLagMonths: 0 }),
      notes: [note({ balance: 800_000 }), note({ id: 'E', code: 'E', priority: 9, residual: true, balance: 200_000 })],
      terms: terms({ cleanupCallPct: 10, exerciseCall: true }), indexAt: flat(4),
    });
    expect(run.calledOn).not.toBeNull();
    const last = run.periods[run.periods.length - 1];
    expect(last.called).toBe(true);
    expect(last.notes[0].end).toBe(0);
    expect(last.pool.end).toBeLessThanOrEqual(100_000);
  });

  it('sends everything after fees straight to equity when the vehicle has no notes', () => {
    const run = runNoteWaterfall({ months: months(), notes: [note({ id: 'E', code: 'E', residual: true, balance: 1_000_000 })], terms: terms(), indexAt: flat(4) });
    const p = run.periods[0];
    expect(p.equity.total).toBeCloseTo(p.interestAvailable + p.principalAvailable - p.fees.servicing - p.fees.trustee, 6);
  });
});

describe('structure', () => {
  const inputs = (over: Partial<AbsInputs> = {}): AbsInputs => ({
    asOfDate: '2026-12-17', securityId: 'B', vehicle: vehicle(), lines: [line()],
    notes: [note(), note({ id: 'B', code: 'B', name: 'Class B', priority: 2, couponPct: 7, originalBalance: 100_000, balance: 100_000, deferrable: true, price: 98 }), note({ id: 'E', code: 'E', name: 'Residual', priority: 9, residual: true, balance: 100_000, price: null })],
    holders: [
      { positionId: 'p1', positionName: 'P1', fundId: 'f', fundName: 'Fund', securityId: 'B', par: 25_000, price: 98, fairValue: 24_500, hypothetical: false },
      { positionId: 'p2', positionName: 'P2', fundId: 'g', fundName: 'Fund G', securityId: 'B', par: 15_000, price: 98, fairValue: 14_700, hypothetical: false },
    ],
    index: { from: 'FLAT', label: 'test', nowPct: 4 }, indexAt: flat(4), page: NO_PAGE_INPUTS, ...over,
  });

  it('shares the class\'s payments by par held over the class balance', () => {
    const s = buildAbsStructure(inputs());
    expect(s.ok).toBe(true);
    expect(s.thisNote?.code).toBe('B');
    expect(s.held.sharePct).toBeCloseTo(40, 8);
    expect(s.held.totals.total).toBeCloseTo(s.thisNote!.flows.reduce((x, f) => x + f.total, 0) * 0.4, 4);
    const p1 = s.held.positions.find((p) => p.positionId === 'p1')!;
    expect(p1.sharePct).toBeCloseTo(25, 8);
    expect(s.held.nextPayment?.date).toBe('2026-12-25'); // weekends move; holiday calendars are not loaded
  });

  it('gives the next payment after the As Of date, credit enhancement and a yield at the mark', () => {
    const s = buildAbsStructure(inputs());
    const a = s.notes.find((n) => n.code === 'A')!;
    expect(a.creditEnhancementPct).toBeCloseTo(20, 8);
    const b = s.notes.find((n) => n.code === 'B')!;
    expect(b.creditEnhancementPct).toBeCloseTo(10, 8);
    expect(b.yieldAtMarkPct).toBeGreaterThan(7);
    expect(s.firstPayment! > '2026-11-30').toBe(true);
    expect(s.pastPayments).toBe(0);
  });

  it('flags payments projected before the As Of date when the balances are stale', () => {
    const s = buildAbsStructure(inputs({ asOfDate: '2027-04-30' }));
    expect(s.pastPayments).toBeGreaterThan(0);
    expect(s.flags.some((f) => /older than the last payment/.test(f.text))).toBe(true);
  });

  it('says why when there is no vehicle or no collateral', () => {
    expect(buildAbsStructure(inputs({ vehicle: null })).ok).toBe(false);
    expect(buildAbsStructure(inputs({ lines: [] })).reason).toMatch(/no collateral/);
  });
});
