import type { SupabaseClient } from '@supabase/supabase-js';
import type { JSONSchema7 } from 'json-schema';
import { postManualJournal, requestBooksRun, runRefusal } from '@tapestrai/graphql/src/lib/accounting/actions';
import { deskJournalLines, waitsForApproval } from '@tapestrai/graphql/src/lib/accounting/journal-desk';
import { loadJournalDesk } from '@tapestrai/graphql/src/lib/accounting/journal-store';
import { loadAccountingBooks } from '@tapestrai/graphql/src/lib/accounting/read';
import {
  bookWorkflow, checkRollback, checkWorkflow, defaultRollWindow, loadHoldings, loadWorkflowBatches, loadWorkflowChoices, requestWorkflowApproval,
  rollBackWorkflow, workflowInputOf, type CheckedWorkflow, type WorkflowBatch,
} from '@tapestrai/graphql/src/lib/accounting/workflow-store';
import { batchRow, previewOf } from '@tapestrai/graphql/src/lib/accounting/workflow-tabs';
import { WORKFLOW_KINDS, WORKFLOW_LABELS, type BatchKind, type WorkflowInput } from '@tapestrai/graphql/src/lib/accounting/workflows';
import { userIdOf } from '../agent/harness';
import { ToolRegistry } from '../lib/tool-registry';
import type { ChangeSummary, ToolDefinition } from '../lib/types';

/**
 * Accounting actions for the assistant: check a posting, book it, roll one back, run a book and post a
 * manual journal. Each calls the function the Accounting page's own resolver calls
 * (packages/graphql/src/resolvers/accounting.ts), so the plan, the checks and the booking are worked out
 * one way; nothing is planned or booked here.
 *
 * Who may: every call runs as the person signed in, and the accounting_* database functions hold each
 * write to the accounting.manage permission and write access to the book. A review says so before the
 * person is asked, from what the page's own reads say they manage.
 *
 * A write is never run by the model. The chat checks it (review), shows the person what it will do and
 * runs it only when they choose Confirm; with maker-checker on, a booking is sent to a second person
 * instead of being booked.
 */

const today = () => new Date().toISOString().slice(0, 10);
const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const shown = (value: number) => value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const text = (value: unknown) => (value == null ? '' : String(value).trim());

/** How many legs and accounts a confirmation card lists before it says how many more there are. */
const CARD_ROWS = 12;

const INPUTS = [
  'GLOBAL_PAYDOWN (Global activity, on one facility across every fund that holds it): { securityId, date, activity: PAYDOWN | INTEREST | DRAW | FEE, amount (across the whole facility; an INTEREST amount left out takes what each holder has accrued and not received), globalOutstanding?, positionId? (one holder only: the amount is then its own), amounts? ({ positionId: amount } set by hand), price? (a draw, percent of face), feeType? (FEE or COMMITMENT_FEE) }',
  'NEW_LOAN: { bookId, borrower, borrowerId?, name?, code?, date, face, price?, maturityDate, baseRate? (blank for a fixed rate), floor?, dayCount?, frequency?, lien?, currency?, pricing: [{ from, pays: CASH | PIK, spreadBps? | fixedRate? }], fees?: [{ type, amount }], paydowns?: [{ date, amount }], pastPayments? }',
  'CONTRACT_ROLL: { rolls: [{ contractId, fixing?, endDate?, changes? }] }',
  'CROSS_TRANSFER: { fromBookId, toBookId, date, items: [{ positionId, face?, accruedInterest? }] }',
  'RESTRUCTURING: { securityId, date, method: CARRYOVER | FAIR_VALUE, tranches: [{ key, securityId?, name?, code?, face, price?, spreadBps?, fixedRate?, maturityDate? }], carryAccrued? }',
  'INTEREST_SHORTFALL: { bookId, positionId, date, amount, action: WRITE_OFF | RESERVE | RELEASE, reason }',
  'NON_ACCRUAL: { bookId, positionId, date, action: ON | OFF, reason }',
].join('; ');

