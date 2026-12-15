'use client';

import { useEffect, useRef, useState } from 'react';
import { loadAccountingWorkflows, type AccountingDates, type WorkflowsView } from '@/lib/accounting';
import { approvalOn, type WorkflowStep } from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import { GLOBAL_ACTIVITY_LABELS, type GlobalActivity, type WorkflowKind } from '@tapestrai/graphql/src/lib/accounting/workflows';
import type { WorkflowBatch } from '@tapestrai/graphql/src/lib/accounting/workflow-store';
import { Text } from './PositionViews';
import { ActivityForm, CheckMain, CheckRail, RollForm, Stepper, type PlannedWorkflow } from './WorkflowViews';

/**
 * Posting from the page of the thing posted on (docs/INVESTMENT_ACCOUNTING.md, "Posting on the page"): the
 * Post activity menu in a facility's, a position's or a fund's header, and the panel it opens in place of
 * the tabs. The panel is the Global activity or Contract roll workflow with the facility (and, on a
 * position, the holder) already chosen: Set up, then Check with the journal entries, then Book. Nothing here
 * plans or books by itself; it calls the same workflow the Workflows item does.
 */

/** What can be posted in place: a global activity, or a roll of the facility's contracts. */
export type PostAction = GlobalActivity | 'ROLL';
export const POST_ACTIONS: readonly PostAction[] = ['INTEREST', 'DRAW', 'PAYDOWN', 'FEE', 'ROLL'];
export const POST_ACTION_LABELS: Record<PostAction, string> = { ...GLOBAL_ACTIVITY_LABELS, ROLL: 'Contract roll' };
/** The action's key in the URL (?post=). */
export const POST_SLUGS: Record<PostAction, string> = { INTEREST: 'interest', DRAW: 'draw', PAYDOWN: 'payment', FEE: 'fee', ROLL: 'roll' };
export const postOfSlug = (slug: string | null): PostAction | null => POST_ACTIONS.find((action) => POST_SLUGS[action] === slug) || null;

export interface PostTarget {
  action: PostAction;
  securityId: string;
  /** The facility's name. */
  name: string;
  /** On a position's page: the one holder, and its fund. */
  positionId?: string | null;
  bookName?: string | null;
  /** A contract picked for the roll. */
  contractId?: string | null;
}

export interface PostMenuItem {
  key: string;
  label: string;
  /** Where it opens, when not in place. */
  hint?: string;
  onPick: () => void;
}

