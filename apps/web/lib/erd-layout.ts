import type { SchemaColumn, SchemaLink, SchemaModel } from '@tapestrai/graphql/src/lib/knowledge-graph-model';

/**
 * Where each table and relationship of the table schema goes on the entity relationship diagram.
 *
 * A layered layout, so the diagram reads as a flow: a relationship runs from its parent entity type
 * on the left to its child on the right (many Positions to one Fund puts Position left of Fund), so
 * every line leaves a box on the right and enters the next on the left. Boxes are ordered inside
 * each column to cut crossings, and a line that spans more than one column passes through a
 * reserved slot in each column it crosses, so it runs between boxes, never behind one. A relationship
 * that would turn the flow back on itself is drawn the other way round. Entity types with no
 * relationship to the others are laid out as their own groups, stacked.
 *
 * Pure, so it can be tested. The diagram it draws is panned and zoomed by the user; the layout does
 * not depend on the space it is shown in.
 */

export const BOX_WIDTH = 250;
export const HEADER_HEIGHT = 40;
export const ROW_HEIGHT = 20;
export const BOX_PAD = 8;
/** Columns shown in a box: the key, the foreign keys, then the busiest attributes. */
export const ROWS_SHOWN = 6;
const LAYER_GAP = 120;
const ITEM_GAP = 30;
const DUMMY_HEIGHT = 16;
const GROUP_GAP = 64;
const MARGIN = 24;

export type Marker = 'one' | 'many';

export interface ErdRow {
  name: string;
  type: string;
  key?: SchemaColumn['key'];
}

export interface ErdBox {
  /** The table's name. */
  name: string;
  /** The record type, as people read it. */
  title: string;
  groupName: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rows: ErdRow[];
  /** Columns beyond those drawn. */
  more: number;
  /** Rows the table would hold, or null. */
  records: number | null;
  /** Relationships that touch it. */
  degree: number;
  hasHistory: boolean;
  /** The column it sits in, counted from the left. */
  layer: number;
}

export interface Anchor {
  x: number;
  y: number;
  /** The direction the line leaves the box in. */
  nx: number;
  ny: number;
}

export interface ErdLine {
  code: string;
  name: string;
  from: string;
  to: string;
  /** SVG path from the parent table to the child table. */
  path: string;
  start: Anchor;
  end: Anchor;
  /** What sits at the parent end and at the child end. */
  parentMarker: Marker;
  childMarker: Marker;
  mid: { x: number; y: number };
  bridge: boolean;
  self: boolean;
  link: SchemaLink;
}

export interface ErdLayout {
  width: number;
  height: number;
  boxes: ErdBox[];
  lines: ErdLine[];
}

/** What is at each end of a relationship: the many side has a crow's foot, the one side a bar. */
export function markersFor(cardinality: string): { parent: Marker; child: Marker } {
  switch (cardinality) {
    case 'MANY_TO_ONE': return { parent: 'many', child: 'one' };
    case 'ONE_TO_MANY': return { parent: 'one', child: 'many' };
    case 'ONE_TO_ONE': return { parent: 'one', child: 'one' };
    default: return { parent: 'many', child: 'many' };
  }
}

/** An SVG path for the mark at the end of a line: a bar for one, a crow's foot for many. */
export function markerPath(marker: Marker, anchor: Anchor): string {
  const { x, y, nx, ny } = anchor;
  // The line leaves along (nx, ny); the mark sits just outside the box and spreads across (tx, ty).
  const tx = -ny;
  const ty = nx;
  if (marker === 'one') {
    const ox = x + nx * 11;
    const oy = y + ny * 11;
    return `M${ox + tx * 6} ${oy + ty * 6}L${ox - tx * 6} ${oy - ty * 6}`;
  }
  const fx = x + nx * 14;
  const fy = y + ny * 14;
  return `M${fx} ${fy}L${x + tx * 7} ${y + ty * 7}M${fx} ${fy}L${x} ${y}M${fx} ${fy}L${x - tx * 7} ${y - ty * 7}`;
}

