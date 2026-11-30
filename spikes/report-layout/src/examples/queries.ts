/**
 * The data each example template reads, as DataQuerySpecs: the same spec
 * narratives and dashboards store, run by public.report_grid from the subject
 * record (start: CONTEXT) along the relationship tree. Nothing here is SQL.
 *
 * Directions follow how the client links records: a position is the parent of
 * its fund (POSITION_FUND), so a fund reaches its positions UP; a position looks
 * its security and issuer DOWN.
 */
import type { DataQuerySpec } from '../../../../packages/graphql/src/lib/data-query-engine.ts';

const up = (relationshipCode: string, domainCode: string) => ({ direction: 'UP' as const, relationshipCode, domainCode });
const down = (relationshipCode: string, domainCode: string) => ({ direction: 'DOWN' as const, relationshipCode, domainCode });

const SEC = { alias: 'sec', direction: 'DOWN' as const, relationshipCode: 'POSITION_SECURITY', domainCode: 'SECURITY', label: 'Security' };
const ISS = { alias: 'iss', from: 'sec', direction: 'DOWN' as const, relationshipCode: 'SECURITY_ISSUER', domainCode: 'ISSUER', label: 'Issuer' };

// ---------------------------------------------------------------------------
// Investment Committee review deck: subject DEAL, one deck per deal
// ---------------------------------------------------------------------------

export const DEAL_ATTRS = [
  'DEAL_STAGE', 'DEAL_TYPE', 'DEAL_STRATEGY', 'DEAL_SECTOR', 'DEAL_DESCRIPTION', 'DEAL_TEAM', 'DEAL_IC_DATE', 'DEAL_TARGET_CLOSE_DATE',
  'DEAL_FACILITY_SIZE', 'DEAL_TARGET_HOLD', 'DEAL_ALLOCATED_AMOUNT', 'DEAL_PRICING_SUMMARY', 'DEAL_OID_PRICE', 'DEAL_MATURITY_DATE',
  'DEAL_EBITDA', 'DEAL_LEVERAGE_TOTAL', 'DEAL_LEVERAGE_SENIOR', 'DEAL_INTEREST_COVERAGE',
  'DEAL_GROSS_IRR', 'DEAL_NET_IRR', 'DEAL_GROSS_MOIC', 'DEAL_NET_MOIC', 'DEAL_ALL_IN_YIELD', 'DEAL_CASH_YIELD', 'DEAL_WAL_YEARS',
  'DEAL_WEIGHTED_SPREAD', 'DEAL_GROSS_TO_NET_SPREAD_BPS', 'DEAL_HOLD_YEARS', 'DEAL_MEMO_STATUS',
];

