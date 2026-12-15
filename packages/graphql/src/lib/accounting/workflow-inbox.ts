/**
 * The Workflows Inbox: what needs doing before a workflow is booked, and what has been booked. Pure: the
 * store reads the books, contracts, receivables and bookings and this works the Inbox out from them, so
 * the page and read_surface say the same thing (docs/SURFACE_TABS.md).
 *
 * Signals, each with the step that clears it:
 * - Roll due: a floating contract ends within 30 days (or has ended) with no contract after it. Start contract roll.
 * - Negative accrual: a position's interest receivable is below nil at the As Of day: a payment landed before
 *   its accrual. Review accruals on the position.
 * - Overlapping terms: two live contracts in one currency on a facility cover the same days. Fix terms.
 * - Flags: the books' last run flagged items. Close the book once they are cleared.
 * - Interest short or unpaid: a payment date has passed and the cash that came in is less than the interest
 *   accrued for it (the run's true-ups). Write it off or reserve it; once unpaid NON_ACCRUAL_DAYS past its
 *   date, consider putting the position on non-accrual.
 */
import { money } from './money';
import { COVERAGE_LABELS, type AccountingBookSummary } from './tabs';
import type { WorkflowBatch } from './workflow-store';
import type { ContractOnFile, RollCandidate, WorkflowKind } from './workflows';

/** Days ahead a roll counts as due. */
export const DUE_DAYS = 30;

/** Contract kinds that never set a period's rate, so they cannot overlap one (cashflow-engine/terms.ts). */
const NOT_RATE_KINDS = new Set(['UNFUNDED', 'LETTER_OF_CREDIT', 'ADJUSTMENT', 'DELAYED_DRAW']);

export interface Receivable {
  bookId: string;
  bookName: string;
  positionId: string;
  securityId: string;
  securityName: string;
  basis: string;
  interestReceivable: number;
}

/** Days past its pay date an unpaid payment is before the Inbox suggests non-accrual. */
export const NON_ACCRUAL_DAYS = 90;

/** A payment whose day has passed with less cash than was accrued for it, from the books' last run. */
export interface PaymentDue {
  bookId: string;
  bookName: string;
  positionId: string;
  positionName: string;
  securityName: string;
  basis: string;
  payDate: string;
  accrued: number;
  received: number;
  /** Accrued less received, written off and reversed: what is still owed. Positive. */
  owed: number;
  status: 'SHORT' | 'UNPAID';
  /** The position is on non-accrual on the date. */
  onNonAccrual?: boolean;
}

export interface InboxInput {
  date: string;
  books: readonly AccountingBookSummary[];
  /** Each facility's holders, to count facilities per book. */
  facilities: ReadonlyArray<{ securityId: string; holders: ReadonlyArray<{ bookId: string }> }>;
  contracts: readonly ContractOnFile[];
  /** Roll candidates ending from 45 days back to DUE_DAYS ahead of the date. */
  rolls: readonly RollCandidate[];
  receivables: readonly Receivable[];
  /** Payments short or unpaid on the date. */
  paymentsDue?: readonly PaymentDue[];
  batches: readonly WorkflowBatch[];
  /** Maker-checker is on in the client: a workflow books only once a second person approves it. */
  approvalRequired?: boolean;
}

/** Where a next step goes. The page turns it into a link; read_surface names it. */
export type InboxTarget =
  | { kind: 'workflow'; workflow: WorkflowKind; contractId?: string; batchId?: string; bookId?: string; positionId?: string; amount?: number }
  | { kind: 'position'; bookId: string; positionId: string; tab: 'accruals' }
  | { kind: 'facility'; securityId: string; tab: 'terms' }
  | { kind: 'book'; bookId: string; tab: 'close' };

