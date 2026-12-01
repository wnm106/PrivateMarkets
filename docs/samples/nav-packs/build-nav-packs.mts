/**
 * Builds the sample administrator NAV packs for Halyard Senior Credit Fund II:
 * Q2 2026 (June 30, compared with March 31) and Q3 2026 (September 30, compared
 * with June 30). One data model feeds both quarters, so Q3's opening figures are
 * Q2's closing figures.
 *
 *   npx tsx docs/samples/nav-packs/build-nav-packs.mts
 *
 * The statements and the schedule of investments are printed in thousands, laid
 * out the way the report reader expects (financial-report.ts). The supporting
 * schedules (trial balance, capital accounts, fees, waterfall, valuation support,
 * calls and commitments) are in whole dollars. See README.md for the figures and
 * what the reconciliation should find.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { waterfallTiers } from '../../../packages/graphql/src/lib/nav-pack';
import { daysBetween } from '../../../packages/graphql/src/lib/fund-rec';

const here = dirname(fileURLToPath(import.meta.url));
const FUND = 'Halyard Senior Credit Fund II';
const ADMIN = 'Quayside Fund Administration';
const GP = 'Halyard Capital Partners II GP, LLC';

/* ------------------------------------------------------------------ model */

type Quarter = 'Q1' | 'Q2' | 'Q3';
const DATES: Record<Quarter, { end: string; label: string; short: string }> = {
  Q1: { end: '2026-03-31', label: 'March 31, 2026', short: '3/31/2026' },
  Q2: { end: '2026-06-30', label: 'June 30, 2026', short: '6/30/2026' },
  Q3: { end: '2026-09-30', label: 'September 30, 2026', short: '9/30/2026' },
};

/** Balance sheets, $000. */
const BS: Record<Quarter, Record<string, number>> = {
  Q1: { senior: 146000, unitranche: 150600, mezz: 56400, abl: 55250, investments: 408250, cash: 9400, receivable: 5400, assets: 423050,
    facility: 133000, feePayable: 1870, accrued: 980, liabilities: 135850, contributions: 295000, distributions: -24000, accumulated: 16200, netAssets: 287200 },
  Q2: { senior: 150500, unitranche: 159100, mezz: 57300, abl: 54400, investments: 421300, cash: 11700, receivable: 5700, assets: 438700,
    facility: 122100, feePayable: 1880, accrued: 1120, liabilities: 125100, contributions: 330000, distributions: -42500, accumulated: 26100, netAssets: 313600 },
  Q3: { senior: 147800, unitranche: 149400, mezz: 55800, abl: 76500, investments: 429500, cash: 21400, receivable: 6100, assets: 457000,
    facility: 110000, feePayable: 1900, accrued: 1300, liabilities: 113200, contributions: 360000, distributions: -52000, accumulated: 35800, netAssets: 343800 },
};

/** Flows for the quarter ending on the date, $000. */
const FLOWS: Record<'Q2' | 'Q3', Record<string, number>> = {
  Q2: { interest: 11900, pik: 550, feeIncome: 750, income: 13200, mgmt: 1880, facilityInterest: 2950, professional: 950, other: 420, expenses: 6200,
    nii: 7000, realized: 2100, unrealized: 800, gains: 2900, netIncrease: 9900, contributions: 35000, distributions: -18500, netCapital: 16500,
    totalIncrease: 26400, purchases: -38000, proceeds: 28400, receivableChange: -300, accruedChange: 150, operating: -3300, facilityChange: -10900,
    financing: 5600, cashChange: 2300 },
  Q3: { interest: 12400, pik: 600, feeIncome: 800, income: 13800, mgmt: 1900, facilityInterest: 3200, professional: 900, other: 400, expenses: 6400,
    nii: 7400, realized: 3900, unrealized: -1600, gains: 2300, netIncrease: 9700, contributions: 30000, distributions: -9500, netCapital: 20500,
    totalIncrease: 30200, purchases: -44200, proceeds: 38900, receivableChange: -400, accruedChange: 200, operating: 1300, facilityChange: -12100,
    financing: 8400, cashChange: 9700 },
};

interface Holding {
  company: string; cls: 'senior' | 'unitranche' | 'mezz' | 'abl'; industry: string; footnotes: string;
  reference: string; rate: (sofr: number) => string; maturity: string;
  par: number; cost: number; fair: number;
}

const CLASS_NAME: Record<Holding['cls'], string> = {
  senior: 'First Lien Senior Secured Debt',
  unitranche: 'Unitranche Debt',
  mezz: 'Mezzanine Debt',
  // The POSITION_TYPE list takes "Senior Secured Debt", not an asset-based wording. The balance sheet line is "Asset-based".
  abl: 'Senior Secured Debt',
};
const CLASS_NOTE: Record<Holding['cls'], string> = {
  senior: 'Senior secured', unitranche: 'Unitranche', mezz: 'Mezzanine', abl: 'Asset-based',
};

const floating = (spread: number) => (sofr: number) => `${(sofr + spread).toFixed(2)}%`;
const fixed = (rate: number) => () => `${rate.toFixed(2)}%`;
const SOFR: Record<'Q2' | 'Q3', number> = { Q2: 4.1, Q3: 3.95 };

