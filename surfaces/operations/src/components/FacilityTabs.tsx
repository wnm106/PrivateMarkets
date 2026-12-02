'use client';

import { useMemo } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import type { OpsFacility, OpsTest } from '../lib/data';
import {
  borrowingBaseView, certificatesView, concentrationView, covenantView, drawsView, eligibilityView, facilityView,
  type Ctx, type EligibilityRow, type LimitRow,
} from '../lib/view';
import { fmtCount, fmtDay, fmtPct, fmtTest, fmtUsd, fmtX, label } from '../lib/format';
import { recordHref } from '../lib/routes';
import { Bound, BoundOr, Derived, Facts, Money, Nil, Section, Status, Table, bind, sumHow, type Derivation } from './common';

const F = (f: OpsFacility, code: string, name: string) => bind(f.id, 'CREDIT_FACILITY', code, name, f.name);

/** How a test's figure is worked out: its terms, as the compliance engine scored them. */
function testHow(t: OpsTest): Derivation {
  return {
    title: t.ruleName + (t.group ? `: ${t.group}` : ''),
    value: fmtTest(t.computed, t.unit, t.valueFormat),
    formula: `${t.description} Scored by the compliance engine (${t.ruleCode}) at the As Of date.`,
    rows: [
      ...t.terms.map((term) => ({ label: `${term.side === 'denominator' ? 'Over: ' : ''}${term.label}`, value: `${term.sign < 0 ? '−' : ''}${fmtTest(term.value, t.unit === 'COUNT' ? 'COUNT' : 'CURRENCY', t.valueFormat === 'BPS' || t.valueFormat === 'YEARS' ? t.valueFormat : null)}` })),
      ...(t.terms.length ? [] : [{ label: 'Numerator', value: fmtUsd(t.numerator) }, { label: 'Denominator', value: fmtUsd(t.denominator) }]),
      { label: `Limit (${t.direction === 'MIN' ? 'at least' : 'at most'})`, value: fmtTest(t.hard, t.unit, t.valueFormat) },
      ...(t.soft != null ? [{ label: 'Watch', value: fmtTest(t.soft, t.unit, t.valueFormat) }] : []),
    ],
  };
}

function TestValue({ t }: { t: OpsTest }) {
  return <Derived name={t.ruleName} how={() => testHow(t)} className={t.status === 'HARD_BREACH' ? 'x-dn' : undefined}>{fmtTest(t.computed, t.unit, t.valueFormat)}</Derived>;
}

function NotScored({ ctx, facility, scoring, onScore }: { ctx: Ctx; facility: OpsFacility; scoring: boolean; onScore: () => void }) {
  return (
    <div className="x-empty">
      <p>The facility&rsquo;s rules have not been scored at {fmtDay(ctx.asOf)}.</p>
      <button className="btn btn-sm" disabled={scoring} onClick={onScore}>{scoring ? 'Scoring…' : 'Score now'}</button>
      <p className="x-note">{facility.name} is scored by the compliance engine on {ctx.book.facilityRules.length} rules.</p>
    </div>
  );
}

// ---------- Borrowing base ----------

