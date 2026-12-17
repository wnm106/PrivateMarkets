'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Vehicle } from '../lib/data';
import { fmtDay, fmtMeasure, fmtNum, fmtPct, fmtSigned, fmtTest, fmtUsd } from '../lib/format';
import { limitBind, onTxn, recordPath } from '../lib/binds';
import { ATTR } from '../lib/data';
import {
  MODEL_ATTR, REASONS, SET_KEYS, SET_LABEL, SET_MEANING, SPLIT_LABEL, STATE_LABEL, reasonLabel, reshapeModel, saveBaseline,
  type CloModel, type RowState, type SetKey, type SplitDimension, type TargetChange, type TargetRow,
} from '../lib/model';
import { bucketHow, kpiAcrossHow, nameOf, onSecurityPrice, onTarget, rowHow, setFigureHow, testAcrossHow, totalHow } from '../lib/model-how';
import { Bound, BoundOr, Derived, Empty, ErrorPanel, Loading, RecordLink, StatusPill } from './common';

export const MODEL_VIEWS = ['summary', 'targets', 'distribution', 'tests'] as const;
export type ModelView = (typeof MODEL_VIEWS)[number];
export const MODEL_VIEW_LABEL: Record<ModelView, string> = { summary: 'Summary', targets: 'Targets', distribution: 'Distribution', tests: 'Tests' };

const STATE_TONE: Record<RowState, string> = { OPEN: 'na', PARTIAL: 'near', FILLED: 'ok', OVER: 'near', UNPLANNED: 'breach', DROPPED: 'na' };
const pctMetric = (metric: string) => (metric === 'OC' || metric === 'IC' || metric === 'CCC' ? 'PCT' : metric);
const failing = (s: string | null | undefined) => s === 'HARD_BREACH' || s === 'SOFT_BREACH';

/**
 * The open CLO's model portfolio while it warehouses: targets against fills, and three
 * portfolios (Model, Blended, Filled) side by side, each scored on every indenture test.
 * Reshaping writes new values from a date with a reason; the model as it stood stays readable.
 */
