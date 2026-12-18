/**
 * The home page as a grid of widgets (docs/HOME_WIDGETS.md). Everything here is pure.
 *
 * A person's home is an ordered list of widgets, each with a kind, a size and an optional view scope
 * of its own. Where the list comes from, first match wins: the person's own list, the template an
 * administrator set for their role profile, the built-in default for what they may do. A widget with
 * no scope follows the scope picked in the top bar; a pinned one always reads its own.
 */
import { defaultHiddenModules, homeRole, type HomeModuleCode, type HomeUser } from './home';

export type WidgetSize = 'S' | 'M' | 'L';
export type WidgetKind = 'brief' | 'needs-you' | 'funds' | 'compliance' | 'agents' | 'following' | 'data-health' | 'places' | 'custom';

export interface WidgetDef {
  kind: WidgetKind;
  title: string;
  description: string;
  sizes: readonly WidgetSize[];
  defaultSize: WidgetSize;
  /** The widget lists records, so the view scope narrows it and it can be pinned to a scope of its own. */
  scoped: boolean;
  /** Drawn across the whole grid, whatever its size. */
  wide?: boolean;
  /** Only one of it makes sense on a page. */
  single?: boolean;
  /** Drawn from a design the person or their client made (docs/HOME_WIDGETS.md, "Widgets you design"), named by `design`. */
  designed?: boolean;
}

export const WIDGETS: readonly WidgetDef[] = [
  { kind: 'brief', title: 'Daily brief', description: "Your analyst's read on what you follow, a card per topic.", sizes: ['M', 'L'], defaultSize: 'L', scoped: false, single: true },
  { kind: 'needs-you', title: 'Needs you', description: 'Reviews, files and runs waiting on an action.', sizes: ['M', 'L'], defaultSize: 'M', scoped: false, single: true },
  { kind: 'funds', title: 'Funds', description: 'NAV, dry powder and the largest funds, as the Fund surface adds them up.', sizes: ['S', 'M', 'L'], defaultSize: 'S', scoped: true },
  { kind: 'compliance', title: 'Compliance', description: 'Tests in breach or near their limit, fund by fund.', sizes: ['S', 'M', 'L'], defaultSize: 'S', scoped: true },
  { kind: 'agents', title: 'Agents at work', description: 'Workflow runs in flight, and which agent is behind each.', sizes: ['M', 'L'], defaultSize: 'M', scoped: false, single: true },
  { kind: 'following', title: 'Following', description: 'The latest change on each thing you follow.', sizes: ['S', 'M'], defaultSize: 'S', scoped: false, single: true },
  { kind: 'data-health', title: 'Data health', description: 'Records, quality, open exceptions and sources.', sizes: ['M', 'L'], defaultSize: 'M', scoped: false, single: true },
  { kind: 'places', title: 'Jump back in', description: 'The surfaces and pages you work in, one tap away.', sizes: ['L'], defaultSize: 'L', scoped: false, wide: true, single: true },
  { kind: 'custom', title: 'Designed widget', description: 'A widget you described to the assistant, or one started from a template in Settings > Widgets.', sizes: ['S', 'M', 'L'], defaultSize: 'M', scoped: false, designed: true },
];

const BY_KIND = new Map<string, WidgetDef>(WIDGETS.map((def) => [def.kind, def]));

export function widgetDef(kind: string): WidgetDef | null {
  return BY_KIND.get(kind) || null;
}

export const SIZE_LABEL: Record<WidgetSize, string> = { S: 'Small', M: 'Medium', L: 'Large' };

/** A scope pinned to a widget: a scope id, ALL (every record) or MY_FOLLOWS. Null follows the top bar. */
export interface HomeWidget {
  id: string;
  widget: string;
  size: WidgetSize;
  scope: string | null;
  /** For a designed widget: the id of the design it draws. */
  design?: string | null;
}

export interface WidgetTemplate {
  roleId: string;
  roleCode?: string | null;
  roleName: string;
  widgets: HomeWidget[] | null;
  updatedAt?: string | null;
}

export type WidgetSource = 'own' | 'template' | 'default';

/** Which module each widget stood for on the old home, so a person's hidden sections carry over. */
const MODULE_OF: Partial<Record<WidgetKind, HomeModuleCode>> = {
  brief: 'brief',
  'needs-you': 'needs-you',
  agents: 'agents',
  following: 'following',
  'data-health': 'data-health',
  places: 'places',
};

/** The order and sizes a person gets when nobody chose: the brief first, then what waits on them. */
const DEFAULT_ORDER: ReadonlyArray<[WidgetKind, WidgetSize]> = [
  ['brief', 'L'],
  ['needs-you', 'M'],
  ['funds', 'S'],
  ['compliance', 'S'],
  ['agents', 'M'],
  ['following', 'S'],
  ['data-health', 'M'],
  ['places', 'L'],
];

/**
 * The built-in default for what the person may do. A person who hid sections on the old home keeps
 * them hidden, so the change to widgets takes nothing back that they turned off.
 */
export function defaultWidgets(user: HomeUser, hiddenModules?: readonly string[] | null): HomeWidget[] {
  const hidden = new Set(hiddenModules ?? defaultHiddenModules(user));
  return DEFAULT_ORDER.filter(([kind]) => {
    const module = MODULE_OF[kind];
    return !module || !hidden.has(module);
  }).map(([kind, size]) => ({ id: kind, widget: kind, size, scope: null }));
}