/** Schedule of investments, $000. Cost Q2 416,200 and Q3 426,000, so unrealized moves from 5,100 to 3,500: -1,600. */
const HOLDINGS: Record<'Q2' | 'Q3', Holding[]> = {
  Q2: [
    { company: 'Northwind Logistics, LLC', cls: 'senior', industry: 'Transportation: Cargo', footnotes: '(1)(2)', reference: 'S + 5.75%', rate: floating(5.75), maturity: '3/15/2030', par: 52000, cost: 52000, fair: 52000 },
    { company: 'Harbor Foods Holdings, Inc.', cls: 'senior', industry: 'Beverage, Food, & Tobacco', footnotes: '(1)(2)(3)', reference: 'S + 5.50% (2.00% PIK)', rate: floating(5.5), maturity: '6/30/2029', par: 39700, cost: 39700, fair: 38900 },
    { company: 'Pinecrest Education Group, LLC', cls: 'senior', industry: 'Services: Consumer', footnotes: '(1)(2)', reference: 'S + 5.25%', rate: floating(5.25), maturity: '9/30/2030', par: 25800, cost: 25800, fair: 25750 },
    { company: 'Kestrel Aerospace, Inc.', cls: 'senior', industry: 'Aerospace & Defense', footnotes: '(1)(2)', reference: 'S + 5.00%', rate: floating(5), maturity: '4/30/2031', par: 7900, cost: 7900, fair: 8130 },
    { company: 'Fenwick Packaging, LLC', cls: 'senior', industry: 'Containers, Packaging, & Glass', footnotes: '(1)(2)(4)', reference: 'S + 6.00%', rate: floating(6), maturity: '11/15/2029', par: 28900, cost: 25000, fair: 25720 },
    { company: 'Quillon Health Partners, LLC', cls: 'unitranche', industry: 'Healthcare & Pharmaceuticals', footnotes: '(1)(2)', reference: 'S + 6.25%', rate: floating(6.25), maturity: '8/31/2030', par: 48000, cost: 48000, fair: 48400 },
    { company: 'Ridgeline Dental Holdings, LLC', cls: 'unitranche', industry: 'Healthcare & Pharmaceuticals', footnotes: '(1)(2)', reference: 'S + 6.00%', rate: floating(6), maturity: '2/28/2031', par: 28000, cost: 28000, fair: 28350 },
    { company: 'Cobalt Software, Inc.', cls: 'unitranche', industry: 'High Tech Industries', footnotes: '(1)(2)', reference: 'S + 6.50%', rate: floating(6.5), maturity: '5/31/2030', par: 55000, cost: 55000, fair: 55800 },
    { company: 'Vantage Payments, LLC', cls: 'unitranche', industry: 'Services: Business', footnotes: '(1)(2)', reference: 'S + 6.25%', rate: floating(6.25), maturity: '10/31/2030', par: 26000, cost: 26000, fair: 26550 },
    { company: 'Sable Energy Services, LLC', cls: 'mezz', industry: 'Energy: Oil & Gas', footnotes: '(2)', reference: 'Fixed', rate: fixed(12.5), maturity: '12/31/2030', par: 30000, cost: 30000, fair: 32100 },
    { company: 'Bluewater Marine Holdings, LLC', cls: 'mezz', industry: 'Transportation: Consumer', footnotes: '(2)(3)', reference: 'Fixed (3.00% PIK)', rate: fixed(13), maturity: '7/31/2031', par: 24700, cost: 24700, fair: 25200 },
    { company: 'Meridian Specialty Finance, LLC', cls: 'abl', industry: 'FIRE: Finance', footnotes: '(1)(2)(5)', reference: 'S + 4.75%', rate: floating(4.75), maturity: '1/31/2029', par: 36000, cost: 36000, fair: 36300 },
    { company: 'Atlas Industrial Rentals, Inc.', cls: 'abl', industry: 'Capital Equipment', footnotes: '(1)(2)(5)', reference: 'S + 4.50%', rate: floating(4.5), maturity: '6/30/2029', par: 18100, cost: 18100, fair: 18100 },
  ],
  Q3: [
    { company: 'Northwind Logistics, LLC', cls: 'senior', industry: 'Transportation: Cargo', footnotes: '(1)(2)', reference: 'S + 5.75%', rate: floating(5.75), maturity: '3/15/2030', par: 52000, cost: 52000, fair: 52850 },
    { company: 'Harbor Foods Holdings, Inc.', cls: 'senior', industry: 'Beverage, Food, & Tobacco', footnotes: '(1)(2)(3)', reference: 'S + 5.50% (2.00% PIK)', rate: floating(5.5), maturity: '6/30/2029', par: 40000, cost: 40000, fair: 38080 },
    { company: 'Pinecrest Education Group, LLC', cls: 'senior', industry: 'Services: Consumer', footnotes: '(1)(2)', reference: 'S + 5.25%', rate: floating(5.25), maturity: '9/30/2030', par: 36000, cost: 36000, fair: 36400 },
    { company: 'Kestrel Aerospace, Inc.', cls: 'senior', industry: 'Aerospace & Defense', footnotes: '(1)(2)', reference: 'S + 5.00%', rate: floating(5), maturity: '4/30/2031', par: 20000, cost: 20000, fair: 20470 },
    { company: 'Quillon Health Partners, LLC', cls: 'unitranche', industry: 'Healthcare & Pharmaceuticals', footnotes: '(1)(2)', reference: 'S + 6.25%', rate: floating(6.25), maturity: '8/31/2030', par: 48000, cost: 48000, fair: 48500 },
    { company: 'Ridgeline Dental Holdings, LLC', cls: 'unitranche', industry: 'Healthcare & Pharmaceuticals', footnotes: '(1)(2)', reference: 'S + 6.00%', rate: floating(6), maturity: '2/28/2031', par: 28000, cost: 28000, fair: 28300 },
    { company: 'Cobalt Software, Inc.', cls: 'unitranche', industry: 'High Tech Industries', footnotes: '(1)(2)', reference: 'S + 6.50%', rate: floating(6.5), maturity: '5/31/2030', par: 45000, cost: 45000, fair: 45900 },
    { company: 'Vantage Payments, LLC', cls: 'unitranche', industry: 'Services: Business', footnotes: '(1)(2)', reference: 'S + 6.25%', rate: floating(6.25), maturity: '10/31/2030', par: 26000, cost: 26000, fair: 26700 },
    { company: 'Sable Energy Services, LLC', cls: 'mezz', industry: 'Energy: Oil & Gas', footnotes: '(2)', reference: 'Fixed', rate: fixed(12.5), maturity: '12/31/2030', par: 30000, cost: 30000, fair: 31800 },
    { company: 'Bluewater Marine Holdings, LLC', cls: 'mezz', industry: 'Transportation: Consumer', footnotes: '(2)(3)', reference: 'Fixed (3.00% PIK)', rate: fixed(13), maturity: '7/31/2031', par: 25000, cost: 25000, fair: 24000 },
    { company: 'Meridian Specialty Finance, LLC', cls: 'abl', industry: 'FIRE: Finance', footnotes: '(1)(2)(5)', reference: 'S + 4.75%', rate: floating(4.75), maturity: '1/31/2029', par: 42000, cost: 42000, fair: 42400 },
    { company: 'Atlas Industrial Rentals, Inc.', cls: 'abl', industry: 'Capital Equipment', footnotes: '(1)(2)(5)', reference: 'S + 4.50%', rate: floating(4.5), maturity: '6/30/2029', par: 34000, cost: 34000, fair: 34100 },
  ],
};

/** Investors and commitments, in dollars, as on file (INVESTOR_COMMITMENT). */
const INVESTORS: Array<{ key: string; name: string; commitment: number; gp?: boolean }> = [
  { key: 'eastbrook', name: 'Eastbrook Pension Plan', commitment: 100_000_000 },
  { key: 'northgate', name: "Northgate Teachers' Retirement", commitment: 90_000_000 },
  { key: 'crestline', name: 'Crestline Insurance Co.', commitment: 80_000_000 },
  { key: 'lakeshore', name: 'Lakeshore Insurance', commitment: 60_000_000 },
  { key: 'marlow', name: 'Marlow Family Office', commitment: 60_000_000 },
  { key: 'ashford', name: 'Ashford Endowment', commitment: 50_000_000 },
  { key: 'sterling', name: 'Sterling Wealth Platform', commitment: 45_000_000 },
  { key: 'brandt', name: 'Brandt Holdings', commitment: 40_000_000 },
  { key: 'oakhaven', name: 'Oakhaven Foundation', commitment: 25_000_000 },
  { key: 'pinnacle', name: 'Pinnacle Re', commitment: 20_000_000 },
  { key: 'calder', name: 'Calder Family Trust', commitment: 15_000_000 },
  { key: 'gp', name: 'GP and affiliates', commitment: 15_000_000, gp: true },
];
const TOTAL_COMMITMENTS = 600_000_000;

/** Capital calls and distributions, as on file (CAPITAL_ACTIVITY). */
const CALLS = [
  { no: 1, date: '2024-11-15', amount: 100_000_000 }, { no: 2, date: '2025-02-14', amount: 60_000_000 },
  { no: 3, date: '2025-05-15', amount: 45_000_000 }, { no: 4, date: '2025-08-15', amount: 35_000_000 },
  { no: 5, date: '2025-11-14', amount: 30_000_000 }, { no: 6, date: '2026-02-13', amount: 25_000_000 },
  { no: 7, date: '2026-05-15', amount: 35_000_000 }, { no: 8, date: '2026-08-14', amount: 30_000_000 },
];
const DISTRIBUTIONS = [
  { date: '2025-06-27', amount: 2_000_000 }, { date: '2025-09-26', amount: 4_000_000 }, { date: '2025-12-19', amount: 7_000_000 },
  { date: '2026-03-27', amount: 11_000_000 }, { date: '2026-06-26', amount: 18_500_000 }, { date: '2026-09-25', amount: 9_500_000 },
];

const FEE_RATE = 1.25;
const CARRY = { carryPct: 10, prefPct: 6, catchUpPct: 100 };
const DUE = { Q2: { received: '2026-07-28', certified: 'July 28, 2026' }, Q3: { received: '2026-10-27', certified: 'October 27, 2026' } };

/** Carry the waterfall gives at a quarter end, worked the way the reconciliation works it (fund-rec.ts). */
function carryAt(q: Quarter) {
  const end = DATES[q].end;
  const b = BS[q];
  const contributions = b.contributions * 1000;
  const distributions = Math.abs(b.distributions) * 1000;
  const nav = b.netAssets * 1000;
  const calls = CALLS.filter((call) => call.date <= end);
  const hurdle = calls.reduce((total, call) => total + call.amount * (CARRY.prefPct / 100) * (daysBetween(call.date, end) / 365), 0);
  const profit = nav + distributions - contributions;
  const excess = Math.max(0, profit - hurdle);
  const carry = Math.max(0, Math.min(excess * (CARRY.catchUpPct / 100), (CARRY.carryPct / 100) * profit));
  const tiers = waterfallTiers({ basis: 'WATERFALL', ready: true, contributions, distributions, profit, hurdle, excess, carry, admin: carry, ...CARRY, sources: [] });
  const gp = Math.round(tiers.reduce((total, tier) => total + tier.gp, 0));
  return { contributions, distributions, nav, profit, hurdle, excess, carry: gp, tiers, calls };
}

/** Splits a total across investors by commitment, in whole dollars, the remainder on the largest. */
function split(total: number, weights: number[]): number[] {
  const sumW = weights.reduce((a, b) => a + b, 0);
  const parts = weights.map((w) => Math.round((total * w) / sumW));
  const diff = total - parts.reduce((a, b) => a + b, 0);
  parts[0] += diff;
  return parts;
}

