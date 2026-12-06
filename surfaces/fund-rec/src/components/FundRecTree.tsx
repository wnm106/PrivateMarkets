import { useEffect, useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadBoard } from '../lib/data';
import { HEALTH_LABEL, shortDate } from '../lib/format';
import type { FundRecBoardView as Board } from '../lib/types';
import { RecDerived } from './RecInspect';

/**
 * The funds in the close, beside one fund's reconciliation: pick a fund, clear its breaks, pick the next.
 * Funds are grouped by what they need, each with the breaks and items still to clear. docs/NAVIGATION.md.
 */

type Row = Board['funds'][number];
type GroupKey = 'clear' | 'ready' | 'awaiting' | 'certified';

const GROUPS: Array<[GroupKey, string]> = [
  ['clear', 'To clear'],
  ['ready', 'Ready to certify'],
  ['awaiting', 'Awaiting the pack'],
  ['certified', 'Certified'],
];

/** Breaks not explained and review items not decided: what stands between the fund and certification. */
export const openCount = (row: Row) => row.breaks + row.itemsOpen;

function groupOf(row: Row): GroupKey {
  if (row.health === 'CERTIFIED') return 'certified';
  if (row.health === 'AWAITING_PACK') return 'awaiting';
  return openCount(row) > 0 || row.health === 'BLOCKED' ? 'clear' : 'ready';
}

export function FundRecTree({ fundId, version, onSelect }: {
  fundId: string;
  /** Raised when something on the open fund changes, so the counts are read again. */
  version: number;
  onSelect: (fundId: string) => void;
}) {
  const host = useSurfaceHost();
  const { asOfDate, knowledgeDate } = host;
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Record<string, boolean>>({ certified: true });

  useEffect(() => {
    let cancelled = false;
    void loadBoard(host, { asOfDate, knowledgeDate }).then((result) => {
      if (cancelled) return;
      if (result.error) setError(result.error);
      else { setBoard(result.board); setError(null); }
    });
    return () => { cancelled = true; };
    // The host object changes with the user's dates; the dates the board reads at are listed.
  }, [asOfDate, knowledgeDate, version]);

  const needle = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const rows = (board?.funds ?? []).filter((row) => !needle || row.fundName.toLowerCase().includes(needle) || row.fundCode.toLowerCase().includes(needle));
    return GROUPS.map(([key, label]) => ({
      key,
      label,
      // Most to clear first, so the next fund to work is at the top.
      rows: rows.filter((row) => groupOf(row) === key).sort((left, right) => openCount(right) - openCount(left) || left.fundName.localeCompare(right.fundName)),
    })).filter((group) => group.rows.length > 0);
  }, [board, needle]);

  const how = (row: Row) => () => ({
    title: `${row.fundName}: to clear`,
    value: String(openCount(row)),
    formula: `Breaks not explained plus review items not decided, in the ${row.periodLabel} reconciliation as of ${shortDate(asOfDate)}.`,
    rows: [
      { label: 'Breaks not explained', value: String(row.breaks) },
      { label: 'Review items not decided', value: String(row.itemsOpen), sub: `of ${row.itemsTotal}` },
      { label: 'With the administrator', value: String(row.queries) },
    ],
  });

  return (
    <nav className="rec-tree" aria-label="Funds in the close">
      <div className="rec-tree-head">
        <h2>Funds</h2>
        <input type="search" value={query} placeholder="Find a fund" aria-label="Find a fund" onChange={(event) => setQuery(event.target.value)} />
      </div>
      {error && <p className="rec-tree-note" role="alert">{error}</p>}
      {!board && !error && <p className="rec-tree-note">Reading the funds…</p>}
      {board && !groups.length && <p className="rec-tree-note">{needle ? 'No fund matches.' : 'No funds are closing.'}</p>}
      <ul role="tree" aria-label="Funds by what they need">
        {groups.map((group) => {
          const open = needle ? true : !closed[group.key];
          const total = group.rows.reduce((sum, row) => sum + openCount(row), 0);
          return (
            <li key={group.key} role="treeitem" aria-expanded={open} aria-selected={false}>
              <button type="button" className="rec-tree-group" onClick={() => setClosed((all) => ({ ...all, [group.key]: open }))}>
                <span aria-hidden>{open ? '▾' : '▸'}</span>
                <span className="rec-tree-name">{group.label}</span>
                <RecDerived
                  name={`${group.label}: funds`}
                  how={() => ({
                    title: group.label,
                    value: String(group.rows.length),
                    formula: group.key === 'clear' ? `Funds with a break not explained or an item not decided: ${total} to clear across them.` : `Funds whose close is ${group.label.toLowerCase()}.`,
                    rows: group.rows.map((row) => ({ label: row.fundName, value: String(openCount(row)), sub: HEALTH_LABEL[row.health] })),
                  })}
                >
                  <span className="rec-tree-count">{group.rows.length}</span>
                </RecDerived>
              </button>
              {open && (
                <ul role="group">
                  {group.rows.map((row) => {
                    const active = row.fundId === fundId;
                    const count = openCount(row);
                    return (
                      <li key={row.fundId} role="treeitem" aria-selected={active}>
                        <button type="button" className={`rec-tree-fund${active ? ' on' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onSelect(row.fundId)}>
                          <span className="rec-tree-name">{row.fundName}</span>
                          {count > 0 && (
                            <RecDerived name={`${row.fundName}: to clear`} how={how(row)}>
                              <span className={`rec-tree-badge${row.breaks ? ' breach' : ''}`}>{count}</span>
                            </RecDerived>
                          )}
                          <small>{row.periodLabel} · {row.healthNote || HEALTH_LABEL[row.health]}</small>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
