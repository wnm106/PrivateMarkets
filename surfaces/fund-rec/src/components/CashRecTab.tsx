
import { useEffect, useMemo, useState } from 'react';
import { SurfaceLink } from '@tapestrai/surface-sdk/react';
import { moveCashRule } from '../lib/data';
import { cashMoney, cashTypeLabel, recordPath } from '../lib/format';
import type { AdjustmentSide, CashRec, CashRule, RecBind } from '../lib/types';
import { RecBit, RecCell, RecFact, RecLabel, joinSources } from './RecInspect';

/** The stored attribute a cash figure is read from, for the right-click sources panel. */
function src(entityId: string, entityName: string, domainCode: string, code: string, name: string, dataType = ''): RecBind[] {
  return [{ entityId, entityName, domainCode, code, name, dataType }];
}

const txnSrc = (txn: { id: string; description?: string | null; code: string }, code: string, name: string, dataType = '') => (
  src(txn.id, txn.description || txn.code, 'BANK_TRANSACTION', code, name, dataType)
);
const flowSrc = (flow: { id: string; positionName?: string | null; name: string }, code: string, name: string, dataType = '') => (
  src(flow.id, flow.positionName || flow.name, 'CASH_FLOW', code, name, dataType)
);

/** At most this many records behind a worked figure, so the sources menu stays readable. */
const MAX_SOURCES = 60;

/** The records a total, count or difference is worked from: each one's amount. */
function amountsOf(
  txns: Array<{ id: string; description?: string | null; code: string }>,
  flows: Array<{ id: string; positionName?: string | null; name: string }> = [],
  ...more: RecBind[][]
): RecBind[] {
  return joinSources(
    ...txns.map((txn) => txnSrc(txn, 'BANK_TXN_AMOUNT', 'Amount', 'CURRENCY')),
    ...flows.map((flow) => flowSrc(flow, 'AMOUNT', 'Amount', 'CURRENCY')),
    ...more,
  ).slice(0, MAX_SOURCES);
}

type StatusFilter = 'ALL' | 'OPEN' | 'PROPOSED' | 'APPROVED';

const STATUS_FILTERS: Array<[StatusFilter, string]> = [['ALL', 'All'], ['OPEN', 'Open'], ['PROPOSED', 'Proposed'], ['APPROVED', 'Approved']];
const STATUS_LABEL: Record<string, string> = { OPEN: 'Open', PROPOSED: 'Proposed', APPROVED: 'Approved' };

function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const sorted = [...left].sort();
  return [...right].sort().every((id, index) => id === sorted[index]);
}

function tone(status: string): string {
  if (status === 'APPROVED') return 'ok';
  if (status === 'PROPOSED') return 'near';
  return 'na';
}

function rowTone(status: string): string {
  if (status === 'APPROVED') return 'approved';
  if (status === 'PROPOSED') return 'proposed';
  return '';
}

/** Chip colour for a cash flow type. Income is green, capital returned blue, fees amber, cash out red. */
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
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

function total(rows: Array<{ amount: number }>): number {
  return Math.round(rows.reduce((sum, row) => sum + row.amount, 0) * 100) / 100;
}

