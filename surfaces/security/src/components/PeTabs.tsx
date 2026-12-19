'use client';

import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { Flag, SecurityBook } from '../lib/data';
import { PE_ATTR, type PeClass, type PeFund, type PeInputs, type PeInvestment, type PeWaterfall, type PeWaterfallStep } from '../lib/pe';
import { classExit, type ClassExit } from '../lib/pe-class';
import {
  attachHow, classTerm, evHow, eventHow, fdHow, fundHow, holderHow, kindHow, leverageHow, onCompany, onHolderCost, onHolderUnits, onLine, ownershipHow, oursHow, prefHow,
  sensitivityHow, stepHow, waterfallHow, yearHow,
} from '../lib/pe-how';
import { recordPath, type Derivation } from '../lib/binds';
import { fmtDay, fmtMoney, fmtNum, fmtPct, fmtRate, fmtUsd, fmtX } from '../lib/format';
import { Bound, BoundOr, Derived, DerivedOr, ErrorPanel, Loading, RecordLink, toPanel } from './common';
import { Badge, Col, Flags, Line, Section, Tile, Tiles } from './ui';
import { BarChart } from './charts';
import { Total } from './parts';

const gridHeight = (rows: number, row = 40) => `${Math.min(600, 104 + Math.max(rows, 1) * row)}px`;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const units = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
const num = (raw: string): number | null => { const t = raw.trim().replace(/[,%$x]/gi, ''); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };

/** The headline figures for a class of a private equity company. */
export function PeRibbon({ book, pe }: { book: SecurityBook; pe: PeInvestment | null }) {
  const ok = pe?.ok ? pe : null;
  const c = ok?.company ?? null;
  const next = ok?.ours.nextFlow ?? null;
  const Fact = ({ label, sub, children }: { label: string; sub?: ReactNode; children: ReactNode }) => <div className="da-fact"><span>{label}</span><strong>{children}</strong>{sub ? <small>{sub}</small> : null}</div>;
  return (
    <div className="da-ribbon x-ribbon">
      <Fact label="Enterprise value" sub={c?.evMultiple != null ? `${fmtX(c.evMultiple)} LTM EBITDA` : undefined}>{ok && c ? <DerivedOr name="Enterprise value" value={c.enterpriseValueNow} shown={fmtUsd(c.enterpriseValueNow)} how={() => evHow(ok)} /> : '—'}</Fact>
      <Fact label="Net leverage">{ok && c ? <DerivedOr name="Net leverage" value={c.netLeverage} shown={fmtX(c.netLeverage)} how={() => leverageHow(ok, 'leverage')} /> : '—'}</Fact>
      <Fact label="Our cost" sub={ok?.proForma ? 'proposed' : undefined}>{ok ? <Derived name="Our cost" how={() => oursHow(ok, 'cost')}>{fmtUsd(ok.ours.cost)}</Derived> : <Total book={book} field="cost" compact />}</Fact>
      <Fact label="Value through the waterfall">{ok ? <Derived name="Our value now" how={() => oursHow(ok, 'valueNow')}>{fmtUsd(ok.ours.valueNow)}</Derived> : '—'}</Fact>
      <Fact label="Our ownership" sub="fully diluted">{ok ? <DerivedOr name="Our fully diluted ownership" value={ok.ownership.ourFdPct} shown={fmtPct(ok.ownership.ourFdPct, 1)} how={() => ownershipHow(ok)} /> : '—'}</Fact>
      <Fact label="Projected IRR">{ok ? <DerivedOr name="Projected IRR" value={ok.ours.irrProjected} shown={fmtRate(ok.ours.irrProjected)} how={() => oursHow(ok, 'irrProjected')} /> : '—'}</Fact>
      <Fact label="Projected MOIC">{ok ? <DerivedOr name="Projected MOIC" value={ok.ours.moicProjected} shown={fmtX(ok.ours.moicProjected)} how={() => oursHow(ok, 'moicProjected')} /> : '—'}</Fact>
      <Fact label="Next flow" sub={next ? `${next.label}, ${fmtDay(next.date)}` : 'none planned'}>{ok && next ? <Derived name="Next planned flow" how={() => oursHow(ok, next.amount < 0 ? 'projectedCalls' : 'projectedDistributions')}>{fmtUsd(next.amount)}</Derived> : <span className="x-nil">—</span>}</Fact>
    </div>
  );
}

