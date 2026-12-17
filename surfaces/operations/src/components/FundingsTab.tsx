'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { Ctx, type FundingRow, type Scope } from '../lib/view';
import { closingLines, dealFundingDesk, LINE_STATE_TEXT, toFund, type DealFunding, type FundingLine, type LineState, type Split } from '../lib/deal-funding';
import { approvePlan, setUpFunding } from '../lib/ops-writes';
import { fmtCount, fmtDay, fmtPct, fmtUsd, label } from '../lib/format';
import { bind, BoundOr, Derived, Facts, gridHeight, Money, Nil, Section, Spinner, Status, sumHow, type Derivation } from './common';
import { CommitmentsSection } from './PlanningTabs';

type Row = { id: string; deal: DealFunding; line: FundingLine | null };

const TONE: Record<LineState, string> = { NO_PLAN: 'breach', MISMATCH: 'breach', NOT_READY: 'near', READY: 'ok', FUNDED: 'ok', STALE: 'na', PIPELINE: 'na' };
const planBind = (line: FundingLine, code: string, name: string) => (line.plan ? bind(line.plan.id, 'DEAL_FUNDING_PLAN', code, name, line.plan.name) : null);
const sum = <T,>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((t, r) => t + pick(r), 0);

function allocatedHow(deal: DealFunding, line: FundingLine): Derivation {
  return {
    title: `${deal.deal}: allocated to ${line.fund}`, value: fmtUsd(line.allocated),
    formula: `What the deal page saved for ${line.holders.length > 1 ? 'the funds this plan pays for' : 'the fund'}, funded at close. Unfunded commitments (${fmtUsd(line.unfunded)}) are drawn later and are not part of the close.`,
    rows: line.holders.map((h) => ({ label: h.fund, sub: h.unfunded ? `plus ${fmtUsd(h.unfunded)} unfunded` : undefined, value: fmtUsd(h.atClose), bind: bind(h.proposals[0], 'POSITION', 'MARKET_VALUE', 'Market Value', `${deal.deal} · ${h.fund}`) })),
  };
}

function splitHow(title: string, split: Split, need: number): Derivation {
  return {
    title, value: fmtUsd(need),
    formula: 'Free cash first (unrestricted available less the buffer, less the cash parts of earlier fundings), then what the fund’s lines have left, then a capital call for the rest.',
    rows: [
      { label: 'Free cash left', value: fmtUsd(split.freeCash) },
      { label: 'Line availability left', sub: split.facilities.join(', ') || 'No facility', value: fmtUsd(split.lineAvailable) },
      { label: 'From cash', value: fmtUsd(split.cash) }, { label: 'From line', value: fmtUsd(split.line) }, { label: 'From call', value: fmtUsd(split.call) },
    ],
  };
}