const posting: Record<string, JSONSchema7> = {
  kind: { type: 'string', enum: [...WORKFLOW_KINDS], description: 'The workflow. GLOBAL_PAYDOWN is Global activity: a paydown, interest, a draw or a fee on a facility.' },
  input: { type: 'object', description: `What the workflow is given, by kind. Dates are YYYY-MM-DD, amounts are numbers, ids are record ids. ${INPUTS}.` },
};

function workflowOf(args: Record<string, unknown>): WorkflowInput {
  return workflowInputOf(text(args.kind), args.input);
}

/** Why a checked plan cannot be booked: what the screen's Book button is kept off for. */
function stopsOf(check: CheckedWorkflow): string[] {
  const out = check.checks.filter((row) => row.level === 'stop').map((row) => row.text);
  const { plan } = check;
  if (!out.length && !plan.flows.length && !plan.contracts.length && !plan.changes.length) out.push('There is nothing to book.');
  if (check.cannotManage.length) out.push(`You need the accounting.manage permission and write access to ${check.cannotManage.join(', ')}.`);
  return [...new Set(out)];
}

/** A checked plan as the Check step shows it. */
function checkedView(workflow: WorkflowInput, check: CheckedWorkflow) {
  const stops = stopsOf(check);
  return {
    kind: workflow.kind,
    workflow: WORKFLOW_LABELS[workflow.kind],
    ...previewOf(check.plan),
    checks: check.checks,
    summary: check.summary,
    canBook: stops.length === 0,
    cannotBookBecause: stops,
    approvalRequired: check.approvalRequired,
    approvers: check.approvalRequired ? check.approvers.map((row) => ({ userId: row.userId, name: row.name })) : [],
    next: stops.length
      ? 'This cannot be booked as it stands. Tell the person why, change the input and check again.'
      : `Show the person the legs, the journal entries and every check that is not ok, and ask whether to go ahead. Only on their yes, call book_accounting_posting with the same kind and input${check.approvalRequired ? '; maker-checker is on, so it is sent to a second person to approve and is not booked yet' : ''}.`,
  };
}

const choices: ToolDefinition = {
  name: 'list_accounting_posting_choices',
  description:
    'What an accounting posting can be made on, as the Accounting > Workflows screens offer it: the books (funds) with their bases, the day each is locked through and whether the person may book on them; the facilities the books hold; and the interest contracts up for roll. With bookId or securityId it also lists the holdings there on the day: each position with its face, cost, amortization and interest receivable on each basis. Read this to find the ids check_accounting_posting takes. Changes nothing.',
  category: 'accounting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      asOf: { type: 'string', description: 'The day holdings and contracts are read on, YYYY-MM-DD. Leave out for today.' },
      bookId: { type: 'string', description: 'List the holdings of this book.' },
      securityId: { type: 'string', description: 'List the holdings of this facility, in every book.' },
    },
  },
  execute: async (args, supabase) => {
    const day = isDay(args.asOf) ? args.asOf : today();
    const bookId = text(args.bookId) || null;
    const securityId = text(args.securityId) || null;
    const [found, holdings] = await Promise.all([
      loadWorkflowChoices(supabase, day, defaultRollWindow(day)),
      bookId || securityId ? loadHoldings(supabase, { bookId, securityIds: securityId ? [securityId] : null }, day) : Promise.resolve(null),
    ]);
    return {
      asOf: day,
      books: found.books,
      facilities: found.facilities,
      rolls: found.rolls,
      rollWindow: found.window,
      holdings,
      ...(holdings ? {} : { note: 'Give bookId or securityId to list the positions held there.' }),
    };
  },
};

