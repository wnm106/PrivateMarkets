/**
 * Writes supabase/seed/pe_investment_sample.sql: a private equity program and two portfolio companies,
 * for the private equity security surface (security-pe) and the deal page's Capital structure and Equity
 * cashflows tabs.
 *
 *   npx tsx scripts/seed-gen/pe-investment-sample.ts
 *
 *   Ashcombe Capital Partners V and its parallel fund, co-invest vehicle and employee co-invest vehicle:
 *   four allocation-eligible funds the buyouts are allocated across.
 *
 *   Corvane Industrial Software   closed buyout (March 2024): term loan B, senior notes, a sponsor bridge
 *                                 note, Series A preferred, common, management incentive units; held across
 *                                 all four vehicles, with a co-sponsor and management rollover beside us.
 *                                 Plan: preferred follow-on, bridge takeout, dividend recap, partial sale, exit.
 *   Pellridge Veterinary Partners buyout in allocation (target close 15 Feb 2027): term loan B and common,
 *                                 proposed across the four vehicles with the founder's rollover.
 *                                 Plan: follow-on for clinic add-ons, exit.
 *
 * Corvane's marks are what the same engine the surface uses (packages/graphql/src/lib/private-equity)
 * pays each class through the waterfall at each quarter end's EBITDA times multiple, so the fair values
 * on file and the value the surface works out agree at a quarter end.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialState, waterfall, type ClassInput, type HolderInput } from '../../packages/graphql/src/lib/private-equity/engine';

const OPEN = '9999-12-31';
const PREFIX = 'PEIS';
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

type Val = [code: string, attr: string, value: string, from: string, to: string];
const recs: Array<[code: string, domain: string, template: string, name: string, description: string]> = [];
const vals: Val[] = [];
const rels: Array<[parent: string, child: string, rel: string, from: string]> = [];
const notes: string[] = [];
const fixedAt = (code: string, attr: string, v: string | number | boolean, from: string) => vals.push([code, attr, String(v), from, OPEN]);
function dated(code: string, attr: string, points: Array<[string, string | number]>) {
  points.forEach(([from, v], i) => vals.push([code, attr, String(v), from, i + 1 < points.length ? dayBefore(points[i + 1][0]) : OPEN]));
}
const at = <T>(points: Array<[string, T]>, d: string): T => { let v = points[0][1]; for (const [x, y] of points) if (x <= d) v = y; return v; };
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
/** A dated figure read between its points, straight-line. */
const along = (points: Array<[string, number]>, d: string): number => {
  if (d <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i += 1) {
    const [a, x] = points[i - 1];
    const [b, y] = points[i];
    if (d <= b) return x + (y - x) * (ms(d) - ms(a)) / (ms(b) - ms(a));
  }
  return points[points.length - 1][1];
};
const quarterEnds = (first: string, last: string): string[] => {
  const out: string[] = [];
  let [y, m] = first.split('-').map(Number);
  for (;;) {
    const d = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    if (d > last) return out;
    out.push(d);
    m += 3;
    if (m > 12) { m -= 12; y += 1; }
  }
};
const daysAfter = (d: string, n: number) => new Date(ms(d) + n * 86400000).toISOString().slice(0, 10);
const isDebtKind = (k: Kind) => k === 'SENIOR_DEBT' || k === 'BOND' || k === 'BRIDGE';
const lienOf = (c: Cls) => c.kind === 'SENIOR_DEBT' ? '1st lien senior secured' : c.kind === 'BOND' ? 'Senior unsecured' : c.kind === 'BRIDGE' ? 'Subordinated' : c.kind === 'PREFERRED' ? 'Preferred equity' : c.kind === 'COMMON' ? 'Common equity' : 'Incentive units';
const couponOf = (c: Cls) => c.kind === 'SENIOR_DEBT' ? (c.spread != null ? `SOFR + ${c.spread} bps` : null) : c.kind === 'BOND' ? (c.coupon != null ? `${c.coupon}% fixed` : null) : c.kind === 'BRIDGE' ? (c.coupon != null ? `${c.coupon}% PIK` : null) : c.kind === 'PREFERRED' ? (c.prefRate != null ? `${c.prefRate}% PIK preferred` : null) : null;

// ---------------------------------------------------------------------------------------------
// The program: four vehicles the buyouts are allocated across.
// ---------------------------------------------------------------------------------------------
interface Fund { key: string; name: string; role: string; nav: number; commitments: number; undrawn: number; cash: number; descr: string }
const FUNDS: Fund[] = [
  { key: 'V', name: 'Ashcombe Capital Partners V', role: 'MAIN_FUND', nav: 1_900_000_000, commitments: 2_400_000_000, undrawn: 820_000_000, cash: 65_000_000, descr: 'Flagship buyout fund of the Ashcombe program (sample).' },
  { key: 'VA', name: 'Ashcombe Capital Partners V-A', role: 'PARALLEL_FUND', nav: 520_000_000, commitments: 650_000_000, undrawn: 230_000_000, cash: 18_000_000, descr: 'Parallel fund to Ashcombe Capital Partners V for investors who need a separate vehicle; invests alongside it pro rata (sample).' },
  { key: 'CI', name: 'Ashcombe V Co-Invest LP', role: 'CO_INVEST', nav: 160_000_000, commitments: 220_000_000, undrawn: 95_000_000, cash: 6_000_000, descr: 'Co-investment vehicle for limited partners taking extra exposure to selected Ashcombe V deals (sample).' },
  { key: 'EMP', name: 'Ashcombe Employee Co-Invest 2024 LP', role: 'EMPLOYEE_VEHICLE', nav: 22_000_000, commitments: 30_000_000, undrawn: 14_000_000, cash: 1_500_000, descr: 'Employee co-invest vehicle: Ashcombe staff investing alongside Fund V on the same terms (sample).' },
];
const fundCode = (k: string) => `${PREFIX}-FUND-${k}`;
for (const f of FUNDS) {
  recs.push([fundCode(f.key), 'FUND', 'FUND_STANDARD', f.name, f.descr]);
  const from = '2023-06-30';
  for (const [a, x] of [
    ['FUND_TYPE', 'CLOSED_END'], ['FUND_STRUCTURE', 'CLOSED_END'], ['FUND_STRATEGY', 'PRIVATE_EQUITY'], ['FUND_VEHICLE_ROLE', f.role], ['FUND_IS_ALLOCATION_ELIGIBLE', true],
    ['FUND_STATUS', 'Open'], ['FUND_VINTAGE', '2023'], ['NAV_CURRENCY', 'USD'], ['DOMICILE', 'US'], ['FUND_TOTAL_COMMITMENTS', f.commitments],
    ['FUND_ALLOWED_INSTRUMENT_TYPES', 'EQUITY,PREFERRED_EQUITY,LOAN,WARRANT'], ['FUND_SINGLE_ISSUER_LIMIT_PCT', 20], ['FUND_MGMT_FEE_PCT', f.role === 'EMPLOYEE_VEHICLE' ? 0 : 1.75],
    ['FUND_CARRY_PCT', f.role === 'EMPLOYEE_VEHICLE' ? 0 : 20], ['FUND_HURDLE_PCT', 8],
  ] as Array<[string, string | number | boolean]>) fixedAt(fundCode(f.key), a, x, from);
  dated(fundCode(f.key), 'NAV', [['2026-09-30', f.nav]]);
  dated(fundCode(f.key), 'FUND_UNDRAWN_COMMITMENTS', [['2026-09-30', f.undrawn]]);
  dated(fundCode(f.key), 'FUND_CASH_BALANCE', [['2026-09-30', f.cash]]);
}

