/**
 * The one catalog of sidebar items: each one's icon, section and place in the order.
 * The sidebar, the tool switches on Admin, Clients, Users & Roles and the surface links
 * all read it, so a link's icon and position are decided here and nowhere else.
 *
 * Keys: a tool is its href, a surface is `surface:<code>`, an Admin link is its href.
 *
 * Positions run in steps of 10, so a new item takes the slot it belongs in without
 * renumbering the rest. Items sort by position within their section; ties fall back to
 * the label, so the order never depends on how the lists happen to be written.
 *
 * nav-catalog.test.ts refuses an item with no entry, two items in a section sharing an
 * icon or a position, and an icon that the sidebar's section headers already use.
 */

/** Every icon the sidebar can draw. components/layout/NavIcon.tsx draws each one. */
export const NAV_ICON_NAMES = [
  // Section headers and fixed links.
  'home', 'domains', 'alert', 'chart', 'layers', 'gear', 'help',
  // Items.
  'sources', 'list', 'nodes', 'download', 'users',
  'pipeline', 'fund', 'scale', 'shield', 'book', 'merge', 'columns', 'eye', 'intersect',
  'file', 'report', 'sparkle', 'flow', 'trend', 'contacts', 'checklist', 'briefcase', 'funnel',
  'entity', 'tag', 'table', 'function', 'template', 'gauge', 'dashboard', 'verified', 'blocks',
  'window', 'panel', 'quote', 'bolt', 'plug', 'rss', 'filegrid', 'clock', 'terminal', 'pie',
  'bot', 'flag',
] as const;

export type NavIconName = (typeof NAV_ICON_NAMES)[number];

/**
 * Icons the sidebar spends on its own headers (Home, Fund accounting, Tools, Domains,
 * Admin, Support). No item may reuse one, or a link would look like its own section.
 */
export const NAV_RESERVED_ICONS: readonly NavIconName[] = ['home', 'chart', 'layers', 'domains', 'gear', 'help'];

/** The sidebar sections an item sits in. 'top' is the links directly under Home. */
export type NavSection = 'top' | 'finance' | 'tools' | 'admin';

export interface NavEntry {
  icon: NavIconName;
  section: NavSection;
  position: number;
}

export const NAV_CATALOG: Readonly<Record<string, NavEntry>> = {
  // Under Home: the surfaces a client opens first.
  'surface:deal-pipeline': { icon: 'pipeline', section: 'top', position: 10 },
  'surface:fund-index': { icon: 'fund', section: 'top', position: 20 },
  'surface:ocio': { icon: 'briefcase', section: 'top', position: 30 },
  'surface:ocio-pipeline': { icon: 'funnel', section: 'top', position: 40 },
  'surface:crm': { icon: 'contacts', section: 'top', position: 50 },
  'surface:operations': { icon: 'checklist', section: 'top', position: 60 },

  // Fund accounting: the books, then the close, then what is reported from them.
  '/accounting': { icon: 'book', section: 'finance', position: 10 },
  '/s/fund-rec': { icon: 'scale', section: 'finance', position: 20 },
  'surface:fund-rec': { icon: 'scale', section: 'finance', position: 20 },
  'surface:investors': { icon: 'users', section: 'finance', position: 30 },
  'surface:performance': { icon: 'trend', section: 'finance', position: 40 },

  // Tools: what people do day to day first, the set-up of data last.
  '/assistant': { icon: 'sparkle', section: 'tools', position: 10 },
  '/workflows': { icon: 'flow', section: 'tools', position: 20 },
  '/reports': { icon: 'report', section: 'tools', position: 30 },
  '/documents': { icon: 'file', section: 'tools', position: 40 },
  '/imports': { icon: 'download', section: 'tools', position: 50 },
  '/s/deal-pipeline': { icon: 'pipeline', section: 'tools', position: 60 },
  '/fund-surface': { icon: 'fund', section: 'tools', position: 70 },
  '/compliance': { icon: 'shield', section: 'tools', position: 80 },
  '/reconcile': { icon: 'columns', section: 'tools', position: 90 },
  '/merge': { icon: 'merge', section: 'tools', position: 100 },
  '/intersections': { icon: 'intersect', section: 'tools', position: 110 },
  '/lists': { icon: 'list', section: 'tools', position: 120 },
  '/views': { icon: 'eye', section: 'tools', position: 130 },

  // Data Quality is a link of its own under the sections; the item keeps its icon here.
  '/quality': { icon: 'alert', section: 'top', position: 900 },

  // Admin: data, then rules and quality, then surfaces and reports, then access.
  '/admin/entities': { icon: 'entity', section: 'admin', position: 10 },
  '/admin/sources': { icon: 'sources', section: 'admin', position: 20 },
  '/admin/attributes': { icon: 'tag', section: 'admin', position: 30 },
  '/admin/expression-functions': { icon: 'function', section: 'admin', position: 40 },
  '/admin/feeds': { icon: 'rss', section: 'admin', position: 50 },
  '/admin/dq-rules': { icon: 'gauge', section: 'admin', position: 110 },
  '/admin/jobs': { icon: 'clock', section: 'admin', position: 120 },
  '/admin/surface-builder': { icon: 'blocks', section: 'admin', position: 210 },
  '/admin/surfaces': { icon: 'verified', section: 'admin', position: 220 },
  '/admin/record-surfaces': { icon: 'panel', section: 'admin', position: 230 },
  '/admin/experiences': { icon: 'window', section: 'admin', position: 240 },
  '/admin/dashboards': { icon: 'dashboard', section: 'admin', position: 250 },
  '/admin/templates': { icon: 'template', section: 'admin', position: 260 },
  '/admin/templates/studio': { icon: 'table', section: 'admin', position: 270 },
  '/admin/document-templates': { icon: 'filegrid', section: 'admin', position: 280 },
  '/admin/narratives': { icon: 'quote', section: 'admin', position: 290 },
  '/admin/agents': { icon: 'bot', section: 'admin', position: 310 },
  '/admin/skills': { icon: 'bolt', section: 'admin', position: 320 },
  '/admin/assistant-connections': { icon: 'plug', section: 'admin', position: 330 },
  '/admin/agent-usage': { icon: 'pie', section: 'admin', position: 340 },
  '/admin/api-tester': { icon: 'terminal', section: 'admin', position: 350 },
  '/admin/responsibilities': { icon: 'flag', section: 'admin', position: 410 },
  '/admin/tenancy': { icon: 'users', section: 'admin', position: 420 },
};

