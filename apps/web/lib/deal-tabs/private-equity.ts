/**
 * The private equity tabs on the deal page (Cap table and Equity cashflows): their query, load and
 * story, shared by the tabs (components/allocation/PrivateEquityDeal.tsx) and the assistant's
 * surface reader (lib/deal-surface-reader.ts). Server-safe: no React and no '@/' imports. The
 * figures are worked out by peInvestment (packages/graphql/src/lib/private-equity); the story is
 * the one the security surface's Cap table and Equity cashflows tabs tell (surfaces/security/src/lib/pe-publish.ts).
 */
import type { PeInvestment } from '../../../../surfaces/security/src/lib/pe';
import { PE_TAB_INFO as SURFACE_TAB_INFO, peTabData } from '../../../../surfaces/security/src/lib/pe-publish';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

export type { PeInvestment };

/**
 * Which deals show these tabs is decided by the DEAL_PIPELINE surface (the PRIVATE_EQUITY experience,
 * DEAL_STRATEGY = PRIVATE_EQUITY), not here: the page passes the keys that qualified.
 */
export const PE_DEAL_TAB_INFO = {
  pe_captable: { label: 'Cap table', purpose: SURFACE_TAB_INFO.captable.purpose, howToRead: SURFACE_TAB_INFO.captable.howToRead },
  pe_flows: { label: 'Equity cashflows', purpose: `${SURFACE_TAB_INFO.equityflows.purpose} The exit and its sensitivity are on the class's own page (Exit tab).`, howToRead: SURFACE_TAB_INFO.equityflows.howToRead },
} as const;

export type PeDealTabKey = keyof typeof PE_DEAL_TAB_INFO;
export const PE_PANEL_KEYS = Object.keys(PE_DEAL_TAB_INFO) as PeDealTabKey[];

export const PE_DEAL_QUERY = `
  query PeDeal($dealId: ID, $asOfDate: Date, $knowledgeDate: DateTime) {
    peInvestment(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;

/** The deal's company: its cap table and plan at the user's dates, as one run. */
export async function loadPeDeal(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<PeInvestment>> {
  const result = await run<{ peInvestment: PeInvestment }>(PE_DEAL_QUERY, { dealId: input.dealId, asOfDate: input.asOfDate || null, knowledgeDate: input.knowledgeDate || null });
  return outcome(result, () => result.data!.peInvestment);
}

/** Every private equity tab in `shown`, with its label, purpose and story; data: null until the run is in. */
export function peDealTabs(pe: PeInvestment | null, shown: readonly PeDealTabKey[] = PE_PANEL_KEYS): Record<string, SurfaceTab> {
  return Object.fromEntries(shown.map((key) => [key, { ...PE_DEAL_TAB_INFO[key], data: peTabData(key === 'pe_captable' ? 'captable' : 'equityflows', pe) }]));
}