export function BorrowingBaseTab({ ctx, facility, scoring, onScore }: { ctx: Ctx; facility: OpsFacility; scoring: boolean; onScore: () => void }) {
  const v = useMemo(() => facilityView(ctx, facility), [ctx, facility]);
  const bb = useMemo(() => borrowingBaseView(ctx, facility), [ctx, facility]);
  if (v.unscored || (!bb && facility.type === 'ASSET_BASED')) return <NotScored ctx={ctx} facility={facility} scoring={scoring} onScore={onScore} />;
  if (!bb) {
    return (
      <>
        <Facts items={[
          { label: 'Commitment', value: <Money target={F(facility, 'FACILITY_COMMITMENT', 'Facility Commitment')} value={facility.commitment} /> },
          { label: 'Drawn', value: <Money target={F(facility, 'FACILITY_DRAWN', 'Drawn')} value={facility.drawn} /> },
          { label: 'Reported borrowing base', value: <Money target={F(facility, 'FACILITY_BORROWING_BASE', 'Reported Borrowing Base')} value={facility.reportedBorrowingBase} /> },
          { label: 'Available', value: <Derived name="Available" how={() => ({ title: 'Available', value: fmtUsd(v.availability), formula: 'min(commitment, reported borrowing base) − drawn.' })}>{fmtUsd(v.availability)}</Derived> },
        ]} />
        <p className="x-note">A {label(facility.type).toLowerCase()} is not tested on pledged collateral, so its borrowing base is the lender&rsquo;s reported figure.</p>
      </>
    );
  }
  const t = bb.test;
  const term = (side: string, i: number) => t.terms.filter((x) => x.side === side)[i];
  const lines: Array<[string, number, string, number | null]> = [
    ['Eligible collateral', bb.eligible, 'Assigned value of the pledged loans the engine counts as eligible.', null],
    ...bb.excess.map((e): [string, number, string, number | null] => [`Less ${e.label.toLowerCase()}`, -e.amount, 'Excess above the concentration limit, not advanced against.', null]),
    ['Net eligible collateral', bb.netEligible, 'Eligible collateral less excess concentrations.', null],
    ['Weighted advance rate', bb.weightedRate ?? 0, 'Each eligible loan’s applicable advance rate, weighted by its assigned value.', 1],
    ['Advance amount', bb.advanceAmount + bb.groupedDeduction, 'Net eligible collateral × the weighted advance rate.', null],
    ...(bb.groupedDeduction > 0 ? [['Less obligor and industry excess at the rate', -bb.groupedDeduction, 'Excess above the obligor and industry limits, at the weighted advance rate.', null] as [string, number, string, number | null]] : []),
    ['Plus principal collection cash', bb.principalCash, 'Cash in the principal collection account counts at 100%.', null],
    ['Less unfunded commitment reserve', -bb.reserve, 'Each pledged loan’s unfunded commitment × one less its advance rate.', null],
    ['Borrowing base', v.borrowingBase ?? 0, 'Advance amount plus principal cash less the reserve.', null],
    ['Less advances outstanding', -bb.drawn, 'The amount drawn.', null],
    ['Headroom', bb.headroom, 'Borrowing base less advances outstanding. Negative is a deficiency.', null],
  ];
  const reported = v.lastCertificate;
  return (
    <>
      <Facts items={[
        { label: 'Borrowing base', value: <Derived name="Borrowing base" how={() => ({ title: `${facility.name}: borrowing base`, value: fmtUsd(v.borrowingBase), formula: 'Net eligible collateral × weighted advance rate, plus principal collection cash, less the unfunded commitment reserve.', rows: lines.map(([l, n, , pct]) => ({ label: l, value: pct ? fmtPct(n, 2) : fmtUsd(n) })) })}>{fmtUsd(v.borrowingBase)}</Derived> },
        { label: 'Drawn', value: <Money target={F(facility, 'FACILITY_DRAWN', 'Drawn')} value={facility.drawn} /> },
        { label: 'Headroom', tone: bb.headroom < 0 ? 'dn' : null, value: <Derived name="Headroom" how={() => testHow(t)}>{fmtUsd(bb.headroom)}</Derived>, note: <Status code={bb.status} /> },
        { label: 'Available to draw', value: <Derived name="Available to draw" how={() => ({ title: 'Available to draw', value: fmtUsd(Math.max(0, v.availability)), formula: 'min(commitment, borrowing base) − drawn.', rows: [{ label: 'Commitment', value: fmtUsd(facility.commitment), bind: F(facility, 'FACILITY_COMMITMENT', 'Facility Commitment') }, { label: 'Borrowing base', value: fmtUsd(v.borrowingBase) }, { label: 'Drawn', value: fmtUsd(facility.drawn), bind: F(facility, 'FACILITY_DRAWN', 'Drawn') }] })}>{fmtUsd(Math.max(0, v.availability))}</Derived> },
        { label: 'Reported by lender', value: reported ? <Money target={bind(reported.id, 'BB_CERTIFICATE', 'BBCERT_BORROWING_BASE', 'Reported Borrowing Base', reported.name)} value={reported.borrowingBase} /> : <Money target={F(facility, 'FACILITY_BORROWING_BASE', 'Reported Borrowing Base')} value={facility.reportedBorrowingBase} />, note: reported ? `for ${fmtDay(reported.periodEnd)}` : undefined },
      ]} />
      <Section title="How the borrowing base is built" aside={<span>Scored {fmtDay(t.evaluatedAt)}</span>}>
        <Table head={['Line', 'Amount']} numeric={[1]} empty="No terms."
          rows={lines.map(([l, n, why, pct], i) => [
            <span key="l" className={['Net eligible collateral', 'Borrowing base', 'Headroom', 'Advance amount'].includes(l) ? 'x-strong' : undefined}>{l}</span>,
            i === 0 && term('denominator', 0) ? <Derived key="v" name={l} how={() => ({ ...sumHow(l, n, why, eligibleRows(ctx, facility, t)), title: l })}>{fmtUsd(n)}</Derived>
              : <Derived key="v" name={l} className={n < 0 && l === 'Headroom' ? 'x-dn' : undefined} how={() => ({ title: l, value: pct ? fmtPct(n, 2) : fmtUsd(n), formula: why })}>{pct ? fmtPct(n, 2) : fmtUsd(n)}</Derived>,
          ])} />
      </Section>
    </>
  );
}

