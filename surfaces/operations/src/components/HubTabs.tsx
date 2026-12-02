'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { ChartFrame, labelStride } from '@tapestrai/ui';
import {
  cashRecView, cashView, financingView, forecastView, fundingView, investorView, paymentsView, positionsView,
  type CashRow, type Ctx, type FacilityView, type FundingRow, type PaymentRow, type PositionRow, type Scope, type Week,
} from '../lib/view';
import { fmtCount, fmtDay, fmtPct, fmtShortDay, fmtUsd, fmtX, label } from '../lib/format';
import { Bound, BoundOr, Derived, Facts, Flag, Money, Nil, Section, Status, Table, bind, sumHow, type Derivation } from './common';
import { TransferForm } from './TransferForm';
import { recordHref, SOURCE_DOMAIN } from '../lib/routes';

const A = (id: string, code: string, name: string, entityName?: string) => bind(id, 'BANK_ACCOUNT', code, name, entityName);
const P = (id: string, code: string, name: string, entityName?: string) => bind(id, 'POSITION', code, name, entityName);

// ---------- Cash ----------

export function CashTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => cashView(ctx, scope), [ctx, scope]);
  const accountRows = (rows: CashRow[], pick: (a: CashRow['account']) => number | null) => rows.map((r) => ({ label: r.account.name, sub: r.fund, amount: pick(r.account), bind: A(r.account.id, 'BANK_AVAILABLE_BALANCE', 'Available Balance', r.account.name) }));
  const free = v.rows.filter((r) => !r.account.restricted);
  const columns: SurfaceGridColumn<CashRow>[] = [
    { id: 'account', header: 'Account', value: (r) => r.account.name, searchText: (r) => `${r.fund} ${r.account.bank}`, minWidth: 220, flex: 2, cell: (r) => (
      <span className="x-name"><a className="x-rec" href={host.href(recordHref('BANK_ACCOUNT', r.account.id))}>{r.account.name}</a><small>{r.fund}{r.facility ? ` · ${r.facility}` : ''}</small></span>
    ) },
    { id: 'bank', header: 'Bank', value: (r) => r.account.bank, cell: (r) => <BoundOr target={A(r.account.id, 'BANK_NAME', 'Bank', r.account.name)} value={r.account.bank} shown={`${r.account.bank}${r.account.number ? ` …${r.account.number}` : ''}`} /> },
    { id: 'purpose', header: 'Purpose', value: (r) => label(r.account.purpose), cell: (r) => <BoundOr target={A(r.account.id, 'BANK_ACCOUNT_PURPOSE', 'Purpose', r.account.name)} value={r.account.purpose} shown={label(r.account.purpose)} /> },
    { id: 'restricted', header: 'Restricted', value: (r) => (r.account.restricted ? 'Yes' : 'No'), cell: (r) => <Bound target={A(r.account.id, 'BANK_IS_RESTRICTED', 'Restricted', r.account.name)!} value={r.account.restricted ? 'Yes' : 'No'}>{r.account.restricted ? 'Yes' : 'No'}</Bound> },
    { id: 'ccy', header: 'Currency', value: (r) => r.account.currency, cell: (r) => <BoundOr target={A(r.account.id, 'BANK_CURRENCY', 'Currency', r.account.name)} value={r.account.currency} shown={r.account.currency} /> },
    { id: 'ledger', header: 'Ledger', kind: 'number', value: (r) => r.account.ledger, cell: (r) => <Money target={A(r.account.id, 'BANK_LEDGER_BALANCE', 'Ledger Balance', r.account.name)} value={r.account.ledger} /> },
    { id: 'available', header: 'Available', kind: 'number', value: (r) => r.account.available, cell: (r) => <Money target={A(r.account.id, 'BANK_AVAILABLE_BALANCE', 'Available Balance', r.account.name)} value={r.account.available} /> },
    { id: 'date', header: 'Balance date', value: (r) => r.account.balanceDate, cell: (r) => (
      <span className={r.stale ? 'x-dn' : undefined}><BoundOr target={A(r.account.id, 'BANK_BALANCE_DATE', 'Balance Date', r.account.name)} value={r.account.balanceDate} shown={fmtDay(r.account.balanceDate)} />{r.stale && r.account.balanceDate ? ' · stale' : ''}</span>
    ) },
  ];
  return (
    <>
      <Facts items={[
        { label: 'Available', value: <Derived name="Available cash" how={() => sumHow('Available cash', v.available, 'Collected, value-dated cash in every account in view, at the As Of date.', accountRows(v.rows, (a) => a.available ?? a.ledger))}>{fmtUsd(v.available)}</Derived> },
        { label: 'Restricted', value: <Derived name="Restricted cash" how={() => sumHow('Restricted cash', v.restricted, 'Cash in lender-controlled, reserve and escrow accounts. It is not free to use.', accountRows(v.rows.filter((r) => r.account.restricted), (a) => a.available ?? a.ledger))}>{fmtUsd(v.restricted)}</Derived> },
        { label: 'Minimum buffer', value: v.buffer ? <Derived name="Minimum cash buffer" how={() => sumHow('Minimum cash buffer', v.buffer, 'The cash each fund in view keeps free (Minimum Cash Buffer).', [...ctx.funds(scope)].map((id) => ctx.fund.get(id)).filter((f) => f?.cashBuffer).map((f) => ({ label: f!.name, amount: f!.cashBuffer, bind: bind(f!.id, 'FUND', 'FUND_MIN_CASH_BUFFER', 'Minimum Cash Buffer', f!.name) })))}>{fmtUsd(v.buffer)}</Derived> : <Nil why="No buffer set for the funds in view" /> },
        { label: 'Free cash', tone: v.free < 0 ? 'dn' : null, value: <Derived name="Free cash" how={() => ({ ...sumHow('Free cash', v.free, 'Unrestricted available cash less the minimum buffer.', accountRows(free, (a) => a.available ?? a.ledger)), rows: [...accountRows(free, (a) => a.available ?? a.ledger).map((r) => ({ label: r.label, sub: r.sub, value: fmtUsd(r.amount), bind: r.bind })), { label: 'Less minimum buffer', value: fmtUsd(-v.buffer) }] })}>{fmtUsd(v.free)}</Derived> },
        { label: 'Stale balances', tone: v.stale + v.missing ? 'dn' : null, value: <Derived name="Stale balances" how={() => ({ title: 'Stale balances', value: fmtCount(v.stale + v.missing), formula: 'Accounts whose balance was struck before the prior business day, or that have none.', rows: v.rows.filter((r) => r.stale).map((r) => ({ label: r.account.name, sub: r.fund, value: fmtDay(r.account.balanceDate), bind: A(r.account.id, 'BANK_BALANCE_DATE', 'Balance Date', r.account.name) })) })}>{fmtCount(v.stale + v.missing)}</Derived> },
      ]} />
      {v.recordedGaps.length > 0 && (
        <p className="x-note x-warn">Recorded cash differs from the bank for {v.recordedGaps.map((g) => `${g.fund} (recorded ${fmtUsd(g.recorded)}, bank ${fmtUsd(g.bank)})`).join('; ')}.</p>
      )}
      <host.Grid<CashRow>
        rows={v.rows}
        columns={columns}
        rowId={(r) => r.account.id}
        search={{ placeholder: 'Search accounts, banks and funds', noun: ['account', 'accounts'] }}
        rowHeight={48}
        height="min(520px, calc(100vh - 380px))"
        emptyMessage="No bank account in view. Add one to a fund to see its cash here."
      />
    </>
  );
}

