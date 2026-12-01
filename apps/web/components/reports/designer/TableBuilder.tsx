'use client';

/**
 * The table builder: which query's rows a table shows, its columns (drag a field in
 * to add one, drag a column's handle to reorder, drag the dividers in the width strip
 * to size them), and its groups, subtotals and total.
 */
import { useRef, useState } from 'react';
import { atPointer } from '@/lib/report-builder';
import type { ColumnDef, TableDef } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { fieldFormula, type FieldChoice } from '@tapestrai/graphql/src/lib/report-engine/edit';
import { useDesigner } from './context';
import { CheckValue, Field, FormatValue, FormulaInput, ListEditor, NumberValue, SelectValue, TextInput, TextValue, withPointerValue } from './inputs';

const AMOUNT = /AMOUNT|VALUE|NAV|COST|BALANCE|COMMITMENT|PAID|TOTAL|SIZE|PRINCIPAL|FAIR/;

/** A column made from a dropped field: amounts right-aligned in $M with a total. */
export function columnFor(choice: FieldChoice, from: string): ColumnDef {
  const value = fieldFormula(choice, from);
  const amount = AMOUNT.test(choice.field ?? choice.ref);
  return { header: choice.label.replace(/^.*: /, ''), width: amount ? 90 : 140, value, ...(amount ? { align: 'right' as const, format: 'usd_m', total: `SUM(${value})` } : {}) };
}

export function QuerySelect({ pointer, label = 'Rows of' }: { pointer: string; label?: string }) {
  const api = useDesigner();
  return <SelectValue pointer={pointer} label={label} blank="Choose a query" options={api.def.queries.map((q) => ({ value: q.key, label: `${q.label ?? q.key}${q.per ? ` (each row of ${q.per})` : ''}` }))} />;
}

/** The columns' widths as a strip; drag a divider to move width from one column to the next. */
function WidthStrip({ pointer }: { pointer: string }) {
  const api = useDesigner();
  const columns = (atPointer(api.def, `${pointer}/columns`) as ColumnDef[] | undefined) ?? [];
  const strip = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ i: number; x: number; widths: number[] } | null>(null);
  const total = columns.reduce((s, c) => s + c.width, 0);
  const scale = Math.max(total, api.contentWidth);
  if (!columns.length) return null;
  const onMove = (e: React.PointerEvent) => {
    if (!drag || !strip.current) return;
    const ptPerPx = scale / strip.current.getBoundingClientRect().width;
    const d = Math.round((e.clientX - drag.x) * ptPerPx);
    const a = Math.max(24, drag.widths[drag.i] + d);
    const b = Math.max(24, drag.widths[drag.i + 1] - (a - drag.widths[drag.i]));
    const widths = [...drag.widths];
    widths[drag.i] = drag.widths[drag.i] + drag.widths[drag.i + 1] - b;
    widths[drag.i + 1] = b;
    api.change(
      withPointerValue(
        api.def,
        `${pointer}/columns`,
        columns.map((c, j) => ({ ...c, width: widths[j] })),
      ),
      { key: `${pointer}/widths` },
    );
  };
  return (
    <div className="rd-widths">
      <div className="rd-strip" ref={strip} onPointerMove={onMove} onPointerUp={() => setDrag(null)} onPointerLeave={() => setDrag(null)}>
        {columns.map((c, i) => (
          <div key={i} className="rd-strip-col" style={{ width: `${(c.width / scale) * 100}%` }} title={`${c.header || 'Column'}: ${c.width} pt`}>
            {/* The name when it fits (about 7px a letter on a strip about 300px wide), else the column's number: nothing is cut off. */}
            <span>{(c.header || '—').length * 7 + 12 <= (c.width / scale) * 300 ? c.header || '—' : `#${i + 1}`}</span>
            {i < columns.length - 1 && !api.readOnly ? (
              <span
                className="rd-strip-handle"
                role="separator"
                aria-label={`Width between ${c.header} and ${columns[i + 1].header}`}
                onPointerDown={(e) => {
                  (e.currentTarget.parentElement?.parentElement as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
                  setDrag({ i, x: e.clientX, widths: columns.map((x) => x.width) });
                }}
              />
            ) : null}
          </div>
        ))}
      </div>
      <p className={total > api.contentWidth + 0.5 ? 'rd-problem' : 'rd-hint'}>
        Columns take {Math.round(total)} of the {Math.round(api.contentWidth)} pt between the margins{total > api.contentWidth + 0.5 ? '; the table runs past the right margin.' : '.'}
      </p>
      <button
        type="button"
        className="rd-link"
        onClick={() =>
          api.change(
            withPointerValue(
              api.def,
              `${pointer}/columns`,
              columns.map((c) => ({ ...c, width: Math.round((c.width / total) * api.contentWidth) })),
            ),
          )
        }
      >
        Fit the columns to the page width
      </button>
    </div>
  );
}

