import { useEffect, useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import { loadBoard } from '../lib/data';
import { HEALTH_LABEL, shortDate } from '../lib/format';
import type { FundRecBoardView as Board } from '../lib/types';
import { RecDerived } from './RecInspect';

/**
 * The funds in the close, beside one fund's reconciliation: pick a fund, work it, pick the next.
 * Funds are grouped by who has the close now, each with what still needs a person. docs/NAVIGATION.md.
 */

type Row = Board['funds'][number];
type GroupKey = 'needs' | 'ready' | 'admin' | 'agent' | 'certified';

const GROUPS: Array<[GroupKey, string]> = [
  ['needs', 'Needs a person'],
  ['ready', 'Ready for sign-off'],
  ['admin', 'With the administrator'],
  ['agent', 'With the agent'],
  ['certified', 'Certified'],
];

/** What a person still has to decide or confirm on the fund's close. */
export const openCount = (row: Row) => row.lanes.needs + row.lanes.confirm;

function groupOf(row: Row): GroupKey {
  if (row.holder === 'none') return 'certified';
  if (row.holder === 'admin') return 'admin';
  if (row.holder === 'agent') return 'agent';
  return openCount(row) > 0 ? 'needs' : 'ready';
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
    title: `${row.fundName}: for a person`,
    value: String(openCount(row)),
    formula: `Entries a person decides plus entries to confirm in a batch, in the ${row.periodLabel} reconciliation as of ${shortDate(asOfDate)}.`,
    rows: [
      { label: 'Needs you', value: String(row.lanes.needs), sub: row.lanes.findings ? `${row.lanes.findings} raised by the agent` : undefined },
      { label: 'Confirm in a batch', value: String(row.lanes.confirm) },
      { label: 'Waiting on the administrator', value: String(row.lanes.waiting) },
      { label: 'Verified by the agent', value: String(row.lanes.verified) },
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
                    formula: group.key === 'needs' ? `Funds with something a person decides or confirms: ${total} across them.` : `Funds whose close is: ${group.label.toLowerCase()}.`,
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
                        <button
                          type="button"
                          className={`rec-tree-fund${active ? ' on' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          // One line per fund: the period and state are on hover, and on the fund's own Close tab.
                          title={`${row.fundName}\n${row.periodLabel} · ${row.healthNote || HEALTH_LABEL[row.health]}`}
                          onClick={() => onSelect(row.fundId)}
                        >
                          <span className="rec-tree-name">{row.fundName}</span>
                          {count > 0 && (
                            <RecDerived name={`${row.fundName}: for a person`} how={how(row)}>
                              <span className={`rec-tree-badge${row.lanes.needs ? ' breach' : ''}`}>{count}</span>
                            </RecDerived>
                          )}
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