const HOUSEKEEPING = new Set(['entity_code', 'entity_name', 'updated_at']);

function boxHeight(rows: number, more: number): number {
  return HEADER_HEIGHT + rows * ROW_HEIGHT + (more > 0 ? ROW_HEIGHT : 0) + BOX_PAD;
}

/** The columns a box draws: the key first, then the foreign keys, then the rest, up to ROWS_SHOWN. */
export function boxRows(columns: SchemaColumn[]): ErdRow[] {
  const key = columns.filter((column) => column.key === 'PK');
  const foreign = columns.filter((column) => column.key === 'FK');
  const rest = columns.filter((column) => !column.key && !HOUSEKEEPING.has(column.name));
  return [...key, ...foreign, ...rest].slice(0, ROWS_SHOWN).map((column) => ({ name: column.name, type: column.type, key: column.key }));
}

interface Point { x: number; y: number }

/** A smooth path through points, level where it meets each one, so it leaves and enters a box square on. */
function throughPoints(points: Point[]): string {
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const half = (b.x - a.x) / 2;
    d += `C${a.x + half} ${a.y} ${b.x - half} ${b.y} ${b.x} ${b.y}`;
  }
  return d;
}

interface Route {
  link: SchemaLink;
  /** The box the drawn flow starts at and the one it ends at: the parent and child, or the reverse. */
  a: string;
  b: string;
  reversed: boolean;
  /** The reserved slots in the columns between them, in flow order. */
  chain: string[];
}

interface Placed {
  layer: Map<string, number>;
  /** Centre of every item, boxes and slots, in the group's own coordinates. */
  centre: Map<string, number>;
  routes: Route[];
  columns: number;
  top: number;
  bottom: number;
}

