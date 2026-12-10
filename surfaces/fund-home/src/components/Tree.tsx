'use client';

import type { TreeNode } from '../lib/tree';
import { Derived, type Derivation } from './common';
import { fmtMoney, fmtPct } from '../lib/format';

const KIND_TAG: Record<TreeNode['kind'], string> = { fund: 'Fund', strategy: 'Strategy', deal: 'Deal', position: 'Position' };

/**
 * The fund's levels. A deal's positions are listed only while that deal or one of them is
 * selected, so a fund of a hundred deals stays a short list.
 */
export function Tree({ nodes, selected, onSelect, howOf }: {
  nodes: readonly TreeNode[];
  /** How a node's market value or share of NAV is worked out, for right-click. */
  howOf: (node: TreeNode, figure: 'marketValue' | 'navShare') => Derivation;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const open = new Set<string>();
  let at = byKey.get(selected) ?? null;
  while (at) {
    open.add(at.key);
    at = at.parent ? byKey.get(at.parent) ?? null : null;
  }
  const shown = nodes.filter((n) => n.kind !== 'position' || (n.parent != null && (byKey.get(n.parent)?.kind !== 'deal' || open.has(n.parent))));
  return (
    <nav className="x-tree" aria-label="Fund levels">
      <ul role="tree">
        {shown.map((node) => (
          <li key={node.key} role="treeitem" aria-selected={node.key === selected} aria-level={node.depth + 1}>
            <button
              type="button"
              className={`x-node x-${node.kind}${node.key === selected ? ' on' : ''}`}
              style={{ paddingLeft: 8 + node.depth * 14 }}
              title={`${KIND_TAG[node.kind]}: ${node.label}`}
              onClick={() => onSelect(node.key)}
            >
              <span className="x-nodename">{node.label}</span>
              <span className="x-nodefig">
                <Derived name={`Market value, ${node.label}`} how={() => howOf(node, 'marketValue')}>{fmtMoney(node.marketValue)}</Derived>
                {node.navShare != null && <small> · <Derived name={`Share of NAV, ${node.label}`} how={() => howOf(node, 'navShare')}>{fmtPct(node.navShare)}</Derived></small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