export type SignalKind = 'ROLL_DUE' | 'ROLL_OVERDUE' | 'NEGATIVE_ACCRUAL' | 'INTEREST_SHORT' | 'INTEREST_UNPAID' | 'OVERLAPPING_TERMS' | 'FLAGS' | 'AWAITING_APPROVAL' | 'SENT_BACK';
export const SIGNAL_LABELS: Record<SignalKind, string> = {
  ROLL_DUE: 'Roll due',
  ROLL_OVERDUE: 'Roll overdue',
  NEGATIVE_ACCRUAL: 'Negative accrual',
  INTEREST_SHORT: 'Interest short',
  INTEREST_UNPAID: 'Interest unpaid',
  OVERLAPPING_TERMS: 'Overlapping terms',
  FLAGS: 'Flags',
  AWAITING_APPROVAL: 'Awaiting your approval',
  SENT_BACK: 'Sent back',
};

/** A draft or a booking awaiting approval: kept, not booked. */
export const isOpenBatch = (batch: Pick<WorkflowBatch, 'status'>) => batch.status === 'DRAFT' || batch.status === 'AWAITING_APPROVAL';

export interface InboxSignal {
  key: string;
  signal: SignalKind;
  label: string;
  /** What it is on: a contract, a position in a book, a facility, or the books flagged. */
  subject: string;
  why: string;
  /** When it must be dealt with: a day, or the step it must come before. */
  due: string;
  dueDate: string | null;
  daysLeft: number | null;
  next: { label: string; target: InboxTarget };
  /** The figure behind the signal, when there is one. */
  amount: number | null;
}

const dayMs = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs);
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
const attr = (contract: ContractOnFile, code: string) => String(contract.attributes[code] ?? '').trim();
const day = (contract: ContractOnFile, code: string) => attr(contract, code).slice(0, 10) || null;
const shortMoney = (value: number) => {
  const abs = Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return value < 0 ? `(${abs})` : abs;
};

/**
 * Pairs of live contracts in one currency on one facility whose days overlap: the later starts before the
 * earlier's stated end. A contract with no end is left out: the engine reads the next one from its start.
 */
export function overlappingTerms(contracts: readonly ContractOnFile[]) {
  const live = contracts.filter((contract) => attr(contract, 'CONTRACT_STATUS').toUpperCase() !== 'CANCELLED'
    && !NOT_RATE_KINDS.has(attr(contract, 'CONTRACT_KIND').toUpperCase()) && day(contract, 'CONTRACT_EFFECTIVE_DATE'));
  const groups = new Map<string, ContractOnFile[]>();
  for (const contract of live) {
    const key = `${contract.securityId}|${attr(contract, 'CONTRACT_CURRENCY').toUpperCase()}`;
    groups.set(key, [...(groups.get(key) || []), contract]);
  }
  const out: Array<{ securityId: string; securityName: string; bookIds: string[]; first: ContractOnFile; second: ContractOnFile; from: string; to: string; days: number }> = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => (day(a, 'CONTRACT_EFFECTIVE_DATE') || '').localeCompare(day(b, 'CONTRACT_EFFECTIVE_DATE') || ''));
    for (let i = 0; i < sorted.length; i += 1) {
      const end = day(sorted[i], 'CONTRACT_END_DATE');
      if (!end) continue;
      for (let j = i + 1; j < sorted.length; j += 1) {
        const start = day(sorted[j], 'CONTRACT_EFFECTIVE_DATE') as string;
        if (start >= end) break;
        const otherEnd = day(sorted[j], 'CONTRACT_END_DATE');
        const to = otherEnd && otherEnd < end ? otherEnd : end;
        out.push({ securityId: sorted[i].securityId, securityName: sorted[i].securityName, bookIds: sorted[i].bookIds, first: sorted[i], second: sorted[j], from: start, to, days: daysBetween(start, to) });
      }
    }
  }
  return out;
}

