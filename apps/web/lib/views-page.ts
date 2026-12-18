/**
 * Tools, Views (/views): the one place views, population filters and scope
 * filters (view scopes) are built. The kind shown is in the URL (?kind=), and so
 * is the item chosen in its tree: ?type= and ?view= for a view, ?filter= and
 * ?tab= for a population filter, ?scope= for a scope filter.
 */

export const VIEWS_PATH = '/views';

export type ViewsKind = 'views' | 'filters' | 'scopes';

export const VIEWS_KINDS: ReadonlyArray<{ kind: ViewsKind; label: string; purpose: string }> = [
  {
    kind: 'views',
    label: 'Views',
    purpose: 'Saved data tables for one entity type: the attributes shown, from the record and its related records, how rows are grouped and totalled, their order, the population filter they open with, and their presentation: a filter tree, conditional column sets, KPI cards, cell highlights and row detail.',
  },
  {
    kind: 'filters',
    label: 'Population filters',
    purpose: 'Saved conditions that select records of one entity type. A view opens with one; a certified one can join a scope filter.',
  },
  {
    kind: 'scopes',
    label: 'Scope filters',
    purpose: 'View scopes: a named set of certified population filters, one per entity type, that narrows the lists people see by default. Each role can open with one.',
  },
];

/** The kind named in the URL; Views when none or an unknown one is named. */
export function viewsKind(value: string | null | undefined): ViewsKind {
  return VIEWS_KINDS.some((item) => item.kind === value) ? (value as ViewsKind) : 'views';
}

function href(params: Record<string, string | null | undefined>): string {
  const url = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) url.set(key, value);
  return `${VIEWS_PATH}?${url}`;
}

/** The kind's own page, with nothing chosen in its tree. */
export function kindHref(kind: ViewsKind): string {
  return href({ kind });
}

/** An entity type's views, opened on one view when given. */
export function viewHref(domainCode: string, viewId?: string | null): string {
  return href({ kind: 'views', type: domainCode, view: viewId });
}

export function filterHref(filterId: string, tab?: string | null): string {
  return href({ kind: 'filters', filter: filterId, tab });
}

export function scopeHref(scopeId: string): string {
  return href({ kind: 'scopes', scope: scopeId });
}

/** Where an old link to Admin, Clients, Users & Roles, View Scopes now goes. */
export function legacyScopesHref(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get('tab') !== 'view-scopes') return null;
  const scope = params.get('scope');
  return scope ? scopeHref(scope) : kindHref('scopes');
}

/** Entity types for the Views tree: active ones, by name, narrowed by a search. */
export function viewTypes<T extends { domainCode: string; domainName: string; isActive: boolean }>(types: readonly T[], search: string): T[] {
  const needle = search.trim().toLowerCase();
  return types
    .filter((type) => type.isActive)
    .filter((type) => !needle || type.domainName.toLowerCase().includes(needle) || type.domainCode.toLowerCase().includes(needle))
    .sort((a, b) => a.domainName.localeCompare(b.domainName));
}

export interface ViewTreeItem {
  id: string;
  domainCode: string;
  viewName: string;
  displayOrder?: number | null;
}

export interface ViewTreeGroup<T extends { domainCode: string; domainName: string; isActive: boolean }> {
  type: T;
  views: ViewTreeItem[];
}

/**
 * The Views tree: only active entity types that have at least one saved view,
 * each with its views. A search narrows by entity type or view name; matching
 * an entity keeps all its views.
 */
export function viewTreeGroups<T extends { domainCode: string; domainName: string; isActive: boolean }>(
  types: readonly T[],
  views: readonly ViewTreeItem[],
  search: string,
): Array<ViewTreeGroup<T>> {
  const needle = search.trim().toLowerCase();
  const active = types.filter((type) => type.isActive);
  const byDomain = new Map<string, ViewTreeItem[]>();
  for (const view of views) {
    const list = byDomain.get(view.domainCode) || [];
    list.push(view);
    byDomain.set(view.domainCode, list);
  }
  return active
    .map((type) => {
      const own = (byDomain.get(type.domainCode) || [])
        .slice()
        .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || a.viewName.localeCompare(b.viewName));
      if (!own.length) return null;
      const typeMatches = !needle || type.domainName.toLowerCase().includes(needle) || type.domainCode.toLowerCase().includes(needle);
      const shownViews = typeMatches ? own : own.filter((view) => view.viewName.toLowerCase().includes(needle));
      if (!typeMatches && !shownViews.length) return null;
      return { type, views: shownViews };
    })
    .filter((group): group is ViewTreeGroup<T> => group !== null)
    .sort((a, b) => a.type.domainName.localeCompare(b.type.domainName));
}
