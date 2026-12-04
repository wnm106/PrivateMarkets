/**
 * The supporting parts of an administrator's NAV pack, read from the PDF.
 *
 * The report reader (import-intake/financial-report.ts) reads the four primary
 * statements and the schedule of investments. A pack holds more: the trial
 * balance, the investors' capital accounts, the management fee calculation,
 * the carried interest waterfall, the valuation support, the capital calls and
 * distributions, the commitments schedule, the NAV summary and the notes. This
 * finds each of those parts by its title, wherever it sits in the file, and
 * reads its tables by where the figures line up under their headings, so a
 * pack laid out another way reads the same.
 *
 * A part is found by its title, never by the page it is on. A table's columns
 * are named by the words over them; a figure belongs to the heading it sits
 * under. Investors are matched across tables by name, so the capital account
 * summary, the fee by investor and the commitments schedule make one account
 * for each investor.
 *
 * Pure: it takes what extractPdfFragments read. Every figure keeps the box it
 * was read from, so a loaded value opens on the page it came from.
 */

import type { PdfPageFragments } from './import-intake/pdf-text';
import { pageLines, type LineCell, type PageLine, type TextBox } from './financial-package/page-lines';
import { readFigure, scaleOf, scaleTextOf } from './financial-package/page-tables';
import type { PackComponentKey } from './nav-pack';

/* ---------------------------------------------------------------- output */

export interface PackPartFound {
  key: PackComponentKey;
  /** The title the part was found by, as printed. */
  title: string;
  pages: number[];
  /** Figures were read from it, not only its title. */
  read: boolean;
  /** The other document it was found in, when the report itself did not hold it. Its figures carry no box. */
  document?: string;
}

export interface PackFigure {
  value: number;
  box: TextBox | null;
}

export interface PackTbLineRead {
  account: string;
  name: string;
  /** The class as printed: Asset, Liability, Capital, Income, Expense, Gain/loss. */
  accountClass: string | null;
  debit: PackFigure | null;
  credit: PackFigure | null;
  balance: PackFigure | null;
}

export interface PackInvestorRead {
  investor: string;
  /** Printed as the general partner, or as the GP and its affiliates. */
  isGp: boolean;
  nameBox: TextBox | null;
  figures: Partial<Record<InvestorField, PackFigure>>;
}

export type InvestorField =
  | 'opening' | 'contributions' | 'distributions' | 'pnl' | 'carry' | 'closing' | 'mgmtFee' | 'feeRatePct'
  | 'ownershipPct' | 'commitment' | 'contributedItd' | 'unfunded' | 'called' | 'received';

export interface PackValuationRead {
  investment: string;
  fairValue: PackFigure | null;
  source: string | null;
  provider: string | null;
  method: string | null;
  date: string | null;
  low: PackFigure | null;
  high: PackFigure | null;
  concluded: PackFigure | null;
}

export interface PackFeeRead {
  basis: PackFigure | null;
  ratePct: number | null;
  days: number | null;
  /** ACT/365, ACT/360 or 30/360, when the calculation names it. */
  dayCount: string | null;
  /** The fee the calculation works out before any adjustment. */
  calculated: PackFigure | null;
  /** Lines between the worked fee and the fee charged: a true-up, a rounding, an offset. */
  adjustments: Array<{ label: string; amount: PackFigure }>;
  charged: PackFigure | null;
}

export interface PackWaterfallRead {
  profit: PackFigure | null;
  preferredReturn: PackFigure | null;
  /** Carried interest to the general partner, as the waterfall concludes it. */
  gpCarry: PackFigure | null;
}

export interface PackCallRead { notice: string; date: string | null; called: PackFigure | null; received: PackFigure | null; outstanding: PackFigure | null }
export interface PackDistributionRead { name: string; date: string | null; amount: PackFigure | null; status: string | null }

export interface PackReading {
  /** Each part found by its title. */
  parts: PackPartFound[];
  /** Parts the contents page lists. */
  listed: PackComponentKey[];
  /** Parts the pack says do not apply, such as FX for a fund that holds only its base currency. */
  notApplicable: PackComponentKey[];
  trialBalance: { asOf: string | null; incomeFrom: string | null; lines: PackTbLineRead[] } | null;
  investors: PackInvestorRead[];
  /** Carried interest held in the general partner's account at the period end. */
  gpCarryBalance: PackFigure | null;
  fee: PackFeeRead | null;
  waterfall: PackWaterfallRead | null;
  valuations: PackValuationRead[];
  calls: PackCallRead[];
  distributions: PackDistributionRead[];
  keyFigures: { totalCommitments: PackFigure | null; contributed: PackFigure | null; unfunded: PackFigure | null; distributed: PackFigure | null };
  /** The subsequent events note, and the call and distribution it reports. */
  subsequentEvents: { text: string; call: PackFigure | null; distribution: PackFigure | null; page: number } | null;
}