// ---------- Positions ----------

export function PositionsTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => positionsView(ctx, scope), [ctx, scope]);
  const rows = (pick: (r: PositionRow) => number | null | undefined, code: string, name: string, list = v.rows) => list.map((r) => ({ label: r.position.name, sub: r.fund, amount: pick(r), bind: P(r.position.id, code, name, r.position.name) }));
  const columns: SurfaceGridColumn<PositionRow>[] = [
    { id: 'position', header: 'Position', value: (r) => r.position.name, searchText: (r) => `${r.fund} ${r.position.issuer} ${r.facility ?? ''}`, minWidth: 220, flex: 2, cell: (r) => (
      <span className="x-name"><a className="x-rec" href={host.href(`/positions/${r.position.id}`)}>{r.position.name}</a><small>{r.fund}</small></span>
    ) },
    { id: 'type', header: 'Loan type', value: (r) => label(r.position.loanType, ''), cell: (r) => <BoundOr target={bind(r.position.securityId, 'SECURITY', 'CLO_LOAN_TYPE', 'Loan Type')} value={r.position.loanType} shown={label(r.position.loanType)} /> },
    { id: 'par', header: 'Par', kind: 'number', value: (r) => r.position.par, cell: (r) => <Money target={P(r.position.id, 'FUNDED_PAR_AMOUNT', 'Funded Par Amount', r.position.name)} value={r.position.par} /> },
    { id: 'price', header: 'Price', kind: 'number', value: (r) => r.position.price, cell: (r) => <BoundOr target={P(r.position.id, 'FAIR_MARKET_PRICE', 'Fair Market Price', r.position.name)} value={r.position.price} shown={r.position.price == null ? '—' : r.position.price.toFixed(2)} /> },
    { id: 'mv', header: 'Market value', kind: 'number', value: (r) => r.position.marketValue, cell: (r) => <Money target={P(r.position.id, 'MARKET_VALUE', 'Market Value', r.position.name)} value={r.position.marketValue} /> },
    { id: 'unfunded', header: 'Unfunded', kind: 'number', value: (r) => r.position.unfunded, cell: (r) => (r.position.unfunded ? <Money target={P(r.position.id, 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', r.position.name)} value={r.position.unfunded} /> : <Nil why="Nothing left to fund" />) },
    { id: 'pledged', header: 'Pledged to', value: (r) => r.facility, cell: (r) => (r.facility ? <a className="x-rec" href={host.href(`${host.basePath}?item=facility:${r.position.facilityId}&tab=eligibility`)}>{r.facility}</a> : <Nil why="Not pledged" />) },
    { id: 'assigned', header: 'Assigned value', kind: 'number', value: (r) => r.position.assignedValue, cell: (r) => <Money target={P(r.position.id, 'POSITION_ASSIGNED_VALUE', 'Assigned Value', r.position.name)} value={r.position.assignedValue} /> },
    { id: 'status', header: 'Status', value: (r) => (r.position.nonAccrual ? 'Non-accrual' : r.position.revaluation ? 'Revaluation' : 'Performing'), cell: (r) => (
      r.position.nonAccrual ? <Status code="HARD_BREACH" text="Non-accrual" target={P(r.position.id, 'IS_NON_ACCRUAL', 'Non-Accrual Status Flag', r.position.name)} />
        : r.position.revaluation ? <Status code="SOFT_BREACH" text={r.position.revaluation} target={P(r.position.id, 'POSITION_REVALUATION_EVENT', 'Revaluation Event', r.position.name)} />
          : <Bound target={P(r.position.id, 'IS_NON_ACCRUAL', 'Non-Accrual Status Flag', r.position.name)!} value="Performing">Performing</Bound>
    ) },
  ];
  return (
    <>
      <Facts items={[
        { label: 'Positions', value: <Derived name="Positions" how={() => ({ title: 'Positions', value: fmtCount(v.count), formula: 'Booked positions of the funds in view; pre-trade scenarios are left out.', rows: v.byFund.map((f) => ({ label: f.fund, value: fmtCount(f.count) })) })}>{fmtCount(v.count)}</Derived> },
        { label: 'Market value', value: <Derived name="Market value" how={() => sumHow('Market value', v.marketValue, 'Market value of every position in view.', rows((r) => r.position.marketValue, 'MARKET_VALUE', 'Market Value'))}>{fmtUsd(v.marketValue)}</Derived> },
        { label: 'Unfunded', value: <Derived name="Unfunded commitments" how={() => sumHow('Unfunded commitments', v.unfunded, 'Commitments on revolvers and delayed draws still to fund.', rows((r) => r.position.unfunded, 'UNFUNDED_COMMITMENT_AMOUNT', 'Unfunded Commitment Amount', v.rows.filter((r) => r.position.unfunded)))}>{fmtUsd(v.unfunded)}</Derived> },
        { label: 'Pledged', value: <Derived name="Pledged collateral" how={() => sumHow('Pledged collateral', v.pledgedValue, 'Assigned value of the loans pledged to a credit facility.', rows((r) => r.position.assignedValue, 'POSITION_ASSIGNED_VALUE', 'Assigned Value', v.rows.filter((r) => r.position.facilityId)))}>{fmtUsd(v.pledgedValue)}</Derived>, note: `${fmtCount(v.pledgedCount)} loans` },
        { label: 'Non-accrual', tone: v.nonAccrual ? 'dn' : null, value: <Derived name="Non-accrual" how={() => sumHow('Non-accrual', v.nonAccrualValue, 'Market value of positions whose interest accrual is suspended.', rows((r) => r.position.marketValue, 'IS_NON_ACCRUAL', 'Non-Accrual Status Flag', v.rows.filter((r) => r.position.nonAccrual)))}>{fmtCount(v.nonAccrual)}</Derived>, note: v.nonAccrual ? <Derived name="Non-accrual market value" how={() => sumHow('Non-accrual market value', v.nonAccrualValue, 'Market value of positions on non-accrual.', rows((r) => r.position.marketValue, 'MARKET_VALUE', 'Market Value', v.rows.filter((r) => r.position.nonAccrual)))}>{fmtUsd(v.nonAccrualValue)}</Derived> : undefined },
        { label: 'Traded, not booked', value: <Derived name="Traded, not booked" how={() => sumHow('Traded, not booked', v.traded.amount, 'Deal fundings whose plan is traded (Issued) and that the books have not taken yet.', ctx.book.fundings.filter((x) => x.status === 'ISSUED' && ctx.funds(scope).has(x.fundId)).map((x) => ({ label: x.dealName, sub: ctx.fundName(x.fundId), amount: x.cash + x.line + x.call, bind: bind(x.id, 'DEAL_FUNDING_PLAN', 'FUNDING_STATUS', 'Funding Status', x.name) })))}>{fmtCount(v.traded.count)}</Derived>, note: v.traded.count ? <Derived name="Traded amount" how={() => ({ title: 'Traded, not booked', value: fmtUsd(v.traded.amount), formula: 'Cash plus line plus call on the traded funding plans.' })}>{fmtUsd(v.traded.amount)}</Derived> : undefined },
      ]} />
      <host.Grid<PositionRow>
        rows={v.rows}
        columns={columns}
        rowId={(r) => r.position.id}
        search={{ placeholder: 'Search positions, issuers, funds and facilities', noun: ['position', 'positions'] }}
        rowHeight={48}
        height="calc(100vh - 360px)"
        emptyMessage="No position in view."
      />
    </>
  );
}

// ---------- Funding ----------

export function FundingTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => fundingView(ctx, scope), [ctx, scope]);
  const sumRows = (list: FundingRow[]) => list.map((r) => ({ label: `${r.deal} (${r.kind === 'NEW_DEAL' ? 'deal funding' : 'delayed draw'})`, sub: `${r.fund} · ${fmtDay(r.date)}`, amount: r.amount, bind: r.kind === 'NEW_DEAL' ? bind(r.id, 'DEAL_FUNDING_PLAN', 'FUNDING_CASH_AMOUNT', 'From Cash') : bind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_AMOUNT', 'Our Share') }));
  const within = (days: number) => v.rows.filter((r) => r.date && r.date >= ctx.asOf && daysTo(ctx.asOf, r.date) <= days);
  const plan = (r: FundingRow, code: string, name: string) => (r.kind === 'NEW_DEAL' ? bind(r.id, 'DEAL_FUNDING_PLAN', code, name) : null);
  const columns: SurfaceGridColumn<FundingRow>[] = [
    { id: 'date', header: 'Date', value: (r) => r.date || null, minWidth: 110, cell: (r) => (r.date ? <BoundOr target={r.kind === 'NEW_DEAL' ? bind(r.dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date') : bind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_DATE', 'Date')} value={r.date} shown={fmtDay(r.date)} /> : <Nil why="No close date" />) },
    { id: 'deal', header: 'Deal', value: (r) => r.deal, searchText: (r) => r.fund, minWidth: 200, flex: 2, cell: (r) => (
      <span className="x-name">{r.dealId ? <a className="x-rec" href={host.href(`/deals/${r.dealId}`)}>{r.deal}</a> : <b>{r.deal}</b>}<small>{r.kind === 'NEW_DEAL' ? 'Deal funding' : `Delayed draw, ${fmtPct((r.share ?? 0) * 100, 0)} of our hold`} · {r.fund}</small></span>
    ) },
    { id: 'amount', header: 'Amount', kind: 'number', value: (r) => r.amount, cell: (r) => (r.kind === 'NEW_DEAL'
      ? <Derived name={`Funding of ${r.deal}`} how={() => ({ title: `${r.deal}: ${r.fund}`, value: fmtUsd(r.amount), formula: 'Cash plus leverage line plus capital call on the funding plan.', rows: [
        { label: 'From cash', value: fmtUsd(r.cash), bind: plan(r, 'FUNDING_CASH_AMOUNT', 'From Cash') },
        { label: 'From leverage line', value: fmtUsd(r.line), bind: plan(r, 'FUNDING_LINE_AMOUNT', 'From Leverage Line') },
        { label: 'From capital call', value: fmtUsd(r.call), bind: plan(r, 'FUNDING_CALL_AMOUNT', 'From Capital Call') },
      ] })}>{fmtUsd(r.amount)}</Derived>
      : <Derived name={`Delayed draw share of ${r.deal}`} how={() => ({ title: `${r.deal}: ${r.fund}`, value: fmtUsd(r.amount), formula: 'Our share of the projected draw times this fund’s share of what our funds hold in the tranche.', rows: [{ label: 'Projected draw, our share', value: fmtUsd(r.amount / (r.share || 1)), bind: bind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_AMOUNT', 'Our Share') }, { label: 'This fund’s share', value: fmtPct((r.share ?? 0) * 100, 1) }] })}>{fmtUsd(r.amount)}</Derived>) },
    { id: 'cash', header: 'From cash', kind: 'number', value: (r) => r.cash, cell: (r) => (r.kind === 'NEW_DEAL' ? <Money target={plan(r, 'FUNDING_CASH_AMOUNT', 'From Cash')} value={r.cash} /> : <Derived name="Delayed draw from cash" how={() => ({ title: 'Delayed draw from cash', value: fmtUsd(r.cash), formula: 'A delayed draw is funded from cash.' })}>{fmtUsd(r.cash)}</Derived>) },
    { id: 'line', header: 'From line', kind: 'number', value: (r) => r.line, cell: (r) => (r.line ? <Money target={plan(r, 'FUNDING_LINE_AMOUNT', 'From Leverage Line')} value={r.line} /> : <Nil why="None from the line" />) },
    { id: 'call', header: 'From call', kind: 'number', value: (r) => r.call, cell: (r) => (r.call ? <Money target={plan(r, 'FUNDING_CALL_AMOUNT', 'From Capital Call')} value={r.call} /> : <Nil why="None from a call" />) },
    { id: 'status', header: 'Status', value: (r) => label(r.status), cell: (r) => <Status code={r.status} target={r.kind === 'NEW_DEAL' ? plan(r, 'FUNDING_STATUS', 'Status') : bind(r.id.split('|')[0], 'EXPECTED_DRAW', 'DRAW_STATUS', 'Status')} tone={r.status === 'DRAFT' ? 'na' : 'ok'} /> },
    { id: 'ready', header: 'Ready', value: (r) => (r.ready ? 'Ready' : 'Not ready'), minWidth: 150, cell: (r) => (
      <Flag ok={r.ready} yes="Ready" no={r.stale ? 'Past close date' : `${r.checks.filter((c) => !c.ok).length} to do`} name={`Readiness of ${r.deal}`} how={() => ({ title: `Is ${r.deal} ready to fund?`, value: r.ready ? 'Ready' : 'Not ready', formula: 'Every check must pass.', rows: r.checks.map((c) => ({ label: c.label, sub: c.note, value: c.ok ? 'Pass' : 'Fail' })) })} />
    ) },
  ];
  return (
    <>
      <Facts items={[
        { label: 'Next 7 days', value: <Derived name="Fundings in 7 days" how={() => sumHow('Fundings in the next 7 days', v.due7, 'Fundings dated within 7 days of the As Of date.', sumRows(within(7)))}>{fmtUsd(v.due7)}</Derived> },
        { label: 'Next 30 days', value: <Derived name="Fundings in 30 days" how={() => sumHow('Fundings in the next 30 days', v.due30, 'Fundings dated within 30 days of the As Of date.', sumRows(within(30)))}>{fmtUsd(v.due30)}</Derived> },
        { label: 'Next 90 days', value: <Derived name="Fundings in 90 days" how={() => sumHow('Fundings in the next 90 days', v.due90, 'Fundings dated within 90 days of the As Of date.', sumRows(within(90)))}>{fmtUsd(v.due90)}</Derived> },
        { label: 'Committed', value: <Derived name="Committed fundings" how={() => sumHow('Committed fundings', v.committed, 'Approved and traded funding plans, and projected delayed draws.', sumRows(v.rows.filter((r) => r.kind === 'DELAYED_DRAW' || r.status !== 'DRAFT')))}>{fmtUsd(v.committed)}</Derived>, note: <>Planned <Derived name="Planned fundings" how={() => sumHow('Planned fundings', v.planned, 'Funding plans still in draft.', sumRows(v.rows.filter((r) => r.kind === 'NEW_DEAL' && r.status === 'DRAFT')))}>{fmtUsd(v.planned)}</Derived></> },
        { label: 'Not ready', tone: v.notReady ? 'dn' : null, value: <Derived name="Fundings not ready" how={() => ({ title: 'Fundings not ready', value: fmtCount(v.notReady), formula: 'Fundings with at least one check failing.', rows: v.rows.filter((r) => !r.ready && !r.stale).map((r) => ({ label: r.deal, sub: r.checks.filter((c) => !c.ok).map((c) => c.label).join(', '), value: fmtDay(r.date) })) })}>{fmtCount(v.notReady)}</Derived> },
        { label: 'Past close date', tone: v.stale ? 'dn' : null, value: <Derived name="Stale funding plans" how={() => ({ title: 'Past close date, not funded', value: fmtCount(v.stale), formula: 'Funding plans whose close date passed more than 14 days ago and are not funded, withdrawn or cancelled. They are left out of the totals and the forecast.', rows: v.rows.filter((r) => r.stale).map((r) => ({ label: `${r.deal} (${r.fund})`, value: fmtDay(r.date), bind: bind(r.id, 'DEAL_FUNDING_PLAN', 'FUNDING_STATUS', 'Status') })) })}>{fmtCount(v.stale)}</Derived> },
      ]} />
      <host.Grid<FundingRow>
        rows={v.rows}
        columns={columns}
        rowId={(r) => r.id}
        search={{ placeholder: 'Search deals and funds', noun: ['funding', 'fundings'] }}
        rowHeight={52}
        height="calc(100vh - 360px)"
        emptyMessage="Nothing to fund in view."
      />
    </>
  );
}

const daysTo = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

// ---------- Liquidity forecast ----------

function Ladder({ weeks, buffer, onPick, picked }: { weeks: Week[]; buffer: number; onPick: (i: number) => void; picked: number | null }) {
  return (
    <ChartFrame className="x-chart" label="Closing free cash by week against the buffer" ratio={0.22} min={200} max={260}>
      {({ width, height }) => {
        // The right margin holds the buffer's label, clear of the bars.
        const pad = { l: 64, r: 56, t: 12, b: 28 };
        const values = [...weeks.map((w) => w.closing), buffer, 0];
        const hi = Math.max(...values); const lo = Math.min(...values);
        const span = hi - lo || 1;
        const y = (v: number) => pad.t + (hi - v) / span * (height - pad.t - pad.b);
        const pitch = (width - pad.l - pad.r) / weeks.length;
        const bar = Math.min(36, pitch * 0.6);
        const stride = labelStride(pitch, 56);
        const ticks = [hi, (hi + lo) / 2, lo];
        return (
          <g>
            {ticks.map((t) => <g key={t}><line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end" fontSize={12} fill="var(--ink-3)">{fmtUsd(t, 0)}</text></g>)}
            <line x1={pad.l} x2={width - pad.r} y1={y(buffer)} y2={y(buffer)} stroke="#b3261e" strokeDasharray="4 3" />
            <text x={width - pad.r + 6} y={y(buffer) + 4} textAnchor="start" fontSize={12} fill="#b3261e">Buffer</text>
            {weeks.map((w, i) => {
              const x = pad.l + i * pitch + (pitch - bar) / 2;
              const top = Math.min(y(w.closing), y(0)); const h = Math.max(1, Math.abs(y(w.closing) - y(0)));
              return (
                <g key={w.start} onClick={() => onPick(i)} style={{ cursor: 'pointer' }}>
                  <rect x={x} y={top} width={bar} height={h} fill={w.belowBuffer ? '#d9534f' : picked === i ? '#0b5d73' : '#7fb3c2'} rx={2} />
                  {i % stride === 0 && <text x={x + bar / 2} y={height - 8} textAnchor="middle" fontSize={12} fill="var(--ink-3)">{fmtShortDay(w.start)}</text>}
                </g>
              );
            })}
          </g>
        );
      }}
    </ChartFrame>
  );
}

export function ForecastTab({ ctx, scope, editable, onSaved }: { ctx: Ctx; scope: Scope; editable: boolean; onSaved: () => void }) {
  const v = useMemo(() => forecastView(ctx, scope), [ctx, scope]);
  const [picked, setPicked] = useState<number | null>(null);
  const [drafting, setDrafting] = useState<null | { fromId: string | null; toId: string | null; kind: string | null; amount: number; date: string; reason: string; affiliationId: string | null }>(null);
  const week = picked != null ? v.weeks[picked] : v.weeks.find((w) => w.belowBuffer) ?? v.weeks[0];
  const lineRow = (l: { label: string; amount: number; recordId: string | null; domain: string | null }) => ({ label: l.label, value: fmtUsd(l.amount), bind: null });
  const weekHow = (w: Week): Derivation => ({ title: `Week of ${fmtDay(w.start)}`, value: fmtUsd(w.closing), formula: 'Closing free cash: the prior week’s closing (or opening cash) plus inflows less outflows.', rows: [...w.inflows, ...w.outflows].map(lineRow) });
  return (
    <>
      <div className="x-toolbar">
        <button className="btn btn-sm" disabled={!editable} title={editable ? 'Propose an equity transfer between affiliated fund entities' : 'Proposing a transfer needs permission to edit records'} onClick={() => setDrafting({ fromId: null, toId: null, kind: null, amount: 0, date: ctx.asOf, reason: '', affiliationId: null })}>New transfer</button>
      </div>
      {drafting && <TransferForm ctx={ctx} draft={drafting} onClose={() => setDrafting(null)} onSaved={() => { setDrafting(null); onSaved(); }} />}
      <Facts items={[
        { label: 'Opening free cash', value: <Derived name="Opening cash" how={() => ({ title: 'Opening cash', value: fmtUsd(v.opening), formula: 'Unrestricted available bank cash at the As Of date.' })}>{fmtUsd(v.opening)}</Derived> },
        { label: 'Lowest week', tone: v.lowest && v.lowest.closing < v.buffer ? 'dn' : null, value: v.lowest ? <Derived name="Lowest projected cash" how={() => weekHow(v.weeks.find((w) => w.start === v.lowest!.week)!)}>{fmtUsd(v.lowest.closing)}</Derived> : <Nil />, note: v.lowest ? `week of ${fmtShortDay(v.lowest.week)}` : undefined },
        { label: 'Weeks below buffer', tone: v.shortfallWeeks ? 'dn' : null, value: <Derived name="Weeks below buffer" how={() => ({ title: 'Weeks below the buffer', value: fmtCount(v.shortfallWeeks), formula: `Weeks whose closing free cash is under the minimum buffer of ${fmtUsd(v.buffer)}.`, rows: v.weeks.filter((w) => w.belowBuffer).map((w) => ({ label: `Week of ${fmtDay(w.start)}`, value: fmtUsd(w.closing) })) })}>{fmtCount(v.shortfallWeeks)}</Derived> },
        { label: 'Liquidity coverage', tone: v.coverage.ratio != null && v.coverage.min != null && v.coverage.ratio < v.coverage.min ? 'dn' : null, value: v.coverage.ratio == null ? <Nil why="No unfunded commitments" /> : <Derived name="Liquidity coverage" how={() => ({ title: 'Liquidity coverage', value: fmtX(v.coverage.ratio), formula: '(Cash + facility availability) / unfunded borrower commitments.', rows: [{ label: 'Cash', value: fmtUsd(v.coverage.cash) }, { label: 'Facility availability', value: fmtUsd(v.coverage.availability) }, { label: 'Unfunded commitments', value: fmtUsd(v.coverage.unfunded) }, { label: 'Minimum', value: fmtX(v.coverage.min) }] })}>{fmtX(v.coverage.ratio)}</Derived>, note: v.coverage.min != null ? `min ${fmtX(v.coverage.min)}` : undefined },
      ]} />
      <Section title="Closing free cash, next 13 weeks" aside={<span>Select a week to see its flows</span>}>
        <Ladder weeks={v.weeks} buffer={v.buffer} onPick={setPicked} picked={picked} />
      </Section>
      {v.suggestions.length > 0 && (
        <Section title="To cover the shortfalls">
          <ul className="x-list">
            {v.suggestions.map((s) => (
              <li key={`${s.fundId}-${s.action}`}>
                <Derived name={`Shortfall of ${s.fund}`} how={() => ({ title: `${s.fund}: shortfall`, value: fmtUsd(s.shortfall), formula: 'The most the fund’s own closing cash falls below its buffer over the 13 weeks.' })}><b>{s.fund}</b> is short {fmtUsd(s.shortfall)} from the week of {fmtShortDay(s.week)}.</Derived>{' '}{s.text}{' '}
                {s.action === 'TRANSFER' && <button className="btn btn-sm" disabled={!editable} onClick={() => setDrafting({ fromId: s.fromId, toId: s.toId, kind: s.kind, amount: s.amount, date: s.week, reason: `Covers the forecast shortfall from the week of ${s.week}.`, affiliationId: s.affiliationId })}>Propose it</button>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title={`Week of ${fmtDay(week.start)}`} aside={<Derived name="Week closing" how={() => weekHow(week)}>Closing {fmtUsd(week.closing)}</Derived>}>
        <Table head={['Flow', 'Kind', 'Amount']} numeric={[2]} empty="No flows this week."
          rows={[...week.inflows, ...week.outflows].map((l) => [l.label, l.kind, <Derived key="a" name={l.label} how={() => ({ title: l.label, value: fmtUsd(l.amount), formula: `${l.kind}${l.domain === 'CASH_FORECAST' ? ': the fund’s quarterly forecast spread across the days of the quarter in this week' : ': dated in this week'}.`, rows: l.recordId && l.domain ? [{ label: l.label, value: fmtUsd(l.amount), bind: bind(l.recordId, l.domain, ...amountAttr(l.domain)) }] : [] })} className={l.amount < 0 ? 'x-dn' : 'x-up'}>{fmtUsd(l.amount)}</Derived>])} />
      </Section>
      <Section title="The quarters after">
        <Table head={['Quarter end', 'In', 'Out', 'Net', 'Closing']} numeric={[1, 2, 3, 4]} empty="No quarterly forecast after the 13 weeks."
          rows={v.quarters.map((q) => [fmtDay(q.quarterEnd), ...[q.in, q.out, q.net, q.closing].map((n, i) => <Derived key={i} name={`Quarter ${q.quarterEnd}`} how={() => ({ title: `Quarter ending ${fmtDay(q.quarterEnd)}`, value: fmtUsd(n), formula: 'From the funds’ quarterly cash forecast: interest, repayments and calls in; fundings, distributions, fees and facility paydowns out.' })}>{fmtUsd(n)}</Derived>)])} />
      </Section>
    </>
  );
}

function amountAttr(domain: string): [string, string] {
  switch (domain) {
    case 'CAPITAL_ACTIVITY': return ['ACTIVITY_AMOUNT', 'Amount'];
    case 'DEAL_FUNDING_PLAN': return ['FUNDING_CASH_AMOUNT', 'From Cash'];
    case 'EXPECTED_DRAW': return ['DRAW_AMOUNT', 'Our Share'];
    case 'FACILITY_DRAW': return ['FACDRAW_AMOUNT', 'Amount'];
    case 'FUND_TRANSFER': return ['XFER_AMOUNT', 'Amount'];
    case 'PAYMENT': return ['PAYMENT_AMOUNT', 'Amount'];
    default: return ['FORECAST_INTEREST', 'Interest Income'];
  }
}

// ---------- Investor capital ----------

export function InvestorsTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => investorView(ctx, scope), [ctx, scope]);
  const act = (id: string, code: string, name: string) => bind(id, 'CAPITAL_ACTIVITY', code, name);
  const actRows = (pred: (r: typeof v.rows[number]) => boolean, pick: (r: typeof v.rows[number]) => number | null) => v.rows.filter(pred).map((r) => ({ label: r.activity.name, sub: `${r.fund} · ${fmtDay(r.activity.date)}`, amount: pick(r), bind: act(r.activity.id, 'ACTIVITY_AMOUNT', 'Amount') }));
  return (
    <>
      <Facts items={[
        { label: 'Called to date', value: <Derived name="Called to date" how={() => ({ title: 'Called to date', value: fmtUsd(v.called), formula: 'Funded capital calls dated on or before the As Of date, across the funds in view.' })}>{fmtUsd(v.called)}</Derived> },
        { label: 'Outstanding', tone: v.outstanding ? 'dn' : null, value: <Derived name="Outstanding from investors" how={() => sumHow('Outstanding from investors', v.outstanding, 'The part of funded calls investors have not paid.', actRows((r) => (r.activity.outstanding ?? 0) > 0, (r) => r.activity.outstanding))}>{fmtUsd(v.outstanding)}</Derived> },
        { label: 'Upcoming calls', value: <Derived name="Upcoming calls" how={() => sumHow('Upcoming calls', v.upcomingCalls, 'Calls issued, scheduled or projected after the As Of date.', actRows((r) => r.activity.kind === 'CAPITAL_CALL' && r.activity.date >= ctx.asOf && r.activity.status !== 'FUNDED', (r) => r.activity.amount))}>{fmtUsd(v.upcomingCalls)}</Derived> },
        { label: 'Distributed to date', value: <Derived name="Distributed to date" how={() => ({ title: 'Distributed to date', value: fmtUsd(v.distributed), formula: 'Paid distributions dated on or before the As Of date.' })}>{fmtUsd(v.distributed)}</Derived> },
        { label: 'Declared', value: <Derived name="Declared distributions" how={() => sumHow('Declared distributions', v.declared, 'Distributions declared, scheduled or projected after the As Of date.', actRows((r) => r.activity.kind === 'DISTRIBUTION' && r.activity.date >= ctx.asOf && r.activity.status !== 'PAID', (r) => r.activity.amount))}>{fmtUsd(v.declared)}</Derived> },
      ]} />
      <Table head={['Date', 'Call or distribution', 'Fund', 'Status', 'Amount', 'Outstanding']} numeric={[4, 5]} empty="No capital activity in view in the last six months."
        rows={v.rows.slice(0, 80).map((r) => [
          <BoundOr key="d" target={act(r.activity.id, 'ACTIVITY_DATE', 'Activity Date')} value={r.activity.date} shown={fmtDay(r.activity.date)} />,
          <a key="n" className="x-rec" href={host.href(recordHref('CAPITAL_ACTIVITY', r.activity.id))}>{r.activity.name}</a>,
          r.fund,
          <Status key="s" code={r.activity.status} target={act(r.activity.id, 'ACTIVITY_STATUS', 'Status')} tone={r.pastDue ? 'breach' : r.activity.status === 'FUNDED' || r.activity.status === 'PAID' ? 'ok' : 'na'} text={r.pastDue ? 'Past due' : undefined} />,
          <Money key="a" target={act(r.activity.id, 'ACTIVITY_AMOUNT', 'Amount')} value={r.activity.amount} />,
          r.activity.outstanding ? <Money key="o" target={act(r.activity.id, 'ACTIVITY_OUTSTANDING', 'Outstanding')} value={r.activity.outstanding} className="x-dn" /> : <Nil key="o" why="Nothing outstanding" />,
        ])} />
    </>
  );
}

// ---------- Financing ----------

export function FinancingTab({ ctx, scope, onOpen }: { ctx: Ctx; scope: Scope; onOpen: (facilityId: string) => void }) {
  const v = useMemo(() => financingView(ctx, scope), [ctx, scope]);
  const F = (r: FacilityView, code: string, name: string) => bind(r.facility.id, 'CREDIT_FACILITY', code, name, r.facility.name);
  const bbHow = (r: FacilityView): Derivation => r.bb
    ? { title: `${r.facility.name}: borrowing base`, value: fmtUsd(r.borrowingBase), formula: 'Net eligible collateral × the weighted advance rate (the compliance engine’s test), plus principal collection cash, less the unfunded commitment reserve.', rows: [
      { label: 'Net eligible collateral', value: fmtUsd(r.bb.netEligible) }, { label: 'Weighted advance rate', value: fmtPct(r.bb.weightedRate, 2) },
      { label: 'Advance amount', value: fmtUsd(r.bb.advanceAmount) }, { label: 'Principal collection cash', value: fmtUsd(r.bb.principalCash) }, { label: 'Less unfunded reserve', value: fmtUsd(-r.bb.reserve) }] }
    : { title: `${r.facility.name}: borrowing base`, value: fmtUsd(r.borrowingBase), formula: r.bbSource === 'REPORTED' ? 'The borrowing base the lender last reported.' : 'No borrowing base: the commitment caps availability.', rows: [{ label: 'Reported borrowing base', value: fmtUsd(r.facility.reportedBorrowingBase), bind: F(r, 'FACILITY_BORROWING_BASE', 'Reported Borrowing Base') }] };
  return (
    <>
      <Facts items={[
        { label: 'Commitments', value: <Derived name="Facility commitments" how={() => sumHow('Facility commitments', v.commitment, 'Commitment of each facility in view.', v.rows.map((r) => ({ label: r.facility.name, sub: r.borrower, amount: r.facility.commitment, bind: F(r, 'FACILITY_COMMITMENT', 'Facility Commitment') })))}>{fmtUsd(v.commitment)}</Derived> },
        { label: 'Drawn', value: <Derived name="Facility drawn" how={() => sumHow('Drawn', v.drawn, 'Amount drawn on each facility.', v.rows.map((r) => ({ label: r.facility.name, sub: r.borrower, amount: r.facility.drawn, bind: F(r, 'FACILITY_DRAWN', 'Drawn') })))}>{fmtUsd(v.drawn)}</Derived> },
        { label: 'Available', value: <Derived name="Facility availability" how={() => sumHow('Available to draw', v.availability, 'min(commitment, borrowing base) − drawn, for each facility; a deficiency counts as none.', v.rows.map((r) => ({ label: r.facility.name, sub: r.borrower, amount: Math.max(0, r.availability) })))}>{fmtUsd(v.availability)}</Derived> },
        { label: 'Tests in breach', tone: v.breaches ? 'dn' : null, value: <Derived name="Facility tests in breach" how={() => ({ title: 'Facility tests in breach', value: fmtCount(v.breaches), formula: 'Facility tests at Breach in the compliance engine’s latest result for the As Of date.', rows: v.rows.flatMap((r) => r.tests.filter((t) => t.status === 'HARD_BREACH').map((t) => ({ label: `${r.facility.name}: ${t.ruleName}${t.group ? ` (${t.group})` : ''}`, value: 'Breach' }))) })}>{fmtCount(v.breaches)}</Derived>, note: v.watches ? `${v.watches} on watch` : undefined },
      ]} />
      <Table head={['Facility', 'Type', 'Commitment', 'Drawn', 'Borrowing base', 'Available', 'Use', 'Tests', 'Next report']} numeric={[2, 3, 4, 5, 6]} empty="No credit facility in view."
        rows={v.rows.map((r) => [
          <span key="n" className="x-name"><button type="button" className="x-link" onClick={() => onOpen(r.facility.id)}>{r.facility.name}</button><small>{r.borrower}{r.facility.lender ? ` · ${r.facility.lender}` : ''}</small></span>,
          <BoundOr key="t" target={F(r, 'FACILITY_TYPE', 'Facility Type')} value={r.facility.type} shown={label(r.facility.type)} />,
          <Money key="c" target={F(r, 'FACILITY_COMMITMENT', 'Facility Commitment')} value={r.facility.commitment} />,
          <Money key="d" target={F(r, 'FACILITY_DRAWN', 'Drawn')} value={r.facility.drawn} />,
          r.borrowingBase == null ? <Nil key="b" why="No borrowing base" /> : <Derived key="b" name={`${r.facility.name} borrowing base`} how={() => bbHow(r)}>{fmtUsd(r.borrowingBase)}{r.bbSource === 'REPORTED' ? ' (reported)' : ''}</Derived>,
          <Derived key="a" name={`${r.facility.name} availability`} className={r.availability < 0 ? 'x-dn' : undefined} how={() => ({ title: `${r.facility.name}: available`, value: fmtUsd(r.availability), formula: 'min(commitment, borrowing base) − drawn.', rows: [{ label: 'Commitment', value: fmtUsd(r.facility.commitment), bind: F(r, 'FACILITY_COMMITMENT', 'Facility Commitment') }, { label: 'Borrowing base', value: fmtUsd(r.borrowingBase) }, { label: 'Drawn', value: fmtUsd(r.facility.drawn), bind: F(r, 'FACILITY_DRAWN', 'Drawn') }] })}>{fmtUsd(r.availability)}</Derived>,
          <Derived key="u" name={`${r.facility.name} use`} how={() => ({ title: `${r.facility.name}: use`, value: fmtPct(r.utilisationPct), formula: 'Drawn over commitment.' })}>{fmtPct(r.utilisationPct)}</Derived>,
          r.unscored ? <span key="s" className="da-st na">Not scored</span> : r.breaches ? <Status key="s" code="HARD_BREACH" text={`${r.breaches} breach`} /> : r.watches ? <Status key="s" code="SOFT_BREACH" text={`${r.watches} watch`} /> : r.scored ? <Status key="s" code="PASS" text="All pass" /> : <Nil key="s" why="No facility tests" />,
          r.nextCertificate ? <BoundOr key="r" target={bind(r.nextCertificate.id, 'BB_CERTIFICATE', 'BBCERT_DUE_DATE', 'Due Date', r.nextCertificate.name)} value={r.nextCertificate.due} shown={fmtDay(r.nextCertificate.due)} /> : <Nil key="r" why="No report due" />,
        ])} />
    </>
  );
}

// ---------- Payments ----------

export function PaymentsTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => paymentsView(ctx, scope), [ctx, scope]);
  const PB = (r: PaymentRow, code: string, name: string) => bind(r.payment.id, 'PAYMENT', code, name, r.payment.name);
  const list = (pred: (r: PaymentRow) => boolean) => v.rows.filter(pred).map((r) => ({ label: r.payment.name, sub: r.issue ?? r.fund, amount: r.payment.amount, bind: PB(r, 'PAYMENT_AMOUNT', 'Amount') }));
  const columns: SurfaceGridColumn<PaymentRow>[] = [
    { id: 'date', header: 'Value date', value: (r) => r.payment.date, minWidth: 110, cell: (r) => <BoundOr target={PB(r, 'PAYMENT_VALUE_DATE', 'Value Date')} value={r.payment.date} shown={fmtDay(r.payment.date)} /> },
    { id: 'payment', header: 'Payment', value: (r) => r.payment.name, searchText: (r) => `${r.payment.beneficiary} ${r.payment.reference} ${r.fund}`, minWidth: 220, flex: 2, cell: (r) => (
      <span className="x-name"><a className="x-rec" href={host.href(recordHref('PAYMENT', r.payment.id))}>{r.payment.name}</a><small>{r.payment.beneficiary || '—'} · {r.account?.name ?? '—'}</small></span>
    ) },
    { id: 'kind', header: 'Kind', minWidth: 130, value: (r) => label(r.payment.kind), cell: (r) => <BoundOr target={PB(r, 'PAYMENT_KIND', 'Kind')} value={r.payment.kind} shown={label(r.payment.kind)} /> },
    { id: 'amount', header: 'Amount', kind: 'number', value: (r) => r.payment.amount, cell: (r) => <Money target={PB(r, 'PAYMENT_AMOUNT', 'Amount')} value={r.payment.amount} /> },
    { id: 'status', header: 'Status', value: (r) => label(r.payment.status), cell: (r) => <Status code={r.payment.status} target={PB(r, 'PAYMENT_BANK_STATUS', 'Status')} /> },
    { id: 'cutoff', header: 'Cut-off', minWidth: 90, value: (r) => r.payment.cutoff, cell: (r) => <BoundOr target={PB(r, 'PAYMENT_CUTOFF', 'Cut-off')} value={r.payment.cutoff} shown={r.payment.cutoff} /> },
    { id: 'for', header: 'Pays for', minWidth: 180, flex: 1.2, value: (r) => r.payment.source?.name ?? '', cell: (r) => (r.payment.source ? <a className="x-rec" href={host.href(recordHref(SOURCE_DOMAIN[r.payment.source.kind] ?? 'PAYMENT', r.payment.source.id))}>{r.payment.source.name}</a> : <Nil why="Not linked" />) },
    { id: 'issue', header: 'Issue', value: (r) => r.issue, minWidth: 200, cell: (r) => (r.issue
      ? <Derived name={`Issue with ${r.payment.name}`} className="x-dn" how={() => ({ title: r.payment.name, value: r.issue!, formula: 'From the payment’s status, value date and cut-off at the As Of date, and whether it is linked to what it pays for.', rows: [
        { label: 'Status', value: label(r.payment.status), bind: PB(r, 'PAYMENT_BANK_STATUS', 'Status') }, { label: 'Value date', value: fmtDay(r.payment.date), bind: PB(r, 'PAYMENT_VALUE_DATE', 'Value Date') },
        ...(r.payment.failure ? [{ label: 'Failure reason', value: r.payment.failure, bind: PB(r, 'PAYMENT_FAILURE_REASON', 'Failure Reason') }] : [])] })}>{r.issue}</Derived>
      : <Nil why="No issue" />) },
  ];
  return (
    <>
      <Facts items={[
        { label: 'Issues', tone: v.issues ? 'dn' : null, value: <Derived name="Payment issues" how={() => sumHow('Payment issues', sum(list((r) => Boolean(r.issue))), 'Failed or returned, past value date, due today, or not linked to what they pay for.', list((r) => Boolean(r.issue)))}>{fmtCount(v.issues)}</Derived> },
        { label: 'Failed or returned', tone: v.failed ? 'dn' : null, value: <Derived name="Failed payments" how={() => sumHow('Failed or returned', sum(list((r) => r.payment.status === 'FAILED' || r.payment.status === 'RETURNED')), 'Payments the bank failed or returned.', list((r) => r.payment.status === 'FAILED' || r.payment.status === 'RETURNED'))}>{fmtCount(v.failed)}</Derived> },
        { label: 'Due today', value: <Derived name="Payments due today" how={() => sumHow('Due today', sum(list((r) => r.payment.date === ctx.asOf && r.payment.status !== 'SETTLED')), 'Instructed or sent, value-dated today and not settled.', list((r) => r.payment.date === ctx.asOf && r.payment.status !== 'SETTLED'))}>{fmtCount(v.dueToday)}</Derived> },
        { label: 'In flight', value: <Derived name="Payments in flight" how={() => sumHow('In flight', (v.amounts.INSTRUCTED ?? 0) + (v.amounts.SENT ?? 0), 'Instructed or sent, not settled yet.', list((r) => r.payment.status === 'INSTRUCTED' || r.payment.status === 'SENT'))}>{fmtUsd((v.amounts.INSTRUCTED ?? 0) + (v.amounts.SENT ?? 0))}</Derived>, note: `${fmtCount((v.counts.INSTRUCTED ?? 0) + (v.counts.SENT ?? 0))} payments` },
        { label: 'Settled', value: <Derived name="Payments settled" how={() => sumHow('Settled', v.amounts.SETTLED ?? 0, 'Payments the bank has settled.', list((r) => r.payment.status === 'SETTLED'))}>{fmtUsd(v.amounts.SETTLED ?? 0)}</Derived>, note: `${fmtCount(v.counts.SETTLED ?? 0)} payments` },
      ]} />
      <host.Grid<PaymentRow>
        rows={v.rows}
        columns={columns}
        rowId={(r) => r.payment.id}
        search={{ placeholder: 'Search payments, beneficiaries and references', noun: ['payment', 'payments'] }}
        rowHeight={48}
        height="calc(100vh - 360px)"
        emptyMessage="No payment from the accounts in view."
      />
    </>
  );
}

const sum = (rows: Array<{ amount: number | null | undefined }>) => rows.reduce((t, r) => t + (r.amount ?? 0), 0);

// ---------- Cash reconciliation ----------

export function CashRecTab({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => cashRecView(ctx, scope), [ctx, scope]);
  const recHow = (r: typeof v.rows[number], what: string, value: string): Derivation => ({ title: `${r.fund}: ${what}`, value, formula: `From the fund’s cash reconciliation for the period ending ${fmtDay(r.rec.periodEnd)}, as fund reconciliation reads it.` });
  return (
    <>
      <Facts items={[
        { label: 'Open items', tone: v.openItems ? 'dn' : null, value: <Derived name="Open reconciliation items" how={() => ({ title: 'Open items', value: fmtCount(v.openItems), formula: 'Cash flows and bank transactions not yet paired, across the funds in view.', rows: v.rows.map((r) => ({ label: r.fund, value: fmtCount(r.rec.openFlows + r.rec.openTxns) })) })}>{fmtCount(v.openItems)}</Derived> },
        { label: 'Proposed to review', value: <Derived name="Proposed pairs" how={() => ({ title: 'Proposed pairs', value: fmtCount(v.proposed), formula: 'Pairs a match rule proposed that no one has approved.', rows: v.rows.map((r) => ({ label: r.fund, value: fmtCount(r.rec.proposed) })) })}>{fmtCount(v.proposed)}</Derived> },
        { label: 'Residual', tone: Math.abs(v.residual) > 1 ? 'dn' : null, value: <Derived name="Reconciliation residual" how={() => sumHow('Residual', v.residual, 'What is left between the books and the bank after matches and adjustments.', v.rows.map((r) => ({ label: r.fund, amount: r.rec.residual })))}>{fmtUsd(v.residual)}</Derived> },
        { label: 'Funds not tied', tone: v.untied ? 'dn' : null, value: <Derived name="Funds not tied" how={() => ({ title: 'Funds not tied', value: fmtCount(v.untied), formula: 'Funds whose books and bank do not agree for the period.', rows: v.rows.filter((r) => !r.rec.tied).map((r) => ({ label: r.fund, value: fmtUsd(r.rec.residual) })) })}>{fmtCount(v.untied)}</Derived> },
      ]} />
      <Table head={['Fund', 'Period end', 'Matched', 'Proposed', 'Open cash flows', 'Open bank items', 'Residual', 'Tied']} numeric={[2, 3, 4, 5, 6]} empty="No fund in view has a bank account to reconcile."
        rows={v.rows.map((r) => [
          <span key="f" className="x-name"><a className="x-rec" href={host.href(`/fund-rec/${r.rec.fundId}?tab=cash`)}>{r.fund}</a>{r.rec.error && <small className="x-dn">{r.rec.error}</small>}</span>,
          fmtDay(r.rec.periodEnd),
          <Derived key="m" name={`${r.fund} matched`} how={() => recHow(r, 'matched pairs', fmtCount(r.rec.matched))}>{fmtCount(r.rec.matched)}</Derived>,
          <Derived key="p" name={`${r.fund} proposed`} how={() => recHow(r, 'proposed pairs', fmtCount(r.rec.proposed))}>{fmtCount(r.rec.proposed)}</Derived>,
          <Derived key="o" name={`${r.fund} open cash flows`} how={() => recHow(r, 'open cash flows', `${fmtCount(r.rec.openFlows)} (${fmtUsd(r.rec.openFlowAmount)})`)}>{fmtCount(r.rec.openFlows)}</Derived>,
          <Derived key="t" name={`${r.fund} open bank items`} how={() => recHow(r, 'open bank transactions', `${fmtCount(r.rec.openTxns)} (${fmtUsd(r.rec.openTxnAmount)})`)}>{fmtCount(r.rec.openTxns)}</Derived>,
          <Derived key="r" name={`${r.fund} residual`} how={() => recHow(r, 'residual', fmtUsd(r.rec.residual))}>{fmtUsd(r.rec.residual)}</Derived>,
          <Flag key="tied" ok={r.rec.tied} yes="Tied" no="Not tied" name={`${r.fund} tied`} how={() => recHow(r, 'tied', r.rec.tied ? 'Tied' : 'Not tied')} />,
        ])} />
    </>
  );
}