/** What a workflow is for, as the Start a workflow cards say it. */
export const WORKFLOW_CARDS: Record<WorkflowKind, { label: string; purpose: string; useWhen: string }> = {
  NEW_LOAN: { label: 'New loan', purpose: 'Book a loan made or bought, with its terms, price, fees and what has happened since.', useWhen: 'A fund funds a new loan, or one made earlier has to be brought onto the books.' },
  GLOBAL_PAYDOWN: { label: 'Global activity', purpose: 'Post an interest payment, a principal draw, a principal payment or a fee across every book that holds a facility, pro rata.', useWhen: 'The agent notice shows a payment, a draw or a fee on the whole facility.' },
  CONTRACT_ROLL: { label: 'Contract roll', purpose: 'Reset floating contracts at period end with a new fixing.', useWhen: 'A SOFR or base-rate period is ending.' },
  CROSS_TRANSFER: { label: 'Cross transfer', purpose: 'Move face between funds at carrying value, with accrued interest.', useWhen: 'Rebalancing a holding between two of the funds.' },
  RESTRUCTURING: { label: 'Restructuring', purpose: 'Split or replace a note with new tranches, carrying cost and accrued.', useWhen: 'An amendment exchanges the note for new paper.' },
  INTEREST_SHORTFALL: { label: 'Write off interest', purpose: 'Write off, reserve or release interest accrued and not paid, against interest income.', useWhen: 'A payment came in short or late and the rest will not be collected, or may not be.' },
  NON_ACCRUAL: { label: 'Non-accrual', purpose: 'Put a position on non-accrual from a day, or take it off: accrual stops and unpaid accrued interest is reversed.', useWhen: 'Collection of interest is doubtful, such as a payment unpaid for 90 days or a default.' },
};
const KINDS = Object.keys(WORKFLOW_CARDS) as WorkflowKind[];

const STATUS_WORDS: Record<WorkflowBatch['status'], string> = {
  DRAFT: 'draft', AWAITING_APPROVAL: 'awaiting approval', DISCARDED: 'discarded', BOOKING: 'booking', BOOKED: 'booked', FAILED: 'failed part way', ROLLED_BACK: 'rolled back',
};

