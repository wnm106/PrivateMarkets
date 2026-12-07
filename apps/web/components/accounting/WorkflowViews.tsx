'use client';

import { useEffect, useMemo, useState } from 'react';
import { Bound, Derived } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import {
  bookAccountingWorkflow,
  loadWorkflowHoldings,
  rollBackAccountingTransaction,
  rollBackAccountingWorkflow,
  type WorkflowHolding,
  type WorkflowPlan,
  type WorkflowsView,
} from '@/lib/accounting';
import {
  batchRow,
  previewOf,
  WORKFLOW_ITEM_LABELS,
  WORKFLOW_TAB_INFO,
  WORKFLOW_TAB_KEYS_OF,
  type WorkflowItem,
  type WorkflowTabKey,
} from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import type { RestructureTranche, WorkflowKind } from '@tapestrai/graphql/src/lib/accounting/workflows';
import { indexLabel } from '@tapestrai/graphql/src/lib/cashflow-engine/indexes';
import { Fig, LIST_OPTIONS, Pct, Section, Tabs, Text } from './PositionViews';

/**
 * The Accounting page's Workflows branch (docs/INVESTMENT_ACCOUNTING.md, "Workflows"): Global paydown,
 * Contract roll, Cross transfer and Restructuring, each filled in on New, checked on Preview and booked
 * from there, then listed on Booked with Roll back; and Booked batches, every booking and rollback.
 * What each tab says is built in packages/graphql/src/lib/accounting/workflow-tabs.ts.
 */

export interface PlannedWorkflow { kind: WorkflowKind; input: unknown; plan: WorkflowPlan }

interface PanelProps {
  item: WorkflowItem;
  view: WorkflowsView;
  tab: WorkflowTabKey;
  onTab: (tab: WorkflowTabKey) => void;
  planned: PlannedWorkflow | null;
  onPreview: (kind: WorkflowKind, input: unknown) => Promise<string>;
  onBooked: () => Promise<void>;
  onWindow: (window: { from: string; to: string }) => void;
}

export function WorkflowPanel(props: PanelProps) {
  const { item, view, tab, onTab } = props;
  const keys = WORKFLOW_TAB_KEYS_OF(item);
  const shown = keys.includes(tab) ? tab : keys[0];
  const canManage = view.books.some((book) => book.canManage);
  return (
    <>
      <Tabs keys={keys} labels={WORKFLOW_TAB_INFO} tab={shown} onTab={onTab} />
      {item === 'BATCHES' ? (
        <div className="acct-tab">
          <BatchesSection title={shown === 'booked' ? 'Bookings standing' : 'Rolled back'} rows={view.batches.filter((batch) => (shown === 'booked'
            ? batch.status !== 'ROLLED_BACK' && batch.kind !== 'TRANSACTION_ROLLBACK'
            : batch.status === 'ROLLED_BACK' || batch.kind === 'TRANSACTION_ROLLBACK'))} canManage={canManage} onChanged={props.onBooked} />
        </div>
      ) : shown === 'new' ? (
        <div className="acct-tab">
          {!canManage && <p className="resp-note">View only: booking needs accounting.manage.</p>}
          {item === 'GLOBAL_PAYDOWN' && <PaydownForm view={view} onPreview={props.onPreview} />}
          {item === 'CONTRACT_ROLL' && <RollForm view={view} onPreview={props.onPreview} onWindow={props.onWindow} />}
          {item === 'CROSS_TRANSFER' && <TransferForm view={view} onPreview={props.onPreview} />}
          {item === 'RESTRUCTURING' && <RestructureForm view={view} onPreview={props.onPreview} />}
        </div>
      ) : shown === 'preview' ? (
        <PreviewTab item={item} planned={props.planned && props.planned.kind === item ? props.planned : null} canManage={canManage} onBooked={async () => { await props.onBooked(); onTab('booked'); }} />
      ) : (
        <div className="acct-tab">
          <BatchesSection title={`${WORKFLOW_ITEM_LABELS[item]} bookings`} rows={view.batches.filter((batch) => batch.kind === item)} canManage={canManage} onChanged={props.onBooked} />
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// New

function PreviewButton({ busy, disabled, message }: { busy: boolean; disabled: boolean; message: string }) {
  return (
    <div className="acct-actions acct-wide">
      <button type="submit" className="btn btn-primary" disabled={busy || disabled}>{busy ? 'Working it out…' : 'Preview'}</button>
      {message && <span className="resp-note" role="status">{message}</span>}
    </div>
  );
}

function usePreview(onPreview: PanelProps['onPreview']) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const run = async (kind: WorkflowKind, input: unknown) => {
    setBusy(true);
    setMessage('');
    const error = await onPreview(kind, input);
    setBusy(false);
    setMessage(error);
  };
  return { busy, message, run };
}

const num = (value: string) => (value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value));

function PaydownForm({ view, onPreview }: { view: WorkflowsView; onPreview: PanelProps['onPreview'] }) {
  const [securityId, setSecurityId] = useState('');
  const [date, setDate] = useState(view.date);
  const [amount, setAmount] = useState('');
  const [globalOutstanding, setGlobal] = useState('');
  const preview = usePreview(onPreview);
  return (
    <Section title="Paydown across the facility">
      <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void preview.run('GLOBAL_PAYDOWN', { securityId, date, amount: num(amount), globalOutstanding: num(globalOutstanding) }); }}>
        <label className="sup-field acct-grow">
          <span>Facility</span>
          <select className="text-input" value={securityId} onChange={(event) => setSecurityId(event.target.value)}>
            <option value="">Choose a facility</option>
            {view.facilities.map((row) => <option key={row.securityId} value={row.securityId}>{row.name} ({row.books} {row.books === 1 ? 'book' : 'books'})</option>)}
          </select>
        </label>
        <label className="sup-field"><span>Received on</span><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label className="sup-field"><span>Paydown amount</span><input className="text-input" type="number" step="0.01" min="0" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
        <label className="sup-field"><span>Global outstanding</span><input className="text-input" type="number" step="0.01" min="0" value={globalOutstanding} placeholder="From the facility" onChange={(event) => setGlobal(event.target.value)} /></label>
        <PreviewButton busy={preview.busy} disabled={!securityId || !date || !num(amount)} message={preview.message} />
      </form>
    </Section>
  );
}

