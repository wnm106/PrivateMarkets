/**
 * The ownership diagram on Fund > Structure (docs/FUND_ACCOUNTING.md, section 3). Pure: every entity
 * joined to the fund by holdings, any number of levels up or down, set in rows with each holder above
 * what it holds, and one edge for each holding with the share and method. Read from the close order's
 * story, which already walks the family both ways.
 */
import type { CloseOrderStory } from './close-order';

export interface DiagramBox { id: string; name: string; isThisFund: boolean; standingLabel: string; canOpen: boolean; ownedByFund: number | null }
export interface DiagramEdge { from: string; to: string; holder: string; investee: string; sharePercent: number; methodLabel: string }

/** Rows top to bottom: an entity sits one row above the highest of the entities it holds, so feeders are above the master and an SPV below its blocker. */
export function structureDiagram(story: CloseOrderStory | null | undefined) {
  if (!story || story.steps.length <= 1) return null;
  const edges: DiagramEdge[] = story.steps.flatMap((row) => row.holds.map((item) => ({ from: row.id, to: item.investeeId, holder: row.name, investee: item.investee, sharePercent: item.sharePercent, methodLabel: item.methodLabel })));
  const fund = story.steps.find((row) => row.isThisFund) || null;
  // The fund's share of each entity through every level below it: a product along each path, added across paths.
  const owned = new Map<string, number>();
  if (fund) {
    const walk = (id: string, part: number, seen: Set<string>) => {
      for (const edge of edges.filter((item) => item.from === id)) {
        if (seen.has(edge.to)) continue;
        const through = part * (edge.sharePercent / 100);
        owned.set(edge.to, (owned.get(edge.to) || 0) + through);
        walk(edge.to, through, new Set([...seen, edge.to]));
      }
    };
    walk(fund.id, 1, new Set([fund.id]));
  }
  // Depth from the top: an entity no one holds is row 0, and each entity sits one row below the lowest of its holders.
  const depth = new Map<string, number>();
  const depthOf = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    const holders = edges.filter((edge) => edge.to === id && !seen.has(edge.from));
    const value = holders.length ? Math.max(...holders.map((edge) => depthOf(edge.from, new Set([...seen, id])) + 1)) : 0;
    depth.set(id, value);
    return value;
  };
  for (const row of story.steps) depthOf(row.id, new Set());
  const deepest = Math.max(...story.steps.map((row) => depth.get(row.id) || 0));
  const rows = Array.from({ length: deepest + 1 }, (_, level) => ({ level, boxes: story.steps.filter((row) => (depth.get(row.id) || 0) === level) })).filter((row) => row.boxes.length > 0);
  // Keep an entity near what it holds and what holds it: order each row by the average place of the entities joined to it in the row above, then by name.
  for (let index = 1; index < rows.length; index += 1) {
    const above = rows[index - 1].boxes.map((row) => row.id);
    const place = (id: string) => {
      const spots = edges.filter((edge) => edge.to === id).map((edge) => above.indexOf(edge.from)).filter((spot) => spot >= 0);
      return spots.length ? spots.reduce((sum, spot) => sum + spot, 0) / spots.length : Number.MAX_SAFE_INTEGER;
    };
    rows[index].boxes = [...rows[index].boxes].sort((a, b) => place(a.id) - place(b.id) || a.name.localeCompare(b.name));
  }
  return {
    rows: rows.map((row) => ({
      level: row.level,
      boxes: row.boxes.map((box): DiagramBox => ({
        id: box.id, name: box.name, isThisFund: box.isThisFund, standingLabel: box.standingLabel, canOpen: box.canSeeBook && !box.isThisFund,
        ownedByFund: owned.has(box.id) ? Math.round(owned.get(box.id)! * 1e6) / 1e4 : null,
      })),
    })),
    edges,
  };
}
export type StructureDiagram = NonNullable<ReturnType<typeof structureDiagram>>;
