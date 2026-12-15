'use client';

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChartFrame } from '@tapestrai/ui';
import { Bound, Derived, type Derivation, type DerivationRow } from '@/components/detail/DerivedValue';
import { attrBind } from '@/components/detail/InspectValue';
import {
  approveAccountingWorkflow,
  bookAccountingWorkflow,
  discardAccountingWorkflowDraft,
  formatMoney,
  loadWorkflowHoldings,
  reopenAccountingWorkflow,
  requestAccountingWorkflowApproval,
  rollBackAccountingTransaction,
  rollBackAccountingWorkflow,
  saveAccountingWorkflowDraft,
  sendBackAccountingWorkflow,
  setAccountingWorkflowApproval,
  type WorkflowHolding,
  type WorkflowPlan,
  type WorkflowsView,
} from '@/lib/accounting';
import {
  approvalOn,
  batchRow,
  checksOf,
  historyOf,
  impactOf,
  previewOf,
  summaryOf,
  WORKFLOW_ITEM_LABELS,
  WORKFLOW_ITEM_SUBTITLES,
  WORKFLOW_ITEMS,
  WORKFLOW_STEP_LABELS,
  WORKFLOW_STEPS,
  type CheckLevel,
  type WorkflowItem,
  type WorkflowStep,
} from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import type { InboxTarget } from '@tapestrai/graphql/src/lib/accounting/workflow-inbox';
import { activityOf, GLOBAL_ACTIVITIES, GLOBAL_ACTIVITY_LABELS, GLOBAL_FEE_TYPES, INTEREST_PAID_FROM, type GlobalActivity, type RestructureTranche, type WorkflowKind } from '@tapestrai/graphql/src/lib/accounting/workflows';
import type { PlanJournal } from '@tapestrai/graphql/src/lib/accounting/workflow-journal';
import { LOAN_FEE_TYPES } from '@tapestrai/graphql/src/lib/accounting/new-loan';
import { FLOWS } from '@tapestrai/graphql/src/lib/onboarding/flows';
import { RecordFields, RelatedRecord } from '@/components/onboarding/RecordForm';
import { loadOnboardingCatalog, type OnboardingCatalog } from '@/lib/onboarding';
import { blankRecord, type FormRecord } from '@/lib/onboarding-form';
import type { WorkflowBatch } from '@tapestrai/graphql/src/lib/accounting/workflow-store';
import { indexLabel } from '@tapestrai/graphql/src/lib/cashflow-engine/indexes';
import { Fig, LIST_OPTIONS, Pct, Section, Tabs, Text } from './PositionViews';

/**
 * The Accounting page's Workflows item (docs/INVESTMENT_ACCOUNTING.md, "Workflows"): tabs Inbox, Global
 * activity, Contract roll, Cross transfer, Restructuring and History. Each workflow goes Set up, Check,
 * Approve, Booked, with what it will book and its checks beside it. What each tab says is built in
 * packages/graphql/src/lib/accounting/workflow-tabs.ts and workflow-inbox.ts.
 */

/** A checked plan, and the draft or booking awaiting approval it was opened from, if any. */
export interface PlannedWorkflow { kind: WorkflowKind; input: unknown; plan: WorkflowPlan & { journal?: PlanJournal | null }; batchId?: string | null }

interface PanelProps {
  item: WorkflowItem;
  view: WorkflowsView;
  step: WorkflowStep;
  onItem: (item: WorkflowItem) => void;
  onStep: (step: WorkflowStep) => void;
  planned: PlannedWorkflow | null;
  onPreview: (kind: WorkflowKind, input: unknown) => Promise<string>;
  onBooked: () => Promise<void>;
  onWindow: (window: { from: string; to: string }) => void;
  /** Open what an Inbox next step points at: a workflow, a position, a facility or a book. */
  onGo: (target: InboxTarget) => void;
  /** A contract the Inbox asked to roll: ticked when Contract roll opens. */
  rollContract: string | null;
  /** What an Inbox next step fills Set up with: the fund, position and amount it names. */
  seed?: { kind: WorkflowKind; input: Record<string, unknown> } | null;
  /** The draft, or booking awaiting approval, open in its workflow: its inputs fill Set up. */
  opened: WorkflowBatch | null;
  /** Open a draft or a booking awaiting approval in its workflow, checked again from its inputs. */
  onOpen: (batch: WorkflowBatch) => void;
  /** Keep a just-saved draft open (so the next save updates it), or close it once booked or discarded. */
  onOpened: (batch: WorkflowBatch | null) => void;
}

const ITEM_TABS = Object.fromEntries(WORKFLOW_ITEMS.map((item) => [item, { label: WORKFLOW_ITEM_LABELS[item] }])) as Record<WorkflowItem, { label: string }>;

