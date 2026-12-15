'use client';

import { useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { SurfaceGridColumn } from '@tapestrai/surface-sdk';
import { Ctx, investorView, type Scope } from '../lib/view';
import { CALL_PARTS, callPlan, callsDesk, type CallLine, type CallOptions, type CallPart, type CallPlan, type InvestorShare } from '../lib/calls';

/** The choices made on a fund's call, kept by the page so the assistant reads the call as shown. */
export type CallChoices = CallOptions & { fundId: string; leaveOut: CallPart[] };
import { scheduleCall } from '../lib/ops-writes';
import { recordHref } from '../lib/routes';
import { fmtCount, fmtDay, fmtPct, fmtUsd, label } from '../lib/format';
import { bind, BoundOr, Derived, Facts, gridHeight, Money, Nil, Section, Spinner, Status, sumHow, type Derivation } from './common';

const STATE_TEXT: Record<CallPlan['state'], string> = { TO_SCHEDULE: 'To schedule', SCHEDULED: 'Scheduled', NOTHING: 'Nothing to call' };
/** Short grid headers for the call parts; the full name is in each figure's right-click. */
const SHORT: Record<string, string> = { FUNDING: 'Fundings', MANAGEMENT_FEE: 'Fees', FUND_EXPENSES: 'Expenses' };
const STATE_TONE: Record<CallPlan['state'], string> = { TO_SCHEDULE: 'near', SCHEDULED: 'ok', NOTHING: 'na' };

const lineRows = (lines: CallLine[]) => lines.map((l) => ({
  label: l.label, sub: `${l.sub}${l.share < 0.9999 ? ` · ${fmtPct(l.share * 100, 1)} of ${fmtUsd(l.whole)}` : ''}`, amount: l.amount,
  bind: l.recordId && l.domain && l.attr ? bind(l.recordId, l.domain, l.attr[0], l.attr[1]) : null,
}));

export function callAmountHow(p: CallPlan): Derivation {
  return {
    title: `${p.fund}: call of ${fmtDay(p.callDate)}`, value: fmtUsd(p.amount),
    formula: `What it pays for from the As Of date to ${fmtDay(p.coversThrough)}, less the free cash put toward it, less calls already scheduled in that window.`,
    rows: [
      ...p.parts.map((x) => ({ label: x.label, sub: x.included ? undefined : 'Left out', value: fmtUsd(x.included ? x.amount : 0) })),
      { label: 'Less cash on hand', value: fmtUsd(-p.cashApplied) },
      { label: 'Less calls already scheduled', value: fmtUsd(-p.scheduledAmount) },
    ],
  };
}

const noticeHow = (p: CallPlan): Derivation => ({
  title: `${p.fund}: notice date`, value: p.noticeDate ? fmtDay(p.noticeDate) : 'Not set',
  formula: p.noticeDays != null ? `The call date less the fund’s Capital Call Notice of ${p.noticeDays} business days.${p.noticeLate ? ` That has passed: the earliest call date noticed today is ${fmtDay(p.earliestCallDate)}.` : ''}` : 'No Capital Call Notice (days) is set on the fund or a fund above it.',
  rows: [{ label: 'Capital Call Notice (days)', value: p.noticeDays != null ? String(p.noticeDays) : '—', bind: bind(p.fundId, 'FUND', 'FUND_CALL_NOTICE_DAYS', 'Capital Call Notice (days)', p.fund) }],
});

/** Every calling fund in view, side by side. */
function CallsBoard({ ctx, scope, onSelectFund }: { ctx: Ctx; scope: Scope; onSelectFund: (fundId: string) => void }) {
  const desk = useMemo(() => callsDesk(ctx, scope), [ctx, scope]);
  const host = useSurfaceHost();
  const columns: SurfaceGridColumn<CallPlan>[] = [
    { id: 'fund', header: 'Fund', value: (p) => p.fund, minWidth: 200, flex: 2, cell: (p) => <span className="x-name"><button type="button" className="x-linkbtn" onClick={() => onSelectFund(p.fundId)} title="Build this fund’s call">{p.fund}</button><small>{p.callDateWhy}</small></span> },
    { id: 'date', header: 'Call date', value: (p) => p.callDate, minWidth: 112, cell: (p) => <Derived name={`${p.fund} call date`} how={() => ({ title: `${p.fund}: call date`, value: fmtDay(p.callDate), formula: p.callDateWhy })}>{fmtDay(p.callDate)}</Derived> },
    { id: 'notice', header: 'Notice by', value: (p) => p.noticeDate, minWidth: 112, cell: (p) => <Derived name={`${p.fund} notice date`} className={p.noticeLate && p.state === 'TO_SCHEDULE' ? 'x-dn' : undefined} how={() => noticeHow(p)}>{p.noticeDate ? fmtDay(p.noticeDate) : 'Not set'}</Derived> },
    ...CALL_PARTS.slice(0, 3).map((part): SurfaceGridColumn<CallPlan> => ({ id: part.key, header: SHORT[part.key], kind: 'number', value: (p) => p.parts.find((x) => x.part === part.key)?.amount ?? 0, cell: (p) => {
      const amount = p.parts.find((x) => x.part === part.key)?.amount ?? 0;
      return <Derived name={`${p.fund} ${part.label}`} how={() => sumHow(`${p.fund}: ${part.label.toLowerCase()}`, amount, part.note, lineRows(p.lines.filter((l) => l.part === part.key)))}>{fmtUsd(amount)}</Derived>;
    } })),
    { id: 'line', header: 'Sub line', kind: 'number', value: (p) => (p.parts.find((x) => x.part === 'LINE_PAYDOWN')?.amount ?? 0) + (p.parts.find((x) => x.part === 'LINE_COST')?.amount ?? 0), cell: (p) => {
      const lines = p.lines.filter((l) => l.part === 'LINE_PAYDOWN' || l.part === 'LINE_COST');
      const amount = lines.reduce((t, l) => t + l.amount, 0);
      return <Derived name={`${p.fund} line paydown`} how={() => sumHow(`${p.fund}: subscription line`, amount, 'Paydown of what is drawn and will be drawn on the subscription line, and its interest and fees, in the window.', lineRows(lines))}>{fmtUsd(amount)}</Derived>;
    } },
    { id: 'amount', header: 'To call', kind: 'number', value: (p) => p.amount, cell: (p) => <Derived name={`${p.fund} call amount`} how={() => callAmountHow(p)}><b>{fmtUsd(p.amount)}</b></Derived> },
    { id: 'state', header: 'Status', minWidth: 130, value: (p) => STATE_TEXT[p.state], cell: (p) => <Derived name={`${p.fund} call status`} how={() => ({ title: `${p.fund}: status`, value: STATE_TEXT[p.state], formula: 'To schedule when there is an amount to call; Scheduled when calls already scheduled cover the window.', rows: p.scheduled.map((a) => ({ label: a.name, sub: fmtDay(a.date), value: fmtUsd(a.amount), bind: bind(a.id, 'CAPITAL_ACTIVITY', 'ACTIVITY_AMOUNT', 'Amount') })) })}><span className={`da-st ${STATE_TONE[p.state]}`}>{STATE_TEXT[p.state]}</span></Derived> },
  ];
  return (
    <>
      <Facts items={[
        { label: 'To call', value: <Derived name="To call across funds" how={() => sumHow('To call across funds', desk.toCall, 'The next call of each fund in view that has one to schedule.', desk.plans.filter((p) => p.state === 'TO_SCHEDULE').map((p) => ({ label: p.fund, sub: fmtDay(p.callDate), amount: p.amount })))}>{fmtUsd(desk.toCall)}</Derived>, note: `${fmtCount(desk.toSchedule)} fund${desk.toSchedule === 1 ? '' : 's'}` },
        { label: 'Notice due soon', tone: desk.noticeSoon ? 'dn' : null, value: <Derived name="Notices due soon" how={() => ({ title: 'Call notices due within five business days', value: fmtCount(desk.noticeSoon), formula: 'Calls still to schedule whose notice date is within five business days of the As Of date, or has passed.', rows: desk.plans.filter((p) => p.state === 'TO_SCHEDULE' && p.noticeDate).map((p) => ({ label: p.fund, value: fmtDay(p.noticeDate) })) })}>{fmtCount(desk.noticeSoon)}</Derived> },
        { label: 'Already scheduled', value: <Derived name="Calls scheduled" how={() => sumHow('Calls already scheduled', desk.scheduledAmount, 'Calls issued, scheduled or projected in each fund’s window.', desk.plans.flatMap((p) => p.scheduled.map((a) => ({ label: `${p.fund}: ${a.name}`, sub: fmtDay(a.date), amount: a.amount, bind: bind(a.id, 'CAPITAL_ACTIVITY', 'ACTIVITY_AMOUNT', 'Amount') }))))}>{fmtUsd(desk.scheduledAmount)}</Derived> },
        { label: 'Outstanding from investors', tone: desk.outstanding ? 'dn' : null, value: <Derived name="Outstanding from investors" how={() => ({ title: 'Outstanding from investors', value: fmtUsd(desk.outstanding), formula: 'The part of funded calls investors have not paid, for the funds in view.' })}>{fmtUsd(desk.outstanding)}</Derived> },
      ]} />
      <Section title="Next call by fund">
        <host.Grid<CallPlan> rows={desk.plans} columns={columns} rowId={(p) => p.fundId} rowHeight={48} height={gridHeight(desk.plans.length, 48, 'calc(100vh - 380px)')} emptyMessage="No fund in view records investor commitments to call." />
      </Section>
    </>
  );
}

/** One calling fund's next call, built up line by line, with its investors. */
function CallBuilder({ ctx, fundId, editable, options, onOptions, onSaved }: { ctx: Ctx; fundId: string; editable: boolean; options: CallChoices | null; onOptions: (next: CallChoices) => void; onSaved: () => void }) {
  const host = useSurfaceHost();
  const base = useMemo(() => callPlan(ctx, fundId), [ctx, fundId]);
  const mine = options && options.fundId === fundId ? options : null;
  const callDate = mine?.callDate || base.callDate;
  const coversThrough = mine?.coversThrough || base.coversThrough;
  const leaveOut = useMemo(() => mine?.leaveOut ?? [], [mine]);
  const netCash = mine?.netCash ?? true;
  const choose = (next: Partial<CallChoices>) => onOptions({ fundId, callDate, coversThrough, leaveOut, netCash, ...next });
  const setCallDate = (v: string) => choose({ callDate: v });
  const setCoversThrough = (v: string) => choose({ coversThrough: v });
  const setNetCash = (v: boolean) => choose({ netCash: v });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const p = useMemo(() => callPlan(ctx, fundId, { callDate, coversThrough, leaveOut, netCash }), [ctx, fundId, callDate, coversThrough, leaveOut, netCash]);
  const toggle = (part: CallPart) => choose({ leaveOut: leaveOut.includes(part) ? leaveOut.filter((x) => x !== part) : [...leaveOut, part] });

  const investorColumns: SurfaceGridColumn<InvestorShare>[] = [
    { id: 'investor', header: 'Investor', value: (i) => i.commitment.investor, minWidth: 220, flex: 2, cell: (i) => <span className="x-name">{i.commitment.investorId ? <a className="x-rec" href={host.href(`/investors/${i.commitment.investorId}`)}>{i.commitment.investor}</a> : <b>{i.commitment.investor}</b>}<small><a className="x-rec" href={host.href(`/investor-commitments/${i.commitment.id}`)}>Commitment{i.commitment.date ? ` since ${fmtDay(i.commitment.date)}` : ''}</a></small></span> },
    { id: 'commitment', header: 'Commitment', kind: 'number', value: (i) => i.commitment.amount, cell: (i) => <Money target={bind(i.commitment.id, 'INVESTOR_COMMITMENT', 'COMMITMENT_AMOUNT', 'Commitment Amount', i.commitment.name)} value={i.commitment.amount} /> },
    { id: 'share', header: 'Share', kind: 'number', value: (i) => i.sharePct, cell: (i) => <Derived name={`${i.commitment.investor} share`} how={() => ({ title: `${i.commitment.investor}: share of the call`, value: fmtPct(i.sharePct, 2), formula: 'Their commitment over every commitment to the fund.' })}>{fmtPct(i.sharePct, 2)}</Derived> },
    { id: 'call', header: 'This call', kind: 'number', value: (i) => i.amount, cell: (i) => <Derived name={`${i.commitment.investor} call`} how={() => ({ title: `${i.commitment.investor}: this call`, value: fmtUsd(i.amount), formula: `The call (${fmtUsd(p.amount)}) times their share (${fmtPct(i.sharePct, 2)}).` })}>{fmtUsd(i.amount)}</Derived> },
    { id: 'unfunded', header: 'Uncalled', kind: 'number', value: (i) => i.unfunded, cell: (i) => <Derived name={`${i.commitment.investor} uncalled`} how={() => ({ title: `${i.commitment.investor}: uncalled`, value: fmtUsd(i.unfunded), formula: `Their commitment times the share of the fund’s commitments not yet called (${fmtUsd(p.uncalled)} of ${fmtUsd(p.commitments)}).` })}>{fmtUsd(i.unfunded)}</Derived> },
    { id: 'pastDue', header: 'Past due', kind: 'number', value: (i) => i.commitment.pastDue, cell: (i) => (i.commitment.pastDue ? <Money className="x-dn" target={bind(i.commitment.id, 'INVESTOR_COMMITMENT', 'COMMITMENT_PAST_DUE', 'Past Due', i.commitment.name)} value={i.commitment.pastDue} /> : i.pastDue ? <Status code={i.commitment.status} tone="breach" target={bind(i.commitment.id, 'INVESTOR_COMMITMENT', 'COMMITMENT_STATUS', 'Status', i.commitment.name)} /> : <Nil why="Nothing past due" />) },
  ];

  return (
    <>
      <Facts items={[
        { label: 'To call', value: <Derived name="Call amount" how={() => callAmountHow(p)}>{fmtUsd(p.amount)}</Derived>, note: STATE_TEXT[p.state] },
        { label: 'Call date', value: <Derived name="Call date" how={() => ({ title: `${p.fund}: call date`, value: fmtDay(p.callDate), formula: p.callDateWhy })}>{fmtDay(p.callDate)}</Derived> },
        { label: 'Notice by', tone: p.noticeLate ? 'dn' : null, value: <Derived name="Notice date" how={() => noticeHow(p)}>{p.noticeDate ? fmtDay(p.noticeDate) : 'Not set'}</Derived>, note: p.noticeLate ? `Earliest call with notice ${fmtDay(p.earliestCallDate)}` : undefined },
        { label: 'Uncalled', tone: p.overCommitted ? 'dn' : null, value: <Derived name="Uncalled commitments" how={() => ({ title: `${p.fund}: uncalled`, value: fmtUsd(p.uncalled), formula: 'Commitments less funded calls.', rows: [{ label: 'Commitments', value: fmtUsd(p.commitments) }, { label: 'Called (funded)', value: fmtUsd(p.called) }] })}>{fmtUsd(p.uncalled)}</Derived>, note: p.overCommitted ? 'The call is more than is left' : undefined },
        { label: 'Investors past due', tone: p.pastDueInvestors ? 'dn' : null, value: <Derived name="Investors past due" how={() => ({ title: 'Investors past due', value: fmtCount(p.pastDueInvestors), formula: 'Investors with an amount past due or a past due status on their commitment.', rows: p.investors.filter((i) => i.pastDue).map((i) => ({ label: i.commitment.investor, value: fmtUsd(i.commitment.pastDue), bind: bind(i.commitment.id, 'INVESTOR_COMMITMENT', 'COMMITMENT_PAST_DUE', 'Past Due') })) })}>{fmtCount(p.pastDueInvestors)}</Derived> },
      ]} />
      <Section title="What the call pays for" aside={<span>From {fmtDay(ctx.asOf)} to {fmtDay(p.coversThrough)}</span>}>
        <div className="x-toolbar x-callopts">
          <label>Call date <input type="date" value={callDate} min={ctx.asOf} onChange={(e) => setCallDate(e.target.value)} /></label>
          <label>Covers through <input type="date" value={coversThrough} min={callDate} onChange={(e) => setCoversThrough(e.target.value)} /></label>
          <label className="x-check"><input type="checkbox" checked={netCash} onChange={(e) => setNetCash(e.target.checked)} /> Put free cash toward it</label>
        </div>
        <div className="x-frame">
          <table className="da-grid fit x-table x-callbuild">
            <thead><tr><th>In the call</th><th>Part</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {p.parts.map((x) => {
                const lines = p.lines.filter((l) => l.part === x.part);
                const note = CALL_PARTS.find((c) => c.key === x.part)!.note;
                return (
                  <tr key={x.part} className={x.included ? undefined : 'x-off'}>
                    <td><Derived name={`${x.label} in the call`} how={() => ({ title: `${x.label}: in the call`, value: x.included ? 'In' : 'Left out', formula: 'Untick to leave this part out of the call, for example to keep the subscription line drawn.' })}><input type="checkbox" aria-label={`Include ${x.label}`} checked={x.included} onChange={() => toggle(x.part)} /></Derived></td>
                    <td><span className="x-name"><b>{x.label}</b><small>{lines.length ? `${lines.length} item${lines.length === 1 ? '' : 's'}` : 'Nothing in the window'}</small></span></td>
                    <td className="num"><Derived name={x.label} how={() => sumHow(`${p.fund}: ${x.label.toLowerCase()}`, x.amount, note, lineRows(lines))}>{fmtUsd(x.amount)}</Derived></td>
                  </tr>
                );
              })}
              <tr className="x-sub"><td /><td>Pays for</td><td className="num"><Derived name="Gross call" how={() => callAmountHow(p)}>{fmtUsd(p.gross)}</Derived></td></tr>
              <tr><td /><td>Less cash on hand</td><td className="num"><Derived name="Cash put toward the call" how={() => ({ title: `${p.fund}: cash put toward the call`, value: fmtUsd(p.cashApplied), formula: 'Free cash (unrestricted available less the buffer) less the cash parts of the fund’s fundings in the window, up to what the call pays for.', rows: [{ label: 'Free cash left', value: fmtUsd(p.freeCash) }] })}>{fmtUsd(-p.cashApplied)}</Derived></td></tr>
              <tr><td /><td>Less calls already scheduled</td><td className="num"><Derived name="Calls already scheduled" how={() => sumHow(`${p.fund}: calls already scheduled`, p.scheduledAmount, 'Calls issued, scheduled or projected from the As Of date to the date the call covers through.', p.scheduled.map((a) => ({ label: a.name, sub: fmtDay(a.date), amount: a.amount, bind: bind(a.id, 'CAPITAL_ACTIVITY', 'ACTIVITY_AMOUNT', 'Amount') })))}>{fmtUsd(-p.scheduledAmount)}</Derived></td></tr>
              <tr className="x-total"><td /><td><b>To call</b></td><td className="num"><Derived name="Call amount" how={() => callAmountHow(p)}><b>{fmtUsd(p.amount)}</b></Derived></td></tr>
            </tbody>
          </table>
        </div>
        {p.gaps.map((g) => <p key={g} className="x-note">{g}</p>)}
        {error && <p className="x-error" role="alert">{error}</p>}
        {saved && <p className="x-note" role="status">{saved}</p>}
        {editable && (
          <div className="x-acts">
            <button type="button" className="btn btn-sm btn-primary" disabled={saving || p.amount <= 0} onClick={async () => {
              setSaving(true); setError(null); setSaved(null);
              const failed = await scheduleCall(host, ctx, p);
              setSaving(false);
              if (failed) setError(failed); else { setSaved(`Scheduled a call of ${fmtUsd(p.amount)} on ${fmtDay(p.callDate)}.`); onSaved(); }
            }}>{saving ? <><Spinner />Saving…</> : 'Schedule the call'}</button>
          </div>
        )}
      </Section>
      <Section title="By investor">
        <host.Grid<InvestorShare> rows={p.investors} columns={investorColumns} rowId={(i) => i.commitment.id} rowHeight={44} height={gridHeight(p.investors.length, 44, 'min(420px, calc(100vh - 380px))')} emptyMessage="No investor commitments recorded for this fund." />
      </Section>
    </>
  );
}

/** Calls and distributions to date for the funds in view. */
function CapitalHistory({ ctx, scope }: { ctx: Ctx; scope: Scope }) {
  const host = useSurfaceHost();
  const v = useMemo(() => investorView(ctx, scope), [ctx, scope]);
  type R = typeof v.rows[number];
  const act = (id: string, code: string, name: string) => bind(id, 'CAPITAL_ACTIVITY', code, name);
  const columns: SurfaceGridColumn<R>[] = [
    { id: 'date', header: 'Date', value: (r) => r.activity.date, minWidth: 110, cell: (r) => <BoundOr target={act(r.activity.id, 'ACTIVITY_DATE', 'Activity Date')} value={r.activity.date} shown={fmtDay(r.activity.date)} /> },
    { id: 'name', header: 'Call or distribution', value: (r) => r.activity.name, minWidth: 200, flex: 2, cell: (r) => <span className="x-name"><a className="x-rec" href={host.href(recordHref('CAPITAL_ACTIVITY', r.activity.id))}>{r.activity.name}</a><small>{r.fund}</small></span> },
    { id: 'status', header: 'Status', value: (r) => (r.pastDue ? 'Past due' : label(r.activity.status)), cell: (r) => <Status code={r.activity.status} target={act(r.activity.id, 'ACTIVITY_STATUS', 'Status')} tone={r.pastDue ? 'breach' : r.activity.status === 'FUNDED' || r.activity.status === 'PAID' ? 'ok' : 'na'} text={r.pastDue ? 'Past due' : undefined} /> },
    { id: 'amount', header: 'Amount', kind: 'number', value: (r) => r.activity.amount, cell: (r) => <Money target={act(r.activity.id, 'ACTIVITY_AMOUNT', 'Amount')} value={r.activity.amount} /> },
    { id: 'outstanding', header: 'Outstanding', kind: 'number', value: (r) => r.activity.outstanding ?? 0, cell: (r) => (r.activity.outstanding ? <Money className="x-dn" target={act(r.activity.id, 'ACTIVITY_OUTSTANDING', 'Outstanding')} value={r.activity.outstanding} /> : <Nil why="Nothing outstanding" />) },
  ];
  return (
    <Section title="Calls and distributions" aside={<span>Called {fmtUsd(v.called)} · distributed {fmtUsd(v.distributed)}</span>}>
      <host.Grid<R> rows={v.rows} columns={columns} rowId={(r) => r.activity.id} rowHeight={44} height={gridHeight(v.rows.length, 44, 'min(420px, calc(100vh - 380px))')} emptyMessage="No capital activity in view in the last six months." />
    </Section>
  );
}

/**
 * Capital calls: with one fund that calls capital in view, its next call built up; with several (the
 * firm, or a fund whose vehicles call), each one's next call side by side, a name opening its call.
 */
export function CallsTab({ ctx, scope, editable, options, onOptions, onSelectFund, onSaved }: { ctx: Ctx; scope: Scope; editable: boolean; options: CallChoices | null; onOptions: (next: CallChoices) => void; onSelectFund: (fundId: string) => void; onSaved: () => void }) {
  const desk = useMemo(() => callsDesk(ctx, scope), [ctx, scope]);
  const single = desk.plans.length === 1 ? desk.plans[0].fundId : null;
  return (
    <>
      {single
        ? <CallBuilder key={`${single}|${ctx.asOf}`} ctx={ctx} fundId={single} editable={editable} options={options} onOptions={onOptions} onSaved={onSaved} />
        : <CallsBoard ctx={ctx} scope={scope} onSelectFund={onSelectFund} />}
      <CapitalHistory ctx={ctx} scope={scope} />
    </>
  );
}
