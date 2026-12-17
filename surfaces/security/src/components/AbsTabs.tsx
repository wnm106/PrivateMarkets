'use client';

import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { Flag, SecurityBook } from '../lib/data';
import type { AbsInputs, AbsStructure, AssumptionKey, CollateralMonth, FlowRow, HeldPosition, LineSummary, NoteSummary, PaymentPeriod } from '../lib/abs';
import { ABS_ATTR } from '../lib/abs';
import {
  assumptionHow, equityPeriodHow, heldFlowHow, heldShareHow, heldTotalHow, indexHow, lineProjectedHow, monthHow, noteHow, notePeriodHow, ocHow, onLine, onNote, onVehicle,
  periodHow, poolAverageHow, poolProjectedHow, poolTotalHow, positionFlowHow, factorHow,
} from '../lib/abs-how';
import { recordPath, type Derivation } from '../lib/binds';
import { returnHow } from '../lib/how';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtPrice, fmtRate, fmtUsd, fmtX, words } from '../lib/format';
import { Bound, BoundOr, Derived, DerivedOr, ErrorPanel, Loading, RecordLink, toPanel } from './common';
import { Badge, Col, Flags, Line, Section, Seg, Tile, Tiles } from './ui';
import { BarChart, LineChart, type Series } from './charts';
import { Total } from './parts';

const gridHeight = (rows: number, row = 40) => `${Math.min(560, 104 + Math.max(rows, 1) * row)}px`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtMonth = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const yrs = (v: number | null | undefined) => (v == null ? '—' : `${fmtNum(v, 2)} yrs`);
const num = (raw: string): number | null => { const t = raw.trim().replace(/[,%$]/g, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
const COLORS: Series['color'][] = [1, 2, 3, 4, 5, 6, 7];
/** A factor always shows four places: 1.0000, 0.7318. */
const fmtFactor = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(4));
const FROM_WORD = { PAGE: 'page', LINE: 'line', VEHICLE: 'vehicle', DEFAULT: 'default' } as const;

/** Payments by calendar year, for the charts. */
function byYear<T extends { date: string }>(rows: readonly T[], pick: (r: T) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.date.slice(0, 4), (out.get(r.date.slice(0, 4)) ?? 0) + pick(r));
  return out;
}

/** The headline figures for a class of an asset-backed vehicle. */
export function AbsRibbon({ book, abs }: { book: SecurityBook; abs: AbsStructure | null }) {
  const n = abs?.thisNote ?? null;
  const next = abs?.held.nextPayment ?? null;
  const Fact = ({ label, sub, children }: { label: string; sub?: ReactNode; children: ReactNode }) => <div className="da-fact"><span>{label}</span><strong>{children}</strong>{sub ? <small>{sub}</small> : null}</div>;
  return (
    <div className="da-ribbon x-ribbon">
      <Fact label="Next payment to us" sub={next ? fmtDay(next.date) : 'none projected'}>{abs && next ? <Derived name="Our next payment" how={() => heldFlowHow(abs, next)}>{fmtUsd(next.total)}</Derived> : <span className="x-nil">—</span>}</Fact>
      <Fact label="Par held"><Total book={book} field="par" compact /></Fact>
      <Fact label="Share of the class">{abs ? <DerivedOr name="Our share of the class" value={abs.held.sharePct} shown={fmtPct(abs.held.sharePct, 2)} how={() => heldShareHow(abs)} /> : '—'}</Fact>
      <Fact label="Rate" sub={n && !n.residual ? n.rateLabel : 'what is left'}>{abs && n && !n.residual ? <DerivedOr name="Rate now" value={n.ratePctNow} shown={fmtPct(n.ratePctNow, 3)} how={() => noteHow(abs, n, 'rate')} /> : <span>{n?.residual ? 'Residual' : '—'}</span>}</Fact>
      <Fact label="Class factor" sub={n ? `balance ${fmtUsd(n.balance)}` : undefined}>{abs && n ? <DerivedOr name="Factor" value={n.factor} shown={fmtFactor(n.factor)} how={() => noteHow(abs, n, 'factor')} /> : '—'}</Fact>
      <Fact label="Average life">{abs && n ? <DerivedOr name="Average life" value={n.walYears} shown={yrs(n.walYears)} how={() => noteHow(abs, n, 'wal')} /> : '—'}</Fact>
      <Fact label="Yield at the mark" sub={n?.price != null ? `mark ${fmtPrice(n.price)}` : undefined}>{abs && n ? <DerivedOr name="Yield at the mark" value={n.yieldAtMarkPct} shown={fmtPct(n.yieldAtMarkPct, 2)} how={() => noteHow(abs, n, 'yield')} /> : '—'}</Fact>
      <Fact label="Fair value held"><Total book={book} field="fairValue" compact /></Fact>
    </div>
  );
}

// ======================================================================== the assumptions a run is made at

/** One input of the projection. Right-click opens where its value comes from, unless it is being typed in. */
function Field({ label, how, width, children }: { label: string; how: () => Derivation; width?: number; children: ReactNode }) {
  const host = useSurfaceHost();
  const open = (event: MouseEvent) => {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (active && (event.currentTarget as HTMLElement).contains(active) && active.tagName === 'INPUT') return;
    event.preventDefault();
    host.inspectDerived(toPanel(how(), host));
  };
  return (
    <label className="x-field x-derived" data-derived={label} title={`${label}: right-click to see where it comes from`} onContextMenu={open} style={width ? { ['--x-w' as string]: `${width}px` } : undefined}>
      <span>{label}</span>
      {children}
    </label>
  );
}

const text = (v: number | null | undefined) => (v == null ? '' : String(v));