export function WorkflowsPanel(props: PanelProps) {
  const { item, view, onItem } = props;
  return (
    <>
      <div className="acct-wf-head">
        <small className="acct-sub">Accounting · Workflows</small>
        <div className="resp-detail-title acct-wf-title" role="heading" aria-level={2}>{item === 'INBOX' ? 'Workflows' : WORKFLOW_ITEM_LABELS[item]}<small className="acct-sub">{WORKFLOW_ITEM_SUBTITLES[item]} Read on <Text name="Workflows read on" value={view.date} formula="The As Of date in the top bar: holdings are each basis's carrying value at the end of this day, and new bookings default to it." /></small></div>
      </div>
      <Tabs keys={WORKFLOW_ITEMS} labels={ITEM_TABS} tab={item} onTab={onItem} />
      {item === 'INBOX' ? <InboxTab {...props} />
        : item === 'BATCHES' ? <HistoryTab view={view} onBooked={props.onBooked} onOpen={props.onOpen} />
          : <WorkflowTab {...props} kind={item} />}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Inbox

const SIGNAL_TONES: Record<string, string> = { AWAITING_APPROVAL: 'is-stop', SENT_BACK: 'is-warn', ROLL_DUE: 'is-info', ROLL_OVERDUE: 'is-stop', NEGATIVE_ACCRUAL: 'is-warn', INTEREST_SHORT: 'is-warn', INTEREST_UNPAID: 'is-stop', OVERLAPPING_TERMS: 'is-warn', FLAGS: 'is-warn' };

/** A headline figure of the Inbox and History. */
function Tile({ label, children, sub, tone }: { label: string; children: ReactNode; sub?: ReactNode; tone?: 'warn' }) {
  return (
    <div className="acct-tile">
      <span className="acct-tile-label">{label}</span>
      <strong className={`acct-tile-value${tone ? ' acct-warn' : ''}`}>{children}</strong>
      {sub ? <small className={`acct-tile-sub${tone ? ' acct-warn' : ''}`}>{sub}</small> : null}
    </div>
  );
}

/** How batchRow names a transaction rolled back on its own. */
const TXN_ROLLBACK = 'Transaction rolled back';

/** The records a booking created in some domains, one row each, for its counts. */
function createdRows(batch: WorkflowBatch | null | undefined, domains: string[], total: number): DerivationRow[] {
  const created = (batch?.records?.created || []).filter((row) => domains.includes(row.domain) && !row.reused);
  return itemRows(created.map((row) => ({ label: row.name || row.code, sub: `${row.domain.replace(/_/g, ' ').toLowerCase()} · ${row.code}` })), total);
}

/** The items a count is made of, one row each (at most 40), with a total row. */
function itemRows(items: Array<{ label: string; value?: string | number | null; sub?: string }>, total = items.length): DerivationRow[] {
  const shown = items.slice(0, 40).map((row) => ({ label: row.label, sub: row.sub, value: row.value == null || row.value === '' ? '1' : String(row.value) }));
  if (items.length > 40) shown.push({ label: `And ${items.length - 40} more`, sub: undefined, value: String(items.length - 40) });
  return [...shown, { label: '= Count', sub: undefined, value: String(total) }];
}

function InboxTab({ view, onItem, onGo }: PanelProps) {
  const inbox = view.inbox;
  const tiles = inbox.tiles;
  const firstDue = tiles.dueIn30Days.first;
  const signals = (kinds: string[]) => inbox.attention.filter((row) => kinds.includes(row.signal)).map((row) => ({ label: row.subject, sub: `${row.label}: ${row.why}` }));
  const batchItems = (keep: (batch: WorkflowsView['batches'][number]) => boolean) => view.batches.filter(keep).map((batch) => ({ label: batch.title, sub: `${batch.status.replace(/_/g, ' ').toLowerCase()} · effective ${batch.effectiveDate}` }));
  const isRolledBack = (batch: WorkflowsView['batches'][number]) => batch.status === 'ROLLED_BACK' || batch.kind === 'TRANSACTION_ROLLBACK';
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Due in 30 days" sub={firstDue ? `${firstDue.facility} contract ends ${firstDue.endDate}` : `Nothing ends by ${inbox.dueBy}`}>
          <Text name="Rolls due in 30 days" rows={itemRows(signals(['ROLL_DUE', 'ROLL_OVERDUE']), tiles.dueIn30Days.count)} value={tiles.dueIn30Days.count} formula={`Floating contracts ending by ${inbox.dueBy} (30 days after the As Of day), or already ended, with no contract after them in their currency.`} />
        </Tile>
        <Tile label="Needs review first" tone={tiles.needsReview.count ? 'warn' : undefined} sub="Before any workflow touches them">
          <Text name="Needs review first" rows={itemRows(signals(['NEGATIVE_ACCRUAL', 'OVERLAPPING_TERMS', 'FLAGS']), tiles.needsReview.count)} value={tiles.needsReview.count} formula="Negative accruals, facilities with overlapping terms and books with flags, each a row under Needs attention." />
        </Tile>
        <Tile label="Interest short or unpaid" tone={tiles.paymentsOwed.count ? 'warn' : undefined} sub={tiles.paymentsOwed.count ? <>Owed <Fig name="Interest still owed" value={tiles.paymentsOwed.amount} formula="Interest accrued for payments whose day has passed, less what came in, was written off or was reversed, added over the positions in the row count." /></> : 'Every payment due came in'}>
          <Text name="Interest short or unpaid" rows={itemRows(signals(['INTEREST_SHORT', 'INTEREST_UNPAID']), tiles.paymentsOwed.count)} value={tiles.paymentsOwed.count} formula={`Positions with a payment due by ${inbox.date} that came in short (${tiles.paymentsOwed.count - tiles.paymentsOwed.unpaid}) or not at all (${tiles.paymentsOwed.unpaid}), from the books' last run.`} />
        </Tile>
        <Tile label="Drafts" sub="Yours, not booked">
          <Text name="Drafts" rows={itemRows(batchItems((batch) => batch.status === 'DRAFT' && Boolean(batch.isMine)), tiles.drafts.count)} value={tiles.drafts.count} formula={tiles.drafts.note} />
        </Tile>
        <Tile label="Awaiting approval" tone={tiles.awaitingApproval.yours ? 'warn' : undefined} sub={tiles.awaitingApproval.yours ? `${tiles.awaitingApproval.yours} for you to approve` : tiles.awaitingApproval.on ? 'Maker-checker on' : 'Maker-checker off'}>
          <Text name="Awaiting approval" rows={itemRows(batchItems((batch) => batch.status === 'AWAITING_APPROVAL'), tiles.awaitingApproval.count)} value={tiles.awaitingApproval.count} formula={tiles.awaitingApproval.note} />
        </Tile>
        <Tile label="Booked and standing" sub="Rollback open until the day locks">
          <Text name="Booked and standing" rows={itemRows(batchItems((batch) => (batch.status === 'BOOKED' || batch.status === 'FAILED') && batch.kind !== 'TRANSACTION_ROLLBACK'), tiles.standing.count)} value={tiles.standing.count} formula="Bookings booked (or failed part way) and not rolled back. Each can be rolled back until its effective day is locked in a book it touches." />
        </Tile>
        <Tile label="Rolled back" sub={tiles.rolledBack.days.length ? `On ${tiles.rolledBack.days.join(', ')}` : 'None'}>
          <Text name="Rolled back" rows={itemRows(batchItems((batch) => batch.status !== 'DISCARDED' && isRolledBack(batch)), tiles.rolledBack.count)} value={tiles.rolledBack.count} formula="Bookings rolled back, and transactions rolled back on their own." />
        </Tile>
      </div>

      <Section title="Needs attention">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Signal</th><th>Position · book</th><th>Why it matters</th><th>Due</th><th>Next step</th></tr></thead>
            <tbody>
              {inbox.attention.length === 0 && <tr><td colSpan={5} className="resp-note">Nothing needs attention on {inbox.date}.</td></tr>}
              {inbox.attention.map((row) => (
                <tr key={row.key}>
                  <td><span className={`acct-pill ${SIGNAL_TONES[row.signal] || ''}`}>{row.label}</span></td>
                  <td><Text name={`${row.label}: what it is on`} value={row.subject} formula="The facility and contract, the position and book, or the books and how many items each run flagged." /></td>
                  <td>{row.amount == null
                    ? <Text name={`${row.label}: why it matters`} value={row.why} formula="Worked out from the contracts, the roll-forward and the last runs on file on the As Of day." />
                    : row.signal === 'INTEREST_SHORT' || row.signal === 'INTEREST_UNPAID'
                      ? <Derived name={`${row.label}, ${row.subject}`} how={() => ({ title: `Interest still owed, ${row.subject}`, value: formatMoney(row.amount), formula: 'Interest accrued for each payment whose day has passed, less the cash that came in for it and anything written off or reversed, from the books\' last run (its true-ups) on the basis named, added over the payments still owed.' })}>{row.why}</Derived>
                      : <Derived name={`${row.label}, ${row.subject}`} how={() => ({ title: `Interest receivable, ${row.subject}`, value: formatMoney(row.amount), formula: 'The position\'s interest receivable at the end of the As Of day, from its roll-forward on the basis named: accrued interest less interest received. Below nil means cash was received before the interest it pays was accrued.' })}>{row.why}</Derived>}</td>
                  <td className="acct-nowrap"><Text name={`${row.label}: due`} value={row.due} formula={row.signal === 'INTEREST_SHORT' || row.signal === 'INTEREST_UNPAID' ? 'The oldest payment still owed: its pay date, and the days from it to the As Of day.' : row.dueDate ? 'The contract\'s end date and the days from the As Of day to it.' : 'The step it must be cleared before.'} /></td>
                  <td><button type="button" className="acct-linkbtn" onClick={() => onGo(row.next.target)}>{row.next.label}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Start a workflow">
        <div className="acct-cards">
          {inbox.starts.map((card) => (
            <button key={card.kind} type="button" className="acct-card" onClick={() => onItem(card.kind)}>
              <strong>{card.label}</strong>
              <span>{card.purpose}</span>
              <small className="acct-muted">Use when: {card.useWhen}</small>
              <small className="acct-card-foot">
                {card.due ? `${card.due.count} due by ${card.due.by}` : card.last ? `Last: ${card.last.status}, ${card.last.day}` : 'None yet'}
              </small>
            </button>
          ))}
        </div>
      </Section>

      <div className="acct-split-even">
        <Section title="Books in scope">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Book</th><th>Coverage</th><th>Locked through</th><th className="num">Flags</th><th className="num">Facilities</th></tr></thead>
              <tbody>
                {inbox.books.length === 0 && <tr><td colSpan={5} className="resp-note">No book is kept by the engine yet.</td></tr>}
                {inbox.books.map((row) => (
                  <tr key={row.bookId}>
                    <td><button type="button" className="acct-linkbtn" onClick={() => onGo({ kind: 'book', bookId: row.bookId, tab: 'close' })}>{row.book}</button></td>
                    <td><span className="acct-pill"><Text name={`Coverage, ${row.book}`} value={row.coverage} formula={`How the engine keeps the book on ${row.bases.join(', ')}: Shadow beside another book of record, or the book of record.`} /></span></td>
                    <td className={row.lockedThrough ? undefined : 'acct-warn'}><Text name={`Locked through, ${row.book}`} value={row.lockedThrough || 'Not locked'} formula="The last day locked on every engine basis of the book: the earliest of their locks. A booking dated on or before it can no longer be rolled back." /></td>
                    <td className="num"><Text name={`Flags, ${row.book}`} value={row.flags} formula="Items flagged by the book's last run, added over its engine bases." /></td>
                    <td className="num"><Text name={`Facilities, ${row.book}`} value={row.facilities} formula="Facilities the book holds a position in that the engine keeps." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
        <Section title="Recent bookings" aside={<button type="button" className="acct-linkbtn" onClick={() => onItem('BATCHES')}>History</button>}>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Booking</th><th>Effective</th><th>Status</th><th>Reason</th></tr></thead>
              <tbody>
                {inbox.recent.length === 0 && <tr><td colSpan={4} className="resp-note">Nothing booked yet.</td></tr>}
                {inbox.recent.map((row) => (
                  <tr key={row.id}>
                    <td>{row.title}</td>
                    <td className="acct-nowrap"><Text name={`Effective, ${row.title}`} value={row.effectiveDate} formula="The day the booking's cash flows are dated, or its first new contract starts." /></td>
                    <td><span className="acct-pill">{row.status}</span></td>
                    <td><Text name={`Reason, ${row.title}`} value={row.reason} formula="The reason given when it was rolled back." /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A workflow: Set up, Check, Approve, Booked

export function Stepper({ step, checked, onStep, steps = WORKFLOW_STEPS }: { step: WorkflowStep; checked: boolean; onStep: (step: WorkflowStep) => void; steps?: readonly WorkflowStep[] }) {
  const at = steps.indexOf(step);
  return (
    <ol className="acct-steps" aria-label="Steps">
      {steps.map((key, index) => {
        const done = index < at;
        const reachable = key !== 'check' || checked;
        return (
          <li key={key} className={`${index <= at ? 'is-reached' : ''}${index === at ? ' is-current' : ''}`}>
            <button type="button" disabled={!reachable} aria-current={index === at ? 'step' : undefined} onClick={() => onStep(key)}>
              <span className="acct-step-dot" aria-hidden="true" data-mark={done ? '✓' : String(index + 1)} />
              {WORKFLOW_STEP_LABELS[key]}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

const CHECK_MARKS: Record<CheckLevel, string> = { ok: '✓', warn: '!', stop: '×' };

export function ChecksList({ rows }: { rows: Array<{ level: CheckLevel; text: string }> }) {
  return (
    <ul className="acct-checks">
      {rows.map((row, index) => (
        <li key={index} className={`is-${row.level}`}>
          <span className="acct-check-mark" aria-label={row.level === 'ok' ? 'Passes' : row.level === 'warn' ? 'Warning' : 'Stops booking'}>{CHECK_MARKS[row.level]}</span>
          <Text name={`Check: ${row.text.slice(0, 40)}`} value={row.text} formula="Worked out from the plan and what is on file: the books' locks and last runs, the Inbox signals, and earlier bookings." />
        </li>
      ))}
    </ul>
  );
}

/** Before Check: what the Inbox says about this workflow, as checks. */
function setupChecks(view: WorkflowsView, kind: WorkflowKind) {
  const rows: Array<{ level: CheckLevel; text: string }> = [];
  for (const signal of view.inbox.attention) {
    if (kind === 'CONTRACT_ROLL' && (signal.signal === 'ROLL_DUE' || signal.signal === 'ROLL_OVERDUE')) rows.push({ level: signal.signal === 'ROLL_DUE' ? 'ok' : 'warn', text: `${signal.subject} ends ${signal.due}.` });
    if (kind === 'CROSS_TRANSFER' && signal.signal === 'NEGATIVE_ACCRUAL') rows.push({ level: 'stop', text: `${signal.subject} cannot transfer: ${signal.why}` });
    if ((kind === 'GLOBAL_PAYDOWN' || kind === 'RESTRUCTURING') && signal.signal === 'OVERLAPPING_TERMS') rows.push({ level: 'warn', text: `${signal.subject.split(' · ')[0]} has overlapping contracts; a ${WORKFLOW_ITEM_LABELS[kind].toLowerCase()} inherits them.` });
  }
  if (!rows.length) rows.push({ level: 'ok', text: 'Nothing in the Inbox bears on this workflow. Fill it in and choose Check.' });
  return rows;
}

function WorkflowTab(props: PanelProps & { kind: WorkflowKind }) {
  const { kind, view, step, onStep, planned } = props;
  const canManage = view.books.some((book) => book.canManage);
  const checked = planned && planned.kind === kind ? planned : null;
  const shown: WorkflowStep = step === 'check' && !checked ? 'setup' : step;
  const opened = props.opened && props.opened.kind === kind ? props.opened : null;
  // An opened draft fills Set up with its inputs; an Inbox next step with the position it names.
  const inboxSeed = !opened && props.seed && props.seed.kind === kind ? props.seed.input : null;
  const seed = (opened?.input?.input as Seed) || inboxSeed || null;
  const seedKey = opened?.id || (inboxSeed ? `inbox:${JSON.stringify(inboxSeed)}` : 'new');
  return (
    <div className="acct-tab">
      <Stepper step={shown} checked={Boolean(checked)} onStep={onStep} />
      <div className={`acct-wf-grid${shown === 'setup' || shown === 'check' ? '' : ' is-wide'}`}>
        <div className="acct-wf-main">
          {!canManage && shown === 'setup' && <p className="resp-note">View only: booking needs accounting.manage.</p>}
          {opened && shown !== 'approve' && <OpenedNote batch={opened} />}
          {/* The form stays mounted through Check, so Back to set up keeps what was filled in. An opened draft
              fills it with its inputs. */}
          <div className={`acct-tab acct-tab-flat${shown === 'setup' ? '' : ' is-hidden'}`}>
            {kind === 'NEW_LOAN' && <NewLoanForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
            {kind === 'GLOBAL_PAYDOWN' && <ActivityForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
            {kind === 'CONTRACT_ROLL' && <RollForm key={seedKey} view={view} onPreview={props.onPreview} onWindow={props.onWindow} pick={props.rollContract} initial={seed} />}
            {kind === 'CROSS_TRANSFER' && <TransferForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
            {kind === 'RESTRUCTURING' && <RestructureForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
            {kind === 'INTEREST_SHORTFALL' && <InterestShortfallForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
            {kind === 'NON_ACCRUAL' && <NonAccrualForm key={seedKey} view={view} onPreview={props.onPreview} initial={seed} />}
          </div>
          {shown === 'check' && checked && <CheckMain kind={kind} planned={checked} onEdit={() => onStep('setup')} />}
          {shown === 'approve' && <ApproveStep kind={kind} view={view} onChanged={props.onBooked} onOpen={props.onOpen} onBooked={async () => { await props.onBooked(); onStep('booked'); }} />}
          {shown === 'booked' && <BatchesSection title={`${WORKFLOW_ITEM_LABELS[kind]} bookings`} rows={view.batches.filter((batch) => batch.kind === kind && batch.status !== 'DRAFT' && batch.status !== 'AWAITING_APPROVAL')} canManage={canManage} onChanged={props.onBooked} view={view} />}
        </div>
        {(shown === 'setup' || shown === 'check') && (
          <aside className="acct-wf-rail">
            {shown === 'check' && checked
              ? <CheckRail view={view} planned={checked} opened={opened} canManage={canManage} onBack={() => onStep('setup')} onKept={async (next, batch) => { props.onOpened(batch); await props.onBooked(); onStep(next); }} />
              : (
                <>
                  <section className="acct-rail-box is-primary">
                    <h4>What this will book</h4>
                    <p className="resp-note">Worked out at Check, from what is on file on the day you give. Nothing is written until Book.</p>
                  </section>
                  <section className="acct-rail-box">
                    <h4>Checks</h4>
                    <ChecksList rows={setupChecks(view, kind)} />
                  </section>
                </>
              )}
          </aside>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Set up

function PreviewButton({ busy, disabled, message }: { busy: boolean; disabled: boolean; message: string }) {
  return (
    <div className="acct-actions acct-wide">
      <button type="submit" className="btn btn-primary" disabled={busy || disabled}>{busy ? 'Checking…' : 'Check'}</button>
      {message && <span className="resp-note" role="status">{message}</span>}
    </div>
  );
}

export function usePreview(onPreview: PanelProps['onPreview']) {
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

/** A draft's inputs, read back into a form. */
type Seed = Record<string, unknown> | null;
const str = (value: unknown, fallback = '') => (value == null ? fallback : String(value));

/** What a facility's or a position's own page fixes before the form opens: the facility, the activity and, on a position, the one holder. */
export interface ActivityFixed { securityId: string; activity: GlobalActivity; positionId?: string | null }

const ACTIVITY_AMOUNT: Record<GlobalActivity, { label: string; how: string }> = {
  PAYDOWN: { label: 'Paydown amount', how: 'The principal repaid across the whole facility, as given from the agent notice. Each holder takes its face over the global outstanding.' },
  INTEREST: { label: 'Interest received', how: 'The interest paid across the whole facility, as given from the agent notice. Each holder takes its face over the global outstanding. Left blank, each fund takes what it has accrued and not received.' },
  DRAW: { label: 'Draw amount', how: 'The principal drawn across the whole facility, as face. Each holder funds its face over the global outstanding, at the price given.' },
  FEE: { label: 'Fee amount', how: 'The fee paid across the whole facility. Each holder takes its face over the global outstanding.' },
};
const isDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * A global activity on a facility: an interest payment, a principal draw, a principal payment or a fee,
 * split over the funds that hold it. The Workflows tab picks the facility and the activity; a facility's or
 * a position's own page fixes them.
 */
export function ActivityForm({ view, onPreview, initial, fixed }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed; fixed?: ActivityFixed | null }) {
  const [securityId, setSecurityId] = useState(fixed?.securityId || str(initial?.securityId));
  const [activity, setActivity] = useState<GlobalActivity>(fixed?.activity || activityOf(initial?.activity));
  const positionId = fixed ? fixed.positionId || '' : str(initial?.positionId);
  const [date, setDate] = useState(str(initial?.date, view.date));
  const [amount, setAmount] = useState(str(initial?.amount));
  const [globalOutstanding, setGlobal] = useState(str(initial?.globalOutstanding));
  const [price, setPrice] = useState(str(initial?.price));
  const [feeType, setFeeType] = useState(str(initial?.feeType, GLOBAL_FEE_TYPES[0][0]));
  const [paidFrom, setPaidFrom] = useState(str(initial?.paidFrom, INTEREST_PAID_FROM[0][0]));
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries((initial?.amounts as Record<string, number> | null) || {}).map(([id, value]) => [id, String(value)])));
  const [holdings, setHoldings] = useState<WorkflowHolding[] | null>(null);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    setHoldings(null);
    if (!securityId || !isDay(date)) return;
    let live = true;
    void loadWorkflowHoldings({ securityId }, date).then((result) => { if (live) { setHoldings(result.holdings); setLoadError(result.error); } });
    return () => { live = false; };
  }, [securityId, date]);
  const preview = usePreview(onPreview);
  const holders = (holdings || []).filter((row) => (positionId ? row.positionId === positionId : activity === 'DRAW' || row.face > 0));
  const platform = (holdings || []).reduce((sum, row) => sum + Math.max(0, row.face), 0);
  const accruedOf = (row: WorkflowHolding) => Math.max(0, row.bases.find((basis) => Math.abs(basis.interestReceivable) > 0.005)?.interestReceivable ?? 0);
  const byHand = Object.fromEntries(Object.entries(amounts).map(([id, value]) => [id, num(value)]).filter(([id, value]) => value && holders.some((row) => row.positionId === id))) as Record<string, number>;
  const what = ACTIVITY_AMOUNT[activity];
  const ready = Boolean(securityId) && isDay(date) && (activity === 'INTEREST' || Boolean(num(amount)) || Object.keys(byHand).length > 0);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void preview.run('GLOBAL_PAYDOWN', {
      securityId, date, activity, amount: num(amount), globalOutstanding: positionId ? null : num(globalOutstanding),
      ...(positionId ? { positionId } : {}),
      ...(activity === 'DRAW' && num(price) ? { price: num(price) } : {}),
      ...(activity === 'FEE' ? { feeType } : {}),
      ...(activity === 'INTEREST' && paidFrom !== 'CASH' ? { paidFrom } : {}),
      ...(Object.keys(byHand).length ? { amounts: byHand } : {}),
    });
  };
  return (
    <form className="acct-tab acct-tab-flat" onSubmit={submit}>
      <Section title={fixed ? `${GLOBAL_ACTIVITY_LABELS[activity]}${positionId ? ' on this position' : ' across the facility'}` : 'Activity across the facility'}>
        <div className="acct-form">
          {!fixed && (
            <label className="sup-field acct-grow">
              <span>Facility</span>
              <select className="text-input" value={securityId} onChange={(event) => { setSecurityId(event.target.value); setAmounts({}); }}>
                <option value="">Choose a facility</option>
                {view.facilities.map((row) => <option key={row.securityId} value={row.securityId}>{row.name} ({row.books} {row.books === 1 ? 'book' : 'books'})</option>)}
              </select>
            </label>
          )}
          {!fixed && (
            <label className="sup-field">
              <span>Activity</span>
              <select className="text-input" value={activity} onChange={(event) => setActivity(activityOf(event.target.value))}>
                {GLOBAL_ACTIVITIES.map((code) => <option key={code} value={code}>{GLOBAL_ACTIVITY_LABELS[code]}</option>)}
              </select>
            </label>
          )}
          <label className="sup-field"><span>{activity === 'DRAW' ? 'Drawn on' : 'Received on'}</span><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
          <label className="sup-field"><span>{what.label}</span><Derived name={what.label} how={() => ({ title: what.label, value: amount || (activity === 'INTEREST' ? 'What is accrued' : 'Not given'), formula: positionId ? `This position's own amount of the ${GLOBAL_ACTIVITY_LABELS[activity].toLowerCase()}.${activity === 'INTEREST' ? ' Left blank, what it has accrued and not received.' : ''}` : what.how })}><input className="text-input" type="number" step="0.01" min="0" value={amount} placeholder={activity === 'INTEREST' ? 'What is accrued' : undefined} onChange={(event) => setAmount(event.target.value)} /></Derived></label>
          {!positionId && <label className="sup-field"><span>Global outstanding</span><Derived name="Global outstanding" how={() => ({ title: 'Global outstanding', value: globalOutstanding || 'From the facility', formula: "The facility's outstanding across every lender. Left blank, the facility's Current Outstanding Amount is read; with none on file, the platform's own holdings." })}><input className="text-input" type="number" step="0.01" min="0" value={globalOutstanding} placeholder="From the facility" onChange={(event) => setGlobal(event.target.value)} /></Derived></label>}
          {activity === 'DRAW' && <label className="sup-field"><span>Price (%)</span><Derived name="Draw price" how={() => ({ title: 'Price (%)', value: price || '100', formula: 'What is paid for the face drawn, in percent of face. Left blank, the draw funds at par (100). Under 100 the difference is discount, accreted to face on a basis that amortizes.' })}><input className="text-input acct-input-sm" type="number" step="0.0001" min="0" value={price} placeholder="100" onChange={(event) => setPrice(event.target.value)} /></Derived></label>}
          {activity === 'INTEREST' && (
            <label className="sup-field">
              <span>Paid from</span>
              <select className="text-input" value={paidFrom} onChange={(event) => setPaidFrom(event.target.value)}>
                {INTEREST_PAID_FROM.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </label>
          )}
          {activity === 'FEE' && (
            <label className="sup-field">
              <span>Fee type</span>
              <select className="text-input" value={feeType} onChange={(event) => setFeeType(event.target.value)}>
                {GLOBAL_FEE_TYPES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </label>
          )}
        </div>
      </Section>
      {securityId && (
        <Section title={positionId ? 'What the position holds' : `Funds that hold it${holdings ? ` · ${holders.length}` : ''}`}>
          {loadError && <p className="resp-note resp-error" role="alert">{loadError}</p>}
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Fund</th><th>Position</th><th className="num">Face</th><th className="num">Share of our funds</th><th className="num">Accrued interest</th>{!positionId && <th>Amount set by hand</th>}</tr></thead>
              <tbody>
                {!holdings && <tr><td colSpan={6} className="resp-note">{isDay(date) ? 'Reading what each fund holds…' : 'Give the date to read what each fund holds.'}</td></tr>}
                {holdings && holders.length === 0 && <tr><td colSpan={6} className="resp-note">No fund holds this facility on {date}.</td></tr>}
                {holders.map((row) => (
                  <tr key={row.positionId}>
                    <td><Text name={`Fund, ${row.positionName}`} value={row.bookName} formula="A fund whose books the engine keeps and that holds the facility on the day." /></td>
                    <td><Text name={`Position, ${row.bookName}`} value={row.positionName} formula="The fund's position in the facility: the cash flow is written on it." /></td>
                    <td className="num"><Fig name={`Face, ${row.bookName}`} value={row.face} formula="Face the fund holds at the end of the day, from its roll-forward on its first basis." rows={row.bases.map((basis) => ({ label: basis.basis, value: formatMoney(basis.face) }))} /></td>
                    <td className="num"><Pct name={`Share of our funds, ${row.bookName}`} value={platform ? (Math.max(0, row.face) / platform) * 100 : null} formula="The fund's face over the face every fund here holds. Check works the share out over the global outstanding, so the funds take only their part of an amount paid to every lender." rows={[{ label: 'Face', value: formatMoney(row.face) }, { label: 'Held by our funds', value: formatMoney(platform) }]} /></td>
                    <td className="num"><Fig name={`Accrued interest, ${row.bookName}`} value={accruedOf(row)} formula="Interest accrued and not received before the day's own accrual, on the first basis that carries a receivable: what an interest payment is set against." rows={row.bases.map((basis) => ({ label: basis.basis, value: formatMoney(basis.interestReceivable) }))} /></td>
                    {!positionId && <td><Derived name={`Amount set by hand, ${row.bookName}`} how={() => ({ title: `Amount set by hand, ${row.bookName}`, value: amounts[row.positionId] || 'Pro rata', formula: "Left blank, the fund takes its share by face. An amount given here is booked for the fund in place of its share: a draw funded by commitment, or what the agent's notice says the fund received." })}><input className="text-input acct-input-md" type="number" step="0.01" min="0" aria-label={`Amount for ${row.bookName}`} placeholder="Pro rata" value={amounts[row.positionId] || ''} onChange={(event) => setAmounts({ ...amounts, [row.positionId]: event.target.value })} /></Derived></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      <PreviewButton busy={preview.busy} disabled={!ready} message={preview.message} />
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// Write off interest and Non-accrual

const SHORTFALL_ACTIONS: Array<[string, string]> = [['WRITE_OFF', 'Write off'], ['RESERVE', 'Reserve'], ['RELEASE', 'Release reserve']];

/** The fund, position and day a write-off or non-accrual is booked on, with what the position carries on each basis. */
function usePositionPick(view: WorkflowsView, initial: Seed) {
  const [bookId, setBookId] = useState(str(initial?.bookId, view.books.length === 1 ? view.books[0].bookId : ''));
  const [positionId, setPositionId] = useState(str(initial?.positionId));
  const [date, setDate] = useState(str(initial?.date, view.date));
  const [holdings, setHoldings] = useState<WorkflowHolding[] | null>(null);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    setHoldings(null);
    if (!bookId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    void loadWorkflowHoldings({ bookId }, date).then((result) => { setHoldings(result.holdings.filter((row) => row.face > 0)); setLoadError(result.error); });
  }, [bookId, date]);
  const holding = (holdings || []).find((row) => row.positionId === positionId) || null;
  return { bookId, setBookId: (id: string) => { setBookId(id); setPositionId(''); }, positionId, setPositionId, date, setDate, holdings, holding, loadError };
}

function PositionPickFields({ view, pick, dateLabel }: { view: WorkflowsView; pick: ReturnType<typeof usePositionPick>; dateLabel: string }) {
  return (
    <>
      <label className="sup-field acct-grow">
        <span>Fund</span>
        <select className="text-input" value={pick.bookId} onChange={(event) => pick.setBookId(event.target.value)}>
          <option value="">Choose a fund</option>
          {view.books.map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName}</option>)}
        </select>
      </label>
      <label className="sup-field acct-grow">
        <span>Position</span>
        <select className="text-input" value={pick.positionId} disabled={!pick.holdings} onChange={(event) => pick.setPositionId(event.target.value)}>
          <option value="">{!pick.bookId ? 'Choose a fund first' : !pick.holdings ? 'Loading positions…' : 'Choose a position'}</option>
          {(pick.holdings || []).map((row) => <option key={row.positionId} value={row.positionId}>{row.securityName} · {row.positionName}</option>)}
        </select>
      </label>
      <label className="sup-field"><span>{dateLabel}</span><input className="text-input" type="date" value={pick.date} onChange={(event) => pick.setDate(event.target.value)} /></label>
      {pick.loadError && <p className="resp-note resp-error acct-wide" role="alert">{pick.loadError}</p>}
    </>
  );
}

/** What the picked position carries on each basis at the start of the day: interest receivable and reserve. */
function CarriedTable({ pick }: { pick: ReturnType<typeof usePositionPick> }) {
  const holding = pick.holding;
  if (!holding) return <p className="resp-note">Pick a position to see the interest it carries on {pick.date}.</p>;
  return (
    <div className="acct-tablewrap">
      <table className="acct-table">
        <thead><tr><th>Basis</th><th className="num">Face</th><th className="num">Interest receivable</th><th className="num">Reserve held</th></tr></thead>
        <tbody>
          {holding.bases.map((row) => (
            <tr key={row.basis}>
              <td>{row.basis}</td>
              <td className="num"><Fig name={`Face, ${holding.positionName}, ${row.basis}`} value={row.face} formula={`Face held at the end of ${pick.date}, from the position's roll-forward on ${row.basis}.`} /></td>
              <td className="num"><Fig name={`Interest receivable, ${holding.positionName}, ${row.basis}`} value={row.interestReceivable} formula={`Interest accrued and not yet received at the start of ${pick.date} (before that day's accrual), from the position's roll-forward on ${row.basis}. A cash basis never accrues, so it carries none.`} /></td>
              <td className="num"><Fig name={`Reserve held, ${holding.positionName}, ${row.basis}`} value={row.interestReserve ?? 0} formula={`The reserve for uncollectible interest held against the position at the end of ${pick.date} on ${row.basis}: reserves taken less releases.`} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The Inbox's interest short or unpaid rows for a fund. */
function PaymentsOwed({ view, bookId, onPick }: { view: WorkflowsView; bookId: string; onPick: (positionId: string, amount: number | null) => void }) {
  const rows = view.inbox.attention.filter((row) => (row.signal === 'INTEREST_SHORT' || row.signal === 'INTEREST_UNPAID') && row.next.target.kind === 'workflow' && (!bookId || row.next.target.bookId === bookId));
  return (
    <div className="acct-tablewrap">
      <table className="acct-table">
        <thead><tr><th>Signal</th><th>Position · book</th><th>Due</th><th className="num">Still owed</th><th /></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={5} className="resp-note">No payment is short or unpaid on {view.date}{bookId ? ' in this fund' : ''}.</td></tr>}
          {rows.map((row) => {
            const target = row.next.target as Extract<InboxTarget, { kind: 'workflow' }>;
            return (
              <tr key={row.key}>
                <td><span className={`acct-pill ${SIGNAL_TONES[row.signal] || ''}`}>{row.label}</span></td>
                <td><Text name={`${row.label}: what it is on`} value={row.subject} formula={row.why} /></td>
                <td className="acct-nowrap"><Text name={`${row.label}: due`} value={row.due} formula="The payment's pay date, and the days since it to the As Of day." /></td>
                <td className="num"><Fig name={`Still owed, ${row.subject}`} value={row.amount} formula="Interest accrued for the payment (and any later ones still owed) less what came in, was written off or was reversed, from the books' last run on the first basis that accrues." /></td>
                <td><button type="button" className="acct-linkbtn" onClick={() => onPick(target.positionId || '', row.amount)}>Use</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InterestShortfallForm({ view, onPreview, initial }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed }) {
  const pick = usePositionPick(view, initial);
  const [action, setAction] = useState(str(initial?.action, 'WRITE_OFF'));
  const [amount, setAmount] = useState(str(initial?.amount));
  const [reason, setReason] = useState(str(initial?.reason));
  const preview = usePreview(onPreview);
  return (
    <>
      <Section title="Interest to write off or reserve" aside="Against interest income">
        <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void preview.run('INTEREST_SHORTFALL', { bookId: pick.bookId, positionId: pick.positionId, date: pick.date, action, amount: num(amount), reason }); }}>
          <PositionPickFields view={view} pick={pick} dateLabel="Booked on" />
          <label className="sup-field">
            <span>Action</span>
            <select className="text-input" value={action} onChange={(event) => setAction(event.target.value)}>
              {SHORTFALL_ACTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="sup-field"><span>Amount</span><Derived name="Amount to write off or reserve" how={() => ({ title: 'Amount', value: amount || 'Not given', formula: 'The interest taken out of income (written off or reserved) or put back (a reserve released), in the position\'s currency. From the Inbox it is what is still owed on the payment.' })}><input className="text-input" type="number" step="0.01" min="0" value={amount} onChange={(event) => setAmount(event.target.value)} /></Derived></label>
          <label className="sup-field acct-wide"><span>Reason</span><input className="text-input" value={reason} placeholder="Why, for the audit trail" onChange={(event) => setReason(event.target.value)} /></label>
          <PreviewButton busy={preview.busy} disabled={!pick.positionId || !pick.date || !num(amount) || !reason.trim()} message={preview.message} />
        </form>
      </Section>
      <Section title="What the position carries"><CarriedTable pick={pick} /></Section>
      <Section title="Payments short or unpaid"><PaymentsOwed view={view} bookId={pick.bookId} onPick={(positionId, owed) => { pick.setPositionId(positionId); if (owed != null) setAmount(String(owed)); }} /></Section>
    </>
  );
}

function NonAccrualForm({ view, onPreview, initial }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed }) {
  const pick = usePositionPick(view, initial);
  const [action, setAction] = useState(str(initial?.action, 'ON'));
  const [reason, setReason] = useState(str(initial?.reason));
  const preview = usePreview(onPreview);
  return (
    <>
      <Section title="Non-accrual" aside="Dated, read As Of and Known">
        <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void preview.run('NON_ACCRUAL', { bookId: pick.bookId, positionId: pick.positionId, date: pick.date, action, reason }); }}>
          <PositionPickFields view={view} pick={pick} dateLabel="From" />
          <label className="sup-field">
            <span>Action</span>
            <select className="text-input" value={action} onChange={(event) => setAction(event.target.value)}>
              <option value="ON">Put on non-accrual</option>
              <option value="OFF">Take off non-accrual</option>
            </select>
          </label>
          <label className="sup-field acct-wide"><span>Reason</span><input className="text-input" value={reason} placeholder="Why, for the audit trail" onChange={(event) => setReason(event.target.value)} /></label>
          <PreviewButton busy={preview.busy} disabled={!pick.positionId || !pick.date || !reason.trim()} message={preview.message} />
        </form>
      </Section>
      <Section title="What the position carries"><CarriedTable pick={pick} /></Section>
      <Section title="Payments short or unpaid"><PaymentsOwed view={view} bookId={pick.bookId} onPick={(positionId) => pick.setPositionId(positionId)} /></Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// New loan

type LoanPeriodRow = { key: string; from: string; pays: 'CASH' | 'PIK'; rate: string };
type LoanAmountRow = { key: string; type: string; date: string; amount: string };
let loanSeq = 0;
const loanKey = () => `l${(loanSeq += 1)}`;
const LIEN_OPTIONS: Array<[string, string]> = [['FIRST_LIEN', 'First lien'], ['SECOND_LIEN', 'Second lien'], ['UNITRANCHE', 'Unitranche'], ['UNSECURED', 'Unsecured']];

/** The borrower, as New security asks for its issuer. */
const LOAN_ISSUER = { ...FLOWS.SECURITY.root.children!.find((child) => child.domain === 'ISSUER')!, label: 'Borrower', help: 'The issuer the loan is made to. Pick one on file, or set up a new one.' };
/** Facility fields the loan sets from its own terms, left out of More fields. */
const LOAN_OWN_FIELDS = ['CURRENCY', 'MATURITY_DATE', 'INTEREST_PAYMENT_FREQUENCY', 'DAY_COUNT_CONVENTION', 'IS_FIXED_RATE', 'ORIGINAL_PRINCIPAL_AMOUNT', 'SPREAD_BPS', 'COUPON_RATE', 'LIEN_PRIORITY'];

/** A loan funded by one fund: facility, pricing periods (cash or PIK), price, fees and what has happened since. */
function NewLoanForm({ view, onPreview, initial }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed }) {
  const funds = view.books;
  const [bookId, setBookId] = useState(str(initial?.bookId, funds.length === 1 ? funds[0].bookId : ''));
  // The borrower and the facility's More fields are the New security pieces (docs/ONBOARDING.md): one on file or a new issuer.
  const [catalog, setCatalog] = useState<OnboardingCatalog | null>(null);
  useEffect(() => { void loadOnboardingCatalog('SECURITY').then((result) => setCatalog(result.catalog)); }, []);
  const [issuer, setIssuer] = useState<FormRecord>(() => ({
    ...blankRecord(LOAN_ISSUER),
    mode: initial?.borrowerId ? 'PICK' : initial?.borrower ? 'NEW' : 'PICK',
    existingId: str(initial?.borrowerId),
    name: initial?.borrowerId ? '' : str(initial?.borrower),
    code: str(initial?.borrowerCode),
    attributes: (initial?.borrowerAttributes as Record<string, string>) || {},
  }));
  const [facility, setFacility] = useState<FormRecord>(() => ({ ...blankRecord(FLOWS.SECURITY.root), attributes: (initial?.securityAttributes as Record<string, string>) || {} }));
  const borrower = issuer.mode === 'PICK' ? '' : issuer.name;
  const [name, setName] = useState(str(initial?.name));
  const [date, setDate] = useState(str(initial?.date, view.date));
  const [face, setFace] = useState(str(initial?.face));
  const [price, setPrice] = useState(str(initial?.price, '100'));
  const [maturityDate, setMaturity] = useState(str(initial?.maturityDate));
  const [lien, setLien] = useState(str(initial?.lien));
  const [baseRate, setBaseRate] = useState(initial ? str(initial.baseRate) : 'TERM_SOFR_3M');
  const [floor, setFloor] = useState(str(initial?.floor));
  const [dayCount, setDayCount] = useState(str(initial?.dayCount, 'ACT_360'));
  const [frequency, setFrequency] = useState(str(initial?.frequency, 'QUARTERLY'));
  const [periods, setPeriods] = useState<LoanPeriodRow[]>(() => {
    const seeded = Array.isArray(initial?.pricing) ? (initial.pricing as Array<Record<string, unknown>>) : [];
    return seeded.length
      ? seeded.map((row) => ({ key: loanKey(), from: str(row.from), pays: row.pays === 'PIK' ? 'PIK' : 'CASH', rate: str(row.spreadBps ?? row.fixedRate) }))
      : [{ key: loanKey(), from: '', pays: 'CASH', rate: '' }];
  });
  const [fees, setFees] = useState<LoanAmountRow[]>(() => (Array.isArray(initial?.fees) ? (initial.fees as Array<Record<string, unknown>>).map((row) => ({ key: loanKey(), type: str(row.type, 'ORIGINATION_FEE'), date: '', amount: str(row.amount) })) : []));
  const [paydowns, setPaydowns] = useState<LoanAmountRow[]>(() => (Array.isArray(initial?.paydowns) ? (initial.paydowns as Array<Record<string, unknown>>).map((row) => ({ key: loanKey(), type: 'PREPAYMENT', date: str(row.date), amount: str(row.amount) })) : []));
  const [past, setPast] = useState(initial ? initial.pastPayments !== false : true);
  const preview = usePreview(onPreview);
  const floating = Boolean(baseRate);
  const rateLabel = floating ? 'Spread (bps)' : 'Fixed rate (%)';
  const oid = num(face) && num(price) ? Math.round((num(face)! * (100 - num(price)!)) ) / 100 : null;
  // The first period starts on the funding day: a blank From takes it.
  const pricing: Array<{ from: string; pays: 'CASH' | 'PIK'; spreadBps?: number | null; fixedRate?: number | null }> = periods.map((row, index) => ({ from: row.from || (index === 0 ? date : ''), pays: row.pays, ...(floating ? { spreadBps: num(row.rate) } : { fixedRate: num(row.rate) }) }));
  const ready = bookId && (issuer.mode === 'PICK' ? issuer.existingId : borrower.trim()) && date && num(face) && maturityDate && pricing.every((row) => row.from && (floating ? row.spreadBps != null : row.fixedRate != null));
  const setPeriod = (key: string, patch: Partial<LoanPeriodRow>) => setPeriods(periods.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const setRow = (rows: LoanAmountRow[], set: (rows: LoanAmountRow[]) => void, key: string, patch: Partial<LoanAmountRow>) => set(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const submit = () => preview.run('NEW_LOAN', {
    bookId, borrower: borrower.trim(), borrowerId: issuer.mode === 'PICK' ? issuer.existingId || null : null,
    borrowerCode: issuer.mode === 'NEW' ? issuer.code.trim() || null : null, borrowerAttributes: issuer.mode === 'NEW' ? issuer.attributes : null,
    securityAttributes: facility.attributes, name: name.trim() || null, date, face: num(face), price: num(price), maturityDate, lien: lien || null,
    baseRate: baseRate || null, floor: num(floor), dayCount, frequency, pricing,
    fees: fees.map((row) => ({ type: row.type, amount: num(row.amount) || 0 })),
    paydowns: paydowns.map((row) => ({ date: row.date, amount: num(row.amount) || 0 })),
    pastPayments: past,
  });
  const how = (title: string, value: string, formula: string) => () => ({ title, value: value || 'Not given', formula });
  return (
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Section title="The loan">
        <div className="acct-form">
          <label className="sup-field acct-grow">
            <span>Fund</span>
            <select className="text-input" value={bookId} onChange={(event) => setBookId(event.target.value)}>
              <option value="">Choose a fund</option>
              {funds.map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName} ({book.bases.join(', ')})</option>)}
            </select>
          </label>
          <label className="sup-field acct-grow"><span>Facility name</span><Derived name="Facility name" how={how('Facility name', name, "The security the loan is booked as. Blank names it after the borrower: '<borrower> term loan'.")}><input className="text-input" type="text" value={name} placeholder="Named after the borrower" onChange={(event) => setName(event.target.value)} /></Derived></label>
          <label className="sup-field"><span>Funded on</span><Derived name="Funded on" how={how('Funded on', date, 'The trade date: the purchase and fees are dated it, and interest accrues from it. It can be in the past; the books restate from it.')}><input className="text-input" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></Derived></label>
          <label className="sup-field"><span>Face</span><Derived name="Face" how={how('Face', face, 'Principal funded, as the credit agreement states it.')}><input className="text-input acct-input-sm" type="number" step="0.01" min="0" value={face} onChange={(event) => setFace(event.target.value)} /></Derived></label>
          <label className="sup-field"><span>Price (%)</span><Derived name="Price" how={how('Price', price, `Percent of face paid. Under 100 the difference is OID${oid ? `: ${formatMoney(oid)} here` : ''}.`)}><input className="text-input acct-input-sm" type="number" step="0.0001" min="0" value={price} onChange={(event) => setPrice(event.target.value)} /></Derived></label>
          <label className="sup-field"><span>Matures</span><Derived name="Matures" how={how('Matures', maturityDate, 'The maturity date: the discount and fees accrete to it, and the last pricing period runs to it.')}><input className="text-input" type="date" value={maturityDate} onChange={(event) => setMaturity(event.target.value)} /></Derived></label>
          <label className="sup-field">
            <span>Lien</span>
            <select className="text-input" value={lien} onChange={(event) => setLien(event.target.value)}>
              <option value="">Not given</option>
              {LIEN_OPTIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
        </div>
        <RelatedRecord node={LOAN_ISSUER} catalog={catalog} record={issuer} onChange={setIssuer} valuesFrom={date || view.date} />
        <RecordFields node={FLOWS.SECURITY.root} catalog={catalog} record={facility} onChange={setFacility} valuesFrom={date || view.date} hideName upFrontHidden exclude={LOAN_OWN_FIELDS} />
      </Section>
      <Section title="Pricing periods">
        <div className="acct-form">
          <label className="sup-field">
            <span>Base rate</span>
            <select className="text-input" value={baseRate} onChange={(event) => setBaseRate(event.target.value)}>
              <option value="">Fixed rate (no index)</option>
              {(LIST_OPTIONS.CONTRACT_BASE_RATE || []).filter(([code]) => code !== 'FIXED').map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
          {floating && <label className="sup-field"><span>Floor (%)</span><Derived name="Floor" how={how('Floor', floor, 'The lowest the base rate is taken at. Blank for none.')}><input className="text-input acct-input-sm" type="number" step="0.0001" value={floor} placeholder="None" onChange={(event) => setFloor(event.target.value)} /></Derived></label>}
          <label className="sup-field">
            <span>Day count</span>
            <select className="text-input" value={dayCount} onChange={(event) => setDayCount(event.target.value)}>
              {(LIST_OPTIONS.CONTRACT_DAY_COUNT || []).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
          <label className="sup-field">
            <span>Pays</span>
            <select className="text-input" value={frequency} onChange={(event) => setFrequency(event.target.value)}>
              {(LIST_OPTIONS.CONTRACT_PAYMENT_FREQUENCY || []).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>From</th><th>Paid in</th><th>{rateLabel}</th><th>Runs to</th><th></th></tr></thead>
            <tbody>
              {periods.map((row, index) => {
                const from = pricing[index].from;
                const to = pricing[index + 1]?.from || maturityDate || 'maturity';
                return (
                  <tr key={row.key}>
                    <td><input className="text-input acct-input-md" type="date" aria-label={`Period ${index + 1} from`} value={row.from || (index === 0 ? date : '')} onChange={(event) => setPeriod(row.key, { from: event.target.value })} /></td>
                    <td>
                      <select className="text-input acct-input-md" aria-label={`Period ${index + 1} paid in`} value={row.pays} onChange={(event) => setPeriod(row.key, { pays: event.target.value === 'PIK' ? 'PIK' : 'CASH' })}>
                        <option value="CASH">Cash</option>
                        <option value="PIK">PIK (added to principal)</option>
                      </select>
                    </td>
                    <td><Derived name={`Period ${index + 1} ${rateLabel}`} how={how(`Period ${index + 1} ${rateLabel}`, row.rate, floating ? `Basis points over ${baseRate} for the period: 850 for 8.50%. A PIK period usually prices higher.` : 'The fixed rate for the period, in percent.')}><input className="text-input acct-input-sm" type="number" step="0.0001" aria-label={`Period ${index + 1} ${rateLabel}`} value={row.rate} onChange={(event) => setPeriod(row.key, { rate: event.target.value })} /></Derived></td>
                    <td><Text name={`Period ${index + 1} runs to`} value={from ? to : null} formula="The day the next period starts (excluded), or maturity for the last: each period is one interest contract." /></td>
                    <td>{periods.length > 1 && <button type="button" className="btn btn-sm" onClick={() => setPeriods(periods.filter((item) => item.key !== row.key))}>Remove</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="acct-actions">
          <button type="button" className="btn btn-sm" onClick={() => setPeriods([...periods, { key: loanKey(), from: '', pays: periods[periods.length - 1]?.pays === 'PIK' ? 'CASH' : 'PIK', rate: '' }])}>Add a period</button>
        </div>
        <p className="resp-note">A PIK toggle is a period paid in kind: its interest is added to principal at the period's end. Flip back with a Cash period from the day the election ends.</p>
      </Section>
      <Section title="Fees and since funding">
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>What</th><th>Date</th><th>Amount</th><th></th></tr></thead>
            <tbody>
              {fees.length === 0 && paydowns.length === 0 && <tr><td colSpan={4} className="resp-note">No fees or paydowns. Add them below.</td></tr>}
              {fees.map((row, index) => (
                <tr key={row.key}>
                  <td>
                    <select className="text-input acct-input-md" aria-label={`Fee ${index + 1} type`} value={row.type} onChange={(event) => setRow(fees, setFees, row.key, { type: event.target.value })}>
                      {LOAN_FEE_TYPES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                    </select>
                  </td>
                  <td><Text name={`Fee ${index + 1} date`} value={date || null} formula="An up-front fee is received on the funding day." /></td>
                  <td><Derived name={`Fee ${index + 1} amount`} how={how(`Fee ${index + 1} amount`, row.amount, 'The fee received, in the loan currency. On GAAP it goes into the lot cost and accretes over the life; on Cash it is income when received.')}><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Fee ${index + 1} amount`} value={row.amount} onChange={(event) => setRow(fees, setFees, row.key, { amount: event.target.value })} /></Derived></td>
                  <td><button type="button" className="btn btn-sm" onClick={() => setFees(fees.filter((item) => item.key !== row.key))}>Remove</button></td>
                </tr>
              ))}
              {paydowns.map((row, index) => (
                <tr key={row.key}>
                  <td>Paydown off schedule</td>
                  <td><input className="text-input acct-input-md" type="date" aria-label={`Paydown ${index + 1} date`} value={row.date} onChange={(event) => setRow(paydowns, setPaydowns, row.key, { date: event.target.value })} /></td>
                  <td><Derived name={`Paydown ${index + 1} amount`} how={how(`Paydown ${index + 1} amount`, row.amount, 'Principal repaid at par on the day. It relieves the lot pro rata; the run works out the gain from the amortization to that day.')}><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Paydown ${index + 1} amount`} value={row.amount} onChange={(event) => setRow(paydowns, setPaydowns, row.key, { amount: event.target.value })} /></Derived></td>
                  <td><button type="button" className="btn btn-sm" onClick={() => setPaydowns(paydowns.filter((item) => item.key !== row.key))}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="acct-actions">
          <button type="button" className="btn btn-sm" onClick={() => setFees([...fees, { key: loanKey(), type: 'ORIGINATION_FEE', date: '', amount: '' }])}>Add a fee</button>
          <button type="button" className="btn btn-sm" onClick={() => setPaydowns([...paydowns, { key: loanKey(), type: 'PREPAYMENT', date: '', amount: '' }])}>Add a paydown</button>
        </div>
        <label className="sup-field acct-check"><input type="checkbox" checked={past} onChange={(event) => setPast(event.target.checked)} /><span>Book past interest and PIK: each period paid by today, at what the books accrue</span></label>
        <PreviewButton busy={preview.busy} disabled={!ready} message={preview.message} />
      </Section>
    </form>
  );
}

/** The contract terms a roll can change in the new version, beside the fixing and the end. */
const ROLL_EDITS = [
  { code: 'CONTRACT_SPREAD_BPS', label: 'Spread (bps)' },
  { code: 'CONTRACT_FLOOR_RATE', label: 'Floor (%)' },
  { code: 'CONTRACT_PIK_RATE', label: 'PIK rate (%)' },
  { code: 'CONTRACT_BASE_RATE', label: 'Base rate' },
] as const;

type SeedRoll = { contractId: string; fixing?: number | null; endDate?: string | null; changes?: Record<string, string> };

export function RollForm({ view, onPreview, onWindow, pick, initial, facilityId }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; onWindow: PanelProps['onWindow']; pick: string | null; initial: Seed; /** A facility's own page: only its contracts, whenever they end. */ facilityId?: string | null }) {
  const seeded = (Array.isArray(initial?.rolls) ? initial.rolls : []) as SeedRoll[];
  // On a facility's own page its one open contract is ticked; so is the contract the roll was opened from.
  const only = facilityId ? view.rolls.filter((row) => row.securityId === facilityId) : [];
  const [picked, setPicked] = useState<Record<string, boolean>>(() => ({ ...Object.fromEntries(seeded.map((row) => [row.contractId, true])), ...(only.length === 1 ? { [only[0].contractId]: true } : {}), ...(pick ? { [pick]: true } : {}) }));
  const [bookId, setBookId] = useState('');
  useEffect(() => { if (pick) setPicked((was) => ({ ...was, [pick]: true })); }, [pick]);
  const [fixings, setFixings] = useState<Record<string, string>>(() => Object.fromEntries(seeded.filter((row) => row.fixing != null).map((row) => [row.contractId, String(row.fixing)])));
  const [ends, setEnds] = useState<Record<string, string>>(() => Object.fromEntries(seeded.filter((row) => row.endDate).map((row) => [row.contractId, String(row.endDate)])));
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>(() => Object.fromEntries(seeded.filter((row) => row.changes && Object.keys(row.changes).length).map((row) => [row.contractId, { ...row.changes }])));
  const [editing, setEditing] = useState<string | null>(null);
  const [from, setFrom] = useState(view.window.from);
  const [to, setTo] = useState(view.window.to);
  const preview = usePreview(onPreview);
  const listed = view.rolls.filter((row) => (facilityId ? row.securityId === facilityId : !bookId || row.bookIds.includes(bookId)));
  const chosen = listed.filter((row) => picked[row.contractId]);
  const allOn = listed.length > 0 && chosen.length === listed.length;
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
      {!facilityId && <Section title="Roll calendar">
        <form className="acct-form" onSubmit={(event) => { event.preventDefault(); onWindow({ from, to }); }}>
          <label className="sup-field"><span>Ending from</span><input className="text-input" type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
          <label className="sup-field"><span>Ending through</span><input className="text-input" type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          <label className="sup-field acct-grow">
            <span>Books</span>
            <select className="text-input" value={bookId} onChange={(event) => setBookId(event.target.value)}>
              <option value="">All books · {view.books.length}</option>
              {view.books.map((book) => <option key={book.bookId} value={book.bookId}>{book.bookName}</option>)}
            </select>
          </label>
          <div className="acct-actions"><button type="submit" className="btn">Show contracts</button></div>
        </form>
        <RollCalendar window={view.window} today={view.date} rows={listed} />
      </Section>}
      <Section title={facilityId ? `Contracts to roll · ${listed.length}` : `Up for roll · ${listed.length}`}>
        <form onSubmit={submit}>
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Roll every contract listed" checked={allOn} onChange={() => setPicked(allOn ? {} : Object.fromEntries(listed.map((row) => [row.contractId, true])))} /></th>
                  {!facilityId && <th>Facility</th>}<th>Contract</th><th>Ends</th><th>Base rate</th><th className="num">Fixing (%)</th><th className="num">Spread (bps)</th><th>New period ends</th><th>New fixing (%)</th><th>Terms</th>
                </tr>
              </thead>
              <tbody>
                {listed.length === 0 && <tr><td colSpan={facilityId ? 9 : 10} className="resp-note">{facilityId ? 'No floating contract on this facility is open to roll: a fixed rate has nothing to roll, and a contract with a later one after it is rolled already.' : 'No floating contract ends in this window without a contract after it.'}</td></tr>}
                {listed.map((row) => (
                  <RollRow key={row.contractId} row={row} on={Boolean(picked[row.contractId])} onPick={(on) => setPicked({ ...picked, [row.contractId]: on })}
                    fixing={fixings[row.contractId] || ''} onFixing={(value) => setFixings({ ...fixings, [row.contractId]: value })}
                    end={ends[row.contractId] || row.nextEnd} onEnd={(value) => setEnds({ ...ends, [row.contractId]: value })}
                    editing={editing === row.contractId} onEditing={() => setEditing(editing === row.contractId ? null : row.contractId)}
                    edits={edits[row.contractId] || {}} onEdit={(code, value) => setEdits({ ...edits, [row.contractId]: { ...(edits[row.contractId] || {}), [code]: value } })}
                    bind={bind} ownPage={Boolean(facilityId)} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="resp-note">Only floating contracts appear: a fixed-rate facility has nothing to roll. Leave New fixing blank to prepare the roll now and read the curve; the fixing can be added to the new version later.</p>
          <PreviewButton busy={preview.busy} disabled={!chosen.length} message={preview.message} />
        </form>
      </Section>
    </>
  );
}

/** The roll window as a line: today, and each contract's end, drawn at the size shown. */
function RollCalendar({ window, today, rows }: { window: { from: string; to: string }; today: string; rows: WorkflowsView['rolls'] }) {
  const start = Date.parse(`${window.from}T00:00:00Z`);
  const end = Date.parse(`${window.to}T00:00:00Z`);
  const span = Math.max(1, end - start);
  const months: string[] = [];
  for (let at = new Date(start); at.getTime() <= end; at = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))) {
    const first = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString().slice(0, 10);
    if (first >= window.from) months.push(first);
  }
  const label = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return (
    <ChartFrame label={`Contracts ending between ${window.from} and ${window.to}`} height={rows.length > 3 ? 120 : 96}>
      {({ width }) => {
        const left = 16;
        const inner = width - left * 2;
        const x = (date: string) => left + (inner * (Date.parse(`${date}T00:00:00Z`) - start)) / span;
        const axis = 44;
        return (
          <g>
            <rect x={left} y={axis - 5} width={inner} height={10} rx={5} className="acct-cal-band" />
            {today >= window.from && today <= window.to && (
              <g>
                <line x1={x(today)} x2={x(today)} y1={12} y2={axis + 8} className="acct-cal-today" />
                <text x={x(today) + 4} y={20} className="acct-chart-value">Today {today.slice(5)}</text>
              </g>
            )}
            {rows.map((row, index) => (
              <g key={row.contractId}>
                <circle cx={x(row.endDate)} cy={axis} r={6} className="acct-cal-dot" />
                <text x={x(row.endDate)} y={axis + 22 + (index % 3) * 14} textAnchor="middle" className="acct-chart-label">{row.securityName} · ends {row.endDate.slice(5)}</text>
              </g>
            ))}
            <text x={left} y={axis + 64} className="acct-chart-label">{label(window.from)}</text>
            {months.map((month) => <text key={month} x={x(month)} y={axis + 64} textAnchor="middle" className="acct-chart-label">{label(month)}</text>)}
            <text x={left + inner} y={axis + 64} textAnchor="end" className="acct-chart-label">{label(window.to)}</text>
          </g>
        );
      }}
    </ChartFrame>
  );
}

function RollRow({ row, on, onPick, fixing, onFixing, end, onEnd, editing, onEditing, edits, onEdit, bind, ownPage }: {
  row: WorkflowsView['rolls'][number]; on: boolean; onPick: (on: boolean) => void; fixing: string; onFixing: (value: string) => void;
  end: string; onEnd: (value: string) => void; editing: boolean; onEditing: () => void; edits: Record<string, string>; onEdit: (code: string, value: string) => void;
  bind: (row: WorkflowsView['rolls'][number], code: string, label: string) => ReturnType<typeof attrBind>;
  /** On the facility's own page the Facility column is left out. */
  ownPage?: boolean;
}) {
  return (
    <>
      <tr className={on ? 'is-chosen' : undefined}>
        <td><input type="checkbox" aria-label={`Roll ${row.contractName}`} checked={on} onChange={(event) => onPick(event.target.checked)} /></td>
        {!ownPage && <td>{row.securityName}</td>}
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
          <td colSpan={ownPage ? 8 : 9}>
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

type SeedItem = { positionId: string; face?: number | null };

function TransferForm({ view, onPreview, initial }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed }) {
  // What the Inbox says of a position: a negative accrual stops its transfer at Check.
  const signalOf = (positionId: string) => view.inbox.attention.find((row) => row.next.target.kind === 'position' && row.next.target.positionId === positionId) || null;
  const [fromBookId, setFrom] = useState(str(initial?.fromBookId));
  const [toBookId, setTo] = useState(str(initial?.toBookId));
  const [date, setDate] = useState(str(initial?.date, view.date));
  const [holdings, setHoldings] = useState<WorkflowHolding[] | null>(null);
  const [loadError, setLoadError] = useState('');
  // A draft's positions are ticked once the fund's holdings first load; a fund chosen after clears them.
  const [seed, setSeed] = useState<SeedItem[] | null>(() => (Array.isArray(initial?.items) ? (initial.items as SeedItem[]) : null));
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries((seed || []).map((row) => [row.positionId, true])));
  const [faces, setFaces] = useState<Record<string, string>>(() => Object.fromEntries((seed || []).filter((row) => row.face != null).map((row) => [row.positionId, String(row.face)])));
  const preview = usePreview(onPreview);
  useEffect(() => {
    setHoldings(null);
    if (seed) setSeed(null);
    else {
      setPicked({});
      setFaces({});
    }
    if (!fromBookId) return;
    void loadWorkflowHoldings({ bookId: fromBookId }, date).then((result) => { setHoldings(result.holdings.filter((row) => row.face > 0)); setLoadError(result.error); });
    // The draft's seed is read once, on the first load; it is not a reason to load again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromBookId, date]);
  const chosen = (holdings || []).filter((row) => picked[row.positionId]);
  return (
    <>
      <Section title="Funds and date" aside="Moves at carrying value">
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
      <Section title={`Positions to transfer${holdings ? ` · ${holdings.length}` : ''}`}>
        {!fromBookId ? <p className="resp-note">Choose the fund sending to list its positions.</p> : loadError ? <div role="alert" className="resp-note resp-error">{loadError}</div> : !holdings ? <p className="resp-note">Loading its positions…</p> : (
          <form onSubmit={(event) => { event.preventDefault(); void preview.run('CROSS_TRANSFER', { fromBookId, toBookId, date, items: chosen.map((row) => ({ positionId: row.positionId, face: num(faces[row.positionId] || '') })) }); }}>
            <div className="acct-tablewrap">
              <table className="acct-table">
                <thead><tr><th></th><th>Position</th><th>Facility</th><th className="num">Face held</th><th className="num">Cost</th><th className="num">Amortization</th><th className="num">Accrued interest</th><th>Face to transfer</th><th>Status</th></tr></thead>
                <tbody>
                  {holdings.length === 0 && <tr><td colSpan={9} className="resp-note">This fund holds nothing the engine keeps on {date}.</td></tr>}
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
                        <td><Derived name={`Face to transfer, ${row.positionName}`} how={() => ({ title: `Face to transfer, ${row.positionName}`, value: 'As given', formula: 'The face to move, as given here; blank moves all of it.' })}><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Face to transfer of ${row.positionName}`} placeholder="All of it" value={faces[row.positionId] || ''} onChange={(event) => setFaces({ ...faces, [row.positionId]: event.target.value })} /></Derived></td>
                        <td>{signalOf(row.positionId) ? <span className="acct-pill is-stop"><Text name={`Status, ${row.positionName}`} value={`Blocked: ${signalOf(row.positionId)!.label.toLowerCase()}`} formula={signalOf(row.positionId)!.why} /></span> : picked[row.positionId] ? <span className="acct-pill is-info">Selected</span> : '—'}</td>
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

/** The note's face split over the tranches in equal parts, the cents on the first. */
function splitEvenly(tranches: RestructureTranche[], held: number): RestructureTranche[] {
  const part = Math.floor((held / tranches.length) * 100) / 100;
  const rest = Math.round((held - part * tranches.length) * 100) / 100;
  return tranches.map((row, index) => ({ ...row, face: index === 0 ? Math.round((part + rest) * 100) / 100 : part }));
}

function RestructureForm({ view, onPreview, initial }: { view: WorkflowsView; onPreview: PanelProps['onPreview']; initial: Seed }) {
  const [securityId, setSecurityId] = useState(str(initial?.securityId));
  const [date, setDate] = useState(str(initial?.date, view.date));
  const [method, setMethod] = useState<'CARRYOVER' | 'FAIR_VALUE'>(initial?.method === 'FAIR_VALUE' ? 'FAIR_VALUE' : 'CARRYOVER');
  const [carryAccrued, setCarryAccrued] = useState(initial?.carryAccrued !== false);
  const [tranches, setTranches] = useState<RestructureTranche[]>(() => (Array.isArray(initial?.tranches) && initial.tranches.length ? (initial.tranches as RestructureTranche[]).map((row) => ({ ...newTranche(), ...row })) : [newTranche()]));
  const [holders, setHolders] = useState<WorkflowHolding[] | null>(null);
  const preview = usePreview(onPreview);
  useEffect(() => {
    setHolders(null);
    if (!securityId) return;
    void loadWorkflowHoldings({ securityId }, date).then((result) => setHolders(result.holdings.filter((row) => row.face > 0)));
  }, [securityId, date]);
  const held = (holders || []).reduce((sum, row) => sum + row.face, 0);
  const trancheFace = tranches.reduce((sum, row) => sum + (row.face || 0), 0);
  const heldRows: DerivationRow[] = [...(holders || []).map((row) => ({ label: `${row.bookName} · ${row.positionName}`, value: formatMoney(row.face) })), { label: '= Face held', value: formatMoney(held) }];
  const fundRows: DerivationRow[] = itemRows([...new Map((holders || []).map((row) => [row.bookId, { label: row.bookName, sub: row.positionName }])).values()]);
  const trancheRows: DerivationRow[] = [...tranches.map((row, index) => ({ label: row.name || `Tranche ${index + 1}`, value: formatMoney(row.face || 0) })), { label: '= Tranche face', value: formatMoney(trancheFace) }];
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
            {holders == null ? 'Reading who holds it…' : <>Held by <Text name="Funds holding the note" rows={fundRows} value={new Set(holders.map((row) => row.bookId)).size} formula="Funds the engine keeps that hold the note on the day." /> {new Set(holders.map((row) => row.bookId)).size === 1 ? 'fund' : 'funds'}, face <Fig name="Face the platform holds" rows={heldRows} value={held} formula="Every holding fund's par at the end of the day, added up: the tranches' face is split over them in this proportion." />.</>}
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
                    <td><Derived name={`Tranche ${index + 1} face`} how={() => ({ title: `Tranche ${index + 1} face`, value: String(row.face || ''), formula: "The tranche's face across our funds, as given here or by Split evenly: split over the holders by their part of the note." })}><input className="text-input acct-input-sm" type="number" step="0.01" min="0" aria-label={`Tranche ${index + 1} face`} value={row.face || ''} onChange={(event) => set(row.key, { face: Number(event.target.value) || 0 })} /></Derived></td>
                    {method === 'FAIR_VALUE' && <td><Derived name={`Tranche ${index + 1} price`} how={() => ({ title: `Tranche ${index + 1} price`, value: row.price == null ? 'Not given' : String(row.price), formula: 'Fair value in percent of face, as given here.' })}><input className="text-input acct-input-sm" type="number" step="0.0001" min="0" aria-label={`Tranche ${index + 1} price`} value={row.price ?? ''} onChange={(event) => set(row.key, { price: num(event.target.value) })} /></Derived></td>}
                    <td><Derived name={`Tranche ${index + 1} spread`} how={() => ({ title: `Tranche ${index + 1} spread`, value: 'As given', formula: "The tranche's spread in basis points, as given here; blank copies the note's contract." })}><input className="text-input acct-input-sm" type="number" step="1" aria-label={`Tranche ${index + 1} spread`} value={row.spreadBps ?? ''} placeholder="The note's" onChange={(event) => set(row.key, { spreadBps: num(event.target.value) })} /></Derived></td>
                    <td><Derived name={`Tranche ${index + 1} fixed rate`} how={() => ({ title: `Tranche ${index + 1} fixed rate`, value: 'As given', formula: "The tranche's fixed rate in percent, as given here; blank leaves it floating like the note." })}><input className="text-input acct-input-sm" type="number" step="0.0001" aria-label={`Tranche ${index + 1} fixed rate`} value={row.fixedRate ?? ''} placeholder="None" onChange={(event) => set(row.key, { fixedRate: num(event.target.value) })} /></Derived></td>
                    <td><input className="text-input acct-input-sm" type="date" aria-label={`Tranche ${index + 1} maturity`} value={row.maturityDate || ''} onChange={(event) => set(row.key, { maturityDate: event.target.value || null })} /></td>
                    <td>{tranches.length > 1 && <button type="button" className="btn btn-sm" onClick={() => setTranches(tranches.filter((item) => item.key !== row.key))}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="resp-note">
            Tranches total <Fig name="Tranche face, total" rows={trancheRows} value={trancheFace} formula="Every tranche's face added up." />
            {held > 0 && <> against the note's <Fig name="The note's face" rows={heldRows} value={held} formula="Every holding fund's par at the end of the day, added up." />{Math.abs(trancheFace - held) > 0.005 ? <strong className="acct-warn"> · must equal the note</strong> : ' · ties to the note'}</>}.
          </p>
          <div className="acct-actions">
            <button type="button" className="btn btn-sm" onClick={() => setTranches([...tranches, newTranche()])}>Add a tranche</button>
            <button type="button" className="btn btn-sm" disabled={!held} onClick={() => setTranches(splitEvenly(tranches, held))}>Split evenly</button>
          </div>
          <PreviewButton busy={preview.busy} disabled={!ready} message={preview.message} />
        </form>
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Check


// ---------------------------------------------------------------------------------------------
// The working of a plan's figures: the legs and cash flows they add up.

type Plan = PlannedWorkflow['plan'];
type EffectKey = 'face' | 'cost' | 'amortization' | 'unrealized' | 'accruedInterest' | 'proceeds' | 'gain' | 'income';
const EFFECT_LABELS: Record<EffectKey, string> = { face: 'Face', cost: 'Cost', amortization: 'Amortization', unrealized: 'Unrealized', accruedInterest: 'Accrued interest', proceeds: 'Proceeds', gain: 'Realized gain', income: 'Interest income' };
/** The workflows that move interest, not face: their legs show accrued interest and income, not cost and gain. */
const INTEREST_KINDS: readonly WorkflowKind[] = ['INTEREST_SHORTFALL', 'NON_ACCRUAL'];
const effectValue = (effect: Partial<Record<EffectKey, number>>, key: EffectKey) => Number(effect[key] ?? 0);

/** Each cash flow of some types the plan writes. */
function planFlowRows(plan: Plan, types: readonly string[]): DerivationRow[] {
  return plan.flows.filter((flow) => types.includes(flow.type)).map((flow) => ({
    label: `${flow.date} · ${flow.label || flow.type}`,
    sub: [plan.legs.find((leg) => leg.positionId && leg.positionId === (flow.position as { id?: string }).id)?.positionName, flow.face != null ? `face ${formatMoney(flow.face)}` : null].filter(Boolean).join(' · ') || undefined,
    value: formatMoney(flow.amount),
  }));
}

/** Each leg's part of an effect on one basis, each opening on everything the leg moves. */
function planEffectRows(plan: Plan, basis: string, key: EffectKey, keep: (value: number) => boolean = (value) => value !== 0): DerivationRow[] {
  return plan.effects.filter((effect) => effect.basis === basis && keep(effectValue(effect, key))).map((effect) => {
    const leg = plan.legs.find((item) => item.key === effect.leg);
    return {
      label: leg ? `${leg.positionName} · ${leg.what}` : effect.leg,
      sub: leg?.bookName,
      value: formatMoney(effectValue(effect, key)),
      how: () => legEffect(plan, effect.leg, basis),
    };
  });
}

/** Everything one leg moves on one basis, and how its gain is reached. */
function legEffect(plan: Plan, legKey: string, basis: string): Derivation {
  const effect = plan.effects.find((item) => item.leg === legKey && item.basis === basis);
  const leg = plan.legs.find((item) => item.key === legKey);
  const title = `${leg?.positionName || legKey}, ${leg?.what || 'leg'} on ${basis}`;
  if (!effect) return { title, formula: 'The leg moves nothing on this basis.' };
  const relieved = effect.cost + effect.amortization;
  if (INTEREST_KINDS.includes(plan.kind)) {
    return {
      title,
      value: formatMoney(effectValue(effect, 'income')),
      formula: `What the leg moves on ${basis}: the interest receivable it takes off, and the interest income it takes out or puts back. It moves no face or cost and realizes no gain.`,
      rows: [
        { label: EFFECT_LABELS.accruedInterest, sub: 'Interest receivable taken off (a write-off, or unpaid accrued reversed on non-accrual)', value: formatMoney(effect.accruedInterest) },
        { label: '= Interest income', sub: EFFECT_FORMULA.income, value: formatMoney(effectValue(effect, 'income')) },
      ],
    };
  }
  return {
    title,
    value: formatMoney(effect.gain),
    formula: `What the leg moves on ${basis}, scaled from the position's carrying at the effective day by the face it moves. Realized gain is proceeds less the amortized cost relieved (cost plus amortization); a carry at carrying value books none.`,
    rows: [
      ...(Object.keys(EFFECT_LABELS) as EffectKey[]).filter((key) => key !== 'gain').map((key) => ({ label: EFFECT_LABELS[key], sub: EFFECT_FORMULA[key], value: formatMoney(effectValue(effect, key)) })),
      ...(effect.proceeds ? [{ label: 'Amortized cost relieved', sub: 'Cost plus amortization the leg takes out', value: formatMoney(relieved) }] : []),
      { label: '= Realized gain', sub: effect.proceeds ? `${formatMoney(effect.proceeds)} proceeds less ${formatMoney(-relieved)} amortized cost` : 'No proceeds: a carry', value: formatMoney(effect.gain) },
    ],
  };
}

const EFFECT_FORMULA: Record<string, string> = {
  face: 'Face the leg moves: out negative, in positive.',
  cost: "Investment cost the leg moves on this basis: out legs relieve the position's cost in proportion to the face they take; in legs take the same, split by new face.",
  amortization: 'Discount and premium amortized to date that goes with the face: cost plus amortization is the amortized cost carried.',
  unrealized: 'Unrealized appreciation reversed out, or carried in.',
  accruedInterest: 'Interest receivable carried with the leg.',
  proceeds: 'What the leg is settled for: the paydown at par, or the fair value of the tranches taken in exchange.',
  gain: 'Realized gain on this basis: proceeds less the amortized cost of the face relieved. A carry books none.',
  income: 'Interest income the leg takes out (a write-off, a reserve, or the unpaid accrued reversed on non-accrual: negative) or puts back (a reserve released: positive).',
};

/** What was set up, in one line, with Edit back to Set up. */
function SetupRecap({ kind, planned, onEdit }: { kind: WorkflowKind; planned: PlannedWorkflow; onEdit: () => void }) {
  const params = planned.plan.params as Record<string, unknown>;
  const facts: Array<[string, string]> = [['Takes effect', planned.plan.effectiveDate]];
  if (kind === 'NEW_LOAN') {
    facts.push(['Face', formatMoney(Number(params.face) || 0)], ['Price', `${Number(params.price) || 100}%`], ['Matures', String(params.maturityDate || '')], ['Pricing periods', String(((params.pricing as unknown[]) || []).length)]);
  }
  if (kind === 'GLOBAL_PAYDOWN') {
    const activity = activityOf(params.activity);
    facts.push(['Activity', GLOBAL_ACTIVITY_LABELS[activity]]);
    facts.push([ACTIVITY_AMOUNT[activity].label, `${formatMoney(Number(params.amount) || 0)}${params.amountFrom === 'ACCRUED' ? ' (what is accrued)' : ''}`]);
    if (activity === 'DRAW') facts.push(['Price', `${Number(params.price) || 100}%`]);
    if (activity === 'INTEREST' && params.paidFrom === 'COMMITMENT') facts.push(['Paid from', 'The commitment (loan-funded)']);
    if (activity === 'FEE') facts.push(['Fee type', GLOBAL_FEE_TYPES.find(([code]) => code === params.feeType)?.[1] || String(params.feeType || '')]);
    if (params.positionId) facts.push(['Booked on', 'This position only']);
    else facts.push(['Global outstanding', params.globalFrom === 'PLATFORM' ? 'Not on file: the platform\'s holdings' : formatMoney(Number(params.globalOutstanding) || 0)]);
  }
  if (kind === 'CONTRACT_ROLL') facts.push(['Contracts', String(((params.contractIds as unknown[]) || []).length)]);
  if (kind === 'CROSS_TRANSFER') facts.push(['Positions', String(((params.positionIds as unknown[]) || []).length)]);
  if (kind === 'INTEREST_SHORTFALL') facts.push(['Action', ({ WRITE_OFF: 'Write off', RESERVE: 'Reserve', RELEASE: 'Release reserve' } as Record<string, string>)[String(params.action)] || String(params.action || '')], ['Amount', formatMoney(Number(params.amount) || 0)], ['Reason', String(params.reason || '')]);
  if (kind === 'NON_ACCRUAL') facts.push(['Action', params.action === 'OFF' ? 'Take off non-accrual' : 'Put on non-accrual'], ['Reason', String(params.reason || '')]);
  if (kind === 'RESTRUCTURING') facts.push(['Method', params.method === 'FAIR_VALUE' ? 'Fair value (realize)' : 'Carry over (no gain)'], ['Tranches', String(((params.tranches as unknown[]) || []).length)]);
  return (
    <Section title={planned.plan.title} aside={<button type="button" className="acct-linkbtn" onClick={onEdit}>Edit</button>}>
      <dl className="sup-facts">
        {facts.map(([label, value]) => (
          <span key={label} className="acct-fact"><dt>{label}</dt><dd><Text name={label} value={value} formula="As filled in on Set up, and as the plan read it from what is on file." /></dd></span>
        ))}
      </dl>
    </Section>
  );
}

/** The journal entries the plan's cash flows book, a line a row, each fund's basis in turn. */
function JournalSection({ journal }: { journal: PlanJournal }) {
  return (
    <Section title="Journal entries">
      <div className="acct-tablewrap">
        <table className="acct-table">
          <thead><tr><th>Fund</th><th>Basis</th><th>Date</th><th>Entry</th><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
          <tbody>
            {journal.entries.length === 0 && <tr><td colSpan={7} className="resp-note">No entry is worked out here: the run books it.</td></tr>}
            {journal.entries.map((entry) => entry.lines.map((line, index) => {
              const of = `${entry.bookName}, ${entry.basis}, ${entry.description}`;
              const lines = entry.lines.map((row) => ({ label: `${row.account} ${row.accountName}`, sub: row.debit ? 'Debit' : 'Credit', value: formatMoney(row.debit || -row.credit) }));
              const how = `The ${entry.description.toLowerCase()} posted by the ${entry.basis} posting rules on Setup: this line is the ${line.role.replace(/_/g, ' ').toLowerCase()} role, mapped to ${line.account}. The entry's lines add to zero.`;
              return (
                <tr key={`${entry.key}|${index}`} className={index === 0 ? 'acct-journal-first' : undefined}>
                  <td><Text name={`Fund, ${of}`} value={entry.bookName} formula="The fund whose books take the entry." /></td>
                  <td><Text name={`Basis, ${of}`} value={entry.basis} formula="A basis the fund keeps: each posts the cash flow by its own rules." /></td>
                  <td className="acct-nowrap"><Text name={`Date, ${of}`} value={entry.date} formula="The cash flow's date: the day the entry is booked on, or the first open day when that day is locked." /></td>
                  <td><Text name={`Entry, ${of}`} value={`${entry.description} · ${entry.positionName}`} formula="The event the cash flow becomes, and the position it is on." /></td>
                  <td><Text name={`Account, ${of}, line ${index + 1}`} value={`${line.account} ${line.accountName}`} formula={how} rows={lines} /></td>
                  <td className="num">{line.debit ? <Fig name={`Debit, ${of}, ${line.account}`} value={line.debit} formula={how} rows={lines} /> : '—'}</td>
                  <td className="num">{line.credit ? <Fig name={`Credit, ${of}, ${line.account}`} value={line.credit} formula={how} rows={lines} /> : '—'}</td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      </div>
      {journal.notes.length > 0 && <p className="resp-note acct-chart-note"><Text name="What the journal entries leave to the run" value={journal.notes.join(' ')} formula="What the entries above do not show: they are each cash flow through the posting rules as the plan holds its amounts; the run books them and works the later days out again." /></p>}
    </Section>
  );
}

export function CheckMain({ kind, planned, onEdit }: { kind: WorkflowKind; planned: PlannedWorkflow; onEdit: () => void }) {
  const activity = kind === 'GLOBAL_PAYDOWN' ? activityOf((planned.plan.params as { activity?: string }).activity) : null;
  // What the legs show beside the amount: income moved, interest against accrued, cost and gain, or nothing more.
  const columns: 'none' | 'income' | 'received' | 'gain' | 'cost' = kind === 'CONTRACT_ROLL' || activity === 'FEE' ? 'none' : INTEREST_KINDS.includes(kind) ? 'income' : activity === 'INTEREST' ? 'received' : activity === 'DRAW' ? 'cost' : 'gain';
  const shown = useMemo(() => previewOf(planned.plan), [planned]);
  const impact = useMemo(() => impactOf(planned.plan), [planned]);
  const bases = shown.totals.map((row) => row.basis);
  const [basis, setBasis] = useState('');
  const chosen = bases.includes(basis) ? basis : bases[0] || '';
  const name = (what: string, leg: string) => `${what}, ${leg}`;
  return (
    <>
      <SetupRecap kind={kind} planned={planned} onEdit={onEdit} />
      <Section title={kind === 'GLOBAL_PAYDOWN' ? 'Allocation by book' : kind === 'CONTRACT_ROLL' ? 'Contracts and holders' : kind === 'NEW_LOAN' ? 'What it books, in date order' : 'Legs'} aside={bases.length > 1 && kind !== 'CONTRACT_ROLL' ? (
        <select className="text-input acct-input-sm" aria-label="Basis shown" value={chosen} onChange={(event) => setBasis(event.target.value)}>
          {bases.map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
      ) : undefined}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Fund</th><th>Position</th><th>What</th><th className="num">{kind === 'CONTRACT_ROLL' ? 'Period' : 'Face'}</th><th className="num">Amount</th><th className="num">Share</th>{columns === 'income' && <><th className="num">Accrued interest</th><th className="num">Interest income</th></>}{columns === 'received' && <><th className="num">Accrued</th><th className="num">Over (short)</th></>}{columns === 'gain' && <><th className="num">Cost</th><th className="num">Gain</th></>}{columns === 'cost' && <th className="num">Cost</th>}<th>Detail</th></tr></thead>
            <tbody>
              {shown.legs.length === 0 && <tr><td colSpan={9} className="resp-note">Nothing to book.</td></tr>}
              {shown.legs.map((leg) => {
                const effect = leg.byBasis[chosen];
                return (
                  <tr key={leg.key}>
                    <td>{leg.bookName}</td>
                    <td>{leg.positionName}</td>
                    <td>{leg.what}</td>
                    <td className="num">{leg.face == null ? <Text name={name('Period', leg.positionName)} value={leg.detail?.split(';')[0] || null} formula="The new contract's start (the old end) to its end." /> : <Fig name={name('Face', leg.positionName)} value={leg.face} formula={EFFECT_FORMULA.face} />}</td>
                    <td className="num">{leg.amount == null ? '—' : <Fig name={name('Amount', leg.positionName)} value={leg.amount} formula="The cash flow's amount: the paydown, the interest or fee received, what a draw pays for its face, the carrying value carried, or the fair value exchanged." />}</td>
                    <td className="num">{leg.sharePct == null ? '—' : <Pct name={name('Share', leg.positionName)} value={leg.sharePct} formula="A paydown: the holder's face over the global outstanding. A transfer: the part of the position moved. A restructuring: the holder's part of the note, or the tranche's part of the carrying value." />}</td>
                    {(columns === 'income' ? (['accruedInterest', 'income'] as const) : columns === 'gain' ? (['cost', 'gain'] as const) : columns === 'cost' ? (['cost'] as const) : []).map((key) => (
                      <td key={key} className="num">{effect ? <Fig name={name(`${EFFECT_LABELS[key]} on ${chosen}`, leg.positionName)} value={effectValue(effect, key)} formula={EFFECT_FORMULA[key]} rows={legEffect(planned.plan, leg.key, chosen).rows} /> : '—'}</td>
                    ))}
                    {columns === 'received' && (() => {
                      const accrued = effect?.receivableBefore ?? null;
                      const rows = accrued == null ? undefined : [{ label: 'Received', value: formatMoney(leg.amount ?? 0) }, { label: `Accrued on ${chosen}`, value: formatMoney(accrued) }, { label: '= Over (short)', value: formatMoney((leg.amount ?? 0) - accrued) }];
                      return (
                        <>
                          <td className="num">{accrued == null ? '—' : <Fig name={name(`Accrued on ${chosen}`, leg.positionName)} value={accrued} formula={`Interest receivable the position carries on ${chosen} before the day's own accrual: what the books say is owed. A cash basis carries none.`} rows={rows} />}</td>
                          <td className="num">{accrued == null ? '—' : <Fig name={name(`Over (short) on ${chosen}`, leg.positionName)} value={(leg.amount ?? 0) - accrued} formula="Received less accrued. Short: the rest stays receivable, to collect, write off or reserve. Over: the receivable goes below nil until the accrual catches up." rows={rows} />}</td>
                        </>
                      );
                    })()}
                    <td>{leg.detail ? <Text name={name('Detail', leg.positionName)} value={leg.detail} formula="What the plan says of the leg: the lots it relieves, the contract it rolls, or the tranche it opens." /> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
      {kind !== 'CONTRACT_ROLL' && impact.length > 0 && (
        <Section title="Impact by basis">
          <div className="acct-tablewrap">
            <table className="acct-table">
              <thead><tr><th>Effect</th>{bases.map((code) => <th key={code} className="num">{code}</th>)}<th>Why they differ</th></tr></thead>
              <tbody>
                {impact.map((row) => (
                  <tr key={row.key}>
                    <td>{row.label}</td>
                    {bases.map((code) => <td key={code} className="num"><Fig name={`${row.label} on ${code}, every leg`} rows={planEffectRows(planned.plan, code, row.key as EffectKey)} value={Number(row.byBasis[code] ?? 0)} formula={`Every leg's ${row.label.toLowerCase()} on ${code} added up. ${EFFECT_FORMULA[row.key]} A carry's out and in legs net to nil.`} /></td>)}
                    <td>{row.why ? <Text name={`Why ${row.label.toLowerCase()} differs`} value={row.why} formula="The largest basis less the smallest." /> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
      {(kind === 'CONTRACT_ROLL' || kind === 'NEW_LOAN') && shown.contracts.length > 0 && (
        <Section title={kind === 'NEW_LOAN' ? 'Interest contracts' : 'New contract versions'}>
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
      {planned.plan.journal && <JournalSection journal={planned.plan.journal} />}
      {kind === 'RESTRUCTURING' && <Section title="Interest cut-off"><CutOff date={planned.plan.effectiveDate} note={planned.plan.title} tranches={shown.legs.filter((leg) => (leg.face ?? 0) > 0).length} /></Section>}
    </>
  );
}

const shiftDay = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The note accrues through the day before; the tranches from the day. Drawn so no day is counted twice. */
function CutOff({ date, note, tranches }: { date: string; note: string; tranches: number }) {
  const days = [-3, -2, -1, 0, 1].map((offset) => shiftDay(date, offset));
  return (
    <>
      <ChartFrame label={`Interest cut-off: the note through ${shiftDay(date, -1)}, the tranches from ${date}`} height={96}>
        {({ width }) => {
          const left = 8;
          const span = width - left * 2;
          const x = (index: number) => left + (span * index) / days.length;
          const cut = x(3);
          return (
            <g>
              <rect x={left} y={10} width={cut - left - 2} height={24} rx={3} className="acct-cut-old" />
              <text x={left + 8} y={26} className="acct-cut-text">The note · accrues through {shiftDay(date, -1)}</text>
              <rect x={cut + 2} y={42} width={left + span - cut - 2} height={24} rx={3} className="acct-cut-new" />
              <text x={cut + 10} y={58} className="acct-cut-text">{tranches} {tranches === 1 ? 'tranche accrues' : 'tranches accrue'} from {date}</text>
              <line x1={cut} x2={cut} y1={4} y2={72} className="acct-cut-line" />
              {days.map((day, index) => <text key={day} x={x(index) + span / days.length / 2} y={88} textAnchor="middle" className="acct-chart-label">{day.slice(5)}</text>)}
            </g>
          );
        }}
      </ChartFrame>
      <p className="resp-note acct-chart-note">{note}: the old holding goes out at the start of {date} and the tranches come in on it, so the note's last accrual day is {shiftDay(date, -1)}. The engine takes an event before that day's accrual, and the day's accrual goes to whoever holds at the day's end: the tranches. No day is counted twice.</p>
    </>
  );
}

export function CheckRail({ view, planned, opened, canManage, onBack, onKept }: {
  view: WorkflowsView; planned: PlannedWorkflow; opened: WorkflowBatch | null; canManage: boolean; onBack: () => void;
  /** booked: the booking just made, when the step is Booked. */
  onKept: (next: WorkflowStep, batch: WorkflowBatch | null, booked?: WorkflowBatch | null) => Promise<void>;
}) {
  const summary = useMemo(() => summaryOf(planned.plan, view), [planned, view]);
  const checks = useMemo(() => checksOf(planned.plan, view), [planned, view]);
  const stops = checks.filter((row) => row.level === 'stop').length;
  const on = approvalOn(view);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [asking, setAsking] = useState(on);
  const [approverId, setApproverId] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  // The open draft of the caller's this plan saves over, if any; a booking awaiting approval is decided here instead.
  const draftId = opened && opened.status === 'DRAFT' && opened.isMine ? opened.id : null;
  const waiting = opened && opened.status === 'AWAITING_APPROVAL' ? opened : null;
  const act = async (what: string, run: () => Promise<{ error: string; data: unknown }>, done: string, after: (data: unknown) => Promise<void>) => {
    setBusy(what);
    setMessage('');
    const result = await run();
    setBusy('');
    if (result.error) return setMessage(result.error);
    setMessage(done);
    await after(result.data);
  };
  const batchOf = (data: unknown) => ((data as { batch?: WorkflowBatch } | null)?.batch || null);
  const book = () => act('book', () => bookAccountingWorkflow(planned.kind, planned.input), 'Booked. The books it touches are queued to run.', async (data) => { await onKept('booked', null, batchOf(data)); });
  const save = () => act('save', () => saveAccountingWorkflowDraft(planned.kind, planned.input, draftId), 'Saved as a draft. Only you see it until you ask for approval.', async (data) => { await onKept('check', batchOf(data)); });
  const ask = () => act('ask', () => requestAccountingWorkflowApproval(planned.kind, planned.input, { batchId: draftId, approverId: approverId || null, note }), 'Sent for approval.', async (data) => { await onKept('approve', batchOf(data)); });
  const discard = () => act('discard', () => discardAccountingWorkflowDraft(draftId as string), 'Draft discarded.', async () => { await onKept('setup', null); });
  const approve = () => act('approve', () => approveAccountingWorkflow((waiting as WorkflowBatch).id), 'Approved and booked. The books it touches are queued to run.', async (data) => { await onKept('booked', null, batchOf(data)); });
  const sendBack = () => act('sendBack', () => sendBackAccountingWorkflow((waiting as WorkflowBatch).id, reason.trim() || null), waiting?.isMine ? 'Taken back: it is your draft again.' : 'Sent back to its maker.', async (data) => { await onKept(waiting?.isMine ? 'check' : 'approve', waiting?.isMine ? batchOf(data) : null); });

  const rows: Array<[string, ReactNode]> = [
    ['Effective', <Text key="e" name="Effective" value={summary.effectiveDate} formula="The day the cash flows are dated, or the first new contract starts." />],
  ];
  const flowTypes = [...new Set(planned.plan.flows.map((flow) => flow.type))];
  if (summary.activity) rows.push(['Activity', <Text key="act" name="Activity" value={summary.activity.label} formula="What is booked across the facility: an interest payment, a principal draw, a principal payment or a fee." />]);
  if (summary.cashIn != null) rows.push(['Cash in', <Fig key="c" name="Cash in" rows={planFlowRows(planned.plan, flowTypes)} value={summary.cashIn} formula="Every holder's cash flow added up: the platform's part of what was received." />]);
  if (summary.cashOut != null) rows.push(['Cash out', <Fig key="co" name="Cash out" rows={planFlowRows(planned.plan, flowTypes)} value={summary.cashOut} formula="Every holder's draw added up: what the funds pay for the face they fund." />]);
  if (summary.loan) {
    const loan = summary.loan;
    rows.push(['Funded', <Fig key="lf" name="Funded" rows={[{ label: 'Face', value: formatMoney(loan.face) }, ...planFlowRows(planned.plan, ['PURCHASE'])]} value={loan.paid} formula="Face times price: the cash paid for the loan on the funding day." />]);
    if (loan.oid) rows.push(['OID', <Fig key="lo" name="OID" rows={[{ label: 'Face', value: formatMoney(loan.face) }, { label: 'Less paid', value: formatMoney(-loan.paid) }, { label: '= OID', value: formatMoney(loan.oid) }]} value={loan.oid} formula="Face less what was paid: the original issue discount, accreted to face over the life on GAAP." />]);
    if (loan.fees) rows.push(['Fees received', <Fig key="lfe" name="Fees received" rows={planFlowRows(planned.plan, ['ORIGINATION_FEE', 'CLOSING_FEE', 'ARRANGEMENT_FEE', 'UNDERWRITING_FEE', 'UPFRONT_FEE'])} value={loan.fees} formula="Every up-front fee added up: into the lot cost on GAAP, income on Cash." />]);
    if (loan.interestReceived) rows.push(['Interest received', <Fig key="li" name="Interest received" rows={planFlowRows(planned.plan, ['INTEREST'])} value={loan.interestReceived} formula="Cash interest of every period paid by today, at what the books accrue for it." />]);
    if (loan.pikCapitalized) rows.push(['PIK capitalized', <Fig key="lp" name="PIK capitalized" rows={planFlowRows(planned.plan, ['PIK'])} value={loan.pikCapitalized} formula="PIK of every period paid in kind by today, added to principal at the period end." />]);
    if (loan.paidDown) rows.push(['Paid down', <Fig key="ld" name="Paid down" rows={planFlowRows(planned.plan, ['PREPAYMENT', 'PAYDOWN'])} value={loan.paidDown} formula="Every paydown given added up." />]);
    rows.push(['Face today', <Fig key="ln" name="Face today" rows={[{ label: 'Face funded', value: formatMoney(loan.face) }, { label: 'PIK capitalized', value: formatMoney(loan.pikCapitalized) }, { label: 'Paid down', value: formatMoney(-loan.paidDown) }, { label: '= Face today', value: formatMoney(loan.faceNow) }]} value={loan.faceNow} formula="Face funded plus PIK capitalized less paid down." />]);
  }
  if (summary.contractsRolled != null) rows.push(['Contracts rolled', <Text key="r" name="Contracts rolled" rows={itemRows(planned.plan.contracts.map((row) => ({ label: row.name, sub: row.copiedFrom ? `from ${row.copiedFrom}` : undefined })), summary.contractsRolled ?? undefined)} value={summary.contractsRolled} formula="New contract versions the roll adds; each old contract is marked Rolled from the new start." />]);
  rows.push(['Books touched', <Text key="b" name="Books touched" rows={itemRows([...new Map(planned.plan.legs.filter((leg) => leg.bookId).map((leg) => [leg.bookId as string, { label: leg.bookName }])).values()], summary.booksTouched)} value={summary.booksTouched} formula="Every book the booking writes to: each is asked to run once it is booked, and whoever books or approves it must manage all of them." />]);
  rows.push(['Cash flows', <Text key="f" name="Cash flows" rows={[...planFlowRows(planned.plan, [...new Set(planned.plan.flows.map((flow) => flow.type))]), { label: '= Count', value: String(summary.cashFlows) }]} value={summary.cashFlows} formula="Cash flows the booking writes on positions." />]);
  if (summary.newRecords) rows.push(['New records', <Text key="n" name="New records" rows={itemRows([...planned.plan.positions.map((row) => ({ label: row.name, sub: 'New position' })), ...planned.plan.securities.map((row) => ({ label: row.name, sub: 'New tranche' }))], summary.newRecords)} value={summary.newRecords} formula="Positions and tranches the booking creates." />]);
  if (summary.accruedCarried != null) rows.push(['Accrued carried', <Fig key="a" name="Accrued carried" rows={planEffectRows(planned.plan, planned.plan.effects[0]?.basis || '', 'accruedInterest', (value) => value > 0)} value={summary.accruedCarried} formula="Interest receivable carried into the receiving legs on the first basis." />]);
  for (const row of summary.incomeByBasis || []) rows.push([`Income · ${row.basis}`, <Fig key={`i${row.basis}`} name={`Interest income on ${row.basis}`} rows={planEffectRows(planned.plan, row.basis, 'income')} value={row.income} formula={`Interest income the booking takes out (negative) or puts back on ${row.basis}. A basis that does not accrue books nothing.`} />]);
  // Write-offs and non-accrual move interest, not face: they realize no gain.
  if (!INTEREST_KINDS.includes(planned.kind) && (!summary.activity || summary.activity.code === 'PAYDOWN')) for (const row of summary.gainByBasis) rows.push([`P&L · ${row.basis}`, <Fig key={`g${row.basis}`} name={`Realized gain on ${row.basis}`} rows={planEffectRows(planned.plan, row.basis, 'gain')} value={row.gain} formula={`Every leg's realized gain on ${row.basis}: proceeds less the amortized cost of the face relieved. A carry books none.`} />]);
  rows.push(['Approver', <Text key="ap" name="Approver" value={waiting ? (waiting.approverName || 'Anyone who can approve') : summary.approver} formula={on ? 'Maker-checker is on: a second person who manages every book touched approves, and it books then. The maker cannot approve their own.' : 'Maker-checker is off: whoever manages every book touched books it, or can ask a second person to approve.'} />]);
  rows.push(['Rollback', <Text key="rb" name="Rollback" value={summary.rollback} formula="A booking can be rolled back until its effective day is locked in a book it touches." />]);
  return (
    <>
      <section className="acct-rail-box is-primary">
        <h4>What this will book</h4>
        <dl className="acct-rail-facts">
          {rows.map(([label, value]) => <span key={label} className="acct-fact"><dt>{label}</dt><dd>{value}</dd></span>)}
        </dl>
        {waiting ? (
          <>
            {waiting.canApprove && <button type="button" className="btn btn-primary" disabled={Boolean(busy) || stops > 0} onClick={() => void approve()}>{busy === 'approve' ? 'Booking…' : 'Approve and book'}</button>}
            {(waiting.canApprove || waiting.isMine) && (
              <label className="sup-field">
                <span>{waiting.isMine ? 'Note (optional)' : 'Reason to send back'}</span>
                <input className="text-input" type="text" value={reason} placeholder={waiting.isMine ? 'Changing the amount' : 'Wrong amount: …'} onChange={(event) => setReason(event.target.value)} />
              </label>
            )}
            {(waiting.canApprove || waiting.isMine) && <button type="button" className="btn" disabled={Boolean(busy) || (!waiting.isMine && reason.trim().length < 3)} onClick={() => void sendBack()}>{waiting.isMine ? 'Take back to draft' : 'Send back'}</button>}
            {!waiting.canApprove && !waiting.isMine && <p className="resp-note">Waiting for {waiting.approverName || 'an approver'}. You cannot approve it: it was asked of someone else, or you do not manage every book it touches.</p>}
            {waiting.isMine && <p className="resp-note">You made this booking, so a second person approves it.</p>}
          </>
        ) : (
          <>
            {asking && (
              <>
                <label className="sup-field">
                  <span>Approver</span>
                  <select className="text-input" value={approverId} onChange={(event) => setApproverId(event.target.value)}>
                    <option value="">Anyone who can approve · {view.approvers.length}</option>
                    {view.approvers.map((row) => <option key={`${row.clientId}|${row.userId}`} value={row.userId}>{row.name}</option>)}
                  </select>
                </label>
                <label className="sup-field">
                  <span>Note to the approver</span>
                  <input className="text-input" type="text" value={note} placeholder="Agent notice attached" onChange={(event) => setNote(event.target.value)} />
                </label>
                <button type="button" className={`btn${on ? ' btn-primary' : ''}`} disabled={Boolean(busy) || !canManage || stops > 0 || !view.approvers.length} onClick={() => void ask()}>{busy === 'ask' ? 'Sending…' : 'Request approval'}</button>
                {!view.approvers.length && <p className="resp-note">No one else holds accounting.manage in this client, so no one can approve.</p>}
              </>
            )}
            {!on && <button type="button" className="btn btn-primary" disabled={Boolean(busy) || !canManage || stops > 0} onClick={() => void book()}>{busy === 'book' ? 'Booking…' : 'Book'}</button>}
            {!on && !asking && <button type="button" className="btn" onClick={() => setAsking(true)}>Ask a second person</button>}
            <button type="button" className="btn" disabled={Boolean(busy) || !canManage} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : draftId ? 'Save draft' : 'Save as draft'}</button>
            {draftId && <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void discard()}>Discard draft</button>}
          </>
        )}
        <button type="button" className="btn" onClick={onBack}>Back to set up</button>
        {!canManage && <p className="resp-note">View only: booking needs accounting.manage on every book touched.</p>}
        {stops > 0 && <p className="resp-note">Clear the checks marked × to {waiting ? 'approve' : on ? 'ask for approval' : 'book'}. A draft can still be saved.</p>}
        {message && <p className="resp-note" role="status">{message}</p>}
      </section>
      <section className="acct-rail-box">
        <h4>Checks</h4>
        <ChecksList rows={checks} />
      </section>
    </>
  );
}

/** Above Set up and Check: the draft or booking awaiting approval that is open, and what was said on it. */
function OpenedNote({ batch }: { batch: WorkflowBatch }) {
  const row = batchRow(batch);
  const what = batch.status === 'DRAFT'
    ? `Your draft, saved ${String(batch.updatedAt || batch.createdAt).slice(0, 10)}${batch.reopenedFrom ? ', reopened from a rolled back booking' : ''}`
    : `Awaiting approval: ${batch.createdByName || 'someone'} asked ${batch.approverName || 'anyone who can approve'}${batch.requestedAt ? ` on ${batch.requestedAt.slice(0, 10)}` : ''}`;
  return (
    <p className="acct-callout">
      <Text name={`Open: ${row.title}`} value={what} formula="The draft or booking awaiting approval opened here (accounting.workflow_batches). Its inputs fill Set up, and Check worked it out again from what is on file now." />
      {row.decisionNote ? <> · <Text name={`Note on ${row.title}`} value={`${row.decidedBy || row.bookedBy || 'Note'}: ${row.decisionNote}`} formula="The approver's reason when sending it back, or the maker's note when asking." /></> : null}
    </p>
  );
}

/** Approve: what is waiting for a second person, the caller's drafts, and the maker-checker switch. */
function ApproveStep({ kind, view, onChanged, onOpen, onBooked }: { kind: WorkflowKind; view: WorkflowsView; onChanged: () => Promise<void>; onOpen: (batch: WorkflowBatch) => void; onBooked: () => Promise<void> }) {
  const waiting = view.batches.filter((batch) => batch.kind === kind && batch.status === 'AWAITING_APPROVAL');
  const drafts = view.batches.filter((batch) => batch.kind === kind && batch.status === 'DRAFT' && batch.isMine);
  const on = approvalOn(view);
  const setting = view.approval.find((row) => row.canChange) || view.approval[0] || null;
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const act = async (key: string, run: () => Promise<{ error: string }>, after: () => Promise<void>) => {
    setBusy(key);
    setMessage('');
    const result = await run();
    setBusy('');
    if (result.error) return setMessage(result.error);
    await after();
  };
  return (
    <>
      <Section title={`Awaiting approval · ${waiting.length}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Booking</th><th>Takes effect</th><th className="num">Books</th><th>Maker</th><th>Asked of</th><th>Asked on</th><th>Note</th><th></th></tr></thead>
            <tbody>
              {waiting.length === 0 && <tr><td colSpan={8} className="resp-note">Nothing is waiting for approval.</td></tr>}
              {waiting.map((batch) => (
                <Fragment key={batch.id}>
                  <tr>
                    <td><button type="button" className="acct-linkbtn" onClick={() => onOpen(batch)}>{batch.title}</button></td>
                    <td className="acct-nowrap"><Text name={`Takes effect, ${batch.title}`} value={batch.effectiveDate} formula="The day the booking's cash flows are dated, or its first new contract starts." /></td>
                    <td className="num"><Text name={`Books, ${batch.title}`} value={batch.bookIds.length} formula="Books the booking writes to, as last checked. The approver must manage every one." /></td>
                    <td><Text name={`Maker, ${batch.title}`} value={batch.isMine ? 'You' : batch.createdByName} formula="Who set it up and asked for approval." /></td>
                    <td><Text name={`Asked of, ${batch.title}`} value={batch.approverName || 'Anyone who can approve'} formula="The approver the maker picked; anyone with accounting.manage on every book touched, other than the maker, when none was picked." /></td>
                    <td className="acct-nowrap"><Text name={`Asked on, ${batch.title}`} value={batch.requestedAt ? new Date(batch.requestedAt).toLocaleString() : null} formula="When it was sent for approval." /></td>
                    <td><Text name={`Note, ${batch.title}`} value={batch.decisionNote} formula="The maker's note to the approver." /></td>
                    <td className="acct-nowrap">
                      {batch.canApprove && <button type="button" className="btn btn-sm btn-primary" disabled={Boolean(busy)} onClick={() => void act(`a${batch.id}`, () => approveAccountingWorkflow(batch.id), onBooked)}>{busy === `a${batch.id}` ? 'Booking…' : 'Approve'}</button>}
                      {batch.canApprove && <button type="button" className="btn btn-sm" onClick={() => setSending(sending === batch.id ? null : batch.id)}>{sending === batch.id ? 'Keep it' : 'Send back'}</button>}
                      {batch.isMine && <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void act(`t${batch.id}`, () => sendBackAccountingWorkflow(batch.id, null), onChanged)}>Take back</button>}
                      {!batch.canApprove && !batch.isMine && <span className="acct-muted">Asked of someone else</span>}
                    </td>
                  </tr>
                  {sending === batch.id && (
                    <tr><td colSpan={8}>
                      <form className="acct-form" onSubmit={(event) => { event.preventDefault(); void act(`s${batch.id}`, () => sendBackAccountingWorkflow(batch.id, reason.trim()), async () => { setSending(null); setReason(''); await onChanged(); }); }}>
                        <label className="sup-field acct-grow"><span>Why is it going back?</span><input className="text-input" type="text" value={reason} required minLength={3} placeholder="Wrong amount: …" onChange={(event) => setReason(event.target.value)} /></label>
                        <div className="acct-actions"><button type="submit" className="btn btn-primary" disabled={Boolean(busy) || reason.trim().length < 3}>Send back</button></div>
                      </form>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {message && <p className="resp-note" role="status">{message}</p>}
      </Section>
      <Section title={`Your drafts · ${drafts.length}`}>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Draft</th><th>Takes effect</th><th className="num">Books</th><th>Saved</th><th>Sent back</th><th></th></tr></thead>
            <tbody>
              {drafts.length === 0 && <tr><td colSpan={6} className="resp-note">No drafts. Save one from Check.</td></tr>}
              {drafts.map((batch) => (
                <tr key={batch.id}>
                  <td><button type="button" className="acct-linkbtn" onClick={() => onOpen(batch)}>{batch.title}</button></td>
                  <td className="acct-nowrap"><Text name={`Takes effect, ${batch.title}`} value={batch.effectiveDate} formula="The day the draft's cash flows would be dated, as last checked." /></td>
                  <td className="num"><Text name={`Books, ${batch.title}`} value={batch.bookIds.length} formula="Books the draft would write to, as last checked." /></td>
                  <td className="acct-nowrap"><Text name={`Saved, ${batch.title}`} value={new Date(batch.updatedAt || batch.createdAt).toLocaleString()} formula="When the draft was last saved." /></td>
                  <td><Text name={`Sent back, ${batch.title}`} value={batch.decisionNote && batch.requestedAt ? `${batch.decidedByName || 'The approver'}: ${batch.decisionNote}` : null} formula="The approver's reason, when an approver sent it back." /></td>
                  <td className="acct-nowrap">
                    <button type="button" className="btn btn-sm" onClick={() => onOpen(batch)}>Open</button>
                    <button type="button" className="btn btn-sm" disabled={Boolean(busy)} onClick={() => void act(`d${batch.id}`, () => discardAccountingWorkflowDraft(batch.id), onChanged)}>Discard</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="Maker-checker" aside={<span className={`acct-pill ${on ? 'is-info' : 'is-warn'}`}>{on ? 'On' : 'Off'}</span>}>
        <p className="resp-note">
          <Text name="Maker-checker" value={on ? 'On: a workflow books only once a second person approves it.' : 'Off: whoever manages every book touched books from Check, or asks a second person.'} formula="accounting.workflow_settings for the client. With it on, Book becomes Request approval, and the maker can never approve their own booking." />
          {setting?.updatedAt ? <> Last changed by <Text name="Maker-checker changed by" value={`${setting.updatedByName || 'someone'}, ${new Date(setting.updatedAt).toLocaleString()}`} formula="Who last turned maker-checker on or off, and when." /></> : null}
        </p>
        <p className="resp-note">Can approve: <Text name="Can approve" value={view.approvers.length ? view.approvers.map((row) => row.name).join(', ') : 'No one else'} formula="People with accounting.manage in the client, other than you. An approver also needs write access to every book the booking touches." /></p>
        {setting?.canChange && (
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void act('switch', () => setAccountingWorkflowApproval(setting.clientId, !on), onChanged)}>{on ? 'Turn maker-checker off' : 'Turn maker-checker on'}</button>
        )}
      </Section>
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Booked, and History

/** Whether a booking can still be rolled back: no book it touches is locked on its effective day. */
const lockedFor = (view: WorkflowsView | null, batch: { bookIds: string[]; effectiveDate: string }) => (view?.locks || [])
  .filter((row) => batch.bookIds.includes(row.bookId) && row.lockedThrough && row.lockedThrough >= batch.effectiveDate);

function BatchesSection({ title, rows, canManage, onChanged, view }: { title: string; rows: WorkflowsView['batches']; canManage: boolean; onChanged: () => Promise<void>; view: WorkflowsView | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const [rolling, setRolling] = useState<string | null>(null);
  const shown = rows.map((batch) => ({ ...batchRow(batch), locked: lockedFor(view, batch), batch }));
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
  row: ReturnType<typeof batchRow> & { locked: WorkflowsView['locks']; batch?: WorkflowBatch }; open: boolean; onOpen: () => void; rolling: boolean; onRolling: (on: boolean) => void; canManage: boolean; onChanged: () => Promise<void>;
}) {
  return (
    <>
      <tr className={open ? 'is-chosen' : undefined}>
        <td><button type="button" className="acct-linkbtn" aria-expanded={open} onClick={onOpen}>{row.title}</button><small className="acct-sub">{row.kind}</small></td>
        <td className="acct-nowrap"><Text name={`Takes effect, ${row.title}`} value={row.effectiveDate} formula="The day the booking's cash flows are dated, or its first new contract starts." /></td>
        <td>{row.status}{row.error ? <small className="acct-sub">{row.error}</small> : null}</td>
        <td><Text name={`Booked, ${row.title}`} value={`${row.bookedBy || 'Someone'}, ${new Date(row.bookedAt).toLocaleString()}`} formula="Who booked it and when (accounting.workflow_batches)." /></td>
        <td className="num"><Text name={`Cash flows, ${row.title}`} rows={createdRows(row.batch, ['CASH_FLOW'], row.cashFlows)} value={row.cashFlows} formula="Cash flows the booking created on positions." /></td>
        <td className="num"><Text name={`Contracts, ${row.title}`} rows={createdRows(row.batch, ['INTEREST_CONTRACT'], row.contracts)} value={row.contracts} formula="Interest contracts the booking added: rolled versions or a new tranche's copy." /></td>
        <td className="num"><Text name={`New records, ${row.title}`} rows={createdRows(row.batch, ['POSITION', 'SECURITY'], row.positions + row.tranches)} value={row.positions + row.tranches} formula={`Positions (${row.positions}) and tranches (${row.tranches}) created. They stay on file after a rollback, holding nothing once the books run.`} /></td>
        <td>{row.rolledBackAt ? <Text name={`Rolled back, ${row.title}`} value={`${row.rolledBackBy || 'Someone'}, ${new Date(row.rolledBackAt).toLocaleString()}: ${row.reason || ''}`} formula="Who rolled it back, when, and the reason they gave." /> : row.reason ? <Text name={`Reason, ${row.title}`} value={row.reason} formula="The reason given for rolling the transaction back." /> : '—'}</td>
        <td>{row.rollable && canManage && (row.locked.length
          ? <Text name={`Rollback closed, ${row.title}`} value="Locked" formula={`Its effective day ${row.effectiveDate} is locked in ${row.locked.map((lock) => `${lock.bookName} (${lock.basis}) through ${lock.lockedThrough}`).join(', ')}, so it can no longer be rolled back.`} />
          : <button type="button" className="btn btn-sm" onClick={() => onRolling(!rolling)}>{rolling ? 'Keep it' : 'Roll back'}</button>)}</td>
      </tr>
      {rolling && (
        <tr><td colSpan={9}><RollBackForm what={row.title} onSubmit={(reason) => rollBackAccountingWorkflow(row.id, reason)} onDone={async () => { onRolling(false); await onChanged(); }} /></td></tr>
      )}
      {open && (
        <tr>
          <td colSpan={9}><WrittenTable row={row} /></td>
        </tr>
      )}
    </>
  );
}

function WrittenTable({ row }: { row: ReturnType<typeof batchRow> }) {
  return (
    <table className="acct-table acct-narrow">
      <thead><tr><th>Written</th><th>Code</th><th>Name</th></tr></thead>
      <tbody>
        {row.records.length === 0 && row.changes.length === 0 && <tr><td colSpan={3} className="resp-note">Nothing was written.</td></tr>}
        {row.records.map((record) => <tr key={record.id}><td>{record.domain.replace('_', ' ').toLowerCase()}{record.reused ? ' (already on file)' : ''}</td><td>{record.code}</td><td>{record.name}</td></tr>)}
        {row.changes.map((change, index) => <tr key={`c${index}`}><td>changed {change.attribute}</td><td>{change.from}</td><td>{change.record}: {change.before || 'blank'} to {change.after || 'blank'}</td></tr>)}
      </tbody>
    </table>
  );
}

const HISTORY_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'draft', label: 'Drafts' },
  { key: 'awaiting', label: 'Awaiting approval' },
  { key: 'standing', label: 'Booked' },
  { key: 'rolledBack', label: 'Rolled back' },
] as const;
type HistoryFilter = (typeof HISTORY_FILTERS)[number]['key'];

const csvCell = (value: unknown) => {
  const text = value == null ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

function HistoryTab({ view, onBooked, onOpen }: { view: WorkflowsView; onBooked: () => Promise<void>; onOpen: (batch: WorkflowBatch) => void }) {
  const history = useMemo(() => historyOf(view), [view]);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const canManage = view.books.some((book) => book.canManage);
  type Row = (typeof history.bookings)[number];
  const isRolled = (row: Row) => row.status === 'Rolled back' || row.kind === TXN_ROLLBACK;
  const matches: Record<HistoryFilter, (row: Row) => boolean> = {
    all: () => true,
    draft: (row) => row.rawStatus === 'DRAFT',
    awaiting: (row) => row.rawStatus === 'AWAITING_APPROVAL',
    standing: (row) => !row.open && !isRolled(row),
    rolledBack: isRolled,
  };
  const rows = history.bookings.filter(matches[filter]);
  const counts = Object.fromEntries(HISTORY_FILTERS.map((option) => [option.key, history.bookings.filter(matches[option.key]).length])) as Record<HistoryFilter, number>;
  const [reopening, setReopening] = useState('');
  const reopen = async (id: string) => {
    setReopening('busy');
    const result = await reopenAccountingWorkflow(id);
    const draft = (result.data as { batch?: WorkflowBatch } | null)?.batch || null;
    setReopening(result.error);
    if (!result.error && draft) {
      await onBooked();
      onOpen(draft);
    }
  };
  const picked = history.bookings.find((row) => row.id === selected) || rows[0] || null;
  const batch = picked ? view.batches.find((row) => row.id === picked.id) || null : null;
  const tiles = history.tiles;
  const exportCsv = () => {
    const head = ['Booking', 'Workflow', 'Effective', 'Booked by', 'Booked at', 'Approved by', 'Approved at', 'Status', 'Cash flows', 'Contracts', 'New records', 'Rolled back by', 'Rolled back at', 'Reason'];
    const body = rows.map((row) => [row.title, row.kind, row.effectiveDate, row.bookedBy, row.bookedAt, row.approvedBy, row.approvedAt, row.status, row.cashFlows, row.contracts, row.positions + row.tranches, row.rolledBackBy, row.rolledBackAt, row.reason].map(csvCell).join(','));
    const url = URL.createObjectURL(new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `workflow-bookings-${view.date}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const median = tiles.medianMinutesToRollback;
  const booked = history.bookings.filter((row) => !row.open);
  const item = (row: (typeof booked)[number]) => ({ label: row.title, sub: `${row.kind} · ${row.status} · effective ${row.effectiveDate}` });
  const minutesTo = (row: (typeof booked)[number]) => (row.rolledBackAt && row.bookedAt ? Math.round((Date.parse(row.rolledBackAt) - Date.parse(row.bookedAt)) / 60000) : null);
  const rolledTimes = booked.filter((row) => row.rawStatus === 'ROLLED_BACK' && row.rolledBackAt).map((row) => ({ label: row.title, sub: `booked ${row.bookedAt?.slice(0, 16).replace('T', ' ')} · rolled back ${row.rolledBackAt?.slice(0, 16).replace('T', ' ')}`, value: `${minutesTo(row)} min` })).sort((a, b) => parseFloat(a.value) - parseFloat(b.value));
  const medianRows: DerivationRow[] = [...rolledTimes.slice(0, 40), { label: '= Middle one', sub: rolledTimes.length ? `${rolledTimes.length} rolled back, sorted by minutes` : undefined, value: median.minutes == null ? '—' : `${median.minutes} min` }];
  return (
    <div className="acct-tab">
      <div className="acct-tiles">
        <Tile label="Bookings" sub={tiles.bookings.firstDay ? (tiles.bookings.firstDay === tiles.bookings.lastDay ? `All on ${tiles.bookings.firstDay}` : `${tiles.bookings.firstDay} to ${tiles.bookings.lastDay}`) : 'None yet'}>
          <Text name="Bookings" rows={itemRows(booked.map(item), tiles.bookings.count)} value={tiles.bookings.count} formula="Every booking and transaction rollback the caller can see (accounting.workflow_batches)." />
        </Tile>
        <Tile label="Standing" sub={tiles.standing.count ? 'Booked and live' : 'Nothing booked is live'}>
          <Text name="Standing" rows={itemRows(booked.filter((row) => !isRolled(row)).map(item), tiles.standing.count)} value={tiles.standing.count} formula="Bookings not rolled back." />
        </Tile>
        <Tile label="Rolled back">
          <Text name="Rolled back" rows={itemRows(booked.filter(isRolled).map(item), tiles.rolledBack.count)} value={tiles.rolledBack.count} formula="Bookings rolled back, and transactions rolled back on their own." />
        </Tile>
        <Tile label="Median time to rollback" sub={median.min != null ? `Range ${median.min} to ${median.max} min` : 'None rolled back'}>
          <Text name="Median time to rollback" rows={medianRows} value={median.minutes == null ? null : `${median.minutes} min`} formula="Minutes from booking to rollback, over the bookings rolled back: the middle one." />
        </Tile>
        <Tile label="Approved by a second person" tone={tiles.approvedBySecondPerson.on ? undefined : 'warn'} sub={tiles.approvedBySecondPerson.on ? 'Maker-checker on' : 'Maker-checker off'}>
          <Text name="Approved by a second person" rows={[...booked.filter((row) => row.kind !== TXN_ROLLBACK).slice(0, 40).map((row) => ({ label: row.title, sub: `booked by ${row.bookedBy || 'unknown'}`, value: row.secondPerson ? `Approved by ${row.approvedBy || 'a second person'}` : 'No second person' })), { label: '= Approved by a second person', sub: undefined, value: `${tiles.approvedBySecondPerson.count} of ${tiles.approvedBySecondPerson.of}` }]} value={`${tiles.approvedBySecondPerson.count} of ${tiles.approvedBySecondPerson.of}`} formula={tiles.approvedBySecondPerson.note} />
        </Tile>
        <Tile label="Locked days touched" sub={tiles.lockedDaysTouched.count ? 'Can no longer be rolled back' : 'Nothing locked yet'}>
          <Text name="Locked days touched" rows={itemRows(booked.filter((row) => row.lockedOver).map(item), tiles.lockedDaysTouched.count)} value={tiles.lockedDaysTouched.count} formula="Bookings whose effective day is now locked in a book they touch." />
        </Tile>
      </div>

      <Section title="Bookings" aside={<button type="button" className="acct-linkbtn" onClick={exportCsv} disabled={!rows.length}>Export</button>}>
        <div className="acct-chips" role="radiogroup" aria-label="Show">
          {HISTORY_FILTERS.map((option) => (
            <button key={option.key} type="button" role="radio" aria-checked={filter === option.key} className={`acct-filter${filter === option.key ? ' is-on' : ''}`} onClick={() => setFilter(option.key)}>
              {option.label} · {counts[option.key]}
            </button>
          ))}
        </div>
        <div className="acct-tablewrap">
          <table className="acct-table">
            <thead><tr><th>Booking</th><th>Workflow</th><th>Effective</th><th>Booked by</th><th>Approved by</th><th className="num">Cash flows</th><th className="num">Contracts</th><th className="num">New records</th><th>Status</th><th>Rolled back</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={10} className="resp-note">None.</td></tr>}
              {rows.map((row) => (
                <tr key={row.id} className={`acct-link${picked?.id === row.id ? ' is-chosen' : ''}`} onClick={() => setSelected(row.id)}>
                  <td><button type="button" className="acct-linkbtn" onClick={() => setSelected(row.id)}>{row.title}</button></td>
                  <td>{row.kind}</td>
                  <td className="acct-nowrap"><Text name={`Effective, ${row.title}`} value={row.effectiveDate} formula="The day the booking's cash flows are dated, or its first new contract starts." /></td>
                  <td><Text name={`Booked by, ${row.title}`} value={`${row.bookedBy || 'Someone'} · ${new Date(row.bookedAt).toLocaleString()}`} formula="Who set it up and when it was booked (for a draft or one awaiting approval, when it was made)." /></td>
                  <td><Text name={`Approved by, ${row.title}`} value={row.approvedBy ? `${row.approvedBy}${row.secondPerson ? '' : ' (own)'}` : row.open ? (row.approverName ? `Asked of ${row.approverName}` : null) : null} formula="The second person who approved it, when maker-checker was used; for one awaiting approval, who it was asked of." /></td>
                  <td className="num"><Text name={`Cash flows, ${row.title}`} rows={createdRows(view.batches.find((item) => item.id === row.id), ['CASH_FLOW'], row.cashFlows)} value={row.cashFlows} formula="Cash flows the booking created." /></td>
                  <td className="num"><Text name={`Contracts, ${row.title}`} rows={createdRows(view.batches.find((item) => item.id === row.id), ['INTEREST_CONTRACT'], row.contracts)} value={row.contracts} formula="Contracts the booking added." /></td>
                  <td className="num"><Text name={`New records, ${row.title}`} rows={createdRows(view.batches.find((item) => item.id === row.id), ['POSITION', 'SECURITY'], row.positions + row.tranches)} value={row.positions + row.tranches} formula="Positions and tranches the booking created." /></td>
                  <td><span className="acct-pill">{row.status}</span></td>
                  <td>{row.rolledBackAt ? <Text name={`Rolled back, ${row.title}`} value={`${new Date(row.rolledBackAt).toLocaleString()} · ${row.reason || ''}`} formula="When it was rolled back, and the reason given." /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="acct-split-even">
        <Section title={picked ? `Selected · ${picked.title}` : 'Selected booking'}>
          {!picked || !batch ? <p className="resp-note">Choose a booking above.</p> : (
            <>
              <dl className="acct-rail-facts">
                <span className="acct-fact"><dt>Workflow</dt><dd>{picked.kind}</dd></span>
                <span className="acct-fact"><dt>Books</dt><dd><Text name="Books touched" value={batch.bookIds.map((id) => view.inbox.books.find((row) => row.bookId === id)?.book || id).join(', ')} formula="The books the booking wrote to." /></dd></span>
                <span className="acct-fact"><dt>Effective</dt><dd><Text name="Effective" value={picked.effectiveDate} formula="The day its cash flows are dated." /></dd></span>
                <span className="acct-fact"><dt>{picked.open ? 'Made' : 'Booked'}</dt><dd><Text name="Booked" value={`${picked.bookedBy || 'Someone'} · ${new Date(picked.bookedAt).toLocaleString()}`} formula="Who set it up, and when it was booked." /></dd></span>
                <span className="acct-fact"><dt>Approved</dt><dd><Text name="Approved" value={picked.approvedBy ? `${picked.approvedBy} · ${new Date(picked.approvedAt as string).toLocaleString()}` : picked.open && picked.rawStatus === 'AWAITING_APPROVAL' ? `Waiting for ${picked.approverName || 'anyone who can approve'}` : null} formula="Who approved it and when; booked with no approver shows a dash." /></dd></span>
                <span className="acct-fact"><dt>Rolled back</dt><dd><Text name="Rolled back" value={picked.rolledBackAt ? `${picked.rolledBackBy || 'Someone'} · ${new Date(picked.rolledBackAt).toLocaleString()}` : null} formula="Who rolled it back and when." /></dd></span>
              </dl>
              {picked.reason && <p className="acct-callout"><strong>Reason: {picked.reason}.</strong></p>}
              {picked.decisionNote && picked.open && <p className="acct-callout"><Text name="Note" value={`${picked.decidedBy || 'Note'}: ${picked.decisionNote}`} formula="The approver's reason when sending it back, or the maker's note when asking." /></p>}
              {picked.open && <div className="acct-actions"><button type="button" className="btn btn-primary" onClick={() => onOpen(batch)}>{picked.rawStatus === 'DRAFT' ? 'Open draft' : picked.canApprove ? 'Review and approve' : 'Open'}</button></div>}
              {picked.reopenable && canManage && <div className="acct-actions"><button type="button" className="btn" disabled={reopening === 'busy'} onClick={() => void reopen(picked.id)}>Reopen as a draft</button>{reopening && reopening !== 'busy' && <span className="resp-note" role="alert">{reopening}</span>}</div>}
              <WrittenTable row={picked} />
              {picked.rollable && canManage && !picked.lockedOver && <RollBackForm what={picked.title} onSubmit={(reason) => rollBackAccountingWorkflow(picked.id, reason)} onDone={onBooked} />}
              {picked.rollable && picked.lockedOver && <p className="resp-note">Its effective day is locked, so it can no longer be rolled back.</p>}
            </>
          )}
        </Section>
        <Section title="Rollback rules">
          <ChecksList rows={history.rules} />
        </Section>
      </div>
    </div>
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

