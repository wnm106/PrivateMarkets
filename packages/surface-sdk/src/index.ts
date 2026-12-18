/**
 * Surface SDK: the only platform API a client surface may import.
 *
 * A surface is presentation. The host app owns routing, auth, tenancy, the
 * shell and the data layer, and hands a surface a `SurfaceHost` through React
 * context (see `@tapestrai/surface-sdk/react`). This entry is server-safe: no React runtime.
 * Surfaces must not import from `apps/web` (enforced by lint).
 */
import type { ComponentType, ReactNode } from 'react';

export const SURFACE_SDK_VERSION = 1;

export interface SurfaceCrumb {
  label: string;
  href?: string;
}

export interface GraphqlResult<TData> {
  data?: TData;
  error?: { message: string };
}

/** What the host exposes to a mounted surface. */
/** One attribute on one entity: what a displayed value points back to. */
export interface SurfaceAttributeTarget {
  entityId: string;
  entityName?: string;
  domainCode: string;
  attributeCode: string;
  attributeName: string;
  /** The value as shown, for the drawer header. */
  value?: string;
  /** Valid date to open, when the figure was read at a date other than the page's As Of. */
  asOfDate?: string;
  /** Knowledge cutoff to open, when the figure was read at a cutoff other than the page's. */
  knowledgeDate?: string;
  /** The attribute's data type, when the surface has it, so the drawer formats the value as stored. */
  dataType?: string;
  /** Called after the person corrects the value in the drawer, so the surface can read it again. */
  onChanged?: () => void;
}

/** One key figure a person saw when certifying. */
export type SurfaceFigureValue = number | string | boolean | null;
/** The key figures of what a surface loaded, by key: certified with a certification and compared with later reads. */
export type SurfaceFigures = Record<string, { label: string; value: SurfaceFigureValue }>;