const check: ToolDefinition = {
  name: 'check_accounting_posting',
  description:
    'The Check step of an Accounting workflow: works out what a posting would book, and books nothing. Returns the legs (each fund\'s position, face and amount, with what moves on each basis), the cash flows, contracts and values it would write, the journal entries each basis posts (debits and credits by account, with notes on what the run works out later), totals by basis, and the checks: ok, warn (worth telling the person, such as a locked or already computed day) and stop (it cannot be booked). canBook says whether it can be booked and by this person; approvalRequired says whether maker-checker sends it to a second person. Always call this before book_accounting_posting, show the person the result, and get their go-ahead.',
  category: 'accounting',
  effect: 'read',
  inputSchema: { type: 'object', properties: posting, required: ['kind', 'input'] },
  execute: async (args, supabase) => {
    const workflow = workflowOf(args);
    return checkedView(workflow, await checkWorkflow(supabase, workflow, today()));
  },
};

function bookingCard(workflow: WorkflowInput, checked: CheckedWorkflow): ChangeSummary {
  const view = previewOf(checked.plan);
  const { summary } = checked;
  const legs = view.legs.slice(0, CARD_ROWS);
  const accounts = (view.journalByAccount || []).slice(0, CARD_ROWS * 2);
  const more = [
    view.legs.length > legs.length ? `${view.legs.length - legs.length} more legs are not listed here.` : '',
    (view.journalByAccount || []).length > accounts.length ? `${(view.journalByAccount || []).length - accounts.length} more journal lines are not listed here.` : '',
  ].filter(Boolean);
  return {
    title: `${checked.approvalRequired ? 'Ask for approval' : 'Book'}: ${view.title}`,
    items: [
      {
        heading: 'What it books',
        facts: [
          { label: 'Workflow', value: WORKFLOW_LABELS[workflow.kind] },
          { label: 'Effective date', value: view.effectiveDate },
          { label: 'Books touched', value: String(view.books) },
          { label: 'Cash flows', value: String(view.writes.cashFlows) },
          { label: 'New positions and tranches', value: String(view.writes.positions + view.writes.tranches) },
          { label: 'Contracts', value: String(view.writes.contracts) },
          { label: 'Values changed', value: String(view.writes.valuesChanged) },
          { label: 'Approver', value: summary.approver },
          { label: 'Roll back', value: summary.rollback },
        ],
      },
      ...legs.map((leg) => ({
        heading: [leg.bookName, leg.positionName].filter(Boolean).join(', '),
        facts: [
          { label: 'What', value: leg.what },
          ...(leg.face != null ? [{ label: 'Face', value: shown(leg.face) }] : []),
          ...(leg.amount != null ? [{ label: 'Amount', value: shown(leg.amount) }] : []),
          ...(leg.detail ? [{ label: 'Detail', value: leg.detail }] : []),
        ],
      })),
      ...(accounts.length ? [{
        heading: 'Journal entries',
        facts: accounts.map((row) => ({
          label: `${row.basis} ${row.account} ${row.accountName}`.trim(),
          value: [row.debit ? `Debit ${shown(row.debit)}` : '', row.credit ? `Credit ${shown(row.credit)}` : ''].filter(Boolean).join(', ') || '0.00',
        })),
      }] : []),
    ],
    warnings: [
      ...(checked.approvalRequired ? ['Maker-checker is on: this is sent to a second person and nothing is booked until they approve it.'] : []),
      ...checked.checks.filter((row) => row.level === 'warn').map((row) => row.text),
      ...(view.journal?.notes || []),
      ...more,
    ],
  };
}

