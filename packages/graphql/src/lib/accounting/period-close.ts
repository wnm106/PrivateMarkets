/**
 * The month-end close of a book on a basis: each ended month, where its close stands, who did
 * what, and which step is open to the reader now. Pure: built from what public.accounting_periods
 * returns (supabase/migrations/20270110100000_accounting_period_close.sql keeps the rules; this
 * mirrors them only to say which button is live and why not, and the database decides).
 *
 * The Close tab draws it and publishes it (tabs.ts), so the assistant reads the same months.
 */

export type PeriodStatus = 'OPEN' | 'IN_REVIEW' | 'CLOSED' | 'REOPENED';
export type PeriodAction = 'SUBMIT' | 'RETURN' | 'CLOSE' | 'REOPEN';

export interface PeriodStep {
  action: 'SUBMITTED' | 'RETURNED' | 'CLOSED' | 'REOPENED';
  by: string | null;
  byName: string | null;
  at: string;
  note: string | null;
}

export interface AccountingPeriod {
  periodEnd: string;
  status: PeriodStatus;
  locked: boolean;
  /** Newest first. */
  history: PeriodStep[];
  certification: { id: string; version: number; knowledgeAt: string; certifiedAt: string; certifiedByName: string | null; figures: Record<string, { label: string; value: unknown }> } | null;
}

/** What public.accounting_periods returns. */
export interface AccountingPeriods {
  startsOn: string | null;
  approvalRequired: boolean;
  canManage?: boolean;
  me?: string | null;
  lockRefusal?: string | null;
  periodsLeftOut: number;
  /** Newest first. */
  periods: AccountingPeriod[];
}

