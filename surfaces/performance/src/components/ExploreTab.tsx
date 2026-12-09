'use client';

import { useMemo, useState } from 'react';
import type { Book } from '../lib/data';
import { fmtDay } from '../lib/format';
import { adhocRows, GROUP_BY, isDefaultSpec, MEASURES, STANDARD_PERIODS, type AdhocSpec, type CustomPeriod, type Mode, type Pick } from '../lib/adhoc';
import { Empty, ErrorPanel, Loading, RecordLink, Spinner } from './common';
import { Metric } from './cells';
import { Section } from './ui';

const PATH: Partial<Record<AdhocSpec['groupBy'], (id: string) => string>> = {
  FAMILY: (id) => `/funds/${id}/overview`,
  FUND: (id) => `/funds/${id}/overview`,
  DEAL: (id) => `/deals/${id}`,
  POSITION: (id) => `/positions/${id}`,
};

function Picker({ label, pick, options, onChange }: { label: string; pick: Pick; options: Array<{ value: string; label: string }>; onChange: (pick: Pick) => void }) {
  const chosen = new Set(pick.values);
  const name = (value: string) => options.find((o) => o.value === value)?.label || value;
  return (
    <fieldset className="x-pick">
      <legend>{label}</legend>
      <select aria-label={`${label}: which to measure`} value={pick.mode} onChange={(e) => onChange({ ...pick, mode: e.target.value as Mode })}>
        <option value="all">All {label.toLowerCase()}</option>
        <option value="only">Only these</option>
        <option value="except">All except these</option>
      </select>
      {pick.mode !== 'all' && (
        <>
          <details className="x-dd">
            <summary>{pick.values.length ? `${pick.values.length} chosen` : `Choose ${label.toLowerCase()}`}</summary>
            <div className="x-ddlist">
              {options.map((o) => (
                <label key={o.value}>
                  <input type="checkbox" checked={chosen.has(o.value)} onChange={(e) => onChange({ ...pick, values: e.target.checked ? [...pick.values, o.value] : pick.values.filter((v) => v !== o.value) })} />
                  {o.label}
                </label>
              ))}
            </div>
          </details>
          <div className="acct-chips">
            {pick.values.map((v) => (
              <span key={v} className="acct-chip">{name(v)} <button type="button" className="x-chipx" aria-label={`Remove ${name(v)}`} onClick={() => onChange({ ...pick, values: pick.values.filter((x) => x !== v) })}>×</button></span>
            ))}
          </div>
        </>
      )}
    </fieldset>
  );
}

