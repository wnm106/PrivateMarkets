'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ChartFrame, labelStride } from '@tapestrai/ui';
import {
  addDays, calendarView, commitmentsView, expectedEquityView, EXPECTED_TYPES, forecastView, LADDER_GRAINS, ladderView, weekStart, type ExpectedRow, type LadderGrain, type LadderRow,
  type Bucket, type CalEvent, type CalStep, type CommitmentMonth, type Ctx, type FlowLine, type Scope,
} from '../lib/view';
import { fmtCount, fmtDay, fmtShortDay, fmtUsd, fmtX } from '../lib/format';
import { TAB_INFO, type TabKey } from '../lib/tab-info';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { recordHref } from '../lib/routes';
import { bind, Bound, Derived, Facts, gridHeight, Money, Nil, Section, Spinner, useShowDerivation, type Derivation } from './common';
import { addExpectedFlow } from '../lib/ops-writes';
import { TransferForm } from './TransferForm';
import { amountAttr } from './HubTabs';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthName = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
const dayName = (day: string) => WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];

/** A bucket's column heading: the day, the week's first day, or the month. */
function bucketHead(b: Bucket): { top: string; sub: string } {
  if (b.size === 'day') return { top: dayName(b.start), sub: fmtShortDay(b.start) };
  if (b.size === 'week') return { top: 'Week of', sub: fmtShortDay(b.start) };
  return { top: b.start.slice(8) === '01' ? MONTHS[Number(b.start.slice(5, 7)) - 1] : `From ${fmtShortDay(b.start)}`, sub: b.start.slice(0, 4) };
}
const bucketName = (b: Bucket) => (b.size === 'day' ? fmtDay(b.start) : b.size === 'week' ? `Week of ${fmtDay(b.start)}` : b.start.slice(8) === '01' ? monthName(b.start) : `${fmtDay(b.start)} to ${fmtDay(b.end)}`);

const pct = (rate: number) => `${(rate * 100).toFixed(2)}%`;
/** A flow as a line of how a figure is worked out: a projected amount says what it accrued on, at what rate, for how long. */
const flowRow = (l: FlowLine & { date: string }) => ({
  label: l.label,
  sub: l.basis && l.basis.rate != null && l.basis.years != null
    ? `${fmtDay(l.date)}: ${fmtUsd(l.basis.balance)} at ${pct(l.basis.rate)} for ${l.basis.years.toFixed(3)} of a year`
    : l.basis ? `${fmtDay(l.date)}: ${fmtUsd(l.basis.balance)} repaid` : l.domain === 'CASH_FLOW' ? `${fmtDay(l.date)}: entered as expected on the position` : fmtDay(l.date),
  value: fmtUsd(l.amount),
  bind: l.recordId && l.domain ? bind(l.recordId, l.domain, ...(l.attr ?? amountAttr(l.domain))) : null,
});
/** The ladder's groups of rows, in order, each side headed. */
const SIDES: Array<{ side: 'in' | 'out'; title: string; total: string }> = [
  { side: 'in', title: 'Sources of cash', total: 'Total sources' },
  { side: 'out', title: 'Uses of cash', total: 'Total uses' },
];

// ---------- Cash ladder ----------