/** The key a surface has in the catalog. */
export function surfaceNavKey(code: string): string {
  return `surface:${code}`;
}

/** Sort order for any two items: position, then label, so equal positions never flip. */
export function byNavPosition<T extends { key: string; label: string }>(a: T, b: T): number {
  const left = NAV_CATALOG[a.key]?.position ?? 9000;
  const right = NAV_CATALOG[b.key]?.position ?? 9000;
  return left - right || a.label.localeCompare(b.label);
}

/** An item's icon, or the generic one for an item the catalog has not met (the test refuses that). */
export function navIcon(key: string): NavIconName {
  return NAV_CATALOG[key]?.icon ?? 'layers';
}

/** Items sorted by catalog position; `keyOf` names an item's catalog key. */
export function sortByNav<T extends { label: string }>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...items]
    .map((item) => ({ item, key: keyOf(item), label: item.label }))
    .sort(byNavPosition)
    .map((entry) => entry.item);
}

/** The links in the sidebar's Admin section. Their icons and order are in NAV_CATALOG. */
export const ADMIN_LINKS = [
  { href: '/admin/entities', label: 'Entity Management' },
  { href: '/admin/sources', label: 'Data Sources' },
  { href: '/admin/attributes', label: 'Attributes' },
  { href: '/admin/templates/studio', label: 'Statement Studio' },
  { href: '/admin/expression-functions', label: 'Expression Functions' },
  { href: '/admin/templates', label: 'Templates' },
  { href: '/admin/dq-rules', label: 'DQ Rules' },
  { href: '/admin/dashboards', label: 'Dashboards' },
  { href: '/admin/surfaces', label: 'Surface qualification' },
  { href: '/admin/surface-builder', label: 'Surface Builder' },
  { href: '/admin/experiences', label: 'Record Experiences' },
  { href: '/admin/record-surfaces', label: 'Record surfaces' },
  { href: '/admin/narratives', label: 'Narratives' },
  { href: '/admin/skills', label: 'Skills' },
  { href: '/admin/assistant-connections', label: 'Assistant connections' },
  { href: '/admin/feeds', label: 'Feeds' },
  { href: '/admin/document-templates', label: 'Document templates' },
  { href: '/admin/jobs', label: 'Jobs' },
  { href: '/admin/api-tester', label: 'API tester' },
  { href: '/admin/agent-usage', label: 'Agent usage' },
  { href: '/admin/agents', label: 'Agents' },
  { href: '/admin/responsibilities', label: 'Responsibilities' },
  { href: '/admin/tenancy', label: 'Clients, Users & Roles' },
] as const;