// ---------------------------------------------------------------------------------------------
// The companies.
// ---------------------------------------------------------------------------------------------
type Kind = ClassInput['kind'];
interface Cls {
  key: string; label: string; kind: Kind; rank: number; from: string;
  assetClass: string; instrument: string; maturity?: string; coupon?: number; spread?: number; pik?: boolean;
  principal?: Array<[string, number]>; units?: number; issuePrice?: number; prefRate?: number; liqPref?: number; participating?: boolean; conversion?: number;
  strike?: number; vested?: Array<[string, number]>; tranche?: { hold: number; seniority: string };
}
interface Holding { key: string; cls: string; name: string; kind: string; units: Array<[string, number]>; cost?: number; note?: string }
interface Pos { fund: string; cls: string; units: number; cost: number; trade: string }
/** Funds outside the sample that take the originated debt: the client's credit funds. Their proposals are hypothetical, so their books do not change. */
const CREDIT_FUNDS: Record<string, { code: string; name: string }> = {
  'MDL-ON': { code: 'HALY-FUND-MDL-ON', name: 'Meridian DL IV: Onshore LP' },
  'MDL-OFF': { code: 'HALY-FUND-MDL-OFF', name: 'Meridian DL IV: Offshore Feeder' },
  'MDL-SMA': { code: 'HALY-FUND-MDL-SMA', name: 'Meridian DL IV: Pension SMA' },
  'POC-MAIN': { code: 'HALY-FUND-POC-MAIN', name: 'Pioneer OC: Main Fund' },
};
interface Plan { key: string; name: string; date: string; kind: string; cls?: string; fundedBy?: string; amount?: number; ebitda?: number; multiple?: number; sold?: number; note: string }
interface Company {
  key: string; name: string; descr: string; sector: string; dealSector: string; country: string; from: string;
  entry?: { date: string; ev: number }; ebitda: Array<[string, number]>; multiple: Array<[string, number]>; cash: Array<[string, number]>;
  classes: Cls[]; holdings: Holding[]; positions: Pos[]; plan: Plan[];
  deal: { stage: string; opened: string; close: string; type: string; team: string; descr: string; proposed: boolean };
  /** Quarter ends to mark our positions at (closed deals only). */
  marks: string[];
  /** The company's quarterly reporting: shares of revenue, and what the balance sheet is built from. */
  books: Books;
}
interface Books {
  quarters: string[]; margin: number; cogs: number; sm: number; rd: number; da: number; amortization: number; base: number;
  dso: number; prepaid: number; ppe: number; ap: number; accrued: number; deferred: number; contributed: number; taxPct: number;
  /** Debt before the buyout, for a company reporting while still owned by its founder. */
  priorDebt?: { amount: number; ratePct: number };
  /** Cash on the statements before the buyout, when it differs from the cash the company closes with. */
  priorCash?: Array<[string, number]>;
}