function eligibleRows(ctx: Ctx, facility: OpsFacility, t: OpsTest) {
  const ids = new Set((t.lines ?? []).filter((l) => l.side === 'DENOMINATOR' && l.order === 1).map((l) => l.entityId));
  return ctx.book.positions.filter((p) => p.facilityId === facility.id && ids.has(p.id)).map((p) => ({ label: p.name, amount: p.assignedValue, bind: bind(p.id, 'POSITION', 'POSITION_ASSIGNED_VALUE', 'Assigned Value', p.name) }));
}

// ---------- Eligibility ----------

export function EligibilityTab({ ctx, facility, scoring, onScore }: { ctx: Ctx; facility: OpsFacility; scoring: boolean; onScore: () => void }) {
  const host = useSurfaceHost();
  const v = useMemo(() => eligibilityView(ctx, facility), [ctx, facility]);
  if (!v.scored && facility.type === 'ASSET_BASED') return <NotScored ctx={ctx} facility={facility} scoring={scoring} onScore={onScore} />;
  const P = (r: EligibilityRow, code: string, name: string) => bind(r.position.id, 'POSITION', code, name, r.position.name);
  const columns: SurfaceGridColumn<EligibilityRow>[] = [
    { id: 'loan', header: 'Loan', value: (r) => r.position.name, minWidth: 220, flex: 2, cell: (r) => <span className="x-name"><a className="x-rec" href={host.href(recordHref('POSITION', r.position.id))}>{r.position.name}</a><small>{label(r.position.loanType)}{r.position.recurring ? ' · recurring revenue' : ''}</small></span> },
    { id: 'eligible', header: 'Eligible', value: (r) => (r.eligible ? 'Yes' : 'No'), minWidth: 120, cell: (r) => (
      <Derived name={`Eligibility of ${r.position.name}`} how={() => ({ title: r.position.name, value: r.eligible ? 'Eligible' : 'Not eligible', formula: r.eligible ? 'The compliance engine counted this loan in eligible collateral (FAC_BORROWING_BASE, first line).' : `The compliance engine left this loan out of eligible collateral.${r.outside.length ? ' Outside the facility’s stated limits: ' + r.outside.join('; ') + '.' : ' Its rule also tests loan type, DIP and approved countries.'}` })}>
        <span className={`da-st ${r.eligible ? 'ok' : 'breach'}`}>{r.eligible ? 'Eligible' : 'Not eligible'}</span>
      </Derived>
    ) },
    { id: 'why', header: 'Outside the limits', value: (r) => r.outside.join('; '), minWidth: 200, flex: 1.5, cell: (r) => (r.outside.length ? <span className="x-dn">{r.outside.join('; ')}</span> : <Nil why="Inside every stated limit" />) },
    { id: 'assigned', header: 'Assigned value', kind: 'number', value: (r) => r.position.assignedValue, cell: (r) => <Money target={P(r, 'POSITION_ASSIGNED_VALUE', 'Assigned Value')} value={r.position.assignedValue} /> },
    { id: 'rate', header: 'Advance rate', kind: 'number', value: (r) => r.position.advanceRate, cell: (r) => (
      <span className={r.aboveSchedule ? 'x-dn' : undefined}><BoundOr target={P(r, 'POSITION_ADVANCE_RATE', 'Applicable Advance Rate')} value={r.position.advanceRate} shown={fmtPct(r.position.advanceRate, 0)} />{r.aboveSchedule ? ' · above schedule' : ''}</span>
    ) },
    { id: 'ebitda', header: 'EBITDA', kind: 'number', value: (r) => r.position.ebitda, cell: (r) => <Money target={P(r, 'COLLATERAL_EBITDA', 'Obligor EBITDA (Facility)')} value={r.position.ebitda} /> },
    { id: 'senior', header: 'First lien lev.', kind: 'number', value: (r) => r.position.seniorLeverage, cell: (r) => <BoundOr target={P(r, 'COLLATERAL_SENIOR_LEVERAGE', 'First Lien Leverage (Facility)')} value={r.position.seniorLeverage} shown={fmtX(r.position.seniorLeverage, 1)} /> },
    { id: 'total', header: 'Total lev.', kind: 'number', value: (r) => r.position.totalLeverage, cell: (r) => <BoundOr target={P(r, 'COLLATERAL_TOTAL_LEVERAGE', 'Total Leverage (Facility)')} value={r.position.totalLeverage} shown={fmtX(r.position.totalLeverage, 1)} /> },
  ];
  return (
    <>
      <Facts items={[
        { label: 'Eligible', value: <Derived name="Eligible collateral" how={() => sumHow('Eligible collateral', v.eligibleValue, 'Assigned value of the loans the engine counted as eligible.', v.rows.filter((r) => r.eligible).map((r) => ({ label: r.position.name, amount: r.position.assignedValue, bind: P(r, 'POSITION_ASSIGNED_VALUE', 'Assigned Value') })))}>{fmtUsd(v.eligibleValue)}</Derived>, note: `${fmtCount(v.eligibleCount)} loans` },
        { label: 'Not eligible', tone: v.ineligibleCount ? 'dn' : null, value: <Derived name="Ineligible collateral" how={() => sumHow('Not eligible', v.ineligibleValue, 'Assigned value of pledged loans the engine left out.', v.rows.filter((r) => r.eligible === false).map((r) => ({ label: r.position.name, sub: r.outside.join('; '), amount: r.position.assignedValue, bind: P(r, 'POSITION_ASSIGNED_VALUE', 'Assigned Value') })))}>{fmtUsd(v.ineligibleValue)}</Derived>, note: `${fmtCount(v.ineligibleCount)} loans` },
        { label: 'Advanced above schedule', tone: v.aboveSchedule ? 'dn' : null, value: <Derived name="Advanced above schedule" how={() => ({ title: 'Advanced above the schedule', value: fmtCount(v.aboveSchedule), formula: 'Eligible loans whose applicable advance rate is above the facility’s schedule for their class (FAC_ADVANCE_RATE_SCHEDULE).', rows: v.rows.filter((r) => r.aboveSchedule).map((r) => ({ label: r.position.name, value: fmtPct(r.position.advanceRate, 0), bind: P(r, 'POSITION_ADVANCE_RATE', 'Applicable Advance Rate') })) })}>{fmtCount(v.aboveSchedule)}</Derived> },
        { label: 'Stated limits', value: <span>EBITDA ≥ <Money target={F(facility, 'FACILITY_MIN_OBLIGOR_EBITDA', 'Minimum Obligor EBITDA')} value={facility.minEbitda} /></span>, note: <>First lien ≤ <BoundOr target={F(facility, 'FACILITY_MAX_SENIOR_LEVERAGE', 'Maximum First Lien Leverage')} value={facility.maxSeniorLeverage} shown={fmtX(facility.maxSeniorLeverage, 1)} />, total ≤ <BoundOr target={F(facility, 'FACILITY_MAX_TOTAL_LEVERAGE', 'Maximum Total Leverage')} value={facility.maxTotalLeverage} shown={fmtX(facility.maxTotalLeverage, 1)} /></> },
      ]} />
      <host.Grid<EligibilityRow>
        rows={v.rows}
        columns={columns}
        rowId={(r) => r.position.id}
        search={{ placeholder: 'Search pledged loans', noun: ['loan', 'loans'] }}
        rowHeight={48}
        height="calc(100vh - 360px)"
        emptyMessage="No loan is pledged to this facility."
      />
    </>
  );
}

