'use client';

import { useEffect, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Kpi, MatrixCell, MatrixPointChange, Vehicle } from '../lib/data';
import { ATTR, chooseMatrixPoint } from '../lib/data';
import { onTxn } from '../lib/binds';
import { kpiHow, matrixCellHow, matrixPointHow } from '../lib/how';
import { fmtBps, fmtDay, fmtNum } from '../lib/format';
import { Bound, BoundOr, Derived, Empty, ErrorPanel, StatusPill } from './common';

const kpi = (v: Vehicle, metric: Kpi['metric']) => v.kpis.find((k) => k.metric === metric && k.rank == null) ?? null;
const cellKey = (c: { diversity: number; spreadBps: number }) => `${c.diversity}:${c.spreadBps}`;

/** The book's measure, worked out by the engine; right-click shows how. */
function BookValue({ v, asOf, metric, shown }: { v: Vehicle; asOf: string; metric: Kpi['metric']; shown: string }) {
  const k = kpi(v, metric);
  if (!k || k.value == null) return <span className="x-nil">—</span>;
  return <Derived name={`${v.name} ${k.label}`} how={() => kpiHow(v, asOf, k)}>{shown}</Derived>;
}

/** A room figure: what is left on one axis at one point, negative when the book falls short. */
function Room({ v, c, axis }: { v: Vehicle; c: MatrixCell; axis: 'warf' | 'was' | 'diversity' }) {
  const n = axis === 'warf' ? c.warfCushion : axis === 'was' ? c.wasCushion : c.diversityCushion;
  if (n == null) return <span className="x-nil">—</span>;
  const shown = axis === 'was' ? `${n > 0 ? '+' : ''}${fmtNum(n)} bps` : `${n > 0 ? '+' : ''}${fmtNum(n, axis === 'diversity' ? 1 : 0)}`;
  return <Derived className={n < 0 ? 'x-dn' : undefined} name={`${axis} room at ${c.diversity} / ${c.spreadBps}`} how={() => matrixCellHow(v, c)}>{shown}</Derived>;
}

/**
 * The CLO's Moody's test matrix: the point in force, the grid scored against the book, and moving
 * to another point from a date. Every number is the platform's (cloBook's matrix view and the
 * compliance engine's WARF, WAS and diversity); the tab only arranges them.
 */