/** The contract terms a roll can change in the new version, beside the fixing and the end. */
const ROLL_EDITS = [
  { code: 'CONTRACT_SPREAD_BPS', label: 'Spread (bps)' },
  { code: 'CONTRACT_FLOOR_RATE', label: 'Floor (%)' },
  { code: 'CONTRACT_PIK_RATE', label: 'PIK rate (%)' },
  { code: 'CONTRACT_BASE_RATE', label: 'Base rate' },
] as const;

function RollForm({ view, onPreview, onWindow }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; onWindow: PanelProps['onWindow'] }) {
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [fixings, setFixings] = useState<Record<string, string>>({});
  const [ends, setEnds] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [from, setFrom] = useState(view.window.from);
  const [to, setTo] = useState(view.window.to);
  const preview = usePreview(onPreview);
  const chosen = view.rolls.filter((row) => picked[row.contractId]);
  const allOn = view.rolls.length > 0 && chosen.length === view.rolls.length;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void preview.run('CONTRACT_ROLL', {
      rolls: chosen.map((row) => ({
        contractId: row.contractId, fixing: num(fixings[row.contractId] || ''), endDate: ends[row.contractId] || null,
        changes: Object.fromEntries(Object.entries(edits[row.contractId] || {}).filter(([, value]) => value.trim() !== '')),
      })),
    });
  };
  const bind = (row: (typeof view.rolls)[number], code: string, label: string) => attrBind(row.contractId, 'INTEREST_CONTRACT', code, label, row.contractName);
  return (
    <>
      <Section title="Window">
        <form className="acct-form" onSubmit={(event) => { event.preventDefault(); onWindow({ from, to }); }}>
          <label className="sup-field"><span>Ending from</span><input className="text-input" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="sup-field"><span>Ending through</span><input className="text-input" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          <div className="acct-actions"><button type="submit" className="btn">Show contracts</button></div>
        </form>
      </Section>
      <Section title={`Up for roll (${view.rolls.length})`}>
        <form onSubmit={submit}>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Roll every contract listed" checked={allOn} onChange={() => setPicked(allOn ? {} : Object.fromEntries(view.rolls.map((row) => [row.contractId, true])))} /></th>
                  <th>Facility</th><th>Contract</th><th>Ends</th><th>Base rate</th><th className="num">Fixing (%)</th><th className="num">Spread (bps)</th><th>New period ends</th><th>New fixing (%)</th><th>Terms</th>
                </tr>
              </thead>
              <tbody>
                {view.rolls.length === 0 && <tr><td colSpan={10} className="resp-note">No floating contract ends in this window without a contract after it.</td></tr>}
                {view.rolls.map((row) => (
                  <RollRow key={row.contractId} row={row} on={Boolean(picked[row.contractId])} onPick={(on) => setPicked({ ...picked, [row.contractId]: on })}
                    fixing={fixings[row.contractId] || ''} onFixing={(value) => setFixings({ ...fixings, [row.contractId]: value })}
                    end={ends[row.contractId] || row.nextEnd} onEnd={(value) => setEnds({ ...ends, [row.contractId]: value })}
                    editing={editing === row.contractId} onEditing={() => setEditing(editing === row.contractId ? null : row.contractId)}
                    edits={edits[row.contractId] || {}} onEdit={(code, value) => setEdits({ ...edits, [row.contractId]: { ...(edits[row.contractId] || {}), [code]: value } })}
                    bind={bind} />
                ))}
              </tbody>
            </table>
          </div>
          <PreviewButton busy={preview.busy} disabled={!chosen.length} message={preview.message} />
        </form>
      </Section>
    </>
  );
}

