/**
 * The Accounting page's Workflows item: tabs Inbox, Global activity, Contract roll, Cross transfer,
 * Restructuring and History. Each workflow goes Set up, Check, Approve, Booked, with what it will book
 * and its checks beside it. One builder: the page publishes every tab, and read_surface calls it
 * (docs/SURFACE_TABS.md).
 */
import { money } from './money';
import { isOpenBatch, type InboxSignal, type WorkflowInbox } from './workflow-inbox';
import type { WorkflowApproval, WorkflowApprover, WorkflowBatch } from './workflow-store';
import { activityOf, GLOBAL_ACTIVITY_LABELS, WORKFLOW_LABELS, type BatchKind, type RollCandidate, type WorkflowKind, type WorkflowPlan } from './workflows';
import { journalTotals, type PlanJournal } from './workflow-journal';

export type WorkflowItem = 'INBOX' | WorkflowKind | 'BATCHES';
export const WORKFLOW_ITEMS: WorkflowItem[] = ['INBOX', 'NEW_LOAN', 'GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'INTEREST_SHORTFALL', 'NON_ACCRUAL', 'BATCHES'];
export const WORKFLOW_ITEM_LABELS: Record<WorkflowItem, string> = {
  INBOX: 'Inbox',
  NEW_LOAN: WORKFLOW_LABELS.NEW_LOAN,
  GLOBAL_PAYDOWN: WORKFLOW_LABELS.GLOBAL_PAYDOWN,
  CONTRACT_ROLL: WORKFLOW_LABELS.CONTRACT_ROLL,
  CROSS_TRANSFER: WORKFLOW_LABELS.CROSS_TRANSFER,
  RESTRUCTURING: WORKFLOW_LABELS.RESTRUCTURING,
  INTEREST_SHORTFALL: WORKFLOW_LABELS.INTEREST_SHORTFALL,
  NON_ACCRUAL: WORKFLOW_LABELS.NON_ACCRUAL,
  BATCHES: 'History',
};
/** What each tab says under the Workflows title. */
export const WORKFLOW_ITEM_SUBTITLES: Record<WorkflowItem, string> = {
  INBOX: 'Book the events that touch every holder of a facility at once, check them before they post, and roll them back if needed.',
  NEW_LOAN: 'Book a loan into a fund in one go: its facility and borrower, pricing periods (cash or PIK), price, fees and what has happened since.',
  GLOBAL_PAYDOWN: 'Post interest, a principal draw, a principal payment or a fee across every book that holds a facility.',
  CONTRACT_ROLL: 'Reset floating contracts as their periods end, across every book that holds them.',
  CROSS_TRANSFER: 'Move face between funds with its carrying value, accrued interest and lot history handled together.',
  RESTRUCTURING: 'Replace a note with new tranches, carrying cost, mark, accrued interest and lot history.',
  INTEREST_SHORTFALL: 'Write off or reserve interest accrued and not paid when a payment comes in short or late, or release a reserve.',
  NON_ACCRUAL: 'Put a position on non-accrual from a day, reversing unpaid accrued interest, or take it off.',
  BATCHES: 'Every booking from every workflow, who booked it, and what a rollback reversed.',
};
/** The tab's key in the URL (?workflow=). Booked batches was the History tab's old key. */
export const WORKFLOW_SLUGS: Record<WorkflowItem, string> = {
  INBOX: 'inbox', NEW_LOAN: 'loan', GLOBAL_PAYDOWN: 'paydown', CONTRACT_ROLL: 'roll', CROSS_TRANSFER: 'transfer', RESTRUCTURING: 'restructure', INTEREST_SHORTFALL: 'writeoff', NON_ACCRUAL: 'nonaccrual', BATCHES: 'history',
};
export const workflowOfSlug = (slug: string | null): WorkflowItem | null => (slug === 'batches' ? 'BATCHES' : WORKFLOW_ITEMS.find((item) => WORKFLOW_SLUGS[item] === slug) || null);

/** The steps a workflow goes through. Approve is passed straight through while maker-checker is off. */
export const WORKFLOW_STEPS = ['setup', 'check', 'approve', 'booked'] as const;
export type WorkflowStep = (typeof WORKFLOW_STEPS)[number];
export const WORKFLOW_STEP_LABELS: Record<WorkflowStep, string> = { setup: 'Set up', check: 'Check', approve: 'Approve', booked: 'Booked' };
/** A step from the URL; the old tab keys New, Preview and Booked still land. */
export const stepOf = (value: string | null): WorkflowStep | null => {
  if (!value) return null;
  if ((WORKFLOW_STEPS as readonly string[]).includes(value)) return value as WorkflowStep;
  return ({ new: 'setup', preview: 'check' } as Record<string, WorkflowStep>)[value] || null;
};
export const isWorkflowKind = (item: WorkflowItem): item is WorkflowKind => item !== 'INBOX' && item !== 'BATCHES';

/** What the Workflows tabs read: what can be picked, the bookings so far, and the Inbox. */
export interface WorkflowsView {
  /** The As Of day the holdings and contracts are read on. */
  date: string;
  books: Array<{ bookId: string; bookCode: string; bookName: string; bases: string[]; canManage: boolean; lockedThrough: string | null }>;
  facilities: Array<{ securityId: string; code: string; name: string; books: number }>;
  rolls: RollCandidate[];
  window: { from: string; to: string };
  batches: WorkflowBatch[];
  inbox: WorkflowInbox;
  /** Each engine basis of each book: the day it is locked through and when it last ran. */
  locks: Array<{ bookId: string; bookName: string; basis: string; lockedThrough: string | null; lastRunOn: string | null }>;
  /** Maker-checker in each client the caller sees. */
  approval: WorkflowApproval[];
  /** Who can approve a booking: people with accounting.manage in the client, other than the caller. */
  approvers: WorkflowApprover[];
}

/** Maker-checker is on: a workflow books only once a second person approves it. */
export const approvalOn = (view: Pick<WorkflowsView, 'approval'> | null) => Boolean(view?.approval?.some((row) => row.approvalRequired));

const WHAT: Record<WorkflowKind, { purpose: string; howToRead: string }> = {
  NEW_LOAN: {
    purpose: 'A loan funded by one fund, booked in one go: the facility and its borrower, one interest contract per pricing period, the fund\'s position, the purchase at its price and the up-front fees, and, dated back, the paydowns since and each interest period already paid.',
    howToRead: "Price is in percent of face: under 100 the difference is OID. Each pricing period runs from its From day to the next period's, paid in cash (Cash) or added to principal at the period's end (PIK, a toggle election); the last runs to maturity. Book past interest and PIK works each period paid by today out with the ledger's own accrual on these contracts (the base rate read from the curve on file at each reset): cash interest received on the pay date, PIK capitalized at the period's end, so the books find each one settled. On a basis that amortizes (GAAP) the OID and fees go into the lot's cost and accrete to face over the life; on Cash the fees are income when received and the discount is realized as principal is repaid. The borrower is an issuer picked on file, or a new one set up with the Issuer template's required fields, as New security asks for it (docs/ONBOARDING.md); More security fields are the facility's other template fields.",
  },
  GLOBAL_PAYDOWN: {
    purpose: 'An activity on a whole facility (an interest payment, a principal draw, a principal payment or a fee), split over every fund that holds it by its share of the global outstanding, with the journal entries each fund\'s books will take.',
    howToRead: "Each holder's share is its face over the facility's global outstanding (entered, else the facility's Current Outstanding Amount, else what the platform holds), so the platform takes only its part of an amount paid to or drawn from all lenders. Cents go to the largest holders, and a holder's amount can be set by hand. A principal payment is a Principal repayment cash flow at par: each basis relieves face from its lots by its paydown relief policy and realizes the difference from what that face carries. An interest payment is an Interest cash flow: on a basis that accrues it settles the interest receivable, on a cash basis it is income; left with no amount, each fund takes what it has accrued and not received, and Accrued and Over (short) set the payment against the receivable. A principal draw is new face at its price (100 unless given), a purchase in each fund. A fee is a Fee or Commitment fee cash flow. Journal entries lists the debit and credit lines each fund's books take on each basis, by the posting rules on Setup; later days' accruals are worked out again by the run. The same activity is posted from a facility's or a position's own page with Post activity.",
  },
  CONTRACT_ROLL: {
    purpose: 'The floating rate contracts whose period ends in the window, rolled into the next period on the same terms with a new base rate fixing, or into a new version with terms changed.',
    howToRead: "A contract is up for roll when it is live, floating, ends inside the window, ends before the facility matures, and has no later contract in its currency. The new version starts on the old end (the end is exclusive) and runs one reset period, keeping the day count, spread, floor, PIK and every other term; only the fixing is new. With no fixing given the accrual reads the base rate curve at the reset. The old contract is marked Rolled from the new start.",
  },
  CROSS_TRANSFER: {
    purpose: 'Positions moved from one fund to another at carrying value: a transfer out of each position and a transfer into the receiving fund, the lots keeping their trade dates.',
    howToRead: "Each basis moves its own carrying value: face, cost, unamortized discount, premium and fees, unrealized, and the accrued interest given. The fund sending books no gain; both sides go through Transfers and exchanges clearing (1190), which nets to nil. A fund that holds none of the facility gets a new position.",
  },
  RESTRUCTURING: {
    purpose: 'A note restructured into one or more tranches: the old holding goes out and the tranches come in, in every fund that holds it, carried over at carrying value or exchanged at fair value.',
    howToRead: "Carried over, each basis splits the old note's carrying value over the tranches by new face, with no gain, and the lots keep their trade dates. At fair value, the old note is sold at what the tranches are worth (face times price), the difference from its carrying value is realized, and the tranches open at fair value; the sale and the purchases settle through clearing, not cash. A tranche with Facility left blank is created from the old note's terms and contract, with its own pricing. Price is fair value in percent of face.",
  },
  INTEREST_SHORTFALL: {
    purpose: 'Interest accrued and not paid on one position, taken out of income: written off (it will not be collected), reserved (it may not be), or a reserve released (it was collected after all).',
    howToRead: "Write off posts Dr Interest income, Cr Interest receivable (1100): the receivable goes and the payment's true-up reads Written off. Reserve posts Dr Interest income, Cr Reserve for uncollectible interest (1105): the receivable stays, net of the reserve, until it is paid or written off. Release reverses a reserve back to income. Only bases that accrue book it; a cash basis never took the interest in, so it books nothing. Amount is in the position's currency; the receivable and reserve shown are each basis's at the start of the day. Each is a cash flow that moves no cash, dated on the day, so As Of and Known read it like any other.",
  },
  NON_ACCRUAL: {
    purpose: "A position put on non-accrual from a day, or taken off: its Non-Accrual Status Flag, dated, so the books read it as of each day.",
    howToRead: "On: from the day, the engine stops accruing interest and PIK and stops amortizing; on that day it reverses the interest and PIK accrued and not yet paid (Dr Interest income, Cr Interest receivable), and interest received while on non-accrual is taken straight to income (Dr Cash, Cr Interest income). Off: accrual and amortization start again from the day; what was reversed is not put back. Accrued interest shown is each basis's at the start of the day. The flag is written with a valid-from day, so an As Of before it reads the position accruing, and a Known before the booking reads it as it was.",
  },
};

/** What each step of a workflow says, added to the workflow's own purpose. */
export const WORKFLOW_STEP_INFO: Record<WorkflowStep, { purpose: string; howToRead: string }> = {
  setup: {
    purpose: 'Set up: what the workflow can be booked on today, the facilities, funds or contracts to pick from, read on the As Of day.',
    howToRead: 'Nothing is written until Book is chosen. Holdings are each basis\'s carrying value from the roll-forward through the As Of day; contracts are the facilities\' interest contracts as on file now.',
  },
  check: {
    purpose: 'Check: what booking will write, worked out before anything is written: each holder\'s leg, the impact on each basis, what this will book, and the checks that pass, warn or stop it.',
    howToRead: 'Out legs show negative face and carrying value; in legs positive. Gain is realized gain on the basis (a loss is negative). A check marked stop blocks Book; a warning does not. Booking works the plan out again from what is on file, so a stale check cannot be booked.',
  },
  approve: {
    purpose: 'Approve: the bookings of this workflow waiting for a second person, the caller\'s own drafts, and whether maker-checker is on.',
    howToRead: 'With maker-checker on, Check asks for approval instead of booking: the maker picks an approver (or anyone who can approve), and the booking waits here. A second person who manages every book touched approves it, and it is planned again from what is on file and booked under them; the maker can never approve their own. An approver can send it back with a reason, and the maker can take it back: either way it is a draft again. With maker-checker off, Check books straight away, and a maker can still ask for approval. A draft is a workflow saved with what was filled in, seen only by its maker.',
  },
  booked: {
    purpose: 'Booked: the bookings of this workflow, when, by whom, what they wrote, and any rollback with its reason.',
    howToRead: 'A booking can be rolled back until its effective day is locked in a book it touches. A rolled back booking stays listed: its cash flows are marked Rolled back and its contracts Cancelled, from the same days, so the books as known before still show it.',
  },
};

const INBOX_INFO = {
  purpose: 'What needs doing before a workflow is booked, and what has been booked: rolls due in 30 days, interest payments short or unpaid, positions and facilities to review first, the books in scope, the workflows to start and the latest bookings.',
  howToRead: 'Awaiting your approval: a booking someone sent for approval that you can approve. Sent back: your draft an approver returned with a reason. Roll due: a floating contract ends within 30 days with no contract after it (Roll overdue: it has ended). Interest short: a payment day has passed and less came in than the books accrued for it; Interest unpaid: nothing came in. The amount is what is still owed, from the books\' last run on the first basis that accrues, and the next step is to write it off or reserve it, or, unpaid 90 days or more, to consider non-accrual. Negative accrual: a position\'s interest receivable is below nil at the end of the As Of day on a basis, so a payment landed before its accrual. Overlapping terms: two live contracts in one currency on a facility cover the same days; the engine reads the later from its start. Flags: items the books\' last run flagged, by book. Drafts counts your own drafts; Awaiting approval counts every booking waiting for a second person. Booked and standing counts bookings not rolled back.',
};
const HISTORY_INFO = {
  purpose: 'Every booking from every workflow, and every transaction rolled back on its own: who booked it, its status, and what a rollback reversed, with the rollback rules.',
  howToRead: 'Drafts and Awaiting approval are kept but not booked; the tiles count only bookings. Approved by a second person counts bookings someone other than their maker approved. Standing: booked and not rolled back. Median time to rollback is from booking to rollback, over the bookings rolled back. Locked days touched counts bookings whose effective day is now locked in a book they touch: those can no longer be rolled back. Nothing is deleted by a rollback: each cash flow\'s Payment Status becomes Rolled back, each contract it added Cancelled, and each value it changed goes back, as current knowledge.',
};

const STATUS_LABELS: Record<WorkflowBatch['status'], string> = {
  DRAFT: 'Draft', AWAITING_APPROVAL: 'Awaiting approval', DISCARDED: 'Discarded', BOOKING: 'Booking', BOOKED: 'Booked', FAILED: 'Failed part way', ROLLED_BACK: 'Rolled back',
};

/** One booking as the tabs show it. */
export function batchRow(batch: WorkflowBatch) {
  const created = batch.records?.created || [];
  const count = (domain: string) => created.filter((row) => row.domain === domain && !row.reused).length;
  return {
    id: batch.id,
    kind: WORKFLOW_LABELS[batch.kind] || batch.kind,
    title: batch.title,
    effectiveDate: batch.effectiveDate,
    status: STATUS_LABELS[batch.status] || batch.status,
    rollable: (batch.status === 'BOOKED' || batch.status === 'FAILED') && batch.kind !== 'TRANSACTION_ROLLBACK',
    bookedBy: batch.createdByName,
    bookedAt: batch.bookedAt || batch.createdAt,
    books: batch.bookIds.length,
    cashFlows: count('CASH_FLOW'),
    contracts: count('INTEREST_CONTRACT'),
    positions: count('POSITION'),
    tranches: count('SECURITY'),
    valuesChanged: (batch.records?.changed || []).length,
    error: batch.error,
    rolledBackBy: batch.rolledBackByName,
    rolledBackAt: batch.rolledBackAt,
    reason: batch.rollbackReason || (batch.kind === 'TRANSACTION_ROLLBACK' ? String(batch.params?.reason || '') || null : null),
    open: isOpenBatch(batch),
    rawStatus: batch.status,
    approverName: batch.approverName || null,
    requestedAt: batch.requestedAt || null,
    approvedBy: batch.approvedByName || null,
    approvedAt: batch.approvedAt || null,
    secondPerson: Boolean(batch.approvedBy && batch.approvedBy !== batch.createdBy),
    decisionNote: batch.decisionNote || null,
    decidedBy: batch.decidedByName || null,
    isMine: Boolean(batch.isMine),
    canApprove: Boolean(batch.canApprove),
    reopenable: batch.status === 'ROLLED_BACK' && batch.kind !== 'TRANSACTION_ROLLBACK' && Boolean(batch.input),
    reopenedFrom: batch.reopenedFrom || null,
    records: created.map((row) => ({ id: row.id, domain: row.domain, code: row.code, name: row.name, reused: Boolean(row.reused) })),
    changes: (batch.records?.changed || []).map((row) => ({ record: row.entityName || row.entityId, attribute: row.attributeCode, before: row.before, after: row.after, from: row.validFrom })),
  };
}

/** The plan as the Preview tab shows it: legs, each basis's totals, and what blocks or is worth knowing. */
export function previewOf(plan: WorkflowPlan) {
  const bases = [...new Set(plan.effects.map((effect) => effect.basis))];
  return {
    title: plan.title,
    effectiveDate: plan.effectiveDate,
    books: plan.bookIds.length,
    legs: plan.legs.map((leg) => ({
      ...leg,
      byBasis: Object.fromEntries(plan.effects.filter((effect) => effect.leg === leg.key).map((effect) => [effect.basis, effect])),
    })),
    totals: bases.map((basis) => {
      const rows = plan.effects.filter((effect) => effect.basis === basis);
      const sum = (pick: (row: (typeof rows)[number]) => number) => money(rows.reduce((total, row) => total + pick(row), 0));
      return {
        basis,
        face: sum((row) => row.face), cost: sum((row) => row.cost), amortization: sum((row) => row.amortization),
        unrealized: sum((row) => row.unrealized), accruedInterest: sum((row) => row.accruedInterest), proceeds: sum((row) => row.proceeds), gain: sum((row) => row.gain),
        income: sum((row) => row.income ?? 0),
      };
    }),
    writes: {
      cashFlows: plan.flows.length,
      positions: plan.positions.length,
      tranches: plan.securities.length,
      contracts: plan.contracts.length,
      valuesChanged: plan.changes.length,
    },
    flows: plan.flows.map((flow) => ({ key: flow.key, type: flow.type, date: flow.date, amount: flow.amount, face: flow.face, accruedInterest: flow.accruedInterest, carryFrom: flow.carryFrom, carryShare: flow.carryShare, label: flow.label })),
    contracts: plan.contracts.map((contract) => ({ name: contract.name, attributes: contract.attributes })),
    journal: journalOf(plan),
    journalByAccount: journalOf(plan) ? journalTotals(journalOf(plan) as PlanJournal) : null,
    warnings: plan.warnings,
    blocking: plan.blocking,
  };
}

/** The journal entries worked out with a checked plan, if any. */
const journalOf = (plan: WorkflowPlan) => (plan as WorkflowPlan & { journal?: PlanJournal | null }).journal || null;

const ofKind = (batches: readonly WorkflowBatch[], kind: BatchKind) => batches.filter((batch) => batch.kind === kind && !isOpenBatch(batch)).map(batchRow);

type TabData = Record<string, unknown> | null;
export interface WorkflowTab { label: string; purpose: string; howToRead: string; data: TabData }

export type CheckLevel = 'ok' | 'warn' | 'stop';
export interface WorkflowCheck { level: CheckLevel; text: string }

const shownMoney = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The facilities a plan touches: named in its input, or the contracts it rolls. */
function securitiesOf(plan: WorkflowPlan, view: WorkflowsView): string[] {
  const out = new Set<string>();
  const params = plan.params as { securityId?: string; rolls?: Array<{ contractId?: string }> };
  if (params.securityId) out.add(params.securityId);
  for (const roll of params.rolls || []) {
    const found = view.rolls.find((row) => row.contractId === roll.contractId);
    if (found) out.add(found.securityId);
  }
  return [...out];
}

/**
 * The checks beside a plan: the plan's own stops and warnings, and what is on file around it: a locked or
 * already computed day, a negative accrual on a position it moves, overlapping contracts on the facility,
 * and an earlier booking of the same thing that was rolled back.
 */
export function checksOf(plan: WorkflowPlan, view: WorkflowsView): WorkflowCheck[] {
  const out: WorkflowCheck[] = [];
  const day = plan.effectiveDate;
  const locks = view.locks.filter((row) => plan.bookIds.includes(row.bookId));
  const locked = locks.filter((row) => row.lockedThrough && row.lockedThrough >= day);
  if (!plan.bookIds.length) {
    // Nothing to say about the books until one is touched.
  } else if (locked.length) {
    out.push({ level: 'warn', text: `${day} is locked in ${locked.map((row) => `${row.bookName} (${row.basis})`).join(', ')}: the booking posts as a prior-day adjustment at the next run, and can never be rolled back.` });
  } else {
    const bases = [...new Set(locks.map((row) => row.basis))];
    out.push({ level: 'ok', text: `Period open: ${bases.length > 1 ? `no basis (${bases.join(', ')}) is` : `${bases[0] || 'the basis'} is not`} locked on ${day}.` });
  }
  const computed = locks.filter((row) => row.lastRunOn && row.lastRunOn >= day);
  if (computed.length) out.push({ level: 'warn', text: `${day} is already computed in ${[...new Set(computed.map((row) => row.bookName))].join(', ')}: its accrual re-runs from ${day} once this is booked.` });
  for (const line of plan.blocking) out.push({ level: 'stop', text: line });
  for (const line of plan.warnings) out.push({ level: 'warn', text: line });

  const positions = new Set(plan.legs.map((leg) => leg.positionId).filter(Boolean));
  for (const signal of view.inbox.attention) {
    const target = signal.next.target;
    if (signal.signal === 'NEGATIVE_ACCRUAL' && target.kind === 'position' && positions.has(target.positionId)) {
      out.push({ level: plan.kind === 'CROSS_TRANSFER' ? 'stop' : 'warn', text: `${signal.subject}: ${signal.why}${plan.kind === 'CROSS_TRANSFER' ? ' Review its accruals before transferring it.' : ''}` });
    }
    if (signal.signal === 'OVERLAPPING_TERMS' && target.kind === 'facility' && securitiesOf(plan, view).includes(target.securityId)) {
      out.push({ level: 'warn', text: `${signal.subject.split(' · ')[0]} has overlapping contracts; the ${WORKFLOW_LABELS[plan.kind].toLowerCase()} inherits them.` });
    }
  }
  const securities = securitiesOf(plan, view);
  const contracts = new Set(((plan.params as { rolls?: Array<{ contractId?: string }> }).rolls || []).map((row) => row.contractId));
  for (const batch of view.batches) {
    if (batch.kind !== plan.kind || batch.status !== 'ROLLED_BACK') continue;
    const params = batch.params as { securityId?: string; rolls?: Array<{ contractId?: string }> };
    const same = (params.securityId && securities.includes(params.securityId)) || (params.rolls || []).some((row) => contracts.has(row.contractId));
    if (same) out.push({ level: 'warn', text: `${batch.title} was booked and rolled back on ${(batch.rolledBackAt || batch.createdAt).slice(0, 10)}${batch.rollbackReason ? ` (${batch.rollbackReason})` : ''}: check nothing from it remains.` });
  }
  if (plan.kind === 'RESTRUCTURING' && !plan.blocking.length) {
    out.push({ level: 'ok', text: `Interest cut-off: the note accrues through ${dayBefore(day)}, the tranches from ${day}; no day is counted twice.` });
  }
  if (plan.kind === 'NEW_LOAN' && !plan.blocking.length) {
    const periods = plan.contracts.map((contract) => contract.attributes);
    const pik = periods.filter((row) => row.CONTRACT_PIK_ELECTION === 'FULL').length;
    out.push({ level: 'ok', text: `${periods.length} pricing ${periods.length === 1 ? 'period' : 'periods'}${pik ? `, ${pik} paid in kind` : ''}: each contract ends the day the next starts, so no day accrues twice.` });
    const interest = plan.flows.filter((flow) => flow.type === 'INTEREST' || flow.type === 'PIK');
    if (interest.length) out.push({ level: 'ok', text: `${interest.length} past ${interest.length === 1 ? 'payment is' : 'payments are'} booked at what the ledger accrues for ${interest.length === 1 ? 'it' : 'them'}, so each settles with no break.` });
  }
  if (plan.kind === 'GLOBAL_PAYDOWN' && activityOf((plan.params as { activity?: string }).activity) === 'PAYDOWN' && !plan.blocking.length) {
    const amount = Number((plan.params as { amount?: number }).amount) || 0;
    const held = plan.legs.reduce((sum, leg) => sum + (leg.face ?? 0), 0);
    if (amount && held) out.push({ level: 'ok', text: `${shownMoney(amount)} is within the ${shownMoney(Math.abs(held))} face the books hold before it.` });
  }
  if (plan.kind === 'INTEREST_SHORTFALL' && !plan.blocking.length) {
    const action = (plan.params as { action?: string }).action;
    out.push({ level: 'ok', text: action === 'RELEASE' ? 'The release is within the reserve each basis holds.' : 'The amount is within the interest receivable each accruing basis carries.' });
  }
  if (plan.kind === 'NON_ACCRUAL' && !plan.blocking.length) {
    out.push({ level: 'ok', text: `The flag is dated ${day}: As Of before it reads the position accruing, and the next run re-works every day from ${day}.` });
  }
  const order: Record<CheckLevel, number> = { stop: 0, warn: 1, ok: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

/** The books a plan touches that the reader may not book on, by name: booking needs the right to manage every one. */
export function booksNotManaged(plan: Pick<WorkflowPlan, 'bookIds' | 'legs'>, view: Pick<WorkflowsView, 'books'>): string[] {
  const books = new Map(view.books.map((book) => [book.bookId, book]));
  const named = new Map(plan.legs.filter((leg) => leg.bookId).map((leg) => [leg.bookId as string, leg.bookName]));
  return plan.bookIds.filter((id) => !books.get(id)?.canManage).map((id) => books.get(id)?.bookName || named.get(id) || id);
}

/** What this will book: the right-hand summary of a checked plan. */
export function summaryOf(plan: WorkflowPlan, view: WorkflowsView) {
  const bases = [...new Set(plan.effects.map((effect) => effect.basis))];
  const sumOn = (basis: string, pick: (effect: WorkflowPlan['effects'][number]) => number) => money(plan.effects.filter((effect) => effect.basis === basis).reduce((total, effect) => total + pick(effect), 0));
  const activity = plan.kind === 'GLOBAL_PAYDOWN' ? activityOf((plan.params as { activity?: string }).activity) : null;
  const cash = money(plan.flows.reduce((total, flow) => total + flow.amount, 0));
  const funded = plan.kind === 'NEW_LOAN' ? plan.flows.find((flow) => flow.type === 'PURCHASE') || null : null;
  const loanIn = (types: string[]) => money(plan.flows.filter((flow) => types.includes(flow.type)).reduce((total, flow) => total + flow.amount, 0));
  const firstLock = view.locks.filter((row) => plan.bookIds.includes(row.bookId)).map((row) => row.lockedThrough).filter(Boolean).sort().pop() || null;
  return {
    effectiveDate: plan.effectiveDate,
    booksTouched: plan.bookIds.length,
    activity: activity ? { code: activity, label: GLOBAL_ACTIVITY_LABELS[activity] } : null,
    cashIn: activity && activity !== 'DRAW' ? cash : null,
    cashOut: activity === 'DRAW' ? cash : null,
    loan: funded ? {
      face: funded.face ?? 0,
      paid: funded.amount,
      oid: money((funded.face ?? 0) - funded.amount),
      fees: loanIn(['ORIGINATION_FEE', 'CLOSING_FEE', 'ARRANGEMENT_FEE', 'UNDERWRITING_FEE', 'UPFRONT_FEE']),
      interestReceived: loanIn(['INTEREST']),
      pikCapitalized: loanIn(['PIK']),
      paidDown: loanIn(['PREPAYMENT', 'PAYDOWN']),
      faceNow: money((funded.face ?? 0) + loanIn(['PIK']) - loanIn(['PREPAYMENT', 'PAYDOWN'])),
    } : null,
    contractsRolled: plan.kind === 'CONTRACT_ROLL' ? plan.contracts.length : null,
    incomeByBasis: plan.kind === 'INTEREST_SHORTFALL' || plan.kind === 'NON_ACCRUAL' ? bases.map((basis) => ({ basis, income: sumOn(basis, (effect) => effect.income ?? 0), accruedInterest: sumOn(basis, (effect) => effect.accruedInterest) })) : null,
    cashFlows: plan.flows.length,
    newRecords: plan.positions.length + plan.securities.length,
    contracts: plan.contracts.length,
    valuesChanged: plan.changes.length,
    // A new loan's paydown gain is the run's to work out (it depends on the amortization to its day): none is shown.
    gainByBasis: plan.kind === 'NEW_LOAN' ? [] : bases.map((basis) => ({ basis, gain: sumOn(basis, (effect) => effect.gain) })),
    accruedCarried: plan.kind === 'CROSS_TRANSFER' || plan.kind === 'RESTRUCTURING' ? sumOn(bases[0] || '', (effect) => Math.max(0, effect.accruedInterest)) : null,
    approver: approvalOn(view) ? 'A second person: ask for approval' : 'Not needed: maker-checker is off',
    rollback: firstLock && firstLock >= plan.effectiveDate ? `Closed: ${plan.effectiveDate} is locked` : `Open until ${plan.effectiveDate} locks`,
  };
}

/** Impact by basis: each effect's total on each basis, and where the bases differ, by how much. */
export function impactOf(plan: WorkflowPlan) {
  const preview = previewOf(plan);
  const keys = ['face', 'cost', 'amortization', 'unrealized', 'accruedInterest', 'proceeds', 'gain', 'income'] as const;
  const labels: Record<(typeof keys)[number], string> = { face: 'Face', cost: 'Cost', amortization: 'Amortization', unrealized: 'Unrealized', accruedInterest: 'Accrued interest', proceeds: 'Proceeds', gain: 'Realized gain', income: 'Interest income' };
  return keys.map((key) => {
    const byBasis = Object.fromEntries(preview.totals.map((row) => [row.basis, row[key]]));
    const values = preview.totals.map((row) => row[key]);
    const differ = values.length > 1 && values.some((value) => Math.abs(value - values[0]) > 0.005);
    const sorted = [...preview.totals].sort((a, b) => a[key] - b[key]);
    return {
      key, label: labels[key], byBasis,
      why: differ ? `${sorted[sorted.length - 1].basis} is ${shownMoney(money(sorted[sorted.length - 1][key] - sorted[0][key]))} more than ${sorted[0].basis}: each basis carries its own ${labels[key].toLowerCase()}.` : null,
    };
  }).filter((row) => Object.values(row.byBasis).some((value) => Math.abs(Number(value)) > 0.005));
}

const minutesBetween = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

/** The rollback rules History lists, each as the engine holds it now. */
export const ROLLBACK_RULES: Array<{ level: CheckLevel; text: string }> = [
  { level: 'ok', text: 'Every booking can be rolled back until its effective day is locked in a book it touches.' },
  { level: 'ok', text: 'A rollback needs a reason; it is kept with who rolled it back and when.' },
  { level: 'warn', text: 'Proposed: rolling back a booking someone else approved needs a second approver too. Not built: a rollback is still one person\'s, with a reason.' },
  { level: 'ok', text: 'A rolled back booking can be reopened as a draft with its inputs (bookings made before inputs were kept cannot).' },
];

/** History: every booking, its tiles, and what each rollback reversed. */
export function historyOf(view: WorkflowsView) {
  const booked = view.batches.filter((batch) => !isOpenBatch(batch));
  const rows = booked.map(batchRow);
  const rolled = booked.filter((batch) => batch.status === 'ROLLED_BACK' && batch.rolledBackAt);
  const times = rolled.map((batch) => minutesBetween(batch.bookedAt || batch.createdAt, batch.rolledBackAt as string));
  const lockedOver = booked.filter((batch) => view.locks.some((row) => batch.bookIds.includes(row.bookId) && row.lockedThrough && row.lockedThrough >= batch.effectiveDate));
  const days = [...new Set(booked.map((batch) => (batch.bookedAt || batch.createdAt).slice(0, 10)))].sort();
  const workflowBookings = booked.filter((batch) => batch.kind !== 'TRANSACTION_ROLLBACK');
  return {
    tiles: {
      bookings: { count: booked.length, firstDay: days[0] || null, lastDay: days[days.length - 1] || null },
      standing: { count: rows.filter((row) => row.status !== 'Rolled back' && row.kind !== WORKFLOW_LABELS.TRANSACTION_ROLLBACK).length },
      rolledBack: { count: rows.filter((row) => row.status === 'Rolled back' || row.kind === WORKFLOW_LABELS.TRANSACTION_ROLLBACK).length },
      medianMinutesToRollback: { minutes: median(times), min: times.length ? Math.min(...times) : null, max: times.length ? Math.max(...times) : null },
      approvedBySecondPerson: {
        count: workflowBookings.filter((batch) => batch.approvedBy && batch.approvedBy !== batch.createdBy).length,
        of: workflowBookings.length,
        on: approvalOn(view),
        note: 'Workflow bookings approved by someone other than their maker, of every workflow booking. A transaction rolled back on its own is not counted.',
      },
      lockedDaysTouched: { count: lockedOver.length },
    },
    bookings: view.batches.map(batchRow).map((row) => ({ ...row, lockedOver: lockedOver.some((batch) => batch.id === row.id) })),
    rules: ROLLBACK_RULES,
  };
}

function setupData(view: WorkflowsView, kind: WorkflowKind): TabData {
  switch (kind) {
    case 'NEW_LOAN':
      return { date: view.date, funds: view.books.map((book) => ({ fund: book.bookName, bases: book.bases, lockedThrough: book.lockedThrough })) };
    case 'GLOBAL_PAYDOWN':
      return { date: view.date, activities: Object.values(GLOBAL_ACTIVITY_LABELS), facilities: view.facilities };
    case 'RESTRUCTURING':
      return { date: view.date, facilities: view.facilities };
    case 'CONTRACT_ROLL':
      return { date: view.date, window: view.window, upForRoll: view.rolls };
    case 'INTEREST_SHORTFALL':
    case 'NON_ACCRUAL':
      return {
        date: view.date,
        funds: view.books.map((book) => ({ fund: book.bookName, bases: book.bases, lockedThrough: book.lockedThrough })),
        paymentsOwed: view.inbox.attention.filter((row: InboxSignal) => row.signal === 'INTEREST_SHORT' || row.signal === 'INTEREST_UNPAID')
          .map((row) => ({ position: row.subject, status: row.label, why: row.why, due: row.due, owed: row.amount, next: row.next.label })),
      };
    case 'CROSS_TRANSFER':
      return { date: view.date, funds: view.books, positionsToReview: view.inbox.attention.filter((row: InboxSignal) => row.signal === 'NEGATIVE_ACCRUAL').map((row) => ({ position: row.subject, why: row.why })) };
    default:
      return null;
  }
}

/** One workflow's story: its steps' data, the plan checked on screen if any (read_surface has none). */
function workflowData(view: WorkflowsView, kind: WorkflowKind, plan: WorkflowPlan | null): TabData {
  const checked = plan && plan.kind === kind ? plan : null;
  return {
    setup: setupData(view, kind),
    check: checked
      ? { ...previewOf(checked), impactByBasis: impactOf(checked), whatThisWillBook: summaryOf(checked, view), checks: checksOf(checked, view) }
      : { planned: false, note: 'Nothing is checked yet: fill in Set up and choose Check.' },
    approve: {
      makerChecker: approvalOn(view),
      approvers: view.approvers.map((row) => row.name),
      awaitingApproval: view.batches.filter((batch) => batch.kind === kind && batch.status === 'AWAITING_APPROVAL').map(batchRow),
      yourDrafts: view.batches.filter((batch) => batch.kind === kind && batch.status === 'DRAFT' && batch.isMine).map(batchRow),
    },
    booked: { bookings: ofKind(view.batches, kind) },
  };
}

/**
 * Every Workflows tab, built from the one view: Inbox, each workflow and History. view null: every tab with
 * data null while it loads. plan: the plan checked on screen, which feeds its workflow's Check step.
 */
export function workflowTabs(view: WorkflowsView | null, plan: WorkflowPlan | null = null): Record<string, WorkflowTab> {
  const out: Record<string, WorkflowTab> = {};
  for (const item of WORKFLOW_ITEMS) {
    const key = tabKeyOf(item);
    if (item === 'INBOX') out[key] = { label: WORKFLOW_ITEM_LABELS[item], ...INBOX_INFO, data: view ? view.inbox : null };
    else if (item === 'BATCHES') out[key] = { label: WORKFLOW_ITEM_LABELS[item], ...HISTORY_INFO, data: view ? historyOf(view) : null };
    else {
      out[key] = {
        label: WORKFLOW_ITEM_LABELS[item],
        purpose: `${WHAT[item].purpose} ${WORKFLOW_STEPS.map((step) => WORKFLOW_STEP_INFO[step].purpose).join(' ')}`,
        howToRead: `${WHAT[item].howToRead} ${WORKFLOW_STEPS.map((step) => WORKFLOW_STEP_INFO[step].howToRead).join(' ')}`,
        data: view ? workflowData(view, item, plan) : null,
      };
    }
  }
  return out;
}
export type WorkflowTabs = ReturnType<typeof workflowTabs>;

/** A tab's key as published: inbox, globalPaydown, contractRoll, crossTransfer, restructuring, history. */
export function tabKeyOf(item: WorkflowItem): string {
  if (item === 'BATCHES') return 'history';
  return item.toLowerCase().split('_').map((part, index) => (index ? part[0].toUpperCase() + part.slice(1) : part)).join('');
}

/** read_surface for the Workflows item: every tab from the one builder, read on the As Of day. */
export const allWorkflowTabs = (view: WorkflowsView | null) => workflowTabs(view);

/** Every tab read_surface can give for the Workflows item, for the tool's description. */
export const ALL_WORKFLOW_TAB_INFO = Object.fromEntries(Object.entries(allWorkflowTabs(null)).map(([key, tab]) => [key, { label: tab.label, purpose: tab.purpose, howToRead: tab.howToRead }]));

