import type { SupabaseClient } from '@supabase/supabase-js';
import { surfaceResolvers } from '../resolvers/surface';
import { loadFundSurface } from './fund-surface';
import { callerContext, queryRunnerFor, type RunQuery } from './run-as-caller';
import { FUND_PANE, FUND_TAB_INFO, fundTabs, type SurfaceTab } from './fund-surface-tabs';
import { paneTabs, type PaneSummary, type PaneTab } from './pane-summary';
import { FACILITY_TAB_INFO, POSITION_TAB_INFO } from './accounting/position-tabs';
import { coversBook, coversFacility, coversPosition, readAccountingFacilityTabs, readAccountingPositionTabs, readAccountingSetupTabs, readAccountingTabs } from './accounting/read';
import { SETUP_TAB_INFO } from './accounting/setup-tabs';
import { ACCOUNTING_TAB_INFO } from './accounting/tabs';
import { readAccountingWorkflowTabs } from './accounting/workflow-store';
import { ALL_WORKFLOW_TAB_INFO } from './accounting/workflow-tabs';
import { readAccountingJournalTabs } from './accounting/journal-store';
import { JOURNAL_TAB_INFO } from './accounting/journal-desk';
import { readNoticeDeskTabs } from './accounting/notice-store';
import { NOTICE_DESK_TAB_INFO } from './accounting/notice-desk';
import { COMPLIANCE_TAB_INFO, coversCompliance, ENTITY_COMPLIANCE_PANE, ENTITY_COMPLIANCE_TAB_INFO, readComplianceTabs, readEntityComplianceTab } from './compliance-tabs';
import { coversOnboarding, readOnboardingViews } from './onboarding/store';
import { ONBOARDING_TAB_INFO, onboardingTabs } from './onboarding/tabs';
import { DOCUMENTS_TAB_INFO, coversDocuments, readDocumentsTabs } from './documents-tabs';
import { ANALYSIS_TAB_INFO, coversAnalysis, readAnalysisTabs } from './document-analysis-tabs';
import { countEdges } from '../resolvers/entity-resolution';
import { loadEntityTypeGraph, loadDataFabric } from './data-fabric';
import { DATA_FABRIC_TAB_INFO, RECORD_GRAPH_TAB_INFO, dataFabricTabs, recordGraphTab } from './data-fabric-model';

/**
 * A surface's tabs for a record the user may not have open.
 *
 * The surface rules pick the surface and which of its tabs the record gets, the
 * same rules the page reads. The tabs are built by the surface's own tab builder,
 * the one its page publishes as the screen data, so the assistant reads the same
 * story whether or not the page is open. See docs/SURFACE_TABS.md.
 */

interface ReadDates {
  asOfDate?: string | null;
  knowledgeDate?: string | null;
}

export interface SurfaceReadRequest extends ReadDates {
  /** The panel keys the surface rules render for the record. */
  open: ReadonlySet<string>;
  /** The tab keys asked for, or null for every tab's headline. A tab whose load is heavy is read only when asked for. */
  requested: ReadonlySet<string> | null;
  /** Runs a GraphQL query in-process as the caller, for a reader that loads what its page's queries load. */
  run: RunQuery;
}

/** Builds every tab of one surface for one record. */
export type SurfaceTabReader = (supabase: SupabaseClient, entityId: string, request: SurfaceReadRequest) => Promise<Record<string, SurfaceTab>>;

export interface ReadableSurface {
  /** What the surface is, as the assistant should call it. */
  name: string;
  /** Every tab the surface can have, for the tool's description. */
  tabs: Record<string, Omit<SurfaceTab, 'data'>>;
  read: SurfaceTabReader;
  /**
   * For a surface no surface rule opens a record on (a standalone surface such as /s/ocio): whether
   * it shows this record. read_surface lists such a surface under alsoOn and reads it when asked
   * for by `surface`. Keep it cheap: it runs for every read.
   */
  covers?: (supabase: SupabaseClient, entityId: string, run: RunQuery) => Promise<boolean>;
  /**
   * What the Outlook pane shows for a record on this surface (pane-summary.ts): the fields of each
   * tab that matters, with the tabs in the order the pane shows them. A tab left out shows its
   * first figures after the declared ones. It does not change what the assistant reads.
   */
  pane?: PaneSummary;
}