function RollRow({ row, on, onPick, fixing, onFixing, end, onEnd, editing, onEditing, edits, onEdit, bind }: {
  row: WorkflowsView['rolls'][number]; on: boolean; onPick: (on: boolean) => void; fixing: string; onFixing: (value: string) => void;
  end: string; onEnd: (value: string) => void; editing: boolean; onEditing: () => void; edits: Record<string, string>; onEdit: (code: string, value: string) => void;
  bind: (row: WorkflowsView['rolls'][number], code: string, label: string) => ReturnType<typeof attrBind>;
}) {
  return (
    <>
      <tr className={on ? 'is-chosen' : undefined}>
        <td><input type="checkbox" aria-label={`Roll ${row.contractName}`} checked={on} onChange={(event) => onPick(event.target.checked)} /></td>
        <td>{row.securityName}</td>
        <td>{row.label ? <Bound bind={bind(row, 'CONTRACT_LABEL', 'Label')} value={row.label}>{row.label}</Bound> : row.contractName}</td>
        <td className="acct-nowrap"><Bound bind={bind(row, 'CONTRACT_END_DATE', 'End Date')} value={row.endDate}>{row.endDate}</Bound></td>
        <td>{row.baseRate ? <Bound bind={bind(row, 'CONTRACT_BASE_RATE', 'Base Rate')} value={row.baseRate}>{indexLabel(row.baseRate)}</Bound> : '—'}</td>
        <td className="num">{row.fixing == null ? '—' : <Bound bind={bind(row, 'CONTRACT_BASE_RATE_FIXING', 'Base Rate Fixing')} value={String(row.fixing)}>{String(row.fixing)}</Bound>}</td>
        <td className="num">{row.spreadBps == null ? '—' : <Bound bind={bind(row, 'CONTRACT_SPREAD_BPS', 'Spread (bps)')} value={String(row.spreadBps)}>{String(row.spreadBps)}</Bound>}</td>
        <td><Derived name={`New period ends, ${row.securityName}`} how={() => ({ title: `New period ends, ${row.securityName}`, value: end, formula: `The old end (${row.endDate}) plus one reset period of ${row.resetMonths} months, capped at the facility's maturity: ${row.nextEnd}. Change it here.` })}><input className="text-input acct-input-sm" type="date" aria-label={`New period end for ${row.contractName}`} value={end} onChange={(event) => onEnd(event.target.value)} /></Derived></td>
        <td><Derived name={`New fixing, ${row.securityName}`} how={() => ({ title: `New fixing, ${row.securityName}`, value: fixing || 'From the curve', formula: `The base rate fixing for the new period, in percent, as given here. Left blank, the accrual reads the ${indexLabel(row.baseRate) || 'base rate'} curve at ${row.endDate}; nothing is made up.` })}><input className="text-input acct-input-sm" type="number" step="0.0001" aria-label={`New fixing for ${row.contractName}`} placeholder="From the curve" value={fixing} onChange={(event) => onFixing(event.target.value)} /></Derived></td>
        <td><button type="button" className="btn btn-sm" aria-expanded={editing} onClick={onEditing}>{editing ? 'Done' : 'Change terms'}</button></td>
      </tr>
      {editing && (
        <tr>
          <td />
          <td colSpan={9}>
            <div className="acct-form">
              {ROLL_EDITS.map((field) => (
                <label key={field.code} className="sup-field">
                  <span>{field.label}</span>
                  {LIST_OPTIONS[field.code] ? (
                    <select className="text-input acct-input-sm" value={edits[field.code] ?? ''} onChange={(event) => onEdit(field.code, event.target.value)}>
                      <option value="">Unchanged</option>
                      {LIST_OPTIONS[field.code].map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </select>
                  ) : (
                    <input className="text-input acct-input-sm" type="text" value={edits[field.code] ?? ''} placeholder="Unchanged" onChange={(event) => onEdit(field.code, event.target.value)} />
                  )}
                </label>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function TransferForm({ view, onPreview }: { view: WorkflowsView; onPreview: PanelProps['onPreview'] }) {
  const [fromBookId, setFrom] = useState('');
  const [toBookId, setTo] = useState('');
  const [date, setDate] = useState(view.date);
  const [holdings, setHoldings] = useState<WorkflowHolding[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [faces, setFaces] = useState<Record<string, string>>({});
  const preview = usePreview(onPreview);
  useEffect(() => {
    setHoldings(null);
    setPicked({});
    setFaces({});
    if (!fromBookId) return;
    void loadWorkflowHoldings({ bookId: fromBookId }, date).then((result) => { setHoldings(result.holdings.filter((row) => row.face > 0)); setLoadError(result.error); });
  }, [fromBookId, date]);
  const chosen = (holdings || []).filter((row) => picked[row.positionId]);
  return (
    <>
      <Section title="Funds and date">
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>From fund</span>
            <select className="text-input" value={fromBookId} onChange={(event) => setFrom(event.target.value)}>
              <option value="">Choose the fund sending</option>
              {view.books.map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName}</option>)}
            </select>
          </label>
          <label className="sup-field acct-grow">
            <span>To fund</span>
            <select className="text-input" value={toBookId} onChange={(event) => setTo(event.target.value)}>
              <option value="">Choose the fund receiving</option>
              {view.books.filter((book) => book.bookId !== fromBookId).map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName}</option>)}
            </select>
          </label>
          <label className="sup-field"><span>Transfer date</span><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        </div>
      </Section>
      <Section title="Positions to transfer">
        {!fromBookId ? <p className="resp-note">Choose the fund sending to list its positions.</p> : loadError ? <div role="alert" className="resp-note resp-error">{loadError}</div> : !holdings ? <p className="resp-note">Loading its positions…</p> : (
          <form onSubmit={(event) => { event.preventDefault(); void preview.run('CROSS_TRANSFER', { fromBookId, toBookId, date, items: chosen.map((row) => ({ positionId: row.positionId, face: num(faces[row.positionId] || '') })) }); }}>
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th></th><th>Position</th><th>Facility</th><th className="num">Face held</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Accrued interest</th><th>Face to transfer</th></tr></thead>
                <tbody>
                  {holdings.length === 0 && <tr><td colSpan={8} className="resp-note">This fund holds nothing the engine keeps on {date}.</td></tr>}
                  {holdings.map((row) => {
                    const first = row.bases[0];
                    return (
                      <tr key={row.positionId} className={picked[row.positionId] ? 'is-chosen' : undefined}>
                        <td><input type="checkbox" aria-label={`Transfer ${row.positionName}`} checked={Boolean(picked[row.positionId])} onChange={(event) => setPicked({ ...picked, [row.positionId]: event.target.checked })} /></td>
                        <td>{row.positionName}</td>
                        <td>{row.securityName}</td>
                        <td className="num"><Fig name={`Face held, ${row.positionName}`} value={row.face} formula={`The position's par on ${first.basis} at the end of ${date}: its roll-forward's closing face.`} /></td>
                        <td className="num"><Fig name={`Cost, ${row.positionName}`} value={first.cost} formula={`The position's investment cost on ${first.basis} at the end of ${date}, from its roll-forward.`} /></td>
                        <td className="num"><Fig name={`Amortization, ${row.positionName}`} value={first.amortization} formula={`Discount and premium amortized to date on ${first.basis}: cost plus this is the amortized cost carried.`} /></td>
                        <td className="num"><Fig name={`Accrued interest, ${row.positionName}`} value={first.interestReceivable} formula={`Interest receivable on ${first.basis} at the end of ${date}: carried with the transfer.`} /></td>
                        <td><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Face to transfer of ${row.positionName}`} placeholder="All of it" value={faces[row.positionId] || ''} onChange={(event) => setFaces({ ...faces, [row.positionId]: event.target.value })} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PreviewButton busy={preview.busy} disabled={!chosen.length || !toBookId || !date} message={preview.message} />
          </form>
        )}
      </Section>
    </>
  );
}

let trancheSeq = 0;
const newTranche = (): RestructureTranche => ({ key: `t${(trancheSeq += 1)}`, securityId: null, name: '', code: '', face: 0, price: null, spreadBps: null, fixedRate: null, maturityDate: null });

function RestructureForm({ view, onPreview }: { view: WorkflowsView; onPreview: PanelProps['onPreview'] }) {
  const [securityId, setSecurityId] = useState('');
  const [date, setDate] = useState(view.date);
  const [method, setMethod] = useState<'CARRYOVER' | 'FAIR_VALUE'>('CARRYOVER');
  const [carryAccrued, setCarryAccrued] = useState(true);
  const [tranches, setTranches] = useState<RestructureTranche[]>(() => [newTranche()]);
  const [holders, setHolders] = useState<WorkflowHolding[] | null>(null);
  const preview = usePreview(onPreview);
  useEffect(() => {
    setHolders(null);
    if (!securityId) return;
    void loadWorkflowHoldings({ securityId }, date).then((result) => setHolders(result.holdings.filter((row) => row.face > 0)));
  }, [securityId, date]);
  const held = (holders || []).reduce((sum, row) => sum + row.face, 0);
  const set = (key: string, patch: Partial<RestructureTranche>) => setTranches(tranches.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const ready = securityId && date && tranches.length > 0 && tranches.every((row) => row.face > 0 && (method === 'CARRYOVER' || (row.price || 0) > 0));
  return (
    <>
      <Section title="The note">
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Facility restructured</span>
            <select className="text-input" value={securityId} onChange={(event) => setSecurityId(event.target.value)}>
              <option value="">Choose a facility</option>
              {view.facilities.map((row) => <option key={row.securityId} value={row.securityId}>{row.name}</option>)}
            </select>
          </label>
          <label className="sup-field"><span>Restructured on</span><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
          <label className="sup-field">
            <span>Method</span>
            <select className="text-input" value={method} onChange={(event) => setMethod(event.target.value as 'CARRYOVER' | 'FAIR_VALUE')}>
              <option value="CARRYOVER">Carry over (no gain)</option>
              <option value="FAIR_VALUE">Fair value (realize)</option>
            </select>
          </label>
          {method === 'CARRYOVER' && (
            <label className="sup-field acct-check"><input type="checkbox" checked={carryAccrued} onChange={(event) => setCarryAccrued(event.target.checked)} /><span>Carry accrued interest into the tranches</span></label>
          )}
        </div>
        {securityId && (
          <p className="resp-note">
            {holders == null ? 'Reading who holds it…' : <>Held by <Text name="Funds holding the note" value={new Set(holders.map((row) => row.bookId)).size} formula="Funds the engine keeps that hold the note on the day." /> {new Set(holders.map((row) => row.bookId)).size === 1 ? 'fund' : 'funds'}, face <Fig name="Face the platform holds" value={held} formula="Every holding fund's par at the end of the day, added up: the tranches' face is split over them in this proportion." />.</>}
          </p>
        )}
      </Section>
      <Section title="Tranches it restructures into">
        <form onSubmit={(event) => { event.preventDefault(); void preview.run('RESTRUCTURING', { securityId, date, method, carryAccrued: method === 'CARRYOVER' && carryAccrued, tranches }); }}>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Facility on file</th><th>New tranche name</th><th>Code</th><th>Face</th>{method === 'FAIR_VALUE' && <th>Price (%)</th>}<th>Spread (bps)</th><th>Fixed rate (%)</th><th>Matures</th><th></th></tr></thead>
              <tbody>
                {tranches.map((row, index) => (
                  <tr key={row.key}>
                    <td>
                      <select className="text-input acct-input-md" aria-label={`Tranche ${index + 1} on file`} value={row.securityId || ''} onChange={(event) => set(row.key, { securityId: event.target.value || null })}>
                        <option value="">New tranche</option>
                        {view.facilities.filter((item) => item.securityId !== securityId).map((item) => <option key={item.securityId} value={item.securityId}>{item.name}</option>)}
                      </select>
                    </td>
                    <td><input className="text-input acct-input-md" aria-label={`Tranche ${index + 1} name`} disabled={Boolean(row.securityId)} value={row.name || ''} placeholder={`Tranche ${index + 1}`} onChange={(event) => set(row.key, { name: event.target.value })} /></td>
                    <td><input className="text-input acct-input-sm" aria-label={`Tranche ${index + 1} code`} disabled={Boolean(row.securityId)} value={row.code || ''} placeholder="Made from the note's" onChange={(event) => set(row.key, { code: event.target.value })} /></td>
                    <td><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Tranche ${index + 1} face`} value={row.face || ''} onChange={(event) => set(row.key, { face: Number(event.target.value) || 0 })} /></td>
                    {method === 'FAIR_VALUE' && <td><input className="text-input acct-input-sm" type="number" step="0.0001" min="0" aria-label={`Tranche ${index + 1} price`} value={row.price ?? ''} onChange={(event) => set(row.key, { price: num(event.target.value) })} /></td>}
                    <td><input className="text-input acct-input-sm" type="number" step="1" aria-label={`Tranche ${index + 1} spread`} value={row.spreadBps ?? ''} placeholder="The note's" onChange={(event) => set(row.key, { spreadBps: num(event.target.value) })} /></td>
                    <td><input className="text-input acct-input-sm" type="number" step="0.0001" aria-label={`Tranche ${index + 1} fixed rate`} value={row.fixedRate ?? ''} placeholder="None" onChange={(event) => set(row.key, { fixedRate: num(event.target.value) })} /></td>
                    <td><input className="text-input acct-input-sm" type="date" aria-label={`Tranche ${index + 1} maturity`} value={row.maturityDate || ''} onChange={(event) => set(row.key, { maturityDate: event.target.value || null })} /></td>
                    <td>{tranches.length > 1 && <button type="button" className="btn btn-sm" onClick={() => setTranches(tranches.filter((item) => item.key !== row.key))}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="acct-actions"><button type="button" className="btn btn-sm" onClick={() => setTranches([...tranches, newTranche()])}>Add a tranche</button></div>
          <PreviewButton busy={preview.busy} disabled={!ready} message={preview.message} />
        </form>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Preview

const EFFECT_FORMULA: Record<string, string> = {
  face: 'Face the leg moves: out negative, in positive.',
  cost: "Investment cost the leg moves on this basis: out legs relieve the position's cost in proportion to the face they take; in legs take the same, split by new face.",
  amortization: 'Discount and premium amortized to date that goes with the face: cost plus amortization is the amortized cost carried.',
  unrealized: 'Unrealized appreciation reversed out, or carried in.',
  accruedInterest: 'Interest receivable carried with the leg.',
  proceeds: 'What the leg is settled for: the paydown at par, or the fair value of the tranches taken in exchange.',
  gain: 'Realized gain on this basis: proceeds less the amortized cost of the face relieved. A carry books none.',
};

function PreviewTab({ item, planned, canManage, onBooked }: { item: WorkflowItem; planned: PlannedWorkflow | null; canManage: boolean; onBooked: () => Promise<void> }) {
  const shown = useMemo(() => (planned ? previewOf(planned.plan) : null), [planned]);
  const bases = shown?.totals.map((row) => row.basis) || [];
  const [basis, setBasis] = useState('');
  const chosen = bases.includes(basis) ? basis : bases[0] || '';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!planned || !shown) return <div className="acct-tab"><p className="resp-note">Nothing is planned yet. Fill in the New tab and choose Preview.</p></div>;
  const book = async () => {
    setBusy(true);
    setMessage('');
    const result = await bookAccountingWorkflow(planned.kind, planned.input);
    setBusy(false);
    if (result.error) return setMessage(result.error);
    setMessage('Booked. The books it touches are queued to run.');
    await onBooked();
  };
  const name = (what: string, leg: string) => `${what}, ${leg}`;
  return (
    <div className="acct-tab">
      <Section title={shown.title}>
        {shown.blocking.length > 0 && <div role="alert" className="resp-note resp-error">{shown.blocking.map((line) => <div key={line}>{line}</div>)}</div>}
        <dl className="sup-facts">
          <dt>Takes effect</dt><dd><Text name="Takes effect" value={shown.effectiveDate} formula="The day the cash flows are dated, or the first new contract starts." /></dd>
          <dt>Books touched</dt><dd><Text name="Books touched" value={shown.books} formula="Every book the booking writes to: each is asked to run once it is booked, and the caller must manage all of them." /></dd>
          <dt>Writes</dt><dd><Text name="What the booking writes" value={`${shown.writes.cashFlows} cash flows, ${shown.writes.positions} new positions, ${shown.writes.tranches} new tranches, ${shown.writes.contracts} contracts, ${shown.writes.valuesChanged} values changed`} formula="The records the booking will create and the values on file it changes; a rollback marks each of them back." /></dd>
        </dl>
        {shown.warnings.map((line) => <p key={line} className="resp-note">{line}</p>)}
        <div className="acct-actions">
          <button type="button" className="btn btn-primary" disabled={busy || !canManage || shown.blocking.length > 0} onClick={() => void book()}>{busy ? 'Booking…' : 'Book'}</button>
          {message && <span className="resp-note" role="status">{message}</span>}
        </div>
      </Section>
      <Section title="Legs" aside={bases.length > 1 ? (
        <select className="text-input acct-input-sm" aria-label="Basis shown" value={chosen} onChange={(event) => setBasis(event.target.value)}>
          {bases.map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
      ) : chosen}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Fund</th><th>Position</th><th>What</th><th className="num">{item === 'CONTRACT_ROLL' ? 'Period' : 'Face'}</th><th className="num">Amount</th><th className="num">Share</th>{item !== 'CONTRACT_ROLL' && <><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Unrealized</th><th className="num">Accrued interest</th><th className="num">Gain</th></>}<th>Detail</th></tr></thead>
            <tbody>
              {shown.legs.length === 0 && <tr><td colSpan={12} className="resp-note">Nothing to book.</td></tr>}
              {shown.legs.map((leg) => {
                const effect = leg.byBasis[chosen];
                return (
                  <tr key={leg.key}>
                    <td>{leg.bookName}</td>
                    <td>{leg.positionName}</td>
                    <td>{leg.what}</td>
                    <td className="num">{leg.face == null ? <Text name={name('Period', leg.positionName)} value={leg.detail?.split(';')[0] || null} formula="The new contract's start (the old end) to its end." /> : <Fig name={name('Face', leg.positionName)} value={leg.face} formula={EFFECT_FORMULA.face} />}</td>
                    <td className="num">{leg.amount == null ? '—' : <Fig name={name('Amount', leg.positionName)} value={leg.amount} formula="The cash flow's amount: the paydown, the carrying value carried, or the fair value exchanged." />}</td>
                    <td className="num">{leg.sharePct == null ? '—' : <Pct name={name('Share', leg.positionName)} value={leg.sharePct} formula="A paydown: the holder's face over the global outstanding. A transfer: the part of the position moved. A restructuring: the holder's part of the note, or the tranche's part of the carrying value." />}</td>
                    {item !== 'CONTRACT_ROLL' && (['cost', 'amortization', 'unrealized', 'accruedInterest', 'gain'] as const).map((key) => (
                      <td key={key} className="num">{effect ? <Fig name={name(`${key} on ${chosen}`, leg.positionName)} value={effect[key]} formula={EFFECT_FORMULA[key]} /> : '—'}</td>
                    ))}
                    <td>{leg.detail || '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
      {item !== 'CONTRACT_ROLL' && (
        <Section title="Each basis">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Basis</th><th className="num">Face</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Unrealized</th><th className="num">Accrued interest</th><th className="num">Proceeds</th><th className="num">Gain</th></tr></thead>
              <tbody>
                {shown.totals.map((row) => (
                  <tr key={row.basis}>
                    <td>{row.basis}</td>
                    {(['face', 'cost', 'amortization', 'unrealized', 'accruedInterest', 'proceeds', 'gain'] as const).map((key) => (
                      <td key={key} className="num"><Fig name={`${key} on ${row.basis}, every leg`} value={row[key]} formula={`Every leg's ${key} on ${row.basis} added up. ${EFFECT_FORMULA[key]} A carry's out and in legs net to nil.`} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      {item === 'CONTRACT_ROLL' && shown.contracts.length > 0 && (
        <Section title="New contract versions">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Contract</th><th>Starts</th><th>Ends</th><th>Base rate</th><th className="num">Fixing (%)</th><th className="num">Spread (bps)</th><th className="num">Floor (%)</th><th>Day count</th></tr></thead>
              <tbody>
                {shown.contracts.map((contract) => {
                  const value = (code: string) => {
                    const raw = contract.attributes[code] || '';
                    if (code === 'CONTRACT_BASE_RATE') return indexLabel(raw) || null;
                    return LIST_OPTIONS[code]?.find(([listed]) => listed === raw)?.[1].split(':')[0] || raw || null;
                  };
                  const cell = (code: string, label: string) => <Text name={`${label}, ${contract.name}`} value={value(code)} formula={`The new version's ${label.toLowerCase()}: copied from the contract it rolls${code === 'CONTRACT_BASE_RATE_FIXING' ? ', or the fixing given; blank reads the curve' : ' unless changed here'}.`} />;
                  return (
                    <tr key={contract.name}>
                      <td>{contract.name}</td>
                      <td>{cell('CONTRACT_EFFECTIVE_DATE', 'Start')}</td>
                      <td>{cell('CONTRACT_END_DATE', 'End')}</td>
                      <td>{cell('CONTRACT_BASE_RATE', 'Base rate')}</td>
                      <td className="num">{cell('CONTRACT_BASE_RATE_FIXING', 'Fixing')}</td>
                      <td className="num">{cell('CONTRACT_SPREAD_BPS', 'Spread')}</td>
                      <td className="num">{cell('CONTRACT_FLOOR_RATE', 'Floor')}</td>
                      <td>{cell('CONTRACT_DAY_COUNT', 'Day count')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Booked

function BatchesSection({ title, rows, canManage, onChanged }: { title: string; rows: WorkflowsView['batches']; canManage: boolean; onChanged: () => Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [rolling, setRolling] = useState<string | null>(null);
  const shown = rows.map(batchRow);
  return (
    <Section title={`${title} (${shown.length})`}>
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Booking</th><th>Takes effect</th><th>Status</th><th>Booked</th><th className="num">Cash flows</th><th className="num">Contracts</th><th className="num">New records</th><th>Rolled back</th><th></th></tr></thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={9} className="resp-note">None yet.</td></tr>}
            {shown.map((row) => (
              <BatchRows key={row.id} row={row} open={open === row.id} onOpen={() => setOpen(open === row.id ? null : row.id)}
                rolling={rolling === row.id} onRolling={(on) => setRolling(on ? row.id : null)} canManage={canManage} onChanged={onChanged} />
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function BatchRows({ row, open, onOpen, rolling, onRolling, canManage, onChanged }: {
  row: ReturnType<typeof batchRow>; open: boolean; onOpen: () => void; rolling: boolean; onRolling: (on: boolean) => void; canManage: boolean; onChanged: () => Promise<void>;
}) {
  return (
    <>
      <tr className={open ? 'is-chosen' : undefined}>
        <td><button type="button" className="acct-linkbtn" aria-expanded={open} onClick={onOpen}>{row.title}</button><small className="acct-sub">{row.kind}</small></td>
        <td className="acct-nowrap"><Text name={`Takes effect, ${row.title}`} value={row.effectiveDate} formula="The day the booking's cash flows are dated, or its first new contract starts." /></td>
        <td>{row.status}{row.error ? <small className="acct-sub">{row.error}</small> : null}</td>
        <td><Text name={`Booked, ${row.title}`} value={`${row.bookedBy || 'Someone'}, ${new Date(row.bookedAt).toLocaleString()}`} formula="Who booked it and when (accounting.workflow_batches)." /></td>
        <td className="num"><Text name={`Cash flows, ${row.title}`} value={row.cashFlows} formula="Cash flows the booking created on positions." /></td>
        <td className="num"><Text name={`Contracts, ${row.title}`} value={row.contracts} formula="Interest contracts the booking added: rolled versions or a new tranche's copy." /></td>
        <td className="num"><Text name={`New records, ${row.title}`} value={row.positions + row.tranches} formula={`Positions (${row.positions}) and tranches (${row.tranches}) created. They stay on file after a rollback, holding nothing once the books run.`} /></td>
        <td>{row.rolledBackAt ? <Text name={`Rolled back, ${row.title}`} value={`${row.rolledBackBy || 'Someone'}, ${new Date(row.rolledBackAt).toLocaleString()}: ${row.reason || ''}`} formula="Who rolled it back, when, and the reason they gave." /> : row.reason ? <Text name={`Reason, ${row.title}`} value={row.reason} formula="The reason given for rolling the transaction back." /> : '—'}</td>
        <td>{row.rollable && canManage && <button type="button" className="btn btn-sm" onClick={() => onRolling(!rolling)}>{rolling ? 'Keep it' : 'Roll back'}</button>}</td>
      </tr>
      {rolling && (
        <tr><td colSpan={9}><RollBackForm what={row.title} onSubmit={(reason) => rollBackAccountingWorkflow(row.id, reason)} onDone={async () => { onRolling(false); await onChanged(); }} /></td></tr>
      )}
      {open && (
        <tr>
          <td colSpan={9}>
            <table className="acct-table acct-narrow">
              <thead><tr><th>Written</th><th>Code</th><th>Name</th></tr></thead>
              <tbody>
                {row.records.length === 0 && row.changes.length === 0 && <tr><td colSpan={3} className="resp-note">Nothing was written.</td></tr>}
                {row.records.map((record) => <tr key={record.id}><td>{record.domain.replace('_', ' ').toLowerCase()}{record.reused ? ' (already on file)' : ''}</td><td>{record.code}</td><td>{record.name}</td></tr>)}
                {row.changes.map((change, index) => <tr key={`c${index}`}><td>changed {change.attribute}</td><td>{change.from}</td><td>{change.record}: {change.before || 'blank'} to {change.after || 'blank'}</td></tr>)}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

/** A reason, then the rollback. Used for a booking and for one transaction. */
export function RollBackForm({ what, onSubmit, onDone }: { what: string; onSubmit: (reason: string) => Promise<{ error: string; data: unknown }>; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const result = await onSubmit(reason.trim());
    setBusy(false);
    if (result.error) return setMessage(result.error);
    setMessage('Rolled back. The books are queued to run.');
    await onDone();
  };
  return (
    <form className="acct-form" onSubmit={(event) => void submit(event)}>
      <label className="sup-field acct-grow">
        <span>Why is {what} being rolled back?</span>
        <input className="text-input" type="text" value={reason} required minLength={3} placeholder="Booked in error: …" onChange={(event) => setReason(event.target.value)} />
      </label>
      <div className="acct-actions"><button type="submit" className="btn btn-primary" disabled={busy || reason.trim().length < 3}>{busy ? 'Rolling back…' : 'Roll back'}</button></div>
      {message && <p className="resp-note acct-wide" role="status">{message}</p>}
    </form>
  );
}

/** Roll back one cash flow from a transaction row; one a workflow wrote names its booking instead. */
export function RollBackTransaction({ flow, onDone, onClose }: { flow: { id: string; label: string | null; date: string }; onDone: () => Promise<void>; onClose: () => void }) {
  return (
    <div className="rd-backdrop" role="presentation" onClick={onClose}>
      <div className="sup-dialog acct-dialog" role="dialog" aria-modal="true" aria-label="Roll back a transaction" onClick={(event) => event.stopPropagation()}>
        <div className="sup-dialog-head">
          <h2>Roll back a transaction</h2>
          <button type="button" className="btn btn-sm" onClick={onClose}>Close</button>
        </div>
        <p className="resp-note">{flow.label || flow.id}, {flow.date}</p>
        <RollBackForm what="this cash flow" onSubmit={(reason) => rollBackAccountingTransaction(flow.id, reason)} onDone={async () => { await onDone(); onClose(); }} />
      </div>
    </div>
  );
}