export function CashLadderTab({ ctx, scope, editable, onSaved }: { ctx: Ctx; scope: Scope; editable: boolean; onSaved: () => void }) {
  const [grain, setGrain] = useState<LadderGrain>('week');
  const v = useMemo(() => ladderView(ctx, scope, undefined, grain), [ctx, scope, grain]);
  const f = useMemo(() => forecastView(ctx, scope), [ctx, scope]);
  const [picked, setPicked] = useState<number | null>(null);
  const horizon = LADDER_GRAINS.find((g) => g.key === grain)!.horizon;
  const [drafting, setDrafting] = useState<null | { fromId: string | null; toId: string | null; kind: string | null; amount: number; date: string; reason: string; affiliationId: string | null }>(null);
  const rowOf = (kind: string) => v.rows.find((r) => r.kind === kind);
  const kindHow = (b: Bucket, kind: string): Derivation => ({
    title: `${rowOf(kind)?.label ?? kind}: ${bucketName(b)}`, value: fmtUsd(b.byKind[kind] ?? 0),
    formula: rowOf(kind)?.note ?? `Every ${kind.toLowerCase()} dated in this bucket.`,
    rows: b.flows.filter((l) => l.kind === kind).map(flowRow),
  });
  const closingHow = (b: Bucket): Derivation => ({
    title: `Closing free cash: ${bucketName(b)}`, value: fmtUsd(b.closing),
    formula: 'The bucket’s opening free cash plus its sources less its uses.',
    rows: [{ label: 'Opening', value: fmtUsd(b.opening) }, { label: 'Sources', value: fmtUsd(b.in) }, { label: 'Uses', value: fmtUsd(-b.out) }, { label: 'Closing', value: fmtUsd(b.closing) }],
  });
  const netHow = (b: Bucket): Derivation => ({
    title: `Net liquidity: ${bucketName(b)}`, value: fmtUsd(b.netLiquidity),
    formula: 'Closing free cash less the minimum buffer, plus facility availability and uncalled capital, less the reserve held for unfunded commitments.',
    rows: [
      { label: 'Closing free cash', value: fmtUsd(b.closing) }, { label: 'Minimum buffer', value: fmtUsd(-b.buffer) },
      { label: 'Subscription line availability', value: fmtUsd(b.subscriptionAvailability) }, { label: 'Asset-based facility availability', value: fmtUsd(b.assetAvailability) },
      { label: 'Uncalled capital', value: b.uncalled == null ? 'Not recorded' : fmtUsd(b.uncalled) }, { label: 'Unfunded reserve', value: fmtUsd(-b.reserve) },
    ],
  });
  const reserveHow = (b: Bucket | null): Derivation => ({
    title: b ? `Unfunded reserve: ${bucketName(b)}` : 'Unfunded reserve', value: fmtUsd(b ? b.reserve : v.reserve),
    formula: 'Each fund’s unfunded borrower commitments, less the delayed draws it funds to the end of the bucket, times its Unfunded Reserve. A fund with no Unfunded Reserve set adds nothing and is listed.',
    rows: v.unfundedByFund.map((r) => ({
      label: ctx.fundName(r.fundId), sub: r.reservePct == null ? 'Unfunded Reserve not set' : `${r.reservePct}% of ${fmtUsd(r.unfunded)} at the As Of date`,
      value: r.reservePct == null ? 'Not set' : fmtUsd(r.unfunded * r.reservePct / 100),
      bind: bind(r.fundId, 'FUND', 'FUND_UNFUNDED_RESERVE_PCT', 'Unfunded Reserve'),
    })),
  });
  const money = (n: number | null, name: string, how: () => Derivation, tone?: string) => (
    n == null ? <Nil why="Not recorded" /> : !n ? <span className="x-nil" title="Nothing in this bucket">—</span> : <Derived name={name} how={how} className={tone}>{fmtUsd(n)}</Derived>
  );
  const names = (ids: string[], of: (id: string) => string) => ids.map((id) => ({ label: of(id), value: 'Not set' }));
  /** What a row is missing, shown under its label: a count that opens the records it needs. */
  const gapOf = (kind: string): ReactNode => {
    const g = v.gaps;
    const flag = (count: number, text: string, how: () => Derivation) => (count ? <small className="x-lgap"><Derived name={text} how={how}>{count}</Derived> {text}</small> : null);
    if (kind === 'Interest income') return flag(g.skippedPositions.length, 'positions not projected', () => ({
      title: 'Positions the cashflow engine could not project', value: String(g.skippedPositions.length),
      formula: 'A position with par but no coupon or terms, past its maturity, or on non-accrual adds no interest, fees or principal. One repaid in full is not listed.',
      rows: g.skippedPositions.slice(0, 40).map((p) => ({ label: ctx.position.get(p.id)?.name ?? p.id, sub: p.reason, value: fmtUsd(p.par), bind: bind(p.id, 'POSITION', 'FUNDED_PAR_AMOUNT', 'Funded Par') })),
    }));
    if (kind === 'Equity dividends') return flag(g.equityNothingExpected.length, 'positions with nothing expected', () => ({
      title: 'Positions with no cash expected', value: String(g.equityNothingExpected.length),
      formula: 'A position with no coupon and no maturity has no schedule. With no expected flow entered on it and no dividend yield on its security, the ladder shows no cash for it. Enter an expected flow under Expected equity flows, below the ladder.',
      rows: g.equityNothingExpected.slice(0, 40).map((p) => ({ label: ctx.position.get(p.id)?.name ?? p.id, sub: 'Nothing entered, no dividend yield', value: fmtUsd(p.value), bind: bind(p.id, 'POSITION', 'MARKET_VALUE', 'Market Value') })),
    }));
    if (kind === 'Equity distributions') return flag(g.equityOverdue.length, 'expected flows overdue', () => ({
      title: 'Expected flows past their date', value: String(g.equityOverdue.length),
      formula: 'An expected flow dated before As Of and still marked Expected is late, or arrived and was not recorded. It is left out of the ladder until its date is moved or it is marked received.',
      rows: g.equityOverdue.slice(0, 40).map((p) => ({ label: ctx.position.get(p.positionId)?.name ?? p.positionId, sub: fmtDay(p.date), value: fmtUsd(p.amount), bind: bind(p.id, 'CASH_FLOW', 'AMOUNT', 'Amount') })),
    }));
    if (kind === 'Management fee') return flag(g.noFeeRate.length, 'funds with no fee rate', () => ({ title: 'Funds with no management fee rate', value: String(g.noFeeRate.length), formula: 'A fund with no parent charges the fee; with no Management Fee Rate on file, none is projected for it.', rows: names(g.noFeeRate, (id) => ctx.fundName(id)).map((r, i) => ({ ...r, bind: bind(g.noFeeRate[i], 'FUND', 'FUND_MGMT_FEE_RATE_PCT', 'Management Fee Rate') })) }));
    if (kind === 'Fund expenses') return flag(g.noExpenseRatio.length, 'funds with no expense ratio', () => ({ title: 'Funds with no expense ratio', value: String(g.noExpenseRatio.length), formula: 'With no Fund Expenses ratio on file, no expenses are projected for the fund.', rows: names(g.noExpenseRatio, (id) => ctx.fundName(id)).map((r, i) => ({ ...r, bind: bind(g.noExpenseRatio[i], 'FUND', 'FUND_EXPENSE_PCT', 'Fund Expenses') })) }));
    if (kind === 'Facility interest') return flag(g.noFacilitySpread.length, 'facilities with no spread', () => ({ title: 'Facilities with no spread', value: String(g.noFacilitySpread.length), formula: 'With no spread on file, the facility\u2019s interest is not projected.', rows: g.noFacilitySpread.map((id) => ({ label: ctx.facility.get(id)?.name ?? id, value: 'Not set', bind: bind(id, 'CREDIT_FACILITY', 'FACILITY_SPREAD_BPS', 'Spread (bps)') })) }));
    return null;
  };
  type Line = { key: string; label: ReactNode; cls?: string; cell: (b: Bucket) => ReactNode };
  const head = (key: string, label: string, cls: string): Line => ({ key, label, cls, cell: () => null });
  const flowLine = (r: LadderRow): Line => ({
    key: r.kind, label: <>{r.label}{gapOf(r.kind)}</>,
    cell: (b) => money(b.byKind[r.kind] ?? 0, r.label, () => kindHow(b, r.kind), r.side === 'in' ? 'x-up' : 'x-dn'),
  });
  const sideLines = (side: 'in' | 'out', title: string, total: string): Line[] => {
    const rows = v.rows.filter((r) => r.side === side);
    const groups = [...new Set(rows.map((r) => r.group))];
    return [
      head(`h-${side}`, title, 'x-lgroup'),
      ...groups.flatMap((g) => [head(`g-${side}-${g}`, g, 'x-lsubgroup'), ...rows.filter((r) => r.group === g).map(flowLine)]),
      side === 'in'
        ? { key: 'in', label: total, cls: 'x-ltot', cell: (b: Bucket) => money(b.in, total, () => ({ title: `${total}: ${bucketName(b)}`, value: fmtUsd(b.in), formula: 'Every source in the bucket.', rows: b.flows.filter((l) => l.amount > 0).map(flowRow) })) }
        : { key: 'out', label: total, cls: 'x-ltot', cell: (b: Bucket) => money(b.out ? -b.out : 0, total, () => ({ title: `${total}: ${bucketName(b)}`, value: fmtUsd(-b.out), formula: 'Every use in the bucket.', rows: b.flows.filter((l) => l.amount < 0).map(flowRow) })) },
    ];
  };
  const reserveGap = v.gaps.noReservePct.length
    ? <small className="x-lgap"><Derived name="Funds with no Unfunded Reserve" how={() => reserveHow(null)}>{v.gaps.noReservePct.length}</Derived> funds with no reserve % set</small>
    : null;
  const lines: Line[] = [
    { key: 'open', label: 'Opening free cash', cls: 'x-lsub', cell: (b) => money(b.opening, 'Opening free cash', () => ({ title: `Opening free cash: ${bucketName(b)}`, value: fmtUsd(b.opening), formula: 'The closing free cash of the bucket before, or unrestricted available bank cash at the As Of date for the first.' })) },
    ...SIDES.flatMap((x) => sideLines(x.side, x.title, x.total)),
    { key: 'net', label: 'Net cash flow', cls: 'x-ltot', cell: (b) => money(b.net, 'Net cash flow', () => ({ title: `Net cash flow: ${bucketName(b)}`, value: fmtUsd(b.net), formula: 'Sources less uses.', rows: [{ label: 'Sources', value: fmtUsd(b.in) }, { label: 'Uses', value: fmtUsd(-b.out) }] })) },
    { key: 'close', label: 'Closing free cash', cls: 'x-lkey', cell: (b) => <Derived name="Closing free cash" how={() => closingHow(b)} className={b.belowBuffer ? 'x-dn' : undefined}>{fmtUsd(b.closing)}</Derived> },
    { key: 'buffer', label: 'Minimum buffer', cls: 'x-lsub', cell: (b) => money(b.buffer, 'Minimum buffer', () => ({ title: 'Minimum cash buffer', value: fmtUsd(b.buffer), formula: 'The cash the funds in view keep free (Minimum Cash Buffer), summed.' })) },
    { key: 'over', label: 'Over or under buffer', cls: 'x-lsub', cell: (b) => <Derived name="Over or under the buffer" how={() => ({ title: `Over the buffer: ${bucketName(b)}`, value: fmtUsd(b.overBuffer), formula: 'Closing free cash less the minimum buffer. Negative is a shortfall.' })} className={b.overBuffer < 0 ? 'x-dn' : undefined}>{fmtUsd(b.overBuffer)}</Derived> },
    head('h-cap', 'Capacity and reserves', 'x-lgroup'),
    { key: 'sub', label: 'Subscription line availability', cls: 'x-lsub', cell: (b) => money(b.subscriptionAvailability, 'Subscription line availability', () => ({ title: `Subscription line availability: ${bucketName(b)}`, value: fmtUsd(b.subscriptionAvailability), formula: 'Undrawn availability on subscription facilities at the As Of date, less their draws to the end of this bucket, plus their repayments.', rows: [{ label: 'At the As Of date', value: fmtUsd(v.subscriptionAvailability) }] })) },
    { key: 'asset', label: 'Asset-based facility availability', cls: 'x-lsub', cell: (b) => money(b.assetAvailability, 'Asset-based facility availability', () => ({ title: `Asset-based facility availability: ${bucketName(b)}`, value: fmtUsd(b.assetAvailability), formula: 'Undrawn availability (the lesser of commitment and borrowing base, less drawn) on the other facilities, less their draws and the line parts of deal fundings to the end of this bucket, plus repayments. A facility repaid at its maturity frees none.', rows: [{ label: 'At the As Of date', value: fmtUsd(v.assetAvailability) }] })) },
    ...(v.uncalled == null ? [] : [{ key: 'uncalled', label: 'Uncalled capital', cls: 'x-lsub', cell: (b: Bucket) => <Derived name="Uncalled capital" how={() => ({ title: `Uncalled capital: ${bucketName(b)}`, value: fmtUsd(b.uncalled), formula: 'Commitments less funded calls at the As Of date, less capital calls and call parts of fundings to the end of this bucket.', rows: [{ label: 'Commitments', value: fmtUsd(v.commitments) }, { label: 'Called', value: fmtUsd(-v.called) }] })}>{fmtUsd(b.uncalled)}</Derived> }]),
    { key: 'unfunded', label: 'Unfunded borrower commitments', cls: 'x-lsub', cell: (b) => money(b.unfunded, 'Unfunded borrower commitments', () => ({ title: `Unfunded commitments: ${bucketName(b)}`, value: fmtUsd(b.unfunded), formula: 'Undrawn delayed draw and revolver commitments at the As Of date (the fund\u2019s Unfunded Borrower Commitments, else its positions\u2019 unfunded amounts), less the delayed draws funded to the end of this bucket.', rows: v.unfundedByFund.map((r) => ({ label: ctx.fundName(r.fundId), value: fmtUsd(r.unfunded) })) })) },
    { key: 'reserve', label: <>Unfunded reserve{reserveGap}</>, cls: 'x-lsub', cell: (b) => money(b.reserve ? -b.reserve : 0, 'Unfunded reserve', () => reserveHow(b), 'x-dn') },
    { key: 'liq', label: 'Net liquidity', cls: 'x-lkey', cell: (b) => <Derived name="Net liquidity" how={() => netHow(b)} className={b.netLiquidity < 0 ? 'x-dn' : undefined}>{fmtUsd(b.netLiquidity)}</Derived> },
  ];
  const first = v.buckets[0];
  return (
    <>
      <div className="x-toolbar">
        <div className="x-grain" role="radiogroup" aria-label="Column size">
          {LADDER_GRAINS.map((g) => (
            <label key={g.key} className={grain === g.key ? 'on' : undefined} title={`One column per ${g.key}, over ${g.horizon}`}>
              <input type="radio" name="x-ladder-grain" value={g.key} checked={grain === g.key} onChange={() => { setGrain(g.key); setPicked(null); }} />
              {g.label}
            </label>
          ))}
        </div>
        <button className="btn btn-sm" disabled={!editable} title={editable ? 'Propose an equity transfer between affiliated fund entities' : 'Proposing a transfer needs permission to edit records'} onClick={() => setDrafting({ fromId: null, toId: null, kind: null, amount: 0, date: ctx.asOf, reason: '', affiliationId: null })}>New transfer</button>
      </div>
      {drafting && <TransferForm ctx={ctx} draft={drafting} onClose={() => setDrafting(null)} onSaved={() => { setDrafting(null); onSaved(); }} />}
      <Facts items={[
        { label: 'Opening free cash', value: <Derived name="Opening cash" how={() => ({ title: 'Opening free cash', value: fmtUsd(v.opening), formula: 'Unrestricted available bank cash at the As Of date.' })}>{fmtUsd(v.opening)}</Derived> },
        { label: 'Lowest point', tone: v.lowest && v.lowest.closing < v.buffer ? 'dn' : null, value: v.lowest ? <Derived name="Lowest projected cash" how={() => closingHow(v.lowest!)}>{fmtUsd(v.lowest.closing)}</Derived> : <Nil />, note: v.lowest ? bucketName(v.lowest) : undefined },
        { label: 'First shortfall', tone: v.firstShortfall ? 'dn' : null, value: v.firstShortfall ? <Derived name="First shortfall" how={() => closingHow(v.firstShortfall!)}>{fmtUsd(v.firstShortfall.overBuffer)}</Derived> : <span className="x-nil" title={`Free cash stays above the buffer over ${horizon}`}>None</span>, note: v.firstShortfall ? bucketName(v.firstShortfall) : `Clear over ${horizon}` },
        { label: 'Facility availability', value: <Derived name="Facility availability" how={() => ({ title: 'Facility availability', value: fmtUsd(v.availability), formula: 'min(commitment, borrowing base) less drawn, for every facility in view, at the As Of date.', rows: [{ label: 'Subscription lines', value: fmtUsd(v.subscriptionAvailability) }, { label: 'Asset-based and other', value: fmtUsd(v.assetAvailability) }] })}>{fmtUsd(v.availability)}</Derived> },
        { label: 'Uncalled capital', value: v.uncalled == null ? <Nil why="No fund in view records its total commitments" /> : <Derived name="Uncalled capital" how={() => ({ title: 'Uncalled capital', value: fmtUsd(v.uncalled), formula: 'Total commitments less funded capital calls.', rows: [{ label: 'Commitments', value: fmtUsd(v.commitments) }, { label: 'Called', value: fmtUsd(-v.called) }] })}>{fmtUsd(v.uncalled)}</Derived> },
        { label: 'Net liquidity', tone: first && first.netLiquidity < 0 ? 'dn' : null, value: first ? <Derived name="Net liquidity" how={() => netHow(first)}>{fmtUsd(first.netLiquidity)}</Derived> : <Nil />, note: f.coverage.ratio == null ? 'No unfunded commitments' : <>Coverage <Derived name="Liquidity coverage" how={() => ({ title: 'Liquidity coverage', value: fmtX(f.coverage.ratio), formula: '(Cash + facility availability) / unfunded borrower commitments.', rows: [{ label: 'Cash', value: fmtUsd(f.coverage.cash) }, { label: 'Facility availability', value: fmtUsd(f.coverage.availability) }, { label: 'Unfunded commitments', value: fmtUsd(f.coverage.unfunded) }, { label: 'Minimum', value: fmtX(f.coverage.min) }] })}>{fmtX(f.coverage.ratio)}</Derived>{f.coverage.min != null ? `, min ${fmtX(f.coverage.min)}` : ''}</> },
      ]} />
      <Section title={`Closing free cash by ${grain}, over ${horizon}`} aside={<span>Select a bar to mark its column</span>}>
        <LadderChart buckets={v.buckets} buffer={v.buffer} picked={picked} onPick={setPicked} />
      </Section>
      <Section title="Cash ladder: sources, uses and capacity" aside={<span>Right-click a figure for its records</span>}>
        <div className="x-frame x-ladder">
          <table className="da-grid x-table">
            <thead>
              <tr>
                <th className="x-lhead">Free cash</th>
                {v.buckets.map((b, i) => {
                  const h = bucketHead(b);
                  return <th key={b.start} className={`num x-b${b.size}${picked === i ? ' on' : ''}`}><span>{h.top}</span><small>{h.sub}</small></th>;
                })}
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.key} className={line.cls}>
                  <th scope="row" className="x-lhead">{line.label}</th>
                  {v.buckets.map((b, i) => <td key={b.start} className={`num${picked === i ? ' on' : ''}${line.key === 'close' && b.belowBuffer ? ' x-short' : ''}`}>{line.cell(b)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(v.assumptions.length > 0 || v.indexes.length > 0) && (
          <details className="x-assume">
            <summary>What the projected rows assume</summary>
            <ul>
              {v.indexes.map((x) => <li key={x.index}>No forward curve for {x.index}: held flat at <Derived name={`${x.index} level`} how={() => ({ title: `${x.index} held flat`, value: pct(x.rate), formula: `The median of the positions\u2019 printed all-in coupons less their spreads, over ${x.from} coupons.` })}>{pct(x.rate)}</Derived>, implied by the positions&apos; coupons.</li>)}
              {v.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
          </details>
        )}
        <ExpectedEquity ctx={ctx} scope={scope} editable={editable} onSaved={onSaved} />
      </Section>
      {f.suggestions.length > 0 && (
        <Section title="To cover the shortfalls" aside={<span>The Calendar tab has the date each must start by</span>}>
          <ul className="x-list">
            {f.suggestions.map((s) => (
              <li key={`${s.fundId}-${s.action}`}>
                <Derived name={`Shortfall of ${s.fund}`} how={() => ({ title: `${s.fund}: shortfall`, value: fmtUsd(s.shortfall), formula: 'The most the fund’s own closing cash falls below its buffer over the 13 weeks.' })}><b>{s.fund}</b> is short {fmtUsd(s.shortfall)} from the week of {fmtShortDay(s.week)}.</Derived>{' '}{s.text}{' '}
                {s.action === 'TRANSFER' && <button className="btn btn-sm" disabled={!editable} onClick={() => setDrafting({ fromId: s.fromId, toId: s.toId, kind: s.kind, amount: s.amount, date: s.week, reason: `Covers the forecast shortfall from the week of ${s.week}.`, affiliationId: s.affiliationId })}>Propose it</button>}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/**
 * Expected flows on positions with no schedule (equity, fund interests): what is entered, and a form to
 * enter one. Drawn only when the funds in view hold such a position.
 */
function ExpectedEquity({ ctx, scope, editable, onSaved }: { ctx: Ctx; scope: Scope; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const v = useMemo(() => expectedEquityView(ctx, scope), [ctx, scope]);
  const [positionId, setPositionId] = useState('');
  const [type, setType] = useState<string>(EXPECTED_TYPES[0].type);
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!v.positions.length && !v.rows.length) return null;
  const chosen = EXPECTED_TYPES.find((t) => t.type === type) ?? EXPECTED_TYPES[0];
  const columns: SurfaceGridColumn<ExpectedRow>[] = [
    { id: 'position', header: 'Position', value: (r: ExpectedRow) => r.position, minWidth: 260, flex: 2, cell: (r: ExpectedRow) => <span className="x-name"><a className="x-rec" href={host.href(recordHref('POSITION', r.positionId))}>{r.position}</a><small>{r.fund}</small></span> },
    { id: 'what', header: 'Expected', value: (r: ExpectedRow) => r.what, minWidth: 160, flex: 1, cell: (r: ExpectedRow) => <Bound target={bind(r.id, 'CASH_FLOW', 'CASHFLOW_TYPE', 'Cash Flow Type')!} value={r.what}>{r.what}</Bound> },
    { id: 'date', header: 'Date', value: (r: ExpectedRow) => r.date, minWidth: 130, cell: (r: ExpectedRow) => <Bound target={bind(r.id, 'CASH_FLOW', 'CASHFLOW_DATE', 'Cash Flow Date')!} value={r.date}>{fmtDay(r.date)}</Bound> },
    { id: 'amount', header: 'Amount', value: (r: ExpectedRow) => r.amount, minWidth: 140, kind: 'number', cell: (r: ExpectedRow) => <Money target={bind(r.id, 'CASH_FLOW', 'AMOUNT', 'Amount')} value={r.amount} className={r.amount < 0 ? 'x-dn' : 'x-up'} /> },
    { id: 'standing', header: 'Standing', value: (r: ExpectedRow) => (r.overdue ? 'Past its date' : 'In the ladder'), minWidth: 150, cell: (r: ExpectedRow) => (
      <Derived name={`Standing of ${r.position} ${r.what}`} how={() => ({ title: `${r.position}: ${r.what}`, value: r.overdue ? 'Past its date' : 'In the ladder', formula: r.overdue ? 'Its date is before As Of and it is still marked Expected, so the ladder leaves it out. Move its date or mark it received on the cash flow record.' : 'It is marked Expected and dated on or after As Of, so the ladder shows it on its date. The books leave it out until it is marked received.', rows: [{ label: 'Date', value: fmtDay(r.date) }, { label: 'As Of', value: fmtDay(ctx.asOf) }] })} className={r.overdue ? 'x-dn' : undefined}>{r.overdue ? 'Past its date' : 'In the ladder'}</Derived>
    ) },
  ];
  return (
    <details className="x-assume x-expected">
      <summary>Expected equity flows</summary>
      <p>Positions with no coupon or maturity have no schedule. A flow entered here shows in the ladder on its date and wins over the dividend yield. Nothing is booked.</p>
      {v.rows.length > 0
        ? <host.Grid<ExpectedRow> rows={v.rows} columns={columns} rowId={(r) => r.id} rowHeight={44} height={gridHeight(v.rows.length, 44, 'min(360px, calc(100vh - 380px))')} emptyMessage="No expected flow is entered." />
        : <p className="x-empty">No expected flow is entered on these positions. A dividend is shown only where the security has a dividend yield.</p>}
      {v.positions.length > 0 && (
        <div className="x-toolbar x-callopts">
          <label>Position <select value={positionId} disabled={!editable} onChange={(e) => setPositionId(e.target.value)}><option value="">Choose a position</option>{v.positions.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.fund})</option>)}</select></label>
          <label>Expected <select value={type} disabled={!editable} onChange={(e) => setType(e.target.value)}>{EXPECTED_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</select></label>
          <label>Date <input type="date" value={date} min={ctx.asOf} disabled={!editable} onChange={(e) => setDate(e.target.value)} /></label>
          <label>Amount <input type="text" inputMode="decimal" value={amount} disabled={!editable} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></label>
          <button className="btn btn-sm" disabled={!editable || saving || !positionId || !date || !(Number(amount.replace(/,/g, '')) > 0)} onClick={async () => {
            const value = Number(amount.replace(/,/g, ''));
            setSaving(true); setMessage(null);
            const failed = await addExpectedFlow(host, ctx, { positionId, type: chosen.type, label: chosen.label, date, amount: value });
            setSaving(false);
            if (failed) setMessage({ ok: false, text: failed });
            else { setMessage({ ok: true, text: `${chosen.label} of ${fmtUsd(value)} expected on ${fmtDay(date)} is entered. ${chosen.out ? 'It goes out' : 'It comes in'} on that date in the ladder.` }); setAmount(''); onSaved(); }
          }}>{saving ? <><Spinner />Saving…</> : 'Add expected flow'}</button>
          {!editable && <small>You can read this; entering a flow needs edit rights.</small>}
        </div>
      )}
      {message && <p className={message.ok ? 'x-note' : 'x-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    </details>
  );
}

function LadderChart({ buckets, buffer, picked, onPick }: { buckets: Bucket[]; buffer: number; picked: number | null; onPick: (i: number) => void }) {
  return (
    <div className="x-chart"><ChartFrame label="Closing free cash by day, week and month against the buffer" ratio={0.22} min={200} max={260}>
      {({ width, height }) => {
        const pad = { l: 64, r: 56, t: 12, b: 28 };
        const values = [...buckets.map((b) => b.closing), buffer, 0];
        const hi = Math.max(...values); const lo = Math.min(...values);
        const span = hi - lo || 1;
        const y = (n: number) => pad.t + (hi - n) / span * (height - pad.t - pad.b);
        const pitch = (width - pad.l - pad.r) / buckets.length;
        const bar = Math.min(28, pitch * 0.7);
        const stride = labelStride(pitch, 52);
        const ticks = [hi, (hi + lo) / 2, lo];
        const firstWeek = buckets.findIndex((b) => b.size === 'week');
        const firstMonth = buckets.findIndex((b) => b.size === 'month');
        return (
          <g>
            {ticks.map((t) => <g key={t}><line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={12} fill="var(--ink-3)">{fmtUsd(t, 0)}</text></g>)}
            {[firstWeek, firstMonth].filter((i) => i > 0).map((i) => <line key={i} x1={pad.l + i * pitch} x2={pad.l + i * pitch} y1={pad.t} y2={height - pad.b} stroke="var(--ink-4)" strokeDasharray="2 3" />)}
            <line x1={pad.l} x2={width - pad.r} y1={y(buffer)} y2={y(buffer)} stroke="#b3261e" strokeDasharray="4 3" />
            <text x={width - pad.r + 6} y={y(buffer) + 4} textAnchor="start" fontSize={12} fill="#b3261e">Buffer</text>
            {buckets.map((b, i) => {
              const x = pad.l + i * pitch + (pitch - bar) / 2;
              const top = Math.min(y(b.closing), y(0)); const h = Math.max(1, Math.abs(y(b.closing) - y(0)));
              const head = bucketHead(b);
              return (
                <g key={b.start} onClick={() => onPick(i)} style={{ cursor: 'pointer' }}>
                  <title>{`${bucketName(b)}: ${fmtUsd(b.closing)}`}</title>
                  <rect x={x} y={top} width={bar} height={h} fill={b.belowBuffer ? '#d9534f' : picked === i ? '#0b5d73' : b.size === 'day' ? '#7fb3c2' : b.size === 'week' ? '#5d9db0' : '#3f8296'} rx={2} />
                  {i % stride === 0 && <text x={x + bar / 2} y={height - 8} textAnchor="middle" fontSize={12} fill="var(--ink-3)">{b.size === 'month' ? head.top : head.sub}</text>}
                </g>
              );
            })}
          </g>
        );
      }}
    </ChartFrame></div>
  );
}

// ---------- Commitments over time (on the Funding tab) ----------

const PARTS: Array<{ key: 'cash' | 'line' | 'call' | 'delayed'; label: string; color: string }> = [
  { key: 'cash', label: 'From cash', color: '#0b5d73' },
  { key: 'line', label: 'From leverage line', color: '#7fb3c2' },
  { key: 'call', label: 'From capital call', color: '#b7791f' },
  { key: 'delayed', label: 'Delayed draws', color: '#6b4fa0' },
];

export function CommitmentsSection({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const v = useMemo(() => commitmentsView(ctx, scope), [ctx, scope]);
  const show = useShowDerivation();
  const monthHow = (m: CommitmentMonth): Derivation => ({
    title: `Fundings in ${monthName(m.start)}`, value: fmtUsd(m.total),
    formula: `${m === v.months[0] && v.pastDue ? 'Includes fundings whose date passed and are not yet funded. ' : ''}Cash ${fmtUsd(m.cash)}, line ${fmtUsd(m.line)}, call ${fmtUsd(m.call)}, delayed draws ${fmtUsd(m.delayed)}. Committed ${fmtUsd(m.committed)}, planned ${fmtUsd(m.planned)}.`,
    rows: m.rows.slice(0, 40).map((r) => ({ label: `${r.deal} (${r.fund})`, sub: `${r.kind === 'NEW_DEAL' ? 'Deal funding' : 'Delayed draw'} · ${fmtDay(r.date)}`, value: fmtUsd(r.amount), bind: r.kind === 'NEW_DEAL' ? bind(r.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CASH_AMOUNT', 'From Cash') : bind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_AMOUNT', 'Our Share') })),
    more: Math.max(0, m.rows.length - 40),
  });
  return (
    <Section title="Commitments by month, next 12 months" aside={<>
      <span>Unscheduled unfunded </span>
      <Derived name="Unscheduled unfunded commitments" how={() => ({ title: 'Unfunded commitments with no projected draw', value: fmtUsd(v.unscheduled), formula: 'Unfunded commitments on positions in view (revolvers, delayed draw loans) less the projected delayed draws: money a borrower can draw with no date yet.', rows: [{ label: 'Unfunded on positions', value: fmtUsd(v.unfunded) }, { label: 'Projected delayed draws', value: fmtUsd(-v.projected) }] })}>{fmtUsd(v.unscheduled)}</Derived>
      {v.later > 0 && <><span> · after the year </span><Derived name="Fundings after 12 months" how={() => ({ title: 'Fundings dated after the 12 months', value: fmtUsd(v.later), formula: 'Fundings dated after the last month shown.' })}>{fmtUsd(v.later)}</Derived></>}
      {v.undated > 0 && <><span> · undated </span><Derived name="Undated fundings" how={() => ({ title: 'Fundings with no date', value: fmtUsd(v.undated), formula: 'Funding plans whose deal has no target close date.' })}>{fmtUsd(v.undated)}</Derived></>}
    </>}>
      <div className="x-chart"><ChartFrame label="Fundings by month and source" ratio={0.2} min={180} max={240}>
        {({ width, height }) => {
          const pad = { l: 64, r: 16, t: 12, b: 28 };
          const hi = Math.max(1, ...v.months.map((m) => m.total));
          const y = (n: number) => pad.t + (1 - n / hi) * (height - pad.t - pad.b);
          const pitch = (width - pad.l - pad.r) / v.months.length;
          const bar = Math.min(40, pitch * 0.6);
          const stride = labelStride(pitch, 44);
          return (
            <g>
              {[hi, hi / 2, 0].map((t) => <g key={t}><line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={12} fill="var(--ink-3)">{fmtUsd(t, 0)}</text></g>)}
              {v.months.map((m, i) => {
                const x = pad.l + i * pitch + (pitch - bar) / 2;
                let base = 0;
                return (
                  <g key={m.month} style={{ cursor: 'context-menu' }} onContextMenu={(e) => { e.preventDefault(); show(monthHow(m)); }}>
                    <title>{`${monthName(m.start)}: ${fmtUsd(m.total)} (right-click for the fundings)`}</title>
                    <rect x={pad.l + i * pitch} y={pad.t} width={pitch} height={height - pad.t - pad.b} fill="transparent" />
                    {PARTS.map((p) => {
                      const n = m[p.key];
                      if (!n) return null;
                      const top = y(base + n); const h = y(base) - top; base += n;
                      return <rect key={p.key} x={x} y={top} width={bar} height={Math.max(1, h)} fill={p.color} />;
                    })}
                    {i % stride === 0 && <text x={x + bar / 2} y={height - 8} textAnchor="middle" fontSize={12} fill="var(--ink-3)">{MONTHS[Number(m.start.slice(5, 7)) - 1]}</text>}
                  </g>
                );
              })}
            </g>
          );
        }}
      </ChartFrame></div>
      <div className="x-legend">
        {PARTS.map((p) => (
          <span key={p.key}><i style={{ background: p.color }} />{p.label}{' '}
            <Derived name={`${p.label}, next 12 months`} how={() => ({ title: `${p.label}, next 12 months`, value: fmtUsd(v.months.reduce((t, m) => t + m[p.key], 0)), formula: 'Added up over the 12 months.', rows: v.months.map((m) => ({ label: monthName(m.start), value: fmtUsd(m[p.key]) })) })}>{fmtUsd(v.months.reduce((t, m) => t + m[p.key], 0))}</Derived>
          </span>
        ))}
      </div>
    </Section>
  );
}

// ---------- Calendar ----------

const STATUS_TEXT: Record<CalStep['status'], string> = { done: 'Done', overdue: 'Overdue', due: 'Due soon', upcoming: 'Upcoming', unset: 'No notice term' };
const STATUS_TONE: Record<CalStep['status'], string> = { done: 'ok', overdue: 'breach', due: 'near', upcoming: 'na', unset: 'near' };
/** A step's name in a calendar day, where room is short. */
const SHORT_STEP: Record<string, string> = {
  'Approve the funding plan': 'Approve plan', 'Send the capital call notice': 'Call notice', 'Send the line draw notice': 'Line notice',
  'Instruct the payment': 'Pay', 'Send the draw notice to the agent': 'Draw notice', 'Submit the report to the lender': 'Report due',
  'Instruct it at the bank': 'Instruct', 'Send a capital call notice to cover it': 'Call notice', 'Send a draw notice to cover it': 'Draw notice',
  'Propose and instruct the transfer': 'Transfer',
};
const KIND_CLASS: Record<string, string> = {
  'Deal funding': 'k-fund', 'Delayed draw': 'k-fund', 'Capital call': 'k-call', Distribution: 'k-dist', 'Facility draw': 'k-fac', 'Facility repayment': 'k-fac',
  'Facility payment': 'k-fac', Certificate: 'k-cert', Transfer: 'k-xfer', Shortfall: 'k-short',
};

export function stepHow(event: CalEvent, step: CalStep): Derivation {
  return {
    title: `${step.label}: ${event.title}`, value: step.dueBy ? `By ${fmtDay(step.dueBy)}` : STATUS_TEXT[step.status],
    formula: step.lead == null
      ? step.note
      : `${fmtDay(event.date)} (${event.kind.toLowerCase()}) less ${step.lead} business day${step.lead === 1 ? '' : 's'}. ${step.note}`,
    rows: [
      { label: 'Event date', value: fmtDay(event.date), bind: dateBind(event) },
      ...(step.term ? [{ label: step.term.name, sub: step.term.fund, value: step.lead == null ? 'Not set' : `${step.lead} business days`, bind: bind(step.term.fundId, 'FUND', step.term.code, step.term.name, step.term.fund) }] : []),
      { label: 'Status', value: STATUS_TEXT[step.status] },
    ],
  };
}

/** The attribute an event's date is read from: a funding's is its deal's target close date. A shortfall has none. */
function dateBind(event: CalEvent) {
  if (event.domain === 'DEAL_FUNDING_PLAN') return bind(event.dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date');
  const code: Record<string, [string, string]> = {
    CAPITAL_ACTIVITY: ['ACTIVITY_DATE', 'Date'], EXPECTED_DRAW: ['DRAW_DATE', 'Date'], FACILITY_DRAW: ['FACDRAW_DATE', 'Date'],
    FUND_TRANSFER: ['XFER_VALUE_DATE', 'Value Date'], BB_CERTIFICATE: ['BBCERT_DUE_DATE', 'Due Date'],
  };
  const c = event.domain ? code[event.domain] : null;
  return c && event.recordId ? bind(event.recordId, event.domain!, ...c) : null;
}

/** The steps for an event or a day, as a table. Each figure right-clicks to how its date is counted. */
export function StepTable({ items, onOpen, empty }: { items: Array<{ event: CalEvent; step: CalStep }>; onOpen?: (tab: string, item: string | null) => void; empty: string }) {
  if (!items.length) return <p className="x-empty">{empty}</p>;
  return (
    <div className="x-frame">
      <table className="da-grid fit x-table">
        <thead><tr><th>Do by</th><th>Step</th><th>For</th><th>Event date</th><th className="num">Lead</th><th>Status</th></tr></thead>
        <tbody>
          {items.map(({ event, step }) => (
            <tr key={`${event.id}|${step.label}`}>
              <td className="x-date"><Derived name="Do by" how={() => stepHow(event, step)}>{step.dueBy ? fmtDay(step.dueBy) : 'Not set'}</Derived></td>
              <td><Derived name="Step" how={() => stepHow(event, step)}>{step.label}</Derived></td>
              <td>
                <span className="x-name">
                  {onOpen ? <button type="button" className="x-link" title={`Open ${TAB_INFO[event.tab as TabKey]?.label ?? event.tab}`} onClick={() => onOpen(event.tab, event.item ?? null)}>{event.title}</button> : <b>{event.title}</b>}
                  <small>{event.kind} · {event.fund}{event.amount != null ? ` · ${fmtUsd(event.amount)}` : ''}</small>
                </span>
              </td>
              <td className="x-date"><Derived name="Event date" how={() => stepHow(event, step)}>{fmtDay(event.date)}</Derived></td>
              <td className="num">{step.lead == null ? <Nil why="No notice term set" /> : <Derived name="Lead time" how={() => stepHow(event, step)}>{`${step.lead} bd`}</Derived>}</td>
              <td><Derived name="Step status" how={() => stepHow(event, step)}><span className={`da-st ${STATUS_TONE[step.status]}`}>{STATUS_TEXT[step.status]}</span></Derived></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CalendarTab({ ctx, scope, onOpen }: { ctx: Ctx; scope: Scope; onOpen: (tab: string, item: string | null) => void }) {
  const v = useMemo(() => calendarView(ctx, scope), [ctx, scope]);
  const firstMonth = ctx.asOf.slice(0, 7);
  const [month, setMonth] = useState(firstMonth);
  const [day, setDay] = useState<string | null>(null);
  const shift = (n: number) => {
    const y = Number(month.slice(0, 4)); const m = Number(month.slice(5, 7)) - 1 + n;
    const next = `${y + Math.floor(m / 12)}-${String(((m % 12) + 12) % 12 + 1).padStart(2, '0')}`;
    setMonth(next); setDay(null);
  };
  const lastMonth = (() => { const y = Number(firstMonth.slice(0, 4)); const m = Number(firstMonth.slice(5, 7)) - 1 + 11; return `${y + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}`; })();
  const first = `${month}-01`;
  const gridStart = weekStart(first);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const rows = days[35].slice(0, 7) === month ? 6 : 5;
  const eventsOn = (d: string) => v.events.filter((e) => e.date === d);
  const stepsOn = (d: string) => v.steps.filter((x) => !x.step.done && (x.step.dueBy ?? '') === d);
  const open = v.steps.filter((x) => !x.step.done);
  const listed = day ? v.steps.filter((x) => x.event.date === day || x.step.dueBy === day) : open;
  const dayHow = (d: string): Derivation => ({
    title: fmtDay(d), value: `${eventsOn(d).length} events, ${stepsOn(d).length} steps due`,
    formula: 'Events dated this day, and open steps whose last day is this day.',
    rows: [...eventsOn(d).map((e) => ({ label: e.title, sub: e.kind, value: e.amount != null ? fmtUsd(e.amount) : '' })), ...stepsOn(d).map((x) => ({ label: x.step.label, sub: x.event.title, value: STATUS_TEXT[x.step.status] }))],
  });
  const countHow = (title: string, list: typeof open, formula: string): Derivation => ({
    title, value: fmtCount(list.length), formula,
    rows: list.slice(0, 40).map((x) => ({ label: x.step.label, sub: `${x.event.title} · ${fmtDay(x.event.date)}`, value: x.step.dueBy ? fmtDay(x.step.dueBy) : 'Not set' })),
    more: Math.max(0, list.length - 40),
  });
  return (
    <>
      <Facts items={[
        { label: 'Steps overdue', tone: v.overdue ? 'dn' : null, value: <Derived name="Steps overdue" how={() => countHow('Steps overdue', open.filter((x) => x.step.status === 'overdue'), 'Open steps whose last day has passed.')}>{fmtCount(v.overdue)}</Derived> },
        { label: 'Due in 5 business days', value: <Derived name="Steps due soon" how={() => countHow('Steps due in five business days', open.filter((x) => x.step.status === 'due'), 'Open steps whose last day is within five business days.')}>{fmtCount(v.dueSoon)}</Derived> },
        { label: 'Notice term not set', tone: v.unset ? 'dn' : null, value: <Derived name="Notice terms not set" how={() => countHow('Steps with no notice term', open.filter((x) => x.step.status === 'unset'), 'The fund (and every fund above it) has no Capital Call Notice (days) or Line Draw Notice (days), so the step has no date. Set it on the fund.')}>{fmtCount(v.unset)}</Derived> },
        { label: 'Events in 30 days', value: <Derived name="Events in 30 days" how={() => ({ title: 'Events in the next 30 days', value: fmtCount(v.next30), formula: 'Events dated within 30 days of the As Of date.', rows: v.events.filter((e) => e.date <= addDays(ctx.asOf, 30)).map((e) => ({ label: e.title, sub: e.kind, value: fmtDay(e.date) })) })}>{fmtCount(v.next30)}</Derived> },
      ]} />
      <Section title={monthName(first)} aside={
        <span className="x-calnav">
          <button type="button" className="btn btn-sm" disabled={month <= firstMonth} onClick={() => shift(-1)} aria-label="Previous month">Previous</button>
          <button type="button" className="btn btn-sm" disabled={month >= lastMonth} onClick={() => shift(1)} aria-label="Next month">Next</button>
        </span>
      }>
        <div className="x-cal" role="grid" aria-label={`Events and steps in ${monthName(first)}`}>
          {WEEKDAYS.map((w) => <div key={w} className="x-calhead" role="columnheader">{w}</div>)}
          {days.slice(0, rows * 7).map((d) => {
            const evs = eventsOn(d); const sts = stepsOn(d);
            const chips = [
              ...sts.map((x) => ({ key: `s${x.event.id}${x.step.label}`, cls: `x-chip step ${x.step.status}`, text: `${SHORT_STEP[x.step.label] ?? x.step.label}: ${x.event.title}` })),
              ...evs.map((e) => ({ key: `e${e.id}`, cls: `x-chip ${KIND_CLASS[e.kind] ?? ''}`, text: e.title })),
            ];
            return (
              <div key={d} role="gridcell" className={`x-calday${d.slice(0, 7) !== month ? ' out' : ''}${d === ctx.asOf ? ' today' : ''}${day === d ? ' on' : ''}`}>
                <button type="button" className="x-calnum" onClick={() => setDay(day === d ? null : d)} aria-label={`Show ${fmtDay(d)}`}>
                  <Derived name="Day" how={() => dayHow(d)}>{Number(d.slice(8))}</Derived>
                </button>
                {chips.slice(0, 3).map((c) => <span key={c.key} className={c.cls}>{c.text}</span>)}
                {chips.length > 3 && <button type="button" className="x-link x-more" onClick={() => setDay(d)}>{`+${chips.length - 3} more`}</button>}
              </div>
            );
          })}
        </div>
        <p className="x-note x-legend">
          <span><i className="k-fund" />Funding</span><span><i className="k-call" />Capital call</span><span><i className="k-dist" />Distribution</span>
          <span><i className="k-fac" />Facility</span><span><i className="k-cert" />Certificate</span><span><i className="k-xfer" />Transfer</span><span><i className="k-short" />Shortfall</span>
          <span><i className="k-step" />Last day for a step</span>
        </p>
      </Section>
      <Section title={day ? `On ${fmtDay(day)}` : 'Open steps, by the last day to do them'} aside={day ? <button type="button" className="btn btn-sm" onClick={() => setDay(null)}>Show all open steps</button> : <span>Choose an event to open its tab</span>}>
        <StepTable items={listed} onOpen={onOpen} empty={day ? 'Nothing on this day.' : 'No open steps.'} />
      </Section>
    </>
  );
}

