/**
 * The investor surface: one investor read across every fund it is in.
 *
 * An investor holds commitments (INVESTOR_COMMITMENT), each to one fund
 * vehicle. What it has paid in, been paid back and is worth in that vehicle
 * comes from its capital account statements (CAPITAL_ACCOUNT, the PCAP), one
 * record per period. A commitment with no statement on file shows its
 * commitment share of the fund's own calls, distributions and NAV instead,
 * marked as estimated.
 *
 * Look-through is the investor's share of each fund's holdings, where the
 * share is its commitment over the fund's total commitments.
 *
 * buildInvestorBook is arithmetic on plain records, so it is tested without a
 * database. The loaders read the records with the caller's As Of and Knowledge
 * dates and hand them to it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { xirr } from './calc-engine';
import { capitalFromShare, capitalFromStatements, NO_CAPITAL, statementsTo, type CapitalSource } from './investor-capital';
import { INDUSTRY_ATTRIBUTE, industryLabel } from './industry';
import {
  asOfDate, capitalToDate, flag, knowledgeInstant, links, loadEntities, loadEntitiesOfDomain, numeric, read, text, valuesFor,
  type Def, type EntityRow, type ValueRow,
} from './fund-surface';

const CODES = [
  'INVESTOR_TYPE', 'INVESTOR_DOMICILE', 'INVESTOR_TAX_STATUS', 'INVESTOR_AUM', 'INVESTOR_PM_TARGET_PCT',
  'INVESTOR_SINCE', 'INVESTOR_KYC_STATUS', 'INVESTOR_CONSULTANT',
  'COMMITMENT_AMOUNT', 'COMMITMENT_STATUS', 'COMMITMENT_PAST_DUE', 'COMMITMENT_DATE',
  'FUND_VEHICLE_ROLE', 'FUND_STRATEGY', 'FUND_VINTAGE', 'FUND_TOTAL_COMMITMENTS', 'NAV',
  'ACTIVITY_DATE', 'ACTIVITY_KIND', 'ACTIVITY_AMOUNT', 'ACTIVITY_STATUS',
  'CAPACCT_PERIOD_END', 'CAPACCT_OPENING', 'CAPACCT_CONTRIBUTIONS', 'CAPACCT_DISTRIBUTIONS', 'CAPACCT_PNL', 'CAPACCT_MGMT_FEE',
  'CAPACCT_CARRY', 'CAPACCT_OTHER', 'CAPACCT_CLOSING', 'CAPACCT_COMMITMENT', 'CAPACCT_CONTRIBUTED_ITD', 'CAPACCT_DISTRIBUTED_ITD',
  'CAPACCT_UNFUNDED', 'CAPACCT_OWNERSHIP_PCT',
  'MARKET_VALUE', 'POSITION_IS_HYPOTHETICAL', 'INSTRUMENT_TYPE', INDUSTRY_ATTRIBUTE,
] as const;

/** The lists whose labels the surface shows, by what they label. */
const LISTS = {
  type: 'INVESTOR_TYPE',
  tax: 'INVESTOR_TAX_STATUS',
  kyc: 'INVESTOR_KYC_STATUS',
  country: 'COUNTRY',
  role: 'FUND_VEHICLE_ROLE',
  strategy: 'DEAL_STRATEGY',
  instrument: 'INSTRUMENT_TYPE',
  status: 'COMMITMENT_STATUS',
  /** A holding's industry: its issuer's Moody's industry, the platform's registered classification. */
  industry: 'MOODYS_INDUSTRY',
} as const;
type ListKey = keyof typeof LISTS;
export type Labels = Record<ListKey, Record<string, string>>;

const TIE = 1;
/** Most rows a list hands back. Totals are worked out before the cut. */
const LOOKTHROUGH_ROWS = 150;

/* ------------------------------------------------------------- the records */

export interface BookInvestor {
  id: string;
  code: string;
  name: string;
  type: string;
  domicile: string;
  taxStatus: string;
  aum: number | null;
  pmTargetPct: number | null;
  since: string;
  kycStatus: string;
  consultant: string;
}

export interface BookActivity {
  id: string;
  date: string;
  kind: string;
  status: string;
  amount: number;
}

export interface BookFund {
  id: string;
  code: string;
  name: string;
  programId: string | null;
  programName: string | null;
  role: string;
  strategy: string;
  vintage: string;
  totalCommitments: number | null;
  nav: number | null;
  activities: BookActivity[];
}

export interface BookCommitment {
  id: string;
  code: string;
  name: string;
  investorId: string;
  fundId: string;
  amount: number | null;
  date: string;
  status: string;
  pastDue: number | null;
}

export interface BookAccount {
  id: string;
  name: string;
  investorId: string;
  fundId: string;
  periodEnd: string;
  opening: number | null;
  contributions: number | null;
  distributions: number | null;
  pnl: number | null;
  mgmtFee: number | null;
  carry: number | null;
  other: number | null;
  closing: number | null;
  commitment: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  unfunded: number | null;
  ownershipPct: number | null;
}

export interface BookInput {
  asOf: string;
  labels: Labels;
  investors: BookInvestor[];
  funds: BookFund[];
  commitments: BookCommitment[];
  accounts: BookAccount[];
}

/* -------------------------------------------------------------- the result */

export type { CapitalSource };

export interface InvestorHolding {
  commitmentId: string;
  commitmentName: string;
  fundId: string;
  fundCode: string;
  fundName: string;
  programId: string | null;
  programName: string | null;
  roleCode: string;
  roleLabel: string;
  strategyCode: string;
  strategyLabel: string;
  vintage: string;
  commitmentDate: string;
  status: string;
  statusLabel: string;
  pastDue: number | null;
  commitment: number | null;
  called: number | null;
  distributed: number | null;
  nav: number | null;
  unfunded: number | null;
  gain: number | null;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  netIrr: number | null;
  /** Why there is no IRR, when there is none. */
  irrNote: string;
  /** Every dated amount the IRR is solved from, in date order. Empty when there is no IRR. */
  irrFlows: InvestorIrrFlow[];
  source: CapitalSource;
  /** The period end of the statement the figures come from. */
  statementDate: string;
  /** The capital account record the figures come from. */
  statementId: string | null;
  statementCount: number;
  missingPeriods: string[];
  fundCommitments: number | null;
  /** Commitment over the fund's total commitments, in percent. Look-through uses it. */
  sharePct: number | null;
  ownershipPct: number | null;
  /** The fund's own figures an estimate is a share of. */
  fundCalled: number | null;
  fundDistributed: number | null;
  fundNav: number | null;
  gaps: string[];
}

