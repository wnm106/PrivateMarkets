'use client';

import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { Flag, SecurityBook } from '../lib/data';
import { PE_ATTR, type PeClass, type PeEvent, type PeFlowRow, type PeFund, type PeHolder, type PeInputs, type PeInvestment, type PeWaterfall, type PeWaterfallStep } from '../lib/pe';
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
const COLOR_OF: Record<PeClass['kind'], number> = { SENIOR_DEBT: 5, BOND: 7, BRIDGE: 2, PREFERRED: 6, COMMON: 1, INCENTIVE: 3 };
const holderName = (h: PeHolder) => (h.ours ? h.fundName ?? h.name : h.name);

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
              <p className="x-note">* projected. Equity cashflows has each flow by fund; Exit has the waterfall at the exit.</p>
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

// ======================================================================== Cap table

type CapRow = { key: string; parent: string | null; c: PeClass; h: PeHolder | null };

export function CapTableTab({ pe, error, onRun }: { pe: PeInvestment | null; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const host = useSurfaceHost();
  const rows = useMemo<CapRow[]>(() => {
    if (!pe?.ok) return [];
    return pe.classes.flatMap((c) => [
      { key: c.id, parent: null, c, h: null },
      ...pe.holders.filter((h) => h.classId === c.id).sort((x, y) => Number(y.ours) - Number(x.ours) || y.units - x.units).map((h) => ({ key: `${c.id}:${h.id}`, parent: c.id, c, h })),
    ]);
  }, [pe]);
  const cols = useMemo<SurfaceGridColumn<CapRow, CapRow[]>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    const termOf = (c: PeClass): ReactNode => {
      if (c.debt) return <>{c.couponPct != null ? <BoundOr bind={classTerm(c, 'coupon', 'Coupon')} value={c.couponPct} shown={`${fmtPct(c.couponPct, 3)}${c.pik ? ' PIK' : ''}`} /> : <span>floating</span>}{c.maturity ? <> · <BoundOr bind={classTerm(c, 'maturity', 'Maturity')} value={c.maturity} shown={fmtDay(c.maturity)} /></> : null}</>;
      if (c.kind === 'PREFERRED') return <><BoundOr bind={classTerm(c, 'prefRate', 'Preferred dividend rate')} value={c.prefRatePct} shown={`${fmtPct(c.prefRatePct, 2)} PIK`} /> · <BoundOr bind={classTerm(c, 'liqPref', 'Liquidation preference multiple')} value={c.liqPrefMultiple} shown={`${fmtX(c.liqPrefMultiple)}${c.participating ? ' participating' : ''}`} /> · converts <BoundOr bind={classTerm(c, 'conversion', 'Conversion ratio')} value={c.conversionRatio} shown={fmtNum(c.conversionRatio, 2)} /></>;
      if (c.kind === 'INCENTIVE') return <>strike <BoundOr bind={classTerm(c, 'strike', 'Strike price')} value={c.strikePrice} shown={fmtNum(c.strikePrice, 2)} /> · <BoundOr bind={classTerm(c, 'vested', 'Vested')} value={c.vestedPct} shown={`${fmtPct(c.vestedPct, 0)} vested`} /></>;
      return <>issued at <BoundOr bind={classTerm(c, 'issuePrice', 'Issue price')} value={c.issuePrice} shown={fmtNum(c.issuePrice, 2)} /></>;
    };
    return [
      {
        id: 'name', header: 'Class and holder', value: (r) => (r.h ? holderName(r.h) : r.c.name), flex: 2, minWidth: 260,
        cell: (r) => (r.h
          ? <span className="x-namebox"><span className={r.h.ours ? 'x-ours' : undefined}>{r.h.ours && r.h.fundId ? <RecordLink path={recordPath.fund(r.h.fundId)}>{holderName(r.h)}</RecordLink> : r.h.source === 'HOLDING' ? <RecordLink path={`/cap_table_holdings/${r.h.id}`}>{r.h.name}</RecordLink> : r.h.name}</span><small>{r.h.kindLabel}{r.h.hypothetical ? ' · proposal' : ''}</small></span>
          : <span className="x-namebox"><span className="x-strong"><RecordLink path={recordPath.surface(r.c.id)}>{r.c.name}</RecordLink></span><small>{r.c.kindLabel}{r.c.isThis ? ' · this security' : ''}{r.c.ties ? '' : ' · holders do not tie'}</small></span>),
      },
      { id: 'terms', header: 'Terms', value: (r) => r.c.kindLabel, minWidth: 250, flex: 1.4, cell: (r) => (r.h ? (r.h.cost != null ? <>cost <Bound {...onHolderCost(r.h)} value={fmtMoney(r.h.cost)}>{fmtMoney(r.h.cost)}</Bound></> : <span className="x-nil">—</span>) : termOf(r.c)) },
      {
        id: 'units', header: 'Units or balance', kind: 'number', value: (r) => (r.h ? r.h.units : r.c.debt ? r.c.principal : r.c.units), minWidth: 140,
        cell: (r) => (r.h ? <Bound {...onHolderUnits(r.h, r.c.debt)} value={units(r.h.units)}>{r.c.debt ? fmtMoney(r.h.units) : units(r.h.units)}</Bound>
          : <BoundOr bind={classTerm(r.c, r.c.debt ? 'principal' : 'units', r.c.debt ? 'Balance' : 'Units outstanding')} value={r.c.debt ? r.c.principal : r.c.units} shown={r.c.debt ? fmtMoney(r.c.principal) : units(r.c.units)} />),
      },
      { id: 'pct', header: 'Of class', kind: 'number', value: (r) => (r.h ? r.h.pctOfClass : r.c.ourPct), minWidth: 90, cell: (r) => (r.h ? <DerivedOr name={`Share of class, ${holderName(r.h)}`} value={r.h.pctOfClass} shown={fmtPct(r.h.pctOfClass, 2)} how={() => holderHow(a, r.h!)} /> : <DerivedOr name={`Ours, ${r.c.name}`} value={r.c.ourPct} shown={`${fmtPct(r.c.ourPct, 1)} ours`} how={() => (a.valueNow ? stepHow(a, a.valueNow, r.c.id) : fdHow(a, r.c))} />) },
      { id: 'fd', header: 'Fully diluted', kind: 'number', value: (r) => (r.h ? r.h.fdPct : r.c.fdPct), minWidth: 104, cell: (r) => (r.c.debt ? <span className="x-nil">—</span> : r.h ? <DerivedOr name={`Fully diluted, ${holderName(r.h)}`} value={r.h.fdPct} shown={fmtPct(r.h.fdPct, 2)} how={() => holderHow(a, r.h!)} /> : <DerivedOr name={`Fully diluted, ${r.c.name}`} value={r.c.fdPct} shown={fmtPct(r.c.fdPct, 2)} how={() => fdHow(a, r.c)} />) },
      { id: 'claim', header: 'Claim', kind: 'number', value: (r) => (r.h ? null : r.c.claim), minWidth: 120, cell: (r) => (r.h || r.c.claim == null ? <span className="x-nil">—</span> : <Derived name={`Claim, ${r.c.name}`} how={() => (r.c.pref ? prefHow(a, r.c) : leverageHow(a, 'debt'))}>{fmtMoney(r.c.claim)}</Derived>) },
      { id: 'attach', header: 'Attaches', kind: 'number', value: (r) => (r.h ? null : r.c.attachPct), minWidth: 120, cell: (r) => (r.h ? <span className="x-nil">—</span> : <DerivedOr name={`Attachment, ${r.c.name}`} value={r.c.attachPct} shown={`${fmtPct(r.c.attachPct, 0)}–${fmtPct(r.c.detachPct, 0)}`} how={() => attachHow(a, r.c)} />) },
      {
        id: 'value', header: 'Value now', kind: 'number', value: (r) => (r.h ? r.h.valueNow : r.c.valueNow), minWidth: 130,
        cell: (r) => (r.h ? <DerivedOr name={`Value, ${holderName(r.h)}`} value={r.h.valueNow} shown={fmtMoney(r.h.valueNow)} how={() => holderHow(a, r.h!)} /> : <DerivedOr name={`Value, ${r.c.name}`} value={r.c.valueNow} shown={fmtMoney(r.c.valueNow)} how={() => (a.valueNow ? stepHow(a, a.valueNow, r.c.id) : evHow(a))} className="x-strong" />),
        total: () => (a.valueNow ? <Derived name="Waterfall at the mark" how={() => waterfallHow(a, a.valueNow!, 'Waterfall at the mark')}>{fmtMoney(sum(a.classes.map((x) => x.valueNow ?? 0)))}</Derived> : <span className="x-nil">—</span>),
      },
      { id: 'per', header: 'Per unit', kind: 'number', value: (r) => (r.h ? null : r.c.valuePerUnit), minWidth: 96, cell: (r) => (r.h ? <span className="x-nil">—</span> : <DerivedOr name={`Per unit, ${r.c.name}`} value={r.c.valuePerUnit} shown={fmtNum(r.c.valuePerUnit, 2)} how={() => (a.valueNow ? stepHow(a, a.valueNow, r.c.id) : evHow(a))} />) },
    ];
  }, [pe]);
  const kindCols = useMemo<SurfaceGridColumn<PeInvestment['ownership']['byKind'][number]>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    return [
      { id: 'kind', header: 'Holder', value: (k) => k.label, flex: 2, minWidth: 220, cell: (k) => <Derived name={k.label} how={() => kindHow(a, k.kind)}>{k.label}</Derived> },
      { id: 'holders', header: 'Holdings', kind: 'number', value: (k) => k.holders, minWidth: 90, cell: (k) => <Derived name={`Holdings, ${k.label}`} how={() => kindHow(a, k.kind)}>{k.holders}</Derived> },
      { id: 'fd', header: 'Fully diluted', kind: 'number', value: (k) => k.fdPct, minWidth: 110, cell: (k) => <Derived name={`Fully diluted, ${k.label}`} how={() => kindHow(a, k.kind)}>{fmtPct(k.fdPct, 2)}</Derived> },
      { id: 'value', header: 'Value now', kind: 'number', value: (k) => k.valueNow, minWidth: 130, cell: (k) => <Derived name={`Value, ${k.label}`} how={() => kindHow(a, k.kind)}>{fmtMoney(k.valueNow)}</Derived> },
    ];
  }, [pe]);
  return (
    <Run pe={pe} error={error} onRun={onRun}>
      {(a) => {
        const ev = a.company?.enterpriseValueNow ?? null;
        return (
          <>
            <Flags flags={flagsOf(a, 'captable')} title="Cap table" />
            <Section title="Capitalization" aside={ev != null ? <>at an enterprise value of <Derived name="Enterprise value" how={() => evHow(a)}>{fmtUsd(ev)}</Derived>; open a class for its holders</> : 'no enterprise value on file'}>
              <div className="x-stack" aria-label="Where each class attaches in the enterprise value">
                {a.classes.filter((c) => c.attachPct != null).map((c) => (
                  <div key={c.id} className={`x-stack-row${c.isThis ? ' is-this' : ''}`}>
                    <span className="x-stack-name">{c.name}</span>
                    <span className="x-span"><span className={`x-c${COLOR_OF[c.kind]}`} style={{ left: `${Math.min(100, Math.max(0, c.attachPct ?? 0))}%`, width: `${Math.max(0.6, Math.min(100, (c.detachPct ?? 0)) - Math.min(100, Math.max(0, c.attachPct ?? 0)))}%` }} /></span>
                    <span className="x-barval"><DerivedOr name={`Attachment, ${c.name}`} value={c.attachPct} shown={`${fmtPct(c.attachPct, 0)}–${fmtPct(c.detachPct, 0)}`} how={() => attachHow(a, c)} /></span>
                  </div>
                ))}
              </div>
              <host.Grid<CapRow, CapRow[]> rows={rows} columns={cols} rowId={(r) => r.key} parentId={(r) => r.parent} collapseChildren totals={(x) => [...x]} totalLabel={() => 'Enterprise value and cash'} height={gridHeight(Math.min(rows.length, a.classes.length + 8) + 1, 48)} rowHeight={48} emptyMessage="No classes on file." />
            </Section>
            <Section title="Ownership by holder" aside="fully diluted: preferred as converted, incentive units as issued">
              <host.Grid rows={a.ownership.byKind} columns={kindCols} rowId={(k) => k.kind} height={gridHeight(a.ownership.byKind.length, 40)} />
            </Section>
            {a.valueNow && <WaterfallSection pe={a} w={a.valueNow} title="Waterfall at the mark" aside={`enterprise value plus cash on ${fmtDay(a.valueNow.date)}, most senior first`} />}
          </>
        );
      }}
    </Run>
  );
}

