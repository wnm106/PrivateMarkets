/**
 * The deal's performance tab: its query, load and story, shared by the tab
 * (DealPerformance.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import { EMPTY_RECORDS, projectDealTranches, type DealCashflowRecords } from '@tapestrai/graphql/src/lib/cashflow-engine';
import { performanceTranches, projectPerformance, type PerformanceCase, type PerformanceFees } from '@tapestrai/graphql/src/lib/deal-performance';
import { loadCashflowRecords } from './cashflow';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Performance tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const PERFORMANCE_TAB = {
  label: 'Performance',
  purpose: 'Projected returns on our allocated position, gross to net, from the servicing cash flows, plus the actual returns once the deal has funded.',
};

/** Stored attribute behind each line of the gross-to-net bridge. */
export const BRIDGE: Record<string, { amount: string; irr?: string; moic?: string }> = {
  'Gross profit': { amount: 'DEAL_GROSS_PROFIT', irr: 'DEAL_GROSS_IRR', moic: 'DEAL_GROSS_MOIC' },
  'Management fee': { amount: 'DEAL_MGMT_FEE_AMOUNT' },
  'Fund expenses': { amount: 'DEAL_FUND_EXPENSE_AMOUNT' },
  'Incentive fee': { amount: 'DEAL_INCENTIVE_FEE_AMOUNT' },
  'Net profit to investors': { amount: 'DEAL_NET_PROFIT', irr: 'DEAL_NET_IRR', moic: 'DEAL_NET_MOIC' },
};

/** Stored attribute behind each line of the return sources table. */
export const SOURCES: Record<string, string> = {
  'Cash interest and undrawn fees': 'DEAL_INCOME_CASH',
  'PIK interest': 'DEAL_INCOME_PIK',
  'OID and upfront fees': 'DEAL_INCOME_OID',
  'Mark-to-market and equity kicker': 'DEAL_INCOME_MARK',
  'Total gross profit': 'DEAL_GROSS_PROFIT',
};

export const RATING: Record<string, string> = {
  R1: '1 Exceptional',
  R2: '2 Performing',
  R3: '3 Watch',
  R4: '4 Special mention',
  R5: '5 Default',
};

export interface Rel {
  parentEntityId?: string | null;
  childEntityId?: string | null;
  relationshipCode: string;
}

export interface Node {
  id: string;
  attributes: Record<string, unknown>;
  parentRelationships?: Rel[];
  childRelationships?: Rel[];
}

export interface Tranche {
  id: string;
  name: string;
  size: number;
  holdPct: number;
  securityId?: string | null;
  pricing?: string | null;
  unfunded: boolean;
  equityLinked?: boolean | null;
}

export interface BookRow {
  fundId: string;
  fundName: string;
  level: string;
  cells: Array<{ trancheId: string; amount: number }>;
}

export const BOOK = `
  query PerformanceBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    funds: entities(filter: { domainCode: "FUND", isActive: true }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id attributes } }
    }
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
  }
`;

export function text(raw: unknown): string {
  return attributeText(raw).trim();
}