export const IC_DECK_QUERIES: DataQuerySpec[] = [
  { key: 'deal', start: 'CONTEXT', includeAnchor: true, path: [], select: ['entity_code', 'entity_name', ...DEAL_ATTRS] } as DataQuerySpec,
  { key: 'issuer', start: 'CONTEXT', path: [down('DEAL_ISSUER', 'ISSUER')], select: ['entity_name', 'ISSUER_LEGAL_NAME', 'SECTOR', 'MOODYS_INDUSTRY_CODE', 'COUNTRY_OF_DOMICILE'] },
  { key: 'sponsor', start: 'CONTEXT', path: [down('DEAL_SPONSOR', 'SPONSOR')], select: ['entity_name', 'SPONSOR_NAME', 'SPONSOR_TYPE'] },
  {
    key: 'tranches', start: 'CONTEXT', path: [up('TRANCHE_DEAL', 'DEAL_TRANCHE')],
    select: ['entity_name', 'TRANCHE_RANK', 'TRANCHE_SENIORITY', 'TRANCHE_SIZE', 'TRANCHE_HOLD_AMOUNT', 'TRANCHE_HOLD_PCT', 'TRANCHE_PRICING', 'TRANCHE_CASH_COUPON', 'TRANCHE_CALL_PROTECTION', 'TRANCHE_IS_UNFUNDED', 'TRANCHE_MODEL_IRR'],
    orderBy: [{ field: 'TRANCHE_RANK', dir: 'asc' }],
  },
  { key: 'memo', start: 'CONTEXT', path: [up('MEMO_POINT_DEAL', 'DEAL_MEMO_POINT')], select: ['MEMO_POINT_KIND', 'MEMO_POINT_ORDER', 'MEMO_POINT_TITLE', 'MEMO_POINT_BODY'], orderBy: [{ field: 'MEMO_POINT_ORDER', dir: 'asc' }] },
  { key: 'covenants', start: 'CONTEXT', path: [up('COVENANT_DEAL', 'DEAL_COVENANT')], select: ['entity_name', 'COVENANT_METRIC', 'COVENANT_DIRECTION', 'COVENANT_UNIT', 'COVENANT_LEVEL', 'COVENANT_CURRENT', 'COVENANT_FIRST_TEST'] },
  { key: 'approvals', start: 'CONTEXT', path: [up('APPROVAL_DEAL', 'IC_APPROVAL')], select: ['APPROVAL_MEMBER', 'APPROVAL_ROLE', 'APPROVAL_DECISION', 'APPROVAL_DATE', 'APPROVAL_ORDER'], orderBy: [{ field: 'APPROVAL_ORDER', dir: 'asc' }] },
  { key: 'openItems', start: 'CONTEXT', path: [up('OPEN_ITEM_DEAL', 'DEAL_OPEN_ITEM')], select: ['OPEN_ITEM_TITLE', 'OPEN_ITEM_STATUS', 'OPEN_ITEM_ORDER'], orderBy: [{ field: 'OPEN_ITEM_ORDER', dir: 'asc' }] },
  {
    key: 'funding', start: 'CONTEXT', path: [up('FUNDING_DEAL', 'DEAL_FUNDING_PLAN')],
    lookups: [{ alias: 'fund', direction: 'DOWN', relationshipCode: 'FUNDING_FUND', domainCode: 'FUND', label: 'Fund' }],
    select: ['fund.entity_name', 'FUNDING_CASH_AMOUNT', 'FUNDING_LINE_AMOUNT', 'FUNDING_CALL_AMOUNT', 'FUNDING_STATUS'],
  },
  {
    // Two levels down the tree: the deal's borrower, then the borrower's financial statements.
    key: 'financials', start: 'CONTEXT', path: [down('DEAL_ISSUER', 'ISSUER'), up('STATEMENT_ISSUER', 'STATEMENT_PERIOD')],
    select: ['STATEMENT_END', 'STATEMENT_REVENUE', 'STATEMENT_COGS', 'STATEMENT_SM', 'STATEMENT_RD', 'STATEMENT_GA', 'STATEMENT_DEBT', 'STATEMENT_CASH', 'STATEMENT_INTEREST', 'STATEMENT_COV_NET_LEVERAGE', 'STATEMENT_COV_INTEREST_COVERAGE'],
    orderBy: [{ field: 'STATEMENT_END', dir: 'asc' }],
  },
];

// ---------------------------------------------------------------------------
// Fund positions report: subject FUND
// ---------------------------------------------------------------------------

export const POSITION_QUERIES: DataQuerySpec[] = [
  { key: 'fund', start: 'CONTEXT', includeAnchor: true, path: [], select: ['entity_code', 'entity_name', 'NAV', 'FUND_TYPE', 'FUND_STRATEGY', 'FUND_VINTAGE', 'NAV_CURRENCY'] } as DataQuerySpec,
  { key: 'statement', start: 'CONTEXT', path: [up('STATEMENT_FUND', 'NAV_STATEMENT')], select: ['STATEMENT_PERIOD_END', 'NAV_BS_NET_ASSETS', 'NAV_BS_INVESTMENTS'] },
  {
    key: 'positions', start: 'CONTEXT', path: [up('POSITION_FUND', 'POSITION')], lookups: [SEC, ISS],
    select: [
      'entity_code', 'entity_name', 'FUNDED_PAR_AMOUNT', 'COST_BASIS', 'MARKET_VALUE', 'FAIR_MARKET_PRICE', 'POSITION_COUPON', 'UNFUNDED_COMMITMENT_AMOUNT',
      'sec.entity_id', 'sec.entity_name', 'sec.LIEN_PRIORITY', 'sec.SPREAD_BPS', 'sec.COUPON_RATE', 'sec.IS_FIXED_RATE', 'sec.MATURITY_DATE', 'sec.INSTRUMENT_TYPE',
      'iss.entity_id', 'iss.entity_name', 'iss.MOODYS_INDUSTRY_CODE', 'iss.SECTOR',
    ],
    orderBy: [{ field: 'iss.entity_name', dir: 'asc' }],
  },
];

// ---------------------------------------------------------------------------
// Fund investor report: subject FUND
// ---------------------------------------------------------------------------