/** Set up funding for the shares of one deal that have no plan, or a plan short of their allocation. */
function SetUpForm({ ctx, deal, onClose, onSaved }: { ctx: Ctx; deal: DealFunding; onClose: () => void; onSaved: () => void }) {
  const host = useSurfaceHost();
  const lines = deal.lines.filter((l) => l.proposal && (l.state === 'NO_PLAN' || l.state === 'MISMATCH'));
  const [splits, setSplits] = useState<Record<string, { cash: number; line: number; call: number }>>(() => Object.fromEntries(lines.map((l) => [l.key, { cash: l.proposal!.cash, line: l.proposal!.line, call: l.proposal!.call }])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const need = (l: FundingLine) => (l.plan ? Math.max(0, l.allocated - l.planned) : l.allocated);
  const off = lines.filter((l) => Math.abs(sum(Object.values(splits[l.key]), (v) => v) - need(l)) > 0.5);
  const edited = (l: FundingLine) => ['cash', 'line', 'call'].some((k) => Math.abs(splits[l.key][k as 'cash'] - l.proposal![k as 'cash']) > 0.005);
  const set = (key: string, part: 'cash' | 'line' | 'call', value: number) => setSplits((s) => ({ ...s, [key]: { ...s[key], [part]: value } }));
  return (
    <form className="x-form" role="dialog" aria-label={`Set up funding for ${deal.deal}`} onSubmit={async (event) => {
      event.preventDefault();
      if (off.length) return;
      setSaving(true); setError(null);
      for (const l of lines) {
        const failed = await setUpFunding(host, ctx, l, deal.deal, splits[l.key], edited(l));
        if (failed) { setSaving(false); setError(`${l.fund}: ${failed}`); return; }
      }
      setSaving(false);
      onSaved();
    }}>
      <h3 className="x-sechead"><span>Set up funding: {deal.deal}</span><span className="x-secaside">Close {fmtDay(deal.closeDate)}</span></h3>
      <p className="x-note">Each fund pays from free cash first, then its lines, then a capital call. Change any part before saving; each plan is saved as a draft.</p>
      <div className="x-frame">
        <table className="da-grid fit x-table">
          <thead><tr><th>Fund</th><th className="num">To fund</th><th className="num">From cash</th><th className="num">From line</th><th className="num">From call</th><th className="num">Left</th></tr></thead>
          <tbody>
            {lines.map((l) => {
              const left = need(l) - sum(Object.values(splits[l.key]), (v) => v);
              const how = () => splitHow(`${deal.deal}: how ${l.fund} pays`, l.proposal!, need(l));
              const input = (part: 'cash' | 'line' | 'call') => (
                <Derived name={`Proposed ${part} for ${l.fund}`} how={how}>
                  <input aria-label={`${l.fund} from ${part}`} type="number" min={0} step={1000} className="x-money" value={Math.round(splits[l.key][part] * 100) / 100} onChange={(e) => set(l.key, part, Number(e.target.value) || 0)} />
                </Derived>
              );
              return (
                <tr key={l.key}>
                  <td><span className="x-name"><b>{l.fund}</b>{!l.proposal!.canCall && splits[l.key].call > 0 && <small className="x-dn">No investor commitments recorded to call</small>}</span></td>
                  <td className="num"><Derived name={`${l.fund} to fund`} how={() => allocatedHow(deal, l)}>{fmtUsd(need(l))}</Derived></td>
                  <td className="num">{input('cash')}</td>
                  <td className="num">{input('line')}</td>
                  <td className="num">{input('call')}</td>
                  <td className={`num${Math.abs(left) > 0.5 ? ' x-dn' : ''}`}><Derived name={`${l.fund} left to fund`} how={() => ({ title: `${l.fund}: left`, value: fmtUsd(left), formula: 'To fund less cash, line and call. Must be nothing to save.' })}>{fmtUsd(left)}</Derived></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {off.length > 0 && <p className="x-error" role="alert">The parts must add up to what each fund has to fund: {off.map((l) => l.fund).join(', ')}.</p>}
      {error && <p className="x-error" role="alert">{error}</p>}
      <div className="x-acts">
        <button type="submit" className="btn btn-sm btn-primary" disabled={saving || off.length > 0}>{saving ? <><Spinner />Saving…</> : `Save ${lines.length} draft plan${lines.length === 1 ? '' : 's'}`}</button>
        <button type="button" className="btn btn-sm" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

export function FundingsTab({ ctx, scope, editable, onSaved }: { ctx: Ctx; scope: Scope; editable: boolean; onSaved: () => void }) {
  const host = useSurfaceHost();
  const desk = useMemo(() => dealFundingDesk(ctx, scope), [ctx, scope]);
  const [setting, setSetting] = useState<string | null>(null);
  const [approving, setApproving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settingDeal = desk.deals.find((d) => d.dealId === setting) ?? null;

  const rows: Row[] = useMemo(() => desk.deals.flatMap((deal) => [
    { id: `deal:${deal.dealId}`, deal, line: null },
    ...deal.lines.map((line) => ({ id: `line:${line.key}`, deal, line })),
  ]), [desk]);

  const approve = async (line: FundingLine) => {
    if (!line.plan) return;
    setApproving(line.plan.id); setError(null);
    const failed = await approvePlan(host, ctx, line.plan.id);
    setApproving(null);
    if (failed) setError(`${line.fund}: ${failed}`); else onSaved();
  };

  const dealSum = (deal: DealFunding, title: string, pick: (l: FundingLine) => number, code: string, name: string) => (
    <Derived name={`${deal.deal} ${title}`} how={() => sumHow(`${deal.deal}: ${title}`, sum(deal.lines, pick), `Added up over the funds’ lines for the deal.`, deal.lines.map((l) => ({ label: l.fund, amount: pick(l), bind: planBind(l, code, name) })))}>{fmtUsd(sum(deal.lines, pick))}</Derived>
  );
  const lineHow = (deal: DealFunding, l: FundingLine): Derivation => ({
    title: `${deal.deal}: ${l.fund}`, value: LINE_STATE_TEXT[l.state],
    formula: l.state === 'PIPELINE' ? 'The deal’s allocation is not confirmed yet; nothing is set up until it is.'
      : l.state === 'NO_PLAN' ? 'The allocation is confirmed and no funding plan says how this fund pays for it.'
        : l.state === 'MISMATCH' ? `The plan (${fmtUsd(l.planned)}) does not match the allocation (${fmtUsd(l.allocated)}).`
          : l.state === 'STALE' ? `The close date passed more than two weeks ago and the plan is not funded.`
            : 'Every check must pass.',
    rows: l.row?.checks.map((c) => ({ label: c.label, sub: c.note, value: c.ok ? 'Pass' : 'Fail' })) ?? [],
  });

  const columns: SurfaceGridColumn<Row>[] = [
    { id: 'name', header: 'Deal and fund', value: (r) => (r.line ? `${r.deal.deal} ${r.line.fund}` : r.deal.deal), searchText: (r) => r.deal.lines.map((l) => l.fund).join(' '), minWidth: 190, flex: 2, cell: (r) => (r.line
      ? <span className="x-name">{r.line.plan ? <a className="x-rec" href={host.href(`/funding-plans/${r.line.plan.id}`)}>{r.line.fund}</a> : <span>{r.line.fund}</span>}{(r.line.holders.length > 1 || (r.line.holders[0] && r.line.holders[0].fundId !== r.line.fundId)) && <small>Pays for {r.line.holders.map((h) => h.fund).join(', ')}</small>}</span>
      : <span className="x-name"><a className="x-rec" href={host.href(`/deals/${r.deal.dealId}`)}><b>{r.deal.deal}</b></a><small>{r.deal.confirmed ? 'Allocation confirmed' : 'Allocation not confirmed'}{r.deal.stage ? ` · ${label(r.deal.stage)}` : ''}</small></span>) },
    { id: 'close', header: 'Close', value: (r) => r.deal.closeDate || null, minWidth: 112, cell: (r) => (r.line ? <span className="x-quiet">{r.line.plan ? label(r.line.plan.status) : 'No plan'}</span>
      : r.deal.closeDate ? <span className="x-name"><BoundOr target={bind(r.deal.dealId, 'DEAL', 'DEAL_TARGET_CLOSE_DATE', 'Target Close Date', r.deal.deal)} value={r.deal.closeDate} shown={fmtDay(r.deal.closeDate)} /><small><Derived name={`${r.deal.deal} days to close`} how={() => ({ title: `${r.deal.deal}: business days to close`, value: String(r.deal.daysToClose), formula: 'Weekdays from the As Of date to the target close date; negative once it has passed.' })}>{r.deal.daysToClose != null && r.deal.daysToClose >= 0 ? `${r.deal.daysToClose} business days` : 'Passed'}</Derived></small></span>
        : <Nil why="No target close date" />) },
    { id: 'allocated', minWidth: 92, header: 'Allocated', kind: 'number', value: (r) => (r.line ? r.line.allocated : r.deal.allocated), cell: (r) => (r.line
      ? (r.line.holders.length ? <Derived name={`${r.line.fund} allocated`} how={() => allocatedHow(r.deal, r.line!)}>{fmtUsd(r.line.allocated)}</Derived> : <Nil why="No allocation saved for this fund" />)
      : <Derived name={`${r.deal.deal} allocated`} how={() => sumHow(`${r.deal.deal}: allocated`, r.deal.allocated, 'What the deal page saved for each fund in view, funded at close.', r.deal.lines.map((l) => ({ label: l.fund, amount: l.allocated })))}>{fmtUsd(r.deal.allocated)}</Derived>) },
    { id: 'cash', minWidth: 92, header: 'From cash', kind: 'number', value: (r) => (r.line ? r.line.plan?.cash ?? null : sum(r.deal.lines, (l) => l.plan?.cash ?? 0)), cell: (r) => (r.line ? (r.line.plan ? <Money target={planBind(r.line, 'FUNDING_CASH_AMOUNT', 'From Cash')} value={r.line.plan.cash} /> : <Nil why="No plan" />) : dealSum(r.deal, 'from cash', (l) => l.plan?.cash ?? 0, 'FUNDING_CASH_AMOUNT', 'From Cash')) },
    { id: 'line', minWidth: 92, header: 'From line', kind: 'number', value: (r) => (r.line ? r.line.plan?.line ?? null : sum(r.deal.lines, (l) => l.plan?.line ?? 0)), cell: (r) => (r.line ? (r.line.plan ? <Money target={planBind(r.line, 'FUNDING_LINE_AMOUNT', 'From Leverage Line')} value={r.line.plan.line} /> : <Nil why="No plan" />) : dealSum(r.deal, 'from the line', (l) => l.plan?.line ?? 0, 'FUNDING_LINE_AMOUNT', 'From Leverage Line')) },
    { id: 'call', minWidth: 92, header: 'From call', kind: 'number', value: (r) => (r.line ? r.line.plan?.call ?? null : sum(r.deal.lines, (l) => l.plan?.call ?? 0)), cell: (r) => (r.line ? (r.line.plan ? <Money target={planBind(r.line, 'FUNDING_CALL_AMOUNT', 'From Capital Call')} value={r.line.plan.call} /> : <Nil why="No plan" />) : dealSum(r.deal, 'from calls', (l) => l.plan?.call ?? 0, 'FUNDING_CALL_AMOUNT', 'From Capital Call')) },
    { id: 'gap', minWidth: 92, header: 'Not covered', kind: 'number', value: (r) => (r.line ? (r.line.plan ? r.line.gap : r.line.allocated) : sum(r.deal.lines, (l) => (l.plan ? l.gap ?? 0 : l.allocated))), cell: (r) => {
      const value = r.line ? (r.line.plan ? r.line.gap ?? 0 : r.line.allocated) : sum(r.deal.lines, (l) => (l.plan ? l.gap ?? 0 : l.allocated));
      const how = (): Derivation => ({ title: `${r.deal.deal}${r.line ? `: ${r.line.fund}` : ''}: not covered`, value: fmtUsd(value), formula: 'Allocated less what the funding plan pays (cash plus line plus call); all of it when there is no plan.', rows: (r.line ? [r.line] : r.deal.lines).map((l) => ({ label: l.fund, sub: l.plan ? `Plan ${fmtUsd(l.planned)}` : 'No plan', value: fmtUsd(l.plan ? l.gap ?? 0 : l.allocated) })) });
      return <Derived name="Not covered" className={Math.abs(value) > 1 && r.deal.confirmed ? 'x-dn' : undefined} how={how}>{fmtUsd(value)}</Derived>;
    } },
    { id: 'state', header: 'Status', value: (r) => LINE_STATE_TEXT[r.line ? r.line.state : r.deal.state], minWidth: 146, cell: (r) => (r.line
      ? <Derived name={`${r.line.fund} status`} how={() => lineHow(r.deal, r.line!)}><span className={`da-st ${TONE[r.line.state]}`}>{r.line.state === 'NOT_READY' ? `${r.line.row?.checks.filter((c) => !c.ok).length ?? 0} to do` : LINE_STATE_TEXT[r.line.state]}</span></Derived>
      : <Derived name={`${r.deal.deal} status`} how={() => ({ title: `${r.deal.deal}: status`, value: LINE_STATE_TEXT[r.deal.state], formula: 'The status of the fund furthest from funded.', rows: r.deal.lines.map((l) => ({ label: l.fund, value: LINE_STATE_TEXT[l.state] })) })}><span className={`da-st ${TONE[r.deal.state]}`}>{LINE_STATE_TEXT[r.deal.state]}</span></Derived>) },
    { id: 'act', header: 'Action', value: () => null, minWidth: 132, cell: (r) => {
      if (!editable) return <Nil why="You can view only" />;
      if (!r.line) return r.deal.confirmed && r.deal.toSetUp ? <button type="button" className="btn btn-sm btn-primary" onClick={() => setSetting(r.deal.dealId)}>Set up funding</button> : <Nil why="Nothing to set up" />;
      if (r.line.plan?.status === 'DRAFT' && r.deal.confirmed && r.line.state !== 'STALE') return <button type="button" className="btn btn-sm" disabled={approving === r.line.plan.id} onClick={() => void approve(r.line!)}>{approving === r.line.plan.id ? 'Saving…' : 'Approve'}</button>;
      return <Nil why="Nothing to do here" />;
    } },
  ];

  const toSetUp = desk.deals.filter((d) => d.confirmed).flatMap((d) => d.lines.filter((l) => l.state === 'NO_PLAN' || l.state === 'MISMATCH').map((l) => ({ d, l })));
  const notReady = desk.deals.flatMap((d) => d.lines.filter((l) => l.state === 'NOT_READY').map((l) => ({ d, l })));
  const pipeline = desk.deals.filter((d) => !d.confirmed);
  const closing = (days: number) => closingLines(desk.deals, ctx.asOf, days).map(({ deal: d, line: l }) => ({ label: `${d.deal} (${l.fund})`, sub: `Close ${fmtDay(d.closeDate)} · ${LINE_STATE_TEXT[l.state]}`, amount: toFund(l) }));

  return (
    <>
      <Facts items={[
        { label: 'To set up', tone: desk.toSetUp ? 'dn' : null, value: <Derived name="Shares to set up" how={() => ({ title: 'Confirmed allocations to set up', value: fmtCount(desk.toSetUp), formula: 'Funds’ shares of deals whose allocation is confirmed with no funding plan, or a plan that does not match the allocation.', rows: toSetUp.map(({ d, l }) => ({ label: `${d.deal}: ${l.fund}`, sub: LINE_STATE_TEXT[l.state], value: fmtUsd(l.plan ? l.gap : l.allocated) })) })}>{fmtCount(desk.toSetUp)}</Derived> },
        { label: 'Not ready', tone: desk.notReady ? 'dn' : null, value: <Derived name="Plans not ready" how={() => ({ title: 'Funding plans not ready', value: fmtCount(desk.notReady), formula: 'Plans with at least one check failing: approved, cash covers, line notice, call notice, payment instructed.', rows: notReady.map(({ d, l }) => ({ label: `${d.deal}: ${l.fund}`, sub: l.row?.checks.filter((c) => !c.ok).map((c) => c.label).join(', '), value: fmtDay(d.closeDate) })) })}>{fmtCount(desk.notReady)}</Derived> },
        { label: 'Closing in 7 days', value: <Derived name="Closing in 7 days" how={() => sumHow('Confirmed shares closing in the next 7 days', desk.closing7, 'Each confirmed fund share not yet funded whose deal closes within 7 days of the As Of date: its funding plan, or its allocation where that is larger or there is no plan.', closing(7))}>{fmtUsd(desk.closing7)}</Derived> },
        { label: 'Closing in 30 days', value: <Derived name="Closing in 30 days" how={() => sumHow('Confirmed shares closing in the next 30 days', desk.closing30, 'Each confirmed fund share not yet funded whose deal closes within 30 days of the As Of date: its funding plan, or its allocation where that is larger or there is no plan.', closing(30))}>{fmtUsd(desk.closing30)}</Derived> },
        { label: 'Pipeline', value: <Derived name="Pipeline allocations" how={() => sumHow('Allocated, not confirmed', desk.pipeline, `Deals allocated on the deal page and not yet confirmed, closing within the next 120 days or undated.`, pipeline.map((d) => ({ label: d.deal, sub: d.closeDate ? `Close ${fmtDay(d.closeDate)}` : 'No close date', amount: d.allocated })))}>{fmtUsd(desk.pipeline)}</Derived>, note: `${fmtCount(desk.pipelineDeals)} deal${desk.pipelineDeals === 1 ? '' : 's'}` },
      ]} />
      {settingDeal && <SetUpForm key={settingDeal.dealId} ctx={ctx} deal={settingDeal} onClose={() => setSetting(null)} onSaved={() => { setSetting(null); onSaved(); }} />}
      {error && <p className="x-error" role="alert">{error}</p>}
      <Section title="Deals to fund">
        <host.Grid<Row>
          rows={rows}
          columns={columns}
          rowId={(r) => r.id}
          parentId={(r) => (r.line ? `deal:${r.deal.dealId}` : null)}
          search={{ placeholder: 'Search deals and funds', noun: ['row', 'rows'] }}
          rowHeight={48}
          height="calc(100vh - 380px)"
          emptyMessage="No deal in view is allocated or has a funding plan to work."
        />
      </Section>
      <DelayedDraws rows={desk.delayedDraws} />
      <CommitmentsSection ctx={ctx} scope={scope} />
    </>
  );
}

/** Each fund's share of the projected delayed draws on what it holds. */
function DelayedDraws({ rows }: { rows: FundingRow[] }) {
  const host = useSurfaceHost();
  const draw = (r: FundingRow, code: string, name: string) => bind(r.id.split('|')[0], 'EXPECTED_DRAW', code, name);
  const columns: SurfaceGridColumn<FundingRow>[] = [
    { id: 'date', header: 'Date', value: (r) => r.date || null, minWidth: 110, cell: (r) => <BoundOr target={draw(r, 'DRAW_DATE', 'Date')} value={r.date} shown={fmtDay(r.date)} /> },
    { id: 'deal', header: 'Deal and fund', value: (r) => `${r.deal} ${r.fund}`, minWidth: 220, flex: 2, cell: (r) => <span className="x-name">{r.dealId ? <a className="x-rec" href={host.href(`/deals/${r.dealId}`)}>{r.deal}</a> : <b>{r.deal}</b>}<small>{r.fund}</small></span> },
    { id: 'amount', header: 'This fund’s share', kind: 'number', value: (r) => r.amount, cell: (r) => <Derived name={`Delayed draw share of ${r.deal}`} how={() => ({ title: `${r.deal}: ${r.fund}`, value: fmtUsd(r.amount), formula: 'Our share of the projected draw times this fund’s share of what our funds hold in the tranche.', rows: [{ label: 'Projected draw, our share', value: fmtUsd(r.amount / (r.share || 1)), bind: draw(r, 'DRAW_AMOUNT', 'Our Share') }, { label: 'This fund’s share', value: fmtPct((r.share ?? 0) * 100, 1) }] })}>{fmtUsd(r.amount)}</Derived> },
    { id: 'status', header: 'Status', value: (r) => label(r.status), cell: (r) => <Status code={r.status} target={draw(r, 'DRAW_STATUS', 'Status')} tone="na" /> },
    { id: 'ready', header: 'Ready', value: (r) => (r.ready ? 'Ready' : 'Not ready'), cell: (r) => <Derived name={`Readiness of ${r.deal}`} how={() => ({ title: `Is the ${r.deal} draw ready?`, value: r.ready ? 'Ready' : 'Not ready', formula: 'Every check must pass.', rows: r.checks.map((c) => ({ label: c.label, sub: c.note, value: c.ok ? 'Pass' : 'Fail' })) })}><span className={`da-st ${r.ready ? 'ok' : 'breach'}`}>{r.ready ? 'Ready' : `${r.checks.filter((c) => !c.ok).length} to do`}</span></Derived> },
  ];
  if (!rows.length) return null;
  return (
    <Section title="Delayed draws">
      <host.Grid<FundingRow> rows={rows} columns={columns} rowId={(r) => r.id} rowHeight={44} height={gridHeight(rows.length, 44, 'min(360px, calc(100vh - 380px))')} emptyMessage="No delayed draw projected." />
    </Section>
  );
}