/**
 * The surfaces whose tabs can be built on the server, by surface code: the code in
 * surface_definitions, or a mounted surface's manifest code. A mounted surface lives outside
 * this package and registers itself with registerReadableSurface.
 */
const READABLE: Record<string, ReadableSurface> = {
  FUND_SURFACE: {
    name: 'Fund surface',
    tabs: FUND_TAB_INFO,
    read: async (supabase, entityId, { open, asOfDate, knowledgeDate }) =>
      fundTabs(await loadFundSurface(supabase, entityId, asOfDate, knowledgeDate), open),
    // NAV, returns and liquidity, then the Compliance tab added below, then the rest.
    pane: {
      nav: FUND_PANE.nav, returns: FUND_PANE.returns, liquidity: FUND_PANE.liquidity, compliance: ENTITY_COMPLIANCE_PANE,
      pacing: FUND_PANE.pacing, activity: FUND_PANE.activity, review: FUND_PANE.review, investors: FUND_PANE.investors, exposure: FUND_PANE.exposure,
    },
  },
  // The Accounting page (/accounting): a book's ledger. Standalone: it shows a fund the client accounts for.
  ACCOUNTING: {
    name: 'Accounting',
    tabs: ACCOUNTING_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate }) => readAccountingTabs(supabase, entityId, asOfDate, knowledgeDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversBook(supabase, entityId),
  },
  // The same page with a position chosen under its book: its P&L build, accrual terms, activity and lots.
  ACCOUNTING_POSITION: {
    name: 'Accounting: position',
    tabs: POSITION_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate }) => readAccountingPositionTabs(supabase, entityId, asOfDate, knowledgeDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversPosition(supabase, entityId),
  },
  // The same page with a facility (a security) chosen: its accruals, interest contracts and balances across holders.
  ACCOUNTING_FACILITY: {
    name: 'Accounting: facility',
    tabs: FACILITY_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate }) => readAccountingFacilityTabs(supabase, entityId, asOfDate, knowledgeDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversFacility(supabase, entityId),
  },
  // The same page with Setup chosen: the chart of accounts, posting rules and policies a book's client runs on. Read with the book's id.
  ACCOUNTING_SETUP: {
    name: 'Accounting: setup',
    tabs: SETUP_TAB_INFO,
    read: async (supabase) => readAccountingSetupTabs(supabase) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversBook(supabase, entityId),
  },
  // The same page with Workflows chosen: Inbox, Global activity, Contract roll, Cross transfer, Restructuring and
  // History, every tab from its one builder. Read with a book's id; the choices are the client's.
  ACCOUNTING_WORKFLOWS: {
    name: 'Accounting: workflows',
    tabs: ALL_WORKFLOW_TAB_INFO,
    read: async (supabase, _entityId, { asOfDate }) => readAccountingWorkflowTabs(supabase, asOfDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversBook(supabase, entityId),
  },
  // The same page with Journals chosen: Inbox, New journal, Adjust a position, Upload, Recurring and History, every tab
  // from its one builder (journal-desk.ts). Read with a book's id; the desk spans every book the caller reads.
  ACCOUNTING_JOURNALS: {
    name: 'Accounting: journals',
    tabs: JOURNAL_TAB_INFO,
    read: async (supabase, _entityId, { asOfDate, knowledgeDate }) => readAccountingJournalTabs(supabase, asOfDate, knowledgeDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversBook(supabase, entityId),
  },
  // The same page with Agent notices chosen: Queue, Add notices and Closed, every tab from its one builder (notice-desk.ts).
  // Read with a book's id; the queue spans every notice the caller can see. See docs/AGENT_NOTICES.md.
  ACCOUNTING_NOTICES: {
    name: 'Accounting: agent notices',
    tabs: NOTICE_DESK_TAB_INFO,
    read: async (supabase, _entityId, { asOfDate, knowledgeDate }) => readNoticeDeskTabs(supabase, asOfDate, knowledgeDate) as unknown as Record<string, SurfaceTab>,
    covers: (supabase, entityId) => coversBook(supabase, entityId),
  },
  // The New records page (/onboarding): New security, New deal, New fund, New investor and Unfinished, each tab from its one builder.
  // Standalone: it covers a record that could be picked in a flow (an issuer, a fund, an investor); the catalog is its client's.
  ONBOARDING: {
    name: 'New records',
    tabs: ONBOARDING_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate }) => {
      const { views, unfinished } = await readOnboardingViews(supabase, entityId, { asOf: asOfDate, known: knowledgeDate });
      return onboardingTabs(views, unfinished) as unknown as Record<string, SurfaceTab>;
    },
    covers: (supabase, entityId) => coversOnboarding(supabase, entityId),
  },
  // The Compliance page (/compliance): Results and Rules. Standalone: it shows a record with a target of its own on a rule.
  COMPLIANCE: {
    name: 'Compliance',
    tabs: COMPLIANCE_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate, run }) => readComplianceTabs(supabase, entityId, run, asOfDate, knowledgeDate),
    covers: (supabase, entityId) => coversCompliance(supabase, entityId),
  },
  // The Documents page (/documents): Library (the stored documents by type, record, date or name) and Ask (questions asked
  // across them). Standalone: it covers a record with a document linked to it, read as the page shows it with that record chosen.
  DOCUMENTS: {
    name: 'Documents',
    tabs: DOCUMENTS_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate, run, requested }) => readDocumentsTabs(run, entityId, { asOfDate, knowledgeDate }, { supabase, requested }),
    covers: (_supabase, entityId, run) => coversDocuments(run, entityId),
  },
  // A document's page (/documents/:id) with its analysis tabs: Scorecard, Terms and Versions (docs/DOCUMENT_ANALYSIS.md).
  // Standalone: it covers a record with an analyzed document linked to it, read for the newest such document.
  DOCUMENT_ANALYSIS: {
    name: 'Document analysis',
    tabs: ANALYSIS_TAB_INFO,
    read: async (supabase, entityId, { asOfDate, knowledgeDate, run, requested }) => readAnalysisTabs(supabase, run, entityId, { asOfDate, knowledgeDate }, requested),
    covers: (supabase, entityId, run) => coversAnalysis(supabase, run, entityId),
  },
  // The Data Fabric page under Tools > Domains (/data-fabric) and the Data Fabric tab on a record: the entity model's
  // types, relationships, sources and dates as a graph and as tables, and the record's own links. Standalone: it covers any record that has a link.
  DATA_FABRIC: {
    name: 'Data Fabric',
    tabs: { recordGraph: RECORD_GRAPH_TAB_INFO, ...DATA_FABRIC_TAB_INFO },
    // The record's own graph (its Data Fabric tab), then the client's entity types and tables (the Data Fabric page).
    read: async (supabase, entityId, { asOfDate, knowledgeDate }) => {
      const [record, types] = await Promise.all([
        loadDataFabric(supabase, { asOfDate, knowledgeDate, focusEntityId: entityId }),
        loadEntityTypeGraph(supabase, { asOfDate, knowledgeDate }),
      ]);
      return { recordGraph: recordGraphTab(record, record.asOfDate), ...dataFabricTabs(types, types.asOfDate) };
    },
    covers: async (supabase, entityId) => (await countEdges(supabase, entityId).catch(() => 0)) > 0,
  },
};