/** The header's Post activity button: what can be posted on the chosen thing, and where the rest is done. */
export function PostMenu({ groups }: { groups: Array<{ title: string; items: PostMenuItem[] }> }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key); };
  }, [open]);
  const shown = groups.filter((group) => group.items.length > 0);
  if (!shown.length) return null;
  return (
    <div className="acct-post-menu" ref={box}>
      <button type="button" className="btn btn-primary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Post activity</button>
      {open && (
        <div className="acct-post-list" role="menu" aria-label="Post activity">
          {shown.map((group) => (
            <div key={group.title} role="group" aria-label={group.title}>
              <div className="acct-post-group">{group.title}</div>
              {group.items.map((item) => (
                <button key={item.key} type="button" role="menuitem" className="acct-post-item" onClick={() => { setOpen(false); item.onPick(); }}>
                  <span>{item.label}</span>
                  {item.hint && <small>{item.hint}</small>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every contract of a facility is offered for roll, whenever it ends. */
const ANY_END = { from: '1900-01-01', to: '2999-12-31' };
const POST_STEPS: readonly WorkflowStep[] = ['setup', 'check'];

/**
 * The posting panel, shown in place of the chosen thing's tabs. onBooked is told the booking once it is
 * written, so the page can go back to the thing and watch its books run.
 */
export function PostPanel({ target, dates, previewWorkflow, onClose, onBooked, onPlanned }: {
  target: PostTarget;
  dates: AccountingDates;
  /** Work a workflow out on the server: the plan, or the error. */
  previewWorkflow: (kind: WorkflowKind, input: unknown) => Promise<{ plan: PlannedWorkflow['plan'] | null; error: string }>;
  onClose: () => void;
  onBooked: (booked: { title: string; bookIds: string[]; batch: WorkflowBatch | null }) => void;
  /** The plan checked, for what the page tells the assistant. */
  onPlanned?: (planned: PlannedWorkflow | null) => void;
}) {
  const kind: WorkflowKind = target.action === 'ROLL' ? 'CONTRACT_ROLL' : 'GLOBAL_PAYDOWN';
  const [view, setView] = useState<WorkflowsView | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState<WorkflowStep>('setup');
  const [planned, setPlannedState] = useState<PlannedWorkflow | null>(null);
  const [opened, setOpened] = useState<WorkflowBatch | null>(null);
  const [note, setNote] = useState('');
  const setPlanned = (next: PlannedWorkflow | null) => { setPlannedState(next); onPlanned?.(next); };
  const load = async () => {
    const result = await loadAccountingWorkflows(dates, target.action === 'ROLL' ? ANY_END : undefined);
    setView(result.view);
    setError(result.error);
  };
  useEffect(() => {
    setView(null);
    void load();
    // The panel is opened for one target on one day; either changing reads it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dates, target.action, target.securityId]);

  const onPreview = async (asked: WorkflowKind, input: unknown): Promise<string> => {
    const result = await previewWorkflow(asked, input);
    if (result.error || !result.plan) return result.error || 'The posting could not be worked out.';
    setNote('');
    setPlanned({ kind: asked, input, plan: result.plan, batchId: opened && opened.kind === asked ? opened.id : null });
    setStep('check');
    return '';
  };
  const label = POST_ACTION_LABELS[target.action];
  const where = target.positionId ? `${target.name} in ${target.bookName || 'this fund'}` : target.name;
  const canManage = Boolean(view?.books.some((book) => book.canManage));
  const shown: WorkflowStep = step === 'check' && !planned ? 'setup' : step;
  return (
    <div className="acct-tab acct-post">
      <div className="acct-post-head">
        <div className="acct-post-title" role="heading" aria-level={3}>
          {label}
          <small className="acct-sub">Posted on <Text name="Posted on" value={where} formula={target.positionId ? 'The position this page shows: the cash flow is written on it alone, in its own fund.' : 'The facility this page shows: the posting is split over every fund that holds it, and each fund books its own part.'} /></small>
        </div>
        <button type="button" className="btn" onClick={onClose}>Close without posting</button>
      </div>
      {error ? (
        <div role="alert" className="resp-note resp-error">{error}</div>
      ) : !view ? (
        <div className="resp-note" role="status">Reading what can be posted…</div>
      ) : (
        <>
          <Stepper step={shown} checked={Boolean(planned)} onStep={setStep} steps={POST_STEPS} />
          {note && <p className="acct-callout" role="status">{note}</p>}
          {shown === 'setup' && <p className="resp-note acct-post-note">Nothing is written until Book. {target.action === 'ROLL' ? 'Tick the contract, give the new fixing or leave it to the curve, and choose Check: it shows the new contract version and which funds accrue on it.' : "Give the day and the amount, and choose Check: it works out each fund's part and the journal entries its books take."}</p>}
          <div className={`acct-wf-grid${shown === 'setup' ? ' is-wide' : ''}`}>
            <div className="acct-wf-main">
              {!canManage && shown === 'setup' && <p className="resp-note">View only: booking needs accounting.manage.</p>}
              {/* The form stays mounted through Check, so Back to set up keeps what was filled in. */}
              <div className={`acct-tab acct-tab-flat${shown === 'setup' ? '' : ' is-hidden'}`}>
                {target.action === 'ROLL'
                  ? <RollForm view={view} onPreview={onPreview} onWindow={() => undefined} pick={target.contractId || null} initial={null} facilityId={target.securityId} />
                  : <ActivityForm view={view} onPreview={onPreview} initial={null} fixed={{ securityId: target.securityId, activity: target.action, positionId: target.positionId || null }} />}
              </div>
              {shown === 'check' && planned && <CheckMain kind={kind} planned={planned} onEdit={() => setStep('setup')} />}
            </div>
            {shown === 'check' && planned && (
              <aside className="acct-wf-rail">
                <CheckRail view={view} planned={planned} opened={opened} canManage={canManage} onBack={() => setStep('setup')}
                  onKept={async (next, batch, booked) => {
                    if (next === 'booked') return onBooked({ title: planned.plan.title, bookIds: planned.plan.bookIds, batch: booked || null });
                    setOpened(batch);
                    await load();
                    if (next === 'approve') {
                      setNote(`Sent for approval. It books when ${approvalOn(view) ? 'a second person' : 'the person asked'} approves it: Workflows, Inbox lists it as Awaiting approval.`);
                      setPlanned(null);
                      return setStep('setup');
                    }
                    if (next === 'check') setNote('Saved as a draft. It is listed under Workflows, History, Drafts.');
                    setStep(next);
                  }} />
              </aside>
            )}
          </div>
        </>
      )}
    </div>
  );
}
