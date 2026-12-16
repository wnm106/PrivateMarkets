/**
 * Where a record opens. The platform's record pages are /<route>/<id>, with the route of each
 * entity type as the host names it (packages/graphql/src/lib/domain-routes.ts); a surface may not
 * import that, so the routes this surface links to are listed here.
 */
const ROUTE: Record<string, string> = {
  COMPANY: 'companies', CONTACT: 'contacts', CONTACT_AFFILIATION: 'affiliations',
  ISSUER: 'issuers', SPONSOR: 'sponsors', INVESTOR: 'investors', LENDER: 'lenders', DEAL: 'deals', FUND: 'funds',
  FUNDRAISE: 'fundraises', RAISE_INVESTOR: 'raise-investors',
};

export function recordHref(domainCode: string, id: string): string {
  if (domainCode === 'FUND') return `/funds/${id}/overview`;
  return `/${ROUTE[domainCode] ?? `${domainCode.toLowerCase()}s`}/${id}`;
}