/** A waterfall as a grid: each class's claim, what it is paid, and what reaches our funds. */
function WaterfallSection({ pe, w, title, aside }: { pe: PeInvestment; w: PeWaterfall; title: string; aside: string }) {
  const host = useSurfaceHost();
  const cols = useMemo<SurfaceGridColumn<PeWaterfallStep, PeWaterfallStep[]>[]>(() => [
    { id: 'class', header: 'Class', value: (s) => s.rank, flex: 2, minWidth: 220, cell: (s) => <span className="x-namebox"><Derived name={`${s.name} in the waterfall`} how={() => stepHow(pe, w, s.classId)}>{s.name}</Derived><small>{s.kindLabel}{s.converted ? ' · converts' : ''}</small></span> },
    { id: 'claim', header: 'Claim', kind: 'number', value: (s) => s.claim, minWidth: 130, cell: (s) => <DerivedOr name={`Claim, ${s.name}`} value={s.claim} shown={fmtMoney(s.claim)} how={() => stepHow(pe, w, s.classId)} /> },
    { id: 'paid', header: 'Paid', kind: 'number', value: (s) => s.paid, minWidth: 130, cell: (s) => <Derived name={`Paid, ${s.name}`} how={() => stepHow(pe, w, s.classId)} className="x-strong">{fmtMoney(s.paid)}</Derived>, total: () => <Derived name={title} how={() => waterfallHow(pe, w, title)}>{fmtMoney(w.enterpriseValue + w.cash)}</Derived> },
    { id: 'short', header: 'Short', kind: 'number', value: (s) => s.shortfall, minWidth: 110, cell: (s) => <Derived name={`Short, ${s.name}`} how={() => stepHow(pe, w, s.classId)} className={s.shortfall > 0.5 ? 'x-dn' : undefined}>{fmtMoney(s.shortfall)}</Derived> },
    { id: 'per', header: 'Per unit', kind: 'number', value: (s) => s.perUnit, minWidth: 96, cell: (s) => <DerivedOr name={`Per unit, ${s.name}`} value={s.perUnit} shown={fmtNum(s.perUnit, 2)} how={() => stepHow(pe, w, s.classId)} /> },
    { id: 'us', header: 'To our funds', kind: 'number', value: (s) => s.toUs, minWidth: 130, cell: (s) => <Derived name={`To our funds, ${s.name}`} how={() => stepHow(pe, w, s.classId)}>{fmtMoney(s.toUs)}</Derived>, total: () => <Derived name={`${title}: to our funds`} how={() => waterfallHow(pe, w, title)}>{fmtMoney(w.toUs)}</Derived> },
  ], [pe, w, title]);
  return (
    <Section title={title} aside={aside}>
      <host.Grid<PeWaterfallStep, PeWaterfallStep[]> rows={w.steps} columns={cols} rowId={(s) => s.classId} totals={(x) => [...x]} totalLabel={() => `Enterprise value ${fmtUsd(w.enterpriseValue)} + cash`} height={gridHeight(w.steps.length + 1, 48)} rowHeight={48} />
    </Section>
  );
}

