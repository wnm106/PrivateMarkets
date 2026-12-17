/**
 * What each displayed value points back to: one attribute on one record. Right-click on a bound
 * value opens that record's sources for that attribute; right-click on a worked-out figure opens
 * how it is worked out. No React here, so the server's reader can share these files.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { ATTR, type CashFlowRow, type Holding, type HoldingField, type PositionRow, type SecurityBook, type Statement, type StatementField } from './data';

/** One attribute on one record. */
export interface BindTarget {
  entityId: string;
  entityName?: string;
  domainCode: string;
  code: string;
  name: string;
  /** Valid date to open, when the figure was read at a date other than the page's As Of. */
  asOfDate?: string;
}

export interface CashFlow { date: string; amount: number; label: string; sub?: string; bind?: BindTarget; dateBind?: BindTarget }

/** How a figure with no attribute of its own is worked out, and the records behind it. */
export interface Derivation {
  title: string;
  value?: string;
  /** One or two sentences: what is added, divided or solved, at which dates. */
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string; bind?: BindTarget; how?: () => Derivation }>;
  more?: number;
  /** Every dated amount an IRR is solved from, when the drill-down opens. */
  load?: (host: SurfaceHost) => Promise<CashFlow[]>;
}

type Security = NonNullable<SecurityBook['security']>;

/** An attribute of the security itself. */
export const onSecurity = (s: Pick<Security, 'id' | 'name'>, code: string, name: string): BindTarget => ({
  entityId: s.id, entityName: s.name, domainCode: 'SECURITY', code, name,
});

/** An attribute of one position, by the code the book read it from. Null when the book read none. */
export const onPosition = (p: Pick<PositionRow, 'id' | 'name' | 'fundName'>, code: string | null, name: string): BindTarget | null =>
  code ? { entityId: p.id, entityName: p.name, domainCode: 'POSITION', code, name: `${name}, ${p.fundName}` } : null;

export const onIssuer = (i: { id: string; name: string }, code: string, name: string): BindTarget => ({
  entityId: i.id, entityName: i.name, domainCode: 'ISSUER', code, name,
});

export const onFlow = (f: Pick<CashFlowRow, 'id' | 'name' | 'date'>, field: keyof typeof ATTR.cashFlow, name: string): BindTarget => ({
  entityId: f.id, entityName: f.name, domainCode: 'CASH_FLOW', code: ATTR.cashFlow[field], name: `${name}, ${f.date}`,
});

const STATEMENT_NAMES: Record<StatementField, string> = {
  periodEnd: 'Period end', received: 'Received', kind: 'Statement type', beginning: 'Beginning NAV', contributions: 'Contributions',
  distributions: 'Distributions', managementFees: 'Management fees', expenses: 'Fund expenses', income: 'Net investment income',
  realized: 'Realized gain', unrealized: 'Unrealized gain', carry: 'Carried interest', ending: 'Ending NAV', commitment: 'Commitment',
  unfunded: 'Unfunded', contributedItd: 'Contributed to date', distributedItd: 'Distributed to date', fundNav: 'Whole fund NAV',
  gpIrr: 'Net IRR (manager)', gpTvpi: 'Net TVPI (manager)',
};
export const statementName = (field: StatementField) => STATEMENT_NAMES[field];

/** One figure of one statement from the fund. */
export const onStatement = (s: Pick<Statement, 'id' | 'name' | 'periodEnd'>, field: StatementField): BindTarget => ({
  entityId: s.id, entityName: s.name, domainCode: 'FUND_INTEREST_STATEMENT', code: ATTR.statement[field], name: `${STATEMENT_NAMES[field]}, ${s.periodEnd}`,
});

const HOLDING_NAMES: Record<HoldingField, string> = {
  sector: 'Sector', geography: 'Geography', assetType: 'Asset type', fundFairValue: 'Fair value in the fund', fundCost: 'Cost in the fund',
  invested: 'Invested', status: 'Status', netLeverage: 'Net leverage',
};

/** One field of one underlying holding the fund reported. */
export const onHolding = (h: Pick<Holding, 'id' | 'name'>, field: HoldingField): BindTarget => ({
  entityId: h.id, entityName: h.name, domainCode: 'LOOK_THROUGH_HOLDING', code: ATTR.holding[field], name: `${HOLDING_NAMES[field]}, ${h.name}`,
});

/** Record pages in the app. */
export const recordPath = {
  // A security's own address may open this surface; view=record keeps the record page.
  security: (id: string) => `/securities/${id}?view=record`,
  surface: (id: string) => `/securities/${id}/surface`,
  fund: (id: string) => `/funds/${id}/overview`,
  issuer: (id: string) => `/issuers/${id}`,
  deal: (id: string) => `/deals/${id}`,
  tranche: (id: string) => `/tranches/${id}`,
  position: (id: string) => `/positions/${id}`,
  /** The position on its accounting book. */
  accounting: (fundId: string, positionId: string) => `/accounting?book=${fundId}&position=${positionId}`,
  flow: (id: string) => `/cash_flows/${id}`,
  statement: (id: string) => `/fund_interest_statements/${id}`,
  holding: (id: string) => `/look_through_holdings/${id}`,
  /** One collateral pool line of an asset-backed vehicle. */
  poolLine: (id: string) => `/abs_collateral_pools/${id}`,
};