const book: ToolDefinition = {
  name: 'book_accounting_posting',
  description:
    'Book an Accounting workflow that check_accounting_posting has checked: the same kind and input. Writes the cash flows, positions, tranches, interest contracts and record values the plan lists, as one booking that can be rolled back, and asks every book it touches to run so the ledger posts the journal entries. When the client has maker-checker on, nothing is booked: the booking is saved and sent to a second person, who approves it at Accounting > Workflows > Inbox. It is planned again from what is on file when it runs, and refused while a check says stop or the person lacks the accounting.manage permission on a book it touches. Before calling this, call check_accounting_posting, show the person its legs, journal entries and warnings, and get their go-ahead. The person then confirms the booking on a card; never say it is booked until the result says so.',
  category: 'accounting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      ...posting,
      approverId: { type: 'string', description: 'With maker-checker on: the user id of the person asked to approve, one of the approvers check_accounting_posting lists. Leave out to ask anyone who can approve.' },
      note: { type: 'string', description: 'With maker-checker on: a note for the approver.' },
    },
    required: ['kind', 'input'],
  },
  review: async (args, supabase) => {
    const workflow = workflowOf(args);
    const checked = await checkWorkflow(supabase, workflow, today());
    const stops = stopsOf(checked);
    if (stops.length) throw new Error(`This cannot be booked: ${stops.join(' ')}`);
    return bookingCard(workflow, checked);
  },
  execute: async (args, supabase) => {
    const workflow = workflowOf(args);
    const day = today();
    const checked = await checkWorkflow(supabase, workflow, day);
    const stops = stopsOf(checked);
    if (stops.length) throw new Error(`Nothing was booked: ${stops.join(' ')}`);
    if (checked.approvalRequired) {
      const batch = await requestWorkflowApproval(supabase, workflow, { approverId: text(args.approverId) || null, note: text(args.note) || null, today: day });
      return {
        headline: `Sent for approval: ${batch.title}. Nothing is booked until a second person approves it at Accounting > Workflows > Inbox.`,
        booked: false,
        booking: batchRow(batch),
      };
    }
    try {
      const { batch } = await bookWorkflow(supabase, workflow, { userId: await userIdOf(supabase), today: day });
      return {
        headline: `Booked: ${batch.title}. Each book it touches was asked to run; the journal entries post at that run.`,
        booked: true,
        booking: batchRow(batch),
      };
    } catch (error) {
      // A booking that stopped part way is on file with what it wrote: name it, so it can be rolled back.
      const failed = error && typeof error === 'object' && 'batch' in error ? (error as { batch: WorkflowBatch | null }).batch : null;
      if (failed?.id) throw new Error(`${error instanceof Error ? error.message : String(error)} The booking's id is ${failed.id}.`);
      throw error;
    }
  },
};

const postings: ToolDefinition = {
  name: 'list_accounting_postings',
  description:
    'The bookings Accounting workflows have made, newest first, as Accounting > Workflows > History lists them: each with its id, workflow, title, effective date, status (Booked, Awaiting approval, Rolled back, Failed and so on), who booked it and when, what it wrote, and whether it can still be rolled back. Read this to find the booking roll_back_accounting_posting takes. Changes nothing.',
  category: 'accounting',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...WORKFLOW_KINDS, 'TRANSACTION_ROLLBACK'], description: 'Only bookings of this workflow.' },
      limit: { type: 'number', description: 'How many, newest first. Default 25, at most 100.' },
    },
  },
  execute: async (args, supabase) => {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(args.limit)) || 25));
    const kind = text(args.kind);
    const batches = await loadWorkflowBatches(supabase, kind ? (kind as BatchKind) : null, limit);
    return { count: batches.length, bookings: batches.map(batchRow) };
  },
};

