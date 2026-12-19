/**
 * The deal page, read on the server for the assistant (docs/SURFACE_TABS.md).
 *
 * The page loads the allocation preview once and hands its tranches and grid to the tabs; each
 * tab then loads what it shows. This reader does the same with the same modules
 * (lib/deal-tabs): the preview, then each tab the deal's surface rules render, each run through
 * that tab's own loader and story, as the caller.
 *
 * The tabs' modules live with the page, in the web app, and have no React and no '@/' imports,
 * so packages/mcp-server/src/tools/surface-tools.ts imports this file and every caller of
 * read_surface (the chat route, the MCP server, the worker's morning brief) can read the deal page.
 */
import { createClient } from '@supabase/supabase-js';
import { registerReadableSurface } from '@tapestrai/graphql/src/lib/surface-reader';
import { queryRunnerFor } from '@tapestrai/graphql/src/lib/run-as-caller';
import type { DealDates, Run, SurfaceTab } from './deal-tabs/common';
import { ALLOCATION_TAB, allocationTab, loadAllocationControl, loadPreview, type Preview } from './deal-tabs/allocation';
import { loadSyndicate, SYNDICATE_TAB, syndicateBook, syndicateTab } from './deal-tabs/syndicate';
import { CLOSING_TAB, closingFigures, closingTab, loadClosing } from './deal-tabs/closing';
import { FUNDING_TAB, fundingTab, loadFunding } from './deal-tabs/funding';
import { grossToNetBps, loadPerformance, PERFORMANCE_TAB, performanceModel, performanceTab } from './deal-tabs/performance';
import { loadCovenantReadings, loadServicing, SERVICING_TAB, servicingTab, servicingView } from './deal-tabs/servicing';
import { CAP_STRUCTURE_TAB, capStructureTab, capStructureView, loadCapitalStructure } from './deal-tabs/capital-structure';
import { FINANCIALS_TAB, financialsTab, financialsView, loadFinancials } from './deal-tabs/financials';
import { COLLATERAL_TAB, collateralTab, collateralView, loadCollateral } from './deal-tabs/collateral';
import { BORROWING_BASE_TAB, borrowingBaseTab, borrowingBaseView, loadBorrowingBase } from './deal-tabs/borrowing-base';
import { COMPLIANCE_TAB, dealComplianceTab, loadComplianceScore } from './deal-tabs/compliance';
import { loadMemo, MEMO_TAB, memoTab, SECTIONS } from './deal-tabs/memo';
import { loadReBook, RE_PANEL_KEYS, RE_TAB_INFO, reTabs, reView, type ReTabKey } from './deal-tabs/re-credit';
import { isPeDeal, loadPeDeal, peDealTabs, PE_DEAL_TAB_INFO, PE_PANEL_KEYS, RETIRED_BALANCE_SHEET_KEY, RETIRED_CAP_TABLE_KEY, type PeDealTabKey, type PeInvestment } from './deal-tabs/private-equity';
import type { Loaded } from './deal-tabs/common';
import { loadNarrativeBook, NARRATIVE_TAB, narrativeTab } from './narrative-tab';
import { DEAL_PANE } from './deal-tabs/pane';
import type { ReBook } from './re-credit';

/**
 * The service-role client the GraphQL route gives its context (app/api/graphql/route.ts), so a
 * resolver that checks the caller and then reads with it (deal compliance scoring) answers here
 * as it does on the page. Null when the key is not configured.
 */
export function routeServiceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return url && key ? createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } }) : null;
}

/** The As Of date the tab works from: the user's, or today, as the page's date store defaults. */
const asOfOf = (dates: DealDates) => dates.asOfDate || new Date().toISOString().slice(0, 10);

interface TabRead {
  run: Run;
  dealId: string;
  dates: DealDates;
  preview: Preview;
  /** The saved allocation's compliance score, run once per read and shared by the tabs that show it. */
  score: () => ReturnType<typeof loadComplianceScore>;
  /** The deal's real estate book, loaded once per read and shared by the real estate tabs. */
  reBook: () => Promise<Loaded<ReBook>>;
  /** The deal's company cap table and plan, run once per read and shared by the private equity tabs. */
  peRun: () => Promise<Loaded<PeInvestment>>;
  /** The surface qualified the deal as private equity: its Capital structure uses the Equity lens and its ownership/waterfall blocks. */
  pe: boolean;
}