/** What the projection runs at: blank keeps each pool line's own (or the vehicle's, or the default). */
export function AssumptionsBar({ abs, loading, onRun }: { abs: AbsStructure; loading: boolean; onRun: (inputs: Partial<AbsInputs> | null) => void }) {
  const i = abs.inputs;
  const [draft, setDraft] = useState(() => ({ cpr: text(i.cprPct), cdr: text(i.cdrPct), sev: text(i.severityPct), lag: text(i.recoveryLagMonths), shift: text(i.rateShiftBps), call: i.exerciseCall !== false }));
  useEffect(() => { setDraft({ cpr: text(i.cprPct), cdr: text(i.cdrPct), sev: text(i.severityPct), lag: text(i.recoveryLagMonths), shift: text(i.rateShiftBps), call: i.exerciseCall !== false }); }, [i.cprPct, i.cdrPct, i.severityPct, i.recoveryLagMonths, i.rateShiftBps, i.exerciseCall]);
  const run = () => {
    const out: Partial<AbsInputs> = {};
    const set = (k: keyof AbsInputs, v: number | null) => { if (v != null) (out as Record<string, unknown>)[k] = v; };
    set('cprPct', num(draft.cpr)); set('cdrPct', num(draft.cdr)); set('severityPct', num(draft.sev)); set('recoveryLagMonths', num(draft.lag)); set('rateShiftBps', num(draft.shift));
    if (!draft.call) out.exerciseCall = false;
    onRun(Object.keys(out).length ? out : null);
  };
  const onKey = (event: React.KeyboardEvent) => { if (event.key === 'Enter') run(); };
  const placeholder = (k: AssumptionKey) => {
    const vals = [...new Set(abs.lines.map((l) => l.assumptions[k]))];
    return vals.length === 1 ? String(vals[0]) : 'by line';
  };
  const linesHow = (k: AssumptionKey, word: string): Derivation => ({
    title: word, value: i[k] != null ? String(i[k]) : 'each line\'s own',
    formula: 'Typed here, it applies to every pool line for this run. Blank keeps each line\'s own: the line\'s, else the vehicle\'s, else the collateral type\'s default.',
    rows: abs.lines.map((l) => ({ label: l.name, sub: FROM_WORD[l.assumptions.from[k]], value: k === 'recoveryLagMonths' ? `${l.assumptions[k]} months` : fmtPct(l.assumptions[k], 2), how: () => assumptionHow(abs, l, k) })),
  });
  return (
    <Section title="Assumptions" aside="blank keeps each pool line's own; nothing is saved">
      <div className="x-fields">
        <Field label="CPR (%)" width={56} how={() => linesHow('cprPct', 'CPR')}><input inputMode="decimal" value={draft.cpr} placeholder={placeholder('cprPct')} onChange={(e) => setDraft({ ...draft, cpr: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="CDR (%)" width={56} how={() => linesHow('cdrPct', 'CDR')}><input inputMode="decimal" value={draft.cdr} placeholder={placeholder('cdrPct')} onChange={(e) => setDraft({ ...draft, cdr: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="Severity (%)" width={56} how={() => linesHow('severityPct', 'Loss severity')}><input inputMode="decimal" value={draft.sev} placeholder={placeholder('severityPct')} onChange={(e) => setDraft({ ...draft, sev: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="Recovery lag (months)" width={56} how={() => linesHow('recoveryLagMonths', 'Recovery lag')}><input inputMode="decimal" value={draft.lag} placeholder={placeholder('recoveryLagMonths')} onChange={(e) => setDraft({ ...draft, lag: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="SOFR move (bp)" width={56} how={() => indexHow(abs)}><input inputMode="decimal" value={draft.shift} placeholder="0" onChange={(e) => setDraft({ ...draft, shift: e.target.value })} onKeyDown={onKey} /></Field>
        <div className="x-field">
          <span>Clean-up call</span>
          <Seg label="Clean-up call" options={[{ key: 'on', label: 'Exercised' }, { key: 'off', label: 'Not exercised' }]} value={draft.call ? 'on' : 'off'} onChange={(k) => setDraft({ ...draft, call: k === 'on' })} />
        </div>
      </div>
      <div className="x-runbar">
        <button type="button" className="btn btn-sm btn-primary" onClick={run} disabled={loading}>{loading ? 'Running…' : 'Run projection'}</button>
        <button type="button" className="btn btn-sm" onClick={() => onRun(null)} disabled={loading}>Reset inputs</button>
        <span className="x-note">SOFR {abs.index.from === 'CURVE' ? `from ${abs.index.label}` : abs.index.from === 'FLAT' ? 'held flat' : 'not on file'}: <Derived name="SOFR" how={() => indexHow(abs)}>{fmtPct(abs.index.nowPct, 3)}</Derived> now. Collateral from its balance date, {fmtDay(abs.pool.balanceDate)}.</span>
      </div>
    </Section>
  );
}

/** The ABS tabs that read the projection wait for it, say why when it cannot run, and keep the assumptions on top. */
function Projected({ abs, loading, error, onRun, children }: { abs: AbsStructure | null; loading: boolean; error: string | null; onRun: (inputs: Partial<AbsInputs> | null) => void; children: (abs: AbsStructure) => ReactNode }) {
  if (error && !abs) return <div className="x-panel"><ErrorPanel message={`Could not project the vehicle: ${error}`} onRetry={() => onRun(null)} /></div>;
  if (!abs) return <div className="x-panel"><Loading text="Projecting the collateral and stepping it down the notes…" /></div>;
  if (!abs.ok) return <div className="x-panel"><p className="x-note">{abs.reason}</p></div>;
  return (
    <div className="x-panel">
      {error && <ErrorPanel message={`Could not run again: ${error}`} onRetry={() => onRun(null)} />}
      {children(abs)}
    </div>
  );
}

const flagsOf = (abs: AbsStructure | null, area: 'overview' | 'collateral' | 'structure' | 'cashflows'): Flag[] =>
  (abs?.flags ?? []).filter((f) => f.area === area).map((f) => ({ severity: f.severity, area: 'overview', text: f.text }));

// ======================================================================== Overview

export function AbsOverviewTab({ book, abs, loading, error, onRun, flags }: { book: SecurityBook; abs: AbsStructure | null; loading: boolean; error: string | null; onRun: (inputs: Partial<AbsInputs> | null) => void; flags: Flag[] }) {
  const m = book.returns.total;
  return (
    <Projected abs={abs} loading={loading} error={error} onRun={onRun}>
      {(a) => {
        const n = a.thisNote;
        const v = a.vehicle!;
        const years = byYear(a.held.flows, (f) => f.interest);
        const pyears = byYear(a.held.flows, (f) => f.principal);
        const labels = [...new Set([...years.keys(), ...pyears.keys()])].sort();
        return (
          <>
            <Flags flags={[...flags, ...flagsOf(a, 'overview'), ...flagsOf(a, 'structure').filter((f) => f.severity === 'HIGH')]} title="What to look at first" />
            <Section title="At a glance" aside={`as of ${fmtDay(a.asOfDate)}`}>
              <div className="acct-split-3">
                <Col title="Our holding">
                  <Line label="Par held"><Total book={book} field="par" /></Line>
                  <Line label="Share of the class"><DerivedOr name="Our share of the class" value={a.held.sharePct} shown={fmtPct(a.held.sharePct, 3)} how={() => heldShareHow(a)} /></Line>
                  <Line label="Fair value"><Total book={book} field="fairValue" /></Line>
                  <Line label="Next payment" tone="strong">{a.held.nextPayment ? <Derived name="Our next payment" how={() => heldFlowHow(a, a.held.nextPayment!)}>{fmtMoney(a.held.nextPayment.total)} on {fmtDay(a.held.nextPayment.date)}</Derived> : <span className="x-nil">—</span>}</Line>
                  <Line label="Projected to maturity"><Derived name="Our projected payments" how={() => heldTotalHow(a, 'total')}>{fmtMoney(a.held.totals.total)}</Derived></Line>
                  <Line label="IRR so far"><DerivedOr name="IRR across funds" value={m.irr} shown={fmtRate(m.irr)} how={() => returnHow(book, m, 'irr', null, 'every fund')} /></Line>
                  <Line label="MOIC so far"><DerivedOr name="MOIC across funds" value={m.moic} shown={fmtX(m.moic)} how={() => returnHow(book, m, 'moic', null, 'every fund')} /></Line>
                </Col>
                <Col title="The class" aside={n?.rating ?? undefined}>
                  {n ? (
                    <>
                      <Line label="Rate">{n.residual ? <span>Residual: what is left</span> : <DerivedOr name="Rate now" value={n.ratePctNow} shown={`${fmtPct(n.ratePctNow, 3)} (${n.rateLabel})`} how={() => noteHow(a, n, 'rate')} />}</Line>
                      <Line label="Balance"><Bound {...onNote(n, ABS_ATTR.note.balance, 'Current balance')} value={fmtMoney(n.balance)}>{fmtMoney(n.balance)}</Bound></Line>
                      <Line label="Factor"><DerivedOr name="Factor" value={n.factor} shown={fmtFactor(n.factor)} how={() => noteHow(a, n, 'factor')} /></Line>
                      {!n.residual && <Line label="Credit enhancement"><DerivedOr name="Credit enhancement" value={n.creditEnhancementPct} shown={fmtPct(n.creditEnhancementPct, 2)} how={() => noteHow(a, n, 'ce')} /></Line>}
                      <Line label="Average life"><DerivedOr name="Average life" value={n.walYears} shown={yrs(n.walYears)} how={() => noteHow(a, n, 'wal')} /></Line>
                      <Line label="Last payment"><DerivedOr name="Last payment" value={n.finalDate ? 1 : null} shown={fmtDay(n.finalDate)} how={() => noteHow(a, n, 'final')} /></Line>
                      <Line label="Yield at the mark"><DerivedOr name="Yield at the mark" value={n.yieldAtMarkPct} shown={fmtPct(n.yieldAtMarkPct, 2)} how={() => noteHow(a, n, 'yield')} /></Line>
                    </>
                  ) : <p className="acct-muted">This security is not one of the vehicle&apos;s classes: it keeps no payment priority.</p>}
                </Col>
                <Col title="The vehicle">
                  <Line label="Name"><RecordLink path={recordPath.issuer(v.id)}>{v.name}</RecordLink></Line>
                  <Line label="Type"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.kind, 'Vehicle type')} value={v.kind} shown={v.kind ? v.kind.replace(/_/g, ' ') : '—'} /></Line>
                  <Line label="Collateral">{v.collateralTypes.join(', ')}</Line>
                  <Line label="Pool balance"><Derived name="Pool balance" how={() => poolTotalHow(a, 'Current balance', (l) => l.balance, ABS_ATTR.line.balance, fmtMoney)}>{fmtMoney(a.pool.balance)}</Derived></Line>
                  <Line label="Pool factor"><DerivedOr name="Pool factor" value={a.pool.factor} shown={fmtFactor(a.pool.factor)} how={() => factorHow('Pool factor', a.pool.balance, a.pool.originalBalance, undefined, onVehicle(a, ABS_ATTR.vehicle.originalPool, 'Original pool balance') ?? undefined)} /></Line>
                  <Line label="Projected pool loss"><DerivedOr name="Projected pool loss" value={a.pool.projected.lossPct} shown={fmtPct(a.pool.projected.lossPct, 2)} how={() => poolProjectedHow(a, 'lossPct')} /></Line>
                  <Line label="Classes">{a.notes.length ? `${a.notes.filter((x) => !x.residual).length} notes${a.notes.some((x) => x.residual) ? ' and the equity' : ''}` : 'equity only'}</Line>
                </Col>
              </div>
            </Section>
            <Section title="Our projected payments by year" aside="interest and principal to every fund's position">
              <BarChart label="Our projected interest and principal by year" labels={labels}
                series={[{ name: 'Interest', color: 1, values: labels.map((y) => years.get(y) ?? 0) }, { name: 'Principal', color: 3, values: labels.map((y) => pyears.get(y) ?? 0) }]} fmt={fmtUsd} />
              <p className="x-note">Cashflows has each payment date; Structure has the whole waterfall.</p>
            </Section>
            <Notes list={a.assumptions} />
          </>
        );
      }}
    </Projected>
  );
}

function Notes({ list }: { list: string[] }) {
  if (!list.length) return null;
  return <ul className="x-assume">{list.map((x) => <li key={x}>{x}</li>)}</ul>;
}

// ======================================================================== Collateral

type MonthRow = CollateralMonth & { key: string; parent: string | null; year: boolean };

export function CollateralTab({ abs, loading, error, onRun }: { abs: AbsStructure | null; loading: boolean; error: string | null; onRun: (inputs: Partial<AbsInputs> | null) => void }) {
  const host = useSurfaceHost();
  const lineCols = useMemo<SurfaceGridColumn<LineSummary, null>[]>(() => {
    if (!abs) return [];
    const a = abs;
    const bound = (code: string, name: string, shown: (l: LineSummary) => string, value: (l: LineSummary) => unknown) => (l: LineSummary) => <BoundOr bind={onLine(l, code, name)} value={value(l)} shown={shown(l)} />;
    const assume = (k: AssumptionKey) => (l: LineSummary) => <Derived name={`${k}, ${l.name}`} how={() => assumptionHow(a, l, k)}>{k === 'recoveryLagMonths' ? `${l.assumptions[k]} mo` : fmtPct(l.assumptions[k], 2)}<small className="x-from"> {FROM_WORD[l.assumptions.from[k]]}</small></Derived>;
    return [
      { id: 'name', header: 'Pool line', value: (l) => l.name, flex: 2, minWidth: 220, cell: (l) => <span className="x-namebox"><RecordLink path={recordPath.poolLine(l.id)}>{l.name}</RecordLink><small>{l.typeLabel}{l.propertyType ? `, ${words(l.propertyType)}` : ''}</small></span> },
      { id: 'balance', header: 'Balance', kind: 'number', value: (l) => l.balance, minWidth: 120, cell: bound(ABS_ATTR.line.balance, 'Current balance', (l) => fmtMoney(l.balance), (l) => l.balance), total: () => <Derived name="Pool balance" how={() => poolTotalHow(a, 'Current balance', (l) => l.balance, ABS_ATTR.line.balance, fmtMoney)}>{fmtMoney(a.pool.balance)}</Derived> },
      { id: 'share', header: 'Share', kind: 'number', value: (l) => l.sharePct, minWidth: 76, cell: (l) => <Derived name={`Share of pool, ${l.name}`} how={() => poolTotalHow(a, 'Current balance', (x) => x.balance, ABS_ATTR.line.balance, fmtMoney)}>{fmtPct(l.sharePct, 1)}</Derived> },
      { id: 'rate', header: 'Rate', value: (l) => l.ratePctNow, kind: 'number', minWidth: 130, cell: (l) => <BoundOr bind={onLine(l, /SOFR/.test(l.rateLabel) ? ABS_ATTR.line.margin : ABS_ATTR.line.coupon, /SOFR/.test(l.rateLabel) ? 'Margin' : 'Gross coupon')} value={l.ratePctNow} shown={`${fmtPct(l.ratePctNow, 2)}${/SOFR/.test(l.rateLabel) ? ' float' : ''}`} /> },
      { id: 'term', header: 'Term left', kind: 'number', value: (l) => l.remainingTermMonths, minWidth: 90, cell: bound(ABS_ATTR.line.term, 'Remaining term', (l) => `${l.remainingTermMonths} mo`, (l) => l.remainingTermMonths) },
      { id: 'io', header: 'IO left', kind: 'number', value: (l) => l.ioMonthsRemaining, minWidth: 76, cell: bound(ABS_ATTR.line.io, 'Interest-only months', (l) => `${l.ioMonthsRemaining} mo`, (l) => l.ioMonthsRemaining) },
      { id: 'balloon', header: 'Balloon', kind: 'number', value: (l) => l.balloonPct, minWidth: 80, cell: (l) => <DerivedOr name={`Balloon, ${l.name}`} value={l.balloonPct} shown={fmtPct(l.balloonPct, 1)} how={() => lineProjectedHow(a, l, 'principal')} /> },
      { id: 'ltv', header: 'LTV', kind: 'number', value: (l) => l.ltvPct, minWidth: 66, cell: bound(ABS_ATTR.line.ltv, 'WA LTV', (l) => fmtPct(l.ltvPct, 1), (l) => l.ltvPct) },
      { id: 'credit', header: 'FICO / DSCR', kind: 'number', value: (l) => l.fico ?? l.dscr, minWidth: 96, cell: (l) => (l.fico != null ? <BoundOr bind={onLine(l, ABS_ATTR.line.fico, 'WA FICO')} value={l.fico} shown={String(l.fico)} /> : <BoundOr bind={onLine(l, ABS_ATTR.line.dscr, 'WA DSCR')} value={l.dscr} shown={fmtX(l.dscr)} />) },
      { id: 'dq', header: '60+ DQ', kind: 'number', value: (l) => l.delinquent60Pct, minWidth: 72, cell: bound(ABS_ATTR.line.dq60, '60+ days delinquent', (l) => fmtPct(l.delinquent60Pct, 1), (l) => l.delinquent60Pct) },
      { id: 'cpr', header: 'CPR', kind: 'number', value: (l) => l.assumptions.cprPct, minWidth: 92, cell: assume('cprPct') },
      { id: 'cdr', header: 'CDR', kind: 'number', value: (l) => l.assumptions.cdrPct, minWidth: 92, cell: assume('cdrPct') },
      { id: 'sev', header: 'Severity', kind: 'number', value: (l) => l.assumptions.severityPct, minWidth: 96, cell: assume('severityPct') },
      { id: 'loss', header: 'Life loss', kind: 'number', value: (l) => l.projected.lossPct, minWidth: 84, cell: (l) => <Derived name={`Projected loss, ${l.name}`} how={() => lineProjectedHow(a, l, 'lossPct')}>{fmtPct(l.projected.lossPct, 2)}</Derived>, total: () => <Derived name="Projected pool loss" how={() => poolProjectedHow(a, 'lossPct')}>{fmtPct(a.pool.projected.lossPct, 2)}</Derived> },
      { id: 'wal', header: 'WAL', kind: 'number', value: (l) => l.projected.walYears, minWidth: 80, cell: (l) => <DerivedOr name={`Average life, ${l.name}`} value={l.projected.walYears} shown={yrs(l.projected.walYears)} how={() => lineProjectedHow(a, l, 'walYears')} /> },
    ];
  }, [abs]);

  const monthRows = useMemo<MonthRow[]>(() => {
    if (!abs) return [];
    const out: MonthRow[] = [];
    const years = [...new Set(abs.months.map((m) => m.date.slice(0, 4)))];
    for (const y of years) {
      const ms = abs.months.filter((m) => m.date.startsWith(y));
      out.push({
        key: y, parent: null, year: true, date: `${y}-12-31`, month: 0, begin: ms[0].begin, defaulted: sum(ms.map((m) => m.defaulted)), interest: sum(ms.map((m) => m.interest)),
        scheduled: sum(ms.map((m) => m.scheduled)), prepaid: sum(ms.map((m) => m.prepaid)), balloon: sum(ms.map((m) => m.balloon)), recovered: sum(ms.map((m) => m.recovered)),
        loss: sum(ms.map((m) => m.loss)), end: ms[ms.length - 1].end, ratePct: ms[0].ratePct,
      });
      for (const m of ms) out.push({ ...m, key: m.date, parent: y, year: false });
    }
    return out;
  }, [abs]);
  const monthCols = useMemo<SurfaceGridColumn<MonthRow, MonthRow[]>[]>(() => {
    if (!abs) return [];
    const a = abs;
    const yearHow = (r: MonthRow): Derivation => ({ title: `Collections in ${r.key}`, value: fmtMoney(r.interest + r.scheduled + r.prepaid + r.recovered), formula: 'Each collection month of the year added up.', rows: a.months.filter((m) => m.date.startsWith(r.key)).map((m) => ({ label: fmtDay(m.date), value: fmtMoney(m.interest + m.scheduled + m.prepaid + m.recovered), how: () => monthHow(a, m) })) });
    const how = (r: MonthRow) => (r.year ? yearHow(r) : monthHow(a, r));
    const cell = (k: 'begin' | 'interest' | 'scheduled' | 'prepaid' | 'defaulted' | 'recovered' | 'loss' | 'end', name: string) => (r: MonthRow) => <Derived name={`${name}, ${r.year ? r.key : fmtDay(r.date)}`} how={() => how(r)} className={r.year ? 'x-strong' : undefined}>{fmtMoney(r[k])}</Derived>;
    const total = (k: 'interest' | 'scheduled' | 'prepaid' | 'defaulted' | 'recovered' | 'loss', name: string) => (_t: MonthRow[], rows: readonly MonthRow[]) => <Derived name={`Total ${name}`} how={() => poolProjectedHow(a, k === 'interest' ? 'interest' : k === 'loss' ? 'loss' : k === 'defaulted' ? 'defaulted' : 'principal')}>{fmtMoney(sum(rows.filter((r) => !r.year).map((r) => r[k])))}</Derived>;
    return [
      { id: 'date', header: 'Year and month', value: (r) => r.date, minWidth: 150, cell: (r) => <Derived name={r.year ? `Year ${r.key}` : `Month to ${fmtDay(r.date)}`} how={() => how(r)} className={r.year ? 'x-strong' : undefined}>{r.year ? r.key : fmtDay(r.date)}</Derived> },
      { id: 'begin', header: 'Balance at start', kind: 'number', value: (r) => r.begin, minWidth: 150, cell: cell('begin', 'Balance at start') },
      { id: 'interest', header: 'Interest', kind: 'number', value: (r) => r.interest, minWidth: 130, cell: cell('interest', 'Interest'), total: total('interest', 'interest') },
      { id: 'scheduled', header: 'Scheduled', kind: 'number', value: (r) => r.scheduled, minWidth: 130, cell: cell('scheduled', 'Scheduled principal'), total: total('scheduled', 'scheduled principal') },
      { id: 'prepaid', header: 'Prepaid', kind: 'number', value: (r) => r.prepaid, minWidth: 130, cell: cell('prepaid', 'Prepaid'), total: total('prepaid', 'prepaid') },
      { id: 'defaulted', header: 'Defaulted', kind: 'number', value: (r) => r.defaulted, minWidth: 130, cell: cell('defaulted', 'Defaulted'), total: total('defaulted', 'defaulted') },
      { id: 'recovered', header: 'Recovered', kind: 'number', value: (r) => r.recovered, minWidth: 130, cell: cell('recovered', 'Recovered'), total: total('recovered', 'recovered') },
      { id: 'loss', header: 'Loss', kind: 'number', value: (r) => r.loss, minWidth: 120, cell: cell('loss', 'Loss'), total: total('loss', 'loss') },
      { id: 'end', header: 'Balance at end', kind: 'number', value: (r) => r.end, minWidth: 150, cell: cell('end', 'Balance at end') },
    ];
  }, [abs]);

  return (
    <Projected abs={abs} loading={loading} error={error} onRun={onRun}>
      {(a) => {
        const years = [...new Set(a.months.map((m) => m.date.slice(0, 4)))];
        const endOf = (y: string) => { const ms = a.months.filter((m) => m.date.startsWith(y)); return ms[ms.length - 1]?.end ?? null; };
        return (
          <>
            <Flags flags={flagsOf(a, 'collateral')} title="Collateral" />
            <AssumptionsBar abs={a} loading={loading} onRun={onRun} />
            <Section title="Pool" aside={`at its balance date, ${fmtDay(a.pool.balanceDate)}`}>
              <Tiles>
                <Tile label="Balance" sub={a.pool.loanCount != null ? `${a.pool.loanCount.toLocaleString('en-US')} loans` : undefined}><Derived name="Pool balance" how={() => poolTotalHow(a, 'Current balance', (l) => l.balance, ABS_ATTR.line.balance, fmtMoney)}>{fmtUsd(a.pool.balance)}</Derived></Tile>
                <Tile label="Factor" sub={`of ${fmtUsd(a.pool.originalBalance)}`}><DerivedOr name="Pool factor" value={a.pool.factor} shown={fmtFactor(a.pool.factor)} how={() => factorHow('Pool factor', a.pool.balance, a.pool.originalBalance, undefined, onVehicle(a, ABS_ATTR.vehicle.originalPool, 'Original pool balance') ?? undefined)} /></Tile>
                <Tile label="WA rate"><DerivedOr name="WA rate" value={a.pool.waRatePct} shown={fmtPct(a.pool.waRatePct, 3)} how={() => poolAverageHow(a, 'Rate now', (l) => l.ratePctNow, null, (v) => fmtPct(v, 3), a.pool.waRatePct)} /></Tile>
                <Tile label="WA term left"><DerivedOr name="WA remaining term" value={a.pool.waRemainingTermMonths} shown={`${fmtNum(a.pool.waRemainingTermMonths, 0)} mo`} how={() => poolAverageHow(a, 'Remaining term', (l) => l.remainingTermMonths, ABS_ATTR.line.term, (v) => `${fmtNum(v, 0)} mo`, a.pool.waRemainingTermMonths)} /></Tile>
                <Tile label="WAL" sub="from the balance date"><DerivedOr name="Pool average life" value={a.pool.projected.walYears} shown={yrs(a.pool.projected.walYears)} how={() => poolProjectedHow(a, 'walYears')} /></Tile>
              </Tiles>
              <Tiles>
                <Tile label="WA LTV"><DerivedOr name="WA LTV" value={a.pool.waLtvPct} shown={fmtPct(a.pool.waLtvPct, 1)} how={() => poolAverageHow(a, 'WA LTV', (l) => l.ltvPct, ABS_ATTR.line.ltv, (v) => fmtPct(v, 1), a.pool.waLtvPct)} /></Tile>
                {a.pool.waFico != null && <Tile label="WA FICO"><Derived name="WA FICO" how={() => poolAverageHow(a, 'WA FICO', (l) => l.fico, ABS_ATTR.line.fico, (v) => fmtNum(v, 0), a.pool.waFico)}>{fmtNum(a.pool.waFico, 0)}</Derived></Tile>}
                {a.pool.waDscr != null && <Tile label="WA DSCR"><Derived name="WA DSCR" how={() => poolAverageHow(a, 'WA DSCR', (l) => l.dscr, ABS_ATTR.line.dscr, (v) => fmtX(v), a.pool.waDscr)}>{fmtX(a.pool.waDscr)}</Derived></Tile>}
                <Tile label="60+ delinquent"><DerivedOr name="60+ days delinquent" value={a.pool.delinquent60Pct} shown={fmtPct(a.pool.delinquent60Pct, 2)} how={() => poolAverageHow(a, '60+ days delinquent', (l) => l.delinquent60Pct, ABS_ATTR.line.dq60, (v) => fmtPct(v, 2), a.pool.delinquent60Pct)} /></Tile>
                <Tile label="Life loss" sub="this run"><DerivedOr name="Projected pool loss" value={a.pool.projected.lossPct} shown={fmtPct(a.pool.projected.lossPct, 2)} how={() => poolProjectedHow(a, 'lossPct')} /></Tile>
              </Tiles>
            </Section>
            <Section title="Pool lines" aside="each stratified group of loans; right-click an assumption for where it comes from">
              <host.Grid<LineSummary, null> rows={a.lines} columns={lineCols} rowId={(l) => l.id} totals={() => null} totalLabel={() => 'Pool'} height={gridHeight(a.lines.length + 1, 48)} rowHeight={48} />
            </Section>
            <Section title="Projected collections" aside="by year; open a year for its months">
              <LineChart zero label="Pool balance at each year end" labels={years} series={[{ name: 'Balance', color: 1, values: years.map(endOf) }]} fmt={fmtUsd} />
              <host.Grid<MonthRow, MonthRow[]> rows={monthRows} columns={monthCols} rowId={(r) => r.key} parentId={(r) => r.parent} collapseChildren totals={(rows) => [...rows]} totalLabel={() => 'Life of the pool'} height={gridHeight(Math.min(years.length + 1, 12), 40)} />
            </Section>
          </>
        );
      }}
    </Projected>
  );
}

// ======================================================================== Structure

export function StructureTab({ abs, loading, error, onRun }: { abs: AbsStructure | null; loading: boolean; error: string | null; onRun: (inputs: Partial<AbsInputs> | null) => void }) {
  const host = useSurfaceHost();
  const noteCols = useMemo<SurfaceGridColumn<NoteSummary>[]>(() => {
    if (!abs) return [];
    const a = abs;
    return [
      { id: 'name', header: 'Class', value: (n) => n.priority, flex: 2, minWidth: 210, cell: (n) => <span className="x-namebox"><RecordLink path={recordPath.surface(n.id)}>{n.name}</RecordLink><small>{n.isThis ? 'this security · ' : ''}priority {n.residual ? 'last' : n.priority}{n.deferrable ? ', deferrable' : ''}</small></span> },
      { id: 'rating', header: 'Rating', value: (n) => n.rating, minWidth: 76, cell: (n) => <BoundOr bind={onNote(n, ABS_ATTR.note.rating, 'Rating')} value={n.rating} shown={n.rating ?? '—'} /> },
      { id: 'rate', header: 'Rate', value: (n) => n.ratePctNow, kind: 'number', minWidth: 150, cell: (n) => (n.residual ? <span>Residual</span> : <Derived name={`Rate, ${n.name}`} how={() => noteHow(a, n, 'rate')}>{n.rateLabel}</Derived>) },
      { id: 'original', header: 'Original', kind: 'number', value: (n) => n.originalBalance, minWidth: 120, cell: (n) => <BoundOr bind={onNote(n, ABS_ATTR.note.original, 'Original balance')} value={n.originalBalance} shown={fmtMoney(n.originalBalance)} /> },
      { id: 'balance', header: 'Balance', kind: 'number', value: (n) => n.balance, minWidth: 120, cell: (n) => <BoundOr bind={onNote(n, ABS_ATTR.note.balance, 'Current balance')} value={n.balance} shown={fmtMoney(n.balance)} /> },
      { id: 'factor', header: 'Factor', kind: 'number', value: (n) => n.factor, minWidth: 76, cell: (n) => <DerivedOr name={`Factor, ${n.name}`} value={n.factor} shown={fmtFactor(n.factor)} how={() => noteHow(a, n, 'factor')} /> },
      { id: 'ce', header: 'CE', kind: 'number', value: (n) => n.creditEnhancementPct, minWidth: 72, cell: (n) => <DerivedOr name={`Credit enhancement, ${n.name}`} value={n.creditEnhancementPct} shown={fmtPct(n.creditEnhancementPct, 1)} how={() => noteHow(a, n, 'ce')} /> },
      { id: 'next', header: 'Next payment', kind: 'number', value: (n) => n.nextPayment?.total ?? null, minWidth: 120, cell: (n) => <DerivedOr name={`Next payment, ${n.name}`} value={n.nextPayment?.total} shown={fmtMoney(n.nextPayment?.total)} how={() => noteHow(a, n, 'next')} /> },
      { id: 'wal', header: 'WAL', kind: 'number', value: (n) => n.walYears, minWidth: 80, cell: (n) => <DerivedOr name={`Average life, ${n.name}`} value={n.walYears} shown={yrs(n.walYears)} how={() => noteHow(a, n, 'wal')} /> },
      { id: 'final', header: 'Last payment', value: (n) => n.finalDate, minWidth: 116, cell: (n) => <DerivedOr name={`Last payment, ${n.name}`} value={n.finalDate ? 1 : null} shown={fmtDay(n.finalDate)} how={() => noteHow(a, n, 'final')} /> },
      { id: 'loss', header: 'Written down', kind: 'number', value: (n) => n.totals.writedown, minWidth: 110, cell: (n) => <Derived name={`Written down, ${n.name}`} how={() => noteHow(a, n, 'writedown')} className={n.totals.writedown > 0.5 ? 'x-dn' : undefined}>{fmtMoney(n.totals.writedown)}</Derived> },
      { id: 'yield', header: 'Yield at mark', kind: 'number', value: (n) => n.yieldAtMarkPct, minWidth: 106, cell: (n) => <DerivedOr name={`Yield at the mark, ${n.name}`} value={n.yieldAtMarkPct} shown={fmtPct(n.yieldAtMarkPct, 2)} how={() => noteHow(a, n, 'yield')} /> },
    ];
  }, [abs]);

  type PeriodRow = PaymentPeriod;
  const periodCols = useMemo<SurfaceGridColumn<PeriodRow>[]>(() => {
    if (!abs) return [];
    const a = abs;
    const classCols: SurfaceGridColumn<PeriodRow>[] = a.notes.filter((n) => !n.residual).map((n) => ({
      id: `n-${n.id}`, header: n.name.replace(/^.*\b(Class [A-Z0-9-]+)$/, '$1'), kind: 'number' as const, minWidth: 124,
      value: (p: PeriodRow) => { const r = p.notes.find((x) => x.id === n.id); return r ? r.interestPaid + r.principal : 0; },
      cell: (p: PeriodRow) => { const r = p.notes.find((x) => x.id === n.id); return <Derived name={`${n.name}, ${fmtDay(p.date)}`} how={() => notePeriodHow(a, p, n.id)} className={(r?.writedown ?? 0) > 0.5 ? 'x-dn' : undefined}>{fmtMoney(r ? r.interestPaid + r.principal : 0)}</Derived>; },
    }));
    return [
      { id: 'date', header: 'Payment date', value: (p) => p.date, minWidth: 130, cell: (p) => <Derived name={`Payment date ${fmtDay(p.date)}`} how={() => periodHow(a, p)}>{fmtDay(p.date)}{p.called ? ' (call)' : ''}</Derived> },
      { id: 'in', header: 'Collected', kind: 'number', value: (p) => p.interestAvailable + p.principalAvailable, minWidth: 120, cell: (p) => <Derived name={`Collected, ${fmtDay(p.date)}`} how={() => periodHow(a, p)}>{fmtMoney(p.interestAvailable + p.principalAvailable)}</Derived> },
      { id: 'fees', header: 'Fees', kind: 'number', value: (p) => p.fees.servicing + p.fees.trustee, minWidth: 96, cell: (p) => <Derived name={`Fees, ${fmtDay(p.date)}`} how={() => periodHow(a, p)}>{fmtMoney(p.fees.servicing + p.fees.trustee)}</Derived> },
      ...classCols,
      { id: 'equity', header: a.equity.name ? 'Equity' : 'Left over', kind: 'number', value: (p) => p.equity.total, minWidth: 132, cell: (p) => <Derived name={`Equity, ${fmtDay(p.date)}`} how={() => equityPeriodHow(a, p)}>{fmtMoney(p.equity.total)}</Derived> },
      ...(a.vehicle?.ocTriggerPct != null ? [{ id: 'oc', header: 'OC test', kind: 'number' as const, value: (p: PeriodRow) => p.ocRatioPct, minWidth: 112, cell: (p: PeriodRow) => <DerivedOr name={`OC test, ${fmtDay(p.date)}`} value={p.ocRatioPct} shown={`${fmtPct(p.ocRatioPct, 1)}${p.ocPass === false ? ' fail' : ''}`} how={() => ocHow(a, p)} className={p.ocPass === false ? 'x-dn' : undefined} /> }] : []),
    ];
  }, [abs]);

  return (
    <Projected abs={abs} loading={loading} error={error} onRun={onRun}>
      {(a) => {
        const v = a.vehicle!;
        const future = a.periods.filter((p) => p.date > a.asOfDate);
        const stack = a.notes;
        const samples = future.filter((_, i) => i % Math.max(1, Math.ceil(future.length / 40)) === 0);
        const debt = a.notes.filter((n) => !n.residual).slice(0, 7);
        return (
          <>
            <Flags flags={flagsOf(a, 'structure')} title="Structure" />
            <Section title="Capital stack" aside="most senior first; this security highlighted">
              <div className="x-stack" aria-label="Capital stack by balance">
                {stack.map((n, i) => (
                  <div key={n.id} className={`x-stack-row${n.isThis ? ' is-this' : ''}`}>
                    <span className="x-stack-name">{n.name}</span>
                    <span className="x-track"><span className={`x-fill x-c${COLORS[i % COLORS.length]}`} style={{ width: `${Math.max(1, Math.min(100, n.stackPct ?? 0))}%` }} /></span>
                    <span className="x-barval"><DerivedOr name={`Share of the stack, ${n.name}`} value={n.stackPct} shown={fmtPct(n.stackPct, 1)} how={() => noteHow(a, n, 'stack')} /></span>
                  </div>
                ))}
              </div>
              <host.Grid<NoteSummary> rows={a.notes} columns={noteCols} rowId={(n) => n.id} height={gridHeight(a.notes.length, 48)} rowHeight={48} emptyMessage="No classes on file: collections go straight to the equity." />
            </Section>
            <Section title="Payment rules" aside="the vehicle's terms">
              <div className="acct-split-2">
                <Col title="When and how">
                  <Line label="Payments">{v.frequencyMonths === 1 ? 'Monthly' : `Every ${v.frequencyMonths} months`}, day <BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.paymentDay, 'Payment day')} value={v.termsFrom['payment day'] === 'RECORD' ? v.paymentDay : null} shown={String(v.paymentDay)} />{v.termsFrom['payment day'] === 'DEFAULT' ? ' (default)' : ''}</Line>
                  <Line label="Principal paid"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.principalPay, 'Principal paid')} value={v.termsFrom['principal paid'] === 'RECORD' ? v.principalPay : null} shown={v.principalPay === 'PRO_RATA' ? 'Pro rata while the tests pass' : 'Sequential'} />{v.termsFrom['principal paid'] === 'DEFAULT' ? 'Sequential (default)' : ''}</Line>
                  <Line label="Servicing fee"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.servicingFee, 'Servicing fee (bp)')} value={v.termsFrom['servicing fee'] === 'RECORD' ? v.servicingFeeBps : null} shown={`${v.servicingFeeBps} bp`} /></Line>
                  <Line label="Trustee and admin"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.trusteeFee, 'Trustee fee (bp)')} value={v.termsFrom['trustee fee'] === 'RECORD' ? v.trusteeFeeBps : null} shown={`${v.trusteeFeeBps} bp`} /></Line>
                  <Line label="OC trigger"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.ocTrigger, 'OC trigger')} value={v.ocTriggerPct} shown={fmtPct(v.ocTriggerPct, 1)} /></Line>
                  <Line label="Clean-up call"><BoundOr bind={onVehicle(a, ABS_ATTR.vehicle.cleanupCall, 'Clean-up call')} value={v.cleanupCallPct} shown={`${fmtPct(v.cleanupCallPct, 0)} of original pool`} />{a.calledOn ? <> · called {fmtDay(a.calledOn)}</> : null}</Line>
                </Col>
                <Col title="Order of payments">
                  <ol className="x-order">
                    <li>Servicing, trustee and admin fees</li>
                    {[...new Set(debt.map((n) => n.priority))].map((p) => <li key={p}>Interest: {debt.filter((n) => n.priority === p).map((n) => n.name.replace(/^.*\b(Class [A-Z0-9-]+)$/, '$1')).join(', ')}{debt.some((n) => n.priority === p && n.deferrable) ? ' (deferrable)' : ''}</li>)}
                    {v.ocTriggerPct != null && <li>If OC is below {fmtPct(v.ocTriggerPct, 1)}: excess interest pays down the senior notes</li>}
                    {debt.length > 0 && <li>Excess interest covers the period&apos;s realized losses</li>}
                    <li>Rest of the interest to {a.equity.name ?? 'the equity'}</li>
                    {debt.length > 0 && <li>Principal {v.principalPay === 'PRO_RATA' ? 'pro rata while the tests pass, else' : ''} sequentially to the notes, then to the equity</li>}
                    {debt.length === 0 && <li>All principal to {a.equity.name ?? 'the equity'}</li>}
                  </ol>
                </Col>
              </div>
            </Section>
            <Section title="Balance of each class" aside="projected, after each payment date">
              <LineChart zero label="Balance of each class after each payment" labels={samples.map((p) => fmtMonth(p.date))}
                series={debt.slice(0, 7).map((n, i) => ({ name: n.name.replace(/^.*\b(Class [A-Z0-9-]+)$/, '$1'), color: COLORS[i % COLORS.length], values: samples.map((p) => p.notes.find((x) => x.id === n.id)?.end ?? 0) }))} fmt={fmtUsd} />
            </Section>
            <Section title="Waterfall by payment date" aside={`${future.length} projected after the As Of date; right-click a figure to see it stepped down`}>
              <host.Grid<PeriodRow> rows={future} columns={periodCols} rowId={(p) => p.date} height={gridHeight(Math.min(future.length, 14), 40)} emptyMessage="No payment projected after the As Of date." />
            </Section>
          </>
        );
      }}
    </Projected>
  );
}