const rollBack: ToolDefinition = {
  name: 'roll_back_accounting_posting',
  description:
    'Roll back one booking an Accounting workflow made, with a reason. Marks the cash flows it wrote rolled back, cancels the contracts it added, puts back the values it changed, records who rolled it back, when and why, and asks every book it touched to run again. Positions and tranches it created stay on file, holding nothing once the books run. Refused when the booking is not booked, when its effective day is locked in a book it touches, or when the person lacks the accounting.manage permission. Find the booking with list_accounting_postings, tell the person what will be undone, and get their go-ahead first; they then confirm on a card.',
  category: 'accounting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      batchId: { type: 'string', description: 'The booking, by the id list_accounting_postings or book_accounting_posting gave.' },
      reason: { type: 'string', description: 'Why it is rolled back, in the person\'s words. Kept with the booking.' },
    },
    required: ['batchId', 'reason'],
  },
  review: async (args, supabase) => {
    const row = batchRow(await checkRollback(supabase, text(args.batchId), text(args.reason)));
    return {
      title: `Roll back: ${row.title}`,
      items: [{
        heading: 'What is undone',
        facts: [
          { label: 'Workflow', value: row.kind },
          { label: 'Effective date', value: row.effectiveDate },
          { label: 'Booked by', value: [row.bookedBy, text(row.bookedAt).slice(0, 10)].filter(Boolean).join(', ') || 'Not recorded' },
          { label: 'Books run again', value: String(row.books) },
          { label: 'Cash flows marked rolled back', value: String(row.cashFlows) },
          { label: 'Contracts cancelled', value: String(row.contracts) },
          { label: 'Values put back', value: String(row.valuesChanged) },
          { label: 'Reason', value: text(args.reason) },
        ],
      }],
      warnings: row.positions + row.tranches > 0 ? [`${row.positions + row.tranches} positions or tranches it created stay on file, holding nothing once the books run.`] : [],
    };
  },
  execute: async (args, supabase) => {
    const batch = await rollBackWorkflow(supabase, text(args.batchId), text(args.reason), today());
    return { headline: `Rolled back: ${batch.title}. Each book it touched was asked to run again.`, booking: batchRow(batch) };
  },
};

/** The book a run is asked for, as the page lists it: one row for each basis it keeps. */
async function bookToRun(supabase: SupabaseClient, args: Record<string, unknown>) {
  const bookId = text(args.bookId);
  const basis = text(args.basis).toUpperCase() || null;
  if (!bookId) throw new Error('Give the book to run.');
  const rows = (await loadAccountingBooks(supabase)).filter((row) => row.bookId === bookId);
  if (!rows.length) throw new Error('There is no such book in Accounting, or you cannot see it.');
  const engine = rows.filter((row) => row.mode !== 'REPORTING_ONLY');
  if (!engine.length) throw new Error(`${rows[0].bookName} is kept for reporting only: its ledger is loaded, not worked out, so there is nothing to run.`);
  const run = basis ? engine.filter((row) => row.basis === basis) : engine;
  if (!run.length) throw new Error(`${rows[0].bookName} does not keep a ${basis} basis. It keeps ${engine.map((row) => row.basis).join(', ')}.`);
  if (!run.some((row) => row.canManage)) throw new Error(`You need the accounting.manage permission and write access to ${rows[0].bookName} to run it.`);
  const refused = await runRefusal(supabase);
  if (refused) throw new Error(refused);
  return { bookId, basis, name: rows[0].bookName, run };
}

const runBooks: ToolDefinition = {
  name: 'run_accounting_books',
  description:
    'Ask for a book (a fund) to be run, as Run the books does on its Close tab in Accounting: the ledger is brought up to date with the cash flows and records on file, on one basis or every basis the book keeps. Writes a run request, which the worker picks up; locked days are not changed, and a change that lands in one is booked in the first open day as a prior-day adjustment. Refused when the person lacks the accounting.manage permission on the book or the client\'s accounting engine is off. Tell the person which book and bases will run and get their go-ahead first; they then confirm on a card. The run takes a little while: read the book afterwards (read_surface) for its result.',
  category: 'accounting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      bookId: { type: 'string', description: 'The book (fund), by record id. list_accounting_posting_choices lists them.' },
      basis: { type: 'string', description: 'One basis, such as GAAP or TAX. Leave out to run every basis the book keeps.' },
    },
    required: ['bookId'],
  },
  review: async (args, supabase) => {
    const { name, run } = await bookToRun(supabase, args);
    return {
      title: `Run the books: ${name}`,
      items: run.map((row) => ({
        heading: `${row.basis} basis`,
        facts: [
          { label: 'Locked through', value: row.lockedThrough || 'No day is locked' },
          { label: 'Last run', value: row.lastRun?.finishedAt ? text(row.lastRun.finishedAt).slice(0, 16).replace('T', ' ') : 'Never' },
          { label: 'Events since that run', value: String(row.eventsSinceRun ?? 0) },
        ],
      })),
      warnings: [],
    };
  },
  execute: async (args, supabase) => {
    const { bookId, basis, name, run } = await bookToRun(supabase, args);
    const runId = await requestBooksRun(supabase, bookId, basis);
    return { headline: `Run asked for: ${name} (${run.map((row) => row.basis).join(', ')}). The ledger is worked out again in the background.`, runId, bookId, bases: run.map((row) => row.basis) };
  },
};