export interface InvestorStatement {
  id: string;
  name: string;
  fundId: string;
  fundName: string;
  periodEnd: string;
  periodLabel: string;
  opening: number | null;
  contributions: number | null;
  distributions: number | null;
  pnl: number | null;
  mgmtFee: number | null;
  carry: number | null;
  other: number | null;
  closing: number | null;
  commitment: number | null;
  contributedItd: number | null;
  distributedItd: number | null;
  unfunded: number | null;
  ownershipPct: number | null;
  /** Opening, movements and closing agree. Null when a figure is missing. */
  rolls: boolean | null;
  difference: number | null;
}

/** One fund's part of a quarter: what the investor paid into and got back from that fund alone. */
export interface InvestorQuarterFund {
  fundId: string;
  fundName: string;
  contributions: number;
  distributions: number;
  /** Closing capital on this fund's statement dated the quarter end. Null when it has none. */
  statementNav: number | null;
  statements: number;
  estimated: boolean;
}

export interface InvestorQuarter {
  periodEnd: string;
  label: string;
  contributions: number;
  distributions: number;
  net: number;
  cumulativeCalled: number;
  cumulativeDistributed: number;
  /** Closing capital on the statements dated this quarter end. Null when none is. */
  statementNav: number | null;
  statements: number;
  /** The same quarter, one row per fund. They add up to the figures above. */
  funds: InvestorQuarterFund[];
  /** Part of the quarter's flows is a commitment share of fund activity, not a statement. */
  estimated: boolean;
}

export interface InvestorGroup {
  code: string;
  label: string;
  investments: number;
  commitment: number;
  called: number;
  distributed: number;
  nav: number;
  unfunded: number;
  sharePct: number | null;
  dpi: number | null;
  tvpi: number | null;
}

export interface InvestorTotals {
  investments: number;
  funds: number;
  commitment: number;
  called: number;
  distributed: number;
  nav: number;
  unfunded: number;
  gain: number;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  netIrr: number | null;
  irrNote: string;
  irrFlows: InvestorIrrFlow[];
  calledPct: number | null;
  /** Commitment whose figures are an estimate, as a percent of all commitment. */
  estimatedPct: number | null;
  estimatedInvestments: number;
  pastDue: number;
  lastStatementDate: string;
  missingStatements: number;
  coInvestCommitment: number;
}

export interface InvestorProfile {
  id: string;
  code: string;
  name: string;
  typeCode: string;
  typeLabel: string;
  domicileCode: string;
  domicileLabel: string;
  taxStatusCode: string;
  taxStatusLabel: string;
  aum: number | null;
  pmTargetPct: number | null;
  since: string;
  kycStatusCode: string;
  kycStatusLabel: string;
  consultant: string;
  /** Commitment as a percent of the investor's assets. */
  commitmentPctOfAum: number | null;
  /** Profile fields with nothing recorded. */
  gaps: string[];
}

export interface InvestorBook {
  profile: InvestorProfile;
  totals: InvestorTotals;
  holdings: InvestorHolding[];
  byStrategy: InvestorGroup[];
  byRole: InvestorGroup[];
  statements: InvestorStatement[];
  quarters: InvestorQuarter[];
}

/* ------------------------------------------------------------ small helpers */

const present = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);
const sum = (values: Array<number | null | undefined>) => values.reduce<number>((total, value) => total + (present(value) ? value : 0), 0);
const ratio = (top: number | null, bottom: number | null) => (present(top) && present(bottom) && bottom > 0 ? top / bottom : null);
const day = (value: string) => (value || '').slice(0, 10);

function label(labels: Labels, key: ListKey, code: string): string {
  if (!code) return '';
  return labels[key]?.[code] || code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (char) => char.toUpperCase());
}

/** The last day of the quarter a date falls in. */
export function quarterEnd(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  if (!year || !month) return '';
  const last = Math.ceil(month / 3) * 3;
  return new Date(Date.UTC(year, last, 0)).toISOString().slice(0, 10);
}

export function quarterLabel(periodEnd: string): string {
  const year = periodEnd.slice(0, 4);
  const month = Number(periodEnd.slice(5, 7));
  return year && month ? `Q${Math.ceil(month / 3)} ${year}` : periodEnd;
}

