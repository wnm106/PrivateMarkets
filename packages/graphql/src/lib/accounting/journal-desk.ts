/**
 * The journal desk (Accounting > Journals): every posting a person makes by hand, on every book the
 * reader sees, in one place. Pure: built from accounting_journal_desk, accounting_journal_schedules and
 * accounting_pending_postings (supabase/migrations/20270270100000_accounting_journals.sql and the two
 * after it), with names and currencies the caller reads through the shared readers. The database
 * keeps every rule; this says where each item stands and which step is open to the reader, and is the
 * one builder of the tabs the page draws and the assistant reads. See docs/JOURNALS.md.
 */
import { money } from './money';

export const JOURNAL_ITEMS = ['inbox', 'new', 'adjust', 'upload', 'recurring', 'history'] as const;
export type JournalItem = (typeof JOURNAL_ITEMS)[number];
export const JOURNAL_ITEM_LABELS: Record<JournalItem, string> = {
  inbox: 'Inbox', new: 'New journal', adjust: 'Adjust a position', upload: 'Upload', recurring: 'Recurring', history: 'History',
};
export function journalItemOf(slug: string | null | undefined): JournalItem | null {
  return slug && (JOURNAL_ITEMS as readonly string[]).includes(slug) ? (slug as JournalItem) : null;
}

export interface DeskLine { account: string; amount: number; memo?: string | null; name?: string | null; positionId?: string | null }
export interface DeskDocument { id: string; fileName: string; storagePath: string; uploadedAt?: string | null }
export interface DeskJournal {
  key: string; bookId: string; date: string; description: string; status: 'PROPOSED' | 'ACTIVE' | 'CANCELLED'; version: number;
  debits: number; currency: string; positionId: string | null; basis: string | null; reversesOn: string | null; reversalOf: string | null;
  autoReversal: boolean; adjustment: boolean; scheduleId: string | null; batch: { file?: string; row?: number; ref?: string } | null; templateKey: string | null;
  recordedAt: string; lines: DeskLine[]; documents: DeskDocument[];
  enteredBy: string | null; enteredByName: string | null; enteredAt: string | null;
  approvedByName: string | null; approvedAt: string | null; rejectedByName: string | null; rejectionNote: string | null;
  voidedByName: string | null; voidedAt: string | null; voidReason: string | null;
}
export interface DeskBook {
  bookId: string; clientId: string; canManage: boolean; canApprove: boolean; bases: string[] | null; startsOn: string | null;
  lockedThrough: string | null; positions: string[] | null;
}
export interface DeskDraft {
  id: string; bookId: string; date: string | null; description: string; lines: Array<{ account?: string; amount?: number; memo?: string; position?: string; subledger?: boolean }>;
  options: Record<string, unknown>; createdBy: string | null; createdByName: string | null; updatedAt: string; documents: DeskDocument[];
}
export interface DeskTemplate { id: string; clientId: string; bookId: string | null; name: string; description: string; lines: Array<{ account: string; amount?: number | null; memo?: string | null }>; options: Record<string, unknown>; createdByName: string | null }
export interface DeskSettings { clientId: string; approvalRequired: boolean; journalApprovalOver: number | null; canChange: boolean }
export interface JournalDeskRead {
  to: string; knowledge: string | null; me: string | null; settings: DeskSettings[]; adjustable: string[];
  books: DeskBook[]; count: number; journals: DeskJournal[]; scheduled: DeskJournal[]; drafts: DeskDraft[]; templates: DeskTemplate[];
}
export interface DeskSchedule {
  id: string; clientId: string; bookId: string; name: string; kind: 'FIXED' | 'AMORTIZE'; debitAccount: string; creditAccount: string; amount: number;
  frequency: 'MONTHLY' | 'QUARTERLY'; startsOn: string; endsOn: string | null; cap: number | null; basis: string | null; currency: string | null;
  status: 'PROPOSED' | 'ACTIVE' | 'REJECTED' | 'ENDED'; note: string | null; enteredBy: string | null; enteredByName: string | null; enteredAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; endedByName: string | null; endReason: string | null; stoppedOn: string | null;
  canManage: boolean; periods: Array<{ periodEnd: string; amount: number; booked: 'ACTIVE' | 'PROPOSED' | 'CANCELLED' | null; key: string }>;
}
export interface DeskPending {
  id: string; clientId: string; bookId: string; kind: string; summary: string; date: string | null; amount: number | null;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN'; enteredBy: string | null; enteredByName: string | null; enteredAt: string;
  decidedByName: string | null; decidedAt: string | null; note: string | null; canManage: boolean; canApprove: boolean;
}
export interface JournalDeskView {
  date: string;
  desk: JournalDeskRead | null;
  schedules: DeskSchedule[] | null;
  pending: DeskPending[] | null;
  /** Names of books and positions, read through the shared record readers. */
  names: Record<string, string>;
  /** Each book's currency (FUND_BASE_CURRENCY as of the date), USD when none. */
  currencies: Record<string, string>;
  /** The chart the books post to. */
  accounts: Array<{ code: string; name: string; type?: string; isControl?: boolean; isHeader?: boolean }>;
}

