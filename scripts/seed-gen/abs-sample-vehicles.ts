/**
 * The four sample structured vehicles for the asset-backed surface, and each one run from its
 * cut-off by the engine the surface projects with. Pure: the seed writer
 * (abs-structured-sample.ts) and the surface's browser harness both read it.
 */
import { poolMonths, projectLine, resolveAssumptions, type CollateralType, type LineProjection, type PoolLine } from '../../packages/graphql/src/lib/abs/collateral';
import { runNoteWaterfall, type NoteClass, type PaymentPeriod, type PrincipalPay, type WaterfallRun } from '../../packages/graphql/src/lib/abs/waterfall';

export const AS_OF = '2026-12-17';
export const OPEN = '9999-12-31';
export const PREFIX = 'ABSS';
export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

/** SOFR as it stood, stepped (decimal). The surface projects forward from the curve on file. */
export const sofr = (date: string) => (date < '2025-06-30' ? 0.0432 : date < '2025-12-31' ? 0.0415 : date < '2026-06-30' ? 0.0392 : 0.0378);

export interface LineDef {
  key: string; name: string; type: CollateralType; balance: number; coupon?: number; margin?: number; floor?: number; term: number; amort?: number; io?: number; lockout?: number;
  loans: number; ltv: number; fico?: number; dscr?: number; property?: string; dq60: number; cpr: number; cdr: number; severity: number; lag: number;
}
export interface ClassDef {
  key: string; label: string; priority?: number; residual?: boolean; amount: number; coupon?: number; spread?: number; deferrable?: boolean; rating?: string;
}
export interface HoldingDef { cls: string; par: number; tradeDate: string; price: number; marks: Array<[string, number]> }
export interface VehicleDef {
  key: string; name: string; kind: string; collateral: string; closing: string; cutoff: string; frequency: 'MONTHLY'; paymentDay: number; principalPay: PrincipalPay;
  servicingBps: number; trusteeBps: number; ocTrigger?: number; cleanup?: number; servicer: string; trustee: string; legalFinal: string; instrument: string;
  dayCount: '30_360' | 'ACT_360'; description: string; lines: LineDef[]; classes: ClassDef[]; holdings: HoldingDef[];
  /** For a vehicle with no notes: the equity's fair value as a share of the pool balance. */
  equityMarkOfPool?: Array<[string, number]>;
  /** The deal in the pipeline we bought into it through: its ABF sub type (ABF_SUBTYPE), deal type label, when it opened, team and pricing. */
  deal: { subtype: string; type: string; opened: string; team: string; pricing: string };
}

