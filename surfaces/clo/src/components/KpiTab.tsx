'use client';

import type { Kpi, Vehicle } from '../lib/data';
import { kpiHow } from '../lib/how';
import { fmtMeasure, fmtPct } from '../lib/format';
import { kpiKey, orderOpenFirst } from '../lib/view';
import { Derived, ErrorPanel, Gauge, Loading, StatusPill } from './common';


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

/**
 * `peers` is every CLO, the open one included, for the comparison. It is read when this tab is
 * first opened, so the open CLO's own measures do not wait for it.
 */
export function KpiTab({ asOf, v, peers, peersLoading, peersError, onRetry }: {
  asOf: string; v: Vehicle; peers: Vehicle[] | null; peersLoading: boolean; peersError: string | null; onRetry: () => void;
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
        <p>The same measures for each CLO, this CLO first and shaded. Red is past its limit. Coverage tests are listed by the seniority rank they cover, since class letters differ between deals.</p>
        {peersError && !peers ? <ErrorPanel message={`Could not read the other CLOs: ${peersError}`} onRetry={onRetry} /> : null}
        {!peers && !peersError ? <Loading text={peersLoading ? 'Reading every CLO…' : 'The other CLOs are read when this tab is opened.'} /> : null}
        {peers ? (
        <div className="x-frame">
          <table className="da-grid x-table">
            <thead>
              <tr>
                <th className="x-name">Measure</th>
                {vehicles.map((veh) => (
                  <th key={veh.id} className={`num${veh.id === v.id ? ' x-self' : ''}`} aria-current={veh.id === v.id ? 'true' : undefined}>
                    {veh.name}
                    {veh.id === v.id ? <small className="x-selftag">This CLO</small> : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td className="x-name">{r.label}</td>
                  {vehicles.map((veh) => {
                    const k = veh.kpis.find((x) => kpiKey(x) === r.key) ?? null;
                    return <td key={veh.id} className={`num${veh.id === v.id ? ' x-self' : ''}`}><KpiCell v={veh} asOf={asOf} k={k} /></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        ) : null}
      </div>
    </>
  );
}
