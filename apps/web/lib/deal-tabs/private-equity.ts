/**
 * The private equity-only tabs on the deal page (Exit, Waterfall, Equity cashflows):
 * the company's story, with their query, load and story shared by the tabs
 * (components/allocation/PrivateEquityDeal.tsx) and the assistant's surface reader
 * (lib/deal-surface-reader.ts). Capital structure is the shared cap-stack view in
 * DealCapitalStructure, with its Equity lens and ownership/waterfall blocks from this run.
 * Waterfall carries each class at book against what the waterfall pays it now, then cash down
 * the stack at each planned event.
 * Server-safe: no React and no '@/' imports. The figures are worked out by peInvestment
 * (packages/graphql/src/lib/private-equity); the story is built by the same builder the class's
 * own page uses (surfaces/security/src/lib/pe-publish.ts).
 */
import type { PeInputs, PeInvestment } from '../../../../surfaces/security/src/lib/pe';
import { PE_TAB_INFO as SURFACE_TAB_INFO, peTabData, type PeTabKey } from '../../../../surfaces/security/src/lib/pe-publish';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

export type { PeInputs, PeInvestment };

/**
 * Which deals show these tabs is decided by the DEAL_PIPELINE surface (the PRIVATE_EQUITY experience,
 * DEAL_STRATEGY = PRIVATE_EQUITY), not here: the page passes the keys that qualified.
 */
export const PE_DEAL_TAB_INFO = {
  pe_exit: { label: 'Exit', purpose: SURFACE_TAB_INFO.exit.purpose, howToRead: SURFACE_TAB_INFO.exit.howToRead },
  pe_waterfall: { label: 'Waterfall', purpose: SURFACE_TAB_INFO.waterfall.purpose, howToRead: SURFACE_TAB_INFO.waterfall.howToRead },
  pe_flows: { label: 'Equity cashflows', purpose: SURFACE_TAB_INFO.equityflows.purpose, howToRead: SURFACE_TAB_INFO.equityflows.howToRead },
} as const;

/** Which story each deal tab tells. */
const STORY: Record<keyof typeof PE_DEAL_TAB_INFO, PeTabKey> = { pe_exit: 'exit', pe_waterfall: 'waterfall', pe_flows: 'equityflows' };

export type PeDealTabKey = keyof typeof PE_DEAL_TAB_INFO;
export const PE_PANEL_KEYS = Object.keys(PE_DEAL_TAB_INFO) as PeDealTabKey[];

/**
 * On a private equity deal the Capital structure tab (capStructure) is the shared cap-stack view from
 * DealCapitalStructure, the same model and layout as a credit deal, with the equity lens as its
 * default and the ownership/waterfall blocks from this run. The surface still names the old Cap table
 * panel (pe_captable) where its row is kept; the page reads it only as a sign of the PE experience.
 */
/** The retired Cap table tab's panel key: an old link to it opens Capital structure. */
export const RETIRED_CAP_TABLE_KEY = 'pe_captable';

/** The retired Balance sheet tab's panel key: its classes-at-book story is on Waterfall now, so an old link opens that. */
export const RETIRED_BALANCE_SHEET_KEY = 'pe_balance';

/** Whether the surface qualified the deal for the private equity tabs, from the panel keys it renders. */
export function isPeDeal(panelKeys: Iterable<string | null | undefined>): boolean {
  for (const key of panelKeys) {
    if (key && (key === RETIRED_CAP_TABLE_KEY || key === RETIRED_BALANCE_SHEET_KEY || (PE_PANEL_KEYS as readonly string[]).includes(key))) return true;
  }
  return false;
}

export const PE_DEAL_QUERY = `
  query PeDeal($dealId: ID, $asOfDate: Date, $knowledgeDate: DateTime, $scenario: JSON) {
    peInvestment(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, scenario: $scenario)
  }
`;

/** Exit inputs from the page address (`pe`), as the Exit tab keeps them; null when none or unreadable. */
export function peInputsFrom(param: string | null | undefined): Partial<PeInputs> | null {
  if (!param) return null;
  try {
    const parsed = JSON.parse(param) as Partial<PeInputs>;
    return parsed && typeof parsed === 'object' && Object.keys(parsed).length ? parsed : null;
  } catch {
    return null;
  }
}

/** The deal's company: its cap table and plan at the user's dates, with any exit inputs typed on the Exit tab, as one run. */
export async function loadPeDeal(run: Run, input: { dealId: string; inputs?: Partial<PeInputs> | null } & DealDates): Promise<Loaded<PeInvestment>> {
  const result = await run<{ peInvestment: PeInvestment }>(PE_DEAL_QUERY, { dealId: input.dealId, asOfDate: input.asOfDate || null, knowledgeDate: input.knowledgeDate || null, scenario: input.inputs ?? null });
  return outcome(result, () => result.data!.peInvestment);
}

/** Every private equity tab in `shown`, with its label, purpose and story; data: null until the run is in. */
export function peDealTabs(pe: PeInvestment | null, shown: readonly PeDealTabKey[] = PE_PANEL_KEYS): Record<string, SurfaceTab> {
  return Object.fromEntries(shown.map((key) => [key, { ...PE_DEAL_TAB_INFO[key], data: peTabData(STORY[key], pe) }]));
}