export const VEHICLES: VehicleDef[] = [
  {
    key: 'MERROW', name: 'Merrow Residential Mortgage Trust 2025-1', kind: 'RMBS', collateral: 'non-QM residential mortgages', closing: '2025-03-27', cutoff: '2025-02-28',
    frequency: 'MONTHLY', paymentDay: 25, principalPay: 'SEQUENTIAL', servicingBps: 25, trusteeBps: 2, cleanup: 10, servicer: 'Northpoint Mortgage Servicing', trustee: 'Wilmington Trust, N.A.',
    legalFinal: '2065-03-25', instrument: 'RMBS', dayCount: '30_360',
    description: 'Non-QM RMBS: 30-year fixed bank-statement, full-doc and DSCR investor loans. Fixed-rate classes paid sequentially; B classes defer interest.',
    lines: [
      { key: 'L1', name: 'Non-QM 30-yr fixed, bank statement', type: 'RESIDENTIAL_MORTGAGE', balance: 249_350_000, coupon: 7.45, term: 357, loans: 602, ltv: 69.2, fico: 728, property: 'Single family', dq60: 2.1, cpr: 12, cdr: 1.5, severity: 25, lag: 12 },
      { key: 'L2', name: 'Non-QM 30-yr fixed, full doc', type: 'RESIDENTIAL_MORTGAGE', balance: 210_700_000, coupon: 7.1, term: 356, loans: 488, ltv: 71.4, fico: 742, property: 'Single family', dq60: 1.4, cpr: 10, cdr: 1, severity: 25, lag: 12 },
      { key: 'L3', name: 'DSCR investor 30-yr fixed', type: 'RESIDENTIAL_MORTGAGE', balance: 115_750_000, coupon: 7.85, term: 358, loans: 391, ltv: 68.1, fico: 735, dscr: 1.28, property: '1-4 family rental', dq60: 2.8, cpr: 9, cdr: 2, severity: 30, lag: 14 },
      { key: 'L4', name: '10-yr interest-only, then 30-yr amortizing', type: 'RESIDENTIAL_MORTGAGE', balance: 36_600_000, coupon: 7.6, term: 478, amort: 360, io: 117, loans: 52, ltv: 64.5, fico: 751, property: 'Single family', dq60: 0.9, cpr: 8, cdr: 0.8, severity: 25, lag: 12 },
    ],
    classes: [
      { key: 'A1', label: 'Class A-1', priority: 1, amount: 428_680_000, coupon: 5.55, rating: 'AAA' },
      { key: 'A2', label: 'Class A-2', priority: 2, amount: 45_930_000, coupon: 5.85, rating: 'AA' },
      { key: 'A3', label: 'Class A-3', priority: 3, amount: 58_180_000, coupon: 6.15, rating: 'A' },
      { key: 'M1', label: 'Class M-1', priority: 4, amount: 30_620_000, coupon: 6.85, rating: 'BBB-' },
      { key: 'B1', label: 'Class B-1', priority: 5, amount: 18_370_000, coupon: 7.75, deferrable: true, rating: 'BB' },
      { key: 'B2', label: 'Class B-2', priority: 6, amount: 12_250_000, coupon: 8.5, deferrable: true, rating: 'B' },
      { key: 'XS', label: 'Class XS (residual)', residual: true, amount: 18_370_000 },
    ],
    holdings: [{ cls: 'M1', par: 18_000_000, tradeDate: '2025-03-27', price: 99.25, marks: [['2025-03-31', 99.25], ['2025-06-30', 99.6], ['2025-09-30', 100.15], ['2025-12-31', 99.8], ['2026-03-31', 100.4], ['2026-06-30', 100.85], ['2026-09-30', 101.2]] }],
    deal: { subtype: 'RESIDENTIAL_MORTGAGE', type: 'Securitization', opened: '2025-02-24', team: 'R. Okafor, J. Lindqvist', pricing: 'M-1 at 99.25, 6.85% fixed' },
  },
  {
    key: 'HARROW', name: 'Harrow Point CRE CLO 2026-FL1', kind: 'CRE_CLO', collateral: 'floating-rate commercial real estate bridge loans', closing: '2026-02-26', cutoff: '2026-01-31',
    frequency: 'MONTHLY', paymentDay: 19, principalPay: 'SEQUENTIAL', servicingBps: 10, trusteeBps: 3, ocTrigger: 111, cleanup: 10, servicer: 'Harrow Point Capital (collateral manager)', trustee: 'U.S. Bank Trust Company, N.A.',
    legalFinal: '2043-03-19', instrument: 'CRE_CLO_NOTE', dayCount: 'ACT_360',
    description: 'Static CRE CLO of transitional bridge loans (multifamily, industrial, office, hospitality), SOFR floating notes paid sequentially, with a note protection (OC) test that diverts interest to the senior notes when it fails.',
    lines: [
      { key: 'L1', name: 'Multifamily bridge loans', type: 'COMMERCIAL_MORTGAGE', balance: 512_000_000, margin: 310, floor: 3, term: 30, io: 30, lockout: 12, loans: 21, ltv: 69.4, dscr: 1.18, property: 'Multifamily', dq60: 0, cpr: 20, cdr: 1, severity: 30, lag: 18 },
      { key: 'L2', name: 'Industrial bridge loans', type: 'COMMERCIAL_MORTGAGE', balance: 158_000_000, margin: 285, floor: 3, term: 32, io: 32, lockout: 14, loans: 6, ltv: 64.2, dscr: 1.35, property: 'Industrial', dq60: 0, cpr: 18, cdr: 0.75, severity: 30, lag: 18 },
      { key: 'L3', name: 'Office transitional loans', type: 'COMMERCIAL_MORTGAGE', balance: 64_000_000, margin: 395, floor: 3, term: 24, io: 24, lockout: 12, loans: 3, ltv: 72.6, dscr: 0.98, property: 'Office', dq60: 4.7, cpr: 6, cdr: 4, severity: 40, lag: 24 },
      { key: 'L4', name: 'Hospitality bridge loans', type: 'COMMERCIAL_MORTGAGE', balance: 66_000_000, margin: 365, floor: 3, term: 28, io: 28, lockout: 12, loans: 4, ltv: 66.1, dscr: 1.4, property: 'Hospitality', dq60: 0, cpr: 15, cdr: 1.5, severity: 35, lag: 18 },
    ],
    classes: [
      { key: 'A', label: 'Class A', priority: 1, amount: 450_000_000, spread: 145, rating: 'AAA' },
      { key: 'AS', label: 'Class A-S', priority: 2, amount: 80_000_000, spread: 185, rating: 'AAA' },
      { key: 'B', label: 'Class B', priority: 3, amount: 55_000_000, spread: 215, rating: 'AA-' },
      { key: 'C', label: 'Class C', priority: 4, amount: 50_000_000, spread: 260, rating: 'A-' },
      { key: 'D', label: 'Class D', priority: 5, amount: 45_000_000, spread: 310, deferrable: true, rating: 'BBB-' },
      { key: 'E', label: 'Class E', priority: 6, amount: 30_000_000, spread: 410, deferrable: true, rating: 'BB-' },
      { key: 'PS', label: 'Preferred shares', residual: true, amount: 90_000_000 },
    ],
    holdings: [
      { cls: 'C', par: 30_000_000, tradeDate: '2026-02-26', price: 100, marks: [['2026-03-31', 100], ['2026-06-30', 100.3], ['2026-09-30', 100.45]] },
      { cls: 'D', par: 20_000_000, tradeDate: '2026-02-26', price: 99.5, marks: [['2026-03-31', 99.5], ['2026-06-30', 99.65], ['2026-09-30', 99.1]] },
    ],
    deal: { subtype: 'COMMERCIAL_MORTGAGE', type: 'Securitization', opened: '2026-01-20', team: 'R. Okafor, P. Danvers', pricing: 'C at par, SOFR + 260; D at 99.50, SOFR + 310' },
  },
  {
    key: 'BAYSIDE', name: 'Bayside Commercial Mortgage Trust 2024-C5', kind: 'CMBS', collateral: 'fixed-rate commercial mortgages (conduit)', closing: '2024-11-21', cutoff: '2024-10-31',
    frequency: 'MONTHLY', paymentDay: 17, principalPay: 'SEQUENTIAL', servicingBps: 6, trusteeBps: 2, cleanup: 1, servicer: 'Midland Loan Services (master)', trustee: 'Computershare Trust Company, N.A.',
    legalFinal: '2057-11-17', instrument: 'CMBS', dayCount: '30_360',
    description: 'Fixed-rate conduit CMBS: ten-year office, retail, multifamily and industrial loans, mostly interest-only with balloons at maturity, and five-year lodging loans; defeasance lockout for most of the term. The horizontal risk retention class is the residual.',
    lines: [
      { key: 'L1', name: 'Office loans', type: 'COMMERCIAL_MORTGAGE', balance: 190_000_000, coupon: 6.85, term: 118, amort: 360, io: 118, lockout: 112, loans: 9, ltv: 58.3, dscr: 1.62, property: 'Office', dq60: 0, cpr: 3, cdr: 2, severity: 40, lag: 18 },
      { key: 'L2', name: 'Retail loans', type: 'COMMERCIAL_MORTGAGE', balance: 228_000_000, coupon: 6.7, term: 117, amort: 360, io: 57, lockout: 111, loans: 14, ltv: 60.8, dscr: 1.71, property: 'Retail', dq60: 0, cpr: 3, cdr: 1.25, severity: 35, lag: 18 },
      { key: 'L3', name: 'Multifamily loans', type: 'COMMERCIAL_MORTGAGE', balance: 247_000_000, coupon: 6.35, term: 118, amort: 360, io: 118, lockout: 112, loans: 11, ltv: 62.4, dscr: 1.45, property: 'Multifamily', dq60: 0, cpr: 5, cdr: 0.75, severity: 30, lag: 18 },
      { key: 'L4', name: 'Industrial loans', type: 'COMMERCIAL_MORTGAGE', balance: 171_000_000, coupon: 6.25, term: 116, amort: 360, io: 116, lockout: 110, loans: 8, ltv: 57.9, dscr: 1.88, property: 'Industrial', dq60: 0, cpr: 4, cdr: 0.5, severity: 30, lag: 18 },
      { key: 'L5', name: 'Lodging loans (5-year)', type: 'COMMERCIAL_MORTGAGE', balance: 114_000_000, coupon: 7.4, term: 59, amort: 300, io: 0, lockout: 53, loans: 4, ltv: 61.7, dscr: 1.95, property: 'Hospitality', dq60: 0, cpr: 5, cdr: 1.5, severity: 35, lag: 18 },
    ],
    classes: [
      { key: 'A1', label: 'Class A-1', priority: 1, amount: 23_750_000, coupon: 5.2, rating: 'AAA' },
      { key: 'ASB', label: 'Class A-SB', priority: 2, amount: 35_000_000, coupon: 5.45, rating: 'AAA' },
      { key: 'A4', label: 'Class A-4', priority: 3, amount: 290_000_000, coupon: 5.55, rating: 'AAA' },
      { key: 'A5', label: 'Class A-5', priority: 4, amount: 316_250_000, coupon: 5.65, rating: 'AAA' },
      { key: 'AS', label: 'Class A-S', priority: 5, amount: 90_250_000, coupon: 6, rating: 'AAA' },
      { key: 'B', label: 'Class B', priority: 6, amount: 42_750_000, coupon: 6.35, rating: 'AA-' },
      { key: 'C', label: 'Class C', priority: 7, amount: 38_000_000, coupon: 6.75, deferrable: true, rating: 'A-' },
      { key: 'D', label: 'Class D', priority: 8, amount: 28_500_000, coupon: 6.85, deferrable: true, rating: 'BBB-' },
      { key: 'E', label: 'Class E', priority: 9, amount: 19_000_000, coupon: 7, deferrable: true, rating: 'BB-' },
      { key: 'RR', label: 'Class F-RR (risk retention)', residual: true, amount: 66_500_000 },
    ],
    holdings: [{ cls: 'B', par: 25_000_000, tradeDate: '2024-11-21', price: 98.75, marks: [['2024-12-31', 98.9], ['2025-03-31', 99.5], ['2025-06-30', 100.2], ['2025-09-30', 99.4], ['2025-12-31', 98.95], ['2026-03-31', 99.6], ['2026-06-30', 100.3], ['2026-09-30', 100.8]] }],
    deal: { subtype: 'COMMERCIAL_MORTGAGE', type: 'Securitization', opened: '2024-10-15', team: 'P. Danvers, J. Lindqvist', pricing: 'B at 98.75, 6.35% fixed' },
  },
  {
    key: 'WRENFIELD', name: 'Wrenfield Residential Whole Loan SPV', kind: 'SPV', collateral: 're-performing and second-lien residential whole loans', closing: '2025-09-30', cutoff: '2025-08-31',
    frequency: 'MONTHLY', paymentDay: 20, principalPay: 'SEQUENTIAL', servicingBps: 50, trusteeBps: 3, servicer: 'Brookline Special Servicing', trustee: 'Halcyon (administrator)',
    legalFinal: '2055-09-20', instrument: 'ABS_RESIDUAL', dayCount: '30_360',
    description: 'A wholly owned SPV that bought residential whole loans; no notes, so every dollar of interest and principal after servicing and administration goes to the equity.',
    lines: [
      { key: 'L1', name: 'Re-performing 30-yr fixed', type: 'RESIDENTIAL_MORTGAGE', balance: 52_000_000, coupon: 5.1, term: 290, loans: 318, ltv: 58.2, fico: 664, property: 'Single family', dq60: 6.5, cpr: 6, cdr: 3, severity: 20, lag: 15 },
      { key: 'L2', name: 'Closed-end second liens', type: 'RESIDENTIAL_MORTGAGE', balance: 18_400_000, coupon: 9.85, term: 220, loans: 241, ltv: 74.3, fico: 712, property: 'Single family', dq60: 1.8, cpr: 14, cdr: 3.5, severity: 85, lag: 9 },
      { key: 'L3', name: 'Seasoned DSCR investor loans', type: 'RESIDENTIAL_MORTGAGE', balance: 16_000_000, coupon: 6.4, term: 330, loans: 58, ltv: 63.9, fico: 721, dscr: 1.31, property: '1-4 family rental', dq60: 2.2, cpr: 8, cdr: 1.5, severity: 30, lag: 14 },
    ],
    classes: [{ key: 'EQ', label: 'Membership interest (100% equity)', residual: true, amount: 86_400_000 }],
    holdings: [{ cls: 'EQ', par: 86_400_000, tradeDate: '2025-09-30', price: 92, marks: [] }],
    equityMarkOfPool: [['2025-09-30', 92], ['2025-12-31', 92.4], ['2026-03-31', 92.9], ['2026-06-30', 93.1], ['2026-09-30', 93.4]],
    deal: { subtype: 'RESIDENTIAL_MORTGAGE', type: 'Acquisition', opened: '2025-08-04', team: 'R. Okafor, M. Castellanos', pricing: 'Whole loans at 92.0 of balance' },
  },
];