export function ModelTab({ v, model, loading, error, onRetry, view, setView, baselineId, setBaselineId, onChanged }: {
  v: Vehicle; model: CloModel | null; loading: boolean; error: string | null; onRetry: () => void;
  view: ModelView; setView: (next: ModelView) => void;
  baselineId: string | null; setBaselineId: (next: string | null) => void;
  onChanged: () => void;
}) {
  if (error && !model) return <ErrorPanel message={`Could not load the model: ${error}`} onRetry={onRetry} />;
  if (!model) return <Loading text={loading ? 'Scoring the Model, Blended and Filled portfolios…' : 'The model loads when this tab opens.'} />;
  const m = model;
  if (!m.model) return <Empty>{m.errors[0] || 'This CLO has no model portfolio.'}</Empty>;
  return (
    <>
      <div className="x-subtabs" role="tablist" aria-label="Model views">
        {MODEL_VIEWS.map((k) => (
          <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{MODEL_VIEW_LABEL[k]}</button>
        ))}
        <span className="x-note x-subnote">
          {m.baseline ? <>Targets as known at <b>{m.baseline.label}</b> ({fmtDay(m.baseline.knownAt)}); fills and prices as of {fmtDay(m.asOfDate)}.</> : <>Targets, fills and prices as of {fmtDay(m.asOfDate)}.</>}
          {loading ? ' Refreshing…' : ''}
        </span>
      </div>
      {error ? <ErrorPanel message={`Could not refresh: ${error}`} onRetry={onRetry} /> : null}
      {m.errors.length > 0 ? <p className="x-note">{m.errors.slice(0, 3).join(' ')}</p> : null}
      {view === 'summary' && <Summary v={v} m={m} baselineId={baselineId} setBaselineId={setBaselineId} onChanged={onChanged} />}
      {view === 'targets' && <Targets v={v} m={m} onChanged={onChanged} />}
      {view === 'distribution' && <Distribution m={m} />}
      {view === 'tests' && <Tests v={v} m={m} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

function Summary({ v, m, baselineId, setBaselineId, onChanged }: { v: Vehicle; m: CloModel; baselineId: string | null; setBaselineId: (id: string | null) => void; onChanged: () => void }) {
  const host = useSurfaceHost();
  const t = m.totals;
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const slipping = m.tests.filter((x) => x.slipping);
  const save = async () => {
    setBusy(true); setErr(null); setSaved(null);
    const r = await saveBaseline(host, { fundId: v.id, label, asOfDate: m.asOfDate });
    setBusy(false);
    if (r.error) { setErr(r.error); return; }
    setSaved(label.trim()); setLabel(''); onChanged();
  };
  const D = ({ k, shown, dn }: { k: Parameters<typeof totalHow>[1]; shown: string; dn?: boolean }) => <Derived className={dn ? 'x-dn' : undefined} name={totalHow(m, k).title} how={() => totalHow(m, k)}>{shown}</Derived>;
  return (
    <>
      <div className="x-section">
        <h2>Build</h2>
        <p>How far the warehouse has filled the model, and what the fills and today’s prices cost against plan.</p>
        <div className="x-cards">
          <div className="x-card na">
            <header><b>Model par</b><span>{t.activeTargets} targets</span></header>
            <span className="x-big"><D k="modelPar" shown={fmtUsd(t.modelPar)} /></span>
            <dl>
              <dt>CLO target par</dt><dd><BoundOr bind={onTxn(v, ATTR.targetPar, 'Target initial par')} value={t.targetPar} shown={fmtUsd(t.targetPar)} /></dd>
              <dt>Dropped</dt><dd><Derived name="Dropped targets" how={() => ({ title: 'Dropped targets', value: String(t.droppedTargets), formula: 'Targets whose status is Dropped as of the As Of date. A dropped target keeps its history but has nothing left to buy.', rows: m.rows.filter((r) => r.state === 'DROPPED').map((r) => ({ label: nameOf(m, r.securityId), value: fmtUsd(r.targetPar) })) })}>{t.droppedTargets}</Derived></dd>
            </dl>
          </div>
          <div className={`x-card ${(t.progressPct ?? 0) >= 100 ? 'ok' : 'na'}`}>
            <header><b>Filled toward the model</b></header>
            <span className="x-big"><D k="progressPct" shown={fmtPct(t.progressPct, 0)} /></span>
            <span className="x-progress" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, t.progressPct ?? 0))}%` }} /></span>
            <dl>
              <dt>Filled</dt><dd><D k="filledPar" shown={fmtUsd(t.filledPar)} /></dd>
              <dt>Remaining</dt><dd><D k="remainingPar" shown={fmtUsd(t.remainingPar)} /></dd>
              <dt>Unsettled</dt><dd><D k="unsettledPar" shown={fmtUsd(t.unsettledPar)} /></dd>
            </dl>
          </div>
          <div className={`x-card ${t.costDrift + t.priceDrift > 0 ? 'near' : 'ok'}`}>
            <header><b>Cost drift on fills</b></header>
            <span className="x-big"><D k="costDrift" shown={fmtUsd(t.costDrift)} dn={t.costDrift > 0} /></span>
            <dl>
              <dt>Price drift on the rest</dt><dd><D k="priceDrift" shown={fmtUsd(t.priceDrift)} dn={t.priceDrift > 0} /></dd>
              <dt>Outside the model</dt><dd><D k="unplannedPar" shown={fmtUsd(t.unplannedPar)} /></dd>
            </dl>
          </div>
          <div className={`x-card ${slipping.length ? 'breach' : 'ok'}`}>
            <header><b>Tests slipping</b></header>
            <span className="x-big">
              <Derived name="Tests slipping" how={() => ({ title: 'Tests slipping', value: String(slipping.length), formula: 'Tests that pass in the Model but warn or breach in Blended: the fills so far, with the rest bought at today’s prices, no longer reach the plan.', rows: slipping.map((x) => ({ label: `${x.ruleName}${x.group ? ` · ${x.group}` : ''}`, value: `${x.model ? fmtTest(x, x.model.value) : '—'} → ${x.blended ? fmtTest(x, x.blended.value) : '—'}` })) })}>{slipping.length}</Derived>
            </span>
            <dl><dt>Scored</dt><dd>{m.tests.length} tests in each set</dd></dl>
          </div>
        </div>
      </div>

      <div className="x-section">
        <h2>KPIs across the three</h2>
        <p>Each headline measure the indenture holds the CLO to, scored by the compliance engine on each portfolio. Blended less Model is turned around for a maximum, so positive is better.</p>
        <div className="x-frame x-short">
          <table className="da-grid x-table">
            <thead><tr><th className="x-name">Measure</th><th className="num">Limit</th>{SET_KEYS.map((s) => <th key={s} className="num" title={SET_MEANING[s]}>{SET_LABEL[s]}</th>)}<th className="num">Blended less Model</th></tr></thead>
            <tbody>
              {m.kpis.map((k) => (
                <tr key={`${k.ruleCode}`}>
                  <td className="x-name"><div className="x-namebox"><b>{k.metric}{k.rank != null ? ` · rank ${k.rank}` : ''}</b><small>{k.ruleName}</small></div></td>
                  <td className="num"><LimitCell v={v} ruleCode={k.ruleCode} rank={k.rank} ruleName={k.ruleName} limit={k.limit} shown={fmtMeasure(pctMetric(k.metric), k.limit)} /></td>
                  {SET_KEYS.map((s) => (
                    <td key={s} className="num">
                      {k[s] == null ? <span className="x-nil">—</span> : <Derived name={`${k.ruleName} ${SET_LABEL[s]}`} how={() => kpiAcrossHow(m, k, s)}>{fmtMeasure(pctMetric(k.metric), k[s])}</Derived>}{' '}
                      {s === 'filled' && m.beforeClosing && (k.metric === 'OC' || k.metric === 'IC') ? <span className="x-flag">part built</span> : <StatusPill status={k.status[s]} />}
                    </td>
                  ))}
                  <td className={`num ${k.drift != null && k.drift < 0 ? 'x-dn' : ''}`}>{k.drift == null ? <span className="x-nil">—</span> : <Derived name={`${k.ruleName} drift`} how={() => kpiAcrossHow(m, k, 'drift')}>{fmtSigned(k.drift, k.metric === 'WARF' || k.metric === 'WAS' ? 0 : 2)}</Derived>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="x-section">
        <h2>Baselines</h2>
        <p>A baseline is the model as it was known at a moment. Compare with one to see the plan then against the fills and prices now.</p>
        <div className="x-toolbar">
          <label>Targets as at
            <select value={baselineId ?? ''} onChange={(e) => setBaselineId(e.target.value || null)}>
              <option value="">The model now</option>
              {m.baselines.map((b) => <option key={b.id} value={b.id}>{b.label} ({fmtDay(b.knownAt)})</option>)}
            </select>
          </label>
          {!m.readOnly && (
            <>
              <label>Save the model now as <input className="x-search" value={label} placeholder="Baseline name" onChange={(e) => setLabel(e.target.value)} /></label>
              <button type="button" className="btn btn-sm" disabled={busy || !label.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save baseline'}</button>
            </>
          )}
        </div>
        {err ? <ErrorPanel message={`Could not save the baseline: ${err}`} /> : null}
        {saved ? <p className="x-note" role="status">Saved “{saved}”.</p> : null}
        <p className="x-note">
          Model <BoundOr bind={{ entityId: m.model!.id, entityName: m.model!.name, domainCode: 'CLO_MODEL', code: MODEL_ATTR.modelName, name: 'Model name' }} value={m.model!.name} shown={m.model!.name} />,{' '}
          opened {fmtDay(m.model!.opened)}{m.warehouseFunds.length ? <>; fills also come from {m.warehouseFunds.map((w, i) => <span key={w.id}>{i ? ', ' : ''}<RecordLink path={recordPath.fund(w.id)}>{w.name}</RecordLink></span>)}</> : null}.
          {m.readOnly ? ' The CLO is past its effective date: the model is history and is not reshaped.' : ''}
        </p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Targets and reshaping
// ---------------------------------------------------------------------------

const STATE_FILTERS: Array<{ key: string; label: string; test: (r: TargetRow) => boolean }> = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'open', label: 'Still to buy', test: (r) => r.state === 'OPEN' || r.state === 'PARTIAL' },
  { key: 'done', label: 'Filled or over', test: (r) => r.state === 'FILLED' || r.state === 'OVER' },
  { key: 'off', label: 'Outside the model', test: (r) => r.state === 'UNPLANNED' || r.state === 'DROPPED' },
];

function Targets({ v, m, onChanged }: { v: Vehicle; m: CloModel; onChanged: () => void }) {
  const [filter, setFilter] = useState('all');
  const [picked, setPicked] = useState<string | null>(null);
  const rows = m.rows.filter((r) => STATE_FILTERS.find((f) => f.key === filter)!.test(r));
  const row = m.rows.find((r) => r.key === picked) ?? null;
  return (
    <div className="x-split">
      <div className="x-section">
        <h2>Targets and fills</h2>
        <p>Each target against what has been bought of it. Choose a row to reshape it.</p>
        <div className="x-toolbar">
          <label>Show <select value={filter} onChange={(e) => setFilter(e.target.value)}>{STATE_FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label} ({m.rows.filter(f.test).length})</option>)}</select></label>
        </div>
        <div className="x-frame">
          <table className="da-grid x-table">
            <thead>
              <tr>
                <th className="x-name">Security</th><th>State</th><th className="num">Target par</th><th className="num">Filled</th><th className="num">Remaining</th>
                <th className="num">Target price</th><th className="num">Fill price</th><th className="num">Today</th><th className="num">Cost drift</th><th className="num">Price drift</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const name = nameOf(m, r.securityId);
                const s = m.securities.find((x) => x.securityId === r.securityId);
                return (
                  <tr key={r.key} className={`x-click${picked === r.key ? ' x-on' : ''}`} onClick={() => setPicked(picked === r.key ? null : r.key)}>
                    <td className="x-name"><div className="x-namebox"><RecordLink path={recordPath.security(r.securityId)}>{name}</RecordLink><small>{[s?.issuer, s?.ratingMoodys, s?.industry].filter(Boolean).join(' · ')}</small></div></td>
                    <td><span className={`x-st ${STATE_TONE[r.state]}`}>{STATE_LABEL[r.state]}</span>{r.unsettledPar > 0 ? <> <span className="x-flag">unsettled</span></> : null}{r.aboveMax ? <> <span className="x-flag bad">above max</span></> : null}</td>
                    <td className="num"><BoundOr bind={onTarget(r, name, MODEL_ATTR.targetPar, 'Target par')} value={r.targetId ? r.targetPar : null} shown={fmtUsd(r.targetPar)} /></td>
                    <td className="num">{r.filledPar ? <Derived name={`${name} filled`} how={() => rowHow(m, r, 'filled')}>{fmtUsd(r.filledPar)}</Derived> : <span className="x-nil">—</span>}
                      {r.progressPct != null && r.filledPar > 0 ? <small className="x-mut"> <Derived name={`${name} progress`} how={() => rowHow(m, r, 'progress')}>{fmtPct(r.progressPct, 0)}</Derived></small> : null}</td>
                    <td className="num">{r.remainingPar ? <Derived name={`${name} remaining`} how={() => rowHow(m, r, 'remaining')}>{fmtUsd(r.remainingPar)}</Derived> : <span className="x-nil">—</span>}</td>
                    <td className="num"><BoundOr bind={onTarget(r, name, MODEL_ATTR.targetPrice, 'Target price')} value={r.targetPrice} shown={fmtNum(r.targetPrice, 2)} /></td>
                    <td className="num">{r.fillPrice == null ? <span className="x-nil">—</span> : <Derived name={`${name} fill price`} how={() => rowHow(m, r, 'fillPrice')}>{fmtNum(r.fillPrice, 2)}</Derived>}</td>
                    <td className="num"><BoundOr bind={onSecurityPrice(m, r.securityId)} value={r.currentPrice} shown={fmtNum(r.currentPrice, 2)} /></td>
                    <td className={`num ${(r.costDrift ?? 0) > 0 ? 'x-dn' : ''}`}>{r.costDrift == null ? <span className="x-nil">—</span> : <Derived name={`${name} cost drift`} how={() => rowHow(m, r, 'costDrift')}>{fmtUsd(r.costDrift)}</Derived>}</td>
                    <td className={`num ${(r.priceDrift ?? 0) > 0 ? 'x-dn' : ''}`}>{r.priceDrift == null ? <span className="x-nil">—</span> : <Derived name={`${name} price drift`} how={() => rowHow(m, r, 'priceDrift')}>{fmtUsd(r.priceDrift)}</Derived>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <aside className="da-panel x-side">
        {row ? <Reshape key={row.key} v={v} m={m} r={row} onChanged={onChanged} /> : (
          <section>
            <h4>Reshape</h4>
            <p className="x-note">Choose a target to resize, reprice, drop or restore it, or a security outside the model to add it. Each change applies from a date, needs a reason, and keeps the model as it was readable at an earlier Knowledge date.</p>
          </section>
        )}
      </aside>
    </div>
  );
}

/** A reshape input answers right-click: a saved target opens the attribute's sources; a target not yet in the model shows the fill the proposal starts from. */
function InputBind({ m, r, name, code, label, from, children }: { m: CloModel; r: TargetRow; name: string; code: string; label: string; from: 'filled' | 'price'; children: ReactNode }) {
  const bind = onTarget(r, name, code, label);
  if (bind && r.targetId) return <Bound {...bind}>{children}</Bound>;
  return <Derived name={`${name} proposed ${label.toLowerCase()}`} how={() => rowHow(m, r, from === 'filled' ? 'filled' : 'fillPrice')}>{children}</Derived>;
}

function Reshape({ v, m, r, onChanged }: { v: Vehicle; m: CloModel; r: TargetRow; onChanged: () => void }) {
  const host = useSurfaceHost();
  const name = nameOf(m, r.securityId);
  const adding = r.state === 'UNPLANNED';
  const [par, setPar] = useState(String(adding ? r.filledPar : r.targetPar || ''));
  const [price, setPrice] = useState(r.targetPrice != null ? String(r.targetPrice) : r.fillPrice != null ? String(Math.round(r.fillPrice * 100) / 100) : '');
  const [maxPrice, setMaxPrice] = useState(r.maxPrice != null ? String(r.maxPrice) : '');
  const [status, setStatus] = useState<'ACTIVE' | 'DROPPED'>(r.state === 'DROPPED' ? 'DROPPED' : 'ACTIVE');
  const [code, setCode] = useState(adding ? 'SUBSTITUTION' : 'PRICE_MOVED');
  const [effective, setEffective] = useState(m.asOfDate);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { setEffective(m.asOfDate); }, [m.asOfDate]);

  const change = useMemo((): TargetChange | null => {
    const n = (s: string) => (s.trim() === '' ? undefined : Number(s));
    const c: TargetChange = adding ? { securityId: r.securityId, name: `Target: ${name}` } : { targetId: r.targetId! };
    const p = n(par), pr = n(price), mx = n(maxPrice);
    if ([p, pr, mx].some((x) => x != null && !Number.isFinite(x))) return null;
    if (adding || p !== r.targetPar) c.par = p;
    if (adding || pr !== (r.targetPrice ?? undefined)) c.price = pr;
    if (mx !== (r.maxPrice ?? undefined)) c.maxPrice = mx;
    const was = r.state === 'DROPPED' ? 'DROPPED' : 'ACTIVE';
    if (!adding && status !== was) c.status = status;
    return Object.keys(c).length > (adding ? 2 : 1) ? c : null;
  }, [adding, r, name, par, price, maxPrice, status]);

  const apply = async () => {
    if (!change) return;
    setBusy(true); setErr(null); setDone(null);
    const res = await reshapeModel(host, { fundId: v.id, changes: [change], effectiveDate: effective, reason, reasonCode: code });
    setBusy(false);
    if (res.error) { setErr(res.error); return; }
    setDone(`${adding ? 'Added' : 'Changed'} from ${fmtDay(effective)}.`); setReason(''); onChanged();
  };

  return (
    <>
      <section>
        <h4>{name}</h4>
        <dl className="x-facts">
          <dt>State</dt><dd>{STATE_LABEL[r.state]}</dd>
          <dt>Target par</dt><dd><BoundOr bind={onTarget(r, name, MODEL_ATTR.targetPar, 'Target par')} value={r.targetId ? r.targetPar : null} shown={fmtUsd(r.targetPar)} /></dd>
          <dt>Filled</dt><dd>{r.filledPar ? <Derived name={`${name} filled`} how={() => rowHow(m, r, 'filled')}>{fmtUsd(r.filledPar)}</Derived> : <span className="x-nil">—</span>}</dd>
          <dt>Today’s price</dt><dd><BoundOr bind={onSecurityPrice(m, r.securityId)} value={r.currentPrice} shown={fmtNum(r.currentPrice, 2)} /></dd>
          <dt>Last change</dt><dd><BoundOr bind={onTarget(r, name, MODEL_ATTR.reason, 'Change reason')} value={r.reason} shown={reasonLabel(r.reason) || '—'} /></dd>
          {r.note ? <><dt>Note</dt><dd><BoundOr bind={onTarget(r, name, MODEL_ATTR.note, 'Change note')} value={r.note} shown={r.note} /></dd></> : null}
        </dl>
      </section>
      {m.readOnly ? (
        <section><h4>Reshape</h4><p className="x-note">The CLO is past its effective date: the model is history and is not reshaped.</p></section>
      ) : (
        <section>
          <h4>{adding ? 'Add to the model' : 'Reshape'}</h4>
          <div className="x-form">
            <label>Target par <InputBind m={m} r={r} name={name} code={MODEL_ATTR.targetPar} label="Target par" from="filled"><input inputMode="decimal" value={par} onChange={(e) => setPar(e.target.value)} /></InputBind></label>
            <label>Target price <InputBind m={m} r={r} name={name} code={MODEL_ATTR.targetPrice} label="Target price" from="price"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></InputBind></label>
            <label>Max price <InputBind m={m} r={r} name={name} code={MODEL_ATTR.maxPrice} label="Max price" from="price"><input inputMode="decimal" value={maxPrice} placeholder="No limit" onChange={(e) => setMaxPrice(e.target.value)} /></InputBind></label>
            {!adding && (
              <label>Status <select value={status} onChange={(e) => setStatus(e.target.value as 'ACTIVE' | 'DROPPED')}><option value="ACTIVE">Active</option><option value="DROPPED">Dropped</option></select></label>
            )}
            <label>Why <select value={code} onChange={(e) => setCode(e.target.value)}>{REASONS.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></label>
            <label>From <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} /></label>
            <label>Reason <input value={reason} placeholder="What changed" onChange={(e) => setReason(e.target.value)} /></label>
          </div>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy || !change || !reason.trim() || !effective} onClick={() => void apply()}>
            {busy ? 'Saving…' : adding ? 'Add to model' : 'Apply change'}
          </button>
          {!change && !done ? <p className="x-note">Change a figure or the status to apply.</p> : null}
          {err ? <ErrorPanel message={`Could not reshape: ${err}`} /> : null}
          {done ? <p className="x-note" role="status">{done} The figures above are rescored.</p> : null}
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Distribution
// ---------------------------------------------------------------------------

const SPLITS: SplitDimension[] = ['industry', 'rating', 'maturity', 'price', 'spread'];

function Distribution({ m }: { m: CloModel }) {
  const [dim, setDim] = useState<SplitDimension>('industry');
  const d = m.drift.find((x) => x.dimension === dim);
  const figures: Array<{ key: Parameters<typeof setFigureHow>[2]; label: string; fmt: (set: SetKey) => string }> = [
    { key: 'par', label: 'Par', fmt: (s) => fmtUsd(m.sets[s].figures.par) },
    { key: 'count', label: 'Positions', fmt: (s) => String(m.sets[s].figures.count) },
    { key: 'obligors', label: 'Obligors', fmt: (s) => String(m.sets[s].figures.obligors) },
    { key: 'weightedPrice', label: 'Weighted price', fmt: (s) => fmtNum(m.sets[s].figures.weightedPrice, 2) },
    { key: 'weightedSpreadBps', label: 'Weighted spread', fmt: (s) => `${fmtNum(m.sets[s].figures.weightedSpreadBps, 0)} bps` },
    { key: 'parBuild', label: 'Par build', fmt: (s) => fmtUsd(m.sets[s].figures.parBuild) },
  ];
  return (
    <>
      <div className="x-section">
        <h2>The three portfolios</h2>
        <p>{SET_KEYS.map((s) => `${SET_LABEL[s]}: ${SET_MEANING[s]}`).join(' ')}</p>
        <div className="x-frame x-short">
          <table className="da-grid x-table">
            <thead><tr><th className="x-name">Figure</th>{SET_KEYS.map((s) => <th key={s} className="num">{SET_LABEL[s]}</th>)}</tr></thead>
            <tbody>
              {figures.map((f) => (
                <tr key={f.key}>
                  <td className="x-name">{f.label}</td>
                  {SET_KEYS.map((s) => <td key={s} className="num"><Derived name={`${SET_LABEL[s]} ${f.label}`} how={() => setFigureHow(m, s, f.key)}>{f.fmt(s)}</Derived></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="x-section">
        <h2>Distribution drift</h2>
        <p>Each bucket’s share of par in each portfolio. Blended less Model, in points, shows where the warehouse is heading heavier or lighter than planned.</p>
        <div className="x-toolbar">
          <label>Split by <select value={dim} onChange={(e) => setDim(e.target.value as SplitDimension)}>{SPLITS.map((s) => <option key={s} value={s}>{SPLIT_LABEL[s]}</option>)}</select></label>
        </div>
        <div className="x-frame">
          <table className="da-grid x-table">
            <thead><tr><th className="x-name">{SPLIT_LABEL[dim]}</th>{SET_KEYS.map((s) => <th key={s} className="num">{SET_LABEL[s]}</th>)}<th className="num">Blended less Model</th><th>Drift</th></tr></thead>
            <tbody>
              {(d?.buckets || []).map((b) => (
                <tr key={b.key}>
                  <td className="x-name">{b.label}</td>
                  {SET_KEYS.map((s) => {
                    const pct = s === 'model' ? b.modelPct : s === 'blended' ? b.blendedPct : b.filledPct;
                    return <td key={s} className="num">{pct ? <Derived name={`${b.label} ${SET_LABEL[s]}`} how={() => bucketHow(m, dim, b.key, b.label, s)}>{fmtPct(pct, 1)}</Derived> : <span className="x-nil">—</span>}</td>;
                  })}
                  <td className={`num ${Math.abs(b.driftPts) >= 2 ? (b.driftPts > 0 ? 'x-chg' : 'x-chg') : ''}`}><Derived name={`${b.label} drift`} how={() => bucketHow(m, dim, b.key, b.label, 'drift')}>{fmtSigned(b.driftPts, 1, ' pts')}</Derived></td>
                  <td><span className="x-drift" aria-hidden="true"><i className={b.driftPts >= 0 ? 'up' : 'dn'} style={{ width: `${Math.min(50, Math.abs(b.driftPts) * 5)}%` }} /></span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tests across the sets
// ---------------------------------------------------------------------------

/** A limit cell: the indenture value it comes from (right-click opens its sources), or the rule's own limit. */
function LimitCell({ v, ruleCode, rank, ruleName, limit, shown }: { v: Vehicle; ruleCode: string; rank: number | null; ruleName: string; limit: number | null; shown: string }) {
  if (limit == null) return <span className="x-nil">—</span>;
  const test = v.tests.find((x) => x.ruleCode === ruleCode && (rank == null || x.rank === rank)) ?? v.tests.find((x) => x.ruleCode === ruleCode);
  const bind = test ? limitBind(v, test) : null;
  if (bind) return <Bound {...bind} value={shown}>{shown}</Bound>;
  return <Derived name={`${ruleName} limit`} how={() => ({ title: `${ruleName} · Limit`, value: shown, formula: 'The rule’s own limit: the indenture data holds no number for it. The same limit applies to the Model, Blended and Filled portfolios.' })}>{shown}</Derived>;
}

function Tests({ v, m }: { v: Vehicle; m: CloModel }) {
  const [only, setOnly] = useState(true);
  const list = m.tests.filter((t) => !only || t.slipping || failing(t.model?.status) || failing(t.blended?.status) || (failing(t.filled?.status) && !t.filledInformational));
  return (
    <div className="x-section">
      <h2>Indenture tests on each portfolio</h2>
      <p>Every test the CLO is enrolled in, scored by the compliance engine on the Model, Blended and Filled portfolios. Slipping: passes in the Model but not in Blended.{m.beforeClosing ? ' Before closing, coverage tests on Filled read a part-built book against the planned notes: shown, not judged.' : ''}</p>
      <div className="x-toolbar">
        <label><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Only tests failing or slipping in some portfolio</label>
        <span className="x-note">{list.length} of {m.tests.length} shown</span>
      </div>
      <div className="x-frame">
        <table className="da-grid x-table">
          <thead><tr><th className="x-name">Test</th><th className="num">Limit</th>{SET_KEYS.map((s) => <th key={s} className="num">{SET_LABEL[s]}</th>)}<th className="num">Blended less Model</th></tr></thead>
          <tbody>
            {list.map((t) => (
              <tr key={`${t.ruleCode}|${t.group ?? ''}`}>
                <td className="x-name"><div className="x-namebox"><b>{t.ruleName}</b><small>{[t.group, t.slipping ? 'slipping' : null].filter(Boolean).join(' · ')}</small></div></td>
                <td className="num"><LimitCell v={v} ruleCode={t.ruleCode} rank={t.rank} ruleName={t.ruleName} limit={(t.blended ?? t.model ?? t.filled)?.limit ?? null} shown={fmtTest(t, (t.blended ?? t.model ?? t.filled)?.limit)} /></td>
                {SET_KEYS.map((s) => {
                  const st = t[s];
                  return (
                    <td key={s} className="num">
                      {st?.value == null ? <span className="x-nil">—</span> : <Derived name={`${t.ruleName} ${SET_LABEL[s]}`} how={() => testAcrossHow(m, t, s)}>{fmtTest(t, st.value)}</Derived>}{' '}
                      {s === 'filled' && t.filledInformational ? <span className="x-flag">part built</span> : st ? <StatusPill status={st.status} /> : null}
                    </td>
                  );
                })}
                <td className={`num ${t.drift != null && t.drift < 0 ? 'x-dn' : ''}`}>{t.drift == null ? <span className="x-nil">—</span> : <Derived name={`${t.ruleName} drift`} how={() => ({ title: `${t.ruleName} · Blended less Model`, value: fmtTest(t, t.drift), formula: 'Blended less Model, turned around for a maximum, so positive is better against the limit.', rows: [{ label: 'Model', value: fmtTest(t, t.model?.value) }, { label: 'Blended', value: fmtTest(t, t.blended?.value) }] })}>{fmtSigned(t.drift, 2)}</Derived>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.length === 0 ? <Empty>Every test passes in every portfolio.</Empty> : null}
    </div>
  );
}