// ======================================================================== Cashflows

export function CashflowsTab({ abs, loading, error, onRun }: { abs: AbsStructure | null; loading: boolean; error: string | null; onRun: (inputs: Partial<AbsInputs> | null) => void }) {
  const host = useSurfaceHost();
  const flowCols = useMemo<SurfaceGridColumn<FlowRow, FlowRow[]>[]>(() => {
    if (!abs) return [];
    const a = abs;
    const cell = (k: 'interest' | 'principal' | 'total' | 'balance', name: string) => (f: FlowRow) => <Derived name={`${name}, ${fmtDay(f.date)}`} how={() => heldFlowHow(a, f)}>{fmtMoney(f[k])}</Derived>;
    const total = (k: 'interest' | 'principal' | 'total') => () => <Derived name={`Our projected ${k}`} how={() => heldTotalHow(a, k)}>{fmtMoney(a.held.totals[k])}</Derived>;
    return [
      { id: 'date', header: 'Payment date', value: (f) => f.date, minWidth: 130, cell: (f) => <Derived name={`Payment date ${fmtDay(f.date)}`} how={() => heldFlowHow(a, f)}>{fmtDay(f.date)}</Derived> },
      { id: 'rate', header: 'Rate', kind: 'number', value: (f) => f.ratePct, minWidth: 90, cell: (f) => <DerivedOr name={`Rate, ${fmtDay(f.date)}`} value={f.ratePct} shown={fmtPct(f.ratePct, 3)} how={() => (a.thisNote ? noteHow(a, a.thisNote, 'rate') : heldFlowHow(a, f))} /> },
      { id: 'interest', header: 'Interest', kind: 'number', value: (f) => f.interest, minWidth: 120, cell: cell('interest', 'Our interest'), total: total('interest') },
      { id: 'principal', header: 'Principal', kind: 'number', value: (f) => f.principal, minWidth: 120, cell: cell('principal', 'Our principal'), total: total('principal') },
      { id: 'total', header: 'Total', kind: 'number', value: (f) => f.total, minWidth: 120, cell: cell('total', 'Our payment'), total: total('total') },
      { id: 'balance', header: 'Par after', kind: 'number', value: (f) => f.balance, minWidth: 150, cell: cell('balance', 'Our par after the payment') },
    ];
  }, [abs]);
  const posCols = useMemo<SurfaceGridColumn<HeldPosition>[]>(() => {
    if (!abs) return [];
    const a = abs;
    return [
      { id: 'fund', header: 'Fund and position', value: (p) => p.fundName, flex: 2, minWidth: 220, cell: (p) => <span className="x-namebox"><RecordLink path={p.fundId ? recordPath.fund(p.fundId) : recordPath.position(p.positionId)}>{p.fundName}</RecordLink><small><RecordLink path={recordPath.position(p.positionId)}>{p.positionName}</RecordLink>{p.hypothetical ? ' · scenario' : ''}</small></span> },
      { id: 'par', header: 'Par', kind: 'number', value: (p) => p.par, minWidth: 120, cell: (p) => <BoundOr bind={{ entityId: p.positionId, entityName: p.positionName, domainCode: 'POSITION', code: ABS_ATTR.position.par, name: `Funded par, ${p.fundName}` }} value={p.par} shown={fmtMoney(p.par)} /> },
      { id: 'share', header: 'Share of class', kind: 'number', value: (p) => p.sharePct, minWidth: 110, cell: (p) => <DerivedOr name={`Share, ${p.fundName}`} value={p.sharePct} shown={fmtPct(p.sharePct, 3)} how={() => positionFlowHow(a, p.positionId)} /> },
      { id: 'next', header: 'Next payment', kind: 'number', value: (p) => p.nextPayment?.total ?? null, minWidth: 130, cell: (p) => <DerivedOr name={`Next payment, ${p.fundName}`} value={p.nextPayment?.total} shown={fmtMoney(p.nextPayment?.total)} how={() => positionFlowHow(a, p.positionId)} /> },
      { id: 'interest', header: 'Projected interest', kind: 'number', value: (p) => p.totals.interest, minWidth: 130, cell: (p) => <Derived name={`Projected interest, ${p.fundName}`} how={() => positionFlowHow(a, p.positionId)}>{fmtMoney(p.totals.interest)}</Derived> },
      { id: 'principal', header: 'Projected principal', kind: 'number', value: (p) => p.totals.principal, minWidth: 130, cell: (p) => <Derived name={`Projected principal, ${p.fundName}`} how={() => positionFlowHow(a, p.positionId)}>{fmtMoney(p.totals.principal)}</Derived> },
      { id: 'fv', header: 'Fair value', kind: 'number', value: (p) => p.fairValue, minWidth: 120, cell: (p) => <DerivedOr name={`Fair value, ${p.fundName}`} value={p.fairValue} shown={fmtMoney(p.fairValue)} how={() => positionFlowHow(a, p.positionId)} /> },
    ];
  }, [abs]);

  return (
    <Projected abs={abs} loading={loading} error={error} onRun={onRun}>
      {(a) => {
        const next = a.held.nextPayment;
        const classNext = a.thisNote?.nextPayment ?? null;
        return (
          <>
            <Flags flags={flagsOf(a, 'cashflows')} title="Cash flows" />
            <AssumptionsBar abs={a} loading={loading} onRun={onRun} />
            <Section title="Next payment" aside={next ? fmtDay(next.date) : 'none projected after the As Of date'}>
              <Tiles>
                <Tile label="To us" sub="every fund's position">{next ? <Derived name="Our next payment" how={() => heldFlowHow(a, next)}>{fmtMoney(next.total)}</Derived> : <span className="x-nil">—</span>}</Tile>
                <Tile label="Interest">{next ? <Derived name="Our next interest" how={() => heldFlowHow(a, next)}>{fmtMoney(next.interest)}</Derived> : <span className="x-nil">—</span>}</Tile>
                <Tile label="Principal">{next ? <Derived name="Our next principal" how={() => heldFlowHow(a, next)}>{fmtMoney(next.principal)}</Derived> : <span className="x-nil">—</span>}</Tile>
                <Tile label="Whole class" sub={a.thisNote?.name}>{a.thisNote && classNext ? <Derived name="Next payment to the class" how={() => noteHow(a, a.thisNote!, 'next')}>{fmtUsd(classNext.total)}</Derived> : <span className="x-nil">—</span>}</Tile>
                <Tile label="Our share"><DerivedOr name="Our share of the class" value={a.held.sharePct} shown={fmtPct(a.held.sharePct, 3)} how={() => heldShareHow(a)} /></Tile>
                <Tile label="To maturity" sub={`${a.held.flows.length} payments`}><Derived name="Our projected payments" how={() => heldTotalHow(a, 'total')}>{fmtUsd(a.held.totals.total)}</Derived></Tile>
              </Tiles>
            </Section>
            <Section title="Our payments to maturity" aside="every fund's share of the class, after the As Of date">
              <host.Grid<FlowRow, FlowRow[]> rows={a.held.flows} columns={flowCols} rowId={(f) => f.date} totals={(rows) => [...rows]} totalLabel={() => 'To maturity'} height={gridHeight(Math.min(a.held.flows.length + 1, 14), 40)} emptyMessage="No payment projected after the As Of date." />
            </Section>
            <Section title="By fund" aside="each position's share of the class and so of each payment">
              <host.Grid<HeldPosition> rows={a.held.positions} columns={posCols} rowId={(p) => p.positionId} height={gridHeight(a.held.positions.length, 48)} rowHeight={48} emptyMessage="No fund holds this class at the As Of date." />
              {a.held.positions.some((p) => p.hypothetical) && <p className="x-note"><Badge>Scenario</Badge> positions are listed with their own share and left out of the totals.</p>}
            </Section>
          </>
        );
      }}
    </Projected>
  );
}