export interface VehicleRun {
  poolOriginal: number;
  /** The pool lines at the cut-off. */
  lines: PoolLine[];
  projections: LineProjection[];
  classes: NoteClass[];
  run: WaterfallRun;
  /** Payment dates on or before AS_OF. */
  past: PaymentPeriod[];
}

/** One vehicle from its cut-off, at the assumptions on its pool lines and the stepped SOFR. */
export function runVehicle(v: VehicleDef): VehicleRun {
  const poolOriginal = sum(v.lines.map((l) => l.balance));
  const lines: PoolLine[] = v.lines.map((l) => ({
    id: l.key, name: l.name, type: l.type, balance: l.balance, originalBalance: l.balance, balanceDate: v.cutoff, couponPct: l.coupon ?? null, floating: l.margin != null,
    marginBps: l.margin ?? null, indexFloorPct: l.floor ?? null, remainingTermMonths: l.term, amortTermMonths: l.amort ?? null, ioMonthsRemaining: l.io ?? 0,
    lockoutMonthsRemaining: l.lockout ?? 0, loanCount: l.loans, ltvPct: l.ltv, fico: l.fico ?? null, dscr: l.dscr ?? null, propertyType: l.property ?? null,
    delinquent60Pct: l.dq60, cprPct: l.cpr, cdrPct: l.cdr, severityPct: l.severity, recoveryLagMonths: l.lag,
  }));
  const none = { cprPct: null, cdrPct: null, severityPct: null, recoveryLagMonths: null };
  const projections = lines.map((l) => projectLine(l, resolveAssumptions(l, none, none), sofr));
  const months = poolMonths(projections);
  const classes: NoteClass[] = v.classes.map((c) => ({
    id: c.key, code: c.key, name: c.label, priority: c.priority ?? 99, residual: c.residual === true, fixed: c.spread == null, couponPct: c.coupon ?? null, spreadBps: c.spread ?? null,
    indexFloorPct: c.spread != null ? 0 : null, originalBalance: c.amount, balance: c.amount, balanceDate: v.closing, deferrable: c.deferrable === true, legalFinal: v.legalFinal, rating: c.rating ?? null,
  }));
  const run = runNoteWaterfall({
    months, notes: classes, indexAt: sofr,
    terms: { frequencyMonths: 1, paymentDay: v.paymentDay, servicingFeeBps: v.servicingBps, trusteeFeeBps: v.trusteeBps, principalPay: v.principalPay, ocTriggerPct: v.ocTrigger ?? null, cleanupCallPct: v.cleanup ?? null, originalPoolBalance: poolOriginal, exerciseCall: true, poolSeverityPct: 30 },
  });
  return { poolOriginal, lines, projections, classes, run, past: run.periods.filter((p) => p.date <= AS_OF) };
}

/** A pool line's balance and terms after the collection period paid on a payment date. */
export function lineAfter(l: LineDef, proj: LineProjection, collectionEnd: string) {
  const k = proj.months.findIndex((m) => m.date === collectionEnd) + 1;
  const io0 = l.io ?? 0;
  return {
    balance: k > 0 ? proj.months[k - 1].end : 0, term: Math.max(0, l.term - k), io: Math.max(0, io0 - k), lockout: Math.max(0, (l.lockout ?? 0) - k),
    amort: l.amort == null ? null : k <= io0 ? l.amort : Math.max(1, l.amort - (k - io0)),
  };
}