/** A manual journal as the New journal form checks it, from what the Journals area reads. */
async function journalToPost(supabase: SupabaseClient, args: Record<string, unknown>) {
  const bookId = text(args.bookId);
  const date = text(args.date);
  const description = text(args.description);
  const basis = text(args.basis).toUpperCase() || null;
  const reversesOn = text(args.reversesOn) || null;
  const currency = text(args.currency).toUpperCase() || null;
  if (!bookId) throw new Error('Give the book the journal is booked on.');
  if (!isDay(date)) throw new Error('Give the journal\'s date as YYYY-MM-DD.');
  if (!description) throw new Error('Enter a description: say what the journal is for.');
  if (reversesOn && (!isDay(reversesOn) || reversesOn <= date)) throw new Error('A reversal day comes after the journal\'s day.');
  const view = await loadJournalDesk(supabase, date);
  const deskBook = view.desk?.books.find((row) => row.bookId === bookId) || null;
  if (!deskBook) throw new Error('There is no such book in Accounting, or you cannot see it.');
  const name = view.names[bookId] || bookId;
  if (!deskBook.canManage) throw new Error(`You need the accounting.manage permission and write access to ${name} to book a journal on it.`);
  if (basis && deskBook.bases?.length && !deskBook.bases.includes(basis)) throw new Error(`${name} does not keep a ${basis} basis. It keeps ${deskBook.bases.join(', ')}.`);
  const given = Array.isArray(args.lines) ? (args.lines as Array<Record<string, unknown>>) : [];
  const amount = (value: unknown) => (value == null || value === '' || Number(value) === 0 ? '' : String(value));
  const desk = deskJournalLines(given.map((line) => ({ account: text(line?.account), debit: amount(line?.debit), credit: amount(line?.credit), memo: text(line?.memo) })), view.accounts);
  if (desk.problem) throw new Error(desk.problem);
  const setting = view.desk?.settings.find((row) => row.clientId === deskBook.clientId);
  const waits = Boolean(setting?.approvalRequired) && (setting?.journalApprovalOver == null || desk.debits > setting.journalApprovalOver);
  const accountNames = new Map(view.accounts.map((account) => [account.code, account.name]));
  return {
    bookId, date, description, name, desk, waits, accountNames,
    locked: Boolean(deskBook.lockedThrough) && date <= (deskBook.lockedThrough as string),
    currency: currency || view.currencies[bookId] || 'USD',
    options: { basis, reversesOn, ...(currency ? { currency } : {}) },
  };
}