interface DealTabReader {
  info: { label: string; purpose: string };
  read: (input: TabRead) => Promise<SurfaceTab>;
}

const failed = (info: DealTabReader['info'], error: string): SurfaceTab => ({ ...info, data: { note: `This tab could not be read: ${error}` } });

/** Each deal tab that can be read here, by panel key. */
const READERS: Record<string, DealTabReader> = {
  memo: {
    info: MEMO_TAB,
    read: async ({ run, dealId, dates }) => {
      const loaded = await loadMemo(run, { dealId, ...dates });
      if (!('value' in loaded)) return failed(MEMO_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      // The first section, as the memo opens.
      return memoTab(loaded.value, SECTIONS[0][0]);
    },
  },
  capital: {
    info: ALLOCATION_TAB,
    read: async ({ run, dealId, preview, score }) => {
      const [scored, control] = await Promise.all([score(), loadAllocationControl(run, dealId)]);
      const funds = preview.rows.map((row) => ({ fundId: row.fundId, fundName: row.fundName, parentFundId: row.parentFundId, level: row.level }));
      // The saved allocation and current data. A certified allocation is shown on the page under its
      // certification; that is not read here, and the tab says so through certification: null.
      return allocationTab({ preview, holds: {}, board: 'value' in scored ? scored.value : null, funds, certification: null, pinned: false, control });
    },
  },
  syndicate: {
    info: SYNDICATE_TAB,
    read: async ({ run, dealId, dates, preview }) => {
      const loaded = await loadSyndicate(run, { dealId, ...dates });
      if (!('value' in loaded)) return failed(SYNDICATE_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      return syndicateTab(syndicateBook({ tranches: preview.tranches, rows: preview.rows, ...loaded.value }), loaded.value.status);
    },
  },
  funding: {
    info: FUNDING_TAB,
    read: async ({ run, dealId, dates, preview }) => {
      // The same funds the page reads: every fund in the allocation grid and its parent.
      const fundIds = preview.rows.flatMap((row) => [row.fundId, row.parentFundId ?? '']).filter(Boolean);
      const loaded = await loadFunding(run, { dealId, fundIds, ...dates });
      if (!('value' in loaded)) return failed(FUNDING_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      return fundingTab(loaded.value, preview.closeDate);
    },
  },
  closing: {
    info: CLOSING_TAB,
    read: async ({ run, dealId, dates, preview }) => {
      const loaded = await loadClosing(run, { dealId, ...dates });
      if (!('value' in loaded)) return failed(CLOSING_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      const figures = closingFigures({ conditions: loaded.value.conditions, flows: loaded.value.flows, closeDate: preview.closeDate, asOfDate: asOfOf(dates) });
      return closingTab({ ...loaded.value, closeDate: preview.closeDate, figures });
    },
  },
  performance: {
    info: PERFORMANCE_TAB,
    read: async ({ run, dealId, dates, preview }) => {
      const loaded = await loadPerformance(run, { dealId, tranches: preview.tranches, ...dates });
      if (!('value' in loaded)) return failed(PERFORMANCE_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      const model = performanceModel(loaded.value, {
        rows: preview.rows,
        debt: preview.tranches.filter((tranche) => !tranche.equityLinked),
        asOfDate: asOfOf(dates),
        closeDate: preview.closeDate,
        oid: preview.oid,
        stage: preview.stage,
      });
      return performanceTab({ ...model, spreadBps: grossToNetBps(model.model) });
    },
  },
  servicing: {
    info: SERVICING_TAB,
    read: async ({ run, dealId, dates, preview }) => {
      const [loaded, readings] = await Promise.all([
        loadServicing(run, { dealId, tranches: preview.tranches, ...dates }),
        loadCovenantReadings(run, { dealId, asOfDate: dates.asOfDate }),
      ]);
      if (!('value' in loaded)) return failed(SERVICING_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      const { terms, records, recorded, covenants, reports } = loaded.value;
      // Every tranche, as the tab opens.
      const view = servicingView({
        records, recorded, terms, tranches: preview.tranches, rows: preview.rows,
        closeDate: preview.closeDate, asOfDate: asOfOf(dates), stage: preview.stage, trancheId: 'ALL',
      });
      return servicingTab({ view, terms, covenants, readings, reports });
    },
  },
  capStructure: {
    info: CAP_STRUCTURE_TAB,
    read: async ({ run, dates, preview, pe, peRun }) => {
      // Both credit and private equity deals read the same shared capital-stack model. A private equity
      // deal also supplies the ownership/waterfall lens from the same run as its other tabs.
      const loaded = preview.borrowerId ? await loadCapitalStructure(run, { borrowerId: preview.borrowerId, ...dates }) : { value: null };
      if (loaded == null || !('value' in loaded)) return failed(CAP_STRUCTURE_TAB, loaded && 'error' in loaded ? loaded.error : 'cancelled');
      let peValue: PeInvestment | null = null;
      if (pe) {
        const peLoaded = await peRun();
        if ('value' in peLoaded) peValue = peLoaded.value;
      }
      // Drawn amounts at the default period, as the tab opens.
      const view = capStructureView(loaded.value, { basis: 'drawn', picked: null, asOfDate: asOfOf(dates), tranches: preview.tranches });
      return capStructureTab({ borrowerId: preview.borrowerId, borrowerName: preview.borrower, loading: false, loaded: loaded.value, basis: 'drawn', holds: {}, view, pe: peValue, lens: pe ? 'equity' : 'credit' });
    },
  },
  financials: {
    info: FINANCIALS_TAB,
    read: async ({ run, dates, preview }) => {
      const loaded = await loadFinancials(run, { borrowerId: preview.borrowerId, ...dates });
      if (loaded == null || !('value' in loaded)) return failed(FINANCIALS_TAB, loaded && 'error' in loaded ? loaded.error : 'cancelled');
      // Quarters and every section, as the tab opens; the data holds the underwritten case and the comparison too.
      const view = financialsView({ ...loaded.value, asOfDate: asOfOf(dates), grain: 'quarter', section: 'all', show: 'reported' });
      return financialsTab({ view, loading: false, borrowerName: preview.borrower, grain: 'quarter', layoutName: loaded.value.layoutName });
    },
  },
  collateral: {
    info: COLLATERAL_TAB,
    read: async ({ run, dealId, dates }) => {
      const loaded = await loadCollateral(run, { dealId, ...dates });
      if (loaded == null || !('value' in loaded)) return failed(COLLATERAL_TAB, loaded && 'error' in loaded ? loaded.error : 'cancelled');
      const { pool, noType } = loaded.value;
      return collateralTab({ loading: false, pool, noType, view: collateralView(pool), asOfDate: asOfOf(dates) });
    },
  },
  compliance: {
    info: COMPLIANCE_TAB,
    read: async ({ run, preview, score, dates }) => {
      // The saved allocation, scored as the board scores it. Nothing is staged or written.
      const loaded = await score();
      if (!('value' in loaded)) return failed(COMPLIANCE_TAB, 'error' in loaded ? loaded.error : 'cancelled');
      // The Compliance page's Results for the deal's funds, as the tab draws them.
      return dealComplianceTab(run, { board: loaded.value, fundIds: preview.rows.map((row) => row.fundId), ...dates });
    },
  },
  borrowingBase: {
    info: BORROWING_BASE_TAB,
    read: async ({ run, dealId, dates }) => {
      // Stored results only. The tab scores a deal with none at these dates; that is a write, so not here.
      const loaded = await loadBorrowingBase(run, { dealId, ...dates, stored: true });
      if (loaded == null || !('value' in loaded)) return failed(BORROWING_BASE_TAB, loaded && 'error' in loaded ? loaded.error : 'cancelled');
      const { rules, byRule } = loaded.value;
      const tab = borrowingBaseTab({ loading: false, view: borrowingBaseView(rules, byRule), rules, asOfDate: asOfOf(dates) });
      return byRule.size === 0 && rules.length > 0
        ? { ...tab, data: { ...tab.data, note: 'The deal has no borrowing base results scored at these dates. Opening the tab scores it.' } }
        : tab;
    },
  },
};

/** A real estate tab: the book once, then the tab's own story, as the page tells it. */
function realEstateReader(key: ReTabKey): DealTabReader {
  return {
    info: RE_TAB_INFO[key],
    read: async ({ dates, reBook }) => {
      const loaded = await reBook();
      if (!('value' in loaded)) return failed(RE_TAB_INFO[key], 'error' in loaded ? loaded.error : 'cancelled');
      const asOf = asOfOf(dates).slice(0, 10);
      // Property financials opens on the first property, against underwriting; its story covers every property.
      return reTabs(reView(loaded.value, asOf), asOf, [key])[key];
    },
  };
}
for (const key of RE_PANEL_KEYS) READERS[key] = realEstateReader(key);

/** A private equity tab: the company's run once, then the tab's story, as the page tells it. */
function privateEquityReader(key: PeDealTabKey): DealTabReader {
  return {
    info: PE_DEAL_TAB_INFO[key],
    read: async ({ peRun }) => {
      const loaded = await peRun();
      if (!('value' in loaded)) return failed(PE_DEAL_TAB_INFO[key], 'error' in loaded ? loaded.error : 'cancelled');
      return peDealTabs(loaded.value, [key])[key];
    },
  };
}
for (const key of PE_PANEL_KEYS) READERS[key] = privateEquityReader(key);

/** The deal's written reports: every narrative designed for deals, as the Narrative tab opens. */
READERS.narrative = {
  info: NARRATIVE_TAB,
  read: async ({ run, dealId, dates }) => {
    const loaded = await loadNarrativeBook(run, { entityId: dealId, domainCode: 'DEAL', asOfDate: asOfOf(dates) });
    if (!('value' in loaded)) return failed(NARRATIVE_TAB, 'error' in loaded ? loaded.error : 'cancelled');
    return narrativeTab(loaded.value);
  },
};

/** What every deal tab the page can show is, for read_surface's description. */
export const DEAL_TAB_INFO = Object.fromEntries(Object.entries(READERS).map(([key, reader]) => [key, reader.info]));

/**
 * Every deal tab in `open` (only those in `requested` when tabs were named), read through `run`:
 * the board's preview once, then each tab's own loader and story.
 */
export async function readDealTabs(
  run: Run,
  dealId: string,
  request: { open: ReadonlySet<string>; requested: ReadonlySet<string> | null } & DealDates,
): Promise<Record<string, SurfaceTab>> {
  const dates = { asOfDate: request.asOfDate, knowledgeDate: request.knowledgeDate };
  const preview = await loadPreview(run, { dealId, ...dates });
  if (!('value' in preview)) throw new Error('error' in preview ? preview.error : 'Could not preview the allocation');
  // The tabs the deal's surface rules render; only the ones asked for when tabs were named.
  // A private equity deal's Capital structure is the shared cap-stack view with the Equity lens; the retired
  // Cap table and Balance sheet panels are never read on their own (Balance sheet's story is on Waterfall).
  const pe = isPeDeal(request.open);
  const keys = [...request.open].filter((key) => key !== RETIRED_CAP_TABLE_KEY && key !== RETIRED_BALANCE_SHEET_KEY && (!request.requested || request.requested.has(key)));
  let scoring: ReturnType<typeof loadComplianceScore> | null = null;
  const score = () => (scoring ??= loadComplianceScore(run, { dealId, ...dates }));
  let booking: Promise<Loaded<ReBook>> | null = null;
  const reBook = () => (booking ??= loadReBook(run, { dealId, ...dates }));
  let peLoading: Promise<Loaded<PeInvestment>> | null = null;
  const peRun = () => (peLoading ??= loadPeDeal(run, { dealId, ...dates }));
  const tabs = await Promise.all(keys.map(async (key): Promise<[string, SurfaceTab]> => {
    const reader = READERS[key];
    if (!reader) return [key, { label: key, purpose: 'A deal tab not yet readable off the page.', data: { note: 'This tab is read on the deal page only, for now.' } }];
    return [key, await reader.read({ run, dealId, dates, preview: preview.value, score, reBook, peRun, pe })];
  }));
  return Object.fromEntries(tabs);
}

registerReadableSurface('DEAL_PIPELINE', {
  name: 'Deal page',
  tabs: DEAL_TAB_INFO,
  // The caller's own client, with the service role the GraphQL route also has.
  read: async (supabase, dealId, request) => readDealTabs(queryRunnerFor(supabase, routeServiceClient()), dealId, request),
  // What the Outlook pane shows for a deal: Allocation, Capital structure, IC memo, Compliance first.
  pane: DEAL_PANE,
});