/* ---------------------------------------------------------------- titles */

/**
 * The words each part is titled by. A part is found when a page's title, or a
 * table's own title, says one of these. The financial statements are found by
 * the report reader; they are listed so the contents page can name them.
 */
const PART_TITLES: Array<[PackComponentKey, RegExp]> = [
  ['TRIAL_BALANCE', /\btrial balance\b/i],
  ['CAPITAL_ACCOUNTS', /\bcapital account|\bpartners'? capital (account|statement|summary)|\bPCAP\b|\bpartners'? capital by investor/i],
  ['MANAGEMENT_FEE', /\bmanagement fee (calculation|schedule|computation|workings)/i],
  ['CARRIED_INTEREST', /\bcarried interest\b|\bwaterfall\b|\bincentive (fee|allocation) (calculation|schedule)/i],
  ['VALUATION', /\bvaluation (support|summary|memo|memoranda|reports?)\b/i],
  ['CAPITAL_ACTIVITY', /\bcapital calls?\b.*\bdistributions?\b|\bcapital activity\b|\bcalls and distributions\b/i],
  ['COMMITMENTS', /\b(unfunded commitments|commitments (and|&) unfunded|commitments schedule|schedule of commitments)\b/i],
  ['NAV_BRIDGE', /\bNAV (summary|bridge|roll[- ]?forward)\b|\bnet asset value (summary|bridge|roll[- ]?forward)\b/i],
  ['FX', /\b(FX|foreign (currency|exchange)) translation\b/i],
  ['FINANCIAL_STATEMENTS', /\bstatements? of (assets and liabilities|financial condition|operations|changes in net assets|cash flows)\b|\bfinancial statements\b/i],
];

const NOTES_TITLE = /\bnotes to (the )?(consolidated )?financial statements\b/i;
const NOT_APPLICABLE = /\bnot applicable\b|\bdoes not apply\b|\bn\/a\b/i;

function partOf(text: string): PackComponentKey | null {
  for (const [key, pattern] of PART_TITLES) if (pattern.test(text)) return key;
  return null;
}

/* ---------------------------------------------------------------- helpers */

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const DATE_WORDS = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi;
const DATE_NUMBERS = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g;

/** Every date a text names, as YYYY-MM-DD, in order. */
export function datesIn(text: string): string[] {
  const found: Array<{ at: number; iso: string }> = [];
  const pad = (value: number) => String(value).padStart(2, '0');
  for (const match of text.matchAll(DATE_WORDS)) {
    const month = MONTHS[match[1].toLowerCase()];
    if (month) found.push({ at: match.index ?? 0, iso: `${match[3]}-${pad(month)}-${pad(Number(match[2]))}` });
  }
  for (const match of text.matchAll(DATE_NUMBERS)) found.push({ at: match.index ?? 0, iso: `${match[3]}-${pad(Number(match[1]))}-${pad(Number(match[2]))}` });
  return found.sort((left, right) => left.at - right.at).map((item) => item.iso);
}