export function registerReadableSurface(code: string, surface: ReadableSurface): void {
  READABLE[code] = surface;
}

/** A tab a module outside this package adds to a surface, built by that tab's own builder. */
export interface AddedSurfaceTab {
  info: Omit<SurfaceTab, 'data'>;
  read: (supabase: SupabaseClient, entityId: string, request: SurfaceReadRequest) => Promise<SurfaceTab>;
}

const ADDED: Record<string, Record<string, AddedSurfaceTab>> = {};

/**
 * Adds a tab to a surface whose other tabs are built elsewhere: the Narrative tab, say, which the
 * web app builds for any record type. The tab is read when the surface rules open it for the
 * record, and only when every tab or this one is asked for; otherwise it is listed unread.
 */
export function registerSurfaceTab(code: string, key: string, tab: AddedSurfaceTab): void {
  ADDED[code] = { ...ADDED[code], [key]: tab };
}

// The fund page's Compliance tab: the Compliance page's Results for the fund and the funds under it,
// with the builder the panel (components/compliance/EntityCompliance.tsx) publishes.
registerSurfaceTab('FUND_SURFACE', 'compliance', {
  info: ENTITY_COMPLIANCE_TAB_INFO,
  read: (_supabase, entityId, { asOfDate, knowledgeDate, run }) => readEntityComplianceTab(run, {
    domainCode: 'FUND', entityIds: [entityId], includeDescendants: true, entityId, asOfDate, knowledgeDate,
  }),
});

