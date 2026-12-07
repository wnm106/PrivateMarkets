/**
 * Where a record opens. The platform's record pages are /<route>/<id>, with the route of each
 * entity type as the host names it (packages/graphql/src/lib/domain-routes.ts); a surface may not
 * import that, so the routes this surface links to are listed here.
 */
const ROUTE: Record<string, string> = {
  FUND: 'funds', POSITION: 'positions', DEAL: 'deals', SECURITY: 'securities', ISSUER: 'issuers',
  BANK_ACCOUNT: 'bank-accounts', BANK_TRANSACTION: 'bank-transactions', CAPITAL_ACTIVITY: 'capital-activity',
  CREDIT_FACILITY: 'credit-facilities', PAYMENT: 'payments', FUND_TRANSFER: 'fund-transfers', FUND_AFFILIATION: 'fund-affiliations',
  FACILITY_DRAW: 'facility-draws', BB_CERTIFICATE: 'borrowing-base-reports',
  DEAL_FUNDING_PLAN: 'funding-plans', EXPECTED_DRAW: 'expected-draws',
  CASH_FLOW: 'cash_flows', CASH_ADJUSTMENT: 'cash-adjustments', CASH_MATCH: 'cash-matches', CASH_MATCH_RULE: 'cash-match-rules',
};

export function recordHref(domainCode: string, id: string): string {
  if (domainCode === 'FUND') return `/funds/${id}/overview`;
  return `/${ROUTE[domainCode] ?? `${domainCode.toLowerCase()}s`}/${id}`;
}

/** The record type on the other end of a payment's link, by the kind the book gives it. */
export const SOURCE_DOMAIN: Record<string, string> = {
  FUNDING: 'DEAL_FUNDING_PLAN', DRAW: 'EXPECTED_DRAW', FACILITY_MOVE: 'FACILITY_DRAW', ACTIVITY: 'CAPITAL_ACTIVITY', TRANSFER: 'FUND_TRANSFER',
};