export function amountOf(raw: unknown): number {
  const value = Number(text(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

export function held(rows: BookRow[], trancheId: string): number {
  return rows
    .filter((row) => row.level === 'PORTFOLIO')
    .reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0), 0);
}

export function millions(value: number, digits = 1): string {
  const scaled = value / 1_000_000;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return scaled < 0 ? `($${body}M)` : `$${body}M`;
}

export function money(value: number, digits = 2): string {
  const scaled = value / 1_000_000;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return scaled < 0 ? `(${body})` : body;
}

export function pct(value: number | null, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

export function multiple(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value.toFixed(2)}x`;
}

export function points(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(2)} pts`;
}

export function leverage(from: number | null, to: number | null): string {
  if (from == null && to == null) return '—';
  const left = from == null ? '—' : `${from.toFixed(1)}x`;
  const right = to == null ? '—' : `${to.toFixed(1)}x`;
  return `${left} to ${right}`;
}

export function monthName(iso: string): string {
  const [year, month] = iso.slice(0, 10).split('-').map(Number);
  const name = new Date(Date.UTC(year || 1970, (month || 1) - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${name} ${year}`;
}

export function rateLabel(value: number): string {
  const points = value * 100;
  return `${points.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

/** The records the tab models from: the tranches' cashflow records, each fund's fee terms and the deal's own attributes. */
export interface PerformanceBook {
  records: DealCashflowRecords;
  fundFees: Map<string, Record<string, unknown>>;
  attributes: Record<string, unknown>;
}

export async function loadPerformance(run: Run, input: { dealId: string; tranches: Array<{ id: string; securityId?: string | null }> } & DealDates): Promise<Loaded<PerformanceBook>> {
  const [result, records] = await Promise.all([
    run<{
      funds: { edges: Array<{ node: { id: string; attributes: Record<string, unknown> } }> };
      deal: { attributes: Record<string, unknown> } | null;
    }>(BOOK, { dealId: input.dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
    loadCashflowRecords(run, { dealId: input.dealId, tranches: input.tranches, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
  ]);
  if (!('value' in records)) return records;
  return outcome(result, () => ({
    records: records.value,
    fundFees: new Map((result.data?.funds.edges || []).map((edge) => [edge.node.id, edge.node.attributes])),
    attributes: result.data?.deal?.attributes || {},
  }));
}

/**
 * The pro forma the tab draws: projectPerformance over the cashflow engine's projection of our
 * hold of each debt tranche, with the funds' fees blended by hold.
 */
export function performanceModel(
  book: PerformanceBook | null,
  input: { rows: BookRow[]; debt: Tranche[]; asOfDate: string; closeDate?: string | null; oid?: string | null; stage?: string | null },
) {
  const { rows, debt, asOfDate, closeDate, oid, stage } = input;
    if (!book) {
    return { model: null, fees: { management: 0, expenses: 0, carry: 0, hurdle: 0 } as PerformanceFees, rating: '', mark: null, loss: 0, nonAccrual: false, senior: null };
  }
  const { attributes, fundFees } = book;
  const portfolios = rows.filter((row) => row.level === 'PORTFOLIO');
  let weight = 0;
  const blended = { management: 0, expenses: 0, carry: 0, hurdle: 0 };
  portfolios.forEach((row) => {
    const hold = debt.reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
    const raw = fundFees.get(row.fundId);
    if (!raw || hold <= 0) return;
    weight += hold;
    blended.management += hold * amountOf(raw.FUND_MGMT_FEE_PCT);
    blended.expenses += hold * amountOf(raw.FUND_EXPENSE_PCT);
    blended.carry += hold * amountOf(raw.FUND_CARRY_PCT);
    blended.hurdle += hold * amountOf(raw.FUND_HURDLE_PCT);
  });
  const nextFees: PerformanceFees = weight
    ? {
        management: blended.management / weight / 100,
        expenses: blended.expenses / weight / 100,
        carry: blended.carry / weight / 100,
        hurdle: blended.hurdle / weight / 100,
      }
    : { management: 0, expenses: 0, carry: 0, hurdle: 0 };
  const ratingCode = text(attributes.SERVICING_RATING);
  const markValue = amountOf(attributes.SERVICING_MARK);
  const seniorValue = amountOf(attributes.DEAL_LEVERAGE_SENIOR);
  const totalValue = amountOf(attributes.DEAL_LEVERAGE_TOTAL);
  const oidPrice = amountOf(oid);
  const holdYears = amountOf(attributes.DEAL_HOLD_YEARS) || 3;
  const closed = stage === 'CLOSED';
  const projections = closeDate
    ? projectDealTranches({ closeDate, tranches: debt, held: (id) => held(rows, id), records: book.records || EMPTY_RECORDS })
    : [];
  const projected = closeDate ? projectPerformance({
    closeDate,
    asOfDate,
    closed,
    holdYears,
    oid: oidPrice > 0 ? oidPrice / 100 : 1,
    mark: markValue > 0 ? markValue / 100 : 1,
    seniorLeverage: seniorValue || null,
    totalLeverage: totalValue || null,
    fees: nextFees,
    tranches: performanceTranches(projections, { closeDate, asOfDate, closed, holdYears }),
  }) : null;
  return {
    model: projected as PerformanceCase | null,
    fees: nextFees,
    rating: RATING[ratingCode] || ratingCode,
    mark: markValue || null,
    loss: amountOf(attributes.SERVICING_REALIZED_LOSS),
    nonAccrual: text(attributes.SERVICING_NON_ACCRUAL).toLowerCase() === 'true',
    senior: seniorValue || null,
  };
}

export type PerformanceModel = ReturnType<typeof performanceModel>;

/** The tab as the assistant reads it. */
export function performanceTab(input: PerformanceModel & { spreadBps: number | null }): SurfaceTab {
  const { model, fees, rating, mark, loss, nonAccrual, senior, spreadBps } = input;
  return {
  ...PERFORMANCE_TAB,
  howToRead: 'Pro forma until the deal closes. bridge walks gross profit down to net profit to investors through fees and expenses. tranches show returns by debt tranche.',
  data: model ? {
    grossIrr: model.grossIrr,
    netIrr: model.netIrr,
    grossMoic: model.grossMoic,
    netMoic: model.netMoic,
    grossProfit: model.grossProfit,
    netProfit: model.netProfit,
    invested: model.invested,
    dpi: model.dpi,
    cashYield: model.cashYield,
    fees,
    rating,
    mark,
    loss,
    nonAccrual,
    senior,
    spreadBps,
    tranches: model.tranches.map((row) => ({
      name: row.name,
      position: row.position,
      coupon: row.coupon,
      profit: row.profit,
      irr: row.irr,
      moic: row.moic,
    })),
    bridge: model.bridge.map((row) => ({ label: row.label, amount: row.amount, irr: row.irr, moic: row.moic })),
  } : null,
};
}

/** Gross IRR less net IRR, in basis points: what fees, expenses and carry cost. */
export function grossToNetBps(model: PerformanceCase | null): number | null {
  return model?.grossIrr != null && model.netIrr != null ? Math.round((model.grossIrr - model.netIrr) * 10000) : null;
}