const COMPANIES: Company[] = [
  {
    key: 'CORV', name: 'Corvane Industrial Software', sector: 'Software', dealSector: 'Vertical software', country: 'United States', from: '2024-03-28',
    descr: 'Vertical software for discrete manufacturers: shop-floor scheduling, quality and maintenance, sold by subscription to mid-market plants (sample portfolio company).',
    entry: { date: '2024-03-28', ev: 1_150_000_000 },
    ebitda: [['2024-03-28', 92_000_000], ['2024-12-31', 101_000_000], ['2025-12-31', 109_000_000], ['2026-06-30', 114_000_000], ['2026-09-30', 118_000_000]],
    multiple: [['2024-03-28', 12.5], ['2025-12-31', 12.0]],
    cash: [['2024-03-28', 20_000_000], ['2025-12-31', 35_000_000], ['2026-09-30', 103_000_000]],
    classes: [
      { key: 'TLB', label: 'Term Loan B', kind: 'SENIOR_DEBT', rank: 1, from: '2024-03-28', assetClass: 'Senior_Loan', instrument: 'LOAN', maturity: '2031-03-28', spread: 475,
        principal: [['2024-03-28', 460_000_000], ['2025-03-28', 455_400_000], ['2026-03-28', 450_800_000]], tranche: { hold: 0, seniority: 'Senior secured' } },
      { key: 'SNR', label: '7.875% Senior Notes due 2032', kind: 'BOND', rank: 2, from: '2024-03-28', assetClass: 'High_Yield', instrument: 'BOND', maturity: '2032-04-01', coupon: 7.875,
        principal: [['2024-03-28', 200_000_000]], tranche: { hold: 0, seniority: 'Senior unsecured' } },
      { key: 'BRG', label: '12% PIK Sponsor Bridge Note', kind: 'BRIDGE', rank: 3, from: '2026-09-30', assetClass: 'Mezzanine', instrument: 'LOAN', maturity: '2027-09-30', coupon: 12, pik: true,
        principal: [['2026-09-30', 60_000_000]], tranche: { hold: 100, seniority: 'Subordinated' } },
      { key: 'PREF', label: 'Series A Preferred', kind: 'PREFERRED', rank: 4, from: '2024-03-28', assetClass: 'PRIVATE_EQUITY', instrument: 'PREFERRED_EQUITY',
        units: 150_000, issuePrice: 1000, prefRate: 8, liqPref: 1, participating: false, conversion: 66.6667, tranche: { hold: 90, seniority: 'Equity-linked' } },
      { key: 'COM', label: 'Common Units', kind: 'COMMON', rank: 5, from: '2024-03-28', assetClass: 'PRIVATE_EQUITY', instrument: 'EQUITY', units: 34_000_000, issuePrice: 10,
        tranche: { hold: r4((19 + 5.5 + 4.5 + 0.5) / 34 * 100), seniority: 'Equity-linked' } },
      { key: 'MIP', label: 'Management Incentive Units', kind: 'INCENTIVE', rank: 5, from: '2024-03-28', assetClass: 'PRIVATE_EQUITY', instrument: 'EQUITY', units: 4_200_000, strike: 10,
        vested: [['2024-03-28', 0], ['2025-03-28', 20], ['2026-03-28', 40]] },
    ],
    holdings: [
      { key: 'LND', cls: 'TLB', name: 'Term loan B lender group', kind: 'LENDER', units: [['2024-03-28', 460_000_000], ['2025-03-28', 455_400_000], ['2026-03-28', 450_800_000]], note: 'Syndicated; Kingsgate Bank as agent.' },
      { key: 'NTS', cls: 'SNR', name: 'Senior noteholders', kind: 'LENDER', units: [['2024-03-28', 200_000_000]], note: '144A notes, widely held.' },
      { key: 'RDG-P', cls: 'PREF', name: 'Ridgeway Partners', kind: 'CO_SPONSOR', units: [['2024-03-28', 15_000]], cost: 15_000_000, note: 'Minority co-sponsor; tag-along and one board seat.' },
      { key: 'RDG-C', cls: 'COM', name: 'Ridgeway Partners', kind: 'CO_SPONSOR', units: [['2024-03-28', 1_500_000]], cost: 15_000_000 },
      { key: 'MGT', cls: 'COM', name: 'Management rollover', kind: 'MANAGEMENT', units: [['2024-03-28', 3_000_000]], cost: 30_000_000, note: 'Founders and executives rolled 30m of proceeds.' },
      { key: 'MIP', cls: 'MIP', name: 'Management incentive pool', kind: 'MANAGEMENT', units: [['2024-03-28', 4_200_000]], cost: 0, note: 'Vests 20% a year from closing; fully on an exit.' },
    ],
    positions: [
      { fund: 'V', cls: 'PREF', units: 105_000, cost: 105_000_000, trade: '2024-03-28' },
      { fund: 'VA', cls: 'PREF', units: 30_000, cost: 30_000_000, trade: '2024-03-28' },
      { fund: 'V', cls: 'COM', units: 19_000_000, cost: 190_000_000, trade: '2024-03-28' },
      { fund: 'VA', cls: 'COM', units: 5_500_000, cost: 55_000_000, trade: '2024-03-28' },
      { fund: 'CI', cls: 'COM', units: 4_500_000, cost: 45_000_000, trade: '2024-03-28' },
      { fund: 'EMP', cls: 'COM', units: 500_000, cost: 5_000_000, trade: '2024-03-28' },
      { fund: 'V', cls: 'BRG', units: 42_000_000, cost: 42_000_000, trade: '2026-09-30' },
      { fund: 'VA', cls: 'BRG', units: 12_000_000, cost: 12_000_000, trade: '2026-09-30' },
      { fund: 'CI', cls: 'BRG', units: 6_000_000, cost: 6_000_000, trade: '2026-09-30' },
    ],
    plan: [
      { key: 'FO', name: 'Series A follow-on for the Halden Controls add-on', date: '2027-03-31', kind: 'FOLLOW_ON', cls: 'PREF', amount: 80_000_000, note: 'Funds the Halden Controls acquisition and takes out the bridge.' },
      { key: 'BR', name: 'Bridge note repaid', date: '2027-04-01', kind: 'BRIDGE_REPAY', cls: 'BRG', note: 'Repaid with accrued PIK from the follow-on.' },
      { key: 'RC', name: 'Dividend recap', date: '2028-06-30', kind: 'DIVIDEND_RECAP', cls: 'TLB', amount: 120_000_000, note: 'Incremental term loan; proceeds paid to common.' },
      { key: 'PS', name: 'Partial sale to a continuation investor', date: '2029-09-30', kind: 'PARTIAL_REALIZATION', ebitda: 150_000_000, multiple: 13.0, sold: 40, note: 'Sell 40% of the equity at 13.0x.' },
      { key: 'EX', name: 'Exit', date: '2031-06-30', kind: 'FULL_EXIT', ebitda: 178_000_000, multiple: 13.5, note: 'Sale of the company at 13.5x.' },
    ],
    deal: { stage: 'CLOSED', opened: '2023-11-06', close: '2024-03-28', type: 'Acquisition', team: 'E. Harrington, D. Mbeki, L. Sato', proposed: false,
      descr: 'Buyout of Corvane Industrial Software from its founders at 12.5x LTM EBITDA, funded with term loan B, senior notes, Series A preferred and common; a 12% PIK sponsor bridge added in September 2026 and held as cash ahead of the Halden Controls add-on.' },
    books: { quarters: quarterEnds('2024-06-30', '2026-09-30'), margin: 0.35, cogs: 0.24, sm: 0.18, rd: 0.15, da: 0.02, amortization: 7_500_000, base: 0.043,
      dso: 55, prepaid: 0.015, ppe: 0.04, ap: 0.05, accrued: 0.06, deferred: 0.16, contributed: 490_000_000, taxPct: 25 },
    marks: ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30', '2025-12-31', '2026-03-31', '2026-06-30', '2026-09-30'],
  },
  {
    key: 'PELL', name: 'Pellridge Veterinary Partners', sector: 'Healthcare', dealSector: 'Healthcare services', country: 'United States', from: '2026-11-15',
    descr: 'Network of 64 general-practice and specialty veterinary clinics across the Southeast, being bought from its founder (sample portfolio company).',
    ebitda: [['2026-11-15', 40_000_000]], multiple: [['2026-11-15', 13.0]], cash: [['2026-11-15', 10_000_000]],
    classes: [
      { key: 'TLB', label: 'Term Loan B', kind: 'SENIOR_DEBT', rank: 1, from: '2026-11-15', assetClass: 'Senior_Loan', instrument: 'LOAN', maturity: '2033-02-15', spread: 500,
        principal: [['2026-11-15', 230_000_000]], tranche: { hold: 40, seniority: 'Senior secured' } },
      { key: 'BRG', label: '10% PIK Sponsor Bridge Facility', kind: 'BRIDGE', rank: 3, from: '2026-11-15', assetClass: 'Mezzanine', instrument: 'LOAN', maturity: '2028-02-15', coupon: 10, pik: true,
        principal: [['2026-11-15', 35_000_000]], tranche: { hold: 100, seniority: 'Subordinated' } },
      { key: 'COM', label: 'Common Units', kind: 'COMMON', rank: 5, from: '2026-11-15', assetClass: 'PRIVATE_EQUITY', instrument: 'EQUITY', units: 29_000_000, issuePrice: 10,
        tranche: { hold: r4(24.5 / 29 * 100), seniority: 'Equity-linked' } },
      { key: 'MIP', label: 'Management Incentive Units', kind: 'INCENTIVE', rank: 5, from: '2026-11-15', assetClass: 'PRIVATE_EQUITY', instrument: 'EQUITY', units: 3_000_000, strike: 10,
        vested: [['2026-11-15', 0]] },
    ],
    holdings: [
      { key: 'LND', cls: 'TLB', name: 'Term loan B lenders (committed)', kind: 'LENDER', units: [['2026-11-15', 138_000_000]], note: 'Committed financing from outside lenders; funds at closing. Our credit funds take the other 92m.' },
      { key: 'FDR', cls: 'COM', name: 'Founder rollover', kind: 'MANAGEMENT', units: [['2026-11-15', 4_500_000]], cost: 45_000_000, note: 'Dr. Ellen Pell rolls 45m of proceeds.' },
      { key: 'MIP', cls: 'MIP', name: 'Management incentive pool', kind: 'MANAGEMENT', units: [['2026-11-15', 3_000_000]], cost: 0, note: 'Vests 20% a year from closing.' },
    ],
    positions: [
      { fund: 'V', cls: 'COM', units: 16_000_000, cost: 160_000_000, trade: '2026-11-15' },
      { fund: 'VA', cls: 'COM', units: 4_500_000, cost: 45_000_000, trade: '2026-11-15' },
      { fund: 'CI', cls: 'COM', units: 3_500_000, cost: 35_000_000, trade: '2026-11-15' },
      { fund: 'EMP', cls: 'COM', units: 500_000, cost: 5_000_000, trade: '2026-11-15' },
      { fund: 'V', cls: 'BRG', units: 25_000_000, cost: 25_000_000, trade: '2026-11-15' },
      { fund: 'VA', cls: 'BRG', units: 7_000_000, cost: 7_000_000, trade: '2026-11-15' },
      { fund: 'CI', cls: 'BRG', units: 3_000_000, cost: 3_000_000, trade: '2026-11-15' },
      // The term loan is originated, not kept by the sponsor: our credit funds take 92m of it, outside lenders the rest.
      { fund: 'MDL-ON', cls: 'TLB', units: 45_000_000, cost: 45_000_000, trade: '2026-11-15' },
      { fund: 'MDL-OFF', cls: 'TLB', units: 20_000_000, cost: 20_000_000, trade: '2026-11-15' },
      { fund: 'MDL-SMA', cls: 'TLB', units: 12_000_000, cost: 12_000_000, trade: '2026-11-15' },
      { fund: 'POC-MAIN', cls: 'TLB', units: 15_000_000, cost: 15_000_000, trade: '2026-11-15' },
    ],
    plan: [
      { key: 'BR', name: 'Bridge taken out by an incremental term loan', date: '2027-08-31', kind: 'BRIDGE_REPAY', cls: 'BRG', fundedBy: 'TLB', note: 'The lenders add the bridge and its PIK to the term loan; the sponsor funds are repaid.' },
      { key: 'FO', name: 'Follow-on for clinic add-ons', date: '2028-06-30', kind: 'FOLLOW_ON', cls: 'COM', amount: 40_000_000, note: 'Buys about ten clinics at 8x.' },
      { key: 'EX', name: 'Exit', date: '2031-12-31', kind: 'FULL_EXIT', ebitda: 72_000_000, multiple: 13.5, note: 'Sale of the company at 13.5x.' },
    ],
    deal: { stage: 'ALLOCATION', opened: '2026-09-08', close: '2027-02-15', type: 'Acquisition', team: 'D. Mbeki, P. Varga', proposed: true,
      descr: 'Buyout of Pellridge Veterinary Partners from its founder at 13.0x LTM EBITDA: 230m term loan B (92m to our credit funds), a 35m 10% PIK sponsor bridge that an incremental term loan takes out in August 2027, and 290m of common, of which the founder rolls 45m.' },
    marks: [],
    books: { quarters: quarterEnds('2025-12-31', '2026-09-30'), margin: 0.22, cogs: 0.52, sm: 0.04, rd: 0, da: 0.035, amortization: 0, base: 0,
      dso: 12, prepaid: 0.01, ppe: 0.3, ap: 0.05, accrued: 0.06, deferred: 0.01, contributed: 25_000_000, taxPct: 25, priorDebt: { amount: 38_000_000, ratePct: 7.25 },
      priorCash: [['2025-12-31', 9_000_000], ['2026-03-31', 14_500_000], ['2026-06-30', 20_000_000], ['2026-09-30', 25_500_000]] },
  },
];