/** A surface with the tabs added to it. */
export function withAddedTabs(code: string, surface: ReadableSurface): ReadableSurface {
  const added = ADDED[code];
  if (!added) return surface;
  return {
    ...surface,
    tabs: { ...surface.tabs, ...Object.fromEntries(Object.entries(added).map(([key, tab]) => [key, tab.info])) },
    read: async (supabase, entityId, request) => {
      const extra = Object.entries(added).filter(([key]) => request.open.has(key));
      const [base, ...more] = await Promise.all([
        surface.read(supabase, entityId, request),
        ...extra.map(async ([key, tab]): Promise<[string, SurfaceTab]> => [
          key,
          !request.requested || request.requested.has(key) ? await tab.read(supabase, entityId, request) : { ...tab.info, data: null },
        ]),
      ]);
      return { ...base, ...Object.fromEntries(more) };
    },
  };
}

/** Every readable surface, with the tabs added to it, by code. */
function readableSurfaces(): Record<string, ReadableSurface> {
  return Object.fromEntries(Object.entries(READABLE).map(([code, surface]) => [code, withAddedTabs(code, surface)]));
}

/** One line per readable surface and its tabs, for the tool description. */
export function readableSurfaceIndex(): string {
  return Object.values(readableSurfaces())
    .map((surface) => `${surface.name}: ${Object.entries(surface.tabs).map(([key, tab]) => `${key} (${tab.label}): ${tab.purpose}`).join(' ')}`)
    .join('\n');
}

export interface SurfaceRead {
  found: boolean;
  surface?: string;
  subject?: string;
  note?: string;
  /** Every tab the record gets: key, label and purpose. */
  available?: Array<{ key: string; label: string; purpose: string }>;
  /** The tabs read, with their data. */
  tabs?: Record<string, SurfaceTab>;
  /** Standalone surfaces that also show this record, readable with `surface`. */
  alsoOn?: Array<{ surface: string; name: string }>;
  /** Only when asked for with `pane`: the tabs as the Outlook pane shows them (pane-summary.ts). */
  pane?: PaneTab[];
}

function wanted(requested: string[] | undefined, tabs: Record<string, SurfaceTab>): { keys: string[]; unknown: string[] } {
  if (!requested?.length) return { keys: Object.keys(tabs), unknown: [] };
  const byName = new Map<string, string>();
  for (const [key, tab] of Object.entries(tabs)) {
    byName.set(key.toLowerCase(), key);
    byName.set(tab.label.toLowerCase(), key);
  }
  const keys: string[] = [];
  const unknown: string[] = [];
  for (const name of requested) {
    const key = byName.get(String(name).trim().toLowerCase());
    if (key) {
      if (!keys.includes(key)) keys.push(key);
    } else {
      unknown.push(String(name));
    }
  }
  return { keys, unknown };
}

/** What a caller can take in one result. The chat cuts a tool result at 24,000 characters. */
const RESULT_BUDGET = 22_000;

/** A tab's headline figures: every value, with each list replaced by its row count. */
export function headline(value: unknown): unknown {
  if (Array.isArray(value)) return { rows: value.length };
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, headline(item)]));
  }
  return value;
}

/** The value with every list cut to `limit` rows. Lists keep their order, so totals and the largest rows stay. */
function capLists(value: unknown, limit: number): unknown {
  if (Array.isArray(value)) return value.slice(0, limit).map((item) => capLists(item, limit));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, capLists(item, limit)]));
  }
  return value;
}