/** Quarter ends from the quarter a date falls in to the last one on or before another date. */
export function quarterEndsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = quarterEnd(from);
  for (let guard = 0; cursor && cursor <= to && guard < 200; guard += 1) {
    out.push(cursor);
    const next = new Date(`${cursor}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    cursor = quarterEnd(next.toISOString().slice(0, 10));
  }
  return out;
}

/**
 * One dated amount a net IRR is solved from: money in negative, money back and the value left
 * positive. The record is the statement or capital activity it is read from; an estimated amount
 * is the investor's share of the fund's.
 */
export interface InvestorIrrFlow {
  date: string;
  amount: number;
  kind: 'CONTRIBUTION' | 'DISTRIBUTION' | 'NAV';
  fundId: string;
  recordId: string | null;
  estimated: boolean;
}

function rolled(account: BookAccount): number | null {
  if (!present(account.opening) || !present(account.closing)) return null;
  return account.opening + (account.contributions ?? 0) - Math.abs(account.distributions ?? 0)
    + (account.pnl ?? 0) + (account.carry ?? 0) + (account.other ?? 0);
}

/** The rate that solves a series: the cash flows and the value left, as one list. In percent. */
function irrOf(series: InvestorIrrFlow[]): number | null {
  if (!series.some((flow) => flow.kind !== 'NAV')) return null;
  const rate = xirr(series.map((flow) => flow.date), series.map((flow) => flow.amount));
  return rate == null ? null : rate * 100;
}

function group(holdings: InvestorHolding[], key: (holding: InvestorHolding) => { code: string; label: string }, total: number): InvestorGroup[] {
  const groups = new Map<string, InvestorGroup>();
  for (const holding of holdings) {
    const { code, label: name } = key(holding);
    const held = groups.get(code) || { code, label: name, investments: 0, commitment: 0, called: 0, distributed: 0, nav: 0, unfunded: 0, sharePct: null, dpi: null, tvpi: null };
    held.investments += 1;
    held.commitment += holding.commitment ?? 0;
    held.called += holding.called ?? 0;
    held.distributed += holding.distributed ?? 0;
    held.nav += holding.nav ?? 0;
    held.unfunded += holding.unfunded ?? 0;
    groups.set(code, held);
  }
  return [...groups.values()]
    .map((item) => ({
      ...item,
      sharePct: total > 0 ? item.commitment / total * 100 : null,
      dpi: ratio(item.distributed, item.called),
      tvpi: ratio(item.nav + item.distributed, item.called),
    }))
    .sort((a, b) => b.commitment - a.commitment || a.label.localeCompare(b.label));
}

/* ---------------------------------------------------------------- the book */

/** One investor's commitments, capital, returns, statements and quarterly flows. */
export function buildInvestorBook(input: BookInput, investorId: string): InvestorBook | null {
  const investor = input.investors.find((item) => item.id === investorId);
  if (!investor) return null;
  const { asOf, labels } = input;
  const funds = new Map(input.funds.map((fund) => [fund.id, fund]));
  const flows: InvestorIrrFlow[] = [];
  const statements: InvestorStatement[] = [];
  let irrBlocked = '';

  const holdings: InvestorHolding[] = input.commitments
    .filter((commitment) => commitment.investorId === investorId)
    .map((commitment) => {
      const fund = funds.get(commitment.fundId);
      const accounts = statementsTo(input.accounts.filter((account) => account.investorId === investorId && account.fundId === commitment.fundId), asOf);
      const fundCommitments = fund?.totalCommitments ?? null;
      const share = present(commitment.amount) && present(fundCommitments) && fundCommitments > 0 ? commitment.amount / fundCommitments : null;
      const fundCapital = fund ? capitalToDate(fund.activities, asOf) : null;
      const gaps: string[] = [];
      const own: InvestorIrrFlow[] = [];
      const ofFund = { fundId: commitment.fundId };

      // One rule for an investor's capital in a fund, shared with the fund surface (investor-capital.ts).
      const canEstimate = share != null && !!fundCapital && !!fund && (fund.activities.length > 0 || present(fund.nav));
      const capital = capitalFromStatements(accounts, commitment.amount)
        ?? (canEstimate ? capitalFromShare(share!, { ...fundCapital!, nav: fund!.nav }, commitment.amount) : NO_CAPITAL);
      const { source, called, distributed, nav, unfunded, statementDate, statementId } = capital;
      let ownershipPct: number | null = null;
      let irrNote = '';

      if (source === 'STATEMENT') {
        const last = accounts[accounts.length - 1];
        const first = accounts[0];
        ownershipPct = last.ownershipPct;
        const paidIn = capital.paidIn ?? 0;
        for (const account of accounts) {
          if (present(account.contributions) && account.contributions !== 0) own.push({ ...ofFund, date: account.periodEnd, amount: -account.contributions, kind: 'CONTRIBUTION', recordId: account.id, estimated: false });
          if (present(account.distributions) && account.distributions !== 0) own.push({ ...ofFund, date: account.periodEnd, amount: Math.abs(account.distributions), kind: 'DISTRIBUTION', recordId: account.id, estimated: false });
        }
        // An IRR needs every flow since the first dollar: statements that start part way through do not have them.
        if (present(first.opening) && Math.abs(first.opening) >= TIE) irrNote = 'The statements on file start after the first contribution.';
        else if (present(called) && Math.abs(called - paidIn) >= TIE) irrNote = 'Contributions on the statements do not add up to contributions to date.';
        const off = accounts.filter((account) => { const total = rolled(account); return total != null && Math.abs(total - account.closing!) >= TIE; });
        if (off.length) gaps.push(`${off.length} statement${off.length === 1 ? ' does' : 's do'} not roll from opening to closing`);
        if (present(last.commitment) && present(commitment.amount) && Math.abs(last.commitment - commitment.amount) >= TIE) gaps.push('The statement and the commitment record give different commitments');
      } else if (source === 'ESTIMATE' && share != null && fund) {
        for (const activity of fund.activities) {
          const date = day(activity.date);
          if (!date || date > asOf) continue;
          if (activity.kind === 'CAPITAL_CALL' && activity.status === 'FUNDED') own.push({ ...ofFund, date, amount: -activity.amount * share, kind: 'CONTRIBUTION', recordId: activity.id, estimated: true });
          else if (activity.kind === 'DISTRIBUTION' && activity.status === 'PAID') own.push({ ...ofFund, date, amount: activity.amount * share, kind: 'DISTRIBUTION', recordId: activity.id, estimated: true });
        }
        gaps.push('No capital account statement on file: figures are the commitment share of the fund');
      } else {
        gaps.push('No capital account statement on file, and the fund has no total commitments to take a share of');
      }

      const expectedFrom = accounts[0]?.periodEnd || day(commitment.date);
      const onFile = new Set(accounts.map((account) => account.periodEnd));
      const missingPeriods = expectedFrom ? quarterEndsBetween(expectedFrom, asOf).filter((period) => !onFile.has(period)) : [];

      if (!fund?.role) gaps.push('The fund has no vehicle role');
      if (!fund?.strategy) gaps.push('The fund has no strategy');
      if (!present(fundCommitments)) gaps.push('The fund has no total commitments, so there is no look-through');
      if (!present(commitment.amount)) gaps.push('The commitment has no amount');

      const left: InvestorIrrFlow[] = present(nav)
        ? [{ ...ofFund, date: statementDate || asOf, amount: nav, kind: 'NAV', recordId: source === 'STATEMENT' ? statementId : null, estimated: source === 'ESTIMATE' }]
        : [];
      const series = left.length ? [...own, ...left].sort((a, b) => a.date.localeCompare(b.date)) : [];
      const netIrr = irrNote ? null : irrOf(series);
      if (netIrr == null && !irrNote && source !== 'NONE') irrNote = own.length ? 'The flows do not give a rate.' : 'No contributions yet.';
      if (source === 'NONE') irrNote = 'No capital figures.';
      if (netIrr == null && source !== 'NONE') irrBlocked = irrNote;
      flows.push(...own);
      for (const account of accounts) {
        const total = rolled(account);
        statements.push({
          id: account.id, name: account.name, fundId: account.fundId, fundName: fund?.name || '', periodEnd: account.periodEnd,
          periodLabel: quarterLabel(account.periodEnd), opening: account.opening, contributions: account.contributions,
          distributions: account.distributions, pnl: account.pnl, mgmtFee: account.mgmtFee, carry: account.carry, other: account.other,
          closing: account.closing, commitment: account.commitment, contributedItd: account.contributedItd, distributedItd: account.distributedItd,
          unfunded: account.unfunded, ownershipPct: account.ownershipPct,
          rolls: total == null ? null : Math.abs(total - account.closing!) < TIE,
          difference: total == null ? null : total - account.closing!,
        });
      }

      return {
        commitmentId: commitment.id, commitmentName: commitment.name,
        fundId: commitment.fundId, fundCode: fund?.code || '', fundName: fund?.name || 'Fund',
        programId: fund?.programId ?? null, programName: fund?.programName ?? null,
        roleCode: fund?.role || '', roleLabel: label(labels, 'role', fund?.role || ''),
        strategyCode: fund?.strategy || '', strategyLabel: label(labels, 'strategy', fund?.strategy || ''),
        vintage: fund?.vintage || '', commitmentDate: day(commitment.date),
        status: commitment.status || '', statusLabel: label(labels, 'status', commitment.status || ''),
        pastDue: commitment.pastDue,
        commitment: commitment.amount, called, distributed, nav, unfunded,
        gain: present(nav) && present(called) ? nav + (distributed ?? 0) - called : null,
        dpi: ratio(distributed, called), rvpi: ratio(nav, called),
        tvpi: present(nav) ? ratio(nav + (distributed ?? 0), called) : null,
        netIrr, irrNote: netIrr == null ? irrNote : '', irrFlows: netIrr == null ? [] : series,
        source, statementDate, statementId, statementCount: accounts.length, missingPeriods,
        fundCommitments, sharePct: share == null ? null : share * 100, ownershipPct,
        fundCalled: fundCapital && fund?.activities.length ? fundCapital.called : null,
        fundDistributed: fundCapital && fund?.activities.length ? fundCapital.distributed : null,
        fundNav: fund?.nav ?? null,
        gaps,
      };
    })
    .sort((a, b) => (b.commitment ?? 0) - (a.commitment ?? 0) || a.fundName.localeCompare(b.fundName));

  const commitment = sum(holdings.map((holding) => holding.commitment));
  const called = sum(holdings.map((holding) => holding.called));
  const distributed = sum(holdings.map((holding) => holding.distributed));
  const nav = sum(holdings.map((holding) => holding.nav));
  const estimated = holdings.filter((holding) => holding.source === 'ESTIMATE');
  const measured = holdings.filter((holding) => holding.source !== 'NONE');
  const statementDates = holdings.map((holding) => holding.statementDate).filter(Boolean).sort();
  const navDate = statementDates[statementDates.length - 1] || asOf;
  // Pooled across funds: every flow, and what is left in each, valued on one date.
  const pooledOn = estimated.length ? asOf : navDate;
  const pooledSeries: InvestorIrrFlow[] = [
    ...flows,
    ...holdings.filter((holding) => present(holding.nav)).map((holding): InvestorIrrFlow => ({
      date: pooledOn, amount: holding.nav!, kind: 'NAV', fundId: holding.fundId,
      recordId: holding.source === 'STATEMENT' ? holding.statementId : null, estimated: holding.source === 'ESTIMATE',
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const pooledIrr = !irrBlocked && measured.length ? irrOf(pooledSeries) : null;

  const quarters = new Map<string, InvestorQuarter>();
  const quarter = (periodEnd: string) => {
    const held = quarters.get(periodEnd) || {
      periodEnd, label: quarterLabel(periodEnd), contributions: 0, distributions: 0, net: 0,
      cumulativeCalled: 0, cumulativeDistributed: 0, statementNav: null, statements: 0, funds: [], estimated: false,
    };
    quarters.set(periodEnd, held);
    return held;
  };
  const fundNames = new Map(holdings.map((holding) => [holding.fundId, holding.fundName]));
  const ofFund = (held: InvestorQuarter, fundId: string) => {
    let part = held.funds.find((item) => item.fundId === fundId);
    if (!part) {
      part = { fundId, fundName: fundNames.get(fundId) || funds.get(fundId)?.name || 'Fund', contributions: 0, distributions: 0, statementNav: null, statements: 0, estimated: false };
      held.funds.push(part);
    }
    return part;
  };
  for (const flow of flows) {
    const held = quarter(quarterEnd(flow.date));
    const part = ofFund(held, flow.fundId);
    if (flow.amount < 0) { held.contributions += -flow.amount; part.contributions += -flow.amount; }
    else { held.distributions += flow.amount; part.distributions += flow.amount; }
    if (flow.estimated) { held.estimated = true; part.estimated = true; }
  }
  for (const statement of statements) {
    const held = quarter(statement.periodEnd);
    const part = ofFund(held, statement.fundId);
    held.statements += 1;
    part.statements += 1;
    if (present(statement.closing)) {
      held.statementNav = (held.statementNav ?? 0) + statement.closing;
      part.statementNav = (part.statementNav ?? 0) + statement.closing;
    }
  }
  for (const held of quarters.values()) held.funds.sort((a, b) => (b.contributions + b.distributions) - (a.contributions + a.distributions) || a.fundName.localeCompare(b.fundName));
  let runningCalled = 0;
  let runningDistributed = 0;
  const quarterRows = [...quarters.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd)).map((item) => {
    runningCalled += item.contributions;
    runningDistributed += item.distributions;
    return { ...item, net: item.distributions - item.contributions, cumulativeCalled: runningCalled, cumulativeDistributed: runningDistributed };
  });

  const profileGaps = ([
    ['Investor type', investor.type], ['Domicile', investor.domicile], ['Tax status', investor.taxStatus],
    ['Assets under management', present(investor.aum) ? 'x' : ''], ['Private markets target', present(investor.pmTargetPct) ? 'x' : ''],
    ['Investor since', investor.since], ['KYC status', investor.kycStatus], ['Consultant', investor.consultant],
  ] as Array<[string, string]>).filter(([, value]) => !value).map(([name]) => name);

  return {
    profile: {
      id: investor.id, code: investor.code, name: investor.name,
      typeCode: investor.type, typeLabel: label(labels, 'type', investor.type),
      domicileCode: investor.domicile, domicileLabel: label(labels, 'country', investor.domicile),
      taxStatusCode: investor.taxStatus, taxStatusLabel: label(labels, 'tax', investor.taxStatus),
      aum: investor.aum, pmTargetPct: investor.pmTargetPct, since: day(investor.since),
      kycStatusCode: investor.kycStatus, kycStatusLabel: label(labels, 'kyc', investor.kycStatus),
      consultant: investor.consultant,
      commitmentPctOfAum: present(investor.aum) && investor.aum > 0 ? commitment / investor.aum * 100 : null,
      gaps: profileGaps,
    },
    totals: {
      investments: holdings.length,
      funds: new Set(holdings.map((holding) => holding.programId || holding.fundId)).size,
      commitment, called, distributed, nav,
      unfunded: sum(holdings.map((holding) => holding.unfunded)),
      gain: nav + distributed - called,
      dpi: ratio(distributed, called), rvpi: ratio(nav, called), tvpi: ratio(nav + distributed, called),
      netIrr: pooledIrr,
      irrNote: pooledIrr == null ? (irrBlocked || (measured.length ? 'The flows do not give a rate.' : 'No capital figures.')) : '',
      irrFlows: pooledIrr == null ? [] : pooledSeries,
      calledPct: commitment > 0 ? called / commitment * 100 : null,
      estimatedPct: commitment > 0 ? sum(estimated.map((holding) => holding.commitment)) / commitment * 100 : null,
      estimatedInvestments: estimated.length,
      pastDue: sum(holdings.map((holding) => holding.pastDue)),
      lastStatementDate: statementDates[statementDates.length - 1] || '',
      missingStatements: sum(holdings.map((holding) => holding.missingPeriods.length)),
      coInvestCommitment: sum(holdings.filter((holding) => holding.roleCode === 'CO_INVEST').map((holding) => holding.commitment)),
    },
    holdings,
    byStrategy: group(holdings, (holding) => ({ code: holding.strategyCode || 'NONE', label: holding.strategyLabel || 'No strategy recorded' }), commitment),
    byRole: group(holdings, (holding) => ({ code: holding.roleCode || 'NONE', label: holding.roleLabel || 'No vehicle role recorded' }), commitment),
    statements: statements.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || a.fundName.localeCompare(b.fundName)),
    quarters: quarterRows,
  };
}

/* ------------------------------------------------------------ look-through */

export interface LookthroughPosition {
  positionId: string;
  positionName: string;
  fundId: string;
  issuerId: string | null;
  issuerName: string;
  sector: string;
  instrument: string;
  fairValue: number;
}

export interface LookthroughRow {
  positionId: string;
  positionName: string;
  fundId: string;
  fundName: string;
  issuerId: string | null;
  issuerName: string;
  sector: string;
  instrument: string;
  sharePct: number;
  fundFairValue: number;
  amount: number;
  pctOfTotal: number | null;
}

export interface LookthroughBar {
  key: string;
  label: string;
  entityId: string | null;
  amount: number;
  pctOfTotal: number | null;
  holdings: number;
  funds: number;
}

export interface LookthroughFund {
  fundId: string;
  fundName: string;
  roleLabel: string;
  commitment: number | null;
  fundCommitments: number | null;
  sharePct: number | null;
  positions: number;
  fundFairValue: number;
  amount: number;
  fundNav: number | null;
  /** Holdings on file as a percent of the fund's NAV. Low means the schedule of investments is incomplete. */
  coveragePct: number | null;
  note: string;
}

export interface Lookthrough {
  total: number;
  positions: number;
  issuers: number;
  funds: LookthroughFund[];
  byIssuer: LookthroughBar[];
  bySector: LookthroughBar[];
  byInstrument: LookthroughBar[];
  rows: LookthroughRow[];
  /** Rows left off the list because it is capped. They are in the totals. */
  more: number;
}

function bars(rows: LookthroughRow[], key: (row: LookthroughRow) => { key: string; label: string; entityId?: string | null }, total: number): LookthroughBar[] {
  const out = new Map<string, LookthroughBar & { fundIds: Set<string> }>();
  for (const row of rows) {
    const { key: id, label: name, entityId } = key(row);
    const held = out.get(id) || { key: id, label: name, entityId: entityId ?? null, amount: 0, pctOfTotal: null, holdings: 0, funds: 0, fundIds: new Set<string>() };
    held.amount += row.amount;
    held.holdings += 1;
    held.fundIds.add(row.fundId);
    out.set(id, held);
  }
  return [...out.values()]
    .map(({ fundIds, ...bar }) => ({ ...bar, funds: fundIds.size, pctOfTotal: total > 0 ? bar.amount / total * 100 : null }))
    .sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
}

/** The investor's share of each fund's holdings: commitment over the fund's total commitments, times fair value. */
export function buildLookthrough(holdings: InvestorHolding[], positions: LookthroughPosition[], labels: Labels): Lookthrough {
  // Only a value on the industry list is an industry; anything else reads as not recorded.
  const industries = new Map(Object.entries(labels.industry || {}).map(([code, text]) => [code, { label: text, order: 0 }]));
  const rows: LookthroughRow[] = [];
  const funds: LookthroughFund[] = holdings.map((holding) => {
    const held = positions.filter((position) => position.fundId === holding.fundId);
    const fundFairValue = sum(held.map((position) => position.fairValue));
    const share = holding.sharePct == null ? null : holding.sharePct / 100;
    if (share != null) {
      for (const position of held) {
        rows.push({
          positionId: position.positionId, positionName: position.positionName, fundId: holding.fundId, fundName: holding.fundName,
          issuerId: position.issuerId, issuerName: position.issuerName || position.positionName,
          sector: industryLabel(industries, position.sector) || 'No industry recorded',
          instrument: label(labels, 'instrument', position.instrument) || 'No instrument type recorded',
          sharePct: share * 100, fundFairValue: position.fairValue, amount: position.fairValue * share, pctOfTotal: null,
        });
      }
    }
    return {
      fundId: holding.fundId, fundName: holding.fundName, roleLabel: holding.roleLabel,
      commitment: holding.commitment, fundCommitments: holding.fundCommitments, sharePct: holding.sharePct,
      positions: held.length, fundFairValue, amount: share == null ? 0 : fundFairValue * share,
      fundNav: holding.fundNav,
      coveragePct: present(holding.fundNav) && holding.fundNav > 0 && held.length ? fundFairValue / holding.fundNav * 100 : null,
      note: share == null ? 'No share: the fund has no total commitments.' : held.length ? '' : 'No holdings on file for this fund.',
    };
  });
  const total = sum(rows.map((row) => row.amount));
  const ranked = rows.map((row) => ({ ...row, pctOfTotal: total > 0 ? row.amount / total * 100 : null })).sort((a, b) => b.amount - a.amount);
  return {
    total,
    positions: rows.length,
    issuers: new Set(rows.map((row) => row.issuerId || row.issuerName)).size,
    funds,
    byIssuer: bars(ranked, (row) => ({ key: row.issuerId || row.issuerName, label: row.issuerName, entityId: row.issuerId }), total).slice(0, 40),
    bySector: bars(ranked, (row) => ({ key: row.sector, label: row.sector }), total),
    byInstrument: bars(ranked, (row) => ({ key: row.instrument, label: row.instrument }), total),
    rows: ranked.slice(0, LOOKTHROUGH_ROWS),
    more: Math.max(0, ranked.length - LOOKTHROUGH_ROWS),
  };
}

/* -------------------------------------------------------------- the readers */

async function attributeDefs(supabase: SupabaseClient): Promise<Map<string, Def>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [...CODES]);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row) => [row.attribute_code as string, { id: row.id as string, code: row.attribute_code as string }]));
}

async function loadLabels(supabase: SupabaseClient): Promise<Labels> {
  const out = Object.fromEntries(Object.keys(LISTS).map((key) => [key, {}])) as Labels;
  const codes = Object.values(LISTS);
  const { data: lists, error } = await supabase.from('reference_lists').select('id, list_code').in('list_code', codes);
  if (error) throw new Error(error.message);
  const keyOf = new Map((lists || []).map((row) => [row.id as string, (Object.keys(LISTS) as ListKey[]).find((key) => LISTS[key] === row.list_code)!]));
  if (!keyOf.size) return out;
  const { data: values, error: valueError } = await supabase
    .from('reference_list_values').select('list_id, value_code, value_label').in('list_id', [...keyOf.keys()]).limit(2000);
  if (valueError) throw new Error(valueError.message);
  for (const row of values || []) {
    const key = keyOf.get(row.list_id as string);
    if (key) out[key][row.value_code as string] = row.value_label as string;
  }
  return out;
}

interface Loaded {
  input: BookInput;
  knowledge: string;
}

/** Read the investors named (or every investor), their commitments, funds, capital accounts and the funds' capital activity. */
async function loadBookInput(
  supabase: SupabaseClient, investorRows: EntityRow[], asOfInput: string | null | undefined, knowledgeInput?: string | null,
): Promise<Loaded> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const tie = [asOf, knowledge] as const;
  const investorIds = investorRows.map((row) => row.id);
  const [defs, labels, commitmentInvestor, accountInvestor] = await Promise.all([
    attributeDefs(supabase),
    loadLabels(supabase),
    links(supabase, 'COMMITMENT_INVESTOR', 'child_entity_id', investorIds, ...tie),
    links(supabase, 'CAPACCT_INVESTOR', 'child_entity_id', investorIds, ...tie),
  ]);
  const commitmentIds = commitmentInvestor.map((row) => row.parent_entity_id);
  const accountIds = accountInvestor.map((row) => row.parent_entity_id);
  const [commitmentFund, accountFund] = await Promise.all([
    links(supabase, 'COMMITMENT_FUND', 'parent_entity_id', commitmentIds, ...tie),
    links(supabase, 'CAPACCT_FUND', 'parent_entity_id', accountIds, ...tie),
  ]);
  const fundIds = [...new Set([...commitmentFund, ...accountFund].map((row) => row.child_entity_id))];
  const [parentRels, activityRels] = await Promise.all([
    links(supabase, 'FUND_PARENT', 'child_entity_id', fundIds, ...tie),
    links(supabase, 'ACTIVITY_FUND', 'child_entity_id', fundIds, ...tie),
  ]);
  const programOf = new Map(parentRels.map((row) => [row.child_entity_id, row.parent_entity_id]));
  const activityIds = activityRels.map((row) => row.parent_entity_id);
  const programIds = [...new Set(programOf.values())];

  const [rows, values] = await Promise.all([
    loadEntities(supabase, [...commitmentIds, ...accountIds, ...fundIds, ...programIds, ...activityIds]),
    valuesFor(supabase, [...investorIds, ...commitmentIds, ...accountIds, ...fundIds, ...activityIds], defs, asOf, knowledge),
  ]);
  const named = new Map(rows.map((row) => [row.id, row]));
  const n = (id: string, code: string) => numeric(read(values, id, defs.get(code)));
  const t = (id: string, code: string) => text(read(values, id, defs.get(code)));

  const investorOfCommitment = new Map(commitmentInvestor.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const fundOfCommitment = new Map(commitmentFund.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const investorOfAccount = new Map(accountInvestor.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const fundOfAccount = new Map(accountFund.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const activitiesOf = new Map<string, BookActivity[]>();
  for (const rel of activityRels) {
    const id = rel.parent_entity_id;
    const list = activitiesOf.get(rel.child_entity_id) || [];
    list.push({ id, date: day(t(id, 'ACTIVITY_DATE')), kind: t(id, 'ACTIVITY_KIND'), status: t(id, 'ACTIVITY_STATUS'), amount: n(id, 'ACTIVITY_AMOUNT') ?? 0 });
    activitiesOf.set(rel.child_entity_id, list);
  }

  return {
    knowledge,
    input: {
      asOf,
      labels,
      investors: investorRows.map((row) => ({
        id: row.id, code: row.entity_code, name: row.entity_name,
        type: t(row.id, 'INVESTOR_TYPE'), domicile: t(row.id, 'INVESTOR_DOMICILE'), taxStatus: t(row.id, 'INVESTOR_TAX_STATUS'),
        aum: n(row.id, 'INVESTOR_AUM'), pmTargetPct: n(row.id, 'INVESTOR_PM_TARGET_PCT'), since: t(row.id, 'INVESTOR_SINCE'),
        kycStatus: t(row.id, 'INVESTOR_KYC_STATUS'), consultant: t(row.id, 'INVESTOR_CONSULTANT'),
      })),
      funds: fundIds.map((id) => {
        const programId = programOf.get(id) ?? null;
        return {
          id, code: named.get(id)?.entity_code || '', name: named.get(id)?.entity_name || 'Fund',
          programId, programName: programId ? named.get(programId)?.entity_name ?? null : null,
          role: t(id, 'FUND_VEHICLE_ROLE'), strategy: t(id, 'FUND_STRATEGY'), vintage: t(id, 'FUND_VINTAGE'),
          totalCommitments: n(id, 'FUND_TOTAL_COMMITMENTS'), nav: n(id, 'NAV'),
          activities: activitiesOf.get(id) || [],
        };
      }),
      commitments: commitmentIds.filter((id) => fundOfCommitment.has(id)).map((id) => ({
        id, code: named.get(id)?.entity_code || '', name: named.get(id)?.entity_name || 'Commitment',
        investorId: investorOfCommitment.get(id)!, fundId: fundOfCommitment.get(id)!,
        amount: n(id, 'COMMITMENT_AMOUNT'), date: t(id, 'COMMITMENT_DATE'), status: t(id, 'COMMITMENT_STATUS'), pastDue: n(id, 'COMMITMENT_PAST_DUE'),
      })),
      accounts: accountIds.filter((id) => fundOfAccount.has(id) && t(id, 'CAPACCT_PERIOD_END')).map((id) => ({
        id, name: named.get(id)?.entity_name || 'Capital account',
        investorId: investorOfAccount.get(id)!, fundId: fundOfAccount.get(id)!, periodEnd: day(t(id, 'CAPACCT_PERIOD_END')),
        opening: n(id, 'CAPACCT_OPENING'), contributions: n(id, 'CAPACCT_CONTRIBUTIONS'), distributions: n(id, 'CAPACCT_DISTRIBUTIONS'),
        pnl: n(id, 'CAPACCT_PNL'), mgmtFee: n(id, 'CAPACCT_MGMT_FEE'), carry: n(id, 'CAPACCT_CARRY'), other: n(id, 'CAPACCT_OTHER'),
        closing: n(id, 'CAPACCT_CLOSING'), commitment: n(id, 'CAPACCT_COMMITMENT'), contributedItd: n(id, 'CAPACCT_CONTRIBUTED_ITD'),
        distributedItd: n(id, 'CAPACCT_DISTRIBUTED_ITD'), unfunded: n(id, 'CAPACCT_UNFUNDED'), ownershipPct: n(id, 'CAPACCT_OWNERSHIP_PCT'),
      })),
    },
  };
}

/** The live holdings of the funds named: fair value, issuer, sector and instrument type. Hypothetical positions are left out. */
async function loadPositions(supabase: SupabaseClient, fundIds: string[], asOf: string, knowledge: string): Promise<LookthroughPosition[]> {
  if (!fundIds.length) return [];
  const tie = [asOf, knowledge] as const;
  const positionRels = await links(supabase, 'POSITION_FUND', 'child_entity_id', fundIds, ...tie);
  const positionIds = positionRels.map((row) => row.parent_entity_id);
  const securityRels = await links(supabase, 'POSITION_SECURITY', 'parent_entity_id', positionIds, ...tie);
  const securityOf = new Map(securityRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const securityIds = [...new Set(securityOf.values())];
  const issuerRels = await links(supabase, 'SECURITY_ISSUER', 'parent_entity_id', securityIds, ...tie);
  const issuerOf = new Map(issuerRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const issuerIds = [...new Set(issuerOf.values())];
  const defs = await attributeDefs(supabase);
  const [rows, values] = await Promise.all([
    loadEntities(supabase, [...positionIds, ...issuerIds]),
    valuesFor(supabase, [...positionIds, ...securityIds, ...issuerIds], defs, asOf, knowledge),
  ]);
  const named = new Map(rows.map((row) => [row.id, row]));
  const out: LookthroughPosition[] = [];
  for (const rel of positionRels) {
    const id = rel.parent_entity_id;
    const fairValue = numeric(read(values, id, defs.get('MARKET_VALUE')));
    if (!fairValue || fairValue <= 0 || flag(read(values, id, defs.get('POSITION_IS_HYPOTHETICAL')))) continue;
    const securityId = securityOf.get(id) || '';
    const issuerId = issuerOf.get(securityId) || null;
    out.push({
      positionId: id, positionName: named.get(id)?.entity_name || 'Position', fundId: rel.child_entity_id,
      issuerId, issuerName: issuerId ? named.get(issuerId)?.entity_name || '' : '',
      sector: issuerId ? text(read(values, issuerId, defs.get(INDUSTRY_ATTRIBUTE))) : '',
      instrument: securityId ? text(read(values, securityId, defs.get('INSTRUMENT_TYPE'))) : '',
      fairValue,
    });
  }
  return out;
}

/* ------------------------------------------------------------- the queries */

export interface InvestorPipelineRow {
  profile: InvestorProfile;
  totals: InvestorTotals;
  strategies: InvestorGroup[];
  roles: InvestorGroup[];
  /** Everything missing on the investor and its investments, most telling first. */
  gaps: string[];
}

export interface InvestorPipeline {
  asOf: string;
  investors: InvestorPipelineRow[];
  strategies: Array<{ code: string; label: string }>;
  totals: {
    investors: number;
    commitment: number;
    called: number;
    distributed: number;
    nav: number;
    unfunded: number;
    tvpi: number | null;
    dpi: number | null;
    estimatedPct: number | null;
    missingStatements: number;
  };
}

export interface InvestorSurface extends InvestorBook {
  asOf: string;
  lookthrough: Lookthrough;
}

function gapsOf(book: InvestorBook): string[] {
  const out: string[] = [];
  if (!book.holdings.length) out.push('No commitments recorded');
  if (book.totals.estimatedInvestments) out.push(`${book.totals.estimatedInvestments} investment${book.totals.estimatedInvestments === 1 ? '' : 's'} with no statement on file`);
  if (book.totals.missingStatements) out.push(`${book.totals.missingStatements} statement${book.totals.missingStatements === 1 ? '' : 's'} not on file`);
  const fundGaps = new Set(book.holdings.flatMap((holding) => holding.gaps.filter((gap) => gap.startsWith('The fund'))));
  out.push(...fundGaps);
  if (book.profile.gaps.length) out.push(`Profile: ${book.profile.gaps.join(', ').toLowerCase()} not recorded`);
  return out;
}

/** Every investor with its headline capital and the strategies it is in. */
export async function loadInvestorPipeline(
  supabase: SupabaseClient, asOfInput: string | null | undefined, knowledgeInput?: string | null,
): Promise<InvestorPipeline> {
  const investorRows = await loadEntitiesOfDomain(supabase, 'INVESTOR');
  const { input } = await loadBookInput(supabase, investorRows, asOfInput, knowledgeInput);
  const books = input.investors.map((investor) => buildInvestorBook(input, investor.id)).filter((book): book is InvestorBook => book != null);
  const investors = books
    .map((book) => ({ profile: book.profile, totals: book.totals, strategies: book.byStrategy, roles: book.byRole, gaps: gapsOf(book) }))
    .sort((a, b) => b.totals.commitment - a.totals.commitment || a.profile.name.localeCompare(b.profile.name));
  const strategies = new Map<string, string>();
  for (const row of investors) for (const strategy of row.strategies) if (strategy.code !== 'NONE') strategies.set(strategy.code, strategy.label);
  const total = (pick: (totals: InvestorTotals) => number) => sum(investors.map((row) => pick(row.totals)));
  const commitment = total((totals) => totals.commitment);
  const called = total((totals) => totals.called);
  const distributed = total((totals) => totals.distributed);
  const nav = total((totals) => totals.nav);
  const estimatedCommitment = sum(books.flatMap((book) => book.holdings.filter((holding) => holding.source === 'ESTIMATE').map((holding) => holding.commitment)));
  return {
    asOf: input.asOf,
    investors,
    strategies: [...strategies.entries()].map(([code, name]) => ({ code, label: name })).sort((a, b) => a.label.localeCompare(b.label)),
    totals: {
      investors: investors.length, commitment, called, distributed, nav,
      unfunded: total((totals) => totals.unfunded),
      tvpi: ratio(nav + distributed, called), dpi: ratio(distributed, called),
      estimatedPct: commitment > 0 ? estimatedCommitment / commitment * 100 : null,
      missingStatements: total((totals) => totals.missingStatements),
    },
  };
}

/** One investor: its investments, capital, returns, statements and look-through. */
export async function loadInvestorSurface(
  supabase: SupabaseClient, investorId: string, asOfInput: string | null | undefined, knowledgeInput?: string | null,
): Promise<InvestorSurface> {
  const investorRows = (await loadEntitiesOfDomain(supabase, 'INVESTOR'))
    .filter((row) => row.id === investorId || row.entity_code === investorId);
  if (!investorRows.length) throw new Error('Investor not found');
  const { input, knowledge } = await loadBookInput(supabase, investorRows, asOfInput, knowledgeInput);
  const book = buildInvestorBook(input, investorRows[0].id);
  if (!book) throw new Error('Investor not found');
  const shared = book.holdings.filter((holding) => holding.sharePct != null).map((holding) => holding.fundId);
  const positions = await loadPositions(supabase, [...new Set(shared)], input.asOf, knowledge);
  return { ...book, asOf: input.asOf, lookthrough: buildLookthrough(book.holdings, positions, input.labels) };
}