/** The private equity tabs wait for the run, say why when it cannot run, and show the pro forma note. */
function Run({ pe, error, onRun, children }: { pe: PeInvestment | null; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void; children: (pe: PeInvestment) => ReactNode }) {
  if (error && !pe) return <div className="x-panel"><ErrorPanel message={`Could not build the cap table: ${error}`} onRetry={() => onRun(null)} /></div>;
  if (!pe) return <div className="x-panel"><Loading text="Reading the cap table and stepping the plan through the waterfall…" /></div>;
  if (!pe.ok) return <div className="x-panel"><p className="x-note">{pe.reason}</p></div>;
  return (
    <div className="x-panel">
      {error && <ErrorPanel message={`Could not run again: ${error}`} onRetry={() => onRun(null)} />}
      {children(pe)}
    </div>
  );
}

const flagsOf = (pe: PeInvestment | null, area: 'overview' | 'captable' | 'equityflows' | 'exit'): Flag[] =>
  (pe?.flags ?? []).filter((f) => f.area === area).map((f) => ({ severity: f.severity, area: 'overview', text: f.text }));

function Notes({ list }: { list: string[] }) {
  if (!list.length) return null;
  return <ul className="x-assume">{list.map((x) => <li key={x}>{x}</li>)}</ul>;
}

// ======================================================================== Overview

