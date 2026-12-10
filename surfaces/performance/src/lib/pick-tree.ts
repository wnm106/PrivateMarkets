/**
 * The trees the Explore pickers open on, and how a set of ticked items becomes a selection.
 * Server-safe (no React). Funds sit under their family; deals under their industry; industries
 * are one level. Ticking a heading ticks everything under it.
 */
import type { Book } from './data';
import type { Pick } from './adhoc';

export interface PickNode {
  /** Unique within the tree. */
  key: string;
  label: string;
  /** The value this row selects itself. A heading (a family over its vehicles, an industry over its deals) has none. */
  value: string | null;
  children: PickNode[];
}

/** Every value a node selects: its own and its children's. */
export function nodeValues(node: PickNode): string[] {
  return [...(node.value ? [node.value] : []), ...node.children.flatMap(nodeValues)];
}

export const treeValues = (tree: PickNode[]): string[] => [...new Set(tree.flatMap(nodeValues))];

const byLabel = (a: PickNode, b: PickNode) => a.label.localeCompare(b.label);

/**
 * Fund families with their vehicles. Only funds the book measures are offered. A family with
 * vehicles is a heading (ticking it ticks them); if the family also holds records itself, it is
 * listed among its vehicles. A fund with no vehicles is a row of its own.
 */
export function fundTree(book: Book): PickNode[] {
  const groups = book.windows[0]?.groups ?? [];
  const asFund = new Set(groups.filter((g) => g.dimension === 'FUND').map((g) => g.key));
  const measured = new Set([...asFund, ...groups.filter((g) => g.dimension === 'FAMILY').map((g) => g.key)]);
  const name = (id: string) => book.funds.find((f) => f.id === id)?.name || 'Fund family';
  const families = new Map<string, PickNode[]>();
  for (const f of book.funds) {
    const familyId = f.familyId || f.id;
    if (!measured.has(f.id)) continue;
    const children = families.get(familyId) ?? [];
    if (f.id !== familyId) children.push({ key: f.id, label: f.name, value: f.id, children: [] });
    families.set(familyId, children);
  }
  return [...families.entries()].map(([id, children]): PickNode => {
    if (!children.length) return { key: id, label: name(id), value: id, children: [] };
    const own = asFund.has(id) ? [{ key: id, label: `${name(id)} (held directly)`, value: id, children: [] }] : [];
    return { key: `family:${id}`, label: name(id), value: null, children: [...own, ...children.sort(byLabel)] };
  }).sort(byLabel);
}

/** Deals under their industry. */
export function dealTree(book: Book): PickNode[] {
  const industries = new Map<string, PickNode>();
  for (const d of book.deals) {
    const industry = d.sector || 'No industry';
    const node = industries.get(industry) ?? { key: `industry:${industry}`, label: industry, value: null, children: [] };
    node.children.push({ key: d.id, label: d.name, value: d.id, children: [] });
    industries.set(industry, node);
  }
  return [...industries.values()].map((n) => ({ ...n, children: n.children.sort(byLabel) })).sort(byLabel);
}

export function sectorTree(book: Book): PickNode[] {
  return book.sectors.map((s) => ({ key: s, label: s, value: s, children: [] }));
}

/** The values a selection ticks, out of every value the tree offers. */
export function tickedOf(pick: Pick, all: string[]): Set<string> {
  if (pick.mode === 'all') return new Set(all);
  const listed = new Set(pick.values);
  return new Set(pick.mode === 'only' ? all.filter((v) => listed.has(v)) : all.filter((v) => !listed.has(v)));
}

/**
 * The selection a set of ticked values stands for. Everything ticked is all; otherwise the
 * shorter list is kept, as only these or all except these. Nothing ticked is only, with none.
 */
export function pickOf(ticked: Set<string>, all: string[]): Pick {
  const on = all.filter((v) => ticked.has(v));
  const off = all.filter((v) => !ticked.has(v));
  if (!off.length) return { mode: 'all', values: [] };
  if (on.length <= off.length) return { mode: 'only', values: on };
  return { mode: 'except', values: off };
}

/** A selection that keeps nothing: only these, with none chosen. */
export const isEmptyPick = (pick: Pick) => pick.mode === 'only' && pick.values.length === 0;
/** The first picker left with nothing ticked, by name, or null. Nothing is measured until one is ticked. */
export function emptyPick(spec: { funds: Pick; deals: Pick; sectors: Pick }): 'funds' | 'deals' | 'sectors' | null {
  return isEmptyPick(spec.funds) ? 'funds' : isEmptyPick(spec.deals) ? 'deals' : isEmptyPick(spec.sectors) ? 'sectors' : null;
}

/** The tree cut down to what matches a search. A parent that matches keeps all its children. */
export function filterTree(tree: PickNode[], query: string): PickNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return tree;
  const out: PickNode[] = [];
  for (const node of tree) {
    if (node.label.toLowerCase().includes(q)) { out.push(node); continue; }
    const children = filterTree(node.children, q);
    if (children.length) out.push({ ...node, children });
  }
  return out;
}
