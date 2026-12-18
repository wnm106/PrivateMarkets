/**
 * The data fabric: a client's entity model read as one graph, and the same model as the
 * tables a two-dimensional design would use.
 *
 * It comes at two levels, both the one DataFabric shape:
 * - `types`: the Data Fabric page. A node is an entity type (Fund, Position, Security) and a
 *   line is a relationship type between two of them, placed where the data puts them: on the plane
 *   of the source behind most of its values, at the height of the date its first link began.
 * - `records`: the Data Fabric tab on a record. A node is an actual record and a line an actual
 *   link, centred on that one record.
 *
 * Plain functions of one load, no React and no database, so three readers agree: the screens draw
 * from them, publish the tabs built here as the screen data (docs/SURFACE_TABS.md), and read_surface
 * builds the same tabs when the screen is not open.
 *
 * The three dimensions it fuses are all in the load:
 * - relationships: the links between two things (`edges`), by relationship type;
 * - sources: which source supplied the values (`nodes[].sources`);
 * - time: valid dates on every link (`validFrom`, `validTo`) and the date each was recorded.
 */

/** A date with no end. */
export const OPEN_DATE = '9999-12-31';

export type GraphLevel = 'types' | 'records';

export interface KgAttribute {
  code: string;
  name: string;
  dataType: string;
  timeVarying: boolean;
  /** The record type this attribute points at, when it holds another record. */
  refDomain: string | null;
  /** Winning values of this attribute read for the records sampled. */
  values: number;
}

export interface KgDomain {
  code: string;
  name: string;
  groupName: string;
  /** The entity type this one is listed under in the catalog, when any. Not a relationship. */
  parentDomainCode: string | null;
  color: string;
  /** Records of this type: across the client at the types level, in the graph shown at the records level. */
  entities: number;
  /** The attributes the type has, those with the most values first. Capped on a client with many; see attributeCount. */
  attributes: KgAttribute[];
  /** Every attribute the type has, listed or not. */
  attributeCount: number;
  /** Of those, the ones that change over time. */
  timeVaryingCount: number;
  /** Of the rest, the ones that hold another record. */
  referenceCount: number;
}

export interface KgSourceUse {
  sourceCode: string;
  values: number;
}

export interface KgNode {
  id: string;
  code: string;
  name: string;
  domainCode: string;
  /** The first date any of its links begins. */
  since: string;
  /** Links it has across the client, not only those shown. */
  degree: number;
  /** Winning values read at the As Of date (one per attribute), and which source each came from. */
  valueCount: number;
  sources: KgSourceUse[];
  /** For an entity type: how many records it has across the client. */
  records?: number;
}

export interface KgEdge {
  id: string;
  parentId: string;
  childId: string;
  code: string;
  validFrom: string;
  validTo: string;
  /** When the link was recorded, and when it stopped being the record of it (the knowledge dates). */
  knownFrom: string;
  knownTo: string;
  /** For a relationship type: the links of that type live at the As Of date, and at each stop of the slider. */
  links?: number;
  counts?: number[];
}

export interface KgSource {
  code: string;
  name: string;
  type: string;
  rank: number | null;
  values: number;
  entities: number;
}

export interface KgLinkType {
  code: string;
  name: string;
  parentDomain: string | null;
  childDomain: string | null;
  cardinality: string;
  /** False when the type names no record types and they were read from the links themselves. */
  declared: boolean;
  links: number;
}

export interface DataFabric {
  level: GraphLevel;
  asOfDate: string;
  knowledgeDate: string | null;
  /** The record the graph was built around, when it has links. */
  focusId: string | null;
  nodes: KgNode[];
  edges: KgEdge[];
  sources: KgSource[];
  domains: KgDomain[];
  linkTypes: KgLinkType[];
  totals: {
    /** Links read for the client, as they stood at the dates. */
    linksRead: number;
    /** Records with at least one of those links. */
    entitiesLinked: number;
    /** True when the client has more links than were read. */
    truncated: boolean;
    /** Winning values read, for the records shown or sampled. */
    valuesRead: number;
    /** At the types level, the records read to see which sources supply each type. */
    sampledRecords: number;
  };
}

/**
 * One sphere of the graph: an entity type that has children in its category, with the entity
 * types listed under it that are not themselves parents; or, for a category's remaining types,
 * the category itself. Colour and shape still follow the category, so a busy category reads as
 * several smaller parent groups rather than one crowded sphere.
 */
export interface GraphCluster {
  /** Stable key: parent:<code> for a parent entity's group, group:<name> for the rest of a category. */
  key: string;
  /** What the sphere is called: the parent entity type's name, or the category name. */
  label: string;
  /** The catalog category (domain group) every type in this cluster belongs to. */
  groupName: string;
  color: string;
  /** The parent entity type whose group this is, or null for the rest of a category. */
  parentDomainCode: string | null;
  /** The entity types in this group, in the order the graph lists its domains. */
  domainCodes: string[];
}

export interface GraphClusters {
  list: GraphCluster[];
  byKey: Map<string, GraphCluster>;
  /** The cluster an entity type belongs to. */
  of: (domainCode: string) => GraphCluster;
}

const OTHER_GROUP = 'Other';

/**
 * The spheres the graph is grouped into. Within each catalog category, every entity type that
 * has one or more children (by the catalog's display parent, parent_domain_code, and only within
 * the same category) gets its own cluster with its direct children that are not parents
 * themselves. A parent that also sits under another parent still starts its own group, so the
 * hierarchy is split at every parent rather than piling a whole category into one sphere.
 * Types with no parent or children stay together in their category's group.
 */