export type JournalStanding = 'WAITING' | 'BOOKED' | 'SCHEDULED' | 'VOIDED' | 'REJECTED';
export const JOURNAL_STANDING_LABELS: Record<JournalStanding, string> = {
  WAITING: 'Waiting for approval', BOOKED: 'Booked', SCHEDULED: 'Booked for a later day', VOIDED: 'Voided', REJECTED: 'Rejected',
};
export type JournalAction = 'APPROVE' | 'REJECT' | 'VOID' | 'REVERSE' | 'COPY';
export const PENDING_KIND_LABELS: Record<string, string> = {
  CAPITAL_EVENT: 'Capital event', CAPITAL_CANCEL: 'Capital event cancelled', INVESTOR_CLOSE: 'Investor close', FUND_ACCRUAL: 'Fee or carry accrual', PICKUP: 'Pickup', ADMIN_LOAD: 'Administrator file',
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cents = (value: number) => Math.round(value * 100);

/** Where a journal stands on the day read, and what the reader may do with it. */
export function journalRow(journal: DeskJournal, read: Pick<JournalDeskRead, 'me' | 'to'>, book: DeskBook | undefined, reversed: ReadonlySet<string>, names: Record<string, string>) {
  const standing: JournalStanding = journal.status === 'PROPOSED' ? 'WAITING'
    : journal.status === 'CANCELLED' ? (journal.rejectedByName ? 'REJECTED' : 'VOIDED')
      : journal.date > read.to ? 'SCHEDULED' : 'BOOKED';
  const own = Boolean(read.me) && journal.enteredBy === read.me;
  const actions: JournalAction[] = [];
  const manage = Boolean(book?.canManage);
  if (!journal.autoReversal) {
    if (manage && standing === 'WAITING') {
      if (!own && book?.canApprove) actions.push('APPROVE');
      actions.push(own ? 'VOID' : 'REJECT');
    }
    if (manage && standing === 'BOOKED') {
      actions.push('VOID');
      if (!reversed.has(journal.key)) actions.push('REVERSE');
    }
    if (manage) actions.push('COPY');
  }
  const locked = Boolean(book?.lockedThrough) && journal.date <= (book?.lockedThrough as string);
  return {
    key: journal.key,
    bookId: journal.bookId,
    book: names[journal.bookId] || 'A book',
    date: journal.date,
    description: journal.description,
    standing,
    status: JOURNAL_STANDING_LABELS[standing],
    kind: journal.adjustment ? 'Position adjustment' : journal.scheduleId ? 'Recurring' : journal.autoReversal ? 'Reversal (automatic)' : journal.reversalOf ? 'Reversal' : journal.batch?.file ? 'From a file' : 'Manual journal',
    debits: money(Number(journal.debits) || 0),
    currency: journal.currency,
    basis: journal.basis || null,
    reversesOn: journal.reversesOn,
    reversalOf: journal.reversalOf,
    file: journal.batch?.file ? `${journal.batch.file}${journal.batch.ref ? `, ${journal.batch.ref}` : ''}` : null,
    lines: (journal.lines || []).map((line) => ({
      account: line.account,
      name: line.name || line.account,
      position: line.positionId ? names[line.positionId] || 'A position' : null,
      debit: line.amount > 0 ? money(line.amount) : null,
      credit: line.amount < 0 ? money(-line.amount) : null,
      memo: line.memo || null,
    })),
    documents: (journal.documents || []).map((doc) => ({ id: doc.id, fileName: doc.fileName, storagePath: doc.storagePath })),
    enteredBy: journal.enteredByName,
    enteredAt: journal.enteredAt,
    decidedBy: journal.approvedByName || journal.rejectedByName || null,
    voidedBy: journal.voidedByName,
    note: journal.voidReason || journal.rejectionNote || null,
    onLockedDay: locked,
    own,
    actions,
  };
}
export type JournalRow = ReturnType<typeof journalRow>;

/** What is due on a schedule: ended periods not booked yet, the next period, and what is booked so far. */
export function scheduleRow(schedule: DeskSchedule, read: Pick<JournalDeskRead, 'me' | 'to'>, names: Record<string, string>, canApprove: boolean) {
  const periods = schedule.periods || [];
  const live = schedule.status === 'ACTIVE' || schedule.status === 'ENDED';
  const inForce = (day: string) => !schedule.stoppedOn || day <= schedule.stoppedOn;
  const due = live ? periods.filter((period) => period.periodEnd <= read.to && !period.booked && inForce(period.periodEnd)) : [];
  const next = periods.find((period) => period.periodEnd > read.to && inForce(period.periodEnd)) || null;
  const booked = periods.filter((period) => period.booked === 'ACTIVE');
  const own = Boolean(read.me) && schedule.enteredBy === read.me;
  const actions: Array<'APPROVE' | 'REJECT' | 'END' | 'BOOK_DUE'> = [];
  if (schedule.canManage && schedule.status === 'PROPOSED') {
    if (!own && canApprove) actions.push('APPROVE');
    if (!own) actions.push('REJECT');
  }
  if (schedule.canManage && (schedule.status === 'ACTIVE' || schedule.status === 'PROPOSED')) actions.push('END');
  if (schedule.canManage && due.length) actions.push('BOOK_DUE');
  return {
    id: schedule.id,
    bookId: schedule.bookId,
    book: names[schedule.bookId] || 'A book',
    name: schedule.name,
    kind: schedule.kind === 'AMORTIZE' ? 'Spread a prepaid amount' : 'Fixed amount each period',
    frequency: schedule.frequency === 'QUARTERLY' ? 'Quarterly' : 'Monthly',
    debit: schedule.debitAccount,
    credit: schedule.creditAccount,
    amount: money(Number(schedule.amount) || 0),
    perPeriod: periods[0] ? money(Number(periods[0].amount) || 0) : null,
    cap: schedule.cap == null ? null : money(Number(schedule.cap)),
    startsOn: schedule.startsOn,
    endsOn: schedule.endsOn,
    stoppedOn: schedule.stoppedOn,
    basis: schedule.basis,
    status: { PROPOSED: 'Waiting for approval', ACTIVE: 'In force', REJECTED: 'Rejected', ENDED: 'Ended' }[schedule.status],
    standing: schedule.status,
    bookedCount: booked.length,
    bookedTotal: money(booked.reduce((sum, period) => sum + (Number(period.amount) || 0), 0)),
    dueCount: due.length,
    dueTotal: money(due.reduce((sum, period) => sum + (Number(period.amount) || 0), 0)),
    nextPeriod: next ? { periodEnd: next.periodEnd, amount: money(Number(next.amount) || 0) } : null,
    enteredBy: schedule.enteredByName,
    decidedBy: schedule.decidedByName,
    note: schedule.endReason || schedule.decisionNote || schedule.note || null,
    own,
    actions,
  };
}
export type ScheduleRow = ReturnType<typeof scheduleRow>;

export function pendingRow(item: DeskPending, read: Pick<JournalDeskRead, 'me'>, names: Record<string, string>) {
  const own = Boolean(read.me) && item.enteredBy === read.me;
  const actions: Array<'APPROVE' | 'REJECT' | 'WITHDRAW'> = [];
  if (item.status === 'PROPOSED' && item.canManage) {
    if (own) actions.push('WITHDRAW');
    else if (item.canApprove) actions.push('APPROVE', 'REJECT');
  }
  return {
    id: item.id,
    bookId: item.bookId,
    book: names[item.bookId] || 'A book',
    kind: PENDING_KIND_LABELS[item.kind] || item.kind,
    summary: item.summary,
    date: item.date,
    amount: item.amount == null ? null : money(Number(item.amount)),
    status: { PROPOSED: 'Waiting for approval', APPROVED: 'Approved and booked', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn' }[item.status],
    standing: item.status,
    enteredBy: item.enteredByName,
    enteredAt: item.enteredAt,
    decidedBy: item.decidedByName,
    note: item.note,
    own,
    actions,
  };
}
export type PendingRow = ReturnType<typeof pendingRow>;

/** Every part of the desk the page draws, from the one read. */
export function journalDesk(view: JournalDeskView | null | undefined) {
  if (!view?.desk) return null;
  const read = view.desk;
  const names = view.names || {};
  const books = new Map((read.books || []).map((book) => [book.bookId, book]));
  const approveIn = new Map((read.books || []).map((book) => [book.clientId, book.canApprove]));
  const all = [...(read.journals || []), ...(read.scheduled || [])];
  const reversed = new Set(all.filter((journal) => journal.reversalOf && journal.status !== 'CANCELLED').map((journal) => journal.reversalOf as string));
  const seen = new Set<string>();
  const journals = all.filter((journal) => !seen.has(journal.key) && seen.add(journal.key)).map((journal) => journalRow(journal, read, books.get(journal.bookId), reversed, names));
  const schedules = (view.schedules || []).map((schedule) => scheduleRow(schedule, read, names, Boolean(approveIn.get(schedule.clientId))));
  const pending = (view.pending || []).map((item) => pendingRow(item, read, names));
  const drafts = (read.drafts || []).map((draft) => ({
    id: draft.id, bookId: draft.bookId, book: names[draft.bookId] || 'A book', date: draft.date, description: draft.description || '(no description)',
    lines: draft.lines.length, byMe: Boolean(read.me) && draft.createdBy === read.me, createdBy: draft.createdByName, updatedAt: draft.updatedAt, documents: draft.documents.length,
  }));
  const waitingForMe = journals.filter((row) => row.actions.includes('APPROVE'));
  const myWaiting = journals.filter((row) => row.standing === 'WAITING' && row.own);
  const rejectedMine = journals.filter((row) => row.standing === 'REJECTED' && row.own);
  const schedulesToApprove = schedules.filter((row) => row.actions.includes('APPROVE'));
  const schedulesDue = schedules.filter((row) => row.dueCount > 0);
  const postingsToApprove = pending.filter((row) => row.actions.includes('APPROVE'));
  const myPostings = pending.filter((row) => row.standing === 'PROPOSED' && row.own);
  const manageable = (read.books || []).filter((book) => book.canManage);
  return {
    date: view.date,
    knowledge: read.knowledge,
    books: (read.books || []).map((book) => ({
      bookId: book.bookId, name: names[book.bookId] || 'A book', clientId: book.clientId, canManage: book.canManage, canApprove: book.canApprove,
      bases: book.bases || [], startsOn: book.startsOn, lockedThrough: book.lockedThrough, currency: view.currencies[book.bookId] || 'USD',
      positions: (book.positions || []).map((id) => ({ positionId: id, name: names[id] || 'A position' })).sort((a, b) => a.name.localeCompare(b.name)),
    })).sort((a, b) => a.name.localeCompare(b.name)),
    canBook: manageable.length > 0,
    settings: (read.settings || []).map((row) => ({ clientId: row.clientId, approvalRequired: Boolean(row.approvalRequired), journalApprovalOver: row.journalApprovalOver == null ? null : Number(row.journalApprovalOver), canChange: Boolean(row.canChange) })),
    adjustable: read.adjustable || [],
    accounts: view.accounts || [],
    templates: (read.templates || []).map((template) => ({ ...template, book: template.bookId ? names[template.bookId] || 'A book' : 'Every book' })),
    journals,
    count: Number(read.count) || journals.length,
    schedules,
    pending,
    drafts,
    inbox: { waitingForMe, myWaiting, rejectedMine, drafts: drafts.filter((draft) => draft.byMe), schedulesToApprove, schedulesDue, postingsToApprove, myPostings },
  };
}
export type JournalDesk = NonNullable<ReturnType<typeof journalDesk>>;

/** Tab info, so the page and the assistant use the same words. */
export const JOURNAL_TAB_INFO: Record<JournalItem, { label: string; purpose: string; howToRead?: string }> = {
  inbox: {
    label: 'Inbox',
    purpose: 'What waits on the reader across every book: journals, schedules and fund postings to approve, their own waiting for someone else, drafts, rejections, and recurring periods due to book.',
    howToRead: 'A journal or posting waiting for approval is in no balance yet, and a book cannot be locked past its day until it is approved or rejected. The person who entered it cannot approve it. Due means a recurring period has ended and is not booked: the next run books it, or Book what is due does it now.',
  },
  new: {
    label: 'New journal',
    purpose: 'Book a journal by hand on one book: lines of debits and credits on accounts that take postings, with a memo, the basis it posts on, a reversal day, and supporting documents; start from a template or save one.',
    howToRead: 'A journal books only when debits equal credits. Control accounts (cost, amortization, unrealized, receivables, borrowings) are not offered: they move with positions (use Adjust a position for a receivable). All bases means the journal posts on every basis the book keeps; one basis keeps it off the others. Reverses on books the same lines turned round on that day, which may be after today. With maker-checker on, a journal over the client\'s amount waits for a second person.',
  },
  adjust: {
    label: 'Adjust a position',
    purpose: 'Move a position\'s balance on a receivable control account (accrued interest, fee or PIK receivable, the interest reserve) against another account, or reclass it between positions, with a reason.',
    howToRead: 'Each control-account line names its position, so the position\'s balance and the trial balance still agree. Cost, amortization and unrealized are worked out from lots and marks and cannot be adjusted here: correct the trade or the mark. An adjustment is a manual journal: it is approved, voided and reversed the same way.',
  },
  upload: {
    label: 'Upload',
    purpose: 'Book many journals from a CSV file, all or none: one row a line, grouped into journals by reference.',
    howToRead: 'Columns: ref, date, description, account, debit, credit, and optionally memo, basis and reverses_on. Rows with the same ref are one journal. Nothing books if any journal is refused; the message names the journal.',
  },
  recurring: {
    label: 'Recurring',
    purpose: 'Schedules that book the same journal each month or quarter end: a fixed accrual (audit, administration, legal) or a prepaid amount spread over its periods, with an optional cap.',
    howToRead: 'A schedule is approved once; each period then books as a manual journal on the period end, which can be voided like any journal (a voided period is not booked again). Booked is the total booked so far; Due is ended periods not booked yet. A cap stops the schedule once that much is booked.',
  },
  history: {
    label: 'History',
    purpose: 'Every journal booked by hand on every book, newest first: manual journals, reversals, adjustments, recurring periods and files, with who entered, approved, rejected or voided each, and its documents.',
    howToRead: 'Journals dated up to As Of are listed as they were recorded at Known: an earlier Known shows each journal as it stood then. Booked for a later day is a reversal waiting for its day. A journal on a locked day was booked as a prior-day adjustment in the first open day.',
  },
};

/** What each tab tells the assistant, built from the same desk the page draws. */
export function journalDeskTabs(view: JournalDeskView | null | undefined) {
  const desk = journalDesk(view);
  const strip = (row: JournalRow) => ({ ...row, documents: row.documents.map((doc) => doc.fileName), actions: undefined, own: undefined });
  const tab = (key: JournalItem, data: Record<string, unknown> | null): { label: string; purpose: string; howToRead?: string; data: Record<string, unknown> | null } => ({ ...JOURNAL_TAB_INFO[key], data: desk ? data : null });
  if (!desk) return Object.fromEntries(JOURNAL_ITEMS.map((key) => [key, tab(key, null)])) as Record<JournalItem, ReturnType<typeof tab>>;
  const inbox = desk.inbox;
  return {
    inbox: tab('inbox', {
      counts: {
        journalsToApprove: inbox.waitingForMe.length, myJournalsWaiting: inbox.myWaiting.length, schedulesToApprove: inbox.schedulesToApprove.length,
        postingsToApprove: inbox.postingsToApprove.length, myPostingsWaiting: inbox.myPostings.length, schedulesDue: inbox.schedulesDue.length, drafts: inbox.drafts.length, rejected: inbox.rejectedMine.length,
      },
      journalsToApprove: inbox.waitingForMe.slice(0, 40).map(strip),
      myJournalsWaiting: inbox.myWaiting.slice(0, 20).map(strip),
      postingsToApprove: inbox.postingsToApprove.slice(0, 40).map((row) => ({ ...row, actions: undefined, own: undefined })),
      schedulesToApprove: inbox.schedulesToApprove.map((row) => ({ ...row, actions: undefined, own: undefined })),
      schedulesDue: inbox.schedulesDue.map((row) => ({ book: row.book, name: row.name, dueCount: row.dueCount, dueTotal: row.dueTotal })),
      drafts: inbox.drafts.slice(0, 20),
      rejected: inbox.rejectedMine.slice(0, 20).map(strip),
    }),
    new: tab('new', {
      books: desk.books.filter((book) => book.canManage).map((book) => ({ name: book.name, bases: book.bases, currency: book.currency, startsOn: book.startsOn, lockedThrough: book.lockedThrough })),
      approval: desk.settings,
      templates: desk.templates.map((template) => ({ name: template.name, book: template.book, accounts: template.lines.map((line) => line.account) })),
    }),
    adjust: tab('adjust', {
      adjustableAccounts: desk.adjustable.map((code) => ({ code, name: desk.accounts.find((account) => account.code === code)?.name || code })),
      books: desk.books.filter((book) => book.canManage).map((book) => ({ name: book.name, positions: book.positions.length })),
      recent: desk.journals.filter((row) => row.kind === 'Position adjustment').slice(0, 20).map(strip),
    }),
    upload: tab('upload', {
      columns: ['ref', 'date', 'description', 'account', 'debit', 'credit', 'memo', 'basis', 'reverses_on'],
      recentFiles: [...new Set(desk.journals.map((row) => row.file?.split(', ')[0]).filter(Boolean))].slice(0, 20),
    }),
    recurring: tab('recurring', {
      counts: { inForce: desk.schedules.filter((row) => row.standing === 'ACTIVE').length, waiting: desk.schedules.filter((row) => row.standing === 'PROPOSED').length, due: desk.schedules.reduce((sum, row) => sum + row.dueCount, 0) },
      schedules: desk.schedules.slice(0, 60).map((row) => ({ ...row, actions: undefined, own: undefined })),
    }),
    history: tab('history', {
      count: desk.count,
      byStanding: Object.fromEntries((Object.keys(JOURNAL_STANDING_LABELS) as JournalStanding[]).map((key) => [JOURNAL_STANDING_LABELS[key], desk.journals.filter((row) => row.standing === key).length])),
      bookedDebits: money(desk.journals.filter((row) => row.standing === 'BOOKED').reduce((sum, row) => sum + row.debits, 0)),
      journals: desk.journals.slice(0, 80).map(strip),
      postings: desk.pending.filter((row) => row.standing !== 'PROPOSED').slice(0, 20).map((row) => ({ ...row, actions: undefined, own: undefined })),
    }),
  };
}

// ---------------------------------------------------------------------------------------------
// Forms: the lines a person typed, as the database takes them.
// ---------------------------------------------------------------------------------------------

export interface DeskFormLine { account: string; debit: string; credit: string; memo?: string; position?: string }

/**
 * The lines of a journal form, and why it cannot be booked yet (the database checks again). With
 * `adjust`, a line on an adjustable control account must name its position, and at least one must.
 */
export function deskJournalLines(
  lines: DeskFormLine[],
  accounts: ReadonlyArray<{ code: string; isControl?: boolean; isHeader?: boolean }>,
  adjust: { adjustable: readonly string[] } | null = null,
) {
  const chart = new Map(accounts.map((account) => [account.code, account]));
  const filled = lines.filter((line) => line.account || line.debit || line.credit);
  const out: Array<{ account: string; amount: number; memo?: string; position?: string; subledger?: boolean }> = [];
  let problem: string | null = null;
  let subledger = 0;
  filled.forEach((line, index) => {
    if (problem) return;
    const debit = Number(line.debit || 0);
    const credit = Number(line.credit || 0);
    const account = chart.get(line.account);
    if (!line.account) problem = `Line ${index + 1} needs an account.`;
    else if (!account) problem = `Line ${index + 1}: account ${line.account} is not in the chart.`;
    else if (account.isHeader) problem = `Line ${index + 1}: ${line.account} is a heading and takes no postings.`;
    else if (account.isControl && !(adjust && adjust.adjustable.includes(line.account))) problem = `Line ${index + 1}: ${line.account} is a control account; only the subledger posts to it.`;
    else if (account.isControl && !line.position) problem = `Line ${index + 1}: say which position's ${line.account} balance this moves.`;
    else if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) problem = `Line ${index + 1}: amounts are positive numbers.`;
    else if ((debit > 0) === (credit > 0)) problem = `Line ${index + 1} needs a debit or a credit, not both.`;
    else {
      if (account.isControl) subledger += 1;
      out.push({
        account: line.account, amount: money(debit - credit),
        ...(line.memo?.trim() ? { memo: line.memo.trim() } : {}),
        ...(account.isControl ? { position: line.position, subledger: true } : {}),
      });
    }
  });
  const debits = money(out.reduce((sum, line) => sum + Math.max(line.amount, 0), 0));
  const credits = money(out.reduce((sum, line) => sum + Math.max(-line.amount, 0), 0));
  if (!problem && out.length < 2) problem = 'A journal needs at least two lines.';
  if (!problem && adjust && subledger === 0) problem = 'An adjustment moves at least one position\'s balance on an adjustable account.';
  if (!problem && cents(debits) !== cents(credits)) problem = `The journal does not balance: debits less credits is ${money(debits - credits).toFixed(2)}.`;
  return { lines: out, debits, credits, difference: money(debits - credits), problem };
}

/** A journal's lines back into form lines (to copy a journal, or start from a template or draft). */
export function formLinesOf(lines: ReadonlyArray<{ account?: string; amount?: number | null; memo?: string | null; position?: string | null; positionId?: string | null }>, turn = false): DeskFormLine[] {
  return lines.map((line) => {
    const amount = line.amount == null ? 0 : Number(line.amount) * (turn ? -1 : 1);
    return {
      account: line.account || '',
      debit: amount > 0 ? String(money(amount)) : '',
      credit: amount < 0 ? String(money(-amount)) : '',
      memo: line.memo || '',
      position: line.position || line.positionId || '',
    };
  });
}

// ---------------------------------------------------------------------------------------------
// A file of journals.
// ---------------------------------------------------------------------------------------------

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') { cell += '"'; at += 1; } else if (char === '"') quoted = false; else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[at + 1] === '\n') at += 1;
      row.push(cell); cell = '';
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

export interface FileJournal { ref: string; date: string; description: string; lines: Array<{ account: string; amount: number; memo?: string }>; options: { basis?: string; reversesOn?: string } }

/**
 * A CSV of journal lines grouped into journals by ref. Every problem is listed with its row, so the
 * person fixes the file once. Balance and accounts are checked again by the database.
 */
export function parseJournalCsv(text: string, accounts: ReadonlyArray<{ code: string; isControl?: boolean; isHeader?: boolean }> = []) {
  const rows = csvRows(text.replace(/^﻿/, ''));
  const problems: string[] = [];
  if (!rows.length) return { journals: [] as FileJournal[], problems: ['The file is empty.'], lines: 0, debits: 0 };
  const header = rows[0].map((cell) => cell.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const col = (name: string) => header.indexOf(name);
  for (const need of ['ref', 'date', 'description', 'account', 'debit', 'credit']) {
    if (col(need) < 0) problems.push(`The file has no ${need} column.`);
  }
  if (problems.length) return { journals: [] as FileJournal[], problems, lines: 0, debits: 0 };
  const chart = new Map(accounts.map((account) => [account.code, account]));
  const byRef = new Map<string, FileJournal>();
  const amount = (value: string) => {
    const cleaned = value.replace(/[,$\s]/g, '');
    const negative = /^\(.*\)$/.test(cleaned);
    const n = Number(cleaned.replace(/[()]/g, '') || 0);
    return negative ? -n : n;
  };
  // A journal with a row refused is not checked for balance: the row's own problem says what to fix.
  const refused = new Set<string>();
  rows.slice(1).forEach((row, index) => {
    const at = index + 2;
    const cell = (name: string) => (col(name) >= 0 ? (row[col(name)] || '').trim() : '');
    const ref = cell('ref');
    const before = problems.length;
    const check = () => { if (problems.length > before && ref) refused.add(ref); };
    const date = cell('date');
    const account = cell('account');
    const debit = amount(cell('debit'));
    const credit = amount(cell('credit'));
    if (!ref) { problems.push(`Row ${at}: no ref.`); return check(); }
    if (!DATE.test(date)) { problems.push(`Row ${at}: the date ${date || '(blank)'} is not YYYY-MM-DD.`); return check(); }
    if (!account) { problems.push(`Row ${at}: no account.`); return check(); }
    if (chart.size && !chart.has(account)) { problems.push(`Row ${at}: account ${account} is not in the chart.`); return check(); }
    if (chart.get(account)?.isHeader || chart.get(account)?.isControl) { problems.push(`Row ${at}: ${account} takes no postings by hand.`); return check(); }
    if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) { problems.push(`Row ${at}: debit and credit are positive numbers.`); return check(); }
    if ((debit > 0) === (credit > 0)) { problems.push(`Row ${at}: a debit or a credit, not both.`); return check(); }
    const journal = byRef.get(ref) || { ref, date, description: cell('description'), lines: [], options: {} };
    if (journal.date !== date) problems.push(`Row ${at}: journal ${ref} has two dates.`);
    if (!journal.description && cell('description')) journal.description = cell('description');
    if (cell('basis')) journal.options.basis = cell('basis').toUpperCase();
    if (cell('reverses_on')) {
      if (!DATE.test(cell('reverses_on'))) problems.push(`Row ${at}: reverses_on is not YYYY-MM-DD.`);
      else journal.options.reversesOn = cell('reverses_on');
    }
    journal.lines.push({ account, amount: money(debit - credit), ...(cell('memo') ? { memo: cell('memo') } : {}) });
    byRef.set(ref, journal);
    check();
  });
  for (const journal of byRef.values()) {
    if (refused.has(journal.ref)) continue;
    const total = journal.lines.reduce((sum, line) => sum + cents(line.amount), 0);
    if (!journal.description) problems.push(`Journal ${journal.ref}: no description.`);
    if (journal.lines.length < 2) problems.push(`Journal ${journal.ref}: needs at least two lines.`);
    if (total !== 0) problems.push(`Journal ${journal.ref}: does not balance by ${(total / 100).toFixed(2)}.`);
  }
  const journals = [...byRef.values()].filter((journal) => !refused.has(journal.ref));
  return {
    journals,
    problems,
    lines: journals.reduce((sum, journal) => sum + journal.lines.length, 0),
    debits: money(journals.reduce((sum, journal) => sum + journal.lines.reduce((acc, line) => acc + Math.max(line.amount, 0), 0), 0)),
  };
}

/** The message after a booking a person asked for, when maker-checker kept it for a second person. */
export function waitsForApproval(data: unknown): string | null {
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  return row && row.status === 'PROPOSED' && row.pendingId ? 'Maker-checker is on: this waits for a second person to approve it in Accounting > Journals > Inbox. Nothing is booked until then.' : null;
}
