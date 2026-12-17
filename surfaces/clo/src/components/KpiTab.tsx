'use client';

import type { Kpi, Vehicle } from '../lib/data';
import { collateralHow, kpiHow, parHow } from '../lib/how';
import { fmtMeasure, fmtPct, fmtUsd } from '../lib/format';
import { kpiKey, orderOpenFirst } from '../lib/view';
import { COMPARE_VIEWS, COMPARE_VIEW_LABEL, COMPOSITION_NOTE, compareRows, type CompareView, type CompositionView } from '../lib/compare';
import { Derived, ErrorPanel, Gauge, Loading, StatusPill } from './common';

export { COMPARE_VIEWS, type CompareView };


/** One measure for one CLO, from the engine, coloured when it is past its limit. */
function KpiCell({ v, asOf, k }: { v: Vehicle; asOf: string; k: Kpi | null }) {
  if (!k || k.value == null) return <span className="x-nil">—</span>;
  const tone = k.status === 'HARD_BREACH' ? 'x-dn' : undefined;
  return <Derived className={tone} name={`${v.name} ${k.label}`} how={() => kpiHow(v, asOf, k)}>{fmtMeasure(k.metric, k.value)}</Derived>;
}

const TONE: Record<string, string> = { PASS: 'ok', HARD_BREACH: 'breach', SOFT_BREACH: 'near' };

/** One measure against its limit. */
function KpiCard({ v, asOf, k }: { v: Vehicle; asOf: string; k: Kpi }) {
  const cushion = k.cushion == null ? null : k.metric === 'OC' || k.metric === 'IC' || k.metric === 'CCC' ? fmtPct(k.cushion) : fmtMeasure(k.metric, k.cushion);
  return (
    <div className={`x-card ${TONE[k.status] || 'na'}`}>
      <header><b>{k.label}</b><StatusPill status={k.status} /></header>
      <span className="x-big">{k.value == null ? <span className="x-nil">—</span> : <Derived name={`${v.name} ${k.label}`} how={() => kpiHow(v, asOf, k)}>{fmtMeasure(k.metric, k.value)}</Derived>}</span>
      <Gauge value={k.value} limit={k.limit} direction={k.direction} />
      <dl>
        <dt>{k.direction === 'MIN' ? 'Minimum' : 'Maximum'}</dt>
        <dd>{k.limit == null ? <span className="x-nil">—</span> : <Derived name={`${k.label} limit`} how={() => kpiHow(v, asOf, k)}>{fmtMeasure(k.metric, k.limit)}</Derived>}</dd>
        <dt>Cushion</dt>
        <dd className={k.cushion != null && k.cushion < 0 ? 'x-dn' : undefined}>{cushion == null ? <span className="x-nil">—</span> : <Derived name={`${k.label} cushion`} how={() => kpiHow(v, asOf, k)}>{cushion}</Derived>}</dd>
        <dt>Cushion, share of limit</dt>
        <dd>{k.cushionPct == null ? <span className="x-nil">—</span> : <Derived name={`${k.label} cushion share`} how={() => kpiHow(v, asOf, k)}>{fmtPct(k.cushionPct, 1)}</Derived>}</dd>
      </dl>
    </div>
  );
}

/** One split of every CLO's book: a row per bucket, a cell per CLO with its share of collateral par, and a total row. */
function CompositionRows({ view, vehicles, openId }: { view: CompositionView; vehicles: Vehicle[]; openId: string }) {
  const rows = compareRows(vehicles, view);
  const cls = (veh: Vehicle) => `num${veh.id === openId ? ' x-self' : ''}`;
  return (
    <>
      {rows.map((r) => (
        <tr key={r.key}>
          <td className="x-name">{r.label}</td>
          {vehicles.map((veh, i) => {
            const b = r.cells[i];
            if (!b) return <td key={veh.id} className={cls(veh)}><span className="x-nil" title={`${veh.name} holds nothing in ${r.label}`}>0.0%</span></td>;
            return (
              <td key={veh.id} className={cls(veh)}>
                <Derived name={`${veh.name} ${r.label} share`} how={() => parHow(`${veh.name} · ${r.label}`, b.par, `Funded par of the ${b.count} holdings in ${r.label}, added up; the share is that over collateral par (${fmtUsd(veh.collateral.par)}).`, b.holdings)}>{fmtPct(b.pct, 1)}</Derived>
              </td>
            );
          })}
        </tr>
      ))}
      <tr className="x-total">
        <td className="x-name">Collateral par</td>
        {vehicles.map((veh) => <td key={veh.id} className={cls(veh)}><Derived name={`${veh.name} collateral par`} how={() => collateralHow(veh, 'par')}>{fmtUsd(veh.collateral.par)}</Derived></td>)}
      </tr>
    </>
  );
}