export const NAV_LINES = [
  'STATEMENT_PERIOD_END', 'STATEMENT_PERIOD_LABEL',
  'NAV_BS_INVESTMENTS', 'NAV_BS_CASH', 'NAV_BS_RECEIVABLE', 'NAV_BS_TOTAL_ASSETS', 'NAV_BS_FACILITY', 'NAV_BS_ACCRUED_FEE', 'NAV_BS_ACCRUED_EXPENSES', 'NAV_BS_TOTAL_LIABILITIES', 'NAV_BS_NET_ASSETS',
  'NAV_OP_CASH_INTEREST', 'NAV_OP_PIK', 'NAV_OP_FEE_INCOME', 'NAV_OP_TOTAL_INCOME', 'NAV_OP_MGMT_FEE', 'NAV_OP_FACILITY_INTEREST', 'NAV_OP_PROFESSIONAL', 'NAV_OP_OTHER', 'NAV_OP_TOTAL_EXPENSES',
  'NAV_OP_NET_INVESTMENT_INCOME', 'NAV_OP_REALIZED', 'NAV_OP_UNREALIZED', 'NAV_OP_NET_INCREASE',
  'NAV_CH_BEGINNING', 'NAV_CH_CONTRIBUTIONS', 'NAV_CH_DISTRIBUTIONS', 'NAV_CH_NET_INVESTMENT_INCOME', 'NAV_CH_REALIZED', 'NAV_CH_UNREALIZED', 'NAV_CH_ENDING',
];

export const INVESTOR_QUERIES: DataQuerySpec[] = [
  {
    key: 'fund', start: 'CONTEXT', includeAnchor: true, path: [],
    select: ['entity_code', 'entity_name', 'NAV', 'FUND_TYPE', 'FUND_STRATEGY', 'FUND_VINTAGE', 'FUND_STRUCTURE', 'FUND_MGMT_FEE_PCT', 'FUND_CARRY_PCT', 'FUND_HURDLE_PCT', 'FUND_TOTAL_COMMITMENTS', 'FUND_CREDIT_LINE_HEADROOM', 'FUND_CASH_BALANCE', 'FUND_NET_IRR', 'FUND_GROSS_IRR'],
  } as DataQuerySpec,
  { key: 'statement', start: 'CONTEXT', path: [up('STATEMENT_FUND', 'NAV_STATEMENT')], select: NAV_LINES, orderBy: [{ field: 'STATEMENT_PERIOD_END', dir: 'desc' }], limit: 1 },
  {
    key: 'commitments', start: 'CONTEXT', path: [up('COMMITMENT_FUND', 'INVESTOR_COMMITMENT')],
    lookups: [{ alias: 'inv', direction: 'DOWN', relationshipCode: 'COMMITMENT_INVESTOR', domainCode: 'INVESTOR', label: 'Investor' }],
    select: ['inv.entity_id', 'inv.entity_name', 'inv.INVESTOR_TYPE', 'COMMITMENT_AMOUNT', 'COMMITMENT_DATE', 'COMMITMENT_STATUS'],
    orderBy: [{ field: 'COMMITMENT_AMOUNT', dir: 'desc' }],
  },
  {
    key: 'capitalAccounts', start: 'CONTEXT', path: [up('CAPACCT_FUND', 'CAPITAL_ACCOUNT')],
    lookups: [{ alias: 'inv', direction: 'DOWN', relationshipCode: 'CAPACCT_INVESTOR', domainCode: 'INVESTOR', label: 'Investor' }],
    select: ['inv.entity_id', 'inv.entity_name', 'CAPACCT_PERIOD_END', 'CAPACCT_COMMITMENT', 'CAPACCT_OPENING', 'CAPACCT_CONTRIBUTIONS', 'CAPACCT_DISTRIBUTIONS', 'CAPACCT_PNL', 'CAPACCT_MGMT_FEE', 'CAPACCT_CARRY', 'CAPACCT_CLOSING', 'CAPACCT_UNFUNDED', 'CAPACCT_OWNERSHIP_PCT'],
    orderBy: [{ field: 'CAPACCT_PERIOD_END', dir: 'desc' }],
  },
  { key: 'activity', start: 'CONTEXT', path: [up('ACTIVITY_FUND', 'CAPITAL_ACTIVITY')], select: ['ACTIVITY_KIND', 'ACTIVITY_DATE', 'ACTIVITY_AMOUNT', 'ACTIVITY_STATUS', 'ACTIVITY_NOTICE'], orderBy: [{ field: 'ACTIVITY_DATE', dir: 'asc' }] },
  {
    key: 'holdings', start: 'CONTEXT', path: [up('POSITION_FUND', 'POSITION')], lookups: [SEC, ISS],
    select: ['entity_name', 'MARKET_VALUE', 'FUNDED_PAR_AMOUNT', 'COST_BASIS', 'iss.entity_id', 'iss.entity_name', 'iss.SECTOR', 'iss.MOODYS_INDUSTRY_CODE', 'sec.SPREAD_BPS', 'sec.LIEN_PRIORITY'],
    orderBy: [{ field: 'MARKET_VALUE', dir: 'desc' }],
  },
];