/** A CSV of what the table shows: one row per group, one column per period and measure. */
function csv(view: ReturnType<typeof adhocRows>, spec: AdhocSpec): string {
  const shown = MEASURES.filter((m) => spec.measures.includes(m.key));
  const head = ['Row', ...view.ctxs.flatMap((c) => shown.map((m) => `${c.window.label} ${m.label}`))];
  const cell = (v: number | null | undefined) => (v == null ? '' : String(v));
  const lines = [view.total, ...view.rows].map((row) => [row.label, ...row.cells.flatMap(({ group }) => shown.map((m) => {
    const metrics = m.basis === 'gross' ? group?.gross : group?.net;
    return cell(metrics && metrics.legs ? metrics[m.metric] : null);
  }))]);
  return [head, ...lines].map((line) => line.map((x) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(',')).join('\n');
}

export function ExploreTab({ base, result, loading, error, spec, applied, heldOut, onChange, onReset, onExcludeHeldOut, onRetry }: {
  /** The firm-wide book, for the lists to choose from. */
  base: Book;
  /** What the applied spec measured. */
  result: Book | null;
  loading: boolean;
  error: string | null;
  spec: AdhocSpec;
  applied: AdhocSpec;
  /** Families held out of pooled net, and their funds, to leave out of the total in one step. */
  heldOut: { names: string[]; fundIds: string[] };
  onChange: (spec: AdhocSpec) => void;
  onReset: () => void;
  onExcludeHeldOut: () => void;
  onRetry: () => void;
}) {
  const [draft, setDraft] = useState<CustomPeriod>({ key: '', label: '', start: '', end: base.asOfDate });
  const fundOptions = useMemo(() => base.funds.filter((f) => base.windows[0]?.groups.some((g) => (g.dimension === 'FUND' || g.dimension === 'FAMILY') && g.key === f.id))
    .map((f) => ({ value: f.id, label: f.name })).sort((a, b) => a.label.localeCompare(b.label)), [base]);
  const dealOptions = useMemo(() => base.deals.map((d) => ({ value: d.id, label: d.name })).sort((a, b) => a.label.localeCompare(b.label)), [base]);
  const sectorOptions = useMemo(() => base.sectors.map((s) => ({ value: s, label: s })), [base]);
  const addCustom = () => {
    if (!draft.end || (draft.start && draft.start >= draft.end)) return;
    const key = `P${spec.custom.length + 1}`;
    onChange({ ...spec, custom: [...spec.custom, { key, label: draft.label.trim() || `${draft.start ? fmtDay(draft.start) : 'Inception'} to ${fmtDay(draft.end)}`, start: draft.start, end: draft.end }] });
    setDraft({ key: '', label: '', start: '', end: base.asOfDate });
  };
  const view = result ? adhocRows(result, spec.groupBy) : null;
  const netOk = Boolean(result && !result.windows[0]?.netExcluded && (spec.groupBy === 'FAMILY' || spec.groupBy === 'FUND'));
  const shown = MEASURES.filter((m) => spec.measures.includes(m.key) && (m.basis === 'gross' || netOk));
  const path = PATH[spec.groupBy];
  const heldIn = heldOut.fundIds.length > 0 && !(spec.funds.mode === 'except' && heldOut.fundIds.every((id) => spec.funds.values.includes(id)));
  const download = () => {
    if (!view) return;
    const blob = new Blob([csv(view, spec)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `performance-${base.asOfDate}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="acct-tab">
      <div className="x-explore">
        <aside className="x-builder" aria-label="Build the view">
          <Picker label="Funds" pick={spec.funds} options={fundOptions} onChange={(funds) => onChange({ ...spec, funds })} />
          <Picker label="Deals" pick={spec.deals} options={dealOptions} onChange={(deals) => onChange({ ...spec, deals })} />
          <Picker label="Sectors" pick={spec.sectors} options={sectorOptions} onChange={(sectors) => onChange({ ...spec, sectors })} />
          <fieldset className="x-pick">
            <legend>Rows</legend>
            <select aria-label="Group rows by" value={spec.groupBy} onChange={(e) => onChange({ ...spec, groupBy: e.target.value as AdhocSpec['groupBy'] })}>
              {GROUP_BY.map((g) => <option key={g.key} value={g.key}>By {g.label.toLowerCase()}</option>)}
            </select>
          </fieldset>
          <fieldset className="x-pick">
            <legend>Periods</legend>
            <div className="acct-chips">
              {STANDARD_PERIODS.map((p) => {
                const on = spec.periods.includes(p.key);
                return <button key={p.key} type="button" className={`acct-chip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={() => onChange({ ...spec, periods: on ? spec.periods.filter((k) => k !== p.key) : [...spec.periods, p.key] })}>{p.label}</button>;
              })}
              {spec.custom.map((c) => <span key={c.key} className="acct-chip is-on">{c.label} <button type="button" className="x-chipx" aria-label={`Remove ${c.label}`} onClick={() => onChange({ ...spec, custom: spec.custom.filter((x) => x.key !== c.key) })}>×</button></span>)}
            </div>
            <div className="x-custom">
              <label>From <input type="date" value={draft.start} max={draft.end || base.asOfDate} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></label>
              <label>To <input type="date" value={draft.end} max={base.asOfDate} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></label>
              <button type="button" className="btn btn-sm" disabled={!draft.end || Boolean(draft.start && draft.start >= draft.end)} onClick={addCustom}>+ Custom range</button>
            </div>
          </fieldset>
          <fieldset className="x-pick">
            <legend>Measures</legend>
            <div className="x-checks x-checks-2">
              {MEASURES.map((m) => (
                <label key={m.key}><input type="checkbox" checked={spec.measures.includes(m.key)} onChange={(e) => onChange({ ...spec, measures: e.target.checked ? MEASURES.filter((x) => x.key === m.key || spec.measures.includes(x.key)).map((x) => x.key) : spec.measures.filter((k) => k !== m.key) })} /> {m.label}</label>
              ))}
            </div>
          </fieldset>
          <p className="acct-muted">Figures update as you change the view. Periods never run past {fmtDay(base.asOfDate)}.</p>
        </aside>

        <Section
          title={<>{GROUP_BY.find((g) => g.key === spec.groupBy)?.label ?? 'Rows'} across periods{loading && <span className="x-refreshing" role="status"><Spinner />Measuring…</span>}</>}
          aside={<span className="x-acts"><button type="button" className="btn btn-sm" disabled={!view} onClick={download}>Export</button><button type="button" className="btn btn-sm" disabled={loading || (isDefaultSpec(spec) && spec.groupBy === 'FAMILY')} onClick={onReset}>Reset</button></span>}
        >
          {heldIn && (
            <div className="acct-callout">
              {heldOut.names.join(', ')} {heldOut.names.length === 1 ? 'is' : 'are'} held out of pooled net figures: NAV reads far above contributions. <button type="button" className="acct-linkbtn" onClick={onExcludeHeldOut}>Exclude from total</button>
            </div>
          )}
          {error && <ErrorPanel message={error} onRetry={onRetry} />}
          {!spec.periods.length && !spec.custom.length && <p className="acct-muted">Pick at least one period.</p>}
          {!shown.length && <p className="acct-muted">Pick at least one measure.</p>}
          {loading && !result && <Loading text="Measuring the selection…" />}
          {view && shown.length > 0 && (!view.rows.length ? <Empty>Nothing in the selection has a cash flow or a capital account statement in these periods. Widen a filter or a period.</Empty> : (
            <div className={`acct-tablewrap${loading ? ' x-stale' : ''}`} aria-busy={loading || undefined}>
              <table className="acct-table x-table">
                <thead>
                  <tr>
                    <th rowSpan={2}>{GROUP_BY.find((g) => g.key === spec.groupBy)?.label}</th>
                    {view.ctxs.map((ctx) => <th key={ctx.window.key} colSpan={shown.length} className="acct-group">{ctx.window.label}<small className="acct-sub">{ctx.window.startDate ? fmtDay(ctx.window.startDate) : 'Inception'} to {fmtDay(ctx.window.endDate)}</small></th>)}
                  </tr>
                  <tr className="x-sub">
                    {view.ctxs.map((ctx) => shown.map((m, i) => <th key={`${ctx.window.key}-${m.key}`} className={`num${i === 0 ? ' x-sep' : ''}`}>{m.key === 'paidIn' && !ctx.window.startDate ? 'Paid in' : m.label}</th>))}
                  </tr>
                </thead>
                <tbody>
                  {[...view.rows, view.total].map((row) => (
                    <tr key={row.key} className={row.key === 'TOTAL' ? 'acct-total-row' : undefined}>
                      <td>{row.key === 'TOTAL' ? <b>{row.label}</b> : path && row.entityId ? <RecordLink path={path(row.entityId)}>{row.label}</RecordLink> : row.label}</td>
                      {row.cells.map(({ ctx, group }) => shown.map((m, i) => (
                        <td key={`${ctx.window.key}-${m.key}`} className={`num${i === 0 ? ' x-sep' : ''}`}>
                          {group ? <Metric ctx={ctx} group={group} basis={m.basis} k={m.metric} toned={m.metric === 'irr'} /> : <span className="x-nil" title="Nothing measured in this period">—</span>}
                        </td>
                      )))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          <p className="acct-muted">“Start + in” is the value at the start of the period plus money paid in during it, so it does not compare directly with paid in at inception.{result?.windows[0]?.netExcluded ? ' Net figures are left out: capital accounts are not held by deal or sector, so a deal or sector filter cannot apply to them.' : !netOk && spec.measures.includes('netIrr') ? ' Net IRR shows when rows are fund families or vehicles.' : ''}</p>
        </Section>
      </div>
    </div>
  );
}