let flowNo = 0;
for (const co of COMPANIES) {
  const coCode = `${PREFIX}-CO-${co.key}`;
  const dealCode = `${PREFIX}-DEAL-${co.key}`;
  const secCode = (k: string) => `${PREFIX}-SEC-${co.key}-${k}`;
  const trCode = (k: string) => `${PREFIX}-TR-${co.key}-${k}`;
  recs.push([coCode, 'ISSUER', 'ISSUER_STANDARD', co.name, co.descr]);
  for (const [a, x] of [['SECTOR', co.sector], ['COUNTRY', co.country], ['CURRENCY', 'USD']] as Array<[string, string]>) fixedAt(coCode, a, x, co.from);
  if (co.entry) { fixedAt(coCode, 'PE_ENTRY_DATE', co.entry.date, co.from); fixedAt(coCode, 'PE_ENTRY_ENTERPRISE_VALUE', co.entry.ev, co.from); }
  dated(coCode, 'PE_LTM_EBITDA', co.ebitda);
  dated(coCode, 'PE_EV_MULTIPLE', co.multiple);
  dated(coCode, 'PE_CASH_BALANCE', co.cash);

  // ---------- classes ----------
  for (const c of co.classes) {
    const code = secCode(c.key);
    const name = `${co.name} ${c.label}`;
    const what = c.kind === 'SENIOR_DEBT' ? `SOFR + ${c.spread} first lien term loan` : c.kind === 'BOND' ? `${c.coupon}% senior unsecured notes` : c.kind === 'BRIDGE' ? `${c.coupon}% PIK bridge note from the sponsor's funds` : c.kind === 'PREFERRED' ? `${c.prefRate}% PIK preferred, ${c.liqPref}x non-participating, convertible` : c.kind === 'INCENTIVE' ? `profits interests struck at ${c.strike}` : 'common equity';
    recs.push([code, 'SECURITY', 'SECURITY_STANDARD', name, `${what} of ${co.name} (sample).`]);
    rels.push([code, coCode, 'SECURITY_ISSUER', c.from]);
    const fixed: Array<[string, string | number | boolean]> = [
      ['ASSET_CLASS', c.assetClass], ['INSTRUMENT_TYPE', c.instrument], ['CURRENCY', 'USD'], ['ISSUANCE_DATE', c.from], ['PE_CLASS_KIND', c.kind], ['PE_CLASS_RANK', c.rank],
    ];
    if (c.maturity) fixed.push(['MATURITY_DATE', c.maturity]);
    if (c.spread != null) fixed.push(['SPREAD_BPS', c.spread], ['IS_FIXED_RATE', false], ['COUPON_TYPE', 'FLOATING']);
    if (c.coupon != null) fixed.push(['COUPON_RATE', c.coupon], ['IS_FIXED_RATE', true], ['COUPON_TYPE', 'FIXED']);
    if (c.pik) fixed.push(['PIK_TOGGLE_FLAG', true]);
    if (c.principal) fixed.push(['ORIGINAL_PRINCIPAL_AMOUNT', c.principal[0][1]]);
    if (c.prefRate != null) fixed.push(['PE_PREF_RATE_PCT', c.prefRate], ['PE_PREF_ACCRUAL_START', c.from]);
    if (c.liqPref != null) fixed.push(['PE_LIQ_PREF_MULTIPLE', c.liqPref], ['PE_PARTICIPATING', c.participating === true]);
    if (c.conversion != null) fixed.push(['PE_CONVERSION_RATIO', c.conversion]);
    if (c.strike != null) fixed.push(['PE_STRIKE_PRICE', c.strike]);
    for (const [a, x] of fixed) fixedAt(code, a, x, c.from);
    if (c.principal) dated(code, 'CURRENT_OUTSTANDING_AMOUNT', c.principal);
    if (c.units != null) dated(code, 'PE_UNITS_OUTSTANDING', [[c.from, c.units]]);
    if (c.issuePrice != null) dated(code, 'PE_ISSUE_PRICE', [[c.from, c.issuePrice]]);
    if (c.vested) dated(code, 'PE_VESTED_PCT', c.vested);
  }

  // ---------- everyone else on the cap table: the shared capital stack holder type ----------
  for (const h of co.holdings) {
    const code = `${PREFIX}-CTH-${co.key}-${h.key}`;
    const c = co.classes.find((x) => x.key === h.cls)!;
    recs.push([code, 'CAPITAL_STACK_HOLDER', 'CAPITAL_STACK_HOLDER_STANDARD', `${h.name}: ${co.name} ${c.label}`, `${h.name}'s holding of ${co.name} ${c.label} (sample).`]);
    rels.push([code, secCode(h.cls), 'CAPSTACK_HOLDER_SECURITY', h.units[0][0]]);
    fixedAt(code, 'CAPSTACK_HOLDER_NAME', h.name, h.units[0][0]);
    fixedAt(code, 'CAPSTACK_HOLDER_KIND', h.kind, h.units[0][0]);
    if (h.note) fixedAt(code, 'CAPSTACK_HOLDER_NOTE', h.note, h.units[0][0]);
    dated(code, 'CAPSTACK_HOLDER_UNITS', h.units);
    if (h.cost != null) dated(code, 'CAPSTACK_HOLDER_COST', [[h.units[0][0], h.cost]]);
  }

  // ---------- the plan: the shared capital plan line type ----------
  for (const p of co.plan) {
    const code = `${PREFIX}-PEP-${co.key}-${p.key}`;
    recs.push([code, 'CAPITAL_PLAN_LINE', 'CAPITAL_PLAN_LINE_STANDARD', `${co.name}: ${p.name}`, `Planned ${p.kind.toLowerCase().replace(/_/g, ' ')} for ${co.name} (sample).`]);
    rels.push([code, coCode, 'CAPPLAN_ISSUER', co.from]);
    if (p.cls) rels.push([code, secCode(p.cls), 'CAPPLAN_SECURITY', co.from]);
    if (p.fundedBy) rels.push([code, secCode(p.fundedBy), 'CAPPLAN_FUNDED_BY', co.from]);
    const v: Array<[string, string | number]> = [['CAPPLAN_DATE', p.date], ['CAPPLAN_KIND', p.kind], ['CAPPLAN_NOTE', p.note]];
    if (p.amount != null) v.push(['CAPPLAN_AMOUNT', p.amount]);
    if (p.ebitda != null) v.push(['CAPPLAN_EBITDA', p.ebitda]);
    if (p.multiple != null) v.push(['CAPPLAN_EV_MULTIPLE', p.multiple]);
    if (p.sold != null) v.push(['CAPPLAN_SOLD_PCT', p.sold]);
    for (const [a, x] of v) fixedAt(code, a, x, co.from);
  }

  // ---------- the deal, its tranches ----------
  recs.push([dealCode, 'DEAL', 'DEAL_STANDARD', `${co.name} buyout`, co.deal.descr]);
  rels.push([dealCode, coCode, 'DEAL_ISSUER', co.deal.opened]);
  const equityIn = co.positions.filter((p) => !isDebtKind(co.classes.find((c) => c.key === p.cls)!.kind)).reduce((s, p) => s + p.cost, 0);
  const totalIn = co.positions.reduce((s, p) => s + p.cost, 0);
  const sized = co.classes.filter((c) => c.tranche);
  const size = (c: Cls) => (c.principal ? c.principal[0][1] : (c.units ?? 0) * (c.issuePrice ?? 0));
  const dealSize = sized.reduce((s, c) => s + size(c), 0);
  for (const [a, x] of [
    ['DEAL_STRATEGY', 'PRIVATE_EQUITY'], ['DEAL_STAGE', co.deal.stage], ['DEAL_TYPE', co.deal.type], ['DEAL_SECTOR', co.dealSector], ['DEAL_VALUE', dealSize], ['DEAL_FACILITY_SIZE', dealSize],
    ['DEAL_TARGET_HOLD', totalIn], ['DEAL_DATE', co.deal.opened], ['DEAL_TARGET_CLOSE_DATE', co.deal.close], ['DEAL_DESCRIPTION', co.deal.descr], ['DEAL_TEAM', co.deal.team],
    ['DEAL_PRICING_SUMMARY', `${(co.entry?.ev ?? co.ebitda[0][1] * co.multiple[0][1]) / 1e6}m EV at ${co.multiple[0][1].toFixed(1)}x LTM EBITDA`], ['STATUS', co.deal.stage === 'CLOSED' ? 'Closed' : 'Active'],
  ] as Array<[string, string | number]>) fixedAt(dealCode, a, x, co.deal.opened);
  sized.forEach((c, i) => {
    const code = trCode(c.key);
    recs.push([code, 'DEAL_TRANCHE', 'DEAL_TRANCHE_STANDARD', `${co.name}: ${c.label}`, `The ${c.label} tranche of the ${co.name} buyout (sample).`]);
    rels.push([code, dealCode, 'TRANCHE_DEAL', co.deal.opened], [code, secCode(c.key), 'TRANCHE_SECURITY', co.deal.opened]);
    for (const [a, x] of [
      ['TRANCHE_SIZE', size(c)], ['TRANCHE_RANK', i + 1], ['TRANCHE_HOLD_PCT', c.tranche!.hold], ['TRANCHE_HOLD_AMOUNT', r2(size(c) * c.tranche!.hold / 100)],
      ['TRANCHE_IS_UNFUNDED', false], ['TRANCHE_IS_EQUITY_LINKED', !isDebtKind(c.kind)], ['TRANCHE_SENIORITY', c.tranche!.seniority],
      ['TRANCHE_PRICING', c.kind === 'BRIDGE' ? `${c.coupon}% PIK` : c.spread != null ? `S+${c.spread}` : c.coupon != null ? `${c.coupon}% fixed` : c.kind === 'PREFERRED' ? `${c.prefRate}% PIK preferred at ${c.issuePrice}` : `${c.issuePrice} a unit`],
    ] as Array<[string, string | number | boolean]>) fixedAt(code, a, x, co.deal.opened);
  });

  // ---------- the company's quarterly statements: what the deal's Financials and Balance sheet tabs read ----------
  // Revenue is the run-rate EBITDA over the margin; the balance sheet ties its debt to the cap table and its cash to
  // PE_CASH_BALANCE, and goodwill and intangibles take what is left so it balances (retained earnings are the
  // statements' own running net income, as the statement book works them out).
  {
    const b = co.books;
    let retained = 0;
    for (const end of b.quarters) {
      const code = `${PREFIX}-STMT-${co.key}-${end.slice(0, 4)}${end.slice(5, 7)}`;
      const known = daysAfter(end, 45);
      const ebitda = along(co.ebitda, end) / 4;
      const revenue = ebitda / b.margin;
      const ga = revenue * (1 - b.margin - b.cogs - b.sm - b.rd);
      const debtClasses = co.classes.filter((c) => c.principal && c.from <= end);
      const debt = b.priorDebt && end < co.from ? b.priorDebt.amount : debtClasses.reduce((s, c) => s + at(c.principal!, end), 0);
      const interest = b.priorDebt && end < co.from ? b.priorDebt.amount * b.priorDebt.ratePct / 400
        : debtClasses.reduce((s, c) => s + at(c.principal!, end) * ((c.spread != null ? b.base + c.spread / 10000 : (c.coupon ?? 0) / 100)) / 4, 0);
      const da = revenue * b.da + b.amortization;
      const pretax = ebitda - da - interest;
      const tax = Math.max(0, pretax) * b.taxPct / 100;
      retained += pretax - tax;
      const annual = revenue * 4;
      const cash = b.priorCash && end < co.from ? at(b.priorCash, end) : at(co.cash, end);
      const ar = annual * b.dso / 365;
      const prepaid = annual * b.prepaid;
      const ppe = annual * b.ppe;
      const ap = annual * b.ap;
      const accrued = annual * b.accrued;
      const deferred = annual * b.deferred;
      const goodwill = ap + accrued + deferred + debt + b.contributed + retained - (cash + ar + prepaid + ppe);
      const q = Math.floor((Number(end.slice(5, 7)) + 2) / 3);
      recs.push([code, 'STATEMENT_PERIOD', 'STATEMENT_PERIOD_STANDARD', `${co.name} Q${q} ${end.slice(0, 4)}`, `${co.name}'s reported quarter to ${end} (sample).`]);
      rels.push([code, coCode, 'STATEMENT_ISSUER', known]);
      const lines: Array<[string, string | number]> = [
        ['STATEMENT_END', end], ['STATEMENT_PERIOD_TYPE', 'QUARTER'], ['STATEMENT_BASIS', 'ACTUAL'], ['STATEMENT_RECEIVED_DATE', known],
        ['STATEMENT_REVENUE', r2(revenue)], ['STATEMENT_COGS', r2(revenue * b.cogs)], ['STATEMENT_SM', r2(revenue * b.sm)], ['STATEMENT_RD', r2(revenue * b.rd)], ['STATEMENT_GA', r2(ga)],
        ['STATEMENT_DA', r2(da)], ['STATEMENT_INTEREST', r2(interest)], ['STATEMENT_TAX', r2(tax)],
        ['STATEMENT_CASH', r2(cash)], ['STATEMENT_AR', r2(ar)], ['STATEMENT_PREPAID', r2(prepaid)], ['STATEMENT_PPE', r2(ppe)], ['STATEMENT_GOODWILL', r2(goodwill)],
        ['STATEMENT_AP', r2(ap)], ['STATEMENT_ACCRUED', r2(accrued)], ['STATEMENT_DEFERRED', r2(deferred)], ['STATEMENT_DEBT', r2(debt)], ['STATEMENT_CONTRIBUTED', b.contributed],
      ];
      for (const [a, x] of lines) fixedAt(code, a, x, known);
    }
    notes.push(`${co.name}: ${b.quarters.length} reported quarters ${b.quarters[0]} to ${b.quarters[b.quarters.length - 1]}.`);
  }

  // ---------- marks through the waterfall, quarter by quarter ----------
  const classesAt = (d: string): ClassInput[] => co.classes.filter((c) => c.from <= d).map((c) => ({
    id: c.key, code: c.key, name: c.label, kind: c.kind, rank: c.rank, principal: c.principal ? at(c.principal, d) : null, couponPct: c.coupon ?? null, pik: c.pik === true,
    maturity: c.maturity ?? null, units: c.units ?? null, issuePrice: c.issuePrice ?? null, prefRatePct: c.prefRate ?? null, accrualStart: c.prefRate != null ? c.from : null,
    liqPrefMultiple: c.liqPref ?? null, participating: c.participating === true, conversionRatio: c.conversion ?? null, strikePrice: c.strike ?? null,
    vestedPct: c.vested ? at(c.vested, d) : null, price: null,
  }));
  const holdersAt = (d: string): HolderInput[] => [
    ...co.holdings.filter((h) => h.units[0][0] <= d).map((h): HolderInput => ({ id: h.key, source: 'HOLDING', classId: h.cls, name: h.name, kind: 'OTHER', fundId: null, fundName: null, units: at(h.units, d), cost: h.cost ?? null, fairValue: null, hypothetical: false })),
    ...co.positions.filter((p) => p.trade <= d).map((p, i): HolderInput => ({ id: `P${i}`, source: 'POSITION', classId: p.cls, name: p.fund, kind: 'FUND', fundId: p.fund, fundName: p.fund, units: p.units, cost: p.cost, fairValue: null, hypothetical: false })),
  ];
  const priceAt = new Map<string, Array<[string, number]>>();
  for (const d of co.marks) {
    const state = initialState(d, classesAt(d), holdersAt(d));
    const w = waterfall(state, at(co.ebitda, d) * at(co.multiple, d), at(co.cash, d), d);
    for (const c of classesAt(d)) {
      if (c.kind === 'SENIOR_DEBT' || c.kind === 'BOND') continue;
      const paid = w.paidTo.get(c.id) ?? 0;
      const per = c.kind === 'BRIDGE' ? (c.principal ? (paid / c.principal) * 100 : 100) : c.units ? paid / c.units : 0;
      const list = priceAt.get(c.id) ?? [];
      list.push([d, r4(per)]);
      priceAt.set(c.id, list);
    }
    notes.push(`${co.name} ${d}: EV ${Math.round(at(co.ebitda, d) * at(co.multiple, d) / 1e6)}m, preferred ${r2((w.paidTo.get('PREF') ?? 0) / 1e6)}m, common ${w.commonPerUnit.toFixed(2)} a unit.`);
  }
  for (const [k, list] of priceAt) dated(secCode(k), 'PRICE', list);

  // ---------- the same cap table in the shared private debt model ----------
  // One CAPITAL_STRUCTURE per statement period, with a CAPITAL_STACK_TRANCHE per class, linked to
  // the class SECURITY. Credit and equity deals therefore read one model and one stack view.
  const statementCode = (end: string) => `${PREFIX}-STMT-${co.key}-${end.slice(0, 4)}${end.slice(5, 7)}`;
  const snapshots = co.deal.proposed
    ? [{ statementEnd: co.books.quarters[co.books.quarters.length - 1], snapshot: co.from, from: co.from }]
    : co.books.quarters.filter((end) => end >= co.from).map((end) => ({ statementEnd: end, snapshot: end, from: end }));
  for (const { statementEnd, snapshot, from } of snapshots) {
    const structureCode = `${PREFIX}-CS-${co.key}-${statementEnd.replace(/-/g, '')}`;
    const ebitda = at(co.ebitda, snapshot);
    const multiple = at(co.multiple, snapshot);
    const ev = r2(ebitda * multiple);
    const cash = at(co.cash, snapshot);
    const classes = classesAt(snapshot);
    const snapshotHolders = holdersAt(snapshot);
    const state = initialState(snapshot, classes, snapshotHolders);
    const w = waterfall(state, ev, 0, snapshot);
    recs.push([structureCode, 'CAPITAL_STRUCTURE', 'CAPITAL_STRUCTURE_STANDARD', `${co.name} capital structure, ${statementEnd}`, `${co.name}'s whole capital stack at the end of the statement period (sample).`]);
    rels.push([structureCode, statementCode(statementEnd), 'CAPSTRUCT_STATEMENT', from]);
    fixedAt(structureCode, 'CAPSTRUCT_ENTERPRISE_VALUE', ev, from);
    fixedAt(structureCode, 'CAPSTRUCT_VALUATION_BASIS', `${multiple.toFixed(1)}x LTM EBITDA`, from);
    fixedAt(structureCode, 'CAPSTRUCT_EV_MULTIPLE', multiple, from);
    fixedAt(structureCode, 'CAPSTRUCT_LTM_EBITDA', ebitda, from);
    fixedAt(structureCode, 'CAPSTRUCT_CASH', cash, from);
    for (const c of classes) {
      const original = co.classes.find((x) => x.key === c.id)!;
      const code = `${structureCode}-${c.id}`;
      const debt = isDebtKind(c.kind);
      const outstanding = debt ? (state.classes.get(c.id)?.principal ?? 0) : (w.paidTo.get(c.id) ?? 0);
      const commitment = debt ? (original.principal?.[0]?.[1] ?? outstanding) : outstanding;
      const names = [
        ...new Set([
          ...snapshotHolders.filter((h) => h.classId === c.id && h.source === 'POSITION').map(() => 'Our funds'),
          ...snapshotHolders.filter((h) => h.classId === c.id && h.source !== 'POSITION').map((h) => h.name),
        ]),
      ];
      recs.push([code, 'CAPITAL_STACK_TRANCHE', 'CAPITAL_STACK_TRANCHE_STANDARD', c.name, `${c.name} in ${co.name}'s capital stack at ${statementEnd} (sample).`]);
      rels.push([code, structureCode, 'CAPSTACK_TRANCHE_STRUCTURE', from], [code, secCode(c.id), 'CAPSTACK_TRANCHE_SECURITY', from]);
      for (const [a, x] of [
        ['CAPSTACK_PRIORITY', c.rank], ['CAPSTACK_LIEN', lienOf(original)], ['CAPSTACK_IS_EQUITY', !debt], ['CAPSTACK_HOLDER', names.join(', ') || 'Holders'],
        ['CAPSTACK_COMMITMENT', r2(commitment)], ['CAPSTACK_OUTSTANDING', r2(outstanding)], ['CAPSTACK_KIND', c.kind],
      ] as Array<[string, string | number | boolean]>) fixedAt(code, a, x, from);
      const coupon = couponOf(original);
      if (coupon) fixedAt(code, 'CAPSTACK_COUPON', coupon, from);
      if (c.units != null) fixedAt(code, 'CAPSTACK_UNITS', c.units, from);
      if (c.issuePrice != null) fixedAt(code, 'CAPSTACK_ISSUE_PRICE', c.issuePrice, from);
      if (c.prefRatePct != null) fixedAt(code, 'CAPSTACK_PREF_RATE_PCT', c.prefRatePct, from);
      if (c.prefRatePct != null && c.accrualStart) fixedAt(code, 'CAPSTACK_PREF_ACCRUAL_START', c.accrualStart, from);
      if (c.liqPrefMultiple != null) fixedAt(code, 'CAPSTACK_LIQ_PREF_MULTIPLE', c.liqPrefMultiple, from);
      if (c.liqPrefMultiple != null) fixedAt(code, 'CAPSTACK_PARTICIPATING', c.participating === true, from);
      if (c.conversionRatio != null) fixedAt(code, 'CAPSTACK_CONVERSION_RATIO', c.conversionRatio, from);
      if (c.strikePrice != null) fixedAt(code, 'CAPSTACK_STRIKE_PRICE', c.strikePrice, from);
      if (original.vested) fixedAt(code, 'CAPSTACK_VESTED_PCT', at(original.vested, snapshot), from);
    }
  }
  notes.push(`${co.name}: ${snapshots.length} capital structure${snapshots.length === 1 ? '' : 's'} in the shared capital-stack model.`);

  // ---------- our positions ----------
  for (const p of co.positions) {
    const c = co.classes.find((x) => x.key === p.cls)!;
    const f = FUNDS.find((x) => x.key === p.fund) ?? { key: p.fund, ...CREDIT_FUNDS[p.fund] };
    const fCode = CREDIT_FUNDS[p.fund]?.code ?? fundCode(p.fund);
    const code = `${PREFIX}-POS-${co.key}-${p.cls}-${p.fund}`;
    const debt = isDebtKind(c.kind);
    recs.push([code, 'POSITION', 'POSITION_STANDARD', `${f.name}: ${co.name} ${c.label}`, `${f.name}'s ${co.deal.proposed ? 'proposed ' : ''}holding of ${co.name} ${c.label} (sample).`]);
    rels.push([code, fCode, 'POSITION_FUND', p.trade], [code, secCode(p.cls), 'POSITION_SECURITY', p.trade]);
    if (c.tranche) rels.push([code, trCode(p.cls), 'POSITION_TRANCHE', p.trade]);
    const v: Array<[string, string | number | boolean]> = [
      ['POSITION_CURRENCY', 'USD'], ['POSITION_TYPE', debt ? 'DEBT' : 'EQUITY'], ['TRADE_DATE', p.trade], ['POSITION_COST', p.cost], ['COST_BASIS', p.cost],
    ];
    if (debt) v.push(['FUNDED_PAR_AMOUNT', p.units]); else v.push(['SHARES_HELD', p.units]);
    if (co.deal.proposed) v.push(['POSITION_IS_HYPOTHETICAL', true], ['POSITION_SCENARIO_CODE', dealCode], ['POSITION_ALLOCATION_ROLE', 'PROPOSAL'], ['MARKET_VALUE', p.cost]);
    for (const [a, x] of v) fixedAt(code, a, x, p.trade);
    if (co.deal.proposed) continue;

    flowNo += 1;
    const cf = `${PREFIX}-CF-${co.key}-${String(flowNo).padStart(3, '0')}`;
    recs.push([cf, 'CASH_FLOW', 'STANDARD_CASHFLOW', `${co.name} ${c.label} purchase ${p.trade} (${f.name})`, `Sample purchase of ${co.name} ${c.label} by ${f.name}.`]);
    rels.push([code, cf, 'POSITION_CASHFLOW', p.trade]);
    for (const [a, x] of [['CASHFLOW_TYPE', 'PURCHASE'], ['CASHFLOW_DATE', p.trade], ['CASHFLOW_SETTLE_DATE', p.trade], ['AMOUNT', String(p.cost)], ['PAYMENT_STATUS', 'PAID'], ['CURRENCY', 'USD']] as Array<[string, string]>) vals.push([cf, a, x, p.trade, OPEN]);
    if (debt) vals.push([cf, 'CASHFLOW_FACE_AMOUNT', String(p.units), p.trade, OPEN]);

    const prices = (priceAt.get(p.cls) ?? []).filter(([d]) => d >= p.trade);
    const points: Array<[string, number]> = [[p.trade, debt ? 100 : p.cost / p.units], ...prices.filter(([d]) => d > p.trade)];
    dated(code, 'FAIR_MARKET_PRICE', points.map(([d, x]) => [d, r4(x)]));
    dated(code, 'POSITION_MARK', points.map(([d, x]) => [d, r4(x)]));
    dated(code, 'MARKET_VALUE', points.map(([d, x]) => [d, r2(debt ? p.units * x / 100 : p.units * x)]));
    const last = points[points.length - 1];
    notes.push(`  ${f.name} ${c.label}: cost ${Math.round(p.cost / 1e6)}m, ${debt ? 'price' : 'per unit'} ${last[1].toFixed(2)} at ${last[0]}.`);
  }
  if (co.deal.proposed) notes.push(`${co.name}: ${co.deal.stage.toLowerCase()}, ${Math.round(equityIn / 1e6)}m of equity proposed across ${new Set(co.positions.filter((p) => !isDebtKind(co.classes.find((c) => c.key === p.cls)!.kind)).map((p) => p.fund)).size} vehicles, target close ${co.deal.close}.`);
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const recordRows = recs.map(([code, domain, template, name, desc]) => `        (${q(code)}, ${q(domain)}, ${q(template)}, ${q(name)}, ${q(desc)})`).join(',\n');
const valueRows = vals.map(([code, a, x, from, to]) => `        (${q(code)}, ${q(a)}, ${q(x)}, DATE ${q(from)}, DATE ${q(to)})`).join(',\n');
const relRows = rels.map(([p, c, rel, from]) => `        (${q(p)}, ${q(c)}, ${q(rel)}, DATE ${q(from)})`).join(',\n');

const sql = `-- ============================================================================
-- Private equity sample: the Ashcombe Capital Partners V program and two portfolio companies, for the
-- private equity security surface (security-pe) and the deal page's Capital structure, Balance sheet, Exit,
-- Waterfall and Equity cashflows tabs.
--
--   Ashcombe Capital Partners V, V-A (parallel), V Co-Invest LP and Employee Co-Invest 2024 LP:
--   four allocation-eligible funds the buyouts are allocated across.
--   Corvane Industrial Software    closed March 2024: term loan B, senior notes, a 12% PIK sponsor bridge,
--                                  Series A preferred, common, incentive units; held in all four vehicles.
--   Pellridge Veterinary Partners  in allocation, target close 15 February 2027: term loan B (92m proposed to
--                                  four of the client's credit sleeves), a 10% PIK sponsor bridge that an
--                                  incremental term loan takes out (CAPPLAN_FUNDED_BY), and common proposed
--                                  across the four vehicles (shown pro forma until it closes).
--   Every financing is a deal tranche, so the allocation grid allocates each one. Each company has quarterly
--   statements (STATEMENT_PERIOD, STATEMENT_ISSUER) whose debt and cash tie to the cap table.
--
-- Each company is an ISSUER (PE_LTM_EBITDA, PE_EV_MULTIPLE, PE_CASH_BALANCE dated), each class a SECURITY
-- linked by SECURITY_ISSUER with its PE_CLASS_KIND, our funds' positions linked by POSITION_SECURITY,
-- POSITION_FUND and POSITION_TRANCHE, everyone else's holdings CAPITAL_STACK_HOLDER records
-- (CAPSTACK_HOLDER_SECURITY), and the plan CAPITAL_PLAN_LINE records (CAPPLAN_ISSUER, CAPPLAN_SECURITY).
-- Each statement period also has a CAPITAL_STRUCTURE with one CAPITAL_STACK_TRANCHE per class, in the
-- same private debt model the credit deals use. Corvane's marks are what the waterfall pays each class
-- at each quarter end's EBITDA times multiple.
${notes.map((n) => `--   ${n}`).join('\n')}
--
-- Generated by scripts/seed-gen/pe-investment-sample.ts (the engine in packages/graphql/src/lib/private-equity);
-- change the figures there and run it again: npx tsx scripts/seed-gen/pe-investment-sample.ts
-- Needs migrations 20270590100000_private_equity_investments, 20270600100000_pe_deal_tabs and 20270731100000_unified_capital_stack, and seed security_handoff.sql.
-- Run: psql "$DATABASE_URL" -f supabase/seed/pe_investment_sample.sql
-- Safe to run again: records are added once by code and this sample's values replaced.
-- ============================================================================

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"peInvestmentSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HOME-FUND-MSC1' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE NOTICE 'Skipping the private equity sample: the home client (%) or the MANUAL source (%) missing', v_client, v_src;
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'CAPITAL_STACK_HOLDER') THEN
        RAISE EXCEPTION 'Apply migration 20270731100000_unified_capital_stack first';
    END IF;

    CREATE TEMP TABLE t_rec (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    CREATE TEMP TABLE t_link (parent_code text, child_code text, rel_code text, vfrom date) ON COMMIT DROP;

    INSERT INTO t_rec VALUES
${recordRows};

    INSERT INTO t_val VALUES
${valueRows};

    INSERT INTO t_link VALUES
${relRows};

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT r.entity_code, r.domain_code, t.id, r.entity_name, r.description, v_client, TRUE, v_mark
    FROM t_rec r JOIN metadata_register.domain_templates t ON t.template_code = r.template_code
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = r.entity_code AND x.client_id = v_client);

    UPDATE entity_instances.master_entities me
    SET entity_name = r.entity_name, description = r.description, is_active = TRUE
    FROM t_rec r
    WHERE me.entity_code = r.entity_code AND me.client_id = v_client;

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'peInvestmentSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, v_src, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.vfrom, v.vto, v_rank, v_mark
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, l.rel_code, TRUE, l.vfrom, v_mark
    FROM t_link l
    JOIN entity_instances.master_entities p ON p.entity_code = l.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = l.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = l.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = l.rel_code
    );

    RAISE NOTICE 'Private equity sample: % records, % values, % links', (SELECT count(*) FROM t_rec), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_link);
END $$;
`;

const out = join(__dirname, '../../supabase/seed/pe_investment_sample.sql');
writeFileSync(out, sql);
console.log(notes.join('\n'));
console.log(`${recs.length} records, ${vals.length} values, ${rels.length} links -> ${out}`);
