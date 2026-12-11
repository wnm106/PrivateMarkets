/**
 * The ownership diagram on Fund > Structure (docs/FUND_ACCOUNTING.md, section 3). Pure: every entity
 * joined to the fund by holdings, any number of levels up or down, set in rows with each holder above
 * what it holds, and one edge for each holding with the share and method. Read from the close order's
 * story, which already walks the family both ways.
 */
import type { CloseOrderStory } from './close-order';

/** The fund's own balance sheet as the Overview tab works it out. Liabilities are positive amounts owed. */
export interface DiagramSheet { investments: number; cash: number; receivables: number; otherAssets: number; assets: number; borrowings: number; payables: number; nav: number }
/** What the fund carries for each entity it holds, and who holds the fund, from its Structure. */
export interface DiagramHoldings { holds: Array<{ investeeId: string; investee: string; carrying: number; sharePercent: number }>; heldBy: Array<{ holderId: string; holder: string; sharePercent: number }> }

const money = (amount: number) => Math.round((Number(amount) || 0) * 100) / 100 + 0;

export interface DiagramBox { id: string; name: string; isThisFund: boolean; standingLabel: string; canOpen: boolean; ownedByFund: number | null }
export interface DiagramEdge { from: string; to: string; holder: string; investee: string; sharePercent: number; methodLabel: string }

/** Rows top to bottom: an entity sits one row above the highest of the entities it holds, so feeders are above the master and an SPV below its blocker. */
export function structureDiagram(story: CloseOrderStory | null | undefined, sheet?: DiagramSheet | null, holdings?: DiagramHoldings | null) {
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
  // The fund itself as a balance sheet: what it owns on one side, what it owes and the owners' net assets on the other.
  // Holders above own a share of the net assets, not of the assets; the entities below are among its assets.
  const balance = sheet ? (() => {
    const held = (holdings?.holds || []).map((row) => ({ id: row.investeeId, label: row.investee, amount: money(row.carrying), sharePercent: row.sharePercent }));
    const carried = money(held.reduce((sum, row) => sum + row.amount, 0));
    const owners = (holdings?.heldBy || []).map((row) => ({ id: row.holderId, label: row.holder, sharePercent: row.sharePercent, amount: money(sheet.nav * row.sharePercent / 100) }));
    const ownedAbove = owners.reduce((sum, row) => sum + row.sharePercent, 0);
    return {
      assets: [
        { key: 'investments', label: 'Loans and other investments', amount: money(sheet.investments) },
        ...held.map((row) => ({ key: `held:${row.id}`, label: row.label, amount: row.amount, entityId: row.id })),
        { key: 'cash', label: 'Cash', amount: money(sheet.cash) },
        { key: 'receivables', label: 'Interest and fees receivable', amount: money(sheet.receivables) },
        { key: 'other', label: 'Other assets', amount: money(sheet.otherAssets - carried) },
      ].filter((row) => row.amount !== 0 || ('entityId' in row)),
      totalAssets: money(sheet.assets),
      liabilities: [
        { key: 'borrowings', label: 'Borrowings', amount: money(sheet.borrowings) },
        { key: 'payables', label: 'Payables and other liabilities', amount: money(sheet.payables) },
      ].filter((row) => row.amount !== 0),
      netAssets: money(sheet.nav),
      owners: [
        ...owners,
        ...(owners.length && ownedAbove < 99.9999 ? [{ id: 'others', label: 'Owners not recorded here', sharePercent: Math.round((100 - ownedAbove) * 1e4) / 1e4, amount: money(sheet.nav * (100 - ownedAbove) / 100) }] : []),
      ],
    };
  })() : null;
  return {
    thisFund: fund ? fund.id : null,
    balance,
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