interface Account {
  name: string; gp: boolean; commitment: number; opening: number; contributions: number; distributions: number; fee: number;
  pnl: number; carry: number; closing: number; carryBalance: number; contributedItd: number; unfunded: number; ownershipPct: number;
}

/** Each investor's capital at a quarter end: its commitment share of net assets, less its share of the carry, which the GP holds. */
function capitalAt(q: Quarter): number[] {
  const nav = BS[q].netAssets * 1000;
  const carry = carryAt(q).carry;
  const preCarry = split(nav, INVESTORS.map((i) => i.commitment));
  const lpWeights = INVESTORS.map((i) => (i.gp ? 0 : i.commitment));
  const carryTaken = split(carry, lpWeights);
  return INVESTORS.map((i, index) => (i.gp ? preCarry[index] + carry : preCarry[index] - carryTaken[index]));
}

function accounts(q: 'Q2' | 'Q3'): Account[] {
  const prev: Quarter = q === 'Q2' ? 'Q1' : 'Q2';
  const f = FLOWS[q];
  const weights = INVESTORS.map((i) => i.commitment);
  const opening = capitalAt(prev);
  const closing = capitalAt(q);
  const contributions = split(f.contributions * 1000, weights);
  const distributions = split(Math.abs(f.distributions) * 1000, weights);
  const fee = split(f.mgmt * 1000, weights);
  const carryMove = carryAt(q).carry - carryAt(prev).carry;
  const lpCarry = split(carryMove, INVESTORS.map((i) => (i.gp ? 0 : i.commitment)));
  const carry = INVESTORS.map((i, index) => (i.gp ? carryMove : -lpCarry[index]));
  const contributedItd = split(BS[q].contributions * 1000, weights);
  const nav = BS[q].netAssets * 1000;
  return INVESTORS.map((i, index) => {
    // Allocated profit or loss is what rolls the account: everything else is a figure of its own.
    const pnl = closing[index] - opening[index] - contributions[index] + distributions[index] - carry[index];
    return {
      name: i.name, gp: Boolean(i.gp), commitment: i.commitment, opening: opening[index], contributions: contributions[index],
      distributions: distributions[index], fee: fee[index], pnl, carry: carry[index], closing: closing[index],
      carryBalance: i.gp ? carryAt(q).carry : 0, contributedItd: contributedItd[index], unfunded: i.commitment - contributedItd[index],
      ownershipPct: Math.round((closing[index] / nav) * 1e6) / 1e4,
    };
  });
}

/* ------------------------------------------------------------- rendering */

const thousands = (value: number | null | undefined, dollar = false): string => {
  if (value == null) return '';
  const text = value === 0 ? '—' : value < 0 ? `(${Math.abs(value).toLocaleString('en-US')})` : value.toLocaleString('en-US');
  return dollar ? `$ ${text}` : text;
};
const dollars = thousands;
const pct = (value: number, digits = 1) => value.toFixed(digits);
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

class Pack {
  doc!: PDFDocument;
  font!: PDFFont;
  bold!: PDFFont;
  pageNo = 0;
  constructor(readonly q: 'Q2' | 'Q3') {}

  async init() {
    this.doc = await PDFDocument.create();
    this.font = await this.doc.embedFont(StandardFonts.Helvetica);
    this.bold = await this.doc.embedFont(StandardFonts.HelveticaBold);
    this.doc.setTitle(`${FUND} — NAV pack, quarter ended ${DATES[this.q].label}`);
    this.doc.setAuthor(ADMIN);
    this.doc.setSubject('Quarterly NAV package (sample data)');
    this.doc.setCreator('tapestrai docs/samples/nav-packs/build-nav-packs.mts');
  }

  page(landscape = false): PDFPage {
    const page = this.doc.addPage(landscape ? [792, 612] : [612, 792]);
    this.pageNo += 1;
    const width = page.getWidth();
    this.put(page, `${ADMIN}  |  Sample data for testing  |  Page ${this.pageNo}`, width / 2, page.getHeight() - 24, 'center', 7, this.font, 0.45);
    return page;
  }

  put(page: PDFPage, text: string, x: number, top: number, align: 'left' | 'right' | 'center' = 'left', size = 9, font = this.font, grey = 0) {
    if (!text) return;
    const width = font.widthOfTextAtSize(text, size);
    const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
    page.drawText(text, { x: left, y: page.getHeight() - top, size, font, color: rgb(grey, grey, grey) });
  }

  rule(page: PDFPage, x1: number, x2: number, top: number) {
    page.drawLine({ start: { x: x1, y: page.getHeight() - top }, end: { x: x2, y: page.getHeight() - top }, thickness: 0.5, color: rgb(0.3, 0.3, 0.3) });
  }

  /** The heading every statement page carries: the fund, the title, the units. */
  heading(page: PDFPage, title: string, sub: string | null = '(in thousands)') {
    const mid = page.getWidth() / 2;
    this.put(page, FUND, mid, 56, 'center', 11, this.bold);
    this.put(page, title, mid, 70, 'center', 11, this.bold);
    if (sub) this.put(page, sub, mid, 83, 'center', 9);
  }

  /** A statement: label rows with amounts right-aligned at the column edges. */
  statement(title: string, headers: string[][], edges: number[], rows: Array<[string, number, Array<string>, boolean?]>, footer = true) {
    const page = this.page();
    this.heading(page, title);
    headers.forEach((lines, index) => lines.forEach((text, line) => this.put(page, text, edges[index], 112 + line * 11, 'right', 8.5, this.bold)));
    const headerBottom = 112 + (Math.max(...headers.map((h) => h.length)) - 1) * 11;
    this.rule(page, edges[0] - 70, edges[edges.length - 1], headerBottom + 5);
    let top = headerBottom + 22;
    for (const [label, indent, amounts, strong] of rows) {
      if (label === '') { top += 6; continue; }
      const font = strong ? this.bold : this.font;
      this.put(page, label, 56 + indent * 10, top, 'left', 9, font);
      amounts.forEach((amount, index) => this.put(page, amount, edges[index], top, 'right', 9, font));
      top += 14;
    }
    if (footer) this.put(page, 'See accompanying notes to the financial statements.', page.getWidth() / 2, 740, 'center', 8);
    return page;
  }

  /** A whole-dollar table for the supporting schedules. Columns: [header lines, right edge or left x, align]. */
  table(page: PDFPage, top: number, columns: Array<{ head: string[]; x: number; align: 'left' | 'right' }>, rows: Array<{ cells: string[]; strong?: boolean; ruleAbove?: boolean }>, size = 8) {
    const lines = Math.max(...columns.map((c) => c.head.length));
    columns.forEach((c) => c.head.forEach((text, i) => this.put(page, text, c.x, top + (lines - c.head.length + i) * 10, c.align, size, this.bold)));
    const left = Math.min(...columns.map((c) => (c.align === 'left' ? c.x : c.x - 60)));
    const right = Math.max(...columns.map((c) => (c.align === 'right' ? c.x : c.x + 60)));
    let y = top + lines * 10 + 2;
    this.rule(page, left, right, y - 6);
    y += 8;
    for (const row of rows) {
      if (row.ruleAbove) this.rule(page, left, right, y - 9);
      row.cells.forEach((text, i) => this.put(page, text, columns[i].x, y, columns[i].align, size, row.strong ? this.bold : this.font));
      y += size + 4.5;
    }
    return y;
  }

  title(page: PDFPage, title: string, sub: string) {
    const mid = page.getWidth() / 2;
    this.put(page, FUND, mid, 56, 'center', 11, this.bold);
    this.put(page, title, mid, 70, 'center', 11, this.bold);
    this.put(page, sub, mid, 83, 'center', 9);
  }

  paragraph(page: PDFPage, text: string, x: number, top: number, width: number, size = 9, font = this.font): number {
    const words = text.split(/\s+/);
    let line = '';
    let y = top;
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width) {
        this.put(page, line, x, y, 'left', size, font);
        y += size + 3.5;
        line = word;
      } else line = next;
    }
    if (line) { this.put(page, line, x, y, 'left', size, font); y += size + 3.5; }
    return y + 4;
  }
}