/** The tabs cut to fit the budget by shortening their lists, and the row limit used (null when nothing was cut). */
export function fitTabs(tabs: Record<string, SurfaceTab>, budget = RESULT_BUDGET): { tabs: Record<string, SurfaceTab>; rowLimit: number | null } {
  if (JSON.stringify(tabs).length <= budget) return { tabs, rowLimit: null };
  for (const limit of [60, 40, 25, 15, 10, 5, 3]) {
    const cut = capLists(tabs, limit) as Record<string, SurfaceTab>;
    if (JSON.stringify(cut).length <= budget) return { tabs: cut, rowLimit: limit };
  }
  return { tabs: capLists(tabs, 1) as Record<string, SurfaceTab>, rowLimit: 1 };
}

/**
 * Every tab, cut only as far as the budget needs: the largest tabs are reduced to their
 * headline figures, one at a time, until the whole surface fits. A small tab keeps its rows,
 * so a flag inside a short list (a failing test, say) is not hidden behind a row count.
 * Returns the keys reduced to headlines.
 */
export function fitHeadlines(tabs: Record<string, SurfaceTab>, budget = RESULT_BUDGET): { tabs: Record<string, SurfaceTab>; headlined: string[] } {
  const out = { ...tabs };
  const headlined: string[] = [];
  const bySize = Object.keys(tabs).sort((a, b) => JSON.stringify(tabs[b]).length - JSON.stringify(tabs[a]).length);
  for (const key of bySize) {
    if (JSON.stringify(out).length <= budget) break;
    out[key] = { ...tabs[key], data: headline(tabs[key].data) as Record<string, unknown> | null };
    headlined.push(key);
  }
  return { tabs: out, headlined };
}

/** The readable surface a `surface` argument names, by code or by name. */
function surfaceNamed(name: string): [string, ReadableSurface] | null {
  const wantedName = name.trim().toLowerCase();
  return Object.entries(readableSurfaces()).find(([code, surface]) => code.toLowerCase() === wantedName || surface.name.toLowerCase() === wantedName) ?? null;
}

/** The standalone surfaces that show this record, other than `except`. */
async function surfacesCovering(supabase: SupabaseClient, entityId: string, run: RunQuery, except: string | null) {
  const hits = await Promise.all(Object.entries(readableSurfaces())
    .filter(([code, surface]) => surface.covers && code !== except)
    .map(async ([code, surface]) => ((await surface.covers!(supabase, entityId, run).catch(() => false)) ? { surface: code, name: surface.name } : null)));
  return hits.filter((hit): hit is { surface: string; name: string } => hit != null);
}