export function graphClusters(graph: Pick<DataFabric, 'domains'>): GraphClusters {
  const domains = graph.domains;
  const byCode = new Map(domains.map((domain) => [domain.code, domain]));
  const categoryOf = (domain: Pick<KgDomain, 'groupName'>) => domain.groupName || OTHER_GROUP;
  const children = new Map<string, Set<string>>();
  for (const domain of domains) {
    const parentCode = domain.parentDomainCode;
    if (!parentCode || parentCode === domain.code) continue;
    const parent = byCode.get(parentCode);
    if (!parent || categoryOf(parent) !== categoryOf(domain)) continue;
    const held = children.get(parentCode) ?? new Set<string>();
    held.add(domain.code);
    children.set(parentCode, held);
  }

  const owner = new Map<string, GraphCluster>();
  const list: GraphCluster[] = [];
  const byKey = new Map<string, GraphCluster>();
  for (const domain of domains) {
    const parentCode = domain.parentDomainCode;
    const parent = parentCode && parentCode !== domain.code ? byCode.get(parentCode) : undefined;
    const groupedUnderParent = Boolean(parent && categoryOf(parent) === categoryOf(domain) && children.get(parent.code)?.has(domain.code));
    // A parent with children starts its own group; a child that is not itself a parent stays in its parent's group.
    const groupParent = children.has(domain.code) ? domain : groupedUnderParent ? parent : null;
    const key = groupParent ? `parent:${groupParent.code}` : `group:${categoryOf(domain)}`;
    let cluster = byKey.get(key);
    if (!cluster) {
      cluster = {
        key,
        label: groupParent ? groupParent.name : categoryOf(domain),
        groupName: categoryOf(domain),
        color: groupParent?.color ?? domain.color,
        parentDomainCode: groupParent?.code ?? null,
        domainCodes: [],
      };
      byKey.set(key, cluster);
      list.push(cluster);
    }
    cluster.domainCodes.push(domain.code);
    owner.set(domain.code, cluster);
  }
  const fallback: GraphCluster = {
    key: `group:${OTHER_GROUP}`, label: OTHER_GROUP, groupName: OTHER_GROUP, color: '#64748b', parentDomainCode: null, domainCodes: [],
  };
  return {
    list,
    byKey,
    of: (domainCode) => owner.get(domainCode) ?? byKey.get(`group:${byCode.get(domainCode)?.groupName || OTHER_GROUP}`) ?? fallback,
  };
}

/** How many entity types the busiest Show scope keeps, on the graph and on the Table schema diagram. */
export const BUSIEST_ENTITY_TYPES = 16;
export const ENTITY_SCOPE_BUSIEST = 'busiest';
export const ENTITY_SCOPE_ALL = 'all';
export const ENTITY_SCOPE_GROUP_PREFIX = 'group:';

export interface EntityScopeOption {
  value: string;
  label: string;
}

export interface EntityScopeGroup {
  group: string;
  count: number;
}

/** Entity types per catalog category (domain group), largest first, for the Show filter. */
export function entityScopeGroups(graph: Pick<DataFabric, 'domains'>): EntityScopeGroup[] {
  const counts = new Map<string, number>();
  for (const domain of graph.domains) {
    const group = domain.groupName || OTHER_GROUP;
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([group, count]) => ({ group, count }));
}

/** The Show choices shared by the Data Fabric graph and the Table schema diagram. */
export function entityScopeOptions(graph: Pick<DataFabric, 'domains'>): EntityScopeOption[] {
  return [
    { value: ENTITY_SCOPE_BUSIEST, label: `The ${Math.min(BUSIEST_ENTITY_TYPES, graph.domains.length)} busiest entity types` },
    ...entityScopeGroups(graph).map(({ group, count }) => ({
      value: `${ENTITY_SCOPE_GROUP_PREFIX}${group}`,
      label: `${group} and what it links to (${count} types)`,
    })),
    { value: ENTITY_SCOPE_ALL, label: `All ${graph.domains.length} entity types` },
  ];
}

function relationshipTouches(graph: Pick<DataFabric, 'linkTypes'>): Map<string, number> {
  const touches = new Map<string, number>();
  for (const type of graph.linkTypes) {
    if (type.parentDomain) touches.set(type.parentDomain, (touches.get(type.parentDomain) ?? 0) + 1);
    if (type.childDomain && type.childDomain !== type.parentDomain) {
      touches.set(type.childDomain, (touches.get(type.childDomain) ?? 0) + 1);
    }
  }
  return touches;
}

/**
 * The entity types a Show scope keeps: the busiest by relationship types touching them then
 * records held (capped at BUSIEST_ENTITY_TYPES), one category and the types its relationship
 * types touch, or all of them. A chosen entity type is handled by the screen and overrides this.
 */
export function entityScopeCodes(
  graph: Pick<DataFabric, 'domains' | 'linkTypes'>,
  scope: string,
): Set<string> {
  const domains = graph.domains;
  const byCode = new Map(domains.map((domain) => [domain.code, domain]));
  if (scope === ENTITY_SCOPE_ALL) return new Set(byCode.keys());
  if (scope.startsWith(ENTITY_SCOPE_GROUP_PREFIX)) {
    const group = scope.slice(ENTITY_SCOPE_GROUP_PREFIX.length);
    const seed = new Set(domains.filter((domain) => (domain.groupName || OTHER_GROUP) === group).map((domain) => domain.code));
    const keep = new Set(seed);
    for (const type of graph.linkTypes) {
      const parent = type.parentDomain ? byCode.get(type.parentDomain) : undefined;
      const child = type.childDomain ? byCode.get(type.childDomain) : undefined;
      if (!parent || !child) continue;
      if (seed.has(parent.code)) keep.add(child.code);
      if (seed.has(child.code)) keep.add(parent.code);
    }
    return keep;
  }
  const touches = relationshipTouches(graph);
  const ranked = [...domains].sort((a, b) =>
    (touches.get(b.code) ?? 0) - (touches.get(a.code) ?? 0)
    || b.entities - a.entities
    || snake(a.code).localeCompare(snake(b.code)));
  return new Set(ranked.slice(0, Math.min(BUSIEST_ENTITY_TYPES, ranked.length)).map((domain) => domain.code));
}