async function build(q: 'Q2' | 'Q3') {
  const pack = new Pack(q);
  await pack.init();
  const prev: Quarter = q === 'Q2' ? 'Q1' : 'Q2';
  const now = BS[q];
  const then = BS[prev];
  const f = FLOWS[q];
  const end = DATES[q];
  const before = DATES[prev];
  const nav = now.netAssets;

  /* cover */
  {
    const page = pack.page();
    pack.put(page, FUND, 306, 200, 'center', 20, pack.bold);
    pack.put(page, 'Quarterly NAV Package', 306, 232, 'center', 14);
    pack.put(page, `For the quarter ended ${end.label}`, 306, 254, 'center', 12);
    pack.put(page, `Prepared by ${ADMIN} for ${GP}`, 306, 290, 'center', 10);
    pack.put(page, `Issued ${DUE[q].certified}. Unaudited.`, 306, 306, 'center', 10);
    const parts = [
      'NAV summary and bridge',
      'Financial statements: assets and liabilities, operations, changes in net assets, cash flows',
      'Schedule of investments',
      'Notes to the financial statements',
      'Trial balance',
      "Capital account summary (partners' capital by investor)",
      'Management fee calculation',
      'Carried interest: hypothetical liquidation waterfall',
      'Valuation support summary',
      'Capital calls and distributions',
      'Commitments and unfunded commitments',
      'FX translation: not applicable. Every holding is in US dollars',
    ];
    pack.put(page, 'Contents', 120, 360, 'left', 11, pack.bold);
    parts.forEach((part, index) => pack.put(page, `${index + 1}.  ${part}`, 130, 380 + index * 15, 'left', 9.5));
    pack.paragraph(page, 'Sample data for testing the NAV reconciliation. The fund, its investors, its portfolio companies and the administrator are fictional.', 120, 600, 372, 8.5);
  }

  /* 1. NAV summary and bridge (whole dollars) */
  {
    const page = pack.page();
    pack.title(page, 'NAV Summary and Bridge', `Quarter ended ${end.label} (US dollars)`);
    const k = (v: number) => v * 1000;
    const rows: Array<{ cells: string[]; strong?: boolean; ruleAbove?: boolean }> = [
      { cells: [`Net asset value, ${before.label}`, dollars(k(then.netAssets), true)], strong: true },
      { cells: ['Capital contributions', dollars(k(f.contributions))] },
      { cells: ['Distributions to partners', dollars(k(f.distributions))] },
      { cells: ['Total investment income', dollars(k(f.income))] },
      { cells: ['Total expenses', dollars(-k(f.expenses))] },
      { cells: ['Net realized gain on investments', dollars(k(f.realized))] },
      { cells: ['Net change in unrealized appreciation (depreciation)', dollars(k(f.unrealized))] },
      { cells: ['FX gains and losses', '—'] },
      { cells: [`Net asset value, ${end.label}`, dollars(k(now.netAssets), true)], strong: true, ruleAbove: true },
    ];
    let y = pack.table(page, 120, [{ head: ['Bridge'], x: 80, align: 'left' }, { head: ['Amount'], x: 520, align: 'right' }], rows, 9);
    const summary = [
      ['Total commitments', dollars(TOTAL_COMMITMENTS)],
      ['Contributed to date', dollars(k(now.contributions))],
      ['Unfunded commitments', dollars(TOTAL_COMMITMENTS - k(now.contributions))],
      ['Distributed to date', dollars(k(Math.abs(now.distributions)))],
      ['Credit facility drawn', dollars(k(now.facility))],
      ['Investments at fair value', dollars(k(now.investments))],
      ['Number of portfolio companies', String(HOLDINGS[q].length)],
      ['Net asset value per $1 contributed', (now.netAssets / now.contributions).toFixed(4)],
    ];
    pack.put(page, 'Key figures', 80, y + 20, 'left', 10, pack.bold);
    pack.table(page, y + 36, [{ head: ['Figure'], x: 80, align: 'left' }, { head: ['Amount'], x: 520, align: 'right' }], summary.map((cells) => ({ cells })), 9);
  }

  /* 2. Financial statements ($000) */
  const bsEdges = [470, 550];
  pack.statement('Statements of Assets and Liabilities', [['As of', end.label], ['As of', before.label]], bsEdges, [
    ['Assets', 0, [], true],
    ['Investments, at fair value:', 1, []],
    ['Senior secured', 2, [thousands(now.senior, true), thousands(then.senior, true)]],
    ['Unitranche', 2, [thousands(now.unitranche), thousands(then.unitranche)]],
    ['Mezzanine', 2, [thousands(now.mezz), thousands(then.mezz)]],
    ['Asset-based', 2, [thousands(now.abl), thousands(then.abl)]],
    ['Total investments, at fair value', 1, [thousands(now.investments), thousands(then.investments)], true],
    ['Cash and cash equivalents', 1, [thousands(now.cash), thousands(then.cash)]],
    ['Interest receivable', 1, [thousands(now.receivable), thousands(then.receivable)]],
    ['Total assets', 0, [thousands(now.assets, true), thousands(then.assets, true)], true],
    ['', 0, []],
    ['Liabilities', 0, [], true],
    ['Revolving credit facility', 1, [thousands(now.facility, true), thousands(then.facility, true)]],
    ['Management fees payable', 1, [thousands(now.feePayable), thousands(then.feePayable)]],
    ['Accrued expenses and other liabilities', 1, [thousands(now.accrued), thousands(then.accrued)]],
    ['Total liabilities', 0, [thousands(now.liabilities), thousands(then.liabilities)], true],
    ['', 0, []],
    ['Net assets', 0, [], true],
    ['Capital contributions', 1, [thousands(now.contributions, true), thousands(then.contributions, true)]],
    ['Cumulative distributions', 1, [thousands(now.distributions), thousands(then.distributions)]],
    ['Accumulated net investment income and gains', 1, [thousands(now.accumulated), thousands(then.accumulated)]],
    ['Total net assets', 0, [thousands(now.netAssets, true), thousands(then.netAssets, true)], true],
    ['', 0, []],
    ['Total liabilities and net assets', 0, [thousands(now.assets, true), thousands(then.assets, true)], true],
  ]);

  const flowHead = [['For the Three Months Ended', end.label]];
  const flowEdges = [540];
  pack.statement('Statements of Operations', flowHead, flowEdges, [
    ['Investment income', 0, [], true],
    ['Interest income', 1, [thousands(f.interest, true)]],
    ['Payment-in-kind interest income', 1, [thousands(f.pik)]],
    ['Fee income', 1, [thousands(f.feeIncome)]],
    ['Total investment income', 0, [thousands(f.income)], true],
    ['', 0, []],
    ['Expenses', 0, [], true],
    ['Management fees', 1, [thousands(f.mgmt)]],
    ['Interest and credit facility expense', 1, [thousands(f.facilityInterest)]],
    ['Professional fees', 1, [thousands(f.professional)]],
    ['Other expenses', 1, [thousands(f.other)]],
    ['Total expenses', 0, [thousands(f.expenses)], true],
    ['', 0, []],
    ['Net investment income', 0, [thousands(f.nii)], true],
    ['', 0, []],
    // Not "Net realized and unrealized ...": the chart's realized rule takes every "... investments" line under a heading that starts "net realized".
    ['Gain (loss) on investments', 0, [], true],
    ['Net realized gain on investments', 1, [thousands(f.realized)]],
    ['Net change in unrealized appreciation (depreciation) on investments', 1, [thousands(f.unrealized)]],
    ['Net realized and unrealized gain on investments', 0, [thousands(f.gains)], true],
    ['', 0, []],
    ['Net increase in net assets resulting from operations', 0, [thousands(f.netIncrease, true)], true],
  ]);

  pack.statement('Statements of Changes in Net Assets', flowHead, flowEdges, [
    ['Increase in net assets from operations', 0, [], true],
    ['Net investment income', 1, [thousands(f.nii, true)]],
    ['Net realized gain on investments', 1, [thousands(f.realized)]],
    ['Net change in unrealized appreciation (depreciation) on investments', 1, [thousands(f.unrealized)]],
    ['Net increase in net assets resulting from operations', 0, [thousands(f.netIncrease)], true],
    ['', 0, []],
    ['Capital transactions', 0, [], true],
    ['Capital contributions', 1, [thousands(f.contributions)]],
    ['Distributions to partners', 1, [thousands(f.distributions)]],
    ['Net increase in net assets from capital transactions', 0, [thousands(f.netCapital)], true],
    ['', 0, []],
    ['Total increase in net assets', 0, [thousands(f.totalIncrease)], true],
    ['Net assets, beginning of period', 0, [thousands(then.netAssets)]],
    ['Net assets, end of period', 0, [thousands(now.netAssets, true)], true],
  ]);

  const operatingLabel = f.operating < 0 ? 'Net cash used in operating activities' : 'Net cash provided by operating activities';
  pack.statement('Statements of Cash Flows', flowHead, flowEdges, [
    ['Cash flows from operating activities', 0, [], true],
    ['Net increase in net assets resulting from operations', 1, [thousands(f.netIncrease, true)]],
    ['Adjustments to reconcile to net cash from operating activities:', 1, []],
    ['Net realized gain on investments', 2, [thousands(-f.realized)]],
    ['Net change in unrealized (appreciation) depreciation on investments', 2, [thousands(-f.unrealized)]],
    ['Payment-in-kind interest capitalized', 2, [thousands(-f.pik)]],
    ['Purchases of investments', 2, [thousands(f.purchases)]],
    ['Proceeds from sales and repayments of investments', 2, [thousands(f.proceeds)]],
    ['Changes in operating assets and liabilities:', 1, []],
    ['Increase in interest receivable', 2, [thousands(f.receivableChange)]],
    ['Increase in accrued expenses and fees payable', 2, [thousands(f.accruedChange)]],
    [operatingLabel, 0, [thousands(f.operating)], true],
    ['', 0, []],
    ['Cash flows from financing activities', 0, [], true],
    ['Capital contributions', 1, [thousands(f.contributions)]],
    ['Distributions paid to partners', 1, [thousands(f.distributions)]],
    ['Repayments of credit facility', 1, [thousands(f.facilityChange)]],
    ['Net cash provided by financing activities', 0, [thousands(f.financing)], true],
    ['', 0, []],
    ['Net increase in cash and cash equivalents', 0, [thousands(f.cashChange)], true],
    ['Cash and cash equivalents, beginning of period', 0, [thousands(then.cash)]],
    ['Cash and cash equivalents, end of period', 0, [thousands(now.cash, true)], true],
  ]);

  /* 3. Schedule of investments ($000) */
  {
    const page = pack.page(true);
    const mid = 396;
    pack.put(page, FUND, mid, 44, 'center', 11, pack.bold);
    pack.put(page, 'Schedule of Investments', mid, 57, 'center', 11, pack.bold);
    pack.put(page, end.label, mid, 69, 'center', 9);
    pack.put(page, '(in thousands)', mid, 80, 'center', 9);
    const X = { company: 36, footnotes: 262, reference: 305, rate: 438, maturity: 452, currency: 502, par: 584, cost: 642, fair: 700, pct: 756 };
    const head = (text: string, x: number, top: number, align: 'left' | 'right' = 'left') => pack.put(page, text, x, top, align, 8, pack.bold);
    head('Interest', X.rate, 104, 'right');
    head('Maturity', X.maturity, 104);
    head('Par', X.par, 104, 'right');
    head('% of Net', X.pct, 104, 'right');
    head('Company', X.company, 114);
    head('Footnotes', X.footnotes - 4, 114);
    head('Reference Rate and Spread', X.reference, 114);
    head('Rate', X.rate, 114, 'right');
    head('Date', X.maturity, 114);
    head('Currency', X.currency - 4, 114);
    head('Amount', X.par, 114, 'right');
    head('Cost', X.cost, 114, 'right');
    head('Fair Value', X.fair, 114, 'right');
    head('Assets', X.pct, 114, 'right');
    pack.rule(page, X.company, X.pct, 119);
    let top = 134;
    const step = 11;
    const holdings = HOLDINGS[q];
    const share = (value: number) => pct((value / nav) * 100);
    for (const cls of ['senior', 'unitranche', 'mezz', 'abl'] as const) {
      const members = holdings.filter((h) => h.cls === cls);
      pack.put(page, CLASS_NAME[cls], X.company, top, 'left', 8.5, pack.bold);
      pack.put(page, `(balance sheet line: ${CLASS_NOTE[cls]})`, X.footnotes - 4, top, 'left', 7, pack.font, 0.4);
      top += step;
      let industry = '';
      for (const h of members) {
        if (h.industry !== industry) {
          industry = h.industry;
          pack.put(page, industry, X.company + 6, top, 'left', 8, pack.font, 0.25);
          top += step;
        }
        pack.put(page, h.company, X.company + 12, top, 'left', 8);
        pack.put(page, h.footnotes, X.footnotes, top, 'left', 8);
        pack.put(page, h.reference, X.reference, top, 'left', 8);
        pack.put(page, h.rate(SOFR[q]), X.rate, top, 'right', 8);
        pack.put(page, h.maturity, X.maturity, top, 'left', 8);
        pack.put(page, 'USD', X.currency, top, 'left', 8);
        pack.put(page, thousands(h.par), X.par, top, 'right', 8);
        pack.put(page, thousands(h.cost), X.cost, top, 'right', 8);
        pack.put(page, thousands(h.fair), X.fair, top, 'right', 8);
        pack.put(page, share(h.fair), X.pct, top, 'right', 8);
        top += step;
      }
      const cost = members.reduce((t, h) => t + h.cost, 0);
      const fair = members.reduce((t, h) => t + h.fair, 0);
      if (fair !== now[cls === 'mezz' ? 'mezz' : cls]) throw new Error(`${q} ${cls}: schedule ${fair} against balance sheet ${now[cls]}`);
      pack.put(page, `Total ${CLASS_NAME[cls]}`, X.company, top, 'left', 8, pack.bold);
      pack.put(page, thousands(cost, true), X.cost, top, 'right', 8, pack.bold);
      pack.put(page, thousands(fair, true), X.fair, top, 'right', 8, pack.bold);
      pack.put(page, share(fair), X.pct, top, 'right', 8, pack.bold);
      top += step + 4;
    }
    const cost = holdings.reduce((t, h) => t + h.cost, 0);
    const fair = holdings.reduce((t, h) => t + h.fair, 0);
    if (fair !== now.investments) throw new Error(`${q}: schedule ${fair} against investments ${now.investments}`);
    pack.rule(page, X.par + 20, X.pct, top - 9);
    pack.put(page, 'Total Portfolio Investments', X.company, top, 'left', 8.5, pack.bold);
    pack.put(page, thousands(cost, true), X.cost, top, 'right', 8.5, pack.bold);
    pack.put(page, thousands(fair, true), X.fair, top, 'right', 8.5, pack.bold);
    pack.put(page, share(fair), X.pct, top, 'right', 8.5, pack.bold);
    const notes = [
      '(1) Floating rate: the reference rate is three-month Term SOFR, ' + `${SOFR[q].toFixed(2)}% at ${end.label}. The interest rate shown is the rate in effect at that date.`,
      '(2) Level 3 investment, valued using significant unobservable inputs. See Note 2.',
      '(3) Part of the interest is paid in kind and added to the principal.',
      q === 'Q2' ? '(4) Purchased at a discount in 2025. The company agreed a sale after the quarter end; the loan is expected to be repaid at par.' : '(4) Not used this quarter.',
      '(5) Asset-based facility, secured by receivables and equipment, shown on the balance sheet as Asset-based.',
    ];
    notes.forEach((note, index) => pack.put(page, note, X.company, 530 + index * 9.5, 'left', 7));
  }

  /* Notes */
  {
    const page = pack.page();
    pack.title(page, 'Notes to the Financial Statements', `Quarter ended ${end.label} (unaudited)`);
    const blocks: Array<[string, string]> = [
      ['Note 1. Organization', `${FUND} (the "Fund") is a Delaware limited partnership formed to make senior secured, unitranche, mezzanine and asset-based loans to middle-market companies. ${GP} is the general partner. The Fund held its final close on September 30, 2024 with total commitments of $600,000,000. Its investment period ends on December 31, 2027.`],
      ['Note 2. Significant accounting policies', 'The Fund is an investment company under ASC 946 and reports investments at fair value under ASC 820. Each loan is valued by the general partner using a yield analysis, reviewed each quarter; about half the portfolio by value is also valued by an independent valuation firm. Interest is accrued as earned; payment-in-kind interest is added to principal when it is due. Realized gains and losses are measured against cost.'],
      ['Note 3. Management fee and carried interest', `The general partner charges a management fee of ${FEE_RATE.toFixed(2)}% a year on commitments during the investment period, payable quarterly in arrears. Carried interest is ${CARRY.carryPct}% of profits after a ${CARRY.prefPct}% preferred return to the partners, with a ${CARRY.catchUpPct}% catch-up to the general partner. Carried interest is a reallocation of partners' capital from the limited partners to the general partner, worked on a hypothetical liquidation at net asset value; it is not an expense of the Fund.`],
      ['Note 4. Credit facility', `The Fund has a $150,000,000 revolving credit facility maturing June 30, 2028, secured by its investments. ${dollars(now.facility * 1000, true)} was drawn at ${end.label} (${before.label}: ${dollars(then.facility * 1000, true)}). Interest is Term SOFR plus 2.35%, with an unused commitment fee of 0.375%.`],
      ['Note 5. Commitments', `Partners have contributed ${dollars(now.contributions * 1000, true)} of their commitments, leaving ${dollars(TOTAL_COMMITMENTS - now.contributions * 1000, true)} unfunded. The Fund had unfunded commitments to portfolio companies of $38,500,000 under delayed-draw and revolving facilities.`],
      ['Note 6. Subsequent events', q === 'Q2'
        ? 'On July 22, 2026 Fenwick Packaging, LLC agreed a sale of the company, and its term loan is expected to be repaid at par. The general partner expects to call $30,000,000 of commitments in August 2026.'
        : 'The general partner issued a notice for a capital call of $30,000,000 due November 16, 2026, and declared a distribution of $9,500,000 payable December 18, 2026.'],
    ];
    let y = 110;
    for (const [head, body] of blocks) {
      pack.put(page, head, 56, y, 'left', 9.5, pack.bold);
      y = pack.paragraph(page, body, 56, y + 14, 500, 9);
      y += 6;
    }
  }

  /* 4. Trial balance (whole dollars) */
  {
    const page = pack.page();
    pack.title(page, 'Trial Balance', `As of ${end.label}. Income and expenses from ${longDate(addDay(before.end))} (US dollars)`);
    const tb = trialBalance(q);
    const debits = tb.reduce((t, l) => t + l.debit, 0);
    const credits = tb.reduce((t, l) => t + l.credit, 0);
    if (debits !== credits) throw new Error(`${q}: trial balance does not balance (${debits} vs ${credits})`);
    pack.table(page, 104, [
      { head: ['GL Account'], x: 56, align: 'left' },
      { head: ['Account Name'], x: 112, align: 'left' },
      { head: ['Account Type'], x: 330, align: 'left' },
      { head: ['Debits'], x: 470, align: 'right' },
      { head: ['Credits'], x: 556, align: 'right' },
    ], [
      ...tb.map((l) => ({ cells: [l.account, l.name, l.cls, l.debit ? dollars(l.debit) : '', l.credit ? dollars(l.credit) : ''] })),
      { cells: ['', 'Total', '', dollars(debits, true), dollars(credits, true)], strong: true, ruleAbove: true },
    ], 8);
  }

  /* 5. Capital account summary (whole dollars) */
  const accts = accounts(q);
  {
    const page = pack.page(true);
    pack.title(page, 'Capital Account Summary', `Partners' capital for the quarter ended ${end.label} (US dollars)`);
    const total = (key: keyof Account) => accts.reduce((t, a) => t + (a[key] as number), 0);
    const cols = [
      { head: ['Investor'], x: 30, align: 'left' as const },
      { head: ['Beginning', 'Capital'], x: 220, align: 'right' as const },
      { head: ['Capital', 'Contributions'], x: 292, align: 'right' as const },
      { head: ['Capital', 'Distributions'], x: 362, align: 'right' as const },
      { head: ['Allocated', 'Income'], x: 432, align: 'right' as const },
      { head: ['Carried Interest', 'Reallocation'], x: 506, align: 'right' as const },
      { head: ['Ending', 'Capital'], x: 580, align: 'right' as const },
      { head: ['Management Fee', '(in Allocated Income)'], x: 668, align: 'right' as const },
      { head: ['Ownership', '%'], x: 742, align: 'right' as const },
    ];
    const y = pack.table(page, 100, cols, [
      ...accts.map((a) => ({ cells: [a.name + (a.gp ? ' (general partner)' : ''), dollars(a.opening), dollars(a.contributions), dollars(-a.distributions), dollars(a.pnl), dollars(a.carry), dollars(a.closing), dollars(a.fee), a.ownershipPct.toFixed(4)] })),
      { cells: ['Total', dollars(total('opening'), true), dollars(total('contributions'), true), dollars(-total('distributions'), true), dollars(total('pnl'), true), dollars(total('carry'), true), dollars(total('closing'), true), dollars(total('fee'), true), total('ownershipPct').toFixed(4)], strong: true, ruleAbove: true },
    ], 7.5);
    const checks = [
      `Beginning capital ${dollars(total('opening'), true)} agrees with net assets at ${before.label}; ending capital ${dollars(total('closing'), true)} with net assets at ${end.label}.`,
      `Allocated income ${dollars(total('pnl'), true)} with carried interest ${dollars(total('carry'), true)} is the net increase in net assets from operations. Carried interest moves capital from the limited partners to the general partner and nets to zero.`,
      `General partner carried interest balance at ${end.label}: ${dollars(carryAt(q).carry, true)} (at ${before.label}: ${dollars(carryAt(prev).carry, true)}). Management fees are charged pro rata to commitments, the general partner included.`,
    ];
    let yy = y + 14;
    for (const text of checks) yy = pack.paragraph(page, text, 30, yy, 730, 8);
  }

  /* 6. Management fee calculation */
  {
    const page = pack.page();
    pack.title(page, 'Management Fee Calculation', `Quarter ended ${end.label} (US dollars)`);
    const days = daysBetween(before.end, end.end);
    const actual = Math.round(TOTAL_COMMITMENTS * (FEE_RATE / 100) * (days / 365));
    const charged = f.mgmt * 1000;
    let y = pack.table(page, 104, [{ head: ['Calculation'], x: 56, align: 'left' }, { head: ['Amount'], x: 556, align: 'right' }], [
      { cells: ['Fee basis: total commitments (investment period ends December 31, 2027)', dollars(TOTAL_COMMITMENTS)] },
      { cells: ['Annual rate', `${FEE_RATE.toFixed(2)}%`] },
      { cells: [`Days in the quarter (${longDate(addDay(before.end))} to ${end.label})`, String(days)] },
      { cells: [`Fee for the quarter, actual/365: ${dollars(TOTAL_COMMITMENTS)} x ${FEE_RATE.toFixed(2)}% x ${days}/365`, dollars(actual)] },
      { cells: ['Prior-period true-up and rounding', dollars(charged - actual)] },
      { cells: ['Management fee charged for the quarter', dollars(charged, true)], strong: true, ruleAbove: true },
      { cells: [`Management fees payable at ${end.label} (paid in arrears after the quarter end)`, dollars(now.feePayable * 1000)] },
    ], 8.5);
    pack.put(page, 'Fee charged by investor', 56, y + 18, 'left', 10, pack.bold);
    y = pack.table(page, y + 34, [
      { head: ['Investor'], x: 56, align: 'left' },
      { head: ['Commitment'], x: 330, align: 'right' },
      { head: ['Fee Rate'], x: 400, align: 'right' },
      { head: ['Fee Charged'], x: 480, align: 'right' },
      { head: ['Quarter Rate'], x: 556, align: 'right' },
    ], [
      ...accts.map((a) => ({ cells: [a.name, dollars(a.commitment), `${FEE_RATE.toFixed(2)}%`, dollars(a.fee), `${((a.fee / a.commitment) * 100).toFixed(4)}%`] })),
      { cells: ['Total', dollars(TOTAL_COMMITMENTS, true), '', dollars(accts.reduce((t, a) => t + a.fee, 0), true), `${((charged / TOTAL_COMMITMENTS) * 100).toFixed(4)}%`], strong: true, ruleAbove: true },
    ], 8);
  }

  /* 7. Carried interest waterfall */
  {
    const page = pack.page();
    pack.title(page, 'Carried Interest: Hypothetical Liquidation Waterfall', `As of ${end.label} (US dollars)`);
    const c = carryAt(q);
    let y = pack.table(page, 104, [{ head: ['Inputs'], x: 56, align: 'left' }, { head: ['Amount'], x: 556, align: 'right' }], [
      { cells: [`Net asset value at ${end.label}`, dollars(c.nav)] },
      { cells: ['Add: distributions to date', dollars(c.distributions)] },
      { cells: ['Less: contributions to date', dollars(-c.contributions)] },
      { cells: ['Profit on a liquidation at net asset value', dollars(Math.round(c.profit), true)], strong: true, ruleAbove: true },
      { cells: [`Preferred return: ${CARRY.prefPct}% a year on each capital call to ${end.label} (simple, actual/365)`, dollars(Math.round(c.hurdle))] },
      { cells: ['Profit above the preferred return', dollars(Math.round(c.excess))] },
    ], 8.5);
    pack.put(page, 'Waterfall', 56, y + 16, 'left', 10, pack.bold);
    y = pack.table(page, y + 32, [
      { head: ['Tier'], x: 56, align: 'left' },
      { head: ['Total'], x: 380, align: 'right' },
      { head: ['Limited Partners'], x: 470, align: 'right' },
      { head: ['General Partner'], x: 556, align: 'right' },
    ], [
      ...c.tiers.map((t) => ({ cells: [t.label, dollars(Math.round(t.total)), dollars(Math.round(t.lp)), dollars(Math.round(t.gp))] })),
      { cells: ['Carried interest to the general partner', '', '', dollars(c.carry, true)], strong: true, ruleAbove: true },
    ], 8.5);
    pack.put(page, 'Preferred return by capital call', 56, y + 16, 'left', 10, pack.bold);
    y = pack.table(page, y + 32, [
      { head: ['Call'], x: 56, align: 'left' },
      { head: ['Date'], x: 120, align: 'left' },
      { head: ['Amount'], x: 300, align: 'right' },
      { head: ['Days to', 'Period End'], x: 400, align: 'right' },
      { head: ['Preferred', 'Return'], x: 556, align: 'right' },
    ], c.calls.map((call) => {
      const days = daysBetween(call.date, end.end);
      return { cells: [`Call ${call.no}`, longDate(call.date), dollars(call.amount), String(days), dollars(Math.round(call.amount * (CARRY.prefPct / 100) * (days / 365)))] };
    }), 8);
    pack.paragraph(page, `The carried interest is held in the general partner's capital account (Capital Account Summary). Carried interest at ${before.label} was ${dollars(carryAt(prev).carry, true)}; the reallocation for the quarter is ${dollars(c.carry - carryAt(prev).carry, true)}.`, 56, y + 12, 500, 8.5);
  }

  /* 8. Valuation support */
  {
    const page = pack.page(true);
    pack.title(page, 'Valuation Support Summary', `Fair value at ${end.label} and the valuation that supports it (US dollars)`);
    const rows = HOLDINGS[q].map((h, index) => {
      const third = index % 2 === 0;
      const fv = h.fair * 1000;
      const low = Math.round((fv * 0.985) / 1000) * 1000;
      const high = Math.round((fv * 1.012) / 1000) * 1000;
      return {
        cells: [h.company, dollars(fv), third ? 'Third-party valuation report' : 'GP valuation memo', third ? 'Larkhill Valuation Group' : GP.replace(', LLC', ''),
          'Yield analysis', longDate(q === 'Q2' ? (third ? '2026-06-30' : '2026-07-15') : (third ? '2026-09-30' : '2026-10-14')), dollars(low), dollars(high), dollars(fv)],
      };
    });
    const total = HOLDINGS[q].reduce((t, h) => t + h.fair * 1000, 0);
    const third = HOLDINGS[q].filter((_, i) => i % 2 === 0).reduce((t, h) => t + h.fair * 1000, 0);
    const y = pack.table(page, 100, [
      { head: ['Investment'], x: 30, align: 'left' },
      { head: ['Fair Value'], x: 232, align: 'right' },
      { head: ['Source'], x: 244, align: 'left' },
      { head: ['Provider'], x: 362, align: 'left' },
      { head: ['Method'], x: 494, align: 'left' },
      { head: ['Valuation Date'], x: 552, align: 'left' },
      { head: ['Range Low'], x: 676, align: 'right' },
      { head: ['Range High'], x: 726, align: 'right' },
      { head: ['Concluded', 'Value'], x: 776, align: 'right' },
    ], [...rows, { cells: ['Total', dollars(total, true), '', '', '', '', '', '', ''], strong: true, ruleAbove: true }], 7.5);
    pack.paragraph(page, `Every investment has valuation support dated in the quarter or within the 37-day certification window (100% of fair value). Third-party reports cover ${((third / total) * 100).toFixed(1)}% of fair value. Each mark is the concluded value and sits inside its range.`, 30, y + 12, 730, 8);
  }

  /* 9. Capital calls and distributions */
  {
    const page = pack.page();
    pack.title(page, 'Capital Calls and Distributions', `Quarter ended ${end.label} (US dollars)`);
    const inPeriod = (date: string) => date > before.end && date <= end.end;
    const calls = CALLS.filter((c) => inPeriod(c.date));
    const dists = DISTRIBUTIONS.filter((d) => inPeriod(d.date));
    let y = pack.table(page, 104, [
      { head: ['Notice'], x: 56, align: 'left' },
      { head: ['Due Date'], x: 170, align: 'left' },
      { head: ['Amount Called'], x: 380, align: 'right' },
      { head: ['Received'], x: 470, align: 'right' },
      { head: ['Outstanding'], x: 556, align: 'right' },
    ], calls.map((c) => ({ cells: [`Capital call ${c.no}`, longDate(c.date), dollars(c.amount), dollars(c.amount), '—'] })), 8.5);
    y = pack.paragraph(page, `Contributions received in the quarter: ${dollars(f.contributions * 1000, true)}, as in the statements. No contributions were receivable at ${end.label}.`, 56, y + 8, 500, 8.5);
    pack.put(page, 'By investor', 56, y + 10, 'left', 10, pack.bold);
    const callShare = calls.length ? split(calls.reduce((t, c) => t + c.amount, 0), INVESTORS.map((i) => i.commitment)) : INVESTORS.map(() => 0);
    const distShare = split(dists.reduce((t, d) => t + d.amount, 0), INVESTORS.map((i) => i.commitment));
    y = pack.table(page, y + 26, [
      { head: ['Investor'], x: 56, align: 'left' },
      { head: ['Called'], x: 320, align: 'right' },
      { head: ['Received'], x: 420, align: 'right' },
      { head: ['Distributed'], x: 556, align: 'right' },
    ], INVESTORS.map((i, index) => ({ cells: [i.name, dollars(callShare[index]), dollars(callShare[index]), dollars(distShare[index])] })), 8);
    pack.put(page, 'Distributions', 56, y + 14, 'left', 10, pack.bold);
    pack.table(page, y + 30, [
      { head: ['Distribution'], x: 56, align: 'left' },
      { head: ['Payment Date'], x: 170, align: 'left' },
      { head: ['Amount'], x: 380, align: 'right' },
      { head: ['Status'], x: 420, align: 'left' },
    ], dists.map((d) => ({ cells: ['Quarterly income distribution', longDate(d.date), dollars(d.amount), 'Paid'] })), 8.5);
  }

  /* 10. Commitments and unfunded */
  {
    const page = pack.page();
    pack.title(page, 'Commitments and Unfunded Commitments', `As of ${end.label} (US dollars)`);
    const total = (key: keyof Account) => accts.reduce((t, a) => t + (a[key] as number), 0);
    pack.table(page, 104, [
      { head: ['Investor'], x: 56, align: 'left' },
      { head: ['Commitment'], x: 300, align: 'right' },
      { head: ['Contributions', 'to Date'], x: 390, align: 'right' },
      { head: ['Unfunded', 'Commitment'], x: 480, align: 'right' },
      { head: ['% Called'], x: 556, align: 'right' },
    ], [
      ...accts.map((a) => ({ cells: [a.name, dollars(a.commitment), dollars(a.contributedItd), dollars(a.unfunded), `${((a.contributedItd / a.commitment) * 100).toFixed(2)}%`] })),
      { cells: ['Total', dollars(total('commitment'), true), dollars(total('contributedItd'), true), dollars(total('unfunded'), true), `${((total('contributedItd') / TOTAL_COMMITMENTS) * 100).toFixed(2)}%`], strong: true, ruleAbove: true },
    ], 8);
  }

  const bytes = await pack.doc.save();
  const file = join(here, `halyard-senior-credit-fund-ii-${q.toLowerCase()}-2026-nav-pack.pdf`);
  mkdirSync(here, { recursive: true });
  writeFileSync(file, bytes);
  return { file, accounts: accts, carry: carryAt(q), carryPrior: carryAt(prev) };
}