export function PeOverviewTab({ book, pe, error, onRun, flags }: { book: SecurityBook; pe: PeInvestment | null; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void; flags: Flag[] }) {
  const host = useSurfaceHost();
  const fundCols = useMemo<SurfaceGridColumn<PeFund, PeFund[]>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    return [
      { id: 'fund', header: 'Fund or vehicle', value: (f) => f.fundName, flex: 2, minWidth: 240, cell: (f) => <span className="x-namebox"><RecordLink path={recordPath.fund(f.fundId)}>{f.fundName}</RecordLink><small>{f.kindLabel}</small></span> },
      { id: 'cost', header: 'Cost', kind: 'number', value: (f) => f.cost, minWidth: 120, cell: (f) => <Derived name={`Cost, ${f.fundName}`} how={() => costHow(a, f)}>{fmtMoney(f.cost)}</Derived>, total: () => <Derived name="Our cost" how={() => oursHow(a, 'cost')}>{fmtMoney(a.ours.cost)}</Derived> },
      { id: 'value', header: 'Value now', kind: 'number', value: (f) => f.valueNow, minWidth: 120, cell: (f) => <Derived name={`Value now, ${f.fundName}`} how={() => fundHow(a, f, 'valueNow')}>{fmtMoney(f.valueNow)}</Derived>, total: () => <Derived name="Our value now" how={() => oursHow(a, 'valueNow')}>{fmtMoney(a.ours.valueNow)}</Derived> },
      { id: 'fd', header: 'Fully diluted', kind: 'number', value: (f) => f.fdPct, minWidth: 110, cell: (f) => <DerivedOr name={`Fully diluted share, ${f.fundName}`} value={f.fdPct} shown={fmtPct(f.fdPct, 2)} how={() => fundHow(a, f, 'valueNow')} />, total: () => <DerivedOr name="Our fully diluted ownership" value={a.ownership.ourFdPct} shown={fmtPct(a.ownership.ourFdPct, 2)} how={() => ownershipHow(a)} /> },
      { id: 'irr', header: 'IRR to date', kind: 'number', value: (f) => f.irrToDate, minWidth: 100, cell: (f) => <DerivedOr name={`IRR to date, ${f.fundName}`} value={f.irrToDate} shown={fmtRate(f.irrToDate)} how={() => fundHow(a, f, 'irrToDate')} />, total: () => <DerivedOr name="IRR to date" value={a.ours.irrToDate} shown={fmtRate(a.ours.irrToDate)} how={() => oursHow(a, 'irrToDate')} /> },
      { id: 'pirr', header: 'Projected IRR', kind: 'number', value: (f) => f.irrProjected, minWidth: 110, cell: (f) => <DerivedOr name={`Projected IRR, ${f.fundName}`} value={f.irrProjected} shown={fmtRate(f.irrProjected)} how={() => fundHow(a, f, 'irrProjected')} />, total: () => <DerivedOr name="Projected IRR" value={a.ours.irrProjected} shown={fmtRate(a.ours.irrProjected)} how={() => oursHow(a, 'irrProjected')} /> },
      { id: 'pmoic', header: 'Projected MOIC', kind: 'number', value: (f) => f.moicProjected, minWidth: 116, cell: (f) => <DerivedOr name={`Projected MOIC, ${f.fundName}`} value={f.moicProjected} shown={fmtX(f.moicProjected)} how={() => fundHow(a, f, 'moicProjected')} />, total: () => <DerivedOr name="Projected MOIC" value={a.ours.moicProjected} shown={fmtX(a.ours.moicProjected)} how={() => oursHow(a, 'moicProjected')} /> },
    ];
  }, [pe]);
  return (
    <Run pe={pe} error={error} onRun={onRun}>
      {(a) => {
        const c = a.company!;
        const me = a.classes.find((x) => x.isThis) ?? null;
        return (
          <>
            <Flags flags={[...flags, ...flagsOf(a, 'overview'), ...a.flags.filter((f) => f.area !== 'overview' && f.severity === 'HIGH').map((f) => ({ severity: f.severity, area: 'overview' as const, text: f.text }))]} title="What to look at first" />
            {a.proForma && <p className="x-note"><Badge>Pro forma</Badge> {a.deal?.name ?? 'The deal'} has not closed: our proposed positions are shown as if they closed on {fmtDay(a.proForma.closeDate)}.</p>}
            <Section title="At a glance" aside={`as of ${fmtDay(a.asOfDate)}`}>
              <div className="acct-split-3">
                <Col title="Our investment">
                  <Line label="Cost"><Derived name="Our cost" how={() => oursHow(a, 'cost')}>{fmtMoney(a.ours.cost)}</Derived></Line>
                  <Line label="Fair value on file"><Total book={book} field="fairValue" /></Line>
                  <Line label="Value through the waterfall" tone="strong"><Derived name="Our value now" how={() => oursHow(a, 'valueNow')}>{fmtMoney(a.ours.valueNow)}</Derived></Line>
                  <Line label="Ownership, fully diluted"><DerivedOr name="Our fully diluted ownership" value={a.ownership.ourFdPct} shown={fmtPct(a.ownership.ourFdPct, 2)} how={() => ownershipHow(a)} /></Line>
                  <Line label="IRR to date"><DerivedOr name="IRR to date" value={a.ours.irrToDate} shown={fmtRate(a.ours.irrToDate)} how={() => oursHow(a, 'irrToDate')} /></Line>
                  <Line label="MOIC to date"><DerivedOr name="MOIC to date" value={a.ours.moicToDate} shown={fmtX(a.ours.moicToDate)} how={() => oursHow(a, 'moicToDate')} /></Line>
                  <Line label="Projected IRR and MOIC"><DerivedOr name="Projected IRR" value={a.ours.irrProjected} shown={fmtRate(a.ours.irrProjected)} how={() => oursHow(a, 'irrProjected')} /> · <DerivedOr name="Projected MOIC" value={a.ours.moicProjected} shown={fmtX(a.ours.moicProjected)} how={() => oursHow(a, 'moicProjected')} /></Line>
                </Col>
                <Col title="The company" aside={c.sector ?? undefined}>
                  <Line label="Name"><RecordLink path={recordPath.issuer(c.id)}>{c.name}</RecordLink></Line>
                  <Line label="LTM EBITDA"><BoundOr bind={onCompany(a, PE_ATTR.company.ebitda, 'LTM EBITDA')} value={c.ltmEbitda} shown={fmtMoney(c.ltmEbitda)} /></Line>
                  <Line label="Enterprise value"><DerivedOr name="Enterprise value" value={c.enterpriseValueNow} shown={`${fmtMoney(c.enterpriseValueNow)}${c.evMultiple != null && c.evFrom === 'MULTIPLE' ? ` (${fmtX(c.evMultiple)})` : ''}`} how={() => evHow(a)} /></Line>
                  <Line label="Debt"><Derived name="Debt" how={() => leverageHow(a, 'debt')}>{fmtMoney(c.debt)}</Derived></Line>
                  <Line label="Cash"><BoundOr bind={onCompany(a, PE_ATTR.company.cash, 'Cash')} value={c.cash} shown={fmtMoney(c.cash)} /></Line>
                  <Line label="Net leverage"><DerivedOr name="Net leverage" value={c.netLeverage} shown={fmtX(c.netLeverage)} how={() => leverageHow(a, 'leverage')} /></Line>
                  <Line label="Entry">{c.entryDate ? <><BoundOr bind={onCompany(a, PE_ATTR.company.entryDate, 'Entry date')} value={c.entryDate} shown={fmtDay(c.entryDate)} /> at <BoundOr bind={onCompany(a, PE_ATTR.company.entryEv, 'Entry enterprise value')} value={c.entryEnterpriseValue} shown={fmtUsd(c.entryEnterpriseValue)} /></> : <span className="x-nil">{a.deal ? `not closed (${(a.deal.stage ?? '').toLowerCase()})` : '—'}</span>}</Line>
                </Col>
                <Col title="This class" aside={me?.kindLabel}>
                  {me ? (
                    <>
                      <Line label={me.debt ? 'Balance' : 'Units'}><BoundOr bind={classTerm(me, me.debt ? 'principal' : 'units', me.debt ? 'Balance' : 'Units outstanding')} value={me.debt ? me.principal : me.units} shown={me.debt ? fmtMoney(me.principal) : units(me.units)} /></Line>
                      <Line label="Fully diluted share">{me.debt ? <span className="x-nil">debt</span> : <DerivedOr name={`Fully diluted share, ${me.name}`} value={me.fdPct} shown={fmtPct(me.fdPct, 2)} how={() => fdHow(a, me)} />}</Line>
                      <Line label="Value through the waterfall"><DerivedOr name={`Value, ${me.name}`} value={me.valueNow} shown={fmtMoney(me.valueNow)} how={() => (a.valueNow ? stepHow(a, a.valueNow, me.id) : evHow(a))} /></Line>
                      <Line label={me.debt ? 'Per 100' : 'Per unit'}><DerivedOr name={`Per unit, ${me.name}`} value={me.valuePerUnit} shown={fmtNum(me.valuePerUnit, 2)} how={() => (a.valueNow ? stepHow(a, a.valueNow, me.id) : evHow(a))} /></Line>
                      <Line label="Held by our funds"><DerivedOr name={`Our share, ${me.name}`} value={me.ourPct} shown={fmtPct(me.ourPct, 2)} how={() => (a.valueNow ? stepHow(a, a.valueNow, me.id) : evHow(a))} /></Line>
                      <Line label="Attaches"><DerivedOr name={`Attachment, ${me.name}`} value={me.attachPct} shown={`${fmtPct(me.attachPct, 1)} to ${fmtPct(me.detachPct, 1)} of EV`} how={() => attachHow(a, me)} /></Line>
                    </>
                  ) : <p className="acct-muted">This security is not one of the company&apos;s classes: give it a PE class kind.</p>}
                </Col>
              </div>
            </Section>
            <Section title="Our funds and vehicles" aside="each fund's holdings across the company's classes">
              <host.Grid<PeFund, PeFund[]> rows={a.funds} columns={fundCols} rowId={(f) => f.fundId} totals={(rows) => [...rows]} totalLabel={() => 'Our funds'} height={gridHeight(a.funds.length + 1, 48)} rowHeight={48} emptyMessage="None of our funds holds the company at the As Of date." />
            </Section>
            <Section title="Our equity flows by year" aside="put in below the line, taken out above; projected years are the plan">
              <BarChart label="Our equity flows by year" labels={a.byYear.map((y) => `${y.year}${y.projected ? '*' : ''}`)}
                series={[{ name: 'Put in', color: 4, values: a.byYear.map((y) => -y.paidIn) }, { name: 'Taken out', color: 3, values: a.byYear.map((y) => y.distributed) }]} fmt={fmtUsd} />
              <p className="x-note">* projected. The deal page has each flow by fund (Equity cashflows), the exit and the waterfall at each event.</p>
            </Section>
            <Notes list={a.assumptions} />
          </>
        );
      }}
    </Run>
  );
}