// ---------- Concentration limits ----------

function LimitTable({ rows, empty }: { rows: LimitRow[]; empty: string }) {
  return (
    <Table head={['Limit', 'Share', 'Limit', 'Excess', 'Status']} numeric={[1, 2, 3]} empty={empty}
      rows={rows.map((r) => [
        r.label,
        <TestValue key="s" t={r.test} />,
        <Derived key="l" name={`${r.label} limit`} how={() => testHow(r.test)}>{fmtPct(r.limitPct, 1)}</Derived>,
        r.excess > 0.5 ? <Derived key="e" name={`${r.label} excess`} className="x-dn" how={() => ({ title: `${r.label}: excess`, value: fmtUsd(r.excess), formula: 'The amount above the limit: numerator − limit × eligible collateral.', rows: [{ label: 'Amount', value: fmtUsd(r.test.numerator) }, { label: 'Eligible collateral', value: fmtUsd(r.test.denominator) }, { label: 'Limit', value: fmtPct(r.limitPct, 1) }] })}>{fmtUsd(r.excess)}</Derived> : <Nil why="Inside the limit" />,
        <Status key="st" code={r.status} />,
      ])} />
  );
}

export function ConcentrationTab({ ctx, facility, scoring, onScore }: { ctx: Ctx; facility: OpsFacility; scoring: boolean; onScore: () => void }) {
  const v = useMemo(() => concentrationView(ctx, facility, industryLabel), [ctx, facility]);
  if (facilityView(ctx, facility).unscored) return <NotScored ctx={ctx} facility={facility} scoring={scoring} onScore={onScore} />;
  const all = [...v.buckets, ...v.obligors, ...v.industries];
  return (
    <>
      <Facts items={[
        { label: 'Excess', tone: v.excess > 0.5 ? 'dn' : null, value: <Derived name="Concentration excess" how={() => sumHow('Concentration excess', v.excess, 'Collateral above each concentration limit.', all.filter((r) => r.excess > 0.5).map((r) => ({ label: r.label, amount: r.excess })))}>{fmtUsd(v.excess)}</Derived> },
        { label: 'In breach', tone: v.breaches ? 'dn' : null, value: <Derived name="Limits in breach" how={() => ({ title: 'Limits in breach', value: fmtCount(v.breaches), formula: 'Limits whose share is above the limit.', rows: all.filter((r) => r.status === 'HARD_BREACH').map((r) => ({ label: r.label, value: fmtPct(r.sharePct, 2) })) })}>{fmtCount(v.breaches)}</Derived> },
        { label: 'On watch', value: <Derived name="Limits on watch" how={() => ({ title: 'Limits on watch', value: fmtCount(v.watches), formula: 'Limits whose share is above nine tenths of the limit.', rows: all.filter((r) => r.status === 'SOFT_BREACH').map((r) => ({ label: r.label, value: fmtPct(r.sharePct, 2) })) })}>{fmtCount(v.watches)}</Derived> },
      ]} />
      <Section title="Collateral type limits"><LimitTable rows={v.buckets} empty="No collateral type limits scored." /></Section>
      <Section title="Largest obligors"><LimitTable rows={v.obligors.slice(0, 8)} empty="No obligor limits scored." /></Section>
      <Section title="Largest industries"><LimitTable rows={v.industries.slice(0, 6)} empty="No industry limits scored." /></Section>
    </>
  );
}