export const PERIOD_STATUS_LABELS: Record<PeriodStatus, string> = { OPEN: 'Open', IN_REVIEW: 'In review', CLOSED: 'Closed', REOPENED: 'Reopened' };
export const PERIOD_ACTION_LABELS: Record<PeriodAction, string> = { SUBMIT: 'Submit for review', RETURN: 'Send back', CLOSE: 'Close month', REOPEN: 'Reopen' };
const STEP_LABELS: Record<PeriodStep['action'], string> = { SUBMITTED: 'Submitted for review', RETURNED: 'Sent back', CLOSED: 'Closed', REOPENED: 'Reopened' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "November 2026" for 2026-11-30. */
export function monthLabel(periodEnd: string): string {
  return `${MONTHS[Number(periodEnd.slice(5, 7)) - 1] || periodEnd.slice(5, 7)} ${periodEnd.slice(0, 4)}`;
}

export interface PeriodRow {
  periodEnd: string;
  month: string;
  status: PeriodStatus;
  statusLabel: string;
  /** The month's days are locked (posted). A reopened month stays locked: corrections are prior-day adjustments. */
  locked: boolean;
  /** Who submitted the month for the review now open or the close in force. */
  preparedBy: string | null;
  preparedAt: string | null;
  /** Who closed it, when it is closed. */
  closedBy: string | null;
  closedAt: string | null;
  /** The knowledge instant the close certified: reading the month with Known set to it shows the books as closed. */
  closedKnowledgeAt: string | null;
  /** The close's version: 2 and up means the month was reopened and closed again. */
  version: number | null;
  /** The figures certified at the close, by label. */
  figures: Array<{ key: string; label: string; value: unknown }>;
  /** The latest step and its note. */
  lastStep: { label: string; byName: string | null; at: string; note: string | null } | null;
  history: Array<{ label: string; byName: string | null; at: string; note: string | null }>;
  /** The steps open to the reader now. */
  actions: PeriodAction[];
  /** Why the month cannot move forward now, when it cannot. */
  waitingOn: string | null;
}

export interface PeriodCloseStory {
  approvalRequired: boolean;
  startsOn: string | null;
  closedThrough: string | null;
  counts: { closed: number; inReview: number; open: number; reopened: number };
  /** The month to work on next: the earliest ended month that is not closed. */
  next: { periodEnd: string; month: string; status: PeriodStatus; step: string } | null;
  rows: PeriodRow[];
  rowsLeftOut: number;
}

/** The months of a book, newest first, with the step open on each. Null when the database has no months to give (a past Known, or before the migration). */
export function periodCloseStory(periods: AccountingPeriods | null | undefined): PeriodCloseStory | null {
  if (!periods) return null;
  const oldestFirst = [...(periods.periods || [])].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
  const canManage = Boolean(periods.canManage);
  const latestClosed = [...oldestFirst].reverse().find((period) => period.status === 'CLOSED')?.periodEnd || null;
  // The window may start after the book does; a month older than the window is taken as closed only when the window's first month has moved.
  const rows: PeriodRow[] = oldestFirst.map((period, index) => {
    const prior = oldestFirst[index - 1];
    const firstOfBook = !prior && periods.periodsLeftOut === 0;
    const priorClosed = prior ? prior.status === 'CLOSED' : firstOfBook || period.status !== 'OPEN' || period.history.length > 0;
    const history = period.history || [];
    const last = history[0] || null;
    const submitted = period.status === 'IN_REVIEW' || period.status === 'CLOSED' ? history.find((step) => step.action === 'SUBMITTED' && (period.status === 'IN_REVIEW' || !history.slice(0, history.indexOf(step)).some((later) => later.action === 'REOPENED'))) || null : null;
    const closed = period.status === 'CLOSED' ? history.find((step) => step.action === 'CLOSED') || null : null;
    const lockBlocked = !period.locked && periods.lockRefusal ? periods.lockRefusal : null;

    const actions: PeriodAction[] = [];
    let waitingOn: string | null = null;
    if (period.status === 'CLOSED') {
      // An earlier closed month needs nothing; it reopens only after the months closed since (the database says so if asked).
      if (period.periodEnd === latestClosed && canManage) actions.push('REOPEN');
    } else if (!priorClosed) {
      waitingOn = `Close ${prior ? monthLabel(prior.periodEnd) : 'the month before'} first: months close in order.`;
    } else if (lockBlocked) {
      waitingOn = lockBlocked;
      if (period.status === 'IN_REVIEW' && canManage) actions.push('RETURN');
    } else if (period.status === 'IN_REVIEW') {
      const own = Boolean(periods.me) && last?.by === periods.me;
      if (canManage) {
        if (!(periods.approvalRequired && own)) actions.push('CLOSE');
        actions.push('RETURN');
      }
      if (periods.approvalRequired && own) waitingOn = 'You submitted this month. A second person closes it.';
    } else if (canManage) {
      actions.push('SUBMIT');
      if (!periods.approvalRequired) actions.push('CLOSE');
    }
    if (!canManage && !waitingOn && period.status !== 'CLOSED') waitingOn = 'You can read this book but not close it.';

    const figures = period.certification?.figures || {};
    return {
      periodEnd: period.periodEnd,
      month: monthLabel(period.periodEnd),
      status: period.status,
      statusLabel: PERIOD_STATUS_LABELS[period.status] || period.status,
      locked: period.locked,
      preparedBy: submitted?.byName || null,
      preparedAt: submitted?.at || null,
      closedBy: closed?.byName || period.certification?.certifiedByName || null,
      closedAt: closed?.at || null,
      closedKnowledgeAt: period.status === 'CLOSED' ? period.certification?.knowledgeAt || null : null,
      version: period.status === 'CLOSED' ? period.certification?.version ?? null : null,
      figures: Object.entries(figures).map(([key, figure]) => ({ key, label: figure?.label || key, value: figure?.value ?? null })),
      lastStep: last ? { label: STEP_LABELS[last.action] || last.action, byName: last.byName, at: last.at, note: last.note } : null,
      history: history.map((step) => ({ label: STEP_LABELS[step.action] || step.action, byName: step.byName, at: step.at, note: step.note })),
      actions,
      waitingOn,
    };
  });

  const nextRow = rows.find((row) => row.status !== 'CLOSED') || null;
  const step = (row: PeriodRow): string => {
    if (row.waitingOn && !row.actions.includes('CLOSE') && !row.actions.includes('SUBMIT')) return row.waitingOn;
    if (row.status === 'IN_REVIEW') return `${row.month} is in review${row.preparedBy ? `, submitted by ${row.preparedBy}` : ''}. ${periods.approvalRequired ? 'A second person closes it or sends it back.' : 'Close it or send it back.'}`;
    if (row.status === 'REOPENED') return `${row.month} is reopened. Book the correction, run the books, then ${periods.approvalRequired ? 'submit it for review' : 'close it'} again.`;
    return `${row.month} is open. ${periods.approvalRequired ? 'Submit it for review; a second person closes it.' : 'Close it, or submit it for a second person to review.'}`;
  };
  return {
    approvalRequired: Boolean(periods.approvalRequired),
    startsOn: periods.startsOn,
    closedThrough: latestClosed,
    counts: {
      closed: rows.filter((row) => row.status === 'CLOSED').length,
      inReview: rows.filter((row) => row.status === 'IN_REVIEW').length,
      open: rows.filter((row) => row.status === 'OPEN').length,
      reopened: rows.filter((row) => row.status === 'REOPENED').length,
    },
    next: nextRow ? { periodEnd: nextRow.periodEnd, month: nextRow.month, status: nextRow.status, step: step(nextRow) } : null,
    rows: rows.reverse(),
    rowsLeftOut: periods.periodsLeftOut || 0,
  };
}

/** The figures a close certifies, from the book read for the month: { key: { label, value } }. */
export function closeFigures(measures: { nav: number; gav: number; cash: number; borrowings: number | null; pnl: number; income: number; gains: number } | null | undefined, counts: { flags: number; entries: number | null }) {
  if (!measures) return {};
  const figures: Record<string, { label: string; value: number }> = {
    netAssets: { label: 'Net assets, investment book', value: measures.nav },
    gav: { label: 'GAV', value: measures.gav },
    cash: { label: 'Cash', value: measures.cash },
    pnl: { label: 'P&L for the month', value: measures.pnl },
    income: { label: 'Income for the month', value: measures.income },
    gains: { label: 'Gains for the month', value: measures.gains },
    flags: { label: 'Flags from the run', value: counts.flags },
  };
  if (measures.borrowings != null) figures.borrowings = { label: 'Borrowings', value: measures.borrowings };
  if (counts.entries != null) figures.entries = { label: 'Entries in the run', value: counts.entries };
  return figures;
}