function costHow(pe: PeInvestment, f: PeFund): Derivation {
  return {
    title: `Cost, ${f.fundName}`, value: fmtMoney(f.cost), formula: 'Each of the fund\'s positions in the company\'s classes added up, at cost.',
    rows: pe.holders.filter((h) => h.fundId === f.fundId).map((h) => ({ label: h.className, value: fmtMoney(h.cost), bind: onHolderCost(h) })),
  };
}

/** A waterfall as a grid: each class's claim, what it is paid, and what reaches our funds. This class is in bold. */
function WaterfallGrid({ pe, w, title }: { pe: PeInvestment; w: PeWaterfall; title: string }) {
  const host = useSurfaceHost();
  const cols = useMemo<SurfaceGridColumn<PeWaterfallStep, PeWaterfallStep[]>[]>(() => [
    { id: 'class', header: 'Class', value: (s) => s.rank, flex: 2, minWidth: 220, cell: (s) => <span className="x-namebox"><Derived name={`${s.name} in the waterfall`} how={() => stepHow(pe, w, s.classId)} className={pe.classes.find((c) => c.id === s.classId)?.isThis ? 'x-strong' : undefined}>{s.name}</Derived><small>{s.kindLabel}{s.converted ? ' · converts' : ''}</small></span> },
    { id: 'claim', header: 'Claim', kind: 'number', value: (s) => s.claim, minWidth: 130, cell: (s) => <DerivedOr name={`Claim, ${s.name}`} value={s.claim} shown={fmtMoney(s.claim)} how={() => stepHow(pe, w, s.classId)} /> },
    { id: 'paid', header: 'Paid', kind: 'number', value: (s) => s.paid, minWidth: 130, cell: (s) => <Derived name={`Paid, ${s.name}`} how={() => stepHow(pe, w, s.classId)} className="x-strong">{fmtMoney(s.paid)}</Derived>, total: () => <Derived name={title} how={() => waterfallHow(pe, w, title)}>{fmtMoney(w.enterpriseValue + w.cash)}</Derived> },
    { id: 'short', header: 'Short', kind: 'number', value: (s) => s.shortfall, minWidth: 110, cell: (s) => <Derived name={`Short, ${s.name}`} how={() => stepHow(pe, w, s.classId)} className={s.shortfall > 0.5 ? 'x-dn' : undefined}>{fmtMoney(s.shortfall)}</Derived> },
    { id: 'per', header: 'Per unit', kind: 'number', value: (s) => s.perUnit, minWidth: 96, cell: (s) => <DerivedOr name={`Per unit, ${s.name}`} value={s.perUnit} shown={fmtNum(s.perUnit, 2)} how={() => stepHow(pe, w, s.classId)} /> },
    { id: 'us', header: 'To our funds', kind: 'number', value: (s) => s.toUs, minWidth: 130, cell: (s) => <Derived name={`To our funds, ${s.name}`} how={() => stepHow(pe, w, s.classId)}>{fmtMoney(s.toUs)}</Derived>, total: () => <Derived name={`${title}: to our funds`} how={() => waterfallHow(pe, w, title)}>{fmtMoney(w.toUs)}</Derived> },
  ], [pe, w, title]);
  return <host.Grid<PeWaterfallStep, PeWaterfallStep[]> rows={w.steps} columns={cols} rowId={(s) => s.classId} totals={(x) => [...x]} totalLabel={() => `Enterprise value ${fmtUsd(w.enterpriseValue)} + cash`} height={gridHeight(w.steps.length + 1, 48)} rowHeight={48} />;
}