export async function readEntitySurface(
  supabase: SupabaseClient,
  input: {
    entityId: string; tabs?: string[]; surface?: string;
    /** Add the pane's summary of the tabs (the Outlook pane asks for it; the assistant does not). */
    pane?: boolean;
  } & ReadDates,
): Promise<SurfaceRead> {
  const entityId = String(input.entityId || '').trim();
  if (!entityId) return { found: false, note: 'Give the record id (entityId). Find it with search_entities.' };
  const run = queryRunnerFor(supabase);

  // A surface asked for by name: a standalone surface that shows this record.
  let picked: [string, ReadableSurface] | null = null;
  if (input.surface) {
    picked = surfaceNamed(input.surface);
    if (!picked || !picked[1].covers || !(await picked[1].covers(supabase, entityId, run).catch(() => false))) {
      return { found: false, note: `${input.surface} does not show this record. Leave out surface to read the surface it opens on.` };
    }
  }
  // The surface rules are read only when no surface was asked for by name.
  const resolution = picked ? null : await surfaceResolvers.Query.entitySurface(null, { entityId }, await callerContext(supabase));
  if (!picked && !resolution) {
    const alsoOn = await surfacesCovering(supabase, entityId, run, null);
    // The pane has no assistant to read the surface by name: it reads the first that has a pane summary (an investor's, say).
    const forPane = input.pane ? alsoOn.find((hit) => readableSurfaces()[hit.surface]?.pane) : undefined;
    if (forPane) return readEntitySurface(supabase, { ...input, surface: forPane.surface });
    return alsoOn.length
      ? { found: false, alsoOn, note: `No surface opens this record, but ${alsoOn.map((hit) => hit.name).join(' and ')} ${alsoOn.length === 1 ? 'shows' : 'show'} it. Read it with surface.` }
      : { found: false, note: 'No surface is set up for this kind of record. Answer from its attributes and related records instead.' };
  }

  // The surface read: the one asked for; else a mounted surface the rules hand the record to,
  // when that one can be read here; else the surface the rules were read for.
  const surfaces = readableSurfaces();
  const mounted = !picked && resolution?.mountSurfaceCode ? surfaces[resolution.mountSurfaceCode] : undefined;
  const readable = picked?.[1] ?? mounted ?? surfaces[resolution!.surfaceCode];
  const readCode = picked?.[0] ?? (mounted ? resolution!.mountSurfaceCode : resolution!.surfaceCode);
  const surfaceName = picked?.[1].name ?? mounted?.name ?? resolution!.surfaceName;
  if (!readable) {
    return {
      found: false,
      surface: resolution!.surfaceName,
      subject: resolution!.subjectName,
      note: `The ${resolution!.surfaceName} cannot be read here yet. Answer from the record's attributes and related records, and say the answer is not from the surface.`,
    };
  }

  const open = new Set(
    (picked ? [] : resolution!.pages)
      .filter((page: { status: string; panelKey?: string | null }) => page.status === 'RENDERED' && page.panelKey)
      .map((page: { panelKey?: string | null }) => page.panelKey as string),
  );
  const requested = input.tabs?.length ? new Set(wanted(input.tabs, Object.fromEntries(Object.entries(readable.tabs).map(([key, tab]) => [key, { ...tab, data: null }]))).keys) : null;
  const [all, alsoOn] = await Promise.all([
    readable.read(supabase, entityId, { open, requested, run, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
    surfacesCovering(supabase, entityId, run, readCode),
  ]);
  const { keys, unknown } = wanted(input.tabs, all);

  // Without named tabs, every tab, with the largest reduced to headline figures until the surface
  // fits, so one read covers it all. Named tabs come with their rows, cut to fit when they would not.
  const named = Boolean(input.tabs?.length) && keys.length > 0;
  const chosen = Object.fromEntries(keys.map((key) => [key, all[key]]));
  const whole = named ? null : fitHeadlines(chosen);
  const fitted = whole ? { tabs: whole.tabs, rowLimit: null } : fitTabs(chosen);

  const notes = [
    !picked && resolution?.mountSurfaceCode && !mounted
      ? `In the app this record opens on another surface (${resolution.mountSurfaceCode}), which cannot be read here yet. These are the ${resolution.surfaceName}'s tabs for the same record.`
      : null,
    alsoOn.length
      ? `The record is also shown on ${alsoOn.map((hit) => `${hit.name} (surface: "${hit.surface}")`).join(' and ')}. Read that with surface when the question is about what it shows.`
      : null,
    unknown.length ? `No tab named ${unknown.join(', ')}. The available tabs are listed.` : null,
    whole?.headlined.length
      ? `To fit, ${whole.headlined.join(', ')} ${whole.headlined.length === 1 ? 'shows' : 'show'} headline figures only: a list shows as its row count ({ rows: n }). Read ${whole.headlined.length === 1 ? 'it' : 'them'} by key, with \`tabs\`, for the rows. The other tabs are whole.`
      : null,
    fitted.rowLimit ? `Lists are cut to their first ${fitted.rowLimit} rows to fit. Read fewer tabs at once for more rows.` : null,
  ].filter((note): note is string => Boolean(note));

  return {
    found: true,
    surface: surfaceName,
    subject: resolution?.subjectName,
    ...(notes.length ? { note: notes.join(' ') } : {}),
    ...(alsoOn.length ? { alsoOn } : {}),
    available: Object.entries(all).map(([key, tab]) => ({ key, label: tab.label, purpose: tab.purpose })),
    tabs: fitted.tabs,
    // From the whole tabs, before any list is cut to fit.
    ...(input.pane ? { pane: paneTabs(chosen, readable.pane) } : {}),
  };
}