/** The widgets to draw and where they came from. Unknown kinds and sizes a kind cannot take are dropped or fixed. */
export function resolveWidgets(
  user: HomeUser,
  layout: { widgets?: HomeWidget[] | null; hiddenModules?: readonly string[] | null; template?: WidgetTemplate | null } | null,
): { widgets: HomeWidget[]; source: WidgetSource } {
  if (layout?.widgets) return { widgets: tidy(layout.widgets), source: 'own' };
  if (layout?.template?.widgets) return { widgets: tidy(layout.template.widgets), source: 'template' };
  return { widgets: defaultWidgets(user, layout?.hiddenModules), source: 'default' };
}

/** Drops unknown kinds and repeats of single widgets, and moves a size a kind cannot take to its default. */
export function tidy(widgets: readonly HomeWidget[]): HomeWidget[] {
  const seenIds = new Set<string>();
  const seenSingles = new Set<string>();
  const out: HomeWidget[] = [];
  for (const item of widgets) {
    const def = widgetDef(item.widget);
    if (!def || !item.id || seenIds.has(item.id)) continue;
    if (def.designed && !item.design) continue;
    if (def.single && seenSingles.has(def.kind)) continue;
    seenIds.add(item.id);
    if (def.single) seenSingles.add(def.kind);
    out.push({
      id: item.id,
      widget: def.kind,
      size: def.sizes.includes(item.size) ? item.size : def.defaultSize,
      scope: def.scoped ? item.scope || null : null,
      ...(def.designed ? { design: item.design || null } : {}),
    });
  }
  return out;
}

/** Kinds that can still be added: every scoped kind (again, with another scope), and singles not on the page. */
export function addable(widgets: readonly HomeWidget[]): WidgetDef[] {
  const present = new Set(widgets.map((item) => item.widget));
  return WIDGETS.filter((def) => !def.designed && (!def.single || !present.has(def.kind)));
}

function newId(kind: string, widgets: readonly HomeWidget[]): string {
  const taken = new Set(widgets.map((item) => item.id));
  if (!taken.has(kind)) return kind;
  for (let n = 2; ; n += 1) {
    const id = `${kind}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** Adds a widget at the end of the grid, or just before the wide dock when it is last. */
export function addWidget(widgets: readonly HomeWidget[], kind: WidgetKind, scope: string | null = null): HomeWidget[] {
  const def = widgetDef(kind);
  if (!def || !addable(widgets).some((item) => item.kind === kind)) return [...widgets];
  const item: HomeWidget = { id: newId(kind, widgets), widget: kind, size: def.defaultSize, scope: def.scoped ? scope : null };
  const last = widgets[widgets.length - 1];
  if (last && widgetDef(last.widget)?.wide && !def.wide) return [...widgets.slice(0, -1), item, last];
  return [...widgets, item];
}

/** Adds a designed widget, at the size asked for, just before the wide dock when it is last. Once per design. */
export function addDesignedWidget(widgets: readonly HomeWidget[], design: string, size: WidgetSize = 'M'): HomeWidget[] {
  if (widgets.some((item) => item.design === design)) return [...widgets];
  const item: HomeWidget = { id: newId('custom', widgets), widget: 'custom', size, scope: null, design };
  const last = widgets[widgets.length - 1];
  if (last && widgetDef(last.widget)?.wide) return [...widgets.slice(0, -1), item, last];
  return [...widgets, item];
}

export function removeWidget(widgets: readonly HomeWidget[], id: string): HomeWidget[] {
  return widgets.filter((item) => item.id !== id);
}

export function resizeWidget(widgets: readonly HomeWidget[], id: string, size: WidgetSize): HomeWidget[] {
  return widgets.map((item) => (item.id === id && widgetDef(item.widget)?.sizes.includes(size) ? { ...item, size } : item));
}

export function scopeWidget(widgets: readonly HomeWidget[], id: string, scope: string | null): HomeWidget[] {
  return widgets.map((item) => (item.id === id && widgetDef(item.widget)?.scoped ? { ...item, scope } : item));
}

/** Moves one widget to where another is (drag and drop), or by a step (the keyboard's earlier/later). */
export function moveWidget(widgets: readonly HomeWidget[], id: string, to: string | number): HomeWidget[] {
  const from = widgets.findIndex((item) => item.id === id);
  if (from < 0) return [...widgets];
  const target = typeof to === 'number' ? from + to : widgets.findIndex((item) => item.id === to);
  if (target < 0 || target >= widgets.length || target === from) return [...widgets];
  const next = [...widgets];
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

export function sameWidgets(a: readonly HomeWidget[], b: readonly HomeWidget[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index];
    return item.id === other.id && item.widget === other.widget && item.size === other.size && (item.scope || null) === (other.scope || null) && (item.design || null) === (other.design || null);
  });
}

/** What a scope pinned to a widget is called, for its header. */
export function scopeName(scope: string | null, options: ReadonlyArray<{ id: string; scopeName: string }>): string | null {
  if (!scope) return null;
  if (scope === 'ALL') return 'Every record';
  if (scope === 'MY_FOLLOWS') return 'My Follows';
  return options.find((option) => option.id === scope)?.scopeName || 'A scope no longer defined';
}

/** The role this person's built-in default is for, as the edit bar names it. */
export function defaultLabel(user: HomeUser): string {
  return homeRole(user) === 'data-ops' ? 'data operations' : homeRole(user) === 'reviewer' ? 'reviewers' : 'team members';
}
