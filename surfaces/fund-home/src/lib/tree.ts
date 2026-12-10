/**
 * The tree beside the panel: fund > strategy > deal > position, with the levels the fund has.
 * A fund with one strategy has no strategy level: its deals sit straight under the fund. The
 * selected node is in the URL (?node=), as s:<strategy>, d:<deal id> or p:<position id>.
 */
import type { Deal, Home, Position, Rollup, Strategy } from './data';

export type NodeKind = 'fund' | 'strategy' | 'deal' | 'position';

export interface TreeNode {
  key: string;
  kind: NodeKind;
  label: string;
  parent: string | null;
  depth: number;
  /** Market value and share of NAV, shown beside the name. */
  marketValue: number | null;
  navShare: number | null;
}

export const FUND_KEY = 'fund';
export const strategyKey = (code: string | null) => `s:${code ?? 'none'}`;
export const dealKey = (id: string) => `d:${id}`;
export const positionKey = (id: string) => `p:${id}`;

export interface Selection {
  kind: NodeKind;
  key: string;
  strategy: Strategy | null;
  deal: Deal | null;
  position: Position | null;
  /** The positions under the node, for Holdings. */
  positions: Position[];
  /** The node's figures. */
  rollup: Rollup | null;
  label: string;
}

/** The node a URL key names, or the fund when it names nothing in this book. */
export function select(home: Home, key: string | null): Selection {
  const byId = new Map(home.positions.map((p) => [p.id, p]));
  const fund: Selection = { kind: 'fund', key: FUND_KEY, strategy: null, deal: null, position: null, positions: home.positions, rollup: home.total, label: home.fund.name };
  if (!key || key === FUND_KEY) return fund;
  if (key.startsWith('s:')) {
    const code = key.slice(2) === 'none' ? null : key.slice(2);
    const strategy = home.strategies.find((s) => s.code === code);
    if (!strategy) return fund;
    const ids = new Set([...strategy.positionIds, ...home.deals.filter((d) => strategy.dealIds.includes(d.id)).flatMap((d) => d.positionIds)]);
    return { kind: 'strategy', key, strategy, deal: null, position: null, positions: home.positions.filter((p) => ids.has(p.id)), rollup: strategy.rollup, label: strategy.label };
  }
  if (key.startsWith('d:')) {
    const deal = home.deals.find((d) => d.id === key.slice(2));
    if (!deal) return fund;
    const strategy = home.strategies.find((s) => s.dealIds.includes(deal.id)) ?? null;
    return { kind: 'deal', key, strategy, deal, position: null, positions: deal.positionIds.map((id) => byId.get(id)).filter((p): p is Position => Boolean(p)), rollup: deal.rollup, label: deal.name };
  }
  if (key.startsWith('p:')) {
    const position = byId.get(key.slice(2));
    if (!position) return fund;
    const deal = position.dealId ? home.deals.find((d) => d.id === position.dealId) ?? null : null;
    const strategy = deal
      ? home.strategies.find((s) => s.dealIds.includes(deal.id)) ?? null
      : home.strategies.find((s) => s.positionIds.includes(position.id)) ?? null;
    return { kind: 'position', key, strategy, deal, position, positions: [position], rollup: null, label: position.name };
  }
  return fund;
}

/** Every node, in reading order, with the levels the fund has. */
export function buildTree(home: Home): TreeNode[] {
  const nodes: TreeNode[] = [{ key: FUND_KEY, kind: 'fund', label: home.fund.name, parent: null, depth: 0, marketValue: home.total.marketValue, navShare: home.total.navShare }];
  const byId = new Map(home.positions.map((p) => [p.id, p]));
  const dealById = new Map(home.deals.map((d) => [d.id, d]));
  const positionNodes = (ids: string[], parent: string, depth: number) => {
    for (const id of ids) {
      const p = byId.get(id);
      if (p) nodes.push({ key: positionKey(p.id), kind: 'position', label: p.name, parent, depth, marketValue: p.marketValue, navShare: p.navShare });
    }
  };
  for (const strategy of home.strategies) {
    // The strategy level shows only when the fund holds more than one strategy. Positions with no
    // deal keep their own group either way, so they are never mixed in with a deal's.
    const showLevel = home.levels.strategy || strategy.code === null;
    const parent = showLevel ? strategyKey(strategy.code) : FUND_KEY;
    const depth = showLevel ? 2 : 1;
    if (showLevel) nodes.push({ key: parent, kind: 'strategy', label: strategy.label, parent: FUND_KEY, depth: 1, marketValue: strategy.rollup.marketValue, navShare: strategy.rollup.navShare });
    for (const dealId of strategy.dealIds) {
      const deal = dealById.get(dealId);
      if (!deal) continue;
      nodes.push({ key: dealKey(deal.id), kind: 'deal', label: deal.name, parent, depth, marketValue: deal.rollup.marketValue, navShare: deal.rollup.navShare });
      positionNodes(deal.positionIds, dealKey(deal.id), depth + 1);
    }
    positionNodes(strategy.positionIds, parent, depth);
  }
  return nodes;
}

/** The chain from the fund down to a node, for the crumbs. */
export function pathTo(nodes: readonly TreeNode[], key: string): TreeNode[] {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const out: TreeNode[] = [];
  let at = byKey.get(key) ?? null;
  while (at) {
    out.unshift(at);
    at = at.parent ? byKey.get(at.parent) ?? null : null;
  }
  return out;
}
