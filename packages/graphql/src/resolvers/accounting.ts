import type { Context } from '../context';
import { pickup, type StructureRead } from '../lib/fund-accounting/holdings';
import { investorClose } from '../lib/fund-accounting/closes';
import { feesAndCarryStory, type FeesCarryRead } from '../lib/fund-accounting/fees';
import { capitalAccountsStory, type OwnerAllocationsRead } from '../lib/fund-accounting/capital-accounts';
import { closeOrderStory, holderCloseRefusal, type CloseOrderRead } from '../lib/fund-accounting/close-order';
import { unitsDealt, capitalEventRefusal, capitalStory, shareCapitalEvent, type CapitalEventKind, type CapitalRead } from '../lib/fund-accounting/capital';
import { loadEntityStates } from '../lib/fund-surface';
import { closeFigures } from '../lib/accounting/period-close';
import { facilityTabs, positionTabs } from '../lib/accounting/position-tabs';
import { loadAccountingBook, loadAccountingBooks, loadBookHoldings, loadBookStrategies, loadAccountingFacilities, readAccountingFacility, loadAccountingPosition, loadAccountingSetup, loadAccountingEngine, loadBookNavStatement, knownBooksFor, knownFamilyFor, knownOf as knownAt, periodFor } from '../lib/accounting/read';
import { setupTabs } from '../lib/accounting/setup-tabs';
import { accountingBooksTab, accountingTabs } from '../lib/accounting/tabs';
import { idsInViewScope } from '../lib/view-scope';
import {
  approveWorkflow, bookWorkflow, discardWorkflowDraft, loadHoldings, loadWorkflowsView, previewWorkflow, reopenWorkflow, requestWorkflowApproval,
  rollBackTransaction, rollBackWorkflow, saveWorkflowDraft, sendBackWorkflow, setWorkflowApproval,
} from '../lib/accounting/workflow-store';
import { WORKFLOW_KINDS, type WorkflowInput } from '../lib/accounting/workflows';
import { bookCurrencies, loadJournalDesk } from '../lib/accounting/journal-store';
import { journalDeskTabs } from '../lib/accounting/journal-desk';
import { confirmNoticeFacility, correctNotice, decideNotice, draftFromNotice, loadNoticeDesk, loadNoticeView } from '../lib/accounting/notice-store';
import { noticeDeskTabs, noticeTabs } from '../lib/accounting/notice-desk';

/**
 * Accounting: a client's investment ledger (docs/INVESTMENT_ACCOUNTING.md).
 * Everything goes through the accounting_* database functions, which hold
 * reads to the book's own access and changes to accounting.manage. The
 * ledger itself is computed by the accounting.process job.
 */

function mutationError(error: unknown) {
  const message = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : 'The request failed.';
  const pg = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message, code: pg === '42501' ? 'FORBIDDEN' : pg === 'P0002' ? 'NOT_FOUND' : pg === '22023' ? 'VALIDATION' : 'ACCOUNTING_FAILED' };
}

interface Dates { asOfDate?: string | null; knowledgeDate?: string | null }

const todayOf = (dates: Dates) => (dates.asOfDate && /^\d{4}-\d{2}-\d{2}/.test(dates.asOfDate) ? dates.asOfDate.slice(0, 10) : new Date().toISOString().slice(0, 10));
const knownOf = (dates: Dates) => knownAt(dates.knowledgeDate);

async function change(context: Context, fn: string, args: Record<string, unknown>) {
  const { data, error } = await context.supabase.rpc(fn, args);
  if (error) return { ok: false, data: null, errors: [mutationError(error)] };
  return { ok: true, data: data ?? null, errors: [] };
}

/** A journal's options with the book's currency (FUND_BASE_CURRENCY on the day) when the page did not say one. */
async function withCurrency(context: Context, bookId: string, day: string, options: Record<string, unknown> | null | undefined) {
  const given = options && typeof options === 'object' ? options : {};
  if (typeof given.currency === 'string' && given.currency) return given;
  const currencies = await bookCurrencies(context.supabase, [bookId], day, new Date().toISOString());
  return { ...given, currency: currencies[bookId] || 'USD' };
}

/** Works out and books one holder's pickup from one entity it holds for a period: the lines come from the pickup interpreter, never from the page. */
async function bookPickup(context: Context, holderId: string, investeeId: string, basis: string, from: string, to: string, capital: number | null) {
  const { data, error } = await context.supabase.rpc('accounting_structure', { p_book_id: holderId, p_basis_code: basis, p_from: from, p_to: to });
  if (error) return { ok: false, data: null, errors: [mutationError(error)] };
  const held = (data as StructureRead | null)?.holds.find((row) => row.investeeId === investeeId);
  if (!held || !held.figures) return { ok: false, data: null, errors: [{ field: null, message: 'This book does not hold that entity, or you cannot see its books.', code: 'P0002' }] };
  const share = Number(held.share) || 0;
  const figures = { ...held.figures, result: (held.figures.result || []).map((row) => ({ ...row, amount: Number(row.amount) || 0 })) };
  const worked = pickup({ method: held.method, share, figures, carryingBefore: Number(held.carryingBefore) || 0, capital: capital ?? Math.round((Number(figures.capital) || 0) * share * 100) / 100 });
  return change(context, 'accounting_post_pickup', {
    p_holder_book_id: holderId, p_investee_book_id: investeeId, p_basis_code: basis, p_from: from, p_period_end: to, p_method: held.method,
    p_lines: worked.lines.map((line) => ({ role: line.role, amount: line.amount })),
    p_detail: { investee: (await loadEntityStates(context.supabase, [investeeId]))[0]?.entity_name || null, income: worked.income, capital: worked.capital, carryingAfter: worked.carryingAfter, steps: worked.steps },
  });
}