// ======================================================================== Equity cashflows

type FlowGridRow = { key: string; parent: string | null; f: PeFund; flow: PeFlowRow | null };

export function EquityFlowsTab({ pe, error, onRun }: { pe: PeInvestment | null; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const host = useSurfaceHost();
  const fundRows = useMemo<FlowGridRow[]>(() => (pe?.ok ? pe.funds.flatMap((f) => [{ key: f.fundId, parent: null, f, flow: null }, ...f.flows.map((x, i) => ({ key: `${f.fundId}:${i}`, parent: f.fundId, f, flow: x }))]) : []), [pe]);
  const fundCols = useMemo<SurfaceGridColumn<FlowGridRow, FlowGridRow[]>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    const money = (pick: (f: PeFund) => number, what: Parameters<typeof fundHow>[2], name: string, totalWhat: Parameters<typeof oursHow>[1] | null) => ({
      cell: (r: FlowGridRow) => (r.flow ? <span className="x-nil">—</span> : <Derived name={`${name}, ${r.f.fundName}`} how={() => fundHow(a, r.f, what)}>{fmtMoney(pick(r.f))}</Derived>),
      total: totalWhat ? () => <Derived name={`Our funds: ${name}`} how={() => oursHow(a, totalWhat)}>{fmtMoney(sum(a.funds.map(pick)))}</Derived> : () => <span>{fmtMoney(sum(a.funds.map(pick)))}</span>,
    });
    return [
      {
        id: 'fund', header: 'Fund and flow', value: (r) => (r.flow ? r.flow.date : r.f.fundName), flex: 2, minWidth: 260,
        cell: (r) => (r.flow
          ? <span className="x-namebox"><Derived name={`${r.flow.label}, ${fmtDay(r.flow.date)}`} how={() => fundHow(a, r.f, r.flow!.projected ? (r.flow!.amount < 0 ? 'calls' : r.flow!.kind === 'RESIDUAL' ? 'residual' : 'distributions') : (r.flow!.amount < 0 ? 'paidIn' : 'distributed'))}>{fmtDay(r.flow.date)} {r.flow.label}</Derived><small>{r.flow.className ?? ''}{r.flow.projected ? ' · projected' : ''}</small></span>
          : <span className="x-namebox"><RecordLink path={recordPath.fund(r.f.fundId)}>{r.f.fundName}</RecordLink><small>{r.f.kindLabel}</small></span>),
      },
      { id: 'amount', header: 'Flow', kind: 'number', value: (r) => r.flow?.amount ?? null, minWidth: 120, cell: (r) => (r.flow ? <Derived name={`${r.flow.label}, ${fmtDay(r.flow.date)}`} how={() => fundHow(a, r.f, r.flow!.projected ? 'irrProjected' : 'irrToDate')} className={r.flow.amount < 0 ? 'x-dn' : 'x-up'}>{fmtMoney(r.flow.amount)}</Derived> : <span className="x-nil">—</span>) },
      { id: 'paid', header: 'Put in', kind: 'number', value: (r) => (r.flow ? null : r.f.actual.paidIn), minWidth: 120, ...money((f) => f.actual.paidIn, 'paidIn', 'Put in', 'paidIn') },
      { id: 'dist', header: 'Taken out', kind: 'number', value: (r) => (r.flow ? null : r.f.actual.distributed), minWidth: 120, ...money((f) => f.actual.distributed, 'distributed', 'Taken out', 'distributed') },
      { id: 'calls', header: 'Planned calls', kind: 'number', value: (r) => (r.flow ? null : r.f.projected.calls), minWidth: 126, ...money((f) => f.projected.calls, 'calls', 'Planned calls', 'projectedCalls') },
      { id: 'pdist', header: 'Planned back', kind: 'number', value: (r) => (r.flow ? null : r.f.projected.distributions), minWidth: 126, ...money((f) => f.projected.distributions, 'distributions', 'Planned back', 'projectedDistributions') },
      { id: 'irr', header: 'Projected IRR', kind: 'number', value: (r) => (r.flow ? null : r.f.irrProjected), minWidth: 112, cell: (r) => (r.flow ? <span className="x-nil">—</span> : <DerivedOr name={`Projected IRR, ${r.f.fundName}`} value={r.f.irrProjected} shown={fmtRate(r.f.irrProjected)} how={() => fundHow(a, r.f, 'irrProjected')} />), total: () => <DerivedOr name="Projected IRR" value={a.ours.irrProjected} shown={fmtRate(a.ours.irrProjected)} how={() => oursHow(a, 'irrProjected')} /> },
      { id: 'moic', header: 'Projected MOIC', kind: 'number', value: (r) => (r.flow ? null : r.f.moicProjected), minWidth: 116, cell: (r) => (r.flow ? <span className="x-nil">—</span> : <DerivedOr name={`Projected MOIC, ${r.f.fundName}`} value={r.f.moicProjected} shown={fmtX(r.f.moicProjected)} how={() => fundHow(a, r.f, 'moicProjected')} />), total: () => <DerivedOr name="Projected MOIC" value={a.ours.moicProjected} shown={fmtX(a.ours.moicProjected)} how={() => oursHow(a, 'moicProjected')} /> },
    ];
  }, [pe]);
  const eventCols = useMemo<SurfaceGridColumn<PeEvent>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    return [
      { id: 'date', header: 'Date', value: (e) => e.date, minWidth: 120, cell: (e) => <Bound {...onLine(e, PE_ATTR.plan.date, 'Date')} value={e.date}>{fmtDay(e.date)}</Bound> },
      { id: 'name', header: 'Planned line', value: (e) => e.name, flex: 2, minWidth: 260, cell: (e) => <span className="x-namebox"><RecordLink path={`/pe_plan_lines/${e.lineId}`}>{e.name}</RecordLink><small>{e.kindLabel}{e.className ? ` · ${e.className}` : ''}{e.skipped ? ' · did nothing' : ''}</small></span> },
      { id: 'ev', header: 'Enterprise value', kind: 'number', value: (e) => e.enterpriseValue, minWidth: 136, cell: (e) => <DerivedOr name={`Enterprise value, ${e.name}`} value={e.enterpriseValue} shown={fmtUsd(e.enterpriseValue)} how={() => eventHow(a, e)} /> },
      { id: 'amount', header: 'Company amount', kind: 'number', value: (e) => e.amount, minWidth: 136, cell: (e) => <Derived name={`Amount, ${e.name}`} how={() => eventHow(a, e)}>{fmtMoney(e.amount)}</Derived> },
      { id: 'us', header: 'Our funds', kind: 'number', value: (e) => e.toUs, minWidth: 130, cell: (e) => <Derived name={`Our funds, ${e.name}`} how={() => eventHow(a, e)} className={e.toUs < 0 ? 'x-dn' : e.toUs > 0 ? 'x-up' : undefined}>{fmtMoney(e.toUs)}</Derived> },
      { id: 'others', header: 'Everyone else', kind: 'number', value: (e) => e.toOthers, minWidth: 130, cell: (e) => <Derived name={`Everyone else, ${e.name}`} how={() => eventHow(a, e)}>{fmtMoney(e.toOthers)}</Derived> },
    ];
  }, [pe]);
  return (
    <Run pe={pe} error={error} onRun={onRun}>
      {(a) => {
        const next = a.ours.nextFlow;
        return (
          <>
            <Flags flags={flagsOf(a, 'equityflows')} title="Equity cash flows" />
            <Section title="Our equity flows" aside="every fund and vehicle together; put in is negative">
              <Tiles>
                <Tile label="Put in" sub="to the As Of date"><Derived name="Put in" how={() => oursHow(a, 'paidIn')}>{fmtUsd(a.ours.paidIn)}</Derived></Tile>
                <Tile label="Taken out" sub="to the As Of date"><Derived name="Taken out" how={() => oursHow(a, 'distributed')}>{fmtUsd(a.ours.distributed)}</Derived></Tile>
                <Tile label="Planned calls"><Derived name="Planned calls" how={() => oursHow(a, 'projectedCalls')}>{fmtUsd(a.ours.projectedCalls)}</Derived></Tile>
                <Tile label="Planned back" sub={a.ours.residual ? `plus ${fmtUsd(a.ours.residual)} left at the mark` : undefined}><Derived name="Planned distributions" how={() => oursHow(a, 'projectedDistributions')}>{fmtUsd(a.ours.projectedDistributions)}</Derived></Tile>
                <Tile label="Next flow" sub={next ? `${next.label}, ${fmtDay(next.date)}` : 'none planned'}>{next ? <Derived name="Next flow" how={() => oursHow(a, next.amount < 0 ? 'projectedCalls' : 'projectedDistributions')}>{fmtUsd(next.amount)}</Derived> : <span className="x-nil">—</span>}</Tile>
                <Tile label="Projected IRR" sub={`MOIC ${fmtX(a.ours.moicProjected)}`}><DerivedOr name="Projected IRR" value={a.ours.irrProjected} shown={fmtRate(a.ours.irrProjected)} how={() => oursHow(a, 'irrProjected')} /></Tile>
              </Tiles>
              <BarChart label="Our equity flows by year" labels={a.byYear.map((y) => `${y.year}${y.projected ? '*' : ''}`)}
                series={[{ name: 'Put in', color: 4, values: a.byYear.map((y) => -y.paidIn) }, { name: 'Taken out', color: 3, values: a.byYear.map((y) => y.distributed) }]} fmt={fmtUsd} />
              <p className="x-note">* projected. Right-click a year&apos;s figure in the plan below or a fund&apos;s flows for how each is worked out. {a.byYear.map((y) => <span key={y.year}> <Derived name={`Net ${y.year}`} how={() => yearHow(a, y.year)}>{y.year} {fmtUsd(y.net)}</Derived></span>)}</p>
            </Section>
            <Section title="By fund and vehicle" aside="open a fund for each flow, made and planned">
              <host.Grid<FlowGridRow, FlowGridRow[]> rows={fundRows} columns={fundCols} rowId={(r) => r.key} parentId={(r) => r.parent} collapseChildren totals={(x) => [...x]} totalLabel={() => 'Our funds'} height={gridHeight(a.funds.length + 1, 48)} rowHeight={48} emptyMessage="None of our funds holds the company." />
            </Section>
            <Section title="The plan" aside="infusions, bridge draws and takeouts, recaps and realizations after the As Of date">
              <host.Grid<PeEvent> rows={a.events} columns={eventCols} rowId={(e) => e.lineId} height={gridHeight(a.events.length, 48)} rowHeight={48} emptyMessage="No plan lines on file after the As Of date: add PE plan line records linked to the company." />
            </Section>
          </>
        );
      }}
    </Run>
  );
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