/**
 * `peers` is every CLO, the open one included, for the comparison. It is read when this tab is
 * first opened, so the open CLO's own measures do not wait for it.
 */
export function KpiTab({ asOf, v, peers, peersLoading, peersError, onRetry, view, setView }: {
  asOf: string; v: Vehicle; peers: Vehicle[] | null; peersLoading: boolean; peersError: string | null; onRetry: () => void;
  view: CompareView; setView: (next: CompareView) => void;
}) {
  // The open CLO leads the comparison and is set apart; the others follow in the book's order.
  const vehicles = peers ? orderOpenFirst(peers, v.id) : [];
  const quality = v.kpis.filter((k) => k.rank == null);
  const coverage = v.kpis.filter((k) => k.rank != null);
  // Rows of the cross-CLO matrix: every measure any CLO has, quality first, then coverage by rank.
  const rows: Array<{ key: string; label: string; metric: Kpi['metric']; rank: number | null }> = [];
  for (const veh of vehicles) for (const k of veh.kpis) if (!rows.some((r) => r.key === kpiKey(k))) rows.push({ key: kpiKey(k), label: k.rank == null ? k.label : `${k.metric} rank ${k.rank}`, metric: k.metric, rank: k.rank });
  rows.sort((a, b) => (a.rank ?? -1) - (b.rank ?? -1) || (a.metric === 'OC' ? -1 : 1));
  return (
    <>
      <div className="x-section">
        <h2>Collateral quality</h2>
        <p>Each measure as the compliance engine scores it, against the limit in the indenture. The bar shows how much of the limit is used.</p>
        <div className="x-cards">{quality.map((k) => <KpiCard key={kpiKey(k)} v={v} asOf={asOf} k={k} />)}</div>
      </div>
      <div className="x-section">
        <h2>Coverage tests</h2>
        <p>Overcollateralization and interest coverage for each class, against the class trigger. A test for a class covers every class ranked with or above it.</p>
        {coverage.length ? <div className="x-cards">{coverage.map((k) => <KpiCard key={kpiKey(k)} v={v} asOf={asOf} k={k} />)}</div> : <p className="x-note">The engine scored no coverage test for this CLO.</p>}
      </div>
      <div className="x-section">
        <h2>Across every CLO</h2>
        <p>{view === 'measures'
          ? 'The same measures for each CLO, this CLO first and shaded. Red is past its limit. Coverage tests are listed by the seniority rank they cover, since class letters differ between deals.'
          : `${COMPOSITION_NOTE[view]} This CLO is first and shaded.`}</p>
        <div className="x-subtabs" role="tablist" aria-label="Compare CLOs by">
          {COMPARE_VIEWS.map((k) => (
            <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{COMPARE_VIEW_LABEL[k]}</button>
          ))}
        </div>
        {peersError && !peers ? <ErrorPanel message={`Could not read the other CLOs: ${peersError}`} onRetry={onRetry} /> : null}
        {!peers && !peersError ? <Loading text={peersLoading ? 'Reading every CLO…' : 'The other CLOs are read when this tab is opened.'} /> : null}
        {peers ? (
        <div className="x-frame">
          <table className="da-grid x-table">
            <thead>
              <tr>
                <th className="x-name">{view === 'measures' ? 'Measure' : COMPARE_VIEW_LABEL[view]}</th>
                {vehicles.map((veh) => (
                  <th key={veh.id} className={`num${veh.id === v.id ? ' x-self' : ''}`} aria-current={veh.id === v.id ? 'true' : undefined}>
                    {veh.name}
                    {veh.id === v.id ? <small className="x-selftag">This CLO</small> : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view === 'measures' ? rows.map((r) => (
                <tr key={r.key}>
                  <td className="x-name">{r.label}</td>
                  {vehicles.map((veh) => {
                    const k = veh.kpis.find((x) => kpiKey(x) === r.key) ?? null;
                    return <td key={veh.id} className={`num${veh.id === v.id ? ' x-self' : ''}`}><KpiCell v={veh} asOf={asOf} k={k} /></td>;
                  })}
                </tr>
              )) : <CompositionRows view={view} vehicles={vehicles} openId={v.id} />}
            </tbody>
          </table>
        </div>
        ) : null}
      </div>
    </>
  );
}