/** The Inbox, worked out from what is on file on the date. */
export function workflowInbox(input: InboxInput) {
  const { date } = input;
  const dueBy = addDays(date, DUE_DAYS);
  const bookName = new Map(input.books.map((book) => [book.bookId, book.bookName]));

  // Roll due, and roll overdue: a contract that has ended with nothing after it accrues on the curve.
  const rolls = input.rolls.filter((roll) => roll.endDate <= dueBy);
  const rollSignals: InboxSignal[] = rolls.map((roll) => {
    const days = daysBetween(date, roll.endDate);
    const overdue = days < 0;
    const contract = roll.label || roll.contractName;
    return {
      key: `roll:${roll.contractId}`,
      signal: overdue ? 'ROLL_OVERDUE' : 'ROLL_DUE',
      label: SIGNAL_LABELS[overdue ? 'ROLL_OVERDUE' : 'ROLL_DUE'],
      subject: `${roll.securityName} · ${contract}`,
      why: overdue
        ? `The period ended ${roll.endDate} with no contract after it; the books roll it on the same terms and read the curve.`
        : 'Period ends; no fixing for the next period yet.',
      due: overdue ? `${roll.endDate} · ${-days} days ago` : `${roll.endDate} · ${days} ${days === 1 ? 'day' : 'days'}`,
      dueDate: roll.endDate,
      daysLeft: days,
      next: { label: 'Start contract roll', target: { kind: 'workflow', workflow: 'CONTRACT_ROLL', contractId: roll.contractId } },
      amount: null,
    };
  });

  // Negative accrual: one row per position, on the first basis that shows it.
  const seen = new Set<string>();
  const accrualSignals: InboxSignal[] = [];
  for (const row of [...input.receivables].sort((a, b) => a.interestReceivable - b.interestReceivable)) {
    if (money(row.interestReceivable) >= 0) continue;
    const key = `${row.bookId}|${row.positionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    accrualSignals.push({
      key: `accrual:${key}`,
      signal: 'NEGATIVE_ACCRUAL',
      label: SIGNAL_LABELS.NEGATIVE_ACCRUAL,
      subject: `${row.securityName} · ${row.bookName}`,
      why: `Accrued interest is ${shortMoney(row.interestReceivable)} on ${row.basis}: a payment landed before its accrual.`,
      due: 'Before any transfer',
      dueDate: null,
      daysLeft: null,
      next: { label: 'Review accruals', target: { kind: 'position', bookId: row.bookId, positionId: row.positionId, tab: 'accruals' } },
      amount: money(row.interestReceivable),
    });
  }

  // Interest short or unpaid: one row per position, its oldest payment still owed, on the first basis that shows it.
  const owedBy = new Map<string, PaymentDue[]>();
  for (const row of input.paymentsDue || []) {
    if (row.payDate > date || money(row.owed) <= 0) continue;
    const key = `${row.bookId}|${row.positionId}`;
    const list = owedBy.get(key) || [];
    if (!list.length || list[0].basis === row.basis) list.push(row);
    owedBy.set(key, list);
  }
  const paymentSignals: InboxSignal[] = [...owedBy.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.payDate.localeCompare(b.payDate));
    const first = sorted[0];
    const owed = money(sorted.reduce((sum, row) => sum + row.owed, 0));
    const late = daysBetween(first.payDate, date);
    const unpaid = sorted.some((row) => row.status === 'UNPAID');
    const signal: SignalKind = unpaid ? 'INTEREST_UNPAID' : 'INTEREST_SHORT';
    const suggestNonAccrual = unpaid && late >= NON_ACCRUAL_DAYS && !first.onNonAccrual;
    const more = sorted.length > 1 ? ` and ${sorted.length - 1} later ${sorted.length === 2 ? 'payment' : 'payments'}` : '';
    return {
      key: `payment:${key}`,
      signal,
      label: SIGNAL_LABELS[signal],
      subject: `${first.securityName} · ${first.bookName}`,
      why: first.status === 'UNPAID'
        ? `Nothing came in for the ${first.payDate} payment of ${shortMoney(first.accrued)}${more} on ${first.basis}; ${shortMoney(owed)} accrued is still owed.`
        : `${shortMoney(first.received)} came in for the ${first.payDate} payment of ${shortMoney(first.accrued)}${more} on ${first.basis}; ${shortMoney(owed)} is still owed.`,
      due: `${first.payDate} · ${late} ${late === 1 ? 'day' : 'days'} late`,
      dueDate: first.payDate,
      daysLeft: -late,
      next: (suggestNonAccrual
        ? { label: 'Consider non-accrual', target: { kind: 'workflow', workflow: 'NON_ACCRUAL', bookId: first.bookId, positionId: first.positionId } }
        : { label: 'Write off or reserve', target: { kind: 'workflow', workflow: 'INTEREST_SHORTFALL', bookId: first.bookId, positionId: first.positionId, amount: owed } }) as InboxSignal['next'],
      amount: owed,
    };
  }).sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || ''));

  // Overlapping terms: one row per facility, naming the first pair.
  const overlaps = overlappingTerms(input.contracts);
  const byFacility = new Map<string, typeof overlaps>();
  for (const pair of overlaps) byFacility.set(pair.securityId, [...(byFacility.get(pair.securityId) || []), pair]);
  const overlapSignals: InboxSignal[] = [...byFacility.values()].map((pairs) => {
    const [pair] = pairs;
    const name = (contract: ContractOnFile) => attr(contract, 'CONTRACT_LABEL') || contract.name;
    const holders = pair.bookIds.map((id) => bookName.get(id)).filter(Boolean);
    return {
      key: `overlap:${pair.securityId}`,
      signal: 'OVERLAPPING_TERMS',
      label: SIGNAL_LABELS.OVERLAPPING_TERMS,
      subject: `${pair.securityName}${holders.length ? ` · ${holders.join(', ')}` : ''}`,
      why: `${name(pair.first)} and ${name(pair.second)} both cover ${pair.from} to ${pair.to} (${pair.days} days)${pairs.length > 1 ? `, and ${pairs.length - 1} more ${pairs.length === 2 ? 'pair' : 'pairs'}` : ''}; any paydown or restructure inherits it.`,
      due: 'Before restructuring',
      dueDate: null,
      daysLeft: null,
      next: { label: 'Fix terms', target: { kind: 'facility', securityId: pair.securityId, tab: 'terms' } },
      amount: null,
    };
  });

  // Flags: each book's last run on its engine bases, added up. One row, each book named with its count.
  const flagged = new Map<string, number>();
  for (const book of input.books) {
    if (book.mode === 'REPORTING_ONLY') continue;
    const count = book.lastRun?.flags ?? 0;
    if (count > 0) flagged.set(book.bookId, (flagged.get(book.bookId) || 0) + count);
  }
  const flagSignals: InboxSignal[] = flagged.size ? [{
    key: 'flags',
    signal: 'FLAGS',
    label: SIGNAL_LABELS.FLAGS,
    subject: [...flagged.entries()].sort((a, b) => b[1] - a[1]).map(([id, count]) => `${bookName.get(id) || id} · ${count}`).join(' · '),
    why: 'The last run flagged items, such as face assumed at par on opening balances and purchases, or a position with no rate.',
    due: 'Before locking',
    dueDate: null,
    daysLeft: null,
    next: { label: 'Close', target: { kind: 'book', bookId: [...flagged.entries()].sort((a, b) => b[1] - a[1])[0][0], tab: 'close' } },
    amount: null,
  }] : [];

  // Drafts and bookings awaiting approval: a booking asked of the caller (or of anyone, the caller being able
  // to approve it), and the caller's own drafts an approver sent back.
  const open = input.batches.filter(isOpenBatch);
  const booked = input.batches.filter((batch) => !isOpenBatch(batch) && batch.status !== 'DISCARDED');
  const approvalSignals: InboxSignal[] = open.filter((batch) => batch.canApprove).map((batch) => ({
    key: `approve|${batch.id}`,
    signal: 'AWAITING_APPROVAL',
    label: SIGNAL_LABELS.AWAITING_APPROVAL,
    subject: batch.title,
    why: `${batch.createdByName || 'Someone'} asked ${batch.approverName ? 'you' : 'anyone who can approve'}${batch.requestedAt ? ` on ${batch.requestedAt.slice(0, 10)}` : ''}${batch.decisionNote ? `: ${batch.decisionNote}` : '.'}`,
    due: `Takes effect ${batch.effectiveDate}`,
    dueDate: null,
    daysLeft: null,
    next: { label: 'Review', target: { kind: 'workflow', workflow: batch.kind as WorkflowKind, batchId: batch.id } },
    amount: null,
  }));
  const sentBackSignals: InboxSignal[] = open.filter((batch) => batch.status === 'DRAFT' && batch.isMine && batch.decisionNote && batch.requestedAt).map((batch) => ({
    key: `sentBack|${batch.id}`,
    signal: 'SENT_BACK',
    label: SIGNAL_LABELS.SENT_BACK,
    subject: batch.title,
    why: `${batch.decidedByName || 'The approver'} sent it back: ${batch.decisionNote}`,
    due: 'Before it can be asked again',
    dueDate: null,
    daysLeft: null,
    next: { label: 'Open draft', target: { kind: 'workflow', workflow: batch.kind as WorkflowKind, batchId: batch.id } },
    amount: null,
  }));

  const attention = [...approvalSignals, ...sentBackSignals, ...rollSignals, ...paymentSignals, ...accrualSignals, ...overlapSignals, ...flagSignals];
  const standing = booked.filter((batch) => (batch.status === 'BOOKED' || batch.status === 'FAILED') && batch.kind !== 'TRANSACTION_ROLLBACK');
  const rolledBack = booked.filter((batch) => batch.status === 'ROLLED_BACK' || batch.kind === 'TRANSACTION_ROLLBACK');
  const rolledBackDays = [...new Set(rolledBack.map((batch) => (batch.rolledBackAt || batch.createdAt).slice(0, 10)))].sort();
  const firstDue = rolls[0] || null;

  // Books in scope: one row per book, its engine bases taken together.
  const facilitiesOf = new Map<string, number>();
  for (const facility of input.facilities) for (const id of new Set(facility.holders.map((holder) => holder.bookId))) facilitiesOf.set(id, (facilitiesOf.get(id) || 0) + 1);
  const bookRows = new Map<string, { bookId: string; book: string; coverage: string; bases: string[]; lockedThrough: string | null; flags: number; facilities: number }>();
  for (const book of input.books) {
    if (book.mode === 'REPORTING_ONLY') continue;
    const row = bookRows.get(book.bookId) || { bookId: book.bookId, book: book.bookName, coverage: COVERAGE_LABELS[book.mode], bases: [], lockedThrough: book.lockedThrough, flags: 0, facilities: facilitiesOf.get(book.bookId) || 0 };
    row.bases.push(book.basis);
    row.flags += book.lastRun?.flags ?? 0;
    // The book is locked through the earliest day locked on all its bases.
    if (!book.lockedThrough || (row.lockedThrough && book.lockedThrough < row.lockedThrough)) row.lockedThrough = book.lockedThrough;
    if (book.mode === 'BOOK_OF_RECORD') row.coverage = COVERAGE_LABELS.BOOK_OF_RECORD;
    bookRows.set(book.bookId, row);
  }

  const last = (kind: WorkflowKind) => booked.filter((batch) => batch.kind === kind).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
  const recent = [...booked].sort((a, b) => (b.rolledBackAt || b.bookedAt || b.createdAt).localeCompare(a.rolledBackAt || a.bookedAt || a.createdAt)).slice(0, 6);

  return {
    date,
    dueBy,
    tiles: {
      dueIn30Days: { count: rolls.length, first: firstDue ? { facility: firstDue.securityName, contract: firstDue.label || firstDue.contractName, endDate: firstDue.endDate } : null },
      needsReview: { count: accrualSignals.length + overlapSignals.length + flagSignals.length },
      paymentsOwed: { count: paymentSignals.length, amount: money(paymentSignals.reduce((sum, row) => sum + (row.amount || 0), 0)), unpaid: paymentSignals.filter((row) => row.signal === 'INTEREST_UNPAID').length },
      drafts: { count: open.filter((batch) => batch.status === 'DRAFT' && batch.isMine).length, note: 'Your drafts: workflows saved with what was filled in, not booked. Only you see your drafts.' },
      awaitingApproval: {
        count: open.filter((batch) => batch.status === 'AWAITING_APPROVAL').length,
        yours: approvalSignals.length,
        on: Boolean(input.approvalRequired),
        note: input.approvalRequired
          ? 'Maker-checker is on: bookings sent for approval and not yet approved or sent back. A second person who manages every book touched approves, and it books then.'
          : 'Maker-checker is off: a workflow books from Check, though a maker can still ask a second person to approve one.',
      },
      standing: { count: standing.length },
      rolledBack: { count: rolledBack.length, days: rolledBackDays },
    },
    attention,
    starts: KINDS.map((kind) => {
      const batch = last(kind);
      return {
        kind,
        ...WORKFLOW_CARDS[kind],
        due: kind === 'CONTRACT_ROLL' && rolls.length ? { count: rolls.length, by: dueBy } : null,
        last: batch ? { title: batch.title, status: STATUS_WORDS[batch.status], day: (batch.rolledBackAt || batch.bookedAt || batch.createdAt).slice(0, 10), reason: batch.rollbackReason } : null,
      };
    }),
    books: [...bookRows.values()].sort((a, b) => a.book.localeCompare(b.book)),
    recent: recent.map((batch) => ({
      id: batch.id,
      title: batch.title,
      effectiveDate: batch.effectiveDate,
      status: batch.status === 'ROLLED_BACK' || batch.kind === 'TRANSACTION_ROLLBACK' ? 'Rolled back' : batch.status === 'FAILED' ? 'Failed part way' : batch.status === 'BOOKING' ? 'Booking' : 'Booked',
      reason: batch.rollbackReason || (batch.kind === 'TRANSACTION_ROLLBACK' ? String(batch.params?.reason || '') || null : null),
    })),
  };
}
export type WorkflowInbox = ReturnType<typeof workflowInbox>;