const industryLabel = (code: string | null) => (code ? code.replace(/_/g, ' ').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : '—');

// ---------- Covenants ----------

export function CovenantsTab({ ctx, facility, scoring, onScore }: { ctx: Ctx; facility: OpsFacility; scoring: boolean; onScore: () => void }) {
  const v = useMemo(() => covenantView(ctx, facility), [ctx, facility]);
  if (facilityView(ctx, facility).unscored) return <NotScored ctx={ctx} facility={facility} scoring={scoring} onScore={onScore} />;
  const rows = (list: OpsTest[]) => list.map((t) => [
    t.ruleName, <TestValue key="v" t={t} />,
    <Derived key="l" name={`${t.ruleName} limit`} how={() => testHow(t)}>{t.direction === 'MIN' ? 'at least ' : 'at most '}{fmtTest(t.hard, t.unit, t.valueFormat)}</Derived>,
    <Status key="s" code={t.status} />,
  ]);
  return (
    <>
      <Facts items={[
        { label: 'In breach', tone: v.breaches ? 'dn' : null, value: <Derived name="Covenants in breach" how={() => ({ title: 'Tests in breach', value: fmtCount(v.breaches), formula: 'Covenants, pool tests and the rate schedule test in breach.', rows: [...v.covenants, ...v.pool, ...(v.schedule ? [v.schedule] : [])].filter((t) => t.status === 'HARD_BREACH').map((t) => ({ label: t.ruleName, value: fmtTest(t.computed, t.unit, t.valueFormat) })) })}>{fmtCount(v.breaches)}</Derived> },
        { label: 'On watch', value: <Derived name="Covenants on watch" how={() => ({ title: 'Tests on watch', value: fmtCount(v.watches), formula: 'Tests past their watch level but inside the limit.' })}>{fmtCount(v.watches)}</Derived> },
        { label: 'Loans above the rate schedule', tone: (v.schedule?.computed ?? 0) > 0 ? 'dn' : null, value: v.schedule ? <TestValue t={v.schedule} /> : <Nil why="Not scored" /> },
      ]} />
      <Section title="Covenants"><Table head={['Test', 'Value', 'Limit', 'Status']} numeric={[1]} empty="No covenants scored." rows={rows(v.covenants)} /></Section>
      <Section title="Pool tests"><Table head={['Test', 'Value', 'Limit', 'Status']} numeric={[1]} empty="No pool tests scored." rows={rows(v.pool)} /></Section>
    </>
  );
}