/** A certification another one was read against, as it stands now. */
export interface SurfaceCertificationDependency {
  id: string;
  processCode: string;
  periodEnd: string | null;
  version: number;
  certifiedAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

/** A certification of a process on a record (docs/CERTIFICATION.md). */
export interface SurfaceCertification {
  id: string;
  processCode: string;
  subjectEntityId: string;
  periodEnd: string | null;
  asOfDate: string;
  knowledgeAt: string;
  figures: SurfaceFigures;
  fingerprint: string;
  note: string | null;
  certifiedBy: string | null;
  certifiedAt: string;
  /** 1 for the first certification of a record and period, then one more for each re-certification. */
  version: number;
  supersedesId: string | null;
  dependsOn: string[];
  dependencies?: SurfaceCertificationDependency[];
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

/** What a surface certifies: the process, the record it is certified on, and the period when the process has one. */
export interface SurfaceCertificationSubject {
  processCode: string;
  subjectEntityId: string | null | undefined;
  periodEnd?: string | null;
}

/** The As Of and Knowledge dates a surface reads at. knowledgeDate is a day or an exact instant. */
export interface SurfaceDates {
  asOfDate: string;
  knowledgeDate: string;
  /** Set when a certification fixes both dates; says what fixed them. */
  pinnedBy?: string | null;
  /** Set when only the As Of date is fixed: a reopened certification is being re-certified at its As Of date. */
  asOfKeptBy?: string | null;
}

/** Whether the surface shows what was certified, or what is known now. */
export type SurfaceCertificationView = 'certified' | 'current';

/** A surface pinned to a certification: what `host.useCertification` returns. */
export interface SurfaceCertificationScope {
  subject: SurfaceCertificationSubject;
  /** The certification in force, or null. Undefined while it loads. */
  certification: SurfaceCertification | null | undefined;
  /** The reopened certification a re-certification would replace, when none is in force. */
  reopened: SurfaceCertification | null;
  /** Every version for this record and period, newest first. */
  versions: SurfaceCertification[];
  error: string | null;
  view: SurfaceCertificationView;
  setView: (view: SurfaceCertificationView) => void;
  /** The dates the surface reads at: the certification's while pinned, else the user's. */
  dates: SurfaceDates;
  /** True while the surface shows what was certified. */
  pinned: boolean;
  /** True once the certification has been read, so loads do not start at the wrong dates. */
  ready: boolean;
  /** Why the person cannot certify from the dates they browse at (a past Knowledge date), or null. */
  blockedBy: string | null;
  /**
   * Certify at the dates the surface reads at. A re-certification keeps the reopened one's As Of
   * date. `subjectEntityId` names the record when it was only just created; `dependsOn` names
   * certifications the page was read against, such as the prior period's.
   */
  certify: (figures: SurfaceFigures, options?: { note?: string | null; subjectEntityId?: string | null; dependsOn?: string[] }) => Promise<SurfaceCertification>;
  reopen: (reason: string) => Promise<void>;
  reload: () => Promise<void>;
}

/** One dated amount a return (IRR) is solved from. */
export interface SurfaceCashFlow {
  /** YYYY-MM-DD */
  date: string;
  /** Signed from the investor's side: money in negative, money back positive. Unrounded. */
  amount: number;
  /** What it is, e.g. "Purchase" or "Closing market value". */
  label: string;
  /** Whose it is: the position, account or fund. */
  sub?: string;
  /** The attribute the amount comes from. Right-click on the amount opens its sources. */
  source?: SurfaceAttributeTarget;
  /** The attribute the date comes from, when the record holds it. */
  dateSource?: SurfaceAttributeTarget;
  /** How the amount is worked out, when no record holds it. */
  how?: () => SurfaceDerivation;
}

/** One value in a worked-out table: what it shows, the unrounded number, and where it comes from. */
export interface SurfaceDerivationCell {
  /** As shown, e.g. "$27.3M" or "1.11x". */
  value: string;
  /** The unrounded number, copied for Excel. Left out for a cell with no number. */
  amount?: number | null;
  /** The attribute the value comes from. */
  source?: SurfaceAttributeTarget;
  /** How the value is worked out, when it is itself derived. */
  how?: () => SurfaceDerivation;
}

/**
 * The parts of a figure side by side, one column per part, with groups and a total that ties to
 * the figure: for a multiple, what went in, what came back and what is left, deal by deal.
 */
export interface SurfaceDerivationTable {
  /** Heading over the name column, e.g. "Deal / security". */
  label: string;
  /** Headings over the value columns, in order. */
  columns: string[];
  rows: Array<{
    label: string;
    sub?: string;
    /** 0 is a group (a deal), 1 a member under it (a security). */
    level?: 0 | 1;
    /** A line of a running sum, such as a roll-forward's movements: shown plain, neither a group nor a member. */
    plain?: boolean;
    /** The total row the figure ties to. */
    total?: boolean;
    /** The record the row is, when it has a page. */
    entityId?: string;
    domainCode?: string;
    cells: SurfaceDerivationCell[];
  }>;
}

/** A figure worked out from other values: how, and the records behind it. */
export interface SurfaceDerivation {
  /** What the figure is, e.g. "Firm gross IRR". */
  title: string;
  /** The figure as shown. */
  value?: string;
  /** One or two sentences: what is pooled or divided, at which dates. */
  formula: string;
  /**
   * The records it is worked out from. A row with a source opens that attribute's sources; a row
   * that is itself worked out opens how.
   */
  rows?: Array<{ label: string; sub?: string; value: string; source?: SurfaceAttributeTarget; how?: () => SurfaceDerivation }>;
  /** Rows left out of the list. */
  more?: number;
  /**
   * Every dated amount an IRR is solved from. Give all of them: the drawer lists them in date
   * order and copies them for Excel's XIRR.
   */
  cashFlows?: SurfaceCashFlow[];
  /** What the cash flows are solved for, when it is not an IRR: the Excel formula shown under them. */
  solve?: 'XIRR' | 'MOIC';
  /** The figure's parts side by side, grouped, with a total that ties to it. Shown above the rows. */
  table?: SurfaceDerivationTable;
  /**
   * Reads what was not loaded with the figure, when the drawer opens it: cash flows too large to
   * hold for every figure, or records.
   */
  load?: () => Promise<{ rows?: SurfaceDerivation['rows']; more?: number; cashFlows?: SurfaceCashFlow[] }>;
}

/** The record the host mounted the surface for. */
export interface SurfaceSubject {
  entityId: string;
  domainCode: string;
}

export interface SurfaceHost {
  /**
   * The record the platform opened this surface for, when it mounted the surface in place of a
   * record's own page (for example a fund whose surface rules hand it to this surface). Null when
   * the surface is opened at /s/<code>.
   */
  subject?: SurfaceSubject | null;
  /** Client (tenant) code the signed-in user works in, when known. */
  clientCode: string | null;
  /** Permission codes held by the user. */
  permissions: readonly string[];
  /** Selected as-of date (YYYY-MM-DD). */
  asOfDate: string;
  /** Selected knowledge date (YYYY-MM-DD or a datetime). */
  knowledgeDate: string;
  /** Where this surface is mounted, e.g. /s/deal-pipeline. Use it for the surface's own links. */
  basePath: string;
  /** Go to a platform or surface path. Client-side navigation. */
  navigate(path: string, options?: { replace?: boolean }): void;
  /** One URL query parameter on the surface's own page, as a hook: [value, set]. Setting null removes it. */
  useQueryParam(name: string): [string | null, (value: string | null) => void];
  query<TData = unknown>(
    document: string,
    variables?: Record<string, unknown>,
    policy?: 'network-only' | 'cache-first',
  ): Promise<GraphqlResult<TData>>;
  mutate<TData = unknown>(
    document: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphqlResult<TData>>;
  /**
   * What this surface last showed for `ask` (any JSON: the dates and filters it read under), if it
   * showed it in this browser tab in the last ten minutes, for this person and view scope. Show it at
   * once while a fresh read runs, so coming back to the surface does not start from a loading state.
   * Absent where nothing is remembered (the assistant's server reads).
   */
  recall?<T = unknown>(name: string, ask: unknown): { value: T; at: number } | null;
  /** Keeps what the surface shows for `ask`, for `recall`. */
  remember?<T = unknown>(name: string, ask: unknown, value: T): void;
  /**
   * POST JSON to one of the platform's own `/api/` routes as the signed-in user, for work that is
   * not GraphQL (a model's reading of a page). Resolves with the route's JSON; rejects with its
   * error message. Any other path is refused.
   */
  post<TData = unknown>(path: string, body: unknown, options?: { signal?: AbortSignal }): Promise<TData>;
  /**
   * Pin the surface to a certification of a process on a record (docs/CERTIFICATION.md). A hook:
   * call it unconditionally. While pinned, load with `scope.dates`, and the assistant reads at them too.
   */
  useCertification(subject: SurfaceCertificationSubject): SurfaceCertificationScope;
  /**
   * The platform's certification banner: what the surface reads at, Certified / Current data, the
   * figures that changed since, and the version history. Render it as <host.CertifiedBanner ... />.
   */
  CertifiedBanner: (props: { scope: SurfaceCertificationScope; figures: SurfaceFigures | null }) => ReactNode;
  /** A Reopen button that asks why first; the reason is kept with the certification it reopens. */
  ReopenButton: (props: { disabled?: boolean; label?: string; onReopen: (reason: string) => Promise<void> | void }) => ReactNode;
  /** Markdown drawn the way the platform draws it everywhere else. Render it as <host.Markdown text="..." />. */
  Markdown: (props: { text: string; className?: string }) => ReactNode;
  /** Link to a platform page, e.g. host.href('/funds/123/overview'). */
  href(path: string): string;
  /** Set the top-bar trail while the surface is mounted. A hook: call it unconditionally. */
  useCrumbs(crumbs: SurfaceCrumb[]): void;
  /** Open the platform's source drawer for a displayed value. */
  inspectAttribute(target: SurfaceAttributeTarget): void;
  /**
   * Open the same drawer for a figure worked out from others. Its rows open their sources
   * in the drawer, and closing those returns to this summary.
   */
  inspectDerived(derivation: SurfaceDerivation): void;
  /**
   * Tell the assistant what every tab of the surface shows, open or not. A hook: call it
   * unconditionally. A surface with tabs must call it. See docs/SURFACE_TABS.md.
   */
  usePublishTabs(tabs: Record<string, SurfaceTabPayload | null>): void;
  /**
   * Tell the assistant which record the surface has open, so "this fund" means the one on
   * screen. A hook: call it unconditionally, with null when no record is open.
   */
  usePublishFocus(focus: SurfaceFocus | null): void;
  /**
   * The platform's data grid: sort, a filter under each header, a search box, and group rows
   * with totals over the rows the search and filters leave. Render it as <host.Grid ... />.
   */
  Grid: <T, TTotal = never>(props: SurfaceGridProps<T, TTotal>) => ReactNode;
  /**
   * The Compliance page's Results (Tools > Compliance) for some records, at the user's As Of and
   * Knowledge dates: each rule they are scored for, its limits, result, status and capacity, with
   * the page's right-click working, limit editing and Recalculate. A hook: call it unconditionally,
   * so its tab publishes whether it is open or not, and put `tab` in usePublishTabs.
   */
  useComplianceResults(scope: SurfaceComplianceScope): SurfaceComplianceResults;
  /** Draws what useComplianceResults loaded. Render it as <host.ComplianceResults results={...} />. */
  ComplianceResults: (props: { results: SurfaceComplianceResults; intro?: string }) => ReactNode;
}

/** The records a surface's Compliance tab shows. */
export interface SurfaceComplianceScope {
  /** The entity type the rules are anchored on, e.g. FUND. */
  domainCode: string;
  entityIds: readonly string[];
  /** Adds the records under them by the type's own links (a fund's sleeves). */
  includeDescendants?: boolean;
  /** The record the surface has open: its tests come first for the assistant. */
  entityId?: string | null;
  /** False holds the read (nothing to show yet). */
  enabled?: boolean;
  /**
   * Shows only these rules, for a tab about one family of a record's rules (a facility's
   * concentration limits). Rule ids as the surface's own data gives them; leave out for every rule.
   */
  ruleIds?: readonly string[];
  /** Change it to read again, after the surface itself scored or changed what the results read. */
  revision?: number;
}

/** What the host loaded for a SurfaceComplianceScope. Pass it to host.ComplianceResults. */
export interface SurfaceComplianceResults {
  /** The tab for the assistant: label Compliance, purpose, howToRead, and the Results data (null while loading). */
  tab: SurfaceTabPayload;
  loading: boolean;
  error: string | null;
}

/** One column of a host grid. */
export interface SurfaceGridColumn<T, TTotal = never> {
  /** Stable id, used for the sort kept in the URL. */
  id: string;
  header: string;
  /** The value the column sorts and filters on. Null sorts first and filters as blank. */
  value: (row: T) => string | number | null;
  /** What a row's cell draws. Bind values here: right-click must open sources or how. Defaults to the value. */
  cell?: (row: T) => ReactNode;
  /** What a group row and the total row draw in this column, from the totals over their rows. */
  total?: (total: TTotal, rows: readonly T[], label: string) => ReactNode;
  /** Numbers align right and filter by number; text filters by "contains". */
  kind?: 'text' | 'number';
  /** Text the search box also matches for a row, such as a description. */
  searchText?: (row: T) => string;
  minWidth?: number;
  flex?: number;
}

export interface SurfaceGridProps<T, TTotal = never> {
  rows: readonly T[];
  /** The first column holds the group label in group rows and the total label in the total row. */
  columns: readonly SurfaceGridColumn<T, TTotal>[];
  rowId: (row: T) => string;
  /** Totals over a set of rows, for group rows and the total row. Given only the rows left after search and filters. */
  totals?: (rows: readonly T[]) => TTotal;
  /** Group rows under a header row that draws each column's `total`. Groups keep `order`, whatever the sort. */
  groupBy?: { key: (row: T) => string; label: (key: string, rows: readonly T[]) => ReactNode; order?: readonly string[] };
  /**
   * Nest rows: the id of the row this one sits under, or null. A child is drawn indented right
   * after its parent, in its parent's group (the group of the row at the top of its family), and
   * stays with it whichever way the grid sorts. A child whose parent the search or filters hide
   * is drawn at the top level. Totals still count each row once.
   */
  parentId?: (row: T) => string | null;
  /**
   * With `parentId`: rows nested under another start hidden. Each row with children gets a toggle
   * (an arrow and its count of children) and the bar above the grid an Expand all / Collapse all
   * button. A search or column filter shows every match whatever is collapsed. Totals and group
   * counts still count hidden rows.
   */
  collapseChildren?: boolean;
  /** A total row pinned under the grid; this is its first-column label. */
  totalLabel?: (rows: readonly T[]) => ReactNode;
  /** A search box above the grid. */
  search?: { placeholder: string; noun: [string, string] };
  /** The sort, as a column id with a leading "-" when descending, and its setter (e.g. host.useQueryParam('sort')). */
  sort?: [string | null, (value: string | null) => void];
  /** Called with the rows shown (after search and filters, in order) whenever they change. */
  onShownChange?: (rows: readonly T[], filtered: { search: string; active: boolean }) => void;
  /** Least height of a row; it grows to fit the first column, which wraps. Group and total rows are shorter. */
  rowHeight?: number;
  /** Height of the grid. Rows scroll under a fixed header; defaults to the window less the page chrome. */
  height?: string;
  emptyMessage?: string;
}

/** The record a surface has open. */
export interface SurfaceFocus {
  entityId: string;
  entityName: string;
  entityCode?: string;
  domainCode: string;
  /** One line on what the record is, e.g. "Mandate sleeve of Commonwealth Teachers". */
  summary?: string;
  /** The headline figures on screen for it, as the surface shows them. */
  snapshot?: Record<string, unknown>;
}

/** What one tab tells the assistant. Pass the figures as the tab derives them, not raw records. */
export interface SurfaceTabPayload {
  /** The tab's label as the user sees it. */
  label: string;
  /** One sentence on what the tab is for and the question it answers. */
  purpose: string;
  /** Terms or rules needed to read the data, such as which level to report at. */
  howToRead?: string;
  /** The figures and labels the tab shows. Null while the tab loads. */
  data: Record<string, unknown> | null;
}

/**
 * A tab's pane summary: the few figures the Outlook pane shows for a record on this surface, read
 * from the tab's published data. The same shape as PaneField in packages/graphql/src/lib/pane-summary.ts.
 * format: amount (written short), percent (already in percent), fraction (0.1 is 10%), multiple,
 * bps, points, label (an upper-case code in words), date, number, yesNo or text.
 */
export interface SurfacePaneField {
  label: string;
  /** Dotted path into the tab's data, such as "totals.nav". */
  path?: string;
  /** Or a value worked out from the tab's data; null leaves the line out. */
  value?: (data: Record<string, unknown>) => unknown;
  /** Or several lines labelled by the data itself. */
  rows?: (data: Record<string, unknown>) => Array<{ label: string; value: unknown }>;
  format?: 'text' | 'label' | 'date' | 'amount' | 'number' | 'percent' | 'fraction' | 'multiple' | 'bps' | 'points' | 'yesNo';
}

/** By tab key, in the order the pane shows the tabs. Registered with the surface's server reader. */
export type SurfacePaneSummary = Record<string, readonly SurfacePaneField[]>;

export interface SurfaceManifest {
  /** Stable code; the route is /s/<code>. Lowercase kebab-case. */
  code: string;
  title: string;
  description?: string;
  /** SDK contract version this surface was built against. */
  sdkVersion: number;
  /** Surface version, for rollout and rollback. */
  version: string;
  /** Domain codes the surface reads or writes (documentation and audit). */
  domains?: readonly string[];
  /** Permission codes the user must hold (all of them). Empty means any signed-in user. */
  requiredPermissions?: readonly string[];
  /** Client codes allowed to open it, tenant admins included. Omit for every client. */
  clients?: readonly string[];
  /**
   * False keeps the surface out of the sidebar and the home page. It still opens at
   * /s/<code>, and the platform can mount it for a record (see `SurfaceHost.subject`).
   * Omit to list it.
   */
  listed?: boolean;
  /**
   * How to use the surface: the training the host's Guide panel shows and the assistant
   * answers "how do I..." from (docs/APP_GUIDE.md). Required, so a surface documents its
   * own features. What each tab shows comes from its published purpose and howToRead;
   * do not repeat it here.
   */
  guide: SurfaceGuide;
}

/** A surface's training guide. Steps name controls exactly as the surface labels them. */
export interface SurfaceGuide {
  /** What the surface is for and the question it answers, in one or two sentences. */
  summary: string;
  /** What a person wants to do, in their words, with the steps in order. */
  tasks: ReadonlyArray<{ title: string; steps: readonly string[] }>;
  /** Words on the surface a reader could get wrong. */
  terms?: ReadonlyArray<{ term: string; meaning: string }>;
  tips?: readonly string[];
}

export interface SurfaceModule {
  manifest: SurfaceManifest;
  Component: ComponentType;
}

export function defineSurface(module: SurfaceModule): SurfaceModule {
  return module;
}

export type SurfaceAccess =
  | { allowed: true }
  | { allowed: false; reason: 'client' | 'permission' | 'sdk' };

/**
 * Pure gate shared by the host and tests.
 *
 * The client list holds for everyone, tenant admins included: a surface reads
 * the working client's records, so it has nothing to show in a client it was
 * not set up for. A tenant admin reaches it by simulating one of its clients.
 * Tenant admins pass the permission check only.
 */
export function checkSurfaceAccess(
  manifest: SurfaceManifest,
  user: { clientCode: string | null; permissions: readonly string[]; isTenantAdmin?: boolean },
): SurfaceAccess {
  if (manifest.sdkVersion !== SURFACE_SDK_VERSION) return { allowed: false, reason: 'sdk' };
  if (manifest.clients && (!user.clientCode || !manifest.clients.includes(user.clientCode))) {
    return { allowed: false, reason: 'client' };
  }
  if (user.isTenantAdmin) return { allowed: true };
  const missing = (manifest.requiredPermissions || []).some((code) => !user.permissions.includes(code));
  return missing ? { allowed: false, reason: 'permission' } : { allowed: true };
}
