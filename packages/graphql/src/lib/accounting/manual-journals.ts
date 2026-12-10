/**
 * A book's manual journals: what a person booked by hand, where each stands and what the reader may
 * do with it. Pure: built from public.accounting_manual_journals
 * (supabase/migrations/20270110130000_accounting_manual_journals.sql). The engine posts an approved
 * journal as written at the next run (posting.ts, postManual); the database keeps the rules, and
 * this mirrors them only to say which button is live.
 */
import { money } from './money';

export interface ManualJournalRead {
  key: string;
  date: string;
  description: string;
  status: 'PROPOSED' | 'ACTIVE' | 'CANCELLED';
  version: number;
  debits: number;
  positionId: string | null;
  lines: Array<{ account: string; name: string | null; amount: number }>;
  enteredBy: string | null;
  enteredByName: string | null;
  enteredAt: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedByName: string | null;
  rejectionNote: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface ManualJournalsRead {
  approvalRequired: boolean;
  canManage: boolean;
  me: string | null;
  count: number;
  journals: ManualJournalRead[];
}

export type ManualJournalStanding = 'WAITING' | 'BOOKED' | 'VOIDED' | 'REJECTED';
export const MANUAL_JOURNAL_LABELS: Record<ManualJournalStanding, string> = { WAITING: 'Waiting for approval', BOOKED: 'Booked', VOIDED: 'Voided', REJECTED: 'Rejected' };
export type ManualJournalAction = 'APPROVE' | 'REJECT' | 'VOID';

export function manualJournalsStory(read: ManualJournalsRead | null | undefined, lockedThrough: string | null) {
  if (!read) return null;
  const rows = (read.journals || []).map((journal) => {
    const standing: ManualJournalStanding = journal.status === 'PROPOSED' ? 'WAITING' : journal.status === 'ACTIVE' ? 'BOOKED' : journal.rejectedByName ? 'REJECTED' : 'VOIDED';
    const own = Boolean(read.me) && journal.enteredBy === read.me;
    const actions: ManualJournalAction[] = [];
    if (read.canManage && standing === 'WAITING') {
      if (!own) actions.push('APPROVE');
      actions.push(own ? 'VOID' : 'REJECT');
    }
    if (read.canManage && standing === 'BOOKED') actions.push('VOID');
    const locked = Boolean(lockedThrough) && journal.date <= (lockedThrough as string);
    return {
      key: journal.key,
      date: journal.date,
      description: journal.description,
      standing,
      status: MANUAL_JOURNAL_LABELS[standing],
      debits: money(Number(journal.debits) || 0),
      lines: (journal.lines || []).map((line) => ({ account: line.account, name: line.name || line.account, debit: line.amount > 0 ? money(line.amount) : null, credit: line.amount < 0 ? money(-line.amount) : null })),
      enteredBy: journal.enteredByName,
      enteredAt: journal.enteredAt,
      decidedBy: journal.approvedByName || journal.rejectedByName || null,
      note: journal.voidReason || journal.rejectionNote || null,
      voidedBy: journal.voidedByName,
      /** Its day is locked: the engine books it (or its reversal) in the first open day as a prior-day adjustment. */
      onLockedDay: locked,
      actions,
      waitingOn: standing === 'WAITING' && own ? 'You entered this journal. A second person approves it.' : null,
    };
  });
  return {
    approvalRequired: Boolean(read.approvalRequired),
    canManage: Boolean(read.canManage),
    counts: { all: Number(read.count) || rows.length, waiting: rows.filter((row) => row.standing === 'WAITING').length, booked: rows.filter((row) => row.standing === 'BOOKED').length, voided: rows.filter((row) => row.standing === 'VOIDED' || row.standing === 'REJECTED').length },
    bookedDebits: money(rows.filter((row) => row.standing === 'BOOKED').reduce((sum, row) => sum + row.debits, 0)),
    rows,
    rowsLeftOut: Math.max(0, (Number(read.count) || 0) - rows.length),
  };
}

export type ManualJournalsStory = NonNullable<ReturnType<typeof manualJournalsStory>>;

export interface ManualJournalDraftLine { account: string; debit: string; credit: string }

/** The lines of a form as the database takes them, and why they cannot be booked yet (the database checks again). */
export function manualJournalDraft(lines: ManualJournalDraftLine[], accounts: ReadonlyArray<{ code: string; isControl?: boolean; isHeader?: boolean }>) {
  const chart = new Map(accounts.map((account) => [account.code, account]));
  const filled = lines.filter((line) => line.account || line.debit || line.credit);
  const out: Array<{ account: string; amount: number }> = [];
  let problem: string | null = null;
  filled.forEach((line, index) => {
    const debit = Number(line.debit || 0);
    const credit = Number(line.credit || 0);
    const account = chart.get(line.account);
    if (problem) return;
    if (!line.account) problem = `Line ${index + 1} needs an account.`;
    else if (!account) problem = `Line ${index + 1}: account ${line.account} is not in the chart.`;
    else if (account.isHeader) problem = `Line ${index + 1}: ${line.account} is a heading and takes no postings.`;
    else if (account.isControl) problem = `Line ${index + 1}: ${line.account} is a control account; only the subledger posts to it.`;
    else if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) problem = `Line ${index + 1}: amounts are positive numbers.`;
    else if ((debit > 0) === (credit > 0)) problem = `Line ${index + 1} needs a debit or a credit, not both.`;
    else out.push({ account: line.account, amount: money(debit - credit) });
  });
  const debits = money(out.reduce((sum, line) => sum + Math.max(line.amount, 0), 0));
  const credits = money(out.reduce((sum, line) => sum + Math.max(-line.amount, 0), 0));
  if (!problem && out.length < 2) problem = 'A journal needs at least two lines.';
  if (!problem && debits !== credits) problem = `The journal does not balance: debits less credits is ${money(debits - credits).toFixed(2)}.`;
  return { lines: out, debits, credits, difference: money(debits - credits), problem };
}