// ---------- Draws and repayments ----------

export function DrawsTab({ ctx, facility }: { ctx: Ctx; facility: OpsFacility }) {
  const host = useSurfaceHost();
  const v = useMemo(() => drawsView(ctx, facility), [ctx, facility]);
  const M = (id: string, code: string, name: string) => bind(id, 'FACILITY_DRAW', code, name);
  return (
    <>
      <Facts items={[
        { label: 'Drawn', value: <Money target={F(facility, 'FACILITY_DRAWN', 'Drawn')} value={facility.drawn} />, note: <>of <Money target={F(facility, 'FACILITY_COMMITMENT', 'Facility Commitment')} value={facility.commitment} /></> },
        { label: 'Use', value: <Derived name="Use" how={() => ({ title: 'Use', value: fmtPct(v.facility.utilisationPct), formula: 'Drawn over commitment.' })}>{fmtPct(v.facility.utilisationPct)}</Derived>, note: facility.minUtilizationPct != null ? <>minimum <BoundOr target={F(facility, 'FACILITY_MIN_UTILIZATION_PCT', 'Minimum Use')} value={facility.minUtilizationPct} shown={fmtPct(facility.minUtilizationPct, 0)} /></> : undefined },
        { label: 'Unused fee a year', value: v.facility.unusedFeeAnnual == null ? <Nil why="No unused fee" /> : <Derived name="Unused fee" how={() => ({ title: 'Unused fee a year', value: fmtUsd(v.facility.unusedFeeAnnual), formula: 'Undrawn commitment × the unused fee; the lower fee applies above the use step.', rows: [{ label: 'Undrawn', value: fmtUsd(facility.commitment - facility.drawn) }, { label: 'Unused fee', value: `${facility.unusedFeeBps ?? '—'} bps`, bind: F(facility, 'FACILITY_UNUSED_FEE_BPS', 'Unused Fee (bps)') }, { label: 'Above the step', value: `${facility.unusedFeeStepBps ?? '—'} bps over ${fmtPct(facility.unusedFeeStepPct, 0)}`, bind: F(facility, 'FACILITY_UNUSED_FEE_STEP_BPS', 'Unused Fee Above Step (bps)') }] })}>{fmtUsd(v.facility.unusedFeeAnnual)}</Derived> },
        { label: 'Below minimum use', tone: v.facility.minUseShortfall > 0 ? 'dn' : null, value: <Derived name="Below minimum use" how={() => ({ title: 'Below minimum use', value: fmtUsd(v.facility.minUseShortfall), formula: 'Minimum use × commitment − drawn, after the ramp-up; paid for whether drawn or not.' })}>{fmtUsd(v.facility.minUseShortfall)}</Derived> },
        { label: 'Pricing', value: facility.spreadBps != null ? <Bound target={F(facility, 'FACILITY_SPREAD_BPS', 'Spread (bps)')!} value={`${facility.spreadBps}`}>{facility.benchmark || 'Benchmark'} + {facility.spreadBps} bps</Bound> : <Nil />, note: facility.reinvestmentEnd ? <>reinvestment to <BoundOr target={F(facility, 'FACILITY_REINVESTMENT_END', 'Reinvestment Period End')} value={facility.reinvestmentEnd} shown={fmtDay(facility.reinvestmentEnd)} /></> : undefined },
      ]} />
      <Table head={['Value date', 'Movement', 'Kind', 'Amount', 'Status']} numeric={[3]} empty="No draws or repayments recorded."
        rows={v.moves.map((m) => [
          <BoundOr key="d" target={M(m.id, 'FACDRAW_DATE', 'Value Date')} value={m.date} shown={fmtDay(m.date)} />,
          <span key="n" className="x-name"><a className="x-rec" href={host.href(recordHref('FACILITY_DRAW', m.id))}>{m.name}</a>{m.purpose && <small>{m.purpose}</small>}</span>,
          <BoundOr key="k" target={M(m.id, 'FACDRAW_KIND', 'Kind')} value={m.kind} shown={label(m.kind)} />,
          <Money key="a" target={M(m.id, 'FACDRAW_AMOUNT', 'Amount')} value={m.kind === 'DRAW' ? m.amount : -m.amount} />,
          <Status key="s" code={m.status} target={M(m.id, 'FACDRAW_STATUS', 'Status')} />,
        ])} />
    </>
  );
}