export function MatrixTab({ v, asOf, onChanged }: { v: Vehicle; asOf: string; onChanged: () => void }) {
  const host = useSurfaceHost();
  const m = v.matrix;
  const current = m.cells.find((c) => c.current) ?? null;
  const [chosen, setChosen] = useState<string | null>(null);
  const [effective, setEffective] = useState(asOf);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<MatrixPointChange | null>(null);
  useEffect(() => { setEffective(asOf); }, [asOf]);
  const pick = m.cells.find((c) => cellKey(c) === chosen) ?? null;

  if (!m.grid) {
    return (
      <Empty>
        {m.problem
          ? <>This CLO’s matrix cannot be read: {m.problem}. Fix the <BoundOr bind={onTxn(v, ATTR.matrix, 'Moody’s test matrix')} value="set" shown="Moody’s test matrix" /> on the CLO transaction.</>
          : <>This CLO has no Moody’s test matrix. Add the indenture’s grid as the CLO transaction’s Moody’s test matrix (diversity rows, spread columns in bps, the maximum WARF in each cell) and it shows here.</>}
      </Empty>
    );
  }
  const grid = m.grid;

  const submit = async () => {
    if (!pick) return;
    setBusy(true);
    setError(null);
    setDone(null);
    const r = await chooseMatrixPoint(host, { fundId: v.id, diversity: pick.diversity, spreadBps: pick.spreadBps, effectiveDate: effective, reason });
    setBusy(false);
    if (r.error || !r.change) { setError(r.error || 'Nothing came back.'); return; }
    setDone(r.change);
    setReason('');
    setChosen(null);
    onChanged();
  };

  const matrixBind = onTxn(v, ATTR.matrix, 'Moody’s test matrix');
  return (
    <>
      <div className="x-section">
        <h2>Point in force</h2>
        <p>The point the manager has elected on the indenture’s matrix, and the book’s WARF, spread and diversity against it, as of {fmtDay(asOf)}.</p>
        <div className="x-cards">
          <div className={`x-card ${current ? (current.passes ? 'ok' : 'breach') : 'na'}`}>
            <header><b>Point</b>{current ? <StatusPill status={current.passes ? 'PASS' : 'HARD_BREACH'} /> : null}</header>
            <span className="x-big">
              <BoundOr bind={onTxn(v, ATTR.matrixRow, 'Matrix point: diversity')} value={m.point.diversity} shown={fmtNum(m.point.diversity)} />
              <small> / </small>
              <BoundOr bind={onTxn(v, ATTR.matrixColumn, 'Matrix point: spread')} value={m.point.spreadBps} shown={fmtBps(m.point.spreadBps)} />
            </span>
            <dl>
              <dt>Maximum WARF</dt>
              <dd>{m.point.maxWarf == null ? <span className="x-nil">—</span> : <Derived name="Maximum WARF at the point" how={() => matrixPointHow(v)}>{fmtNum(m.point.maxWarf)}</Derived>}</dd>
              {!m.point.onGrid && m.point.diversity != null ? <><dt>On the grid</dt><dd className="x-dn">No: the point is not a cell of the matrix</dd></> : null}
            </dl>
          </div>
          <div className="x-card na">
            <header><b>Book WARF</b></header>
            <span className="x-big"><BookValue v={v} asOf={asOf} metric="WARF" shown={fmtNum(m.book.warf)} /></span>
            <dl><dt>Room at the point</dt><dd>{current ? <Room v={v} c={current} axis="warf" /> : <span className="x-nil">—</span>}</dd></dl>
          </div>
          <div className="x-card na">
            <header><b>Book spread (WAS)</b></header>
            <span className="x-big"><BookValue v={v} asOf={asOf} metric="WAS" shown={fmtBps(m.book.was)} /></span>
            <dl><dt>Room at the point</dt><dd>{current ? <Room v={v} c={current} axis="was" /> : <span className="x-nil">—</span>}</dd></dl>
          </div>
          <div className="x-card na">
            <header><b>Book diversity</b></header>
            <span className="x-big"><BookValue v={v} asOf={asOf} metric="DIVERSITY" shown={fmtNum(m.book.diversity, 1)} /></span>
            <dl><dt>Room at the point</dt><dd>{current ? <Room v={v} c={current} axis="diversity" /> : <span className="x-nil">—</span>}</dd></dl>
          </div>
        </div>
        <p className="x-note">
          {m.passing} of {m.cells.length} points pass today.{' '}
          {m.recommended
            ? <>The point with the most WARF room is diversity {m.recommended.diversity} and {fmtBps(m.recommended.spreadBps)}, a maximum WARF of {fmtNum(m.recommended.maxWarf)} ({fmtNum(m.recommended.warfCushion)} of room).</>
            : <>No point passes: the book falls short of every cell on at least one axis.</>}
        </p>
      </div>

      <div className="x-section">
        <h2>Matrix</h2>
        <p>Rows are the minimum diversity score, columns the minimum spread, each cell the maximum WARF. Green cells pass with today’s book, the outlined cell is the point in force, and the starred cell has the most WARF room. Choose a cell to move to it.</p>
        <div className="x-frame">
          <table className="da-grid x-table x-matrix">
            <thead>
              <tr>
                <th className="x-name">Diversity \ spread</th>
                {grid.spreadBps.map((s) => <th key={s} className="num">{matrixBind ? <Bound {...matrixBind} value={fmtBps(s)}>{fmtBps(s)}</Bound> : fmtBps(s)}</th>)}
              </tr>
            </thead>
            <tbody>
              {grid.diversity.map((d) => (
                <tr key={d}>
                  <th className="x-name" scope="row">{matrixBind ? <Bound {...matrixBind} value={fmtNum(d)}>{fmtNum(d)}</Bound> : fmtNum(d)}</th>
                  {grid.spreadBps.map((s) => {
                    const c = m.cells.find((x) => x.diversity === d && x.spreadBps === s)!;
                    const cls = ['num', 'x-cell', c.passes ? 'pass' : 'fail', c.current ? 'now' : '', chosen === cellKey(c) ? 'picked' : ''].filter(Boolean).join(' ');
                    return (
                      <td key={s} className={cls}>
                        <button type="button" className="x-cellbtn" aria-pressed={chosen === cellKey(c)} title={`Diversity ${d}, ${fmtBps(s)}: maximum WARF ${fmtNum(c.maxWarf)}. ${c.passes ? 'Passes' : 'Fails'} with today’s book. Choose to move to this point.`} onClick={() => setChosen(chosen === cellKey(c) ? null : cellKey(c))}>
                          {matrixBind ? <Bound {...matrixBind} value={fmtNum(c.maxWarf)}>{fmtNum(c.maxWarf)}</Bound> : fmtNum(c.maxWarf)}
                          {c.recommended ? <span className="x-star" aria-label="most WARF room"> ★</span> : null}
                        </button>
                        <small><Room v={v} c={c} axis="warf" /></small>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="x-note">Under each cell: the WARF room, the cell less the book’s WARF. Right-click a cell’s room for all three axes.</p>
      </div>

      <div className="x-section">
        <h2>Move to a point</h2>
        {!pick ? <p>Choose a cell in the matrix above.</p> : (
          <>
            <p>
              Diversity {pick.diversity} and {fmtBps(pick.spreadBps)}, a maximum WARF of {fmtNum(pick.maxWarf)}.{' '}
              {pick.passes ? 'Today’s book passes at this point.' : <span className="x-dn">Today’s book fails at this point.</span>}{' '}
              From the date below, the CLO’s WARF, WAS and diversity limits become this point’s, and the old ones end the day before.
            </p>
            <div className="x-toolbar">
              <label>From <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} /></label>
              <label>Reason <input className="x-search" value={reason} placeholder="Why the point changes" onChange={(e) => setReason(e.target.value)} /></label>
              <button type="button" className="btn btn-sm btn-primary" disabled={busy || !reason.trim() || !effective} onClick={() => void submit()}>{busy ? 'Moving…' : 'Move to this point'}</button>
            </div>
          </>
        )}
        {error ? <ErrorPanel message={`Could not move the point: ${error}`} /> : null}
        {done ? (
          <p className="x-note" role="status">
            Moved to diversity {done.diversity} and {fmtBps(done.spreadBps)} from {fmtDay(done.effective)}. Limits set: {done.targets.map((t) => `${t.rule} ${fmtNum(t.to)}`).join(', ') || 'none'}.
            {done.notEnrolled.length ? ` Not enrolled, so not scored: ${done.notEnrolled.map((t) => t.rule).join(', ')}.` : ''}
          </p>
        ) : null}
      </div>
    </>
  );
}