const normal = (text: string) => text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/** An investor's name, for matching it across tables: no punctuation, no "(general partner)" and the like. */
export function investorKey(name: string): string {
  return normal(name)
    .replace(/\((general partner|gp|limited partner|lp)\)/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(the|inc|llc|lp|ltd|co|company|corp|corporation)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const GP_NAME = /\bgeneral partner\b|^gp\b|\bgp and affiliates\b|\bgp\b.*\baffiliates\b/i;

function isFigureText(text: string): boolean {
  const trimmed = text.trim();
  if (/^(19|20)\d{2}$/.test(trimmed)) return false;
  const figure = readFigure(trimmed);
  return figure != null && figure.unit !== 'none';
}

const right = (box: TextBox) => box.x + box.w;
const TOTAL_ROW = /^totals?\s*($|[$(\d—-])/i;
const overlap = (a: TextBox, b: { left: number; right: number }) => Math.max(0, Math.min(right(a), b.right) - Math.max(a.x, b.left));

/* ---------------------------------------------------------------- grids */

interface GridColumn { label: string; left: number; right: number }
interface GridRow { label: string; cells: Array<{ text: string; box: TextBox } | null>; total: boolean; line: PageLine }
interface Grid { page: number; title: string; part: PackComponentKey | null; scale: number; columns: GridColumn[]; rows: GridRow[] }

/** A line of column headings: two or more cells of words, none of them figures. */
function headingLine(line: PageLine): boolean {
  return line.cells.length >= 2 && line.cells.every((cell) => !isFigureText(cell.text) && !/^\d{3,}$/.test(cell.text.trim()));
}

/** A line of a table: two or more cells, one of them a figure. */
function dataLine(line: PageLine): boolean {
  return line.cells.length >= 2 && line.cells.some((cell) => isFigureText(cell.text));
}

/** The column a cell sits in: the heading it overlaps most, or the nearest one by the edge that lines up. */
function columnOf(cell: LineCell, columns: GridColumn[]): number {
  let best = -1;
  let most = 0;
  columns.forEach((column, index) => {
    const shared = overlap(cell.box, column);
    if (shared > most) { most = shared; best = index; }
  });
  if (best >= 0) return best;
  // Figures are set flush right under their heading, words flush left.
  const figure = isFigureText(cell.text);
  let nearest = 0;
  let distance = Infinity;
  columns.forEach((column, index) => {
    const gap = figure ? Math.abs(right(cell.box) - column.right) : Math.abs(cell.box.x - column.left);
    if (gap < distance) { distance = gap; nearest = index; }
  });
  return nearest;
}

/**
 * The tables on a page: a line of headings, any heading line just above it
 * whose words sit over the same columns, and the lines under it until the
 * table ends at a total, a paragraph, another heading or a wide gap.
 */
function gridsOf(lines: PageLine[], pageTitle: string, scale: number): Grid[] {
  const grids: Grid[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const next = lines[index + 1];
    if (!headingLine(line) || !next || !dataLine(next)) { index += 1; continue; }
    const columns: GridColumn[] = line.cells.map((cell) => ({ label: cell.text.trim(), left: cell.box.x, right: right(cell.box) }));
    // Headings set on two lines: the words above join the column they sit over.
    const above = lines[index - 1];
    let titleIndex = index - 1;
    if (above && above.page === line.page && line.box.y - (above.box.y + above.box.h) < line.size * 1.2) {
      const fits = above.cells.every((cell) => {
        const hits = columns.filter((column) => overlap(cell.box, column) > 0);
        return hits.length === 1 && cell.box.w < (hits[0].right - hits[0].left) * 2.5 + 30;
      });
      if (fits && above.cells.length >= 1 && !isFigureText(above.text)) {
        for (const cell of above.cells) {
          const column = columns.find((item) => overlap(cell.box, item) > 0)!;
          column.label = `${cell.text.trim()} ${column.label}`;
        }
        titleIndex = index - 2;
      }
    }
    // The table's own title: the nearest short line above it with words only, such as "Fee charged by investor".
    let title = '';
    for (let back = titleIndex; back >= 0 && back >= titleIndex - 2; back -= 1) {
      const candidate = lines[back];
      if (candidate.cells.length === 1 && !isFigureText(candidate.text) && candidate.text.length < 90) { title = candidate.text.trim(); break; }
      if (candidate.cells.length > 1) break;
    }
    const rows: GridRow[] = [];
    let cursor = index + 1;
    let lastBottom = line.box.y + line.box.h;
    while (cursor < lines.length) {
      const row = lines[cursor];
      const gap = row.box.y - lastBottom;
      if (gap > row.size * 2.4) break;
      if (headingLine(row) && lines[cursor + 1] && dataLine(lines[cursor + 1])) break;
      if (row.cells.length === 1 && !isFigureText(row.text) && !TOTAL_ROW.test(row.text)) break;
      if (row.cells.length === 1 && row.text.length > 80) break;
      const cells: GridRow['cells'] = columns.map(() => null);
      for (const cell of row.cells) {
        const at = columnOf(cell, columns);
        const held = cells[at];
        cells[at] = held
          ? { text: `${held.text} ${cell.text}`.trim(), box: { ...held.box, w: right(cell.box) - held.box.x } }
          : { text: cell.text.trim(), box: cell.box };
      }
      const label = cells[0]?.text ?? '';
      // A total row ends a table: "Total" alone, or "Total" followed by its figures. "Total commitments" is a line.
      const total = TOTAL_ROW.test(label) || TOTAL_ROW.test(row.text);
      rows.push({ label, cells, total, line: row });
      lastBottom = row.box.y + row.box.h;
      cursor += 1;
      if (total) break;
    }
    if (rows.length) {
      const own = partOf(title);
      grids.push({ page: line.page, title, part: own ?? partOf(pageTitle), scale, columns, rows });
    }
    index = cursor;
  }
  return grids;
}

function figureOf(cell: { text: string; box: TextBox } | null, scale = 1): PackFigure | null {
  if (!cell) return null;
  const figure = readFigure(cell.text);
  if (!figure || figure.value == null || figure.unit === 'none') return null;
  return { value: figure.unit === 'percent' ? figure.value : figure.value * scale, box: cell.box };
}

/** The column whose heading matches, the first pattern in order winning. */
function fieldColumns<F extends string>(columns: GridColumn[], spec: Array<[F, RegExp]>, skipFirst = true): Map<number, F> {
  const out = new Map<number, F>();
  const taken = new Set<F>();
  columns.forEach((column, index) => {
    if (skipFirst && index === 0) return;
    const heading = normal(column.label);
    for (const [field, pattern] of spec) {
      if (pattern.test(heading) && !taken.has(field)) {
        out.set(index, field);
        taken.add(field);
        return;
      }
      if (pattern.test(heading)) return;
    }
  });
  return out;
}

/* ---------------------------------------------------------------- parts */

/** Investor columns by their headings. The order matters: "Management Fee (in Allocated Income)" is the fee, not income. */
const INVESTOR_COLUMNS: Array<[InvestorField | 'skip', RegExp]> = [
  ['skip', /quarter(ly)? rate|% called|called %|percent called/],
  ['feeRatePct', /fee rate|^rate$|annual rate/],
  ['mgmtFee', /management fee|fee charged|^fees?$/],
  ['carry', /carr(ied|y)|realloc|incentive/],
  ['unfunded', /unfunded|remaining commitment|undrawn/],
  ['contributedItd', /to date|cumulative|since inception|\bitd\b/],
  ['commitment', /commitment/],
  ['opening', /beginning|opening/],
  ['closing', /ending|closing/],
  ['distributions', /distribut/],
  ['received', /received|paid in/],
  ['contributions', /contribution|called|capital call/],
  ['pnl', /allocat|income|profit|p&l|net increase|gain/],
  ['ownershipPct', /ownership|%|percent|share of/],
];

const INVESTOR_TABLE = /^(investor|partner|limited partner|name|investor name)s?$/;

const TB_COLUMNS: Array<['account' | 'name' | 'accountClass' | 'debit' | 'credit' | 'balance', RegExp]> = [
  ['name', /name|description/],
  ['accountClass', /type|class|category/],
  ['debit', /debit/],
  ['credit', /credit/],
  ['balance', /balance|^net/],
  ['account', /account|gl|number|no\.?$|#/],
];

const VALUATION_COLUMNS: Array<['fairValue' | 'source' | 'provider' | 'method' | 'date' | 'low' | 'high' | 'concluded', RegExp]> = [
  ['concluded', /concluded|conclusion|valuation value|indicated/],
  ['low', /low/],
  ['high', /high/],
  ['date', /date/],
  ['method', /method|approach|technique/],
  ['provider', /provider|prepared by|firm|agent/],
  ['source', /source|type/],
  ['fairValue', /fair value|mark|carrying/],
];

const CALL_COLUMNS: Array<['date' | 'called' | 'received' | 'outstanding', RegExp]> = [
  ['outstanding', /outstanding|unpaid|receivable/],
  ['received', /received|funded|paid/],
  ['called', /called|amount|call amount/],
  ['date', /date/],
];

const DIST_COLUMNS: Array<['date' | 'amount' | 'status', RegExp]> = [
  ['status', /status/],
  ['date', /date/],
  ['amount', /amount|paid|distributed/],
];

function findRow(grid: Grid, pattern: RegExp): GridRow | null {
  return grid.rows.find((row) => pattern.test(normal(row.label))) ?? null;
}

function lastFigure(row: GridRow | null, scale: number): PackFigure | null {
  if (!row) return null;
  for (let at = row.cells.length - 1; at >= 1; at -= 1) {
    const figure = figureOf(row.cells[at], scale);
    if (figure) return figure;
  }
  return null;
}

/* ---------------------------------------------------------------- read */

/**
 * The parts of a NAV pack found in a PDF, and what each holds. Parts that are
 * not in the file are not in the result: the reconciliation says which of the
 * parts it expects are missing.
 */
export function readNavPack(pages: PdfPageFragments[]): PackReading {
  const lines = pageLines(pages);
  const byPage = new Map<number, PageLine[]>();
  for (const line of lines) byPage.set(line.page, [...(byPage.get(line.page) || []), line]);
  // A line printed on most pages (the fund's name, a footer) is a running head, not a title.
  // Page numbers aside: a footer that says "Page 8" is the same line on every page.
  const repeated = (line: PageLine) => normal(line.text).replace(/\d+/g, '#');
  const seen = new Map<string, number>();
  for (const pageLinesOf of byPage.values()) {
    for (const text of new Set(pageLinesOf.map(repeated))) seen.set(text, (seen.get(text) || 0) + 1);
  }
  const pageCount = Math.max(1, byPage.size);
  const running = (line: PageLine) => /^page \d+( of \d+)?$/i.test(line.text.trim())
    || (byPage.size >= 3 && (seen.get(repeated(line)) || 0) >= Math.max(3, pageCount / 2));

  const reading: PackReading = {
    parts: [], listed: [], notApplicable: [], trialBalance: null, investors: [], gpCarryBalance: null, fee: null, waterfall: null,
    valuations: [], calls: [], distributions: [],
    keyFigures: { totalCommitments: null, contributed: null, unfunded: null, distributed: null },
    subsequentEvents: null,
  };
  const found = (key: PackComponentKey, title: string, page: number, read: boolean) => {
    const held = reading.parts.find((part) => part.key === key);
    if (!held) reading.parts.push({ key, title, pages: [page], read });
    else {
      if (!held.pages.includes(page)) held.pages.push(page);
      held.read = held.read || read;
    }
  };
  const investors = new Map<string, PackInvestorRead>();
  const investor = (name: string, box: TextBox | null) => {
    const key = investorKey(name);
    let held = investors.get(key);
    if (!held) {
      held = { investor: name.replace(/\s*\((general partner|gp)\)\s*$/i, '').trim(), isGp: GP_NAME.test(name), nameBox: box, figures: {} };
      investors.set(key, held);
    }
    if (GP_NAME.test(name)) held.isGp = true;
    return held;
  };

  for (const [page, pageLinesOf] of [...byPage.entries()].sort((left, right) => left[0] - right[0])) {
    const own = pageLinesOf.filter((line) => !running(line));
    // The page's title: its first lines of words above any table.
    const titleLines = own.slice(0, 3).filter((line) => line.cells.length === 1 && !isFigureText(line.text));
    const pageTitle = titleLines.map((line) => line.text).join(' ');
    const scaleText = own.slice(0, 6).map((line) => scaleTextOf(line.text)).find(Boolean) ?? null;
    const scale = scaleText ? scaleOf(scaleText) : 1;
    const pagePart = partOf(pageTitle);

    // The contents page: numbered lines naming the parts.
    if (/\bcontents\b/i.test(own.map((line) => line.text).join(' '))) {
      for (const line of own) {
        if (!/^\s*\d{1,2}[.)]\s+/.test(line.text)) continue;
        const key = partOf(line.text);
        if (!key) continue;
        if (!reading.listed.includes(key)) reading.listed.push(key);
        if (NOT_APPLICABLE.test(line.text) && !reading.notApplicable.includes(key)) reading.notApplicable.push(key);
      }
    }

    // The notes: the subsequent events note, and the call and distribution it reports.
    if (NOTES_TITLE.test(pageTitle)) {
      const text = own.map((line) => line.text);
      const start = text.findIndex((value) => /^note \d+\.?\s+subsequent events/i.test(value) || /^subsequent events$/i.test(value));
      if (start >= 0) {
        const end = text.findIndex((value, at) => at > start && /^note \d+\b/i.test(value));
        const body = text.slice(start + 1, end > start ? end : undefined).join(' ');
        const amountNear = (pattern: RegExp): PackFigure | null => {
          for (const sentence of body.split(/(?<=[.;])\s+|,\s+and\s+/)) {
            if (!pattern.test(sentence)) continue;
            const amount = sentence.match(/\$\s?([\d,]+(?:\.\d+)?)/);
            if (amount) return { value: Number(amount[1].replace(/,/g, '')), box: null };
          }
          return null;
        };
        reading.subsequentEvents = {
          text: body.slice(0, 600),
          call: amountNear(/capital call|call notice|called/i),
          distribution: amountNear(/distribution/i),
          page,
        };
      }
    }

    if (pagePart && pagePart !== 'FINANCIAL_STATEMENTS') found(pagePart, titleLines[0]?.text ?? pageTitle, page, false);

    for (const grid of gridsOf(own, pageTitle, scale)) {
      const part = grid.part;
      if (!part) continue;
      const firstHeading = normal(grid.columns[0]?.label ?? '');
      let read = false;

      if (part === 'TRIAL_BALANCE') {
        const fields = fieldColumns(grid.columns, TB_COLUMNS, false);
        const at = (field: string) => [...fields.entries()].find(([, value]) => value === field)?.[0] ?? -1;
        const dates = datesIn(own.slice(0, 5).map((line) => line.text).join(' '));
        const fromText = own.slice(0, 5).map((line) => line.text).join(' ').match(/\bfrom\s+([A-Za-z]+\.?\s+\d{1,2},?\s+\d{4})/i);
        const tb = reading.trialBalance ?? { asOf: dates[0] ?? null, incomeFrom: fromText ? datesIn(fromText[1])[0] ?? null : null, lines: [] };
        for (const row of grid.rows) {
          if (row.total) continue;
          const cell = (field: string) => (at(field) >= 0 ? row.cells[at(field)] : null);
          const account = cell('account')?.text ?? '';
          const name = cell('name')?.text ?? (at('account') === 0 ? '' : row.label);
          if (!account && !name) continue;
          const debit = figureOf(cell('debit'), grid.scale);
          const credit = figureOf(cell('credit'), grid.scale);
          const balance = figureOf(cell('balance'), grid.scale);
          if (!debit && !credit && !balance) continue;
          tb.lines.push({ account: account || name, name: name || account, accountClass: cell('accountClass')?.text ?? null, debit, credit, balance });
          read = true;
        }
        reading.trialBalance = tb;
      } else if (INVESTOR_TABLE.test(firstHeading) && part !== 'VALUATION') {
        const fields = fieldColumns(grid.columns, INVESTOR_COLUMNS);
        for (const row of grid.rows) {
          if (row.total || !row.label) continue;
          const held = investor(row.label, row.cells[0]?.box ?? null);
          for (const [column, field] of fields) {
            if (field === 'skip') continue;
            const figure = figureOf(row.cells[column], field === 'feeRatePct' || field === 'ownershipPct' ? 1 : grid.scale);
            if (!figure) continue;
            // Distributions are kept as positive amounts, as the capital account record holds them.
            const value = field === 'distributions' ? Math.abs(figure.value) : figure.value;
            // The capital account summary's own figures win over another table's for the same investor.
            if (held.figures[field] && part !== 'CAPITAL_ACCOUNTS') continue;
            held.figures[field] = { ...figure, value };
            read = true;
          }
        }
      } else if (part === 'VALUATION') {
        const fields = fieldColumns(grid.columns, VALUATION_COLUMNS);
        const at = (field: string) => [...fields.entries()].find(([, value]) => value === field)?.[0] ?? -1;
        for (const row of grid.rows) {
          if (row.total || !row.label) continue;
          const cell = (field: string) => (at(field) >= 0 ? row.cells[at(field)] : null);
          const date = cell('date') ? datesIn(cell('date')!.text)[0] ?? null : null;
          reading.valuations.push({
            investment: row.label,
            fairValue: figureOf(cell('fairValue'), grid.scale),
            source: cell('source')?.text ?? null,
            provider: cell('provider')?.text ?? null,
            method: cell('method')?.text ?? null,
            date,
            low: figureOf(cell('low'), grid.scale),
            high: figureOf(cell('high'), grid.scale),
            concluded: figureOf(cell('concluded'), grid.scale),
          });
          read = true;
        }
      } else if (part === 'MANAGEMENT_FEE') {
        const rows = grid.rows;
        const basisRow = rows.find((row) => /\b(fee )?basis\b|\bfee base\b/.test(normal(row.label)));
        const rateRow = rows.find((row) => /\b(annual )?rate\b/.test(normal(row.label)) && !/quarter rate/.test(normal(row.label)));
        const daysRow = rows.find((row) => /\bdays\b/.test(normal(row.label)) && !/fee for/.test(normal(row.label)));
        const calcIndex = rows.findIndex((row) => /fee for the (quarter|period|month|year)|actual\/36[05]|act\/36[05]|30\/360|fee calculated|calculated fee/.test(normal(row.label)));
        const chargedIndex = rows.findIndex((row) => /\bcharged\b|\bfee for the (quarter|period)\s*$|total management fee/.test(normal(row.label)) && !/payable/.test(normal(row.label)));
        const calcRow = calcIndex >= 0 ? rows[calcIndex] : null;
        const dayCount = calcRow ? (normal(calcRow.label).match(/(actual|act)\/(365|360)|30\/360/)?.[0] ?? null) : null;
        const adjustments = calcIndex >= 0 && chargedIndex > calcIndex
          ? rows.slice(calcIndex + 1, chargedIndex).map((row) => ({ label: row.label, amount: lastFigure(row, grid.scale) })).filter((item): item is { label: string; amount: PackFigure } => item.amount != null)
          : [];
        if (basisRow || calcRow || chargedIndex >= 0) {
          reading.fee = {
            basis: lastFigure(basisRow ?? null, grid.scale),
            ratePct: rateRow ? lastFigure(rateRow, 1)?.value ?? null : null,
            days: daysRow ? lastFigure(daysRow, 1)?.value ?? null : null,
            dayCount: dayCount ? dayCount.replace(/^actual/, 'ACT').toUpperCase() : null,
            calculated: lastFigure(calcRow, grid.scale),
            adjustments,
            charged: chargedIndex >= 0 ? lastFigure(rows[chargedIndex], grid.scale) : null,
          };
          read = true;
        }
      } else if (part === 'CARRIED_INTEREST') {
        const waterfall = reading.waterfall ?? { profit: null, preferredReturn: null, gpCarry: null };
        waterfall.profit = waterfall.profit ?? lastFigure(findRow(grid, /^profit on|total profit|net profit|profit for/), grid.scale);
        waterfall.preferredReturn = waterfall.preferredReturn ?? lastFigure(findRow(grid, /^preferred return|^hurdle/), grid.scale);
        const carryRow = findRow(grid, /carried interest to the general partner|carried interest to the gp|^gp carry|^total carried interest/);
        waterfall.gpCarry = waterfall.gpCarry ?? lastFigure(carryRow, grid.scale);
        reading.waterfall = waterfall;
        read = read || Boolean(waterfall.profit || waterfall.gpCarry);
      } else if (part === 'CAPITAL_ACTIVITY') {
        if (/^(notice|call|capital call)/.test(firstHeading)) {
          const fields = fieldColumns(grid.columns, CALL_COLUMNS);
          const at = (field: string) => [...fields.entries()].find(([, value]) => value === field)?.[0] ?? -1;
          for (const row of grid.rows) {
            if (row.total || !row.label) continue;
            const cell = (field: string) => (at(field) >= 0 ? row.cells[at(field)] : null);
            reading.calls.push({
              notice: row.label, date: cell('date') ? datesIn(cell('date')!.text)[0] ?? null : null,
              called: figureOf(cell('called'), grid.scale), received: figureOf(cell('received'), grid.scale), outstanding: figureOf(cell('outstanding'), grid.scale),
            });
            read = true;
          }
        } else if (/^distribution/.test(firstHeading)) {
          const fields = fieldColumns(grid.columns, DIST_COLUMNS);
          const at = (field: string) => [...fields.entries()].find(([, value]) => value === field)?.[0] ?? -1;
          for (const row of grid.rows) {
            if (row.total || !row.label) continue;
            const cell = (field: string) => (at(field) >= 0 ? row.cells[at(field)] : null);
            // A date printed in the label column belongs to the date column.
            const dated = cell('date')?.text ?? row.label;
            reading.distributions.push({
              name: row.label.replace(DATE_WORDS, '').trim() || row.label, date: datesIn(dated)[0] ?? null,
              amount: figureOf(cell('amount'), grid.scale), status: cell('status')?.text ?? null,
            });
            read = true;
          }
        }
      } else if (part === 'NAV_BRIDGE') {
        const figures = reading.keyFigures;
        figures.totalCommitments = figures.totalCommitments ?? lastFigure(findRow(grid, /^total commitments/), grid.scale);
        figures.contributed = figures.contributed ?? lastFigure(findRow(grid, /^contributed to date|^contributions to date|^paid[- ]in capital/), grid.scale);
        figures.unfunded = figures.unfunded ?? lastFigure(findRow(grid, /^unfunded|^undrawn|^remaining commitments/), grid.scale);
        figures.distributed = figures.distributed ?? lastFigure(findRow(grid, /^distributed to date|^distributions to date|^cumulative distributions/), grid.scale);
        read = true;
      } else if (part === 'COMMITMENTS') {
        read = true;
      }
      found(part, grid.title || titleLines[0]?.text || pageTitle, page, read);
    }

    // The general partner's carry balance, where the capital account summary says it in a sentence.
    if (pagePart === 'CAPITAL_ACCOUNTS' || pagePart === 'CARRIED_INTEREST') {
      for (const line of own) {
        const match = line.text.match(/general partner'?s? carried interest balance[^$]*\$\s?([\d,]+)/i) ?? line.text.match(/carried interest (held|balance)[^$]*general partner[^$]*\$\s?([\d,]+)/i);
        if (match) {
          const amount = Number((match[2] ?? match[1]).replace(/,/g, ''));
          if (Number.isFinite(amount)) reading.gpCarryBalance = { value: amount, box: line.box };
        }
      }
    }
  }

  reading.investors = [...investors.values()].filter((item) => Object.keys(item.figures).length > 0);
  if (!reading.gpCarryBalance && reading.waterfall?.gpCarry) reading.gpCarryBalance = reading.waterfall.gpCarry;
  // The commitments schedule is read when its investors' figures were.
  const commitments = reading.parts.find((part) => part.key === 'COMMITMENTS');
  if (commitments) commitments.read = reading.investors.some((item) => item.figures.commitment || item.figures.unfunded);
  return reading;
}

/** How a reading describes itself in a line: the parts found and the figures read from them. */
export function describeReading(reading: PackReading): string {
  const parts = reading.parts.map((part) => `${part.key.toLowerCase().replace(/_/g, ' ')} (p. ${part.pages.join(', ')})`);
  return parts.length ? `Found ${parts.join('; ')}.` : 'No supporting part of a NAV pack was found.';
}

/** The parts whose figures this reader takes from a pack. The others are the report's statements, or read elsewhere. */
export const READ_PARTS: readonly PackComponentKey[] = ['TRIAL_BALANCE', 'CAPITAL_ACCOUNTS', 'MANAGEMENT_FEE', 'CARRIED_INTEREST', 'VALUATION', 'CAPITAL_ACTIVITY', 'COMMITMENTS'];

/** The parts of a reading whose figures were read. */
export function partsRead(reading: PackReading): PackComponentKey[] {
  return reading.parts.filter((part) => part.read).map((part) => part.key);
}

const unboxed = <T>(value: T): T => JSON.parse(JSON.stringify(value, (key, item) => (key === 'box' || key === 'nameBox' ? null : item)));

/**
 * A reading with the parts it lacks taken from another document's reading: the parts the report does not hold,
 * found in a separate file the fund holds for the period (a PCAP sent on its own, a valuation report). Only a part
 * the report did not read is taken, and a figure the report read is never replaced. Figures taken from the other
 * document carry no box, because their page is in that file, not in the report; the part names the document.
 */
export function mergeReading(main: PackReading, other: PackReading, document: string): { reading: PackReading; taken: PackComponentKey[] } {
  const have = new Set(partsRead(main));
  const taken: PackComponentKey[] = [];
  const reading: PackReading = { ...main, parts: [...main.parts], investors: main.investors.map((item) => ({ ...item, figures: { ...item.figures } })) };
  const take = (key: PackComponentKey) => {
    const part = other.parts.find((item) => item.key === key && item.read);
    if (!part || have.has(key)) return false;
    reading.parts = [...reading.parts.filter((item) => item.key !== key), { ...part, document }];
    taken.push(key);
    return true;
  };
  if (take('TRIAL_BALANCE') && other.trialBalance) reading.trialBalance = unboxed(other.trialBalance);
  if (take('MANAGEMENT_FEE') && other.fee) reading.fee = unboxed(other.fee);
  if (take('CARRIED_INTEREST') && other.waterfall) {
    reading.waterfall = unboxed(other.waterfall);
    if (!reading.gpCarryBalance && other.gpCarryBalance) reading.gpCarryBalance = unboxed(other.gpCarryBalance);
  }
  if (take('VALUATION')) reading.valuations = unboxed(other.valuations);
  if (take('CAPITAL_ACTIVITY')) {
    reading.calls = unboxed(other.calls);
    reading.distributions = unboxed(other.distributions);
  }
  const investorParts = (['CAPITAL_ACCOUNTS', 'COMMITMENTS'] as const).filter((key) => take(key));
  if (investorParts.length || taken.includes('MANAGEMENT_FEE')) {
    // An investor's figures merge by name: the report's figures stay, the other document's fill the rest.
    const byKey = new Map(reading.investors.map((item) => [investorKey(item.investor), item]));
    for (const item of unboxed(other.investors)) {
      const held = byKey.get(investorKey(item.investor));
      if (!held) {
        reading.investors.push(item);
        byKey.set(investorKey(item.investor), item);
        continue;
      }
      held.isGp = held.isGp || item.isGp;
      for (const [field, figure] of Object.entries(item.figures) as Array<[InvestorField, PackFigure]>) if (!held.figures[field]) held.figures[field] = figure;
    }
    if (!reading.gpCarryBalance && other.gpCarryBalance) reading.gpCarryBalance = unboxed(other.gpCarryBalance);
    for (const key of ['totalCommitments', 'contributed', 'unfunded', 'distributed'] as const) {
      if (!reading.keyFigures[key] && other.keyFigures[key]) reading.keyFigures = { ...reading.keyFigures, [key]: unboxed(other.keyFigures[key]) };
    }
  }
  if (!reading.subsequentEvents && other.subsequentEvents) reading.subsequentEvents = unboxed(other.subsequentEvents);
  return { reading, taken };
}