export function ExitTab({ pe, loading, error, onRun }: { pe: PeInvestment | null; loading: boolean; error: string | null; onRun: (inputs: Partial<PeInputs> | null) => void }) {
  const host = useSurfaceHost();
  const sensCols = useMemo<SurfaceGridColumn<NonNullable<PeInvestment['exit']>['sensitivity'][number]>[]>(() => {
    if (!pe?.ok) return [];
    const a = pe;
    return [
      { id: 'multiple', header: 'Exit multiple', kind: 'number', value: (s) => s.multiple, minWidth: 120, cell: (s) => <Derived name={`Exit at ${fmtX(s.multiple)}`} how={() => sensitivityHow(a, s)} className={a.exit && Math.abs(s.multiple - (a.exit.multiple ?? 0)) < 1e-9 ? 'x-strong' : undefined}>{fmtX(s.multiple)}</Derived> },
      { id: 'ev', header: 'Enterprise value', kind: 'number', value: (s) => s.enterpriseValue, minWidth: 150, cell: (s) => <Derived name={`Enterprise value at ${fmtX(s.multiple)}`} how={() => sensitivityHow(a, s)}>{fmtMoney(s.enterpriseValue)}</Derived> },
      { id: 'us', header: 'To our funds at exit', kind: 'number', value: (s) => s.toUs, minWidth: 160, cell: (s) => <Derived name={`To our funds at ${fmtX(s.multiple)}`} how={() => sensitivityHow(a, s)}>{fmtMoney(s.toUs)}</Derived> },
      { id: 'moic', header: 'MOIC, all flows', kind: 'number', value: (s) => s.moic, minWidth: 130, cell: (s) => <DerivedOr name={`MOIC at ${fmtX(s.multiple)}`} value={s.moic} shown={fmtX(s.moic)} how={() => sensitivityHow(a, s)} /> },
    ];
  }, [pe]);
  const holderCols = useMemo<SurfaceGridColumn<PeWaterfall['byHolder'][number]>[]>(() => {
    if (!pe?.ok || !pe.exit?.waterfall) return [];
    const a = pe;
    const w = pe.exit.waterfall;
    return [
      { id: 'holder', header: 'Holder', value: (h) => h.name, flex: 2, minWidth: 240, cell: (h) => <span className="x-namebox"><span className={h.ours ? 'x-ours' : undefined}>{h.ours && h.fundId ? <RecordLink path={recordPath.fund(h.fundId)}>{h.name}</RecordLink> : h.name}</span><small>{h.kindLabel}</small></span> },
      { id: 'amount', header: 'Paid at exit', kind: 'number', value: (h) => h.amount, minWidth: 140, cell: (h) => <Derived name={`Paid at exit, ${h.name}`} how={() => waterfallHow(a, w, 'Waterfall at the exit')}>{fmtMoney(h.amount)}</Derived> },
      { id: 'share', header: 'Share of proceeds', kind: 'number', value: (h) => h.amount / (w.enterpriseValue + w.cash), minWidth: 130, cell: (h) => <Derived name={`Share of proceeds, ${h.name}`} how={() => waterfallHow(a, w, 'Waterfall at the exit')}>{fmtPct((h.amount / (w.enterpriseValue + w.cash)) * 100, 1)}</Derived> },
    ];
  }, [pe]);
  return (
    <Run pe={pe} error={error} onRun={onRun}>
      {(a) => {
        const x = a.exit;
        return (
          <>
            <Flags flags={flagsOf(a, 'exit')} title="Exit" />
            <ExitBar pe={a} loading={loading} onRun={onRun} />
            {!x ? <p className="x-note">The plan has no exit after the As Of date: add a PE plan line of kind Exit linked to the company. What is left is valued at the mark on Equity cashflows.</p> : (
              <>
                <Section title="At the exit" aside={`${fmtDay(x.date)}${x.evFrom === 'PAGE' ? ' · inputs typed on this page' : ''}; who is paid, ours first`}>
                  <Tiles>
                    <Tile label="Enterprise value" sub={x.multiple != null ? `${fmtX(x.multiple)} ${fmtUsd(x.ebitda)} EBITDA` : undefined}><DerivedOr name="Exit enterprise value" value={x.enterpriseValue} shown={fmtUsd(x.enterpriseValue)} how={() => eventHow(a, x)} /></Tile>
                    <Tile label="To our funds"><Derived name="Exit proceeds to our funds" how={() => eventHow(a, x)}>{fmtUsd(x.toUs)}</Derived></Tile>
                    <Tile label="To everyone else"><Derived name="Exit proceeds to everyone else" how={() => eventHow(a, x)}>{fmtUsd(x.toOthers)}</Derived></Tile>
                  </Tiles>
                  {x.waterfall && <host.Grid rows={x.waterfall.byHolder} columns={holderCols} rowId={(h) => `${h.kind}:${h.name}`} height={gridHeight(x.waterfall.byHolder.length, 48)} rowHeight={48} />}
                </Section>
                {x.waterfall && <WaterfallSection pe={a} w={x.waterfall} title="Waterfall at the exit" aside="incentive units vest fully; most senior first" />}
                <Section title="Exit multiple sensitivity" aside="the whole plan run again at each multiple">
                  <host.Grid rows={x.sensitivity} columns={sensCols} rowId={(s) => String(s.multiple)} height={gridHeight(x.sensitivity.length, 40)} />
                </Section>
              </>
            )}
          </>
        );
      }}
    </Run>
  );
}
