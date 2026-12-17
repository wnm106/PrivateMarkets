/**
 * Every surface, tool and workflow a curated client can have on or off, and whether it
 * is on. The sidebar reads its tools from TOOL_FEATURES, and Admin, Clients, Users &
 * Roles, Features & Entities switches each one, so nothing can be turned off that is
 * not listed there to turn back on.
 *
 * A tool's code is its href; the grants table stores it as kind 'tool'.
 */
import type { SurfaceManifest } from '@tapestrai/surface-sdk';
import { navIcon, sortByNav } from './nav-catalog';

export type FeatureKind = 'domain' | 'surface' | 'workflow' | 'tool';

/** Where a tool's link sits in the sidebar. 'finance' is the Fund accounting section: the books, the close and what is reported from them. */
export type ToolPlace = 'main' | 'finance' | 'tools' | 'admin';

export interface ToolFeature {
  href: string;
  label: string;
  icon: string;
  description: string;
  place: ToolPlace;
  /** Further sidebar links the same switch shows or hides. */
  alsoCovers?: readonly string[];
  /** Shown to every client, with no switch: what it builds is used on every entity type. */
  alwaysOn?: boolean;
}

const TOOL_LIST: ReadonlyArray<Omit<ToolFeature, 'icon'>> = [
  { href: '/quality', label: 'Data Quality', place: 'main', description: 'Open exceptions, rule results and data quality briefs.' },
  { href: '/s/deal-pipeline', label: 'Deal Pipeline', place: 'tools', description: 'The Deal Pipeline page link in Tools.' },
  { href: '/fund-surface', label: 'Fund surface', place: 'tools', description: 'Holdings, limits and compliance for one fund.' },
  // A surface (surfaces/fund-rec): it reads the client's NAV statement lines. Its sidebar link shows as
  // a surface once the client has it; this switch is the Tools link to the same page.
  { href: '/s/fund-rec', label: 'Reconciliation', place: 'finance', description: 'Each fund\'s close against the administrator.' },
  { href: '/compliance', label: 'Compliance', place: 'tools', description: 'Compliance results, the rule book, and the targets each fund, deal or other entity applies.' },
  { href: '/accounting', label: 'Accounting', place: 'finance', description: 'The investment ledger: daily P&L, trial balance, journal, tax lots and the day lock.' },
  { href: '/merge', label: 'Entity Resolution', place: 'tools', description: 'Match and merge duplicate records.' },
  { href: '/reconcile', label: 'Record reviews', place: 'tools', description: 'Compare sources line by line.' },
  // Views, population filters and scope filters are built here for every entity type, so no client goes without it.
  { href: '/views', label: 'Views', place: 'tools', alwaysOn: true, description: 'Build views, population filters and scope filters in one place.' },
  { href: '/lists', label: 'Value Lists', place: 'tools', description: 'The lists a field\'s values come from.' },
  { href: '/intersections', label: 'Composite Entities', place: 'tools', description: 'Records made of two or more others.' },
  { href: '/imports', label: 'Load data', place: 'tools', description: 'Files received and loaded.' },
  { href: '/documents', label: 'Documents', place: 'tools', description: 'The document library.' },
  { href: '/reports', label: 'Reports', place: 'tools', description: 'Report templates, previewed for a record and run to keep the PDF.' },
  { href: '/assistant', label: 'Assistant', place: 'tools', description: 'What you follow and when you get a brief.' },
  { href: '/workflows', label: 'Workflows', place: 'tools', description: 'Run workflows and review what they propose.' },
];

/**
 * Every tool, in sidebar order, with the icon the navigation catalog gives it. Icon and
 * position are set in lib/nav-catalog.ts, not here.
 */
export const TOOL_FEATURES: readonly ToolFeature[] = sortByNav(
  TOOL_LIST.map((tool) => ({ ...tool, icon: navIcon(tool.href) })),
  (tool) => tool.href,
);

export interface ClientFeatures {
  clientId: string;
  curated: boolean;
  canEdit: boolean;
  grants: Array<{ kind: string; code: string }>;
  choices: Array<{ kind: string; code: string; on: boolean }>;
  workflows: Array<{ code: string; name: string }>;
}

/** On for the client: a full-catalog client has everything; a curated one has its grants. */
export function featureOn(features: ClientFeatures, kind: FeatureKind, code: string): boolean {
  if (!features.curated) return true;
  return features.grants.some((grant) => grant.kind === kind && grant.code === code);
}

/** 'on' or 'off' when the item was switched on its own, apart from the client's modules. */
export function featureChoice(features: ClientFeatures, kind: FeatureKind, code: string): 'on' | 'off' | null {
  const choice = features.choices.find((item) => item.kind === kind && item.code === code);
  return choice ? (choice.on ? 'on' : 'off') : null;
}

/** The tools a client can switch on or off: every tool but those always on. */
export const SWITCHABLE_TOOLS: readonly ToolFeature[] = TOOL_FEATURES.filter((tool) => !tool.alwaysOn);

/** A sidebar link in the Admin section is shown unless a switch for it is off. */
export function adminLinkAllowed(href: string, enabledToolHrefs: readonly string[] | null): boolean {
  if (!enabledToolHrefs) return true;
  const feature = TOOL_FEATURES.find((tool) => tool.place === 'admin' && (tool.href === href || tool.alsoCovers?.includes(href)));
  return !feature || enabledToolHrefs.includes(feature.href);
}

/** A surface built for named clients only can be switched on for those clients. */
export function surfaceBuiltFor(manifest: Pick<SurfaceManifest, 'clients'>, clientCode: string | null | undefined): boolean {
  if (!manifest.clients || manifest.clients.length === 0) return true;
  return !!clientCode && manifest.clients.includes(clientCode);
}

/** Matches the search box on Features & Entities. */
export function featureMatches(search: string, ...texts: Array<string | null | undefined>): boolean {
  const words = search.trim().toLowerCase();
  if (!words) return true;
  return texts.some((text) => (text || '').toLowerCase().includes(words));
}
