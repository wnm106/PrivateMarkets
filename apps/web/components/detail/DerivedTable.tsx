'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '@/lib/clipboard';
import { tableText, type TableRow } from '@/lib/derived-table';
import type { AttributeInspectTarget, DerivedInspectTarget } from './AttributeInspect';

/** One value in the table, with where it comes from. */
export interface DerivedTableCell {
  value: string;
  amount?: number | null;
  source?: AttributeInspectTarget;
  how?: () => DerivedInspectTarget;
}

/** A figure's parts side by side: one column per part, groups with members under them, and a total. */
export interface DerivedTableData {
  label: string;
  columns: string[];
  rows: Array<Omit<TableRow, 'cells'> & {
    entityId?: string;
    domainCode?: string;
    cells: DerivedTableCell[];
  }>;
}

/**
 * The parts of a worked-out figure as columns, grouped (a deal, then its securities), with a total
 * row that ties to the figure. Every value opens its sources or how it is worked out, and the
 * table copies for Excel with unrounded amounts.
 */
export function DerivedTable({ table, onOpen, onOpenDerived, name }: {
  table: DerivedTableData;
  onOpen: (target: AttributeInspectTarget) => void;
  onOpenDerived: (derivation: DerivedInspectTarget) => void;
  /** Shows a row's name, as a link to its record when it has one. */
  name: (row: DerivedTableData['rows'][number]) => ReactNode;
}) {
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    const done = await copyText(tableText(table));
    setCopied(done ? 'ok' : 'failed');
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2500);
  };

  const cell = (c: DerivedTableCell, column: string, row: string) => {
    const how = c.how;
    const open = c.source
      ? () => onOpen({ ...c.source!, value: c.source!.value ?? c.value })
      : how ? () => onOpenDerived(how()) : undefined;
    if (!open) return c.value;
    return (
      <button
        type="button"
        className="derived-inspect-link"
        title={c.source ? `${c.source.attributeName}: open its sources` : `${column}, ${row}: see how it is worked out`}
        onClick={open}
        onContextMenu={(event) => { event.preventDefault(); open(); }}
      >
        {c.value}
      </button>
    );
  };

  return (
    <div className="derived-table">
      <div className="derived-flows-head derived-table-head">
        <button type="button" className="btn btn-sm" onClick={() => void copy()}>
          {copied === 'ok' ? 'Copied' : 'Copy table for Excel'}
        </button>
      </div>
      {copied === 'failed' && <p className="derived-inspect-note" role="status">Could not copy. Your browser blocked the clipboard.</p>}
      <table className="derived-table-rows">
        <thead>
          <tr>
            <th scope="col">{table.label}</th>
            {table.columns.map((column) => <th key={column} scope="col">{column}</th>)}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={`${row.label}-${i}`} className={row.total ? 'is-total' : row.level === 1 ? 'is-member' : row.plain ? 'is-line' : 'is-group'}>
              <th scope="row">{name(row)}{row.sub ? <small>{row.sub}</small> : null}</th>
              {row.cells.map((c, j) => <td key={j}>{cell(c, table.columns[j] ?? '', row.label)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