export function TableBuilder({ pointer }: { pointer: string }) {
  const api = useDesigner();
  const t = atPointer(api.def, pointer) as TableDef;
  const [tab, setTab] = useState<'columns' | 'rows' | 'groups'>('columns');
  const from = t.from;
  return (
    <div className="rd-builder">
      <TextInput pointer={`${pointer}/caption`} label="Caption" rows={1} />
      <div className="rd-seg" role="tablist" aria-label="Table builder">
        {(
          [
            ['columns', `Columns (${t.columns.length})`],
            ['rows', 'Rows'],
            ['groups', 'Groups and totals'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'columns' ? (
        <>
          <WidthStrip pointer={pointer} />
          <ListEditor<ColumnDef>
            pointer={`${pointer}/columns`}
            label="Columns, left to right"
            addLabel="Add a column"
            itemLabel={(c, i) => c.header || `Column ${i + 1}`}
            make={() => ({ header: 'New column', width: 90, value: 'entity_name' })}
            fromField={(c) => columnFor(c, from)}
            minItems={1}
            render={(p) => (
              <div className="rd-grid">
                <TextValue pointer={`${p}/header`} label="Header" />
                <FormulaInput pointer={`${p}/value`} label="Value in each row" rowsOf={from} formatPointer={`${p}/format`} />
                <FormatValue pointer={`${p}/format`} />
                <SelectValue
                  pointer={`${p}/align`}
                  label="Align"
                  blank="Left"
                  options={[
                    { value: 'right', label: 'Right' },
                    { value: 'center', label: 'Centre' },
                  ]}
                />
                <NumberValue pointer={`${p}/width`} label="Width (pt)" min={24} max={600} />
                <FormulaInput pointer={`${p}/total`} label="In subtotals and the total" rowsOf={from} hint="Over the rows in scope, such as SUM(MARKET_VALUE). Leave blank for none." placeholder="Blank: none" />
              </div>
            )}
          />
        </>
      ) : null}
      {tab === 'rows' ? (
        <div className="rd-grid">
          <QuerySelect pointer={`${pointer}/from`} />
          <FormulaInput pointer={`${pointer}/where`} label="Only rows where" rowsOf={from} placeholder="Blank: every row" hint="A test on each row, such as MARKET_VALUE > 0." />
          <ListEditor<{ by: string; dir?: 'asc' | 'desc' }>
            pointer={`${pointer}/sort`}
            label="Sort by"
            addLabel="Add a sort"
            itemLabel={(s) => s.by || 'Sort'}
            make={() => ({ by: 'entity_name' })}
            fromField={(c) => ({ by: fieldFormula(c, from) })}
            render={(p) => (
              <div className="rd-grid">
                <FormulaInput pointer={`${p}/by`} label="By" rowsOf={from} />
                <SelectValue
                  pointer={`${p}/dir`}
                  label="Direction"
                  blank="Ascending"
                  options={[{ value: 'desc', label: 'Descending' }]}
                />
              </div>
            )}
          />
          <NumberValue pointer={`${pointer}/limit`} label="At most this many rows" min={1} placeholder="All" />
          <TextInput pointer={`${pointer}/empty`} label="When there are no rows, print" rows={1} hint="One quiet line under the caption, never a header over nothing." />
          <CheckValue pointer={`${pointer}/hideEmptyColumns`} label="Leave out columns with no value in any row" />
        </div>
      ) : null}
      {tab === 'groups' ? <Groups pointer={pointer} t={t} /> : null}
    </div>
  );
}

function Groups({ pointer, t }: { pointer: string; t: TableDef }) {
  const api = useDesigner();
  const from = t.from;
  return (
    <div className="rd-grid">
      <label className="rd-check">
        <input
          type="checkbox"
          checked={!!t.groupBy}
          onChange={(e) => api.change(withPointerValue(api.def, `${pointer}/groupBy`, e.target.checked ? { value: t.columns[0]?.value ?? 'entity_name', subtotals: 'many' } : undefined))}
        />
        Group the rows
      </label>
      {t.groupBy ? (
        <>
          <FormulaInput pointer={`${pointer}/groupBy/value`} label="Group by" rowsOf={from} formatPointer={`${pointer}/groupBy/format`} />
          <FormatValue pointer={`${pointer}/groupBy/format`} label="Group label format" />
          <TextValue pointer={`${pointer}/groupBy/blank`} label="Group for rows with none" placeholder="Unclassified" />
          <FormulaInput pointer={`${pointer}/groupBy/sortBy`} label="Order groups by" rowsOf={from} placeholder="Blank: by label" hint="Over each group's rows, such as SUM(MARKET_VALUE)." />
          <SelectValue
            pointer={`${pointer}/groupBy/dir`}
            label="Group order"
            blank="Largest first (or A to Z)"
            options={[
              { value: 'asc', label: 'Ascending' },
              { value: 'desc', label: 'Descending' },
            ]}
          />
          <SelectValue
            pointer={`${pointer}/groupBy/subtotals`}
            label="Subtotal rows"
            options={[
              { value: 'many', label: 'When a group has more than one row' },
              { value: 'always', label: 'Always' },
              { value: 'never', label: 'Never' },
            ]}
          />
        </>
      ) : null}
      <label className="rd-check">
        <input type="checkbox" checked={!!t.total} onChange={(e) => api.change(withPointerValue(api.def, `${pointer}/total`, e.target.checked ? { label: 'Total' } : undefined))} />
        Print a total row
      </label>
      {t.total ? <TextValue pointer={`${pointer}/total/label`} label="Total row label" /> : null}
      <Field label="Columns with a total" hint="Set each column's total on the Columns tab.">
        <span className="rd-static">{t.columns.filter((c) => c.total).map((c) => c.header).join(', ') || 'None yet'}</span>
      </Field>
    </div>
  );
}