/** One tab as the assistant reads it. The same shape as TabPayload in apps/web/lib/view-context.ts. */
export interface KgTab {
  label: string;
  purpose: string;
  howToRead?: string;
  data: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

function parts(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The last day of the calendar quarter the date falls in. */
export function quarterEnd(date: string): string {
  const { y, m } = parts(date);
  const lastMonth = Math.floor((m - 1) / 3) * 3 + 3;
  return iso(new Date(Date.UTC(y, lastMonth, 0)));
}

/** The date a number of months earlier or later, held to the end of a shorter month. */
export function addMonths(date: string, months: number): string {
  const { y, m, d } = parts(date);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return iso(first);
}

/**
 * The dates the time slider stops at, oldest first: the quarter ends before the As Of date,
 * then the As Of date itself.
 */
export function timePoints(asOf: string, count = 8): string[] {
  const end = asOf.slice(0, 10);
  const points = [end];
  let quarter = quarterEnd(end);
  if (quarter >= end) quarter = quarterEnd(addMonths(quarter, -3));
  while (points.length < count) {
    points.unshift(quarter);
    quarter = quarterEnd(addMonths(quarter, -3));
  }
  return points;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A short label for a slider stop: "Mar '26", or "As Of" for the last. */
export function pointLabel(date: string, last: boolean): string {
  if (last) return 'As Of';
  const { y, m } = parts(date);
  return `${MONTHS[m - 1]} '${String(y).slice(2)}`;
}

/** A date as people read it: "30 Sep 2026". */
export function longDate(date: string): string {
  if (date >= OPEN_DATE) return 'open';
  const { y, m, d } = parts(date);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

// ---------------------------------------------------------------------------
// Which records to draw (the records level)
// ---------------------------------------------------------------------------

/**
 * A connected neighbourhood small enough to draw. The graph a client holds has thousands of
 * records and a few hubs with hundreds of links; the busiest records, or the focus record,
 * seed a breadth-first walk that takes each record's best-connected neighbours first, so the
 * picture is one connected piece across several record types, not a ring of unrelated hubs.
 */
export function pickNeighbourhood(
  links: ReadonlyArray<{ parentId: string; childId: string }>,
  options: { focusId?: string | null; budget?: number; seeds?: number; fanout?: number } = {},
): { ids: string[]; degree: Map<string, number> } {
  const budget = Math.max(1, options.budget ?? 120);
  const seedCount = options.seeds ?? 4;
  const fanout = options.fanout ?? 12;
  const adjacency = new Map<string, Set<string>>();
  const degree = new Map<string, number>();
  const note = (from: string, to: string) => {
    degree.set(from, (degree.get(from) ?? 0) + 1);
    const set = adjacency.get(from);
    if (set) set.add(to);
    else adjacency.set(from, new Set([to]));
  };
  for (const link of links) {
    if (link.parentId === link.childId) continue;
    note(link.parentId, link.childId);
    note(link.childId, link.parentId);
  }
  const byDegree = (a: string, b: string) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0) || a.localeCompare(b);
  const ranked = [...degree.keys()].sort(byDegree);

  const chosen = new Set<string>();
  const queue: string[] = [];
  const take = (id: string) => {
    if (chosen.size >= budget || chosen.has(id)) return false;
    chosen.add(id);
    queue.push(id);
    return true;
  };

  const focus = options.focusId && degree.has(options.focusId) ? options.focusId : null;
  if (focus) take(focus);
  else ranked.slice(0, seedCount).forEach(take);

  let cursor = 0;
  let nextSeed = 0;
  while (chosen.size < budget) {
    if (cursor >= queue.length) {
      // This piece is used up: start another from the busiest record not yet drawn.
      while (nextSeed < ranked.length && chosen.has(ranked[nextSeed])) nextSeed++;
      if (nextSeed >= ranked.length) break;
      take(ranked[nextSeed]);
      continue;
    }
    const id = queue[cursor++];
    const limit = id === focus ? Math.max(fanout, 40) : fanout;
    const neighbours = [...(adjacency.get(id) ?? [])].filter((other) => !chosen.has(other)).sort(byDegree).slice(0, limit);
    for (const other of neighbours) take(other);
  }
  return { ids: [...chosen], degree };
}

// ---------------------------------------------------------------------------
// A date's slice of the graph
// ---------------------------------------------------------------------------

export type LinkStatus = 'live' | 'new' | 'ended';

export interface SliceEdge extends KgEdge {
  /** Live at the date; new since the previous stop; or ended since it (shown only when asked). */
  status: LinkStatus;
}

export interface SliceNode extends KgNode {
  /** Links live at the date among those shown. */
  linksNow: number;
  /** The first link began after the previous stop. */
  isNew: boolean;
}

export interface GraphSlice {
  at: string;
  previous: string;
  nodes: SliceNode[];
  edges: SliceEdge[];
}

export function linkLiveAt(edge: Pick<KgEdge, 'validFrom' | 'validTo'>, date: string): boolean {
  return edge.validFrom <= date && edge.validTo >= date;
}

/**
 * The graph as it stood on a valid date. A node is in the slice when it has a link live that
 * day (or, with `includeEnded`, one that ended since the previous stop).
 */
export function sliceGraph(graph: DataFabric, at: string, previous: string, includeEnded = false): GraphSlice {
  const edges: SliceEdge[] = [];
  for (const edge of graph.edges) {
    if (linkLiveAt(edge, at)) edges.push({ ...edge, status: edge.validFrom > previous ? 'new' : 'live' });
    else if (includeEnded && linkLiveAt(edge, previous)) edges.push({ ...edge, status: 'ended' });
  }
  const counts = new Map<string, number>();
  for (const edge of edges) {
    const bump = edge.status === 'ended' ? 0 : 1;
    counts.set(edge.parentId, (counts.get(edge.parentId) ?? 0) + bump);
    counts.set(edge.childId, (counts.get(edge.childId) ?? 0) + (edge.childId === edge.parentId ? 0 : bump));
  }
  const nodes = graph.nodes
    .filter((node) => counts.has(node.id))
    .map((node): SliceNode => ({ ...node, linksNow: counts.get(node.id) ?? 0, isNew: node.since > previous }));
  return { at, previous, nodes, edges };
}

/** The stop before this one on the slider, or three months earlier for the first. */
export function previousPoint(points: readonly string[], index: number): string {
  return index > 0 ? points[index - 1] : addMonths(points[0], -3);
}

export const ENTITY_TYPE_UNKNOWN = 'Unknown type';

function domainName(graph: DataFabric, code: string | null): string {
  if (!code) return ENTITY_TYPE_UNKNOWN;
  return graph.domains.find((domain) => domain.code === code)?.name ?? code;
}

/** What a relationship means, in a sentence, from its cardinality and the two ends' names. */
export function relationshipSentence(cardinality: string, parent: string, child: string): string {
  switch (cardinality) {
    case 'MANY_TO_ONE': return `Many ${parent} records belong to one ${child}.`;
    case 'ONE_TO_MANY': return `One ${parent} has many ${child} records.`;
    case 'ONE_TO_ONE': return `Each ${parent} is linked to one ${child}, and each ${child} to one ${parent}.`;
    case 'MANY_TO_MANY': return `A ${parent} can link to many ${child} records, and a ${child} to many ${parent} records.`;
    default: return `A ${parent} is linked to ${child} records.`;
  }
}

/** What one end of a relationship holds: many records, one, or not declared. */
export type LinkEnd = 'many' | 'one' | 'unknown';

/** How a relationship type is drawn: what each end holds, and whether it is declared both ways. */
export interface LinkShape {
  parent: LinkEnd;
  child: LinkEnd;
  /** True when another relationship type joins the same two entity types the other way round. */
  twoWay: boolean;
  /** That other relationship type's code, when there is one. */
  inverse: string | null;
}

/** The ends a declared cardinality gives a relationship, parent end first. */
export function cardinalityEnds(cardinality: string): { parent: LinkEnd; child: LinkEnd } {
  switch (cardinality) {
    case 'MANY_TO_ONE': return { parent: 'many', child: 'one' };
    case 'ONE_TO_MANY': return { parent: 'one', child: 'many' };
    case 'ONE_TO_ONE': return { parent: 'one', child: 'one' };
    case 'MANY_TO_MANY': return { parent: 'many', child: 'many' };
    default: return { parent: 'unknown', child: 'unknown' };
  }
}

function widerEnd(a: LinkEnd, b: LinkEnd): LinkEnd {
  if (a === 'many' || b === 'many') return 'many';
  if (a === 'one' || b === 'one') return 'one';
  return 'unknown';
}

/**
 * The shape of every relationship type, by code. Two declared types that join the same two entity
 * types in opposite directions (Issuer to Security, and Security to Issuer) are one relationship read
 * both ways: each is two-way, and an end is many when either type says so.
 */
export function linkShapes(linkTypes: readonly KgLinkType[]): Map<string, LinkShape> {
  const byEnds = new Map<string, KgLinkType[]>();
  for (const type of linkTypes) {
    if (!type.declared || !type.parentDomain || !type.childDomain || type.parentDomain === type.childDomain) continue;
    const key = `${type.parentDomain}|${type.childDomain}`;
    byEnds.set(key, [...(byEnds.get(key) ?? []), type]);
  }
  const shapes = new Map<string, LinkShape>();
  for (const type of linkTypes) {
    const own = cardinalityEnds(type.cardinality);
    const inverse = type.declared && type.parentDomain && type.childDomain && type.parentDomain !== type.childDomain
      ? [...(byEnds.get(`${type.childDomain}|${type.parentDomain}`) ?? [])].sort((a, b) => a.code.localeCompare(b.code))[0] ?? null
      : null;
    if (!inverse) {
      shapes.set(type.code, { ...own, twoWay: false, inverse: null });
      continue;
    }
    const other = cardinalityEnds(inverse.cardinality);
    shapes.set(type.code, {
      parent: widerEnd(own.parent, other.child),
      child: widerEnd(own.child, other.parent),
      twoWay: true,
      inverse: inverse.code,
    });
  }
  return shapes;
}

/** The shape of one relationship type, or a plain one-way line when the type is not known. */
export function linkShape(shapes: ReadonlyMap<string, LinkShape>, code: string): LinkShape {
  return shapes.get(code) ?? { parent: 'unknown', child: 'unknown', twoWay: false, inverse: null };
}

/** How a relationship's line ends read, in a sentence. */
export function linkShapeSentence(shape: LinkShape, parent: string, child: string, inverseName?: string): string {
  const ends: string[] = [];
  if (shape.parent === 'many' && shape.child === 'many') ends.push(`Both ends split: many ${parent} records go with many ${child} records.`);
  else if (shape.parent === 'many') ends.push(`The line splits at ${parent}: many ${parent} records go with one ${child}.`);
  else if (shape.child === 'many') ends.push(`The line splits at ${child}: one ${parent} goes with many ${child} records.`);
  if (shape.twoWay) ends.push(`It is declared both ways${inverseName ? ` (with ${inverseName})` : ''}, so it has arrows at both ends and dots flow both ways.`);
  else ends.push(`It runs from ${parent} to ${child}, the way the arrow and the dots go.`);
  return ends.join(' ');
}

// ---------------------------------------------------------------------------
// The same model as tables
// ---------------------------------------------------------------------------

export type TableKind = 'entity' | 'history' | 'bridge' | 'values';

export interface SchemaColumn {
  name: string;
  type: string;
  key?: 'PK' | 'FK';
  /** The table a foreign key points to. */
  references?: string;
  /** Why the column exists in a table design. */
  note?: string;
}

export interface SchemaTable {
  name: string;
  kind: TableKind;
  /** What the table stores, in a line. */
  summary: string;
  columns: SchemaColumn[];
  /** Columns the table has beyond those listed. */
  moreColumns: number;
  /** The record type it holds, for an entity or history table. */
  domainCode?: string;
  /** The type's name as people read it, for an entity table. */
  title?: string;
  /** The type's group, for the diagram's colour. */
  groupName?: string;
  color?: string;
  /** Rows it would hold, or null when the graph does not say. */
  rows: number | null;
}

export interface SchemaLink {
  code: string;
  name: string;
  parentTable: string;
  childTable: string;
  parentName: string;
  childName: string;
  cardinality: string;
  /** How a table design stores it: a foreign key on one table, or a table of its own. */
  shape: 'foreign key' | 'bridge table';
  /** Where the foreign key sits, or the bridge table's name. */
  where: string;
  /** What it means, in a sentence. */
  sentence: string;
  links: number;
}

export interface SchemaFigures {
  entityTables: number;
  historyTables: number;
  bridgeTables: number;
  foreignKeys: number;
  columns: number;
  /** Attributes across the record types shown, and the sources that can supply each. */
  attributes: number;
  sources: number;
  /** Columns a wide table needs when each source keeps its own value: attributes times sources. */
  perSourceColumns: number;
  timeVaryingAttributes: number;
}

export interface SchemaQuestion {
  /** What the question is about: a record, or one record of a type. */
  subject: string;
  subjectType: string;
  /** Link tables that name this type: the queries needed to list everything linked to it. */
  linkTables: number;
  joins: number;
  /** Those link tables, each by relationship, where it is stored, and how. */
  touching: Array<{ name: string; where: string; shape: SchemaLink['shape'] }>;
  sql: string;
}

export interface SchemaModel {
  tables: SchemaTable[];
  links: SchemaLink[];
  figures: SchemaFigures;
  question: SchemaQuestion | null;
}

const SQL_TYPES: Record<string, string> = {
  TEXT: 'text', STRING: 'text', NUMBER: 'numeric', DECIMAL: 'numeric', INTEGER: 'integer', CURRENCY: 'numeric', PERCENT: 'numeric',
  DATE: 'date', DATETIME: 'timestamptz', TIMESTAMP: 'timestamptz', BOOLEAN: 'boolean', JSON: 'jsonb', LIST: 'text',
};

function sqlType(dataType: string): string {
  return SQL_TYPES[String(dataType || '').toUpperCase()] ?? 'text';
}

/** A table or column name as a table design writes it. */
export function snake(value: string): string {
  return String(value || '').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'unnamed';
}

const COLUMNS_SHOWN = 8;
const BITEMPORAL: SchemaColumn[] = [
  { name: 'valid_from', type: 'date', note: 'valid time: when it became true' },
  { name: 'valid_to', type: 'date', note: 'valid time: when it stopped being true' },
  { name: 'system_from', type: 'timestamptz', note: 'known time: when it was recorded' },
  { name: 'system_to', type: 'timestamptz', note: 'known time: when it was replaced' },
];

/**
 * The tables a two-dimensional design would use for what the graph holds. One table per record
 * type; each relationship a foreign key or, when it can be many to many, a bridge table; the
 * values that came from several sources and change over time in tables of their own. The shapes
 * follow the relationship's declared cardinality and each attribute's data type, so the picture
 * is this client's model, not a generic one.
 */
export function schemaModel(graph: DataFabric, at: string): SchemaModel {
  const tableOf = new Map(graph.domains.map((domain) => [domain.code, snake(domain.code)]));
  const nameOf = (code: string | null) => (code ? tableOf.get(code) ?? snake(code) : 'entity');
  const foreignKeys = new Map<string, SchemaColumn[]>();
  const addForeignKey = (table: string, column: SchemaColumn) => {
    foreignKeys.set(table, [...(foreignKeys.get(table) ?? []), column]);
  };

  const links: SchemaLink[] = [];
  const bridges: SchemaTable[] = [];
  for (const type of [...graph.linkTypes].sort((a, b) => b.links - a.links || a.code.localeCompare(b.code))) {
    const parentTable = nameOf(type.parentDomain);
    const childTable = nameOf(type.childDomain);
    const parentName = type.parentDomain ? domainName(graph, type.parentDomain) : 'record';
    const childName = type.childDomain ? domainName(graph, type.childDomain) : 'record';
    const known = Boolean(type.parentDomain && type.childDomain);
    const cardinality = type.cardinality || 'MANY_TO_MANY';
    const column = snake(type.code);
    let shape: SchemaLink['shape'];
    let where: string;
    if (known && cardinality === 'MANY_TO_ONE') {
      shape = 'foreign key';
      where = `${parentTable}.${column}_id`;
      addForeignKey(parentTable, { name: `${column}_id`, type: 'uuid', key: 'FK', references: `${childTable}.${childTable}_id`, note: type.name });
    } else if (known && cardinality === 'ONE_TO_MANY') {
      shape = 'foreign key';
      where = `${childTable}.${column}_id`;
      addForeignKey(childTable, { name: `${column}_id`, type: 'uuid', key: 'FK', references: `${parentTable}.${parentTable}_id`, note: type.name });
    } else {
      shape = 'bridge table';
      where = column;
      bridges.push({
        name: column,
        kind: 'bridge',
        summary: `${type.name}: one row per link, with its dates`,
        rows: type.links,
        moreColumns: 0,
        columns: [
          { name: 'parent_id', type: 'uuid', key: 'FK', references: `${parentTable}.${parentTable}_id` },
          { name: 'child_id', type: 'uuid', key: 'FK', references: `${childTable}.${childTable}_id` },
          ...BITEMPORAL,
        ],
      });
    }
    links.push({
      code: type.code, name: type.name, parentTable, childTable, parentName, childName, cardinality, shape, where,
      sentence: relationshipSentence(cardinality, parentName, childName), links: type.links,
    });
  }

  const tables: SchemaTable[] = [];
  const history: SchemaTable[] = [];
  let attributeTotal = 0;
  let timeVarying = 0;
  let referenceTotal = 0;
  for (const domain of graph.domains) {
    const table = tableOf.get(domain.code) ?? snake(domain.code);
    const plain = domain.attributes.filter((attribute) => !attribute.timeVarying);
    const changing = domain.attributes.filter((attribute) => attribute.timeVarying);
    attributeTotal += domain.attributeCount;
    timeVarying += domain.timeVaryingCount;
    referenceTotal += domain.referenceCount;
    const plainTotal = domain.attributeCount - domain.timeVaryingCount;
    const fks = foreignKeys.get(table) ?? [];
    const attributeColumns: SchemaColumn[] = plain.map((attribute) => {
      const ref = attribute.refDomain ? tableOf.get(attribute.refDomain) ?? snake(attribute.refDomain) : null;
      return ref
        ? { name: `${snake(attribute.code)}_id`, type: 'uuid', key: 'FK' as const, references: `${ref}.${ref}_id`, note: attribute.name }
        : { name: snake(attribute.code), type: sqlType(attribute.dataType), note: attribute.name };
    });
    const all: SchemaColumn[] = [
      { name: `${table}_id`, type: 'uuid', key: 'PK' },
      { name: 'entity_code', type: 'text' },
      { name: 'entity_name', type: 'text' },
      ...fks,
      ...attributeColumns,
      { name: 'updated_at', type: 'timestamptz', note: 'the only trace of time in the row' },
    ];
    const total = 4 + fks.length + Math.max(plainTotal, plain.length);
    const shown = all.slice(0, COLUMNS_SHOWN + 3);
    tables.push({
      name: table,
      kind: 'entity',
      domainCode: domain.code,
      title: domain.name,
      groupName: domain.groupName,
      color: domain.color,
      summary: `${domain.name}: one row per record, one column per attribute, one value per column`,
      columns: shown,
      moreColumns: Math.max(0, total - shown.length),
      rows: domain.entities,
    });
    if (domain.timeVaryingCount > 0) {
      const columns: SchemaColumn[] = [
        { name: `${table}_id`, type: 'uuid', key: 'FK', references: `${table}.${table}_id` },
        ...changing.map((attribute) => ({ name: snake(attribute.code), type: sqlType(attribute.dataType), note: attribute.name })),
        { name: 'valid_from', type: 'date', note: 'one row per change' },
        { name: 'valid_to', type: 'date' },
      ];
      const historyTotal = 3 + Math.max(domain.timeVaryingCount, changing.length);
      const listed = columns.slice(0, COLUMNS_SHOWN);
      history.push({
        name: `${table}_history`,
        kind: 'history',
        domainCode: domain.code,
        title: domain.name,
        groupName: domain.groupName,
        color: domain.color,
        summary: `${domain.name}: the attributes that change over time, one row per change`,
        columns: listed,
        moreColumns: Math.max(0, historyTotal - listed.length),
        rows: domain.entities,
      });
    }
  }

  const values: SchemaTable = {
    name: 'attribute_value',
    kind: 'values',
    summary: graph.level === 'types'
      ? 'Every value from every source, with both kinds of date: what the wide tables cannot hold'
      : 'Every value from every source, with both kinds of date: what the wide tables cannot hold. The graph shown reads only each attribute\'s winner.',
    rows: graph.level === 'types' ? null : graph.totals.valuesRead,
    moreColumns: 0,
    columns: [
      { name: 'entity_id', type: 'uuid', key: 'FK', references: 'entity.entity_id' },
      { name: 'attribute_id', type: 'uuid', key: 'FK', references: 'attribute.attribute_id' },
      { name: 'source_id', type: 'uuid', key: 'FK', references: 'source.source_id', note: 'which source said it' },
      { name: 'value', type: 'text' },
      { name: 'precedence_rank', type: 'integer', note: 'which source wins' },
      ...BITEMPORAL,
    ],
  };

  const all = [...tables, ...history, ...bridges, values];
  const figures: SchemaFigures = {
    entityTables: tables.length,
    historyTables: history.length,
    bridgeTables: bridges.length,
    // Keys from relationships stored as a foreign key, from attributes that hold another record, and the two ends of each bridge.
    foreignKeys:
      links.filter((link) => link.shape === 'foreign key').length +
      referenceTotal +
      history.length +
      bridges.length * 2 +
      values.columns.filter((column) => column.key === 'FK').length,
    columns: all.reduce((n, table) => n + table.columns.length + table.moreColumns, 0),
    attributes: attributeTotal,
    sources: graph.sources.length,
    perSourceColumns: attributeTotal * graph.sources.length,
    timeVaryingAttributes: timeVarying,
  };

  // The question the graph answers in one step: everything linked to a record, on a date.
  const subject = (graph.focusId && graph.nodes.find((node) => node.id === graph.focusId)) || [...graph.nodes].sort((a, b) => b.degree - a.degree)[0] || null;
  let question: SchemaQuestion | null = null;
  if (subject) {
    const touching = links.filter((link) => {
      const parent = graph.domains.find((domain) => snake(domain.code) === link.parentTable)?.code;
      const child = graph.domains.find((domain) => snake(domain.code) === link.childTable)?.code;
      return parent === subject.domainCode || child === subject.domainCode;
    });
    const linkTables = Math.max(1, touching.length);
    const example = touching[0];
    const known = graph.knowledgeDate ? `'${graph.knowledgeDate}'` : 'now()';
    const joinTable = example && example.shape === 'bridge table' ? example.where : 'link';
    const typeName = domainName(graph, subject.domainCode);
    const label = graph.level === 'types' ? `one ${typeName} record` : subject.name;
    question = {
      subject: label,
      subjectType: typeName,
      linkTables,
      joins: linkTables * 2,
      touching: touching.map((link) => ({ name: link.name, where: link.where, shape: link.shape })),
      sql: [
        `-- Everything linked to ${label}, as of ${at}, as known ${graph.knowledgeDate ?? 'now'}.`,
        `-- One query like this per link table that names the type (${linkTables}), joined with UNION ALL.`,
        'SELECT p.entity_name AS parent, l.relationship_code, c.entity_name AS child,',
        '       l.valid_from, l.valid_to',
        `FROM ${joinTable} l`,
        `JOIN entity p ON p.entity_id = l.parent_id`,
        `JOIN entity c ON c.entity_id = l.child_id`,
        `WHERE (l.parent_id = :record OR l.child_id = :record)`,
        `  AND l.valid_from <= '${at}' AND l.valid_to >= '${at}'`,
        `  AND l.system_from <= ${known} AND l.system_to > ${known};`,
        '-- Which source supplied each name and attribute is a separate join to attribute_value,',
        '-- filtered the same two ways, then ranked by precedence_rank.',
      ].join('\n'),
    };
  }

  return { tables: all, links, figures, question };
}

// ---------------------------------------------------------------------------
// What the assistant reads
// ---------------------------------------------------------------------------

export type KnowledgeTabKey = 'tableSchema' | 'dataFabric';

/** Table schema first: it is the plain picture the graph is then read against. */
export const DATA_FABRIC_TAB_INFO: Record<KnowledgeTabKey, Omit<KgTab, 'data'>> = {
  tableSchema: {
    label: 'Table schema',
    purpose: 'The client\'s entity types and relationships as the tables a two-dimensional design would need, drawn as an entity relationship diagram, and what that design costs to ask one question.',
    howToRead:
      'This is a typical design drawn from this client\'s own record types, attributes and relationship types, not tables the database holds. In the diagram each box is a record type and each line a relationship type; the markers at the ends say how many of one side go with the other. A relationship that is many to one or one to many becomes a foreign key; any other becomes a bridge table. Attributes that change over time move to a history table. Values from several sources and both kinds of date need a table of their own (attribute_value). perSourceColumns is what a wide table would need if each source kept its own column: attributes times sources. question.joins counts the joins needed to list everything linked to one record of the type, one query per link table that names it. Rows are records per type across the client.',
  },
  dataFabric: {
    label: 'Data Fabric',
    purpose: 'How the client\'s entity types, the relationships between them, the sources behind their values and time fit together, on the date chosen on the time slider.',
    howToRead:
      'A node is an entity type, not a single record, and a line is a relationship type between two types. Each type sits where the data puts it: on the plane of the source that supplied most of the values sampled for it, and at the height of the date its first link began. In the Relationships view the types are also grouped into translucent spheres: within each catalog category (group), every parent entity type that has child types listed under it (parentDomainCode) is its own sphere, with the child types that are not parents themselves; the remaining types of a category share its category sphere. Colour and shape follow the category, not the sphere. The screen\'s Show entity types filter and a chosen entity type narrow what is drawn, but entityTypeList, relationshipList and totals here cover the whole model. entityTypes and relationshipTypes are counted on the slider date (at); a relationship type is live from its first link to its last. linksOnDate counts the individual links of those relationship types live that day. Sources are read from a sample of records per type (sampledRecords), as the winning value of each attribute, so shares are indicative, not exact. timeline gives the counts at each stop of the slider, oldest first. Records are counted across the client, only links recorded by the Known date are read. Line ends follow each relationship type\'s declared cardinality: the many end splits in two where it meets the node, a one end the line runs into has an arrowhead, and dots move from parent to child. A relationship declared both ways (another relationship type joins the same two types the other way round) has arrows at both ends and dots both ways; in relationshipList twoWay marks it and ends gives what each end holds.',
  },
};

export const RECORD_GRAPH_TAB_INFO: Omit<KgTab, 'data'> = {
  label: 'Data Fabric',
  purpose: 'This record\'s own links to other records, the sources behind their values and the dates the links were true, as one graph centred on it.',
  howToRead:
    'The graph shown is only this record, the records it links to directly and the links that touch it; nothing unrelated to it is drawn, and links among the other records are left out. Totals across the client are under clientWide. In the Relationships view the records are grouped into translucent spheres by their record type\'s catalog parent (parentDomainCode) within its category: each parent type with child types and its non-parent children share a sphere, and the rest of the category shares its category sphere; colour and shape follow the category. A link is live on a date when its valid dates include it, and only links recorded by the Known date are read. entities and links are counted on the slider date (at). sources lists the sources behind the records shown, with the winning values each supplied (a record takes each attribute\'s value from its best-ranked source); multiSourceRecords are records whose winning values came from more than one source. timeline gives the counts at each stop of the slider, oldest first, and newLinks is links that began since the stop before. Line ends follow the relationship type\'s declared cardinality: the many end splits in two where it meets the record, a one end the line runs into has an arrowhead, and dots move from parent to child. A relationship declared both ways (another relationship type joins the same two types the other way round) has arrows at both ends and dots both ways; byRelationship gives each one\'s ends and twoWay.',
};

function count<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) map.set(key(item), (map.get(key(item)) ?? 0) + 1);
  return map;
}

function stopIndex(points: readonly string[], at: string): number {
  const found = points.indexOf(at);
  return found >= 0 ? found : points.length - 1;
}

/** The records-level story for one date: the figures the screen shows, as the screen derives them. */
export function recordGraphStory(graph: DataFabric, at: string): Record<string, unknown> {
  const points = timePoints(graph.asOfDate);
  const index = stopIndex(points, at);
  const slice = sliceGraph(graph, at, previousPoint(points, index));
  const domainOf = new Map(graph.nodes.map((node) => [node.id, node.domainCode]));
  const nameOf = new Map(graph.nodes.map((node) => [node.id, node.name]));
  const typeCounts = count(slice.nodes, (node) => domainName(graph, node.domainCode));
  const shapes = linkShapes(graph.linkTypes);
  const linkCounts = new Map<string, { links: number; from: string; to: string; ends: { from: LinkEnd; to: LinkEnd }; twoWay: boolean }>();
  for (const edge of slice.edges) {
    const type = graph.linkTypes.find((item) => item.code === edge.code);
    const held = linkCounts.get(edge.code);
    if (held) held.links += 1;
    else {
      const shape = linkShape(shapes, edge.code);
      linkCounts.set(edge.code, {
        links: 1,
        from: domainName(graph, type?.parentDomain ?? domainOf.get(edge.parentId) ?? null),
        to: domainName(graph, type?.childDomain ?? domainOf.get(edge.childId) ?? null),
        ends: { from: shape.parent, to: shape.child },
        twoWay: shape.twoWay,
      });
    }
  }
  const sourceName = new Map(graph.sources.map((source) => [source.code, source.name]));
  const multi = slice.nodes.filter((node) => node.sources.length > 1).length;
  const sourcedValues = new Map<string, { values: number; records: number }>();
  for (const node of slice.nodes) {
    for (const use of node.sources) {
      const held = sourcedValues.get(use.sourceCode) ?? { values: 0, records: 0 };
      held.values += use.values;
      held.records += 1;
      sourcedValues.set(use.sourceCode, held);
    }
  }

  return {
    asOf: graph.asOfDate,
    knownAt: graph.knowledgeDate ?? 'now',
    at,
    entities: slice.nodes.length,
    links: slice.edges.length,
    newLinks: slice.edges.filter((edge) => edge.status === 'new').length,
    multiSourceRecords: multi,
    clientWide: {
      linksRead: graph.totals.linksRead,
      recordsLinked: graph.totals.entitiesLinked,
      truncated: graph.totals.truncated,
      note: 'The graph shows only the record and the records it links to directly, not all of the client\'s records.',
    },
    ...(graph.focusId && nameOf.has(graph.focusId) ? { centredOn: nameOf.get(graph.focusId) } : {}),
    byEntityType: [...typeCounts].sort((a, b) => b[1] - a[1]).map(([entityType, entities]) => ({ entityType, entities })),
    byRelationship: [...linkCounts].sort((a, b) => b[1].links - a[1].links).map(([code, item]) => ({
      relationship: graph.linkTypes.find((type) => type.code === code)?.name ?? code, ...item,
    })),
    sources: [...sourcedValues]
      .sort((a, b) => b[1].values - a[1].values)
      .map(([code, item]) => ({ source: sourceName.get(code) ?? code, values: item.values, records: item.records })),
    hubs: [...slice.nodes].sort((a, b) => b.linksNow - a.linksNow || b.degree - a.degree).slice(0, 8).map((node) => ({
      record: node.name,
      entityType: domainName(graph, node.domainCode),
      linksShown: node.linksNow,
      linksInClient: node.degree,
      sources: node.sources.slice(0, 3).map((use) => sourceName.get(use.sourceCode) ?? use.sourceCode),
    })),
    timeline: points.map((date, i) => {
      const pointSlice = sliceGraph(graph, date, previousPoint(points, i));
      return {
        date,
        entities: pointSlice.nodes.length,
        links: pointSlice.edges.length,
        newLinks: pointSlice.edges.filter((edge) => edge.status === 'new').length,
      };
    }),
  };
}

/** The types-level story for one date: entity types, relationship types, sources and time. */
export function typeGraphStory(graph: DataFabric, at: string): Record<string, unknown> {
  const points = timePoints(graph.asOfDate);
  const index = stopIndex(points, at);
  const slice = sliceGraph(graph, at, previousPoint(points, index));
  const linksOn = (edge: KgEdge, stop = index) => edge.counts?.[stop] ?? 0;
  const sourceName = new Map(graph.sources.map((source) => [source.code, source.name]));
  const typeName = (code: string) => domainName(graph, code);
  const domain = new Map(graph.domains.map((item) => [item.code, item]));
  const sampled = graph.nodes.reduce((sum, node) => sum + node.valueCount, 0);
  const bySource = new Map<string, { values: number; types: number }>();
  for (const node of slice.nodes) {
    for (const use of node.sources) {
      const held = bySource.get(use.sourceCode) ?? { values: 0, types: 0 };
      held.values += use.values;
      held.types += 1;
      bySource.set(use.sourceCode, held);
    }
  }
  const sourceTotal = [...bySource.values()].reduce((sum, item) => sum + item.values, 0) || 1;
  const shapes = linkShapes(graph.linkTypes);
  const clusters = graphClusters(graph);

  return {
    asOf: graph.asOfDate,
    knownAt: graph.knowledgeDate ?? 'now',
    at,
    entityTypes: slice.nodes.length,
    relationshipTypes: slice.edges.length,
    linksOnDate: slice.edges.reduce((sum, edge) => sum + linksOn(edge), 0),
    newRelationshipTypes: slice.edges.filter((edge) => edge.status === 'new').length,
    records: slice.nodes.reduce((sum, node) => sum + (node.records ?? 0), 0),
    clientWide: {
      linksRead: graph.totals.linksRead,
      recordsLinked: graph.totals.entitiesLinked,
      truncated: graph.totals.truncated,
    },
    sampledRecords: graph.totals.sampledRecords,
    // The translucent spheres the Relationships view draws, biggest first: parent entity groups and category remainders.
    typeGroups: clusters.list
      .slice()
      .sort((a, b) => b.domainCodes.length - a.domainCodes.length || a.groupName.localeCompare(b.groupName) || a.label.localeCompare(b.label))
      .slice(0, 40)
      .map((cluster) => ({
        group: cluster.label,
        category: cluster.groupName,
        parentEntityType: cluster.parentDomainCode ? cluster.label : null,
        entityTypes: cluster.domainCodes.length,
      })),
    entityTypeList: [...slice.nodes].sort((a, b) => (b.records ?? 0) - (a.records ?? 0)).slice(0, 40).map((node) => ({
      entityType: node.name,
      group: domain.get(node.domainCode)?.groupName ?? '',
      groupedUnder: clusters.of(node.domainCode).parentDomainCode ? clusters.of(node.domainCode).label : null,
      records: node.records ?? 0,
      relationshipTypes: node.linksNow,
      linksTouching: node.degree,
      firstLinkBegan: node.since,
      mainSources: node.sources.slice(0, 3).map((use) => sourceName.get(use.sourceCode) ?? use.sourceCode),
      attributes: domain.get(node.domainCode)?.attributeCount ?? 0,
    })),
    relationshipList: [...slice.edges].sort((a, b) => linksOn(b) - linksOn(a)).slice(0, 40).map((edge) => ({
      relationship: graph.linkTypes.find((type) => type.code === edge.code)?.name ?? edge.code,
      from: typeName(edge.parentId),
      to: typeName(edge.childId),
      cardinality: graph.linkTypes.find((type) => type.code === edge.code)?.cardinality ?? '',
      ends: { from: linkShape(shapes, edge.code).parent, to: linkShape(shapes, edge.code).child },
      twoWay: linkShape(shapes, edge.code).twoWay,
      linksOnDate: linksOn(edge),
      firstLinkBegan: edge.validFrom,
      status: edge.status,
    })),
    sources: [...bySource]
      .sort((a, b) => b[1].values - a[1].values)
      .map(([code, item]) => ({ source: sourceName.get(code) ?? code, entityTypes: item.types, sharePct: Math.round((item.values / sourceTotal) * 100) })),
    timeline: points.map((date, i) => {
      const pointSlice = sliceGraph(graph, date, previousPoint(points, i));
      return {
        date,
        entityTypes: pointSlice.nodes.length,
        relationshipTypes: pointSlice.edges.length,
        links: pointSlice.edges.reduce((sum, edge) => sum + linksOn(edge, i), 0),
        newRelationshipTypes: pointSlice.edges.filter((edge) => edge.status === 'new').length,
      };
    }),
    ...(sampled === 0 ? { note: 'No source values were read for the sampled records.' } : {}),
  };
}

/** The table schema tab's story: the tables, how each relationship is stored, and what the question costs. */
export function schemaStory(graph: DataFabric, at: string): Record<string, unknown> {
  const model = schemaModel(graph, at);
  return {
    asOf: graph.asOfDate,
    knownAt: graph.knowledgeDate ?? 'now',
    figures: model.figures,
    // The busiest tables first, so a capped list keeps the ones that matter.
    tables: [...model.tables].sort((a, b) => (b.rows ?? -1) - (a.rows ?? -1)).slice(0, 40).map((table) => ({
      table: table.name,
      kind: table.kind,
      columns: table.columns.length + table.moreColumns,
      rows: table.rows,
      keys: table.columns.filter((column) => column.key).slice(0, 6).map((column) => `${column.name}${column.references ? ` -> ${column.references}` : ''}`),
    })),
    relationships: model.links.slice(0, 50).map((link) => ({
      relationship: link.name,
      from: link.parentName,
      to: link.childName,
      cardinality: link.cardinality,
      meaning: link.sentence,
      storedAs: link.shape,
      where: link.where,
      links: link.links,
    })),
    ...(model.question ? { question: { about: model.question.subject, type: model.question.subjectType, linkTables: model.question.linkTables, joins: model.question.joins, sql: model.question.sql } } : {}),
  };
}

/**
 * Both tabs of the Data Fabric page for the assistant. Null while the graph has not loaded,
 * so the assistant says so and does not guess.
 */
export function dataFabricTabs(graph: DataFabric | null, at: string | null): Record<KnowledgeTabKey, KgTab> {
  const when = graph ? (at ?? graph.asOfDate) : null;
  return {
    tableSchema: { ...DATA_FABRIC_TAB_INFO.tableSchema, data: graph && when ? schemaStory(graph, when) : null },
    dataFabric: { ...DATA_FABRIC_TAB_INFO.dataFabric, data: graph && when ? typeGraphStory(graph, when) : null },
  };
}

/** The Data Fabric tab on a record. */
export function recordGraphTab(graph: DataFabric | null, at: string | null): KgTab {
  return { ...RECORD_GRAPH_TAB_INFO, data: graph ? recordGraphStory(graph, at ?? graph.asOfDate) : null };
}

export const KNOWN_ON_OPEN = 'The figures are read when the tab is opened.';
