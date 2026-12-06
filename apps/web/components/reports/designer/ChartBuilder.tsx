'use client';

/**
 * The chart builder: column, bar, line and waterfall charts. A chart groups a query's
 * rows into categories and draws each series' value over a category's rows; a
 * waterfall draws a list of figures as a bridge. Drag a field onto Series to add one,
 * or onto a category or step formula. The page shows the chart as it prints.
 */
import { useState } from 'react';
import { atPointer } from '@/lib/report-builder';
import type { ChartDef, ChartSeriesDef, ChartType, WaterfallStepDef } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { fieldFormula, newBand } from '@tapestrai/graphql/src/lib/report-engine/edit';
import { HOUSE_SERIES } from '@tapestrai/graphql/src/lib/report-engine/theme';
import { useDesigner } from './context';
import { CheckValueDefault, Field, FormatValue, FormulaInput, ListEditor, NumberValue, SelectValue, TextInput, TextValue, withPointerValue } from './inputs';
import { QuerySelect } from './TableBuilder';

const TYPES: Array<{ type: ChartType; label: string }> = [
  { type: 'column', label: 'Column' },
  { type: 'bar', label: 'Bar' },
  { type: 'line', label: 'Line' },
  { type: 'waterfall', label: 'Waterfall' },
];

export function ChartBuilder({ pointer }: { pointer: string }) {
  const api = useDesigner();
  const c = atPointer(api.def, pointer) as ChartDef;
  const [tab, setTab] = useState<'data' | 'series' | 'look'>('data');
  const series = api.def.theme?.series ?? HOUSE_SERIES;

  const setType = (type: ChartType) => {
    // Keep what carries over; fill what the new type needs from a fresh chart of that type.
    const fresh = newBand('chart', api.def, type) as ChartDef;
    const next: ChartDef =
      type === 'waterfall'
        ? { ...c, type, steps: c.steps?.length ? c.steps : fresh.steps }
        : { ...c, type, from: c.from ?? fresh.from, category: c.category ?? fresh.category, series: c.series?.length ? c.series : fresh.series };
    api.change(withPointerValue(api.def, pointer, next));
  };

  return (
    <div className="rd-builder">
      <div className="rd-seg rd-types" role="radiogroup" aria-label="Chart type">
        {TYPES.filter((t) => api.def.canvas !== 'workbook' || t.type !== 'waterfall').map((t) => (
          <button key={t.type} type="button" role="radio" aria-checked={c.type === t.type} onClick={() => setType(t.type)}>
            <ChartIcon type={t.type} />
            {t.label}
          </button>
        ))}
      </div>
      <TextInput pointer={`${pointer}/caption`} label="Caption" rows={1} />
      <div className="rd-seg" role="tablist" aria-label="Chart builder">
        {(
          [
            ['data', c.type === 'waterfall' ? 'Steps' : 'Categories'],
            ...(c.type === 'waterfall' ? [] : [['series', `Series (${c.series?.length ?? 0})`] as const]),
            ['look', 'Look'],
          ] as Array<readonly [typeof tab, string]>
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>

      {tab === 'data' && c.type === 'waterfall' ? (
        <ListEditor<WaterfallStepDef>
          pointer={`${pointer}/steps`}
          label="Steps, left to right"
          addLabel="Add a step"
          itemLabel={(s) => s.label || 'Step'}
          make={() => ({ label: 'Change', value: '0', format: c.axisFormat })}
          fromField={(ch) => ({ label: ch.label.replace(/^.*: /, ''), value: fieldFormula(ch, undefined), format: c.axisFormat ?? 'usd_m' })}
          minItems={1}
          render={(p, s, i) => (
            <div className="rd-grid">
              <TextValue pointer={`${p}/label`} label="Label" />
              <FormulaInput pointer={`${p}/value`} label="Figure" formatPointer={`${p}/format`} />
              <FormatValue pointer={`${p}/format`} />
              <SelectValue
                pointer={`${p}/kind`}
                label="Draws"
                blank={i === 0 ? 'From zero (a start)' : 'A change from the running total'}
                options={[
                  { value: 'start', label: 'From zero (a start)' },
                  { value: 'change', label: 'A change from the running total' },
                  { value: 'total', label: 'From zero (a total)' },
                ]}
              />
              {s.kind === 'total' ? <p className="rd-hint">A total is drawn at its own figure; a check can tie it to the running total.</p> : null}
            </div>
          )}
        />
      ) : null}

      {tab === 'data' && c.type !== 'waterfall' ? (
        <div className="rd-grid">
          <QuerySelect pointer={`${pointer}/from`} label="Rows of" />
          <FormulaInput pointer={`${pointer}/category`} label="Category of each row" rowsOf={c.from} formatPointer={`${pointer}/categoryFormat`} hint={c.type === 'line' ? 'Usually a date or period, such as STATEMENT_PERIOD_END.' : 'Such as iss.SECTOR or VINTAGE_YEAR.'} />
          <FormatValue pointer={`${pointer}/categoryFormat`} label="Category label format" />
          <FormulaInput pointer={`${pointer}/where`} label="Only rows where" rowsOf={c.from} placeholder="Blank: every row" />
          <SelectValue
            pointer={`${pointer}/order`}
            label="Order categories by"
            blank={c.type === 'line' ? 'The category (default)' : 'The first series (default)'}
            options={[
              { value: 'value', label: 'The first series' },
              { value: 'category', label: 'The category' },
            ]}
          />
          <SelectValue
            pointer={`${pointer}/dir`}
            label="Direction"
            blank={c.type === 'line' || c.order === 'category' ? 'Ascending' : 'Largest first'}
            options={[
              { value: 'asc', label: 'Ascending' },
              { value: 'desc', label: 'Descending' },
            ]}
          />
          {c.type !== 'line' ? <NumberValue pointer={`${pointer}/top`} label="Keep the largest" min={1} max={40} placeholder="All" hint="The rest are drawn together as one category." /> : null}
          <TextValue pointer={`${pointer}/blank`} label="Category for rows with none" placeholder="Unclassified" />
        </div>
      ) : null}

      {tab === 'series' && c.type !== 'waterfall' ? (
        <>
          <ListEditor<ChartSeriesDef>
            pointer={`${pointer}/series`}
            label="Series"
            addLabel="Add a series"
            itemLabel={(s) => s.label || 'Series'}
            make={() => ({ label: 'Count', value: 'COUNT(entity_name)', format: 'int' })}
            fromField={(ch) => ({ label: ch.label.replace(/^.*: /, ''), value: `SUM(${fieldFormula(ch, c.from)})`, format: 'usd_m' })}
            minItems={1}
            render={(p, s, i) => (
              <div className="rd-grid">
                <TextValue pointer={`${p}/label`} label="Label" />
                <FormulaInput pointer={`${p}/value`} label="Value over a category's rows" rowsOf={c.from} formatPointer={`${p}/format`} hint="Such as SUM(MARKET_VALUE) or COUNT(entity_name)." />
                <FormatValue pointer={`${p}/format`} />
                <Field label="Colour">
                  <span className="rd-color">
                    <input type="color" value={`#${s.color ?? series[i % series.length]}`} onChange={(e) => api.change(withPointerValue(api.def, `${p}/color`, e.target.value.slice(1).toUpperCase()), { key: `${p}/color` })} aria-label={`Colour of ${s.label}`} />
                    {s.color ? (
                      <button type="button" className="rd-link" onClick={() => api.change(withPointerValue(api.def, `${p}/color`, undefined))}>
                        Use the theme&apos;s
                      </button>
                    ) : (
                      <span className="rd-hint">From the theme</span>
                    )}
                  </span>
                </Field>
              </div>
            )}
          />
          {(c.series?.length ?? 0) > 1 && c.type !== 'line' ? (
            <SelectValue
              pointer={`${pointer}/stack`}
              label="Several series"
              blank="Side by side"
              options={[
                { value: 'grouped', label: 'Side by side' },
                { value: 'stacked', label: 'Stacked' },
              ]}
            />
          ) : null}
        </>
      ) : null}

      {tab === 'look' ? (
        <div className="rd-grid">
          <CheckValueDefault pointer={`${pointer}/labels`} label="Print each figure on its mark" def={c.type !== 'line'} />
          <FormatValue pointer={`${pointer}/axisFormat`} label="Axis format" />
          {c.type !== 'bar' ? <NumberValue pointer={`${pointer}/height`} label="Height (pt)" min={100} max={400} placeholder="30% of the width" hint="Between 160 and 260 pt by default." /> : <p className="rd-hint">A bar chart grows with its categories.</p>}
          <TextInput pointer={`${pointer}/empty`} label="When there is nothing to chart, print" rows={1} />
          {api.def.canvas === 'workbook' ? (
            <>
              <CheckValueDefault pointer={`${pointer}/beside`} label="Beside the block above" def={false} />
              <p className="rd-hint">The chart sits to the right of the block above, over its rows, when the sheet has room; otherwise it goes under it.</p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ChartIcon({ type }: { type: ChartType }) {
  const s = { width: 28, height: 18, viewBox: '0 0 28 18', 'aria-hidden': true } as const;
  if (type === 'column')
    return (
      <svg {...s}>
        <rect x="3" y="8" width="5" height="9" />
        <rect x="11" y="3" width="5" height="14" />
        <rect x="19" y="10" width="5" height="7" />
      </svg>
    );
  if (type === 'bar')
    return (
      <svg {...s}>
        <rect x="2" y="2" width="20" height="4" />
        <rect x="2" y="7.5" width="13" height="4" />
        <rect x="2" y="13" width="8" height="4" />
      </svg>
    );
  if (type === 'line')
    return (
      <svg {...s}>
        <polyline points="2,14 9,9 16,11 26,3" fill="none" strokeWidth="2" />
      </svg>
    );
  return (
    <svg {...s}>
      <rect x="2" y="6" width="5" height="11" />
      <rect x="8.5" y="3" width="5" height="3" />
      <rect x="15" y="3" width="5" height="5" />
      <rect x="21.5" y="8" width="5" height="9" />
    </svg>
  );
}