// ---------- Certificates ----------

export function CertificatesTab({ ctx, facility }: { ctx: Ctx; facility: OpsFacility }) {
  const host = useSurfaceHost();
  const v = useMemo(() => certificatesView(ctx, facility), [ctx, facility]);
  const C = (id: string, code: string, name: string) => bind(id, 'BB_CERTIFICATE', code, name);
  return (
    <>
      <Facts items={[
        { label: 'Next report due', tone: v.next?.overdue ? 'dn' : null, value: v.next ? <BoundOr target={C(v.next.certificate.id, 'BBCERT_DUE_DATE', 'Due Date')} value={v.next.certificate.due} shown={fmtDay(v.next.certificate.due)} /> : <Nil why="No report due" />, note: v.next?.daysToDue != null ? (v.next.daysToDue < 0 ? `${-v.next.daysToDue} days overdue` : `in ${v.next.daysToDue} days`) : undefined },
        { label: 'Overdue', tone: v.overdue ? 'dn' : null, value: <Derived name="Overdue reports" how={() => ({ title: 'Overdue reports', value: fmtCount(v.overdue), formula: 'Reports still due after their due date.' })}>{fmtCount(v.overdue)}</Derived> },
        { label: 'Latest reported', value: v.reportedLatest == null ? <Nil /> : <Derived name="Latest reported borrowing base" how={() => ({ title: 'Latest reported borrowing base', value: fmtUsd(v.reportedLatest), formula: 'The borrowing base on the latest report sent to the lender.' })}>{fmtUsd(v.reportedLatest)}</Derived> },
        { label: 'Ours at the As Of date', value: v.ours == null ? <Nil why="Not scored" /> : <Derived name="Our borrowing base" how={() => ({ title: 'Our borrowing base', value: fmtUsd(v.ours), formula: 'From the compliance engine at the As Of date (see Borrowing base).' })}>{fmtUsd(v.ours)}</Derived>, note: v.difference != null ? `${v.difference >= 0 ? '+' : ''}${fmtUsd(v.difference)} vs reported` : undefined },
      ]} />
      <Table head={['Report', 'Period end', 'Due', 'Submitted', 'Status', 'Borrowing base', 'Drawn', 'Collateral value']} numeric={[5, 6, 7]} empty="No borrowing base reports recorded."
        rows={v.rows.map((r) => [
          <a key="n" className="x-rec" href={host.href(recordHref('BB_CERTIFICATE', r.certificate.id))}>{r.certificate.name}</a>,
          <BoundOr key="p" target={C(r.certificate.id, 'BBCERT_PERIOD_END', 'Period End')} value={r.certificate.periodEnd} shown={fmtDay(r.certificate.periodEnd)} />,
          <span key="d" className={r.overdue ? 'x-dn' : undefined}><BoundOr target={C(r.certificate.id, 'BBCERT_DUE_DATE', 'Due Date')} value={r.certificate.due} shown={fmtDay(r.certificate.due)} /></span>,
          <BoundOr key="s" target={C(r.certificate.id, 'BBCERT_SUBMITTED_DATE', 'Submitted')} value={r.certificate.submitted} shown={fmtDay(r.certificate.submitted)} />,
          <Status key="st" code={r.overdue ? 'DISPUTED' : r.certificate.status} text={r.overdue ? 'Overdue' : undefined} target={C(r.certificate.id, 'BBCERT_STATUS', 'Status')} />,
          <Money key="b" target={C(r.certificate.id, 'BBCERT_BORROWING_BASE', 'Reported Borrowing Base')} value={r.certificate.borrowingBase} />,
          <Money key="dr" target={C(r.certificate.id, 'BBCERT_DRAWN', 'Reported Drawn')} value={r.certificate.drawn} />,
          <Money key="c" target={C(r.certificate.id, 'BBCERT_COLLATERAL_VALUE', 'Reported Collateral Value')} value={r.certificate.collateralValue} />,
        ])} />
    </>
  );
}