function addDay(iso: string): string {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
}

/** The trial balance at a quarter end. Income and expenses run from the quarter's start; capital is the opening capital and the quarter's movements. */
function trialBalance(q: 'Q2' | 'Q3') {
  const b = BS[q];
  const prev: Quarter = q === 'Q2' ? 'Q1' : 'Q2';
  const f = FLOWS[q];
  const k = (v: number) => v * 1000;
  const cost = HOLDINGS[q].reduce((t, h) => t + h.cost, 0);
  const lines: Array<{ account: string; name: string; cls: string; debit: number; credit: number }> = [];
  const dr = (account: string, name: string, cls: string, amount: number) => lines.push({ account, name, cls, debit: amount >= 0 ? amount : 0, credit: amount < 0 ? -amount : 0 });
  const cr = (account: string, name: string, cls: string, amount: number) => dr(account, name, cls, -amount);
  const cashBny = q === 'Q2' ? 9_350_000 : 18_650_000;
  const accrued = q === 'Q2' ? { prof: 400_000, interest: 560_000, other: 160_000 } : { prof: 450_000, interest: 650_000, other: 200_000 };
  const interest = q === 'Q2' ? { drawn: 2_620_000, unused: 330_000 } : { drawn: 2_850_000, unused: 350_000 };
  const prof = q === 'Q2' ? { legal: 330_000, audit: 270_000, admin: 350_000 } : { legal: 300_000, audit: 250_000, admin: 350_000 };
  dr('1100', 'Investments, at cost', 'Asset', k(cost));
  dr('1150', 'Unrealized appreciation on investments', 'Asset', k(b.investments - cost));
  dr('1200', 'Cash - operating account', 'Asset', cashBny);
  dr('1210', 'Cash - collection account', 'Asset', k(b.cash) - cashBny);
  dr('1300', 'Interest receivable', 'Asset', k(b.receivable));
  cr('2100', 'Revolving credit facility', 'Liability', k(b.facility));
  cr('2200', 'Management fees payable', 'Liability', k(b.feePayable));
  cr('2300', 'Accrued professional fees', 'Liability', accrued.prof);
  cr('2310', 'Accrued facility interest and fees', 'Liability', accrued.interest);
  cr('2320', 'Other accrued expenses', 'Liability', accrued.other);
  cr('3100', "Partners' capital, beginning of period", 'Capital', k(BS[prev].netAssets));
  cr('3200', 'Capital contributions', 'Capital', k(f.contributions));
  dr('3300', 'Distributions to partners', 'Capital', -k(f.distributions));
  cr('4100', 'Interest income', 'Income', k(f.interest));
  cr('4110', 'Payment-in-kind interest income', 'Income', k(f.pik));
  cr('4200', 'Fee income', 'Income', k(f.feeIncome));
  dr('5100', 'Management fees', 'Expense', k(f.mgmt));
  dr('5200', 'Interest expense - credit facility', 'Expense', interest.drawn);
  dr('5210', 'Unused commitment fees', 'Expense', interest.unused);
  dr('5300', 'Legal fees', 'Expense', prof.legal);
  dr('5310', 'Audit and tax fees', 'Expense', prof.audit);
  dr('5320', 'Fund administration fees', 'Expense', prof.admin);
  dr('5400', 'Other expenses', 'Expense', k(f.other));
  cr('6100', 'Net realized gain on investments', 'Gain/loss', k(f.realized));
  cr('6200', 'Net change in unrealized appreciation', 'Gain/loss', k(f.unrealized));
  const sumAccrued = accrued.prof + accrued.interest + accrued.other;
  if (sumAccrued !== k(b.accrued)) throw new Error(`${q}: accrued ${sumAccrued} vs ${k(b.accrued)}`);
  if (interest.drawn + interest.unused !== k(f.facilityInterest)) throw new Error(`${q}: facility interest`);
  if (prof.legal + prof.audit + prof.admin !== k(f.professional)) throw new Error(`${q}: professional`);
  return lines;
}