const manualJournal: ToolDefinition = {
  name: 'post_manual_journal',
  description:
    'Post a manual journal on a book (a fund), as Accounting > Journals > New journal does: a dated entry of debit and credit lines on accounts of the chart, which must balance. Writes the journal; the book\'s next run posts it to the ledger. On every basis the book keeps unless basis is given; with reversesOn its reversal is booked on that later day too. When the client has maker-checker on for journals of this size, it waits for a second person at Accounting > Journals > Inbox and nothing is booked until they approve. Refused when the lines do not balance, an account is not in the chart, is a heading or is a control account (only the subledger posts to those; adjusting a position\'s balance stays on the screen), or the person lacks the accounting.manage permission on the book. Account codes are on Accounting > Setup > Chart of accounts. Show the person the lines with their debits and credits and get their go-ahead first; they then confirm on a card.',
  category: 'accounting',
  effect: 'write',
  inputSchema: {
    type: 'object',
    properties: {
      bookId: { type: 'string', description: 'The book (fund), by record id.' },
      date: { type: 'string', description: 'The journal\'s day, YYYY-MM-DD.' },
      description: { type: 'string', description: 'What the journal is for.' },
      lines: {
        type: 'array',
        description: 'At least two lines. Each has a debit or a credit, not both; debits equal credits.',
        items: {
          type: 'object',
          properties: {
            account: { type: 'string', description: 'The account code in the chart.' },
            debit: { type: 'number', description: 'A positive amount, or leave out.' },
            credit: { type: 'number', description: 'A positive amount, or leave out.' },
            memo: { type: 'string' },
          },
          required: ['account'],
        },
      },
      basis: { type: 'string', description: 'One basis only, such as GAAP. Leave out for every basis the book keeps.' },
      reversesOn: { type: 'string', description: 'Also book its reversal on this later day, YYYY-MM-DD.' },
      currency: { type: 'string', description: 'Three-letter currency. Leave out for the book\'s own.' },
    },
    required: ['bookId', 'date', 'description', 'lines'],
  },
  review: async (args, supabase) => {
    const journal = await journalToPost(supabase, args);
    return {
      title: `Post a manual journal: ${journal.name}`,
      items: [
        {
          heading: journal.description,
          facts: [
            { label: 'Date', value: journal.date },
            { label: 'Basis', value: journal.options.basis || 'Every basis the book keeps' },
            { label: 'Currency', value: journal.currency },
            { label: 'Debits', value: shown(journal.desk.debits) },
            { label: 'Credits', value: shown(journal.desk.credits) },
            ...(journal.options.reversesOn ? [{ label: 'Reverses on', value: journal.options.reversesOn }] : []),
          ],
        },
        {
          heading: 'Lines',
          facts: journal.desk.lines.map((line) => ({
            label: `${line.account} ${journal.accountNames.get(line.account) || ''}`.trim(),
            value: `${line.amount >= 0 ? 'Debit' : 'Credit'} ${shown(Math.abs(line.amount))}${line.memo ? ` (${line.memo})` : ''}`,
          })),
        },
      ],
      warnings: [
        ...(journal.waits ? ['Maker-checker is on: this waits for a second person to approve it in Accounting > Journals > Inbox. Nothing is booked until then.'] : []),
        ...(journal.locked ? [`${journal.date} is locked, so the run books this in the first open day as a prior-day adjustment that names ${journal.date}.`] : []),
      ],
    };
  },
  execute: async (args, supabase) => {
    const journal = await journalToPost(supabase, args);
    const posted = await postManualJournal(supabase, {
      bookId: journal.bookId, date: journal.date, description: journal.description, lines: journal.desk.lines, options: journal.options,
    });
    const waiting = waitsForApproval(posted) || (posted?.status === 'PROPOSED' ? 'The journal waits for a second person to approve it in Accounting > Journals > Inbox. Nothing is booked until then.' : null);
    return {
      headline: waiting || `The journal is recorded on ${journal.name}. The next run posts it.${posted?.reversesOn ? ` Its reversal is booked on ${posted.reversesOn}.` : ''}`,
      booked: !waiting,
      journal: posted,
    };
  },
};

export const ACCOUNTING_TOOLS: ToolDefinition[] = [choices, check, book, postings, rollBack, runBooks, manualJournal];

export function registerAccountingTools(registry: ToolRegistry): void {
  for (const tool of ACCOUNTING_TOOLS) registry.registerTool(tool);
}