/** Lays out one connected group of entity types. */
function layoutGroup(names: string[], links: SchemaLink[], heights: Map<string, number>): Placed {
  // Break cycles: a relationship that closes one is drawn the other way round, so the flow stays one way.
  const out = new Map<string, Array<{ link: SchemaLink; to: string }>>(names.map((name) => [name, []]));
  const incoming = new Map<string, number>(names.map((name) => [name, 0]));
  for (const link of links) {
    out.get(link.parentTable)!.push({ link, to: link.childTable });
    incoming.set(link.childTable, (incoming.get(link.childTable) ?? 0) + 1);
  }
  const reversed = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>(names.map((name) => [name, 0]));
  const visit = (name: string) => {
    state.set(name, 1);
    for (const { link, to } of out.get(name)!) {
      if (state.get(to) === 1) reversed.add(link.code);
      else if (state.get(to) === 0) visit(to);
    }
    state.set(name, 2);
  };
  for (const name of [...names].sort((x, y) => (incoming.get(x) ?? 0) - (incoming.get(y) ?? 0) || x.localeCompare(y))) {
    if (state.get(name) === 0) visit(name);
  }

  const routes: Route[] = links.map((link) => {
    const flip = reversed.has(link.code);
    return { link, a: flip ? link.childTable : link.parentTable, b: flip ? link.parentTable : link.childTable, reversed: flip, chain: [] };
  });

  // Columns: each box sits one column right of the furthest left of the boxes that flow into it.
  const succ = new Map<string, string[]>(names.map((name) => [name, []]));
  const pred = new Map<string, string[]>(names.map((name) => [name, []]));
  for (const route of routes) {
    succ.get(route.a)!.push(route.b);
    pred.get(route.b)!.push(route.a);
  }
  const layer = new Map<string, number>(names.map((name) => [name, 0]));
  const waiting = new Map<string, number>(names.map((name) => [name, pred.get(name)!.length]));
  const ready = names.filter((name) => waiting.get(name) === 0).sort();
  while (ready.length) {
    const name = ready.shift()!;
    for (const next of succ.get(name)!) {
      layer.set(next, Math.max(layer.get(next)!, layer.get(name)! + 1));
      waiting.set(next, waiting.get(next)! - 1);
      if (waiting.get(next) === 0) ready.push(next);
    }
  }
  // A box nothing flows into stands next to what it flows into, not as far left as the longest chain.
  for (const name of names) {
    if (pred.get(name)!.length === 0 && succ.get(name)!.length > 0) {
      layer.set(name, Math.min(...succ.get(name)!.map((next) => layer.get(next)!)) - 1);
    }
  }
  const lowest = Math.min(...names.map((name) => layer.get(name)!));
  for (const name of names) layer.set(name, layer.get(name)! - lowest);

  // A line that crosses columns reserves a slot in each, so it is routed between boxes.
  const size = new Map(heights);
  for (const route of routes) {
    const span = layer.get(route.b)! - layer.get(route.a)!;
    for (let step = 1; step < span; step++) {
      const id = `~${route.link.code}~${step}`;
      layer.set(id, layer.get(route.a)! + step);
      size.set(id, DUMMY_HEIGHT);
      route.chain.push(id);
    }
  }
  const columns = Math.max(...[...layer.values()]) + 1;
  const items = [...layer.keys()];
  const into = new Map<string, string[]>(items.map((id) => [id, []]));
  const outOf = new Map<string, string[]>(items.map((id) => [id, []]));
  for (const route of routes) {
    const path = [route.a, ...route.chain, route.b];
    for (let i = 1; i < path.length; i++) {
      outOf.get(path[i - 1])!.push(path[i]);
      into.get(path[i])!.push(path[i - 1]);
    }
  }

  // Order inside each column, to cut crossings: sweep, placing each item at the average place of what it joins.
  const column: string[][] = Array.from({ length: columns }, () => []);
  for (const id of [...items].sort((x, y) => (outOf.get(y)!.length + into.get(y)!.length) - (outOf.get(x)!.length + into.get(x)!.length) || x.localeCompare(y))) {
    column[layer.get(id)!].push(id);
  }
  const place = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
  const sweep = (index: number, from: Map<string, string[]>, beside: string[]) => {
    const where = place(beside);
    const here = column[index];
    const mean = new Map(here.map((id, i) => {
      const near = from.get(id)!.map((other) => where.get(other)!).filter((value) => value !== undefined);
      return [id, near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : i] as [string, number];
    }));
    column[index] = [...here].sort((x, y) => mean.get(x)! - mean.get(y)! || here.indexOf(x) - here.indexOf(y));
  };
  for (let round = 0; round < 8; round++) {
    for (let i = 1; i < columns; i++) sweep(i, into, column[i - 1]);
    for (let i = columns - 2; i >= 0; i--) sweep(i, outOf, column[i + 1]);
  }

  // Heights: stack each column, then pull items towards the middle of what they join without overlapping.
  const centre = new Map<string, number>();
  for (const ids of column) {
    let y = 0;
    for (const id of ids) {
      centre.set(id, y + size.get(id)! / 2);
      y += size.get(id)! + ITEM_GAP;
    }
  }
  const settle = (ids: string[], from: Map<string, string[]>) => {
    if (!ids.length) return;
    const want = ids.map((id) => {
      const near = from.get(id)!.map((other) => centre.get(other)!);
      return near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : centre.get(id)!;
    });
    const placed = [...want];
    for (let i = 1; i < ids.length; i++) {
      placed[i] = Math.max(placed[i], placed[i - 1] + (size.get(ids[i - 1])! + size.get(ids[i])!) / 2 + ITEM_GAP);
    }
    const drift = want.reduce((sum, value, i) => sum + (value - placed[i]), 0) / ids.length;
    ids.forEach((id, i) => centre.set(id, placed[i] + drift));
  };
  for (let round = 0; round < 8; round++) {
    for (let i = 1; i < columns; i++) settle(column[i], into);
    for (let i = columns - 2; i >= 0; i--) settle(column[i], outOf);
  }
  const top = Math.min(...items.map((id) => centre.get(id)! - size.get(id)! / 2));
  const bottom = Math.max(...items.map((id) => centre.get(id)! + size.get(id)! / 2));
  return { layer, centre, routes, columns, top, bottom };
}

