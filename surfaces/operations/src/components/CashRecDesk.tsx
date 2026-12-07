'use client';

/**
 * One fund's cash reconciliation, worked on the Operations hub's Cash reconciliation tab: pick a
 * bank transaction, check the cash flows that settle it, approve what the rules propose, and post
 * an adjustment for what is left. Every figure answers right-click: a bank or cash flow value
 * opens its sources, a total or difference opens the records it adds up.
 */
import { useEffect, useMemo, useState } from 'react';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import {
  approveCashMatch, cashTypeLabel, cents, moveRule, postCashAdjustment, ruleDetail, saveCashRules, total, unmatchCash,
  type AdjustmentSide, type BankTxnRow, type CashFlowRow, type CashRec, type CashRule,
} from '../lib/cash-rec';
import { fmtDay } from '../lib/format';
import { recordHref } from '../lib/routes';
import { bind, Bound, Derived, Spinner, type Derivation } from './common';

type StatusFilter = 'ALL' | 'OPEN' | 'PROPOSED' | 'APPROVED';
const FILTERS: Array<[StatusFilter, string]> = [['ALL', 'All'], ['OPEN', 'Open'], ['PROPOSED', 'Proposed'], ['APPROVED', 'Approved']];
const STATUS_LABEL: Record<string, string> = { OPEN: 'Open', PROPOSED: 'Proposed', APPROVED: 'Approved' };
const MAX_ROWS = 60;

const tone = (status: string) => (status === 'APPROVED' ? 'ok' : status === 'PROPOSED' ? 'near' : 'na');
const rowTone = (status: string) => (status === 'APPROVED' ? 'approved' : status === 'PROPOSED' ? 'proposed' : '');

/** Chip colour for a cash flow type: income green, capital returned blue, fees amber, cash out red. */
function typeTone(type: string): string {
  const key = type.toUpperCase();
  if (/INTEREST|INCOME|DIVIDEND/.test(key)) return 'income';
  if (/FEE/.test(key)) return 'fee';
  if (/CALL|PURCHASE|FUNDING|DRAW|LEVERAGE/.test(key)) return 'out';
  if (/DISTRIBUTION|PRINCIPAL|REPAY|SALE|PROCEEDS/.test(key)) return 'return';
  return 'other';
}

function hit(query: string, ...fields: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  return !needle || fields.some((field) => field?.toLowerCase().includes(needle));
}

const sameIds = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

const txnName = (t: BankTxnRow) => t.description || t.code;
const flowName = (f: CashFlowRow) => f.positionName || f.name;
const txnAmount = (t: BankTxnRow) => bind(t.id, 'BANK_TRANSACTION', 'BANK_TXN_AMOUNT', 'Amount', txnName(t))!;
const flowAmount = (f: CashFlowRow) => bind(f.id, 'CASH_FLOW', 'AMOUNT', 'Amount', flowName(f))!;

/** A total of bank transactions and cash flows, each row opening its own amount. */
function addsUp(title: string, value: string, formula: string, txns: BankTxnRow[], flows: CashFlowRow[] = [], extra: Derivation['rows'] = []): Derivation {
  const rows = [
    ...txns.map((t) => ({ label: txnName(t), sub: `Bank · ${t.date}`, value: cents(t.amount), bind: txnAmount(t) })),
    ...flows.map((f) => ({ label: flowName(f), sub: `${cashTypeLabel(f.type)} · ${f.date}`, value: cents(f.amount), bind: flowAmount(f) })),
    ...(extra ?? []),
  ];
  return { title, value, formula, rows: rows.slice(0, MAX_ROWS), more: Math.max(0, rows.length - MAX_ROWS) };
}