// ======================================================================== Exit

/** One input of the exit. Right-click opens where its value comes from, unless it is being typed in. */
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

const text = (v: number | string | null | undefined) => (v == null ? '' : String(v));

/** What the exit runs at: blank keeps the plan line's own. */
function ExitBar({ pe, loading, onRun }: { pe: PeInvestment; loading: boolean; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const i = pe.inputs;
  const [draft, setDraft] = useState(() => ({ multiple: text(i.exitMultiple), ebitda: text(i.exitEbitda), date: text(i.exitDate), sold: text(i.partialSoldPct) }));
  useEffect(() => { setDraft({ multiple: text(i.exitMultiple), ebitda: text(i.exitEbitda), date: text(i.exitDate), sold: text(i.partialSoldPct) }); }, [i.exitMultiple, i.exitEbitda, i.exitDate, i.partialSoldPct]);
  const run = () => {
    const out: Partial<PeInputs> = {};
    const m = num(draft.multiple); if (m != null) out.exitMultiple = m;
    const e = num(draft.ebitda); if (e != null) out.exitEbitda = e;
    if (/^\d{4}-\d{2}-\d{2}$/.test(draft.date.trim())) out.exitDate = draft.date.trim();
    const s = num(draft.sold); if (s != null) out.partialSoldPct = s;
    onRun(Object.keys(out).length ? out : null);
  };
  const onKey = (event: React.KeyboardEvent) => { if (event.key === 'Enter') run(); };
  const x = pe.exit;
  const lineHow = (title: string): Derivation => (x ? eventHow(pe, x) : { title, formula: 'No exit line on file.' });
  const partial = pe.events.find((e) => e.kind === 'PARTIAL_REALIZATION');
  return (
    <Section title="Exit inputs" aside="blank keeps the plan line's own; nothing is saved">
      <div className="x-fields">
        <Field label="Exit multiple (x)" width={56} how={() => lineHow('Exit multiple')}><input inputMode="decimal" value={draft.multiple} placeholder={x?.multiple != null ? fmtNum(x.multiple, 1) : ''} onChange={(e) => setDraft({ ...draft, multiple: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="Exit EBITDA" width={110} how={() => lineHow('Exit EBITDA')}><input inputMode="decimal" value={draft.ebitda} placeholder={x?.ebitda != null ? String(Math.round(x.ebitda)) : ''} onChange={(e) => setDraft({ ...draft, ebitda: e.target.value })} onKeyDown={onKey} /></Field>
        <Field label="Exit date" width={96} how={() => lineHow('Exit date')}><input value={draft.date} placeholder={x?.date ?? 'YYYY-MM-DD'} onChange={(e) => setDraft({ ...draft, date: e.target.value })} onKeyDown={onKey} /></Field>
        {partial && <Field label="Partial sale (%)" width={56} how={() => eventHow(pe, partial)}><input inputMode="decimal" value={draft.sold} placeholder={partial.soldPct != null ? String(partial.soldPct) : ''} onChange={(e) => setDraft({ ...draft, sold: e.target.value })} onKeyDown={onKey} /></Field>}
      </div>
      <div className="x-runbar">
        <button type="button" className="btn btn-sm btn-primary" onClick={run} disabled={loading}>{loading ? 'Running…' : 'Run the plan'}</button>
        <button type="button" className="btn btn-sm" onClick={() => onRun(null)} disabled={loading}>Reset inputs</button>
      </div>
    </Section>
  );
}

/** The class valued through the company's waterfall: now, at the plan's exit, and at exit multiples around it. */
export function PeValuationTab({ pe, loading, error, onRun }: { pe: PeInvestment | null; loading: boolean; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const host = useSurfaceHost();
  const me = pe?.ok ? pe.classes.find((x) => x.isThis) ?? null : null;
  const ex = pe?.ok && me ? classExit(pe, me.id) : null;
  const sensCols = useMemo<SurfaceGridColumn<ClassExit['sensitivity'][number]>[]>(() => {
    if (!pe?.ok || !me || !pe.exit) return [];
    const a = pe;
    const how = (s: ClassExit['sensitivity'][number]) => () => classSensitivityHow(a, me, s);
    return [
      { id: 'multiple', header: 'Exit multiple', kind: 'number', value: (s) => s.multiple, minWidth: 120, cell: (s) => <Derived name={`Exit at ${fmtX(s.multiple)}`} how={how(s)} className={a.exit && Math.abs(s.multiple - (a.exit.multiple ?? 0)) < 1e-9 ? 'x-strong' : undefined}>{fmtX(s.multiple)}</Derived> },
      { id: 'ev', header: 'Enterprise value', kind: 'number', value: (s) => s.enterpriseValue, minWidth: 150, cell: (s) => <Derived name={`Enterprise value at ${fmtX(s.multiple)}`} how={how(s)}>{fmtMoney(s.enterpriseValue)}</Derived> },
      { id: 'paid', header: 'Paid to the class', kind: 'number', value: (s) => s.paid, minWidth: 150, cell: (s) => <Derived name={`${me.name} paid at ${fmtX(s.multiple)}`} how={how(s)}>{fmtMoney(s.paid)}</Derived> },
      { id: 'over', header: 'Over value now', kind: 'number', value: (s) => s.multipleOfNow, minWidth: 130, cell: (s) => <DerivedOr name={`${me.name} at ${fmtX(s.multiple)} over value now`} value={s.multipleOfNow} shown={fmtX(s.multipleOfNow)} how={how(s)} /> },
    ];
  }, [pe, me]);
  return (
    <Run pe={pe} error={error} onRun={onRun}>
      {(a) => {
        if (!me) return <p className="x-note">This security is not one of the company&apos;s classes: give it a PE class kind.</p>;
        const step = a.valueNow?.steps.find((x) => x.classId === me.id) ?? null;
        const nowHow = () => (a.valueNow ? stepHow(a, a.valueNow, me.id) : evHow(a));
        const x = a.exit;
        return (
          <>
            <Flags flags={flagsOf(a, 'exit')} title="Valuation" />
            {a.proForma && <p className="x-note"><Badge>Pro forma</Badge> {a.deal?.name ?? 'The deal'} has not closed: the class is valued as if it closed on {fmtDay(a.proForma.closeDate)}.</p>}
            <Section title="Through the waterfall now" aside={`${fmtDay(a.asOfDate)}; enterprise value plus cash paid down the stack`}>
              <Tiles>
                <Tile label="Value through the waterfall"><DerivedOr name={`Value, ${me.name}`} value={me.valueNow} shown={fmtUsd(me.valueNow)} how={nowHow} /></Tile>
                <Tile label={me.debt ? 'Per 100' : 'Per unit'} sub={me.price != null ? <>mark <BoundOr bind={classTerm(me, 'price', 'Price')} value={me.price} shown={fmtNum(me.price, 2)} /></> : 'no mark on file'}><DerivedOr name={`Per unit, ${me.name}`} value={me.valuePerUnit} shown={fmtNum(me.valuePerUnit, 2)} how={nowHow} /></Tile>
                <Tile label="Claim">{me.claim == null ? <span className="x-nil">none</span> : <Derived name={`Claim, ${me.name}`} how={() => (me.kind === 'PREFERRED' ? prefHow(a, me) : nowHow())}>{fmtUsd(me.claim)}</Derived>}</Tile>
                <Tile label="Attaches" sub="of enterprise value"><DerivedOr name={`Attachment, ${me.name}`} value={me.attachPct} shown={`${fmtPct(me.attachPct, 0)} to ${fmtPct(me.detachPct, 0)}`} how={() => attachHow(a, me)} /></Tile>
                <Tile label="To our funds" sub={me.ourPct != null ? `${fmtPct(me.ourPct, 1)} of the class` : undefined}>{step ? <Derived name={`To our funds, ${me.name}`} how={nowHow}>{fmtUsd(step.toUs)}</Derived> : <span className="x-nil">—</span>}</Tile>
              </Tiles>
              {a.valueNow && <WaterfallGrid pe={a} w={a.valueNow} title="Waterfall at the mark" />}
              <p className="x-note">The whole company&apos;s cap table, exit and waterfall (each class at book against what it is worth now, and at each planned event) are on {a.deal ? <RecordLink path={recordPath.deal(a.deal.id)}>{a.deal.name}</RecordLink> : 'the deal page'}.</p>
            </Section>
            <ExitBar pe={a} loading={loading} onRun={onRun} />
            {!x || !ex ? <p className="x-note">The plan has no exit after the As Of date: add a capital plan line of kind Exit linked to the company.</p> : (
              <>
                <Section title="At the exit" aside={`${fmtDay(ex.date)}${x.evFrom === 'PAGE' ? ' · inputs typed on this page' : ''}`}>
                  <Tiles>
                    <Tile label="Enterprise value" sub={x.multiple != null ? `${fmtX(x.multiple)} ${fmtUsd(x.ebitda)} EBITDA` : undefined}><DerivedOr name="Exit enterprise value" value={x.enterpriseValue} shown={fmtUsd(x.enterpriseValue)} how={() => eventHow(a, x)} /></Tile>
                    <Tile label="Paid to the class"><Derived name={`${me.name} paid at the exit`} how={() => (x.waterfall ? stepHow(a, x.waterfall, me.id) : eventHow(a, x))}>{fmtUsd(ex.paid)}</Derived></Tile>
                    <Tile label={me.debt ? 'Per 100' : 'Per unit'}><DerivedOr name={`${me.name} per unit at the exit`} value={ex.perUnit} shown={fmtNum(ex.perUnit, 2)} how={() => (x.waterfall ? stepHow(a, x.waterfall, me.id) : eventHow(a, x))} /></Tile>
                    <Tile label="Over value now"><DerivedOr name={`${me.name} at the exit over value now`} value={ex.multipleOfNow} shown={fmtX(ex.multipleOfNow)} how={() => classSensitivityHow(a, me, { multiple: x.multiple ?? 0, enterpriseValue: x.enterpriseValue ?? 0, paid: ex.paid, multipleOfNow: ex.multipleOfNow })} /></Tile>
                  </Tiles>
                  <p className="x-note">Exit multiple sensitivity: the whole plan run again at each multiple, and what this class is paid.</p>
                  <host.Grid rows={ex.sensitivity} columns={sensCols} rowId={(s) => String(s.multiple)} height={gridHeight(ex.sensitivity.length, 40)} />
                </Section>
              </>
            )}
          </>
        );
      }}
    </Run>
  );
}

/** One row of the class's exit sensitivity: the plan run again at the multiple, and what the class is paid. */
function classSensitivityHow(pe: PeInvestment, c: PeClass, s: ClassExit['sensitivity'][number]): Derivation {
  return {
    title: `${c.name} at ${fmtX(s.multiple)}`, value: fmtMoney(s.paid),
    formula: 'Exit EBITDA x the multiple is the enterprise value; with the company\'s cash it is paid down the stack in order, most senior first, after every earlier plan line has run. Over value now = paid / what the class is worth through the waterfall today.',
    rows: [
      { label: 'Exit multiple', value: fmtX(s.multiple) },
      { label: 'Enterprise value', value: fmtMoney(s.enterpriseValue) },
      { label: `Paid to ${c.name}`, value: fmtMoney(s.paid) },
      { label: 'Value through the waterfall now', value: fmtMoney(c.valueNow) },
      { label: 'Over value now', value: fmtX(s.multipleOfNow) },
    ],
  };
}