/** A workflow's kind and input from the API, checked for kind; the plan checks the rest. */
function workflowInput(kind: string, input: unknown): WorkflowInput {
  if (!(WORKFLOW_KINDS as readonly string[]).includes(kind)) throw Object.assign(new Error(`There is no workflow ${kind}.`), { code: '22023' });
  if (!input || typeof input !== 'object') throw Object.assign(new Error('Give the workflow its input.'), { code: '22023' });
  const list = { CONTRACT_ROLL: 'rolls', CROSS_TRANSFER: 'items', RESTRUCTURING: 'tranches', NEW_LOAN: 'pricing' }[kind as 'CONTRACT_ROLL'];
  if (list && !Array.isArray((input as Record<string, unknown>)[list])) throw Object.assign(new Error(`Give the workflow its ${list}.`), { code: '22023' });
  return { kind, input } as WorkflowInput;
}

const todayIso = () => new Date().toISOString().slice(0, 10);
/** A change's result as the page reads it: ok with data, or the error. */
async function attempt(run: () => Promise<unknown>) {
  try {
    return { ok: true, data: await run(), errors: [] };
  } catch (error) {
    return { ok: false, data: null, errors: [mutationError(error)] };
  }
}

export const accountingResolvers = {
  Query: {
    // The list of books follows the caller's view scope (the FUND conditions, or My Follows); a book's own figures never do.
    accountingAdminBalances: async (_: unknown, args: { bookId: string; to: string; excludingRef?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('accounting_admin_balances', { p_book_id: args.bookId, p_to: args.to, p_excluding_ref: args.excludingRef || null });
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      return data;
    },
    accountingGlBatch: async (_: unknown, args: { batchId: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('accounting_gl_batch', { p_batch_id: args.batchId });
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
      return data;
    },
    accountingBooks: async (_: unknown, args: Dates, context: Context) => {
      const [listed, bases, holdings] = await Promise.all([loadAccountingBooks(context.supabase), context.supabase.rpc('accounting_bases'), loadBookHoldings(context.supabase)]);
      if (bases.error) throw new Error(bases.error.message);
      // Each fund's strategy on the day read, so the tree can group by it.
      const strategies = await loadBookStrategies(context.supabase, listed.map((book) => book.bookId), todayOf(args), knownOf(args) || new Date().toISOString());
      const all = listed.map((book) => ({ ...book, strategy: strategies.get(book.bookId) || null }));
      const kept = await idsInViewScope(context, 'FUND', all.map((book) => book.bookId), { asOfDate: todayOf(args), knowledgeDate: knownOf(args) });
      const books = kept ? all.filter((book) => kept.has(book.bookId)) : all;
      const outsideScope = new Set(all.map((book) => book.bookId)).size - new Set(books.map((book) => book.bookId)).size;
      // The books the scope leaves out are not listed, but a link still opens one: the scope narrows lists, not a record's own page.
      const outside = kept ? all.filter((book) => !kept.has(book.bookId)) : [];
      return { books, outside, holdings, bases: bases.data || [], outsideScope, tab: accountingBooksTab(books, outsideScope, undefined, holdings) };
    },
    accountingBook: async (_: unknown, args: { bookId: string; basis: string; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      // A past Known reads the books as known then: the cached as-known run, or one queued to be worked out.
      const known = await knownBooksFor(context.supabase, args.bookId, args.basis, knownOf(args));
      if (known.status === 'PENDING') return { view: null, tabs: accountingTabs(null, { pending: known.knowledgeAt }), known };
      if (known.status === 'NONE' || known.status === 'FAILED') return { view: null, tabs: accountingTabs(null, { unavailable: { at: known.knowledgeAt, reason: known.reason } }), known };
      const view = await loadAccountingBook(context.supabase, args.bookId, args.basis, period.from, period.to, known.status === 'READY' ? known.runId : null);
      // The entities its structure and consolidation reach are read as known then too, each from its own run.
      const family = await knownFamilyFor(context.supabase, view, args.basis, knownOf(args));
      if (family?.status === 'PENDING') return { view: null, tabs: accountingTabs(null, { pending: family.knowledgeAt }), known: family };
      return { view, tabs: accountingTabs(view), known };
    },
    accountingNavStatement: async (_: unknown, args: { bookId: string } & Dates, context: Context) =>
      loadBookNavStatement(context.supabase, args.bookId, todayOf(args), knownOf(args)),
    accountingPosition: async (_: unknown, args: { bookId: string; positionId: string; basis: string; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      if (!period.from || !period.to) return null;
      const knowledge = knownOf(args);
      const known = await knownBooksFor(context.supabase, args.bookId, args.basis, knowledge);
      if (known.status !== 'LIVE' && known.status !== 'READY') return { view: null, tabs: positionTabs(null), known };
      const view = await loadAccountingPosition(context.supabase, { bookId: args.bookId, positionId: args.positionId, basis: args.basis, from: period.from, to: period.to, knowledge, runId: known.status === 'READY' ? known.runId : null });
      return { view, tabs: positionTabs(view), known };
    },
    // The list of facilities follows the caller's view scope (the SECURITY conditions, or My Follows).
    accountingFacilities: async (_: unknown, args: { asOf?: string | null } & Dates, context: Context) => {
      const asOfDate = args.asOfDate || args.asOf || null;
      const all = await loadAccountingFacilities(context.supabase, asOfDate, knownOf(args));
      const kept = await idsInViewScope(context, 'SECURITY', all.map((row) => row.securityId), { asOfDate: todayOf({ asOfDate }), knowledgeDate: knownOf(args) });
      // Facilities outside the scope come back flagged, for a link to open; the page lists only the others.
      return kept ? all.map((row) => (kept.has(row.securityId) ? row : { ...row, outsideScope: true })) : all;
    },
    accountingFacility: async (_: unknown, args: { securityId: string; basis?: string | null; from?: string | null; to?: string | null } & Dates, context: Context) => {
      const period = periodFor(args.from, args.to, todayOf(args));
      if (!period.from || !period.to) return null;
      // A past Known reads the holders' books as known then (worked out by a job, like a book's) and the contracts as on record then.
      const { view, known } = await readAccountingFacility(context.supabase, { securityId: args.securityId, basis: args.basis, from: period.from, to: period.to, knowledge: knownOf(args) });
      if (!view && known.status !== 'LIVE') return { view: null, tabs: facilityTabs(null), known };
      return view ? { view, tabs: facilityTabs(view), known } : null;
    },
    accountingWorkflows: async (_: unknown, args: Dates & { rollFrom?: string | null; rollTo?: string | null }, context: Context) =>
      loadWorkflowsView(context.supabase, todayOf(args), { from: args.rollFrom, to: args.rollTo }),
    accountingJournals: async (_: unknown, args: Dates, context: Context) => {
      const view = await loadJournalDesk(context.supabase, todayOf(args), args.knowledgeDate);
      return { view, tabs: journalDeskTabs(view) };
    },
    accountingAgentNotices: async (_: unknown, args: Dates, context: Context) => {
      const view = await loadNoticeDesk(context.supabase, args);
      return { view, tabs: noticeDeskTabs(view) };
    },
    accountingAgentNotice: async (_: unknown, args: Dates & { id: string }, context: Context) => {
      const view = await loadNoticeView(context.supabase, args.id, args);
      return view ? { view, tabs: noticeTabs(view) } : null;
    },
    accountingWorkflowHoldings: async (_: unknown, args: { bookId?: string | null; securityId?: string | null } & Dates, context: Context) =>
      loadHoldings(context.supabase, { bookId: args.bookId || null, securityIds: args.securityId ? [args.securityId] : null }, todayOf(args)),
    accountingWorkflowPreview: async (_: unknown, args: { kind: string; input: unknown } & Dates, context: Context) =>
      previewWorkflow(context.supabase, workflowInput(args.kind, args.input), new Date().toISOString().slice(0, 10)),
    accountingEngine: async (_: unknown, args: { knowledge?: string | null }, context: Context) =>
      loadAccountingEngine(context.supabase, args.knowledge || null),
    accountingSetup: async (_: unknown, __: unknown, context: Context) => {
      const view = await loadAccountingSetup(context.supabase);
      return { view, tabs: setupTabs(view) };
    },
  },
  Mutation: {
    bookAccountingWorkflow: async (_: unknown, args: { kind: string; input: unknown }, context: Context) => {
      try {
        const result = await bookWorkflow(context.supabase, workflowInput(args.kind, args.input), { userId: context.user?.id || null, today: new Date().toISOString().slice(0, 10) });
        return { ok: true, data: result, errors: [] };
      } catch (error) {
        const batch = error && typeof error === 'object' && 'batch' in error ? (error as { batch: unknown }).batch : null;
        return { ok: false, data: batch ? { batch } : null, errors: [mutationError(error)] };
      }
    },
    saveAccountingWorkflowDraft: (_: unknown, args: { kind: string; input: unknown; batchId?: string | null }, context: Context) =>
      attempt(async () => ({ batch: await saveWorkflowDraft(context.supabase, workflowInput(args.kind, args.input), { batchId: args.batchId, today: todayIso() }) })),
    requestAccountingWorkflowApproval: (_: unknown, args: { kind: string; input: unknown; batchId?: string | null; approverId?: string | null; note?: string | null }, context: Context) =>
      attempt(async () => ({ batch: await requestWorkflowApproval(context.supabase, workflowInput(args.kind, args.input), { batchId: args.batchId, approverId: args.approverId, note: args.note, today: todayIso() }) })),
    approveAccountingWorkflow: async (_: unknown, args: { batchId: string }, context: Context) => {
      try {
        return { ok: true, data: await approveWorkflow(context.supabase, args.batchId, { userId: context.user?.id || null, today: todayIso() }), errors: [] };
      } catch (error) {
        const batch = error && typeof error === 'object' && 'batch' in error ? (error as { batch: unknown }).batch : null;
        return { ok: false, data: batch ? { batch } : null, errors: [mutationError(error)] };
      }
    },
    sendBackAccountingWorkflow: (_: unknown, args: { batchId: string; note?: string | null }, context: Context) =>
      attempt(async () => ({ batch: await sendBackWorkflow(context.supabase, args.batchId, args.note || null) })),
    discardAccountingWorkflowDraft: (_: unknown, args: { batchId: string }, context: Context) =>
      attempt(async () => ({ batch: await discardWorkflowDraft(context.supabase, args.batchId) })),
    reopenAccountingWorkflow: (_: unknown, args: { batchId: string }, context: Context) =>
      attempt(async () => ({ batch: await reopenWorkflow(context.supabase, args.batchId) })),
    setAccountingWorkflowApproval: (_: unknown, args: { clientId: string; required: boolean }, context: Context) =>
      attempt(() => setWorkflowApproval(context.supabase, args.clientId, args.required)),
    rollBackAccountingWorkflow: async (_: unknown, args: { batchId: string; reason: string }, context: Context) => {
      try {
        return { ok: true, data: { batch: await rollBackWorkflow(context.supabase, args.batchId, args.reason, new Date().toISOString().slice(0, 10)) }, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [mutationError(error)] };
      }
    },
    rollBackAccountingTransaction: async (_: unknown, args: { cashFlowId: string; reason: string }, context: Context) => {
      try {
        const result = await rollBackTransaction(context.supabase, args.cashFlowId, args.reason, new Date().toISOString().slice(0, 10));
        if (result.bookedBy) {
          return { ok: false, data: result, errors: [{ field: null, message: `This cash flow was booked by "${result.bookedBy.title}". Roll back that booking: its cash flows go back together.`, code: 'BOOKED_BY_WORKFLOW' }] };
        }
        return { ok: true, data: result, errors: [] };
      } catch (error) {
        return { ok: false, data: null, errors: [mutationError(error)] };
      }
    },
    setAccountingCoverage: (
      _: unknown,
      args: { bookId: string; basis: string; mode: string; startsOn: string; positionId?: string | null; note?: string | null },
      context: Context,
    ) => change(context, 'accounting_set_coverage', {
      p_book_id: args.bookId, p_basis_code: args.basis, p_mode: args.mode, p_starts_on: args.startsOn,
      p_position_id: args.positionId || null, p_note: args.note || null,
    }),
    runAccounting: async (_: unknown, args: { bookId: string; basis?: string | null }, context: Context) => {
      // A run asked for while the client's engine is off would only be skipped: say so now.
      const engine = await loadAccountingEngine(context.supabase).catch(() => null);
      if (engine && !engine.on) return { ok: false, data: null, errors: [{ field: null, message: 'The accounting engine is off for this client. Turn it on at Accounting > Setup > Engine to run the books.', code: '55000' }] };
      return change(context, 'accounting_request_run', { p_book_id: args.bookId, p_basis_code: args.basis || null });
    },
    setAccountingEngine: (_: unknown, args: { on: boolean; note: string; cashWaitsForBankFrom?: string | null }, context: Context) =>
      change(context, 'accounting_set_engine', { p_on: args.on, p_note: args.note, p_cash_waits_for_bank_from: args.cashWaitsForBankFrom || null, p_client_id: null }),
    lockAccountingDay: (_: unknown, args: { bookId: string; basis: string; through: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_lock_day', { p_book_id: args.bookId, p_basis_code: args.basis, p_through: args.through, p_note: args.note || null }),
    // The figures a close certifies are read here, from the month's own books, never taken from the page.
    closeAccountingPeriod: async (_: unknown, args: { bookId: string; basis: string; periodEnd: string; action: string; note?: string | null }, context: Context) => {
      const action = String(args.action || '').toUpperCase();
      let figures: Record<string, unknown> = {};
      if (action === 'SUBMIT' || action === 'CLOSE') {
        try {
          const view = await loadAccountingBook(context.supabase, args.bookId, args.basis, `${args.periodEnd.slice(0, 8)}01`, args.periodEnd);
          const overview = accountingTabs(view).overview.data as { measures?: Parameters<typeof closeFigures>[0] } | null;
          figures = closeFigures(overview?.measures, { flags: Array.isArray(view.lastRun?.flags) ? view.lastRun!.flags.length : 0, entries: view.lastRun?.entries ?? null });
          // A holder's month waits for what it holds: each investee locked through the month end and its pickup booked.
          const waits = holderCloseRefusal(closeOrderStory(view.closeOrder), args.note);
          if (waits) return { ok: false, data: null, errors: [{ field: 'note', message: waits, code: '22023' }] };
        } catch (error) {
          return { ok: false, data: null, errors: [mutationError(error as { message: string; code?: string })] };
        }
      }
      return change(context, 'accounting_close_period', {
        p_book_id: args.bookId, p_basis_code: args.basis, p_period_end: args.periodEnd, p_action: action, p_note: args.note || null, p_figures: figures,
      });
    },
    confirmAgentNoticeFacility: (_: unknown, args: { id: string; securityId?: string | null }, context: Context) =>
      attempt(async () => ({ notice: await confirmNoticeFacility(context.supabase, args.id, args.securityId || null) })),
    correctAgentNotice: (_: unknown, args: { id: string; corrections: Record<string, unknown>; note?: string | null }, context: Context) =>
      attempt(async () => ({ notice: await correctNotice(context.supabase, args.id, (args.corrections || {}) as Parameters<typeof correctNotice>[2], args.note) })),
    decideAgentNotice: (_: unknown, args: { id: string; status: string; note?: string | null }, context: Context) =>
      attempt(async () => {
        if (!['FILED', 'REJECTED', 'RECEIVED'].includes(args.status)) throw Object.assign(new Error('Status is FILED, REJECTED or RECEIVED.'), { code: '22023' });
        return { notice: await decideNotice(context.supabase, args.id, args.status as 'FILED' | 'REJECTED' | 'RECEIVED', args.note) };
      }),
    draftFromAgentNotice: (_: unknown, args: Dates & { id: string }, context: Context) =>
      attempt(() => draftFromNotice(context.supabase, args.id, args)),
    postManualJournal: async (_: unknown, args: { bookId: string; date: string; description: string; lines: unknown; positionId?: string | null; options?: Record<string, unknown> | null }, context: Context) =>
      change(context, 'accounting_post_manual_journal', {
        p_book_id: args.bookId, p_date: args.date, p_description: args.description, p_lines: args.lines, p_position_id: args.positionId || null,
        p_options: await withCurrency(context, args.bookId, args.date, args.options),
      }),
    postManualJournals: async (_: unknown, args: { bookId: string; journals: unknown; file?: unknown }, context: Context) => {
      const journals = Array.isArray(args.journals) ? args.journals as Array<{ date?: string; options?: Record<string, unknown> | null }> : [];
      const day = journals.map((journal) => journal.date).filter(Boolean).sort().pop() || new Date().toISOString().slice(0, 10);
      const currency = (await withCurrency(context, args.bookId, String(day), null)).currency;
      return change(context, 'accounting_post_manual_journals', {
        p_book_id: args.bookId, p_journals: journals.map((journal) => ({ ...journal, options: { currency, ...(journal.options || {}) } })), p_file: args.file || {},
      });
    },
    reverseManualJournal: (_: unknown, args: { bookId: string; key: string; date: string; reason: string }, context: Context) =>
      change(context, 'accounting_reverse_manual_journal', { p_book_id: args.bookId, p_key: args.key, p_date: args.date, p_reason: args.reason }),
    saveJournalDraft: (_: unknown, args: { id?: string | null; bookId: string; date?: string | null; description?: string | null; lines: unknown; options?: unknown }, context: Context) =>
      change(context, 'accounting_save_journal_draft', {
        p_draft_id: args.id || null, p_book_id: args.bookId, p_date: args.date || null, p_description: args.description || '', p_lines: args.lines, p_options: args.options || {},
      }),
    discardJournalDraft: (_: unknown, args: { id: string }, context: Context) =>
      change(context, 'accounting_discard_journal_draft', { p_draft_id: args.id }),
    saveJournalTemplate: (_: unknown, args: { clientId: string; bookId?: string | null; name: string; description?: string | null; lines: unknown; options?: unknown }, context: Context) =>
      change(context, 'accounting_save_journal_template', {
        p_client_id: args.clientId, p_book_id: args.bookId || null, p_name: args.name, p_description: args.description || '', p_lines: args.lines, p_options: args.options || {},
      }),
    retireJournalTemplate: (_: unknown, args: { id: string }, context: Context) =>
      change(context, 'accounting_retire_journal_template', { p_template_id: args.id }),
    addJournalDocument: (_: unknown, args: { bookId: string; key?: string | null; draftId?: string | null; storagePath: string; fileName: string; contentType?: string | null; sizeBytes?: number | null }, context: Context) =>
      change(context, 'accounting_add_journal_document', {
        p_book_id: args.bookId, p_journal_key: args.key || null, p_draft_id: args.draftId || null, p_storage_path: args.storagePath, p_file_name: args.fileName,
        p_content_type: args.contentType || null, p_size_bytes: args.sizeBytes == null ? null : Math.round(args.sizeBytes),
      }),
    setJournalApprovalOver: (_: unknown, args: { clientId: string; amount?: number | null }, context: Context) =>
      change(context, 'accounting_set_journal_approval_over', { p_client_id: args.clientId, p_amount: args.amount ?? null }),
    setJournalSchedule: async (_: unknown, args: { bookId: string; name: string; kind: string; debitAccount: string; creditAccount: string; amount: number; frequency: string; startsOn: string; endsOn?: string | null; options?: Record<string, unknown> | null }, context: Context) =>
      change(context, 'accounting_set_journal_schedule', {
        p_book_id: args.bookId, p_name: args.name, p_kind: args.kind, p_debit_account: args.debitAccount, p_credit_account: args.creditAccount, p_amount: args.amount,
        p_frequency: args.frequency, p_starts_on: args.startsOn, p_ends_on: args.endsOn || null, p_options: await withCurrency(context, args.bookId, args.startsOn, args.options),
      }),
    decideJournalSchedule: (_: unknown, args: { id: string; approve: boolean; note?: string | null }, context: Context) =>
      change(context, 'accounting_decide_journal_schedule', { p_schedule_id: args.id, p_approve: args.approve, p_note: args.note || null }),
    endJournalSchedule: (_: unknown, args: { id: string; endsOn: string; reason: string }, context: Context) =>
      change(context, 'accounting_end_journal_schedule', { p_schedule_id: args.id, p_ends_on: args.endsOn, p_reason: args.reason }),
    bookDueSchedules: (_: unknown, args: { bookId?: string | null; through?: string | null }, context: Context) =>
      change(context, 'accounting_book_due_schedules', { p_book_id: args.bookId || null, p_through: args.through || null }),
    decidePendingPosting: (_: unknown, args: { id: string; action: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_decide_pending_posting', { p_id: args.id, p_action: String(args.action || '').toUpperCase(), p_note: args.note || null }),
    decideManualJournal: (_: unknown, args: { bookId: string; key: string; approve: boolean; note?: string | null }, context: Context) =>
      change(context, 'accounting_decide_manual_journal', { p_book_id: args.bookId, p_key: args.key, p_approve: args.approve, p_note: args.note || null }),
    voidManualJournal: (_: unknown, args: { bookId: string; key: string; reason: string }, context: Context) =>
      change(context, 'accounting_void_manual_journal', { p_book_id: args.bookId, p_key: args.key, p_reason: args.reason }),
    setFundBook: (_: unknown, args: { bookId: string; parts: unknown; startsOn: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_set_fund_book', { p_book_id: args.bookId, p_parts: args.parts, p_starts_on: args.startsOn, p_note: args.note || null }),
    mapAdminAccount: (_: unknown, args: { bookId: string; adminAccount: string; account: string; everyBook?: boolean | null }, context: Context) =>
      change(context, 'accounting_map_admin_account', { p_book_id: args.bookId, p_admin_account: args.adminAccount, p_account_code: args.account, p_every_book: args.everyBook !== false }),
    setExternalLedger: (_: unknown, args: { bookId: string; code: string; name: string; grain?: string | null }, context: Context) =>
      change(context, 'accounting_set_external_ledger', { p_book_id: args.bookId, p_code: args.code, p_name: args.name, p_grain: args.grain || 'SUMMARY' }),
    loadExternalAccounts: (_: unknown, args: { bookId: string; ledgerId: string; accounts: unknown }, context: Context) =>
      change(context, 'accounting_load_external_accounts', { p_book_id: args.bookId, p_ledger_id: args.ledgerId, p_accounts: args.accounts }),
    setGlEntity: (_: unknown, args: { bookId: string; ledgerId: string; entity: string }, context: Context) =>
      change(context, 'accounting_set_gl_entity', { p_book_id: args.bookId, p_ledger_id: args.ledgerId, p_their_entity: args.entity }),
    setGlMapping: (_: unknown, args: { bookId: string; ledgerId: string; account: string; theirAccount: string; validFrom?: string | null; everyBook?: boolean | null }, context: Context) =>
      change(context, 'accounting_set_gl_mapping', { p_book_id: args.bookId, p_ledger_id: args.ledgerId, p_account_code: args.account, p_their_account: args.theirAccount, p_valid_from: args.validFrom || null, p_every_book: args.everyBook !== false }),
    buildGlBatch: (_: unknown, args: { bookId: string; basis: string; ledgerId: string; through: string }, context: Context) =>
      change(context, 'accounting_build_gl_batch', { p_book_id: args.bookId, p_basis_code: args.basis, p_ledger_id: args.ledgerId, p_through: args.through }),
    markGlBatch: (_: unknown, args: { batchId: string; status: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_mark_gl_batch', { p_batch_id: args.batchId, p_status: args.status, p_note: args.note || null }),
    loadAdminEntries: (_: unknown, args: { bookId: string; file: unknown; entries: unknown; checkOnly?: boolean | null }, context: Context) =>
      change(context, 'accounting_load_admin_entries', { p_book_id: args.bookId, p_file: args.file, p_entries: args.entries, p_check_only: Boolean(args.checkOnly) }),
    setEntityHolding: (_: unknown, args: { bookId: string; investeeId: string; method: string; share: number; startsOn: string; note?: string | null }, context: Context) =>
      change(context, 'accounting_set_holding', { p_holder_book_id: args.bookId, p_investee_book_id: args.investeeId, p_method: args.method, p_share: args.share, p_starts_on: args.startsOn, p_note: args.note || null }),
    // The pickup is worked out here, from the investee's own figures, never taken from the page.
    postEntityPickup: (_: unknown, args: { bookId: string; investeeId: string; basis: string; from: string; to: string; capital?: number | null }, context: Context) =>
      bookPickup(context, args.bookId, args.investeeId, args.basis, args.from, args.to, args.capital ?? null),
    // Every pickup in the fund's family that is ready for the period: the investee is locked and the holder has not picked it up.
    // Each is worked out and booked as postEntityPickup would; one that is refused is reported and does not stop the rest.
    postReadyPickups: async (_: unknown, args: { bookId: string; basis: string; from: string; to: string }, context: Context) => {
      const { data, error } = await context.supabase.rpc('accounting_close_order', { p_book_id: args.bookId, p_basis_code: args.basis, p_to: args.to });
      if (error) return { ok: false, data: null, errors: [mutationError(error)] };
      const read = data as CloseOrderRead;
      const names = new Map((await loadEntityStates(context.supabase, read.entities.filter((row) => row.canSee !== false).map((row) => row.id))).map((row) => [row.id, row.entity_name || row.entity_code]));
      const story = closeOrderStory({ ...read, entities: read.entities.map((row) => ({ ...row, name: names.get(row.id) })) });
      if (!story || !story.readyPickups.length) return { ok: false, data: null, errors: [{ field: null, message: 'No pickup is ready: each waits for the entity held to be locked through the end day, or is already booked.', code: '22023' }] };
      const booked: Array<{ holder: string; investee: string; waits?: boolean }> = [];
      const refused: Array<{ holder: string; investee: string; message: string }> = [];
      for (const item of story.readyPickups) {
        const result = await bookPickup(context, item.holderId, item.investeeId, args.basis, args.from, args.to, null);
        if (result.ok) booked.push({ holder: item.holder, investee: item.investee, ...((result.data as { status?: string } | null)?.status === 'PROPOSED' ? { waits: true } : {}) });
        else refused.push({ holder: item.holder, investee: item.investee, message: result.errors[0]?.message || 'It was refused.' });
      }
      if (!booked.length) return { ok: false, data: null, errors: [{ field: null, message: `${refused[0].holder} from ${refused[0].investee}: ${refused[0].message}`, code: '22023' }] };
      return { ok: true, data: { booked, refused }, errors: [] };
    },
    setFundClass: (_: unknown, args: { bookId: string; input: unknown }, context: Context) =>
      change(context, 'accounting_set_fund_class', { p_book_id: args.bookId, p_class: args.input }),
    setFundInterest: (_: unknown, args: { bookId: string; input: unknown }, context: Context) =>
      change(context, 'accounting_set_interest', { p_book_id: args.bookId, p_interest: args.input }),
    // A capital event is checked here against the owners' records as they stand, and a call or distribution
    // given as one amount is shared among the owners here, never on the page.
    postCapitalEvent: async (_: unknown, args: { bookId: string; kind: string; date: string; amount?: number | null; lines?: Array<{ interest: string; amount: number }> | null; detail?: Record<string, unknown> | null; key?: string | null }, context: Context) => {
      const kind = String(args.kind || '').toUpperCase() as CapitalEventKind;
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await context.supabase.rpc('accounting_capital', { p_book_id: args.bookId, p_basis_code: 'GAAP', p_from: today, p_to: today });
      if (error) return { ok: false, data: null, errors: [mutationError(error)] };
      const read = data as CapitalRead;
      // Replacing an event: judge the new one against the records without the old.
      const story = capitalStory({ ...read, events: read.events.filter((event) => event.key !== args.key) });
      if (!story) return { ok: false, data: null, errors: [{ field: null, message: 'The owners of this book could not be read.', code: 'P0002' }] };
      const detail = { ...(args.detail || {}) } as Record<string, unknown> & { outsideCommitment?: boolean; classCodes?: string[] | null };
      let lines = (args.lines || []).map((line) => ({ interest: String(line.interest).toUpperCase(), amount: Number(line.amount) || 0 })).filter((line) => line.amount !== 0);
      if (!lines.length && (kind === 'CALL' || kind === 'DISTRIBUTION') && Number(args.amount) > 0) {
        const shared = shareCapitalEvent(kind, Number(args.amount), story, { classCodes: detail.classCodes || null, outsideCommitment: Boolean(detail.outsideCommitment) });
        if (shared.short > 0) return { ok: false, data: null, errors: [{ field: 'amount', message: `That is ${shared.short.toFixed(2)} more than the owners have left to call. Call less, or mark it as outside commitment.`, code: '22023' }] };
        if (!shared.lines.length) return { ok: false, data: null, errors: [{ field: 'amount', message: 'No owner with a commitment takes part in this, so there is nobody to share it among.', code: '22023' }] };
        lines = shared.lines.map((line) => ({ interest: line.interest, amount: line.amount }));
        detail.sharedBy = 'Commitment in force';
      }
      // Units are worked out here from the price a unit, never taken from the page.
      delete detail.units;
      if (kind === 'CALL' || kind === 'DISTRIBUTION') {
        const units = unitsDealt(lines, story, Number(detail.unitPrice) || 0);
        if (units) detail.units = units; else delete detail.unitPrice;
      }
      const refusal = capitalEventRefusal(kind, lines, story, detail as { outsideCommitment?: boolean; from?: string; to?: string; fraction?: number; units?: Record<string, number> | null });
      if (refusal) return { ok: false, data: null, errors: [{ field: null, message: refusal, code: '22023' }] };
      return change(context, 'accounting_post_capital_event', { p_book_id: args.bookId, p_kind: kind, p_date: args.date, p_lines: lines, p_detail: detail, p_key: args.key || null });
    },
    // An investor close is worked out here from the owners' records, never taken from the page, and booked whole.
    postInvestorClose: async (_: unknown, args: { bookId: string; date: string; admissions: Array<{ interest: string; amount: number }>; rate?: number | null; interestTo?: string | null; feeCatchUp?: boolean | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('accounting_capital', { p_book_id: args.bookId, p_basis_code: 'GAAP', p_from: args.date, p_to: args.date });
      if (error) return { ok: false, data: null, errors: [mutationError(error)] };
      const story = capitalStory(data as CapitalRead);
      if (!story) return { ok: false, data: null, errors: [{ field: null, message: 'The owners of this book could not be read.', code: 'P0002' }] };
      const close = investorClose({
        date: args.date, rate: Math.max(0, Number(args.rate) || 0), interestTo: args.interestTo === 'FUND' ? 'FUND' : 'EARLIER_OWNERS', feeCatchUp: Boolean(args.feeCatchUp),
        owners: story.interests.filter((row) => row.status === 'ACTIVE').map((row) => ({ code: row.code, owner: row.owner, commitment: row.commitment, calledInside: row.calledInside, feeRate: row.feeRate })),
        admissions: (args.admissions || []).map((row) => ({ interest: String(row.interest).toUpperCase(), amount: Number(row.amount) || 0 })),
        calls: story.calls, firstClose: story.firstClose,
      });
      if (!close.canBook) return { ok: false, data: null, errors: [{ field: null, message: close.problems[0] || 'The close books nothing.', code: '22023' }] };
      return change(context, 'accounting_post_investor_close', {
        p_book_id: args.bookId, p_date: args.date,
        p_events: close.events.map((event) => ({ kind: event.kind, lines: event.lines, detail: event.detail })),
        p_detail: { rate: close.rate, interestTo: close.interestTo, commitmentAfter: close.totals.commitmentAfter, interest: close.totals.interest, feeCatchUp: close.totals.feeCatchUp },
      });
    },
    setCarryTerms: (_: unknown, args: { bookId: string; input: unknown }, context: Context) =>
      change(context, 'accounting_set_carry_terms', { p_book_id: args.bookId, p_terms: args.input }),
    // The accrual is worked out here from the owners' records and the fund's terms, never taken from the page.
    postFundAccrual: async (_: unknown, args: { bookId: string; kind: string; basis: string; from: string; to: string }, context: Context) => {
      const period = { p_book_id: args.bookId, p_basis_code: args.basis, p_from: args.from, p_to: args.to };
      const [capital, fees] = await Promise.all([context.supabase.rpc('accounting_capital', period), context.supabase.rpc('accounting_fees_and_carry', period)]);
      if (capital.error || fees.error) return { ok: false, data: null, errors: [mutationError((capital.error || fees.error)!)] };
      const story = feesAndCarryStory(fees.data as FeesCarryRead, capital.data as CapitalRead);
      if (!story) return { ok: false, data: null, errors: [{ field: null, message: 'The fund\'s fees and carry could not be read.', code: 'P0002' }] };
      const carry = String(args.kind).toUpperCase() === 'CARRY';
      if (carry && !story.carry.worked) return { ok: false, data: null, errors: [{ field: null, message: story.carry.waitingOn || 'There is no carry to accrue.', code: '22023' }] };
      return change(context, 'accounting_post_fund_accrual', {
        p_book_id: args.bookId, p_kind: carry ? 'CARRY' : 'MANAGEMENT_FEE', p_from: args.from, p_period_end: args.to,
        p_amount: carry ? story.carry.change : story.fee.byTerms,
        p_detail: carry
          ? { basis: args.basis, earned: story.carry.worked!.earned, accruedBefore: story.carry.accruedBefore, payingNetAssets: story.carry.payingNetAssets, tiers: story.carry.worked!.tiers }
          : { basis: args.basis, owners: story.fee.owners.map((row) => ({ interest: row.code, fee: row.fee })) },
      });
    },
    // The shares are worked out here from the owners' records and the ledger, never taken from the page.
    keepOwnerAllocation: async (_: unknown, args: { bookId: string; basis: string; from: string; to: string }, context: Context) => {
      const period = { p_book_id: args.bookId, p_basis_code: args.basis, p_from: args.from, p_to: args.to };
      const [capital, kept] = await Promise.all([context.supabase.rpc('accounting_capital', period), context.supabase.rpc('accounting_owner_allocations', period)]);
      if (capital.error || kept.error) return { ok: false, data: null, errors: [mutationError((capital.error || kept.error)!)] };
      const story = capitalAccountsStory(capital.data as CapitalRead, kept.data as OwnerAllocationsRead);
      if (!story?.toKeep) return { ok: false, data: null, errors: [{ field: null, message: 'Every day of the period already has a kept allocation.', code: '22023' }] };
      if (story.toKeep.waitingOn) return { ok: false, data: null, errors: [{ field: null, message: story.toKeep.waitingOn, code: '22023' }] };
      return change(context, 'accounting_keep_owner_allocation', {
        p_book_id: args.bookId, p_basis_code: args.basis, p_from: story.toKeep.from, p_period_end: story.toKeep.to, p_lines: story.toKeep.lines,
        p_detail: { key: story.toKeep.key },
      });
    },
    cancelOwnerAllocation: (_: unknown, args: { bookId: string; basis: string; periodEnd: string; reason: string }, context: Context) =>
      change(context, 'accounting_cancel_owner_allocation', { p_book_id: args.bookId, p_basis_code: args.basis, p_period_end: args.periodEnd, p_reason: args.reason }),
    cancelCapitalEvent: (_: unknown, args: { bookId: string; key: string; reason: string }, context: Context) =>
      change(context, 'accounting_cancel_capital_event', { p_book_id: args.bookId, p_key: args.key, p_reason: args.reason }),
    setAccountingPolicy: (
      _: unknown,
      args: { basis: string; key: string; value: string; bookId?: string | null; positionId?: string | null; validFrom?: string | null; securityId?: string | null },
      context: Context,
    ) => change(context, 'accounting_set_policy', {
      p_basis_code: args.basis, p_policy_key: args.key, p_value: args.value,
      p_book_id: args.bookId || null, p_position_id: args.positionId || null, p_valid_from: args.validFrom || null,
      p_security_id: args.securityId || null,
    }),
  },
};