export function CashRecDesk({ rec, accountId, editable, onSaved }: { rec: CashRec; accountId: string | null; editable: boolean; onSaved: () => Promise<void> }) {
  const host = useSurfaceHost();
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [account, setAccount] = useState(accountId ?? '');
  const [txnSearch, setTxnSearch] = useState('');
  const [flowSearch, setFlowSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setSelectedId(null); setChecked([]); }, [rec.fundId, rec.periodEnd]);
  useEffect(() => { setAccount(accountId ?? ''); }, [accountId]);

  const s = rec.summary;
  const locked = Boolean(busy) || !editable;
  const txnById = useMemo(() => new Map(rec.transactions.map((t) => [t.id, t])), [rec.transactions]);
  const flowById = useMemo(() => new Map(rec.flows.map((f) => [f.id, f])), [rec.flows]);
  const flowsOf = (ids: string[]) => ids.flatMap((id) => flowById.get(id) ?? []);
  const selected = selectedId ? txnById.get(selectedId) ?? null : null;

  const visibleTxns = rec.transactions.filter((t) => (!account || t.accountId === account) && (status === 'ALL' || t.status === status)
    && hit(txnSearch, t.description, t.accountName, t.counterparty, t.reference, t.date, String(t.amount)));
  const visibleFlows = rec.flows.filter((f) => (status === 'ALL' || f.status === status)
    && hit(flowSearch, f.positionName, f.name, cashTypeLabel(f.type), f.date, String(f.amount)));

  const proposals = useMemo(() => rec.matches.filter((m) => m.status === 'PROPOSED').flatMap((match) => {
    const txn = txnById.get(match.bankTxnId);
    const flows = match.flowIds.flatMap((id) => flowById.get(id) ?? []);
    return txn && flows.length ? [{ match, txn, flows }] : [];
  }).sort((a, b) => b.txn.date.localeCompare(a.txn.date)), [rec.matches, txnById, flowById]);
  const proposedAmount = total(proposals.map((p) => ({ amount: p.match.bankAmount })));

  const act = async (what: string, work: () => Promise<void>) => {
    setBusy(what); setError(null);
    try { await work(); await onSaved(); } catch (caught) { setError(caught instanceof Error ? caught.message : 'Could not save.'); } finally { setBusy(null); }
  };
  const approve = (txn: BankTxnRow) => act('approve', () => approveCashMatch(host, rec, txn.id, txn.flowIds));
  const approveAll = () => act('approveAll', async () => { for (const p of proposals) await approveCashMatch(host, rec, p.txn.id, p.match.flowIds); });
  const saveRules = (next: CashRule[]) => act('rules', () => saveCashRules(host, rec, next));

  const selectTxn = (id: string) => {
    if (id === selectedId) { setSelectedId(null); setChecked([]); return; }
    setSelectedId(id);
    setChecked(txnById.get(id)?.flowIds ?? []);
  };
  const toggleFlow = (id: string) => {
    if (!selected || selected.status === 'APPROVED') return;
    setChecked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  };

  const proposedSame = selected?.status === 'PROPOSED' && sameIds(checked, selected.flowIds);
  const canApprove = Boolean(selected && proposedSame && !locked);
  const canPair = Boolean(selected && selected.status !== 'APPROVED' && checked.length > 0 && !proposedSame && !locked);
  const canUnmatch = Boolean(selected?.status === 'APPROVED' && selected.matchId && !locked);
  const checkedFlows = flowsOf(checked);
  const checkedAmount = total(checkedFlows);
  const pairGap = selected ? Math.round((selected.amount - checkedAmount) * 100) / 100 : 0;
  const completion = rec.transactions.length ? Math.round((s.approvedCount / rec.transactions.length) * 100) : 0;

  const openTxns = rec.transactions.filter((t) => t.status === 'OPEN');
  const openFlows = rec.flows.filter((f) => f.status === 'OPEN');
  const matchedTxns = rec.transactions.filter((t) => t.status !== 'OPEN');
  const matchedFlows = rec.flows.filter((f) => f.status !== 'OPEN');
  const adjRows = (side: AdjustmentSide) => rec.adjustments.filter((a) => a.side === side)
    .map((a) => ({ label: a.reason, sub: `Adjustment · ${a.side === 'BANK' ? 'Bank' : 'Position book'}`, value: cents(a.amount), bind: bind(a.id, 'CASH_ADJUSTMENT', 'ADJ_AMOUNT', 'Amount', a.reason) }));
  const residualHow = () => addsUp('Tie-out', s.tied ? 'Tied' : cents(s.residual), 'Positional cash flows plus position book adjustments, less bank transactions plus bank adjustments, for the period. Tied when that is under a cent.', rec.transactions, rec.flows, [...adjRows('POSITION'), ...adjRows('BANK')]);
  const pairHow = (txn: BankTxnRow) => addsUp(`Difference: ${txnName(txn)}`, cents(txn.variance ?? txn.amount), 'The bank amount less the cash flows paired to it. An open transaction shows its whole amount.', [txn], flowsOf(txn.flowIds));

  const tieRow = (label: string, position: number, bank: number, positionHow: () => Derivation, bankHow: () => Derivation, cls = '') => (
    <tr className={cls}>
      <td>{label}</td>
      <td className="num"><Derived name={`${label}, position book`} how={positionHow}>{cents(position)}</Derived></td>
      <td className="num"><Derived name={`${label}, bank`} how={bankHow}>{cents(bank)}</Derived></td>
    </tr>
  );

  return (
    <div className="cr x-cr">
      {!editable && <p className="x-note">You can read this reconciliation. Pairing, approving and adjusting need permission to edit records.</p>}
      {error && <div className="x-error" role="alert">{error}</div>}
      <div className="da-ribbon" aria-label="Cash reconciliation summary">
        <div className="da-facts five cr-facts">
          <div className="da-fact"><span>Open bank transactions</span><strong><Derived name="Open bank transactions" how={() => addsUp('Open bank transactions', String(s.openTxnCount), 'Bank transactions in the period not yet paired.', openTxns)}>{s.openTxnCount}</Derived></strong><small>{cents(s.openTxnAmount)} outstanding</small></div>
          <div className="da-fact"><span>Open cash flows</span><strong><Derived name="Open cash flows" how={() => addsUp('Open cash flows', String(s.openFlowCount), 'Positional cash flows in the period not yet paired to a bank transaction.', [], openFlows)}>{s.openFlowCount}</Derived></strong><small>{cents(s.openFlowAmount)} outstanding</small></div>
          <div className="da-fact"><span>Pending review</span><strong className={s.proposedCount ? 'warn' : ''}><Derived name="Pending review" how={() => addsUp('Pending review', String(s.proposedCount), 'Pairs the match rules propose that no one has approved.', proposals.map((p) => p.txn), proposals.flatMap((p) => p.flows))}>{s.proposedCount}</Derived></strong><small>{s.proposedCount ? `${cents(proposedAmount)} proposed by rules` : 'Nothing waiting'}</small></div>
          <div className="da-fact">
            <span>Completion</span><strong><Derived name="Completion" how={() => addsUp('Completion', `${completion}%`, 'Approved bank transactions over every bank transaction in the period.', matchedTxns)}>{completion}%</Derived></strong>
            <div className="da-bar"><i style={{ width: `${completion}%` }} /></div>
            <small>{s.approvedCount} of {rec.transactions.length} bank transactions approved</small>
          </div>
          <div className="da-fact"><span>Tie-out</span><strong className={s.tied ? 'up' : 'dn'}><Derived name="Tie-out" how={residualHow}>{s.tied ? 'Tied' : cents(s.residual)}</Derived></strong><small>{s.tied ? 'Position book equals the bank' : 'Position book minus bank'}</small></div>
        </div>
      </div>

      <div className="cr-controls">
        <div className="cr-seg" role="group" aria-label="Status">
          {FILTERS.map(([key, text]) => <button key={key} type="button" className={status === key ? 'on' : ''} aria-pressed={status === key} onClick={() => setStatus(key)}>{text}</button>)}
        </div>
        <div className={`cr-pick ${selected ? 'on' : ''}`} aria-live="polite">
          {selected ? (
            <>
              <span className="cr-pickname"><b>{txnName(selected)}</b><small>{selected.date} · {selected.accountName}</small></span>
              <span className="cr-pickfig">Bank<b><Bound target={txnAmount(selected)} value={cents(selected.amount)}>{cents(selected.amount)}</Bound></b></span>
              <span className="cr-pickfig">{checked.length} cash flow{checked.length === 1 ? '' : 's'}<b><Derived name="Checked cash flows" how={() => addsUp('Checked cash flows', cents(checkedAmount), 'The cash flows checked to pair with the bank transaction.', [], checkedFlows)}>{cents(checkedAmount)}</Derived></b></span>
              <span className="cr-pickfig">Difference<b className={Math.abs(pairGap) < 0.01 ? 'zero' : 'neg'}><Derived name="Pair difference" how={() => addsUp('Difference', cents(pairGap), 'The bank amount less the checked cash flows.', [selected], checkedFlows)}>{cents(pairGap)}</Derived></b></span>
              <span className="cr-pickacts">
                {canApprove && <button type="button" className="btn btn-sm btn-primary" onClick={() => void approve(selected)}>{busy === 'approve' ? <><Spinner />Approving…</> : 'Approve match'}</button>}
                {canPair && <button type="button" className="btn btn-sm btn-primary" onClick={() => void act('approve', () => approveCashMatch(host, rec, selected.id, checked))}>{busy === 'approve' ? <><Spinner />Pairing…</> : `Pair ${checked.length} cash flow${checked.length === 1 ? '' : 's'}`}</button>}
                {canUnmatch && <button type="button" className="btn btn-sm" onClick={() => void act('unmatch', () => unmatchCash(host, rec, selected.matchId!))}>{busy === 'unmatch' ? <><Spinner />Unmatching…</> : 'Unmatch'}</button>}
                <button type="button" className="btn btn-sm" onClick={() => { setSelectedId(null); setChecked([]); }}>Clear</button>
              </span>
            </>
          ) : <span className="cr-hint">Select a bank transaction, then check the cash flows that settle it.</span>}
        </div>
      </div>

      {!rec.accounts.length && <p className="x-note">This fund has no bank accounts yet. Add one on the fund and its transactions can be matched here.</p>}

      <div className="cr-work">
        <section className="cr-panel bank" aria-label="Bank transactions">
          <header className="cr-phead">
            <h2>Bank transactions</h2><Derived className="cr-n" name="Bank transactions shown" how={() => addsUp('Bank transactions shown', String(visibleTxns.length), 'The bank transactions the account, status and search leave.', visibleTxns)}>{visibleTxns.length}</Derived>
            <div className="cr-tools">
              <select value={account} aria-label="Account" onChange={(event) => setAccount(event.target.value)}>
                <option value="">All accounts</option>
                {rec.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.bankName ? ` · ${a.bankName}` : ''}</option>)}
              </select>
              <input type="search" value={txnSearch} placeholder="Search" aria-label="Search bank transactions" onChange={(event) => setTxnSearch(event.target.value)} />
            </div>
          </header>
          <div className="cr-scroll">
            <table className="cr-grid">
              <thead><tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Match</th><th className="num">Difference</th></tr></thead>
              <tbody>
                {visibleTxns.map((t) => {
                  const gap = t.variance == null ? t.amount : t.variance;
                  return (
                    <tr key={t.id} className={`pick ${t.id === selectedId ? 'sel' : rowTone(t.status)}`} aria-selected={t.id === selectedId} onClick={() => selectTxn(t.id)}>
                      <td className="date"><Bound target={bind(t.id, 'BANK_TRANSACTION', 'BANK_TXN_DATE', 'Date', txnName(t))!} value={t.date}>{t.date}</Bound></td>
                      <td>
                        <Bound target={bind(t.id, 'BANK_TRANSACTION', 'BANK_TXN_DESCRIPTION', 'Description', txnName(t))!} value={txnName(t)}><a href={host.href(recordHref('BANK_TRANSACTION', t.id))} onClick={(event) => event.stopPropagation()}>{txnName(t)}</a></Bound>
                        <small>{t.accountName}{t.counterparty && <> · <Bound target={bind(t.id, 'BANK_TRANSACTION', 'BANK_TXN_COUNTERPARTY', 'Counterparty', txnName(t))!} value={t.counterparty}>{t.counterparty}</Bound></>}</small>
                      </td>
                      <td className="num"><Bound target={txnAmount(t)} value={cents(t.amount)}>{cents(t.amount)}</Bound></td>
                      <td>{t.matchId && t.status === 'APPROVED'
                        ? <Bound target={bind(t.matchId, 'CASH_MATCH', 'MATCH_RULE', 'Rule', txnName(t))!} value={t.ruleName ?? ''}><span className={`da-st ${tone(t.status)}`}>{t.ruleName}</span></Bound>
                        : <span className={`da-st ${tone(t.status)}`}>{t.ruleName || 'Open'}</span>}</td>
                      <td className={`num ${t.variance == null ? 'muted' : Math.abs(gap) < 0.01 ? 'zero' : 'neg'}`}><Derived name={`Difference: ${txnName(t)}`} how={() => pairHow(t)}>{cents(gap)}</Derived></td>
                    </tr>
                  );
                })}
                {!visibleTxns.length && <tr><td colSpan={5} className="cr-none">No bank transactions match.</td></tr>}
              </tbody>
            </table>
          </div>
          <footer className="cr-pfoot">
            <FootFig label="Items" value={String(visibleTxns.length)} how={() => addsUp('Bank transactions shown', String(visibleTxns.length), 'The bank transactions the account, status and search leave.', visibleTxns)} />
            <FootFig label="Matched" value={String(visibleTxns.filter((t) => t.status !== 'OPEN').length)} how={() => addsUp('Matched bank transactions', String(visibleTxns.filter((t) => t.status !== 'OPEN').length), 'Shown bank transactions that are approved or proposed.', visibleTxns.filter((t) => t.status !== 'OPEN'))} />
            <FootFig className="end" label="Open balance" value={cents(total(visibleTxns.filter((t) => t.status === 'OPEN')))} how={() => addsUp('Open balance', cents(total(visibleTxns.filter((t) => t.status === 'OPEN'))), 'The sum of the shown bank transactions not yet paired.', visibleTxns.filter((t) => t.status === 'OPEN'))} />
            <FootFig label="Total" value={cents(total(visibleTxns))} how={() => addsUp('Total', cents(total(visibleTxns)), 'The sum of the shown bank transactions.', visibleTxns)} />
          </footer>
        </section>

        <section className="cr-panel flows" aria-label="Positional cash flows">
          <header className="cr-phead">
            <h2>Positional cash flows</h2><Derived className="cr-n" name="Cash flows shown" how={() => addsUp('Cash flows shown', String(visibleFlows.length), 'The cash flows the status and search leave.', [], visibleFlows)}>{visibleFlows.length}</Derived>
            <div className="cr-tools">
              <input type="search" value={flowSearch} placeholder="Search" aria-label="Search cash flows" onChange={(event) => setFlowSearch(event.target.value)} />
            </div>
          </header>
          <div className="cr-scroll">
            <table className="cr-grid">
              <thead><tr><th aria-label="Pair" /><th>Date</th><th>Position</th><th>Type</th><th className="num">Amount</th><th>Status</th></tr></thead>
              <tbody>
                {visibleFlows.map((f) => {
                  const inPair = checked.includes(f.id);
                  const taken = f.status === 'APPROVED' && f.bankTxnId !== selectedId;
                  const jump = f.bankTxnId && f.bankTxnId !== selectedId ? f.bankTxnId : null;
                  return (
                    <tr key={f.id} className={`${jump ? 'pick ' : ''}${inPair ? 'sel' : rowTone(f.status)}`} title={jump ? 'Show the bank transaction this is paired to' : undefined} onClick={jump ? () => selectTxn(jump) : undefined}>
                      <td className="chk"><input type="checkbox" checked={inPair} disabled={!selected || selected.status === 'APPROVED' || taken || locked} aria-label={`Pair ${flowName(f)}`} onClick={(event) => event.stopPropagation()} onChange={() => toggleFlow(f.id)} /></td>
                      <td className="date"><Bound target={bind(f.id, 'CASH_FLOW', 'CASHFLOW_DATE', 'Date', flowName(f))!} value={f.date}>{f.date}</Bound></td>
                      <td><a href={host.href(recordHref('CASH_FLOW', f.id))} onClick={(event) => event.stopPropagation()}>{flowName(f)}</a></td>
                      <td><Bound target={bind(f.id, 'CASH_FLOW', 'CASHFLOW_TYPE', 'Type', flowName(f))!} value={cashTypeLabel(f.type)}><span className={`cr-type ${typeTone(f.type)}`}>{cashTypeLabel(f.type)}</span></Bound></td>
                      <td className="num"><Bound target={flowAmount(f)} value={cents(f.amount)}>{cents(f.amount)}</Bound></td>
                      <td><span className={`da-st ${tone(f.status)}`}>{STATUS_LABEL[f.status]}</span></td>
                    </tr>
                  );
                })}
                {!visibleFlows.length && <tr><td colSpan={6} className="cr-none">No positional cash flows match.</td></tr>}
              </tbody>
            </table>
          </div>
          <footer className="cr-pfoot">
            <FootFig label="Items" value={String(visibleFlows.length)} how={() => addsUp('Cash flows shown', String(visibleFlows.length), 'The cash flows the status and search leave.', [], visibleFlows)} />
            <FootFig label="Matched" value={String(visibleFlows.filter((f) => f.status !== 'OPEN').length)} how={() => addsUp('Matched cash flows', String(visibleFlows.filter((f) => f.status !== 'OPEN').length), 'Shown cash flows that are approved or proposed.', [], visibleFlows.filter((f) => f.status !== 'OPEN'))} />
            <FootFig className="end" label="Open balance" value={cents(total(visibleFlows.filter((f) => f.status === 'OPEN')))} how={() => addsUp('Open balance', cents(total(visibleFlows.filter((f) => f.status === 'OPEN'))), 'The sum of the shown cash flows not yet paired.', [], visibleFlows.filter((f) => f.status === 'OPEN'))} />
            <FootFig label="Total" value={cents(total(visibleFlows))} how={() => addsUp('Total', cents(total(visibleFlows)), 'The sum of the shown cash flows.', [], visibleFlows)} />
          </footer>
        </section>
      </div>

      <section className="cr-panel cr-tray" aria-label="Review tray">
        <header className="cr-phead">
          <h2>Review tray</h2>
          <span className={`da-st ${proposals.length ? 'near' : 'ok'}`}>{proposals.length ? `${proposals.length} match${proposals.length === 1 ? '' : 'es'} pending approval` : 'Nothing pending'}</span>
          {proposals.length > 0 && <span className="cr-ready"><Derived name="Ready to settle" how={() => addsUp('Ready to settle', cents(proposedAmount), 'The bank amount of every proposed pair.', proposals.map((p) => p.txn))}>{cents(proposedAmount)}</Derived> ready to settle</span>}
          <div className="cr-tools">
            <button type="button" className="btn btn-sm btn-primary" disabled={locked || !proposals.length} onClick={() => void approveAll()}>{busy === 'approveAll' ? <><Spinner />Approving…</> : 'Approve all'}</button>
          </div>
        </header>
        {proposals.length > 0 ? (
          <div className="cr-scroll tray">
            <table className="cr-grid x-tray">
              <thead><tr><th>Bank transaction</th><th className="num">Bank amount</th><th>Cash flows the rule pairs with it</th><th className="num">Difference</th><th aria-label="Approve" /></tr></thead>
              <tbody>
                {proposals.map(({ match, txn, flows }) => (
                  <tr key={match.id} className={txn.id === selectedId ? 'sel' : ''}>
                    <td>
                      <button type="button" className="cr-link" onClick={() => selectTxn(txn.id)}>{txnName(txn)}</button>
                      <small><Bound target={bind(txn.id, 'BANK_TRANSACTION', 'BANK_TXN_DATE', 'Date', txnName(txn))!} value={txn.date}>{txn.date}</Bound> · {txn.accountName}{txn.counterparty ? ` · ${txn.counterparty}` : ''}</small>
                      <small><span className="cr-rule">{match.ruleName}</span> {match.confidence}% confidence</small>
                    </td>
                    <td className="num"><Bound target={txnAmount(txn)} value={cents(match.bankAmount)}>{cents(match.bankAmount)}</Bound></td>
                    <td>
                      {flows.map((f) => (
                        <div key={f.id} className="x-tflow">
                          <span>
                            <a href={host.href(recordHref('CASH_FLOW', f.id))}>{flowName(f)}</a>
                            <small><Bound target={bind(f.id, 'CASH_FLOW', 'CASHFLOW_TYPE', 'Type', flowName(f))!} value={cashTypeLabel(f.type)}><span className={`cr-type ${typeTone(f.type)}`}>{cashTypeLabel(f.type)}</span></Bound> <Bound target={bind(f.id, 'CASH_FLOW', 'CASHFLOW_DATE', 'Date', flowName(f))!} value={f.date}>{f.date}</Bound></small>
                          </span>
                          <Bound className="x-tamt" target={flowAmount(f)} value={cents(f.amount)}>{cents(f.amount)}</Bound>
                        </div>
                      ))}
                    </td>
                    <td className={`num ${Math.abs(match.variance) < 0.01 ? 'zero' : 'neg'}`}><Derived name={`Difference: ${txnName(txn)}`} how={() => addsUp(`Difference: ${txnName(txn)}`, cents(match.variance), 'The bank amount less the proposed cash flows.', [txn], flows)}>{cents(match.variance)}</Derived></td>
                    <td className="act"><button type="button" className="btn btn-sm btn-primary" disabled={locked} onClick={() => void act('approve', () => approveCashMatch(host, rec, txn.id, match.flowIds))}>Approve</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="cr-none">The rules have no proposed matches waiting. Pair what is left by hand above.</p>}
      </section>

      <div className="cr-lower">
        <section className="cr-panel" aria-label="Tie-out">
          <header className="cr-phead">
            <h2>Tie-out</h2>
            <Derived name="Tie-out" how={residualHow}><span className={`da-st ${s.tied ? 'ok' : 'breach'}`}>{s.tied ? 'Tied' : `${cents(s.residual)} apart`}</span></Derived>
          </header>
          <div className="cr-body">
            <p className="da-note">Positional cash plus position adjustments equals bank activity plus bank adjustments, for the period ending {fmtDay(rec.periodEnd)}.</p>
            <table className="cr-grid cr-tie">
              <thead><tr><th /><th className="num">Position book</th><th className="num">Bank</th></tr></thead>
              <tbody>
                {tieRow('Cash in the period', s.positionTotal, s.bankTotal,
                  () => addsUp('Cash in the period, position book', cents(s.positionTotal), 'Every positional cash flow in the period.', [], rec.flows),
                  () => addsUp('Cash in the period, bank', cents(s.bankTotal), 'Every bank transaction in the period.', rec.transactions))}
                {tieRow('Matched', s.matchedFlowAmount, s.matchedBankAmount,
                  () => addsUp('Matched, position book', cents(s.matchedFlowAmount), 'Cash flows in an approved or proposed pair.', [], matchedFlows),
                  () => addsUp('Matched, bank', cents(s.matchedBankAmount), 'Bank transactions in an approved or proposed pair.', matchedTxns))}
                {tieRow('Adjustments', s.positionAdjustments, s.bankAdjustments,
                  () => ({ title: 'Adjustments, position book', value: cents(s.positionAdjustments), formula: 'Adjustments posted to the position book for the period.', rows: adjRows('POSITION') }),
                  () => ({ title: 'Adjustments, bank', value: cents(s.bankAdjustments), formula: 'Adjustments posted to the bank side for the period.', rows: adjRows('BANK') }))}
                {tieRow('Tied balance', s.positionTied, s.bankTied,
                  () => addsUp('Tied balance, position book', cents(s.positionTied), 'Cash in the period plus position book adjustments.', [], rec.flows, adjRows('POSITION')),
                  () => addsUp('Tied balance, bank', cents(s.bankTied), 'Bank activity plus bank adjustments.', rec.transactions, [], adjRows('BANK')), 'net')}
              </tbody>
            </table>
            {rec.adjustments.length > 0 && (
              <table className="da-mini">
                <tbody>
                  {rec.adjustments.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Bound target={bind(a.id, 'CASH_ADJUSTMENT', 'ADJ_REASON', 'Reason', a.reason)!} value={a.reason}><a href={host.href(recordHref('CASH_ADJUSTMENT', a.id))}>{a.reason}</a></Bound>
                        <small><Bound target={bind(a.id, 'CASH_ADJUSTMENT', 'ADJ_SIDE', 'Side', a.reason)!} value={a.side}>{a.side === 'BANK' ? 'Bank' : 'Position book'}</Bound></small>
                      </td>
                      <td className="num"><Bound target={bind(a.id, 'CASH_ADJUSTMENT', 'ADJ_AMOUNT', 'Amount', a.reason)!} value={cents(a.amount)}>{cents(a.amount)}</Bound></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <AdjustmentForm key={`${rec.periodEnd}:${s.residual}:${rec.adjustments.length}`} busy={locked} rec={rec} how={residualHow}
              onAdjust={(amount, side, reason) => act('adjust', () => postCashAdjustment(host, rec, amount, side, reason))} />
          </div>
        </section>

        <section className="cr-panel" aria-label="Match rules">
          <header className="cr-phead">
            <h2>Match rules</h2>
            <span className="cr-ready muted">Top to bottom. The first rule that fits wins.</span>
          </header>
          <table className="cr-grid cr-rules">
            <thead><tr><th>#</th><th>Rule</th><th>Window</th><th>On</th><th aria-label="Reorder" /></tr></thead>
            <tbody>
              {rec.rules.map((rule, index) => {
                const target = (code: string, name: string) => (rule.persisted ? bind(rule.id, 'CASH_MATCH_RULE', code, name, rule.name) : null);
                const windowText = `${rule.dateDays ? `${rule.dateDays} business day${rule.dateDays === 1 ? '' : 's'}` : 'Same date'}${rule.amountTolerance > 0.01 ? ` · ${cents(rule.amountTolerance)}` : ''}`;
                const days = target('RULE_DATE_DAYS', 'Date Window (business days)');
                return (
                  <tr key={rule.id} className={rule.enabled ? '' : 'approved'}>
                    <th scope="row" className="date">{index + 1}</th>
                    <td>{rule.name}<small>{ruleDetail(rule)}{rule.persisted ? '' : ' Default rule: saved on the fund the first time the rules change.'}</small></td>
                    <td>{days ? <Bound target={days} value={windowText}>{windowText}</Bound> : windowText}</td>
                    <td><input type="checkbox" checked={rule.enabled} disabled={locked} aria-label={`${rule.name} on`} onChange={(event) => void saveRules(rec.rules.map((r) => (r.id === rule.id ? { ...r, enabled: event.target.checked } : r)))} /></td>
                    <td className="act">
                      <button type="button" className="btn btn-sm" disabled={locked || index === 0} aria-label={`Move ${rule.name} up`} onClick={() => void saveRules(moveRule(rec.rules, rule.id, -1))}>↑</button>{' '}
                      <button type="button" className="btn btn-sm" disabled={locked || index === rec.rules.length - 1} aria-label={`Move ${rule.name} down`} onClick={() => void saveRules(moveRule(rec.rules, rule.id, 1))}>↓</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}

/** A footer total: the label, and the figure, which opens the records it adds up. */
function FootFig({ label, value, how, className }: { label: string; value: string; how: () => Derivation; className?: string }) {
  return <div className={className}><span>{label}</span><b><Derived name={label} how={how}>{value}</Derived></b></div>;
}

function AdjustmentForm({ busy, rec, how, onAdjust }: { busy: boolean; rec: CashRec; how: () => Derivation; onAdjust: (amount: number, side: AdjustmentSide, reason: string) => Promise<void> }) {
  const clearing = rec.clearing ?? null;
  const [amount, setAmount] = useState(clearing ? String(clearing.amount) : '');
  const [side, setSide] = useState<AdjustmentSide>(clearing?.side ?? 'BANK');
  const [reason, setReason] = useState('');
  return (
    <form className="da-editor cr-adjust" onSubmit={(event) => { event.preventDefault(); void onAdjust(Number(amount), side, reason); }}>
      <p className="da-note">{clearing ? `Post ${cents(clearing.amount)} to the ${clearing.side === 'BANK' ? 'bank' : 'position book'} to tie this period.` : 'The books tie. Post another adjustment if a later item needs one.'}</p>
      <label className="amt">Amount <Derived name="Clearing amount" how={how}><input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></Derived></label>
      <label className="side">Side <select value={side} onChange={(event) => setSide(event.target.value as AdjustmentSide)}><option value="BANK">Bank</option><option value="POSITION">Position book</option></select></label>
      <label className="why">Reason <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why this amount ties the books" /></label>
      <button type="submit" className="btn btn-sm" disabled={busy}>Post adjustment</button>
    </form>
  );
}