export function erdLayout(model: SchemaModel): ErdLayout {
  const entities = model.tables.filter((table) => table.kind === 'entity');
  const history = new Set(model.tables.filter((table) => table.kind === 'history').map((table) => table.domainCode));
  const byName = new Map(entities.map((table) => [table.name, table]));
  const links = model.links.filter((link) => byName.has(link.parentTable) && byName.has(link.childTable));
  const joins = links.filter((link) => link.parentTable !== link.childTable);
  const selfLinks = links.filter((link) => link.parentTable === link.childTable);

  const degree = new Map<string, number>(entities.map((table) => [table.name, 0]));
  for (const link of links) {
    degree.set(link.parentTable, (degree.get(link.parentTable) ?? 0) + 1);
    if (link.childTable !== link.parentTable) degree.set(link.childTable, (degree.get(link.childTable) ?? 0) + 1);
  }
  const drawn = new Map(entities.map((table) => {
    const rows = boxRows(table.columns);
    const housekeeping = table.columns.filter((column) => HOUSEKEEPING.has(column.name)).length;
    const more = Math.max(0, table.columns.length + table.moreColumns - rows.length - housekeeping);
    return [table.name, { rows, more, h: boxHeight(rows.length, more) }];
  }));
  const heights = new Map([...drawn].map(([name, value]) => [name, value.h]));

  // Groups of entity types joined to each other, the largest first.
  const group = new Map<string, string>(entities.map((table) => [table.name, table.name]));
  const root = (name: string): string => {
    let at = name;
    while (group.get(at) !== at) at = group.get(at)!;
    return at;
  };
  for (const link of joins) group.set(root(link.parentTable), root(link.childTable));
  const members = new Map<string, string[]>();
  for (const table of entities) members.set(root(table.name), [...(members.get(root(table.name)) ?? []), table.name]);
  const groups = [...members.values()].sort((x, y) => y.length - x.length || x[0].localeCompare(y[0]));

  const boxes: ErdBox[] = [];
  const routed: Route[] = [];
  const slotAt = new Map<string, Point>();
  let cursor = MARGIN;
  let width = 0;
  for (const names of groups) {
    const set = new Set(names);
    const inside = joins.filter((link) => set.has(link.parentTable));
    const placed = layoutGroup(names, inside, heights);
    const offsetY = cursor - placed.top;
    const columnX = (layer: number) => MARGIN + layer * (BOX_WIDTH + LAYER_GAP);
    for (const name of names) {
      const table = byName.get(name)!;
      const shape = drawn.get(name)!;
      boxes.push({
        name,
        title: table.title ?? name,
        groupName: table.groupName ?? '',
        color: table.color ?? '#64748b',
        x: columnX(placed.layer.get(name)!),
        y: placed.centre.get(name)! + offsetY - shape.h / 2,
        w: BOX_WIDTH,
        h: shape.h,
        rows: shape.rows,
        more: shape.more,
        records: table.rows,
        degree: degree.get(name) ?? 0,
        hasHistory: history.has(table.domainCode),
        layer: placed.layer.get(name)!,
      });
    }
    for (const route of placed.routes) {
      route.chain.forEach((id) => slotAt.set(id, { x: columnX(placed.layer.get(id)!), y: placed.centre.get(id)! + offsetY }));
      routed.push(route);
    }
    width = Math.max(width, MARGIN + placed.columns * BOX_WIDTH + (placed.columns - 1) * LAYER_GAP + MARGIN);
    cursor += placed.bottom - placed.top + GROUP_GAP;
  }
  const height = Math.max(160, cursor - GROUP_GAP + MARGIN);
  const box = new Map(boxes.map((item) => [item.name, item]));

  // Where each line meets its boxes: lines on one side of a box are spread down it in the order of where they lead.
  type Side = 'left' | 'right';
  interface Port { code: string; end: 'a' | 'b'; side: Side; box: string; lead: number }
  const ports: Port[] = [];
  const centreOf = (name: string) => box.get(name)!.y + box.get(name)!.h / 2;
  for (const route of routed) {
    const firstSlot = route.chain[0] ? slotAt.get(route.chain[0])!.y : centreOf(route.b);
    const lastSlot = route.chain.length ? slotAt.get(route.chain[route.chain.length - 1])!.y : centreOf(route.a);
    ports.push({ code: route.link.code, end: 'a', side: 'right', box: route.a, lead: firstSlot });
    ports.push({ code: route.link.code, end: 'b', side: 'left', box: route.b, lead: lastSlot });
  }
  selfLinks.forEach((link, i) => {
    ports.push({ code: link.code, end: 'a', side: 'right', box: link.parentTable, lead: centreOf(link.parentTable) - 1 + i * 0.01 });
    ports.push({ code: link.code, end: 'b', side: 'right', box: link.parentTable, lead: centreOf(link.parentTable) + 1 + i * 0.01 });
  });
  const anchors = new Map<string, Anchor>();
  const sides = new Map<string, Port[]>();
  for (const port of ports) sides.set(`${port.box}|${port.side}`, [...(sides.get(`${port.box}|${port.side}`) ?? []), port]);
  for (const list of sides.values()) {
    list.sort((x, y) => x.lead - y.lead);
    const target = box.get(list[0].box)!;
    const lo = target.y + 14;
    const hi = target.y + target.h - 12;
    list.forEach((port, index) => {
      const y = list.length === 1 ? target.y + HEADER_HEIGHT / 2 + 6 : lo + ((index + 1) * (hi - lo)) / (list.length + 1);
      anchors.set(`${port.code}|${port.end}`, {
        x: port.side === 'right' ? target.x + target.w : target.x,
        y,
        nx: port.side === 'right' ? 1 : -1,
        ny: 0,
      });
    });
  }

  const lines: ErdLine[] = [];
  for (const route of routed) {
    const { link } = route;
    const marks = markersFor(link.cardinality);
    const fromA = anchors.get(`${link.code}|a`)!;
    const toB = anchors.get(`${link.code}|b`)!;
    // Across each column it crosses the line runs level, in its own slot between that column's boxes.
    const middle = route.chain.flatMap((id) => { const slot = slotAt.get(id)!; return [slot, { x: slot.x + BOX_WIDTH, y: slot.y }]; });
    const flow: Point[] = [fromA, ...middle, toB];
    // The parent is where the flow starts, unless the relationship was turned round to keep the flow one way.
    const points = route.reversed ? [...flow].reverse() : flow;
    const start = route.reversed ? toB : fromA;
    const end = route.reversed ? fromA : toB;
    const mid = points.length > 2 ? points[Math.floor(points.length / 2)] : { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
    lines.push({
      code: link.code, name: link.name, from: link.parentTable, to: link.childTable, path: throughPoints(points), start, end,
      parentMarker: marks.parent, childMarker: marks.child, mid, bridge: link.shape === 'bridge table', self: false, link,
    });
  }
  for (const link of selfLinks) {
    const marks = markersFor(link.cardinality);
    const start = anchors.get(`${link.code}|a`)!;
    const end = anchors.get(`${link.code}|b`)!;
    // A type related to itself loops out of the right side and back.
    const path = `M${start.x} ${start.y}C${start.x + 56} ${start.y} ${end.x + 56} ${end.y} ${end.x} ${end.y}`;
    lines.push({
      code: link.code, name: link.name, from: link.parentTable, to: link.childTable, path, start, end,
      parentMarker: marks.parent, childMarker: marks.child, mid: { x: start.x + 44, y: (start.y + end.y) / 2 }, bridge: link.shape === 'bridge table', self: true, link,
    });
  }
  // A loop reaches past the box; keep it inside the drawing.
  const loops = lines.filter((line) => line.self).length ? 64 : 0;
  return { width: Math.max(width + loops, BOX_WIDTH + MARGIN * 2), height, boxes, lines };
}