/* ------------------------------------------------------------- checks */

function assertFigures() {
  const close = (a: number, b: number, what: string) => { if (Math.abs(a - b) > 0.001) throw new Error(`${what}: ${a} vs ${b}`); };
  for (const q of ['Q1', 'Q2', 'Q3'] as Quarter[]) {
    const b = BS[q];
    close(b.senior + b.unitranche + b.mezz + b.abl, b.investments, `${q} investments`);
    close(b.investments + b.cash + b.receivable, b.assets, `${q} assets`);
    close(b.facility + b.feePayable + b.accrued, b.liabilities, `${q} liabilities`);
    close(b.contributions + b.distributions + b.accumulated, b.netAssets, `${q} capital`);
    close(b.assets - b.liabilities, b.netAssets, `${q} net assets`);
  }
  for (const q of ['Q2', 'Q3'] as const) {
    const f = FLOWS[q];
    const prev: Quarter = q === 'Q2' ? 'Q1' : 'Q2';
    const [b, p] = [BS[q], BS[prev]];
    close(f.interest + f.pik + f.feeIncome, f.income, `${q} income`);
    close(f.mgmt + f.facilityInterest + f.professional + f.other, f.expenses, `${q} expenses`);
    close(f.income - f.expenses, f.nii, `${q} nii`);
    close(f.realized + f.unrealized, f.gains, `${q} gains`);
    close(f.nii + f.gains, f.netIncrease, `${q} net increase`);
    close(f.contributions + f.distributions, f.netCapital, `${q} capital`);
    close(f.netIncrease + f.netCapital, f.totalIncrease, `${q} total`);
    close(p.netAssets + f.totalIncrease, b.netAssets, `${q} nav roll`);
    close(b.contributions - p.contributions, f.contributions, `${q} contributions`);
    close(b.distributions - p.distributions, f.distributions, `${q} distributions`);
    close(b.accumulated - p.accumulated, f.netIncrease, `${q} accumulated`);
    close(f.netIncrease - f.realized - f.unrealized - f.pik + f.purchases + f.proceeds + f.receivableChange + f.accruedChange, f.operating, `${q} operating`);
    close(f.contributions + f.distributions + f.facilityChange, f.financing, `${q} financing`);
    close(f.operating + f.financing, f.cashChange, `${q} cash change`);
    close(p.cash + f.cashChange, b.cash, `${q} cash`);
    close(p.investments - f.purchases - f.proceeds + f.pik + f.realized + f.unrealized, b.investments, `${q} investment roll`);
    close(b.receivable - p.receivable, -f.receivableChange, `${q} receivable`);
    close(b.feePayable + b.accrued - p.feePayable - p.accrued, f.accruedChange, `${q} accrued`);
    close(p.facility + f.facilityChange, b.facility, `${q} facility`);
    const calls = CALLS.filter((c) => c.date > DATES[prev].end && c.date <= DATES[q].end).reduce((t, c) => t + c.amount, 0);
    const dists = DISTRIBUTIONS.filter((d) => d.date > DATES[prev].end && d.date <= DATES[q].end).reduce((t, d) => t + d.amount, 0);
    close(calls, f.contributions * 1000, `${q} calls`);
    close(dists, -f.distributions * 1000, `${q} paid distributions`);
  }
  close(CALLS.reduce((t, c) => t + c.amount, 0), BS.Q3.contributions * 1000, 'calls to date');
  close(INVESTORS.reduce((t, i) => t + i.commitment, 0), TOTAL_COMMITMENTS, 'commitments');
  const q2Cost = HOLDINGS.Q2.reduce((t, h) => t + h.cost, 0);
  const q3Cost = HOLDINGS.Q3.reduce((t, h) => t + h.cost, 0);
  close(q2Cost - FLOWS.Q3.purchases + FLOWS.Q3.pik - (FLOWS.Q3.proceeds - FLOWS.Q3.realized), q3Cost, 'Q3 cost roll');
  close((BS.Q3.investments - q3Cost) - (BS.Q2.investments - q2Cost), FLOWS.Q3.unrealized, 'Q3 unrealized from the schedule');
}

assertFigures();
for (const q of ['Q2', 'Q3'] as const) {
  const { file, accounts: accts, carry, carryPrior } = await build(q);
  const sum = (key: keyof Account) => accts.reduce((t, a) => t + (a[key] as number), 0);
  console.log(`${q}: ${file}`);
  console.log(`   capital ${sum('opening')} -> ${sum('closing')}; pnl ${sum('pnl')} carry ${sum('carry')} ownership ${sum('ownershipPct').toFixed(4)}`);
  console.log(`   carry ${carryPrior.carry} -> ${carry.carry}; profit ${Math.round(carry.profit)} hurdle ${Math.round(carry.hurdle)}`);
}