export function CashRecTab({
  cash,
  clearing,
  busy,
  onApprove,
  onPair,
  onUnmatch,
  onAdjust,
  onRules,
}: {
  cash: CashRec;
  /** The adjustment that would clear the residual, as the platform works it out; null when cash ties. */
  clearing: { amount: number; side: AdjustmentSide } | null;
  busy: boolean;
  onApprove: (bankTxnId: string) => Promise<void>;
  onPair: (bankTxnId: string, flowIds: string[]) => Promise<void>;
  onUnmatch: (matchId: string) => Promise<void>;
  onAdjust: (amount: number, side: AdjustmentSide, reason: string) => Promise<void>;
  onRules: (rules: CashRule[]) => Promise<void>;
}) {
  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState<StatusFilter>('ALL');
  const [txnSearch, setTxnSearch] = useState('');
  const [flowSearch, setFlowSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [approvingAll, setApprovingAll] = useState(false);

  useEffect(() => {
    setSelectedId(null);
    setChecked([]);
  }, [cash.periodEnd, cash.fundId]);

  const summary = cash.summary;
  const locked = busy || approvingAll;
  const txnById = useMemo(() => new Map(cash.transactions.map((txn) => [txn.id, txn])), [cash.transactions]);
  const flowById = useMemo(() => new Map(cash.flows.map((flow) => [flow.id, flow])), [cash.flows]);
  const selected = selectedId ? txnById.get(selectedId) ?? null : null;

  const visibleTxns = cash.transactions.filter((txn) => {
    if (accountId && txn.accountId !== accountId) return false;
    if (status !== 'ALL' && txn.status !== status) return false;
    return hit(txnSearch, txn.description, txn.accountName, txn.counterparty, txn.reference, txn.date, String(txn.amount));
  });
  const visibleFlows = cash.flows.filter((flow) => {
    if (status !== 'ALL' && flow.status !== status) return false;
    return hit(flowSearch, flow.positionName, flow.name, cashTypeLabel(flow.type), flow.date, String(flow.amount));
  });

  const proposals = useMemo(() => cash.matches
    .filter((match) => match.status === 'PROPOSED')
    .flatMap((match) => {
      const txn = txnById.get(match.bankTxnId);
      const flows = match.flowIds.flatMap((id) => flowById.get(id) ?? []);
      return txn && flows.length ? [{ match, txn, flows }] : [];
    })
    .sort((left, right) => right.txn.date.localeCompare(left.txn.date)), [cash.matches, txnById, flowById]);
  const proposedAmount = Math.round(proposals.reduce((sum, row) => sum + row.match.bankAmount, 0) * 100) / 100;

  const selectTxn = (id: string) => {
    if (id === selectedId) { setSelectedId(null); setChecked([]); return; }
    setSelectedId(id);
    setChecked(txnById.get(id)?.flowIds ?? []);
  };

  const toggleFlow = (id: string) => {
    if (!selected || selected.status === 'APPROVED') return;
    setChecked((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };

  const approveAll = async () => {
    setApprovingAll(true);
    try {
      for (const row of proposals) await onApprove(row.txn.id);
    } finally {
      setApprovingAll(false);
    }
  };

  const proposedSame = selected?.status === 'PROPOSED' && sameIds(checked, selected.flowIds);
  const canApprove = Boolean(selected && proposedSame && !locked);
  const canPair = Boolean(selected && selected.status !== 'APPROVED' && checked.length > 0 && !proposedSame && !locked);
  const canUnmatch = Boolean(selected?.status === 'APPROVED' && selected.matchId && !locked);
  const checkedAmount = total(checked.flatMap((id) => flowById.get(id) ?? []));
  const pairGap = selected ? Math.round((selected.amount - checkedAmount) * 100) / 100 : 0;
  const txnCount = cash.transactions.length;
  const completion = txnCount ? Math.round((summary.approvedCount / txnCount) * 100) : 0;

  const openTxns = cash.transactions.filter((txn) => txn.status === 'OPEN');
  const openFlows = cash.flows.filter((flow) => flow.status === 'OPEN');
  const matchedTxns = cash.transactions.filter((txn) => txn.status !== 'OPEN');
  const matchedFlows = cash.flows.filter((flow) => flow.status !== 'OPEN');
  const adjustmentSources = (side: AdjustmentSide) => cash.adjustments.filter((item) => item.side === side)
    .map((item) => src(item.id, item.reason, 'CASH_ADJUSTMENT', 'ADJ_AMOUNT', 'Amount', 'CURRENCY'));
  const positionTiedSources = amountsOf([], cash.flows, ...adjustmentSources('POSITION'));
  const bankTiedSources = amountsOf(cash.transactions, [], ...adjustmentSources('BANK'));
  /** A side with no adjustments shows zero: it opens the records that side ties on, which nothing adjusts. */
  const sideAdjustments = (side: AdjustmentSide) => {
    const posted = adjustmentSources(side);
    if (posted.length) return joinSources(...posted);
    return side === 'BANK' ? amountsOf(cash.transactions) : amountsOf([], cash.flows);
  };
  const residualSources = joinSources(positionTiedSources, bankTiedSources).slice(0, MAX_SOURCES);
  const pairSources = (txn: { id: string; description?: string | null; code: string; flowIds: string[] }) => amountsOf([txn], txn.flowIds.flatMap((id) => flowById.get(id) ?? []));

  const move = (ruleId: string, direction: -1 | 1) => {
    const next = moveCashRule(cash.rules, ruleId, direction);
    if (next !== cash.rules && next.map((rule) => rule.id).join() !== cash.rules.map((rule) => rule.id).join()) {
      void onRules(next);
    }
  };

  return (
    <div className="cr">
      <div className="da-ribbon" aria-label="Cash reconciliation summary">
        <div className="da-facts five cr-facts">
          <RecFact className="da-fact" sources={amountsOf(openTxns)} display={String(summary.openTxnCount)} how={() => ({ title: 'Open bank transactions', value: String(summary.openTxnCount), formula: 'Bank transactions in the period with no approved or proposed match. None is open.' })}><span>Open bank transactions</span><strong>{summary.openTxnCount}</strong><small>{cashMoney(summary.openTxnAmount)} outstanding</small></RecFact>
          <RecFact className="da-fact" sources={amountsOf([], openFlows)} display={String(summary.openFlowCount)} how={() => ({ title: 'Open cash flows', value: String(summary.openFlowCount), formula: 'Cash flows in the period with no approved or proposed match. None is open.' })}><span>Open cash flows</span><strong>{summary.openFlowCount}</strong><small>{cashMoney(summary.openFlowAmount)} outstanding</small></RecFact>
          <RecFact className="da-fact" sources={amountsOf(proposals.map((row) => row.txn), proposals.flatMap((row) => row.flows))} display={String(summary.proposedCount)}><span>Pending review</span><strong className={summary.proposedCount ? 'warn' : ''}>{summary.proposedCount}</strong><small>{summary.proposedCount ? `${cashMoney(proposedAmount)} proposed by rules` : 'Nothing waiting'}</small></RecFact>
          <RecFact className="da-fact" sources={amountsOf(matchedTxns.length ? matchedTxns : cash.transactions)} display={`${completion}%`}>
            <span>Completion</span><strong>{completion}%</strong>
            <div className="da-bar"><i style={{ width: `${completion}%` }} /></div>
            <small>{summary.approvedCount} of {txnCount} bank transactions approved</small>
          </RecFact>
          <RecFact className="da-fact" sources={residualSources} display={summary.tied ? 'Tied' : cashMoney(summary.residual)}><span>Tie-out</span><strong className={summary.tied ? 'up' : 'dn'}>{summary.tied ? 'Tied' : cashMoney(summary.residual)}</strong><small>{summary.tied ? 'Position book equals the bank' : 'Position book minus bank'}</small></RecFact>
        </div>
      </div>

      <div className="cr-controls">
        <div className="cr-seg" role="group" aria-label="Status">
          {STATUS_FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={status === key ? 'on' : ''} aria-pressed={status === key} onClick={() => setStatus(key)}>{label}</button>
          ))}
        </div>
        <div className={`cr-pick ${selected ? 'on' : ''}`} aria-live="polite">
          {selected ? (
            <>
              <span className="cr-pickname"><b>{selected.description || selected.code}</b><small>{selected.date} · {selected.accountName}</small></span>
              <RecBit className="cr-pickfig" sources={amountsOf([selected])} display={cashMoney(selected.amount)}>Bank<b>{cashMoney(selected.amount)}</b></RecBit>
              <RecBit className="cr-pickfig" sources={amountsOf([], checked.flatMap((id) => flowById.get(id) ?? []))} display={cashMoney(checkedAmount)}>{checked.length} cash flow{checked.length === 1 ? '' : 's'}<b>{cashMoney(checkedAmount)}</b></RecBit>
              <RecBit className="cr-pickfig" sources={amountsOf([selected], checked.flatMap((id) => flowById.get(id) ?? []))} display={cashMoney(pairGap)}>Difference<b className={Math.abs(pairGap) < 0.01 ? 'zero' : 'neg'}>{cashMoney(pairGap)}</b></RecBit>
              <span className="cr-pickacts">
                {canApprove && <button type="button" className="btn btn-sm btn-primary" onClick={() => void onApprove(selected.id)}>Approve match</button>}
                {canPair && <button type="button" className="btn btn-sm btn-primary" onClick={() => void onPair(selected.id, checked)}>Pair {checked.length} cash flow{checked.length === 1 ? '' : 's'}</button>}
                {canUnmatch && <button type="button" className="btn btn-sm" onClick={() => selected.matchId && void onUnmatch(selected.matchId)}>Unmatch</button>}
                <button type="button" className="btn btn-sm" onClick={() => { setSelectedId(null); setChecked([]); }}>Clear</button>
              </span>
            </>
          ) : (
            <span className="cr-hint">Select a bank transaction, then check the cash flows that settle it.</span>
          )}
        </div>
      </div>

      {!cash.accounts.length && <p className="da-note">This fund has no bank accounts yet. Add one on the fund and its transactions can be matched here.</p>}

      <div className="cr-work">
        <section className="cr-panel bank" aria-label="Bank transactions">
          <header className="cr-phead">
            <h2>Bank transactions</h2><RecBit className="cr-n" sources={amountsOf(visibleTxns)} display={String(visibleTxns.length)}>{visibleTxns.length}</RecBit>
            <div className="cr-tools">
              <select value={accountId} aria-label="Account" onChange={(event) => setAccountId(event.target.value)}>
                <option value="">All accounts</option>
                {cash.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}{account.bankName ? ` · ${account.bankName}` : ''}</option>)}
              </select>
              <input type="search" value={txnSearch} placeholder="Search" aria-label="Search bank transactions" onChange={(event) => setTxnSearch(event.target.value)} />
            </div>
          </header>
          <div className="cr-scroll">
            <table className="cr-grid">
              <thead>
                <tr><th>Date</th><th>Description</th><th className="num">Amount</th><th>Match</th><th className="num">Difference</th></tr>
              </thead>
              <tbody>
                {visibleTxns.map((txn) => {
                  const gap = txn.variance == null ? txn.amount : txn.variance;
                  return (
                    <tr key={txn.id} className={`pick ${txn.id === selectedId ? 'sel' : rowTone(txn.status)}`} aria-selected={txn.id === selectedId} onClick={() => selectTxn(txn.id)}>
                      <RecCell className="date" sources={txnSrc(txn, 'BANK_TXN_DATE', 'Date', 'DATE')} display={txn.date}>{txn.date}</RecCell>
                      <RecCell sources={txnSrc(txn, 'BANK_TXN_DESCRIPTION', 'Description')} display={txn.description || txn.code}><SurfaceLink href={recordPath('BANK_TRANSACTION', txn.id)} onClick={(event) => event.stopPropagation()}>{txn.description || txn.code}</SurfaceLink><small>{txn.accountName}{txn.counterparty ? <RecBit sources={txnSrc(txn, 'BANK_TXN_COUNTERPARTY', 'Counterparty')} display={txn.counterparty}>{` · ${txn.counterparty}`}</RecBit> : ''}</small></RecCell>
                      <RecCell className="num" sources={txnSrc(txn, 'BANK_TXN_AMOUNT', 'Amount', 'CURRENCY')} display={cashMoney(txn.amount)}>{cashMoney(txn.amount)}</RecCell>
                      <td><span className={`da-st ${tone(txn.status)}`}>{txn.ruleName || 'Open'}</span></td>
                      <RecCell className={`num ${txn.variance == null ? 'muted' : Math.abs(gap) < 0.01 ? 'zero' : 'neg'}`} sources={pairSources(txn)} display={cashMoney(gap)}>{cashMoney(gap)}</RecCell>
                    </tr>
                  );
                })}
                {!visibleTxns.length && <tr><td colSpan={5} className="cr-none">No bank transactions match.</td></tr>}
              </tbody>
            </table>
          </div>
          <footer className="cr-pfoot">
            <FootFig label="Items" sources={amountsOf(visibleTxns)} value={String(visibleTxns.length)} />
            <FootFig label="Matched" sources={amountsOf(visibleTxns.filter((txn) => txn.status !== 'OPEN'))} value={String(visibleTxns.filter((txn) => txn.status !== 'OPEN').length)} />
            <FootFig className="end" label="Open balance" sources={amountsOf(visibleTxns.filter((txn) => txn.status === 'OPEN'))} value={cashMoney(total(visibleTxns.filter((txn) => txn.status === 'OPEN')))} />
            <FootFig label="Total" sources={amountsOf(visibleTxns)} value={cashMoney(total(visibleTxns))} />
          </footer>
        </section>

        <section className="cr-panel flows" aria-label="Positional cash flows">
          <header className="cr-phead">
            <h2>Positional cash flows</h2><RecBit className="cr-n" sources={amountsOf([], visibleFlows)} display={String(visibleFlows.length)}>{visibleFlows.length}</RecBit>
            <div className="cr-tools">
              <input type="search" value={flowSearch} placeholder="Search" aria-label="Search cash flows" onChange={(event) => setFlowSearch(event.target.value)} />
            </div>
          </header>
          <div className="cr-scroll">
            <table className="cr-grid">
              <thead>
                <tr><th aria-label="Pair" /><th>Date</th><th>Position</th><th>Type</th><th className="num">Amount</th><th>Status</th></tr>
              </thead>
              <tbody>
                {visibleFlows.map((flow) => {
                  const inPair = checked.includes(flow.id);
                  const taken = flow.status === 'APPROVED' && flow.bankTxnId !== selectedId;
                  const jump = flow.bankTxnId && flow.bankTxnId !== selectedId ? flow.bankTxnId : null;
                  return (
                    <tr
                      key={flow.id}
                      className={`${jump ? 'pick ' : ''}${inPair ? 'sel' : rowTone(flow.status)}`}
                      title={jump ? 'Show the bank transaction this is paired to' : undefined}
                      onClick={jump ? () => selectTxn(jump) : undefined}
                    >
                      <td className="chk"><input type="checkbox" checked={inPair} disabled={!selected || selected.status === 'APPROVED' || taken || locked} aria-label={`Pair ${flow.positionName || flow.name}`} onClick={(event) => event.stopPropagation()} onChange={() => toggleFlow(flow.id)} /></td>
                      <RecCell className="date" sources={flowSrc(flow, 'CASHFLOW_DATE', 'Date', 'DATE')} display={flow.date}>{flow.date}</RecCell>
                      <td><SurfaceLink href={recordPath('CASH_FLOW', flow.id)} onClick={(event) => event.stopPropagation()}>{flow.positionName || flow.name}</SurfaceLink></td>
                      <RecCell sources={flowSrc(flow, 'CASHFLOW_TYPE', 'Type')} display={cashTypeLabel(flow.type)}><span className={`cr-type ${typeTone(flow.type)}`}>{cashTypeLabel(flow.type)}</span></RecCell>
                      <RecCell className="num" sources={flowSrc(flow, 'AMOUNT', 'Amount', 'CURRENCY')} display={cashMoney(flow.amount)}>{cashMoney(flow.amount)}</RecCell>
                      <td><span className={`da-st ${tone(flow.status)}`}>{STATUS_LABEL[flow.status]}</span></td>
                    </tr>
                  );
                })}
                {!visibleFlows.length && <tr><td colSpan={6} className="cr-none">No positional cash flows match.</td></tr>}
              </tbody>
            </table>
          </div>
          <footer className="cr-pfoot">
            <FootFig label="Items" sources={amountsOf([], visibleFlows)} value={String(visibleFlows.length)} />
            <FootFig label="Matched" sources={amountsOf([], visibleFlows.filter((flow) => flow.status !== 'OPEN'))} value={String(visibleFlows.filter((flow) => flow.status !== 'OPEN').length)} />
            <FootFig className="end" label="Open balance" sources={amountsOf([], visibleFlows.filter((flow) => flow.status === 'OPEN'))} value={cashMoney(total(visibleFlows.filter((flow) => flow.status === 'OPEN')))} />
            <FootFig label="Total" sources={amountsOf([], visibleFlows)} value={cashMoney(total(visibleFlows))} />
          </footer>
        </section>
      </div>

      <section className="cr-panel cr-tray" aria-label="Review tray">
        <header className="cr-phead">
          <h2>Review tray</h2>
          <span className={`da-st ${proposals.length ? 'near' : 'ok'}`}>{proposals.length ? `${proposals.length} match${proposals.length === 1 ? '' : 'es'} pending approval` : 'Nothing pending'}</span>
          {proposals.length > 0 && <RecBit className="cr-ready" sources={amountsOf(proposals.map((row) => row.txn))} display={cashMoney(proposedAmount)}>{cashMoney(proposedAmount)} ready to settle</RecBit>}
          <div className="cr-tools">
            <button type="button" className="btn btn-sm btn-primary" disabled={locked || !proposals.length} onClick={() => void approveAll()}>{approvingAll ? 'Approving…' : 'Approve all'}</button>
          </div>
        </header>
        {proposals.length > 0 ? (
          <div className="cr-scroll tray">
            <table className="cr-grid">
              <thead>
                <tr>
                  <th aria-label="Actions" /><th>Bank transaction</th><th>Bank date</th><th className="num">Bank amount</th><th>Rule</th>
                  <th>Cash flow</th><th>Type</th><th>Flow date</th><th className="num">Flow amount</th><th className="num">Difference</th>
                </tr>
              </thead>
              <tbody>
                {proposals.map(({ match, txn, flows }) => flows.map((flow, index) => {
                  const span = index === 0 ? flows.length : 0;
                  return (
                    <tr key={`${match.id}:${flow.id}`} className={`${index === 0 ? 'lead' : 'more'} ${txn.id === selectedId ? 'sel' : ''}`}>
                      {span > 0 && <td rowSpan={span} className="act"><button type="button" className="btn btn-sm btn-primary" disabled={locked} onClick={() => void onApprove(txn.id)}>Approve</button></td>}
                      {span > 0 && <td rowSpan={span}><button type="button" className="cr-link" onClick={() => selectTxn(txn.id)}>{txn.description || txn.code}</button><small>{txn.accountName}{txn.counterparty ? ` · ${txn.counterparty}` : ''}</small></td>}
                      {span > 0 && <td rowSpan={span} className="date"><RecBit sources={txnSrc(txn, 'BANK_TXN_DATE', 'Date', 'DATE')} display={txn.date}>{txn.date}</RecBit></td>}
                      {span > 0 && <td rowSpan={span} className="num"><RecBit sources={txnSrc(txn, 'BANK_TXN_AMOUNT', 'Amount', 'CURRENCY')} display={cashMoney(match.bankAmount)}>{cashMoney(match.bankAmount)}</RecBit></td>}
                      {span > 0 && <td rowSpan={span}><span className="cr-rule">{match.ruleName}</span><small>{match.confidence}% confidence</small></td>}
                      <td><SurfaceLink href={recordPath('CASH_FLOW', flow.id)}>{flow.positionName || flow.name}</SurfaceLink></td>
                      <RecCell sources={flowSrc(flow, 'CASHFLOW_TYPE', 'Type')} display={cashTypeLabel(flow.type)}><span className={`cr-type ${typeTone(flow.type)}`}>{cashTypeLabel(flow.type)}</span></RecCell>
                      <RecCell className="date" sources={flowSrc(flow, 'CASHFLOW_DATE', 'Date', 'DATE')} display={flow.date}>{flow.date}</RecCell>
                      <RecCell className="num" sources={flowSrc(flow, 'AMOUNT', 'Amount', 'CURRENCY')} display={cashMoney(flow.amount)}>{cashMoney(flow.amount)}</RecCell>
                      {span > 0 && <RecCell rowSpan={span} className={`num ${Math.abs(match.variance) < 0.01 ? 'zero' : 'neg'}`} sources={amountsOf([txn], flows)} display={cashMoney(match.variance)}>{cashMoney(match.variance)}</RecCell>}
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="cr-none">The rules have no proposed matches waiting. Pair what is left by hand above.</p>
        )}
      </section>

      <div className="cr-lower">
        <section className="cr-panel" aria-label="Tie-out">
          <header className="cr-phead">
            <h2>Tie-out</h2>
            <RecBit className={`da-st ${summary.tied ? 'ok' : 'breach'}`} sources={residualSources} display={summary.tied ? 'Tied' : `${cashMoney(summary.residual)} apart`}>{summary.tied ? 'Tied' : `${cashMoney(summary.residual)} apart`}</RecBit>
          </header>
          <div className="cr-body">
            <p className="da-note">Positional cash plus position adjustments equals bank activity plus bank adjustments.</p>
            <table className="cr-grid cr-tie">
              <thead>
                <tr><th /><th className="num">Position book</th><th className="num">Bank</th></tr>
              </thead>
              <tbody>
                <tr><td>Cash in the period</td><TieFig sources={amountsOf([], cash.flows)} value={summary.positionTotal} /><TieFig sources={amountsOf(cash.transactions)} value={summary.bankTotal} /></tr>
                <tr><td>Matched</td><TieFig sources={amountsOf([], matchedFlows)} value={summary.matchedFlowAmount} /><TieFig sources={amountsOf(matchedTxns)} value={summary.matchedBankAmount} /></tr>
                <tr><td>Adjustments</td><TieFig sources={sideAdjustments('POSITION')} value={summary.positionAdjustments} /><TieFig sources={sideAdjustments('BANK')} value={summary.bankAdjustments} /></tr>
                <tr className="net"><td>Tied balance</td><TieFig sources={positionTiedSources} value={summary.positionTied} /><TieFig sources={bankTiedSources} value={summary.bankTied} /></tr>
              </tbody>
            </table>
            {cash.adjustments.length > 0 && (
              <table className="da-mini">
                <tbody>
                  {cash.adjustments.map((item) => (
                    <tr key={item.id}>
                      <RecCell sources={src(item.id, item.reason, 'CASH_ADJUSTMENT', 'ADJ_REASON', 'Reason')} display={item.reason}><SurfaceLink href={recordPath('CASH_ADJUSTMENT', item.id)}>{item.reason}</SurfaceLink><small><RecBit sources={src(item.id, item.reason, 'CASH_ADJUSTMENT', 'ADJ_SIDE', 'Side')} display={item.side}>{item.side === 'BANK' ? 'Bank' : 'Position book'}</RecBit></small></RecCell>
                      <RecCell className="num" sources={src(item.id, item.reason, 'CASH_ADJUSTMENT', 'ADJ_AMOUNT', 'Amount', 'CURRENCY')} display={cashMoney(item.amount)}>{cashMoney(item.amount)}</RecCell>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <AdjustmentForm key={`${cash.periodEnd}:${summary.residual}:${cash.adjustments.length}`} busy={locked} clearing={clearing} sources={residualSources} onAdjust={onAdjust} />
          </div>
        </section>

        <section className="cr-panel" aria-label="Match rules">
          <header className="cr-phead">
            <h2>Match rules</h2>
            <span className="cr-ready muted">Top to bottom. The first rule that fits wins.</span>
          </header>
          <table className="cr-grid cr-rules">
            <thead>
              <tr><th>#</th><th>Rule</th><th>Window</th><th>On</th><th aria-label="Reorder" /></tr>
            </thead>
            <tbody>
              {cash.rules.map((rule, index) => (
                <tr key={rule.id} className={rule.enabled ? '' : 'approved'}>
                  <th scope="row" className="date">{index + 1}</th>
                  <td>{rule.name}<small>{ruleDetail(rule)}</small></td>
                  <td>{rule.dateDays ? `${rule.dateDays} business day${rule.dateDays === 1 ? '' : 's'}` : 'Same date'}{rule.amountTolerance > 0.01 ? ` · ${cashMoney(rule.amountTolerance)}` : ''}</td>
                  <td><input type="checkbox" checked={rule.enabled} disabled={locked} aria-label={`${rule.name} enabled`} onChange={(event) => {
                    void onRules(cash.rules.map((item) => item.id === rule.id ? { ...item, enabled: event.target.checked } : item));
                  }} /></td>
                  <td className="act">
                    <button type="button" className="btn btn-sm" disabled={locked || index === 0} aria-label={`Move ${rule.name} up`} onClick={() => move(rule.id, -1)}>↑</button>{' '}
                    <button type="button" className="btn btn-sm" disabled={locked || index === cash.rules.length - 1} aria-label={`Move ${rule.name} down`} onClick={() => move(rule.id, 1)}>↓</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}

/** A footer total: the label, and the figure, which opens the records it adds up. */
function FootFig({ label, value, sources, className }: { label: string; value: string; sources: RecBind[]; className?: string }) {
  // With no records to add up, the figure is nothing, and says so on right-click.
  const how = () => ({ title: label, value, formula: `${label} of the rows listed. No row counts towards it, so it is zero.` });
  return <RecFact className={className} sources={sources} display={value} how={how}><span>{label}</span><b>{value}</b></RecFact>;
}

/** A tie-out figure, which opens the records it adds up. */
function TieFig({ value, sources }: { value: number; sources: RecBind[] }) {
  const text = cashMoney(value);
  return <RecCell className="num" sources={sources} display={text}>{text}</RecCell>;
}

function ruleDetail(rule: CashRule): string {
  if (rule.kind === 'EXACT') return 'Same date and the same amount to the cent.';
  if (rule.kind === 'DATE_DELAY') return 'Same amount, and the dates are business days apart.';
  if (rule.kind === 'DOLLAR_VARIANCE') return 'Same date, amounts inside the tolerance.';
  if (rule.kind === 'DATE_VARIANCE') return 'Same amount, inside the business-day window.';
  if (rule.kind === 'MULTI_POSITION') return 'Cash flows on one position that sum to the bank transaction.';
  if (rule.kind === 'MULTI') return 'Cash flows from any positions that sum to the bank transaction.';
  return 'Paired by hand.';
}

function AdjustmentForm({
  busy, clearing, sources, onAdjust,
}: {
  busy: boolean;
  clearing: { amount: number; side: AdjustmentSide } | null;
  /** What the clearing amount is worked from: both sides of the tie-out. */
  sources: RecBind[];
  onAdjust: (amount: number, side: AdjustmentSide, reason: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState(clearing ? String(clearing.amount) : '');
  const [side, setSide] = useState<AdjustmentSide>(clearing?.side ?? 'BANK');
  const [reason, setReason] = useState('');
  return (
    <form className="da-editor cr-adjust" onSubmit={(event) => { event.preventDefault(); void onAdjust(Number(amount), side, reason); }}>
      <p className="da-note">{clearing ? `Post ${cashMoney(clearing.amount)} to the ${clearing.side === 'BANK' ? 'bank' : 'position book'} to tie this period.` : 'The books tie. Post another adjustment if a later item needs one.'}</p>
      <RecLabel className="amt" sources={sources} display={amount}>Amount <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></RecLabel>
      <label className="side">Side <select value={side} onChange={(event) => setSide(event.target.value as AdjustmentSide)}><option value="BANK">Bank</option><option value="POSITION">Position book</option></select></label>
      <label className="why">Reason <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why this amount ties the books" /></label>
      <button type="submit" className="btn btn-sm" disabled={busy}>Post adjustment</button>
    </form>
  );
}
