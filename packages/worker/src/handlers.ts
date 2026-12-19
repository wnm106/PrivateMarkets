import type { SupabaseClient } from '@supabase/supabase-js';
import { ENGINE_OFF, engineState, runBook, runCoveredBooks } from '@tapestrai/graphql/src/lib/accounting/run';
import { jobScopeProblem, jobType } from '@tapestrai/graphql/src/lib/job-types';
import { profileData, saveDataProfile } from '@tapestrai/mcp-server/src/tools/dq-profile-tools';
import { mapFileLoader } from './feed-loader';
import { notifyDeliverHandler } from './notify';
import { portalCodeHandler } from './portal-code';
import { assistantBriefHandler, assistantSweepHandler, assistantWatchHandler, workflowReviewsDueHandler } from './assistant';
import { documentProcessHandler } from './documents';
import { documentAnalyzeHandler } from './document-analysis-job';
import { documentDraftHandler } from './document-draft-job';
import { emailScreenHandler, scannerFromEnv } from './email';
import { connectionCheckHandler, feedCheckHandler, feedPollHandler } from './feeds';
import { loadPromoteHandler, loadStageHandler } from './loads';
import { narrativeRunHandler } from './narratives';
import { JobError, type JobHandler, type JobRun } from './worker';
import { workflowTools } from './workflow/tools';
import { briefWriterDeps, engineDeps, toolEnv, workflowAdvanceHandler, workflowStartHandler, workflowTriggersHandler } from './workflow/handlers';

/**
 * One handler per job type in packages/graphql/src/lib/job-types.ts.
 *
 * Handlers use the service-role client, which has no signed-in user. Reports
 * that decide access from who is signed in (the data quality dashboard, stale
 * attributes) are reached through job_run_* functions, which run them as the
 * job's owner. See supabase/migrations/20261114200000_job_run_as.sql.
 */

function wholeNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function isoDate(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;
}

/** Drains the calculated attribute queue a batch at a time. */
export function calcProcessHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const limit = wholeNumber(run.payload.limit, 500, 1, 5000);
    const maxRounds = wholeNumber(run.payload.maxRounds, 20, 1, 200);
    let processed = 0;
    let failed = 0;
    let pending = 0;
    let rounds = 0;
    for (;;) {
      const { data, error } = await supabase.rpc('process_calculated_attributes', { p_limit: limit });
      if (error) throw new Error(error.message);
      const round = (data || {}) as { processed?: number; failed?: number; pending?: number };
      const done = Number(round.processed) || 0;
      processed += done;
      failed += Number(round.failed) || 0;
      pending = Number(round.pending) || 0;
      rounds += 1;
      // Stop when the queue is empty, when a round made no progress (what is left
      // keeps failing), or at the round limit. The next run picks up the rest.
      if (pending === 0 || done === 0 || rounds >= maxRounds) break;
    }
    return { processed, failed, pending, rounds };
  };
}

interface RuleOutcome {
  ruleCode: string;
  runId: string | null;
  status: string | null;
  results: number;
  breaches: number;
}

/**
 * The entity types a run is aimed at and the records of each. A type with no ids
 * means every record of it; no entry at all means the run is not narrowed.
 */
function readComplianceTargets(raw: unknown): Map<string, string[] | null> {
  const targets = new Map<string, string[] | null>();
  if (!Array.isArray(raw)) return targets;
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const domainCode = String((entry as { domainCode?: unknown }).domainCode ?? '').trim().toUpperCase();
    if (!domainCode) continue;
    const rawIds = (entry as { entityIds?: unknown }).entityIds;
    const ids = Array.isArray(rawIds)
      ? [...new Set(rawIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map((id) => id.trim()))]
      : [];
    const previous = targets.get(domainCode);
    if (ids.length === 0 || previous === null) {
      // No ids means every record; "every record" wins over any ids given for the type.
      targets.set(domainCode, null);
    } else if (previous === undefined) {
      targets.set(domainCode, ids);
    } else {
      targets.set(domainCode, [...new Set([...previous, ...ids])]);
    }
  }
  return targets;
}

/**
 * Scores compliance rules. payload.ruleCodes picks rules; without it every
 * active rule the run's client can use is scored (shared rules, plus the
 * client's own). payload.asOfDate defaults to today. payload.targets narrows the
 * run to some entity types, and to some records of them: a target with no
 * entityIds scores every record of that type, one with ids scores only those.
 */
export function complianceEvaluateHandler(supabase: SupabaseClient, now: () => Date = () => new Date()): JobHandler {
  return async (run: JobRun) => {
    const compliance = supabase.schema('compliance');
    const asOfDate = isoDate(run.payload.asOfDate) || now().toISOString().slice(0, 10);
    if (run.payload.asOfDate !== undefined && run.payload.asOfDate !== null && !isoDate(run.payload.asOfDate)) {
      throw new JobError('asOfDate must be a date written as YYYY-MM-DD.');
    }
    const knowledgeDate = typeof run.payload.knowledgeDate === 'string' && run.payload.knowledgeDate.trim()
      ? run.payload.knowledgeDate.trim()
      : null;
    const requested = Array.isArray(run.payload.ruleCodes)
      ? run.payload.ruleCodes.filter((code): code is string => typeof code === 'string' && code.trim() !== '').map((code) => code.trim())
      : [];
    const targetMap = readComplianceTargets(run.payload.targets);
    const narrowed = targetMap.size > 0;

    const { data: ruleRows, error: ruleError } = await compliance.from('rules').select('rule_code, client_id, anchor_domain_code').eq('is_active', true);
    if (ruleError) throw new Error(ruleError.message);
    // A shared rule runs for a client; a narrowing target keeps only the entity types it names.
    const usable = (ruleRows || []).filter((rule) =>
      (!rule.client_id || !run.clientId || rule.client_id === run.clientId)
      && (!narrowed || targetMap.has(String(rule.anchor_domain_code || '').toUpperCase())),
    );
    const usableCodes = new Set(usable.map((rule) => String(rule.rule_code)));

    const unknown = requested.filter((code) => !usableCodes.has(code));
    if (unknown.length > 0) {
      throw new JobError(narrowed
        ? `These rules are not active for this client under the run's entity types: ${unknown.join(', ')}.`
        : `These rules are not active or not available to this client: ${unknown.join(', ')}.`);
    }
    const codes = requested.length > 0 ? requested : [...usableCodes].sort();
    if (codes.length === 0) return { asOfDate, evaluated: 0, breaches: 0, rules: [] };

    // A code names a rule within one client (shared rules have none). Each rule is
    // run in its own client, so two clients' rules with one code are both scored.
    const targets = usable
      .filter((rule) => codes.includes(String(rule.rule_code)))
      .map((rule) => ({
        ruleCode: String(rule.rule_code),
        clientId: (rule.client_id as string | null) ?? null,
        anchorDomain: String(rule.anchor_domain_code || '').toUpperCase(),
      }))
      .sort((left, right) => left.ruleCode.localeCompare(right.ruleCode) || String(left.clientId).localeCompare(String(right.clientId)));

    const outcomes: RuleOutcome[] = [];
    const errors: string[] = [];
    for (const { ruleCode, clientId, anchorDomain } of targets) {
      // null (a type named without ids) scores every anchor of the type; an array
      // scores only those records. When the run is not narrowed, score every anchor.
      const anchorIds = narrowed ? (targetMap.get(anchorDomain) ?? null) : null;
      const { data: runId, error } = await compliance.rpc('evaluate_rule_scoped', {
        p_rule_code: ruleCode,
        p_as_of_date: asOfDate,
        ...(knowledgeDate ? { p_knowledge_date: knowledgeDate } : {}),
        p_client_id: clientId,
        p_anchor_ids: anchorIds,
      });
      if (error || !runId) {
        errors.push(`${ruleCode}: ${error?.message || 'no run was recorded'}`);
        continue;
      }
      const { data: row } = await compliance
        .from('rule_evaluation_runs')
        .select('run_status, result_count, breach_count, error_message')
        .eq('id', runId)
        .maybeSingle();
      if (row?.run_status === 'FAILED') {
        errors.push(`${ruleCode}: ${row.error_message || 'the evaluation failed'}`);
        continue;
      }
      outcomes.push({
        ruleCode,
        runId: String(runId),
        status: row?.run_status ?? null,
        results: Number(row?.result_count) || 0,
        breaches: Number(row?.breach_count) || 0,
      });
    }

    if (errors.length > 0) {
      // Not retried: the rules that did score would be scored a second time.
      throw new JobError(`${errors.length} of ${codes.length} rules could not be scored. ${errors.join('; ')}`);
    }
    return {
      asOfDate,
      evaluated: outcomes.length,
      breaches: outcomes.reduce((sum, outcome) => sum + outcome.breaches, 0),
      rules: outcomes,
    };
  };
}

/**
 * Data loaders were replaced by feeds (see feeds.ts). A loader run fails with
 * that message and marks the loader, so the screen never shows a load that did not happen.
 *
 * A loader has no client: the table is shared by every client, and row security
 * lets only a tenant admin change it. The worker's key is not held to row
 * security, so the same rule is applied here. The loader is marked only when a
 * tenant admin queued the run. Anyone else's run fails with the same message
 * and leaves the shared row as it was.
 */
export function loaderRunHandler(supabase: SupabaseClient, now: () => Date = () => new Date()): JobHandler {
  return async (run) => {
    const loaderId = typeof run.payload.loaderId === 'string' ? run.payload.loaderId : '';
    if (!loaderId) throw new JobError('The job has no loaderId.');
    const reason = 'Data loaders were replaced by feeds. Set this file up under Admin, Feeds.';
    if (run.requestedBy && (await isTenantAdmin(supabase, run.requestedBy))) {
      const { error } = await supabase
        .schema('entity_instances')
        .from('data_loaders')
        .update({ loader_status: 'FAILED', last_run_at: now().toISOString(), last_run_result: { runId: run.id, error: reason } })
        .eq('id', loaderId);
      if (error) throw new Error(error.message);
    }
    throw new JobError(reason);
  };
}

/** Whether this person is active platform staff now. workflow_worker_person answers for any client, or none. */
async function isTenantAdmin(supabase: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('workflow_worker_person', { p_user_id: userId, p_client_id: null, p_permissions: [] });
  if (error) throw new Error(error.message);
  return (data as { tenantAdmin?: boolean } | null)?.tenantAdmin === true;
}

/** A database refusal that another attempt cannot change: no owner, or the owner lost access. */
function ownerProblem(error: { code?: string; message: string }): boolean {
  return error.code === '42501' || error.code === '22023';
}

function domainCode(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : null;
}

/** The data quality dashboard's headline figures for the run's client, read as the job's owner. */
export function dqScanHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const { data, error } = await supabase.rpc('job_run_dq_scan', {
      p_user_id: run.requestedBy,
      p_client_id: run.clientId,
      p_domain_code: domainCode(run.payload.domainCode),
    });
    if (error) {
      if (ownerProblem(error)) throw new JobError(error.message);
      throw new Error(error.message);
    }
    return (data || {}) as Record<string, unknown>;
  };
}

/**
 * A data profile of the run's client (docs/DATA_PATTERNS.md): every attribute of every
 * record type, read as the client's workflow service account through the shared value
 * reader, as of payload.asOf and as known at payload.knowledge. Stores the findings.
 */
export function dqProfileHandler(clientFor: (clientId: string) => Promise<SupabaseClient>): JobHandler {
  return async (run) => {
    if (!run.clientId) throw new JobError('A data profile is for one client.');
    const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const session = await clientFor(run.clientId);
    const outcome = await profileData(session, { asOf: pick(run.payload.asOf), knowledge: pick(run.payload.knowledge) });
    const saved = await saveDataProfile(session, run.clientId, outcome, { jobRunId: run.id, requestedBy: run.requestedBy });
    return { runId: saved?.runId ?? null, recordTypes: outcome.recordTypes, records: outcome.records, findings: outcome.findings.length, open: saved?.open ?? null, gone: saved?.gone ?? null };
  };
}

/** Counts prevailing values not received for payload.olderThanDays (default 30), read as the job's owner. */
export function staleScanHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const { data, error } = await supabase.rpc('job_run_stale_scan', {
      p_user_id: run.requestedBy,
      p_client_id: run.clientId,
      p_older_than_days: wholeNumber(run.payload.olderThanDays, 30, 1, 3650),
      p_domain_code: domainCode(run.payload.domainCode),
    });
    if (error) {
      if (ownerProblem(error)) throw new JobError(error.message);
      throw new Error(error.message);
    }
    return (data || {}) as Record<string, unknown>;
  };
}

/**
 * Runs the investment ledger (docs/INVESTMENT_ACCOUNTING.md) for every book the
 * client accounts for, or payload.bookId and payload.basis. A book of another
 * client is never run: the books come from the run's own client.
 */
export function accountingProcessHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    if (!run.clientId) throw new JobError('Running the books is for one client.');
    const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    // A client whose accounting engine is off has no books to run (docs/CASH_POSTING.md): say so and do nothing.
    const engine = await engineState(supabase, run.clientId, null);
    if (!engine.on) return { books: [], ran: 0, skipped: ENGINE_OFF };
    const books = await runCoveredBooks(supabase, run.clientId, { bookId: pick(run.payload.bookId), basis: pick(run.payload.basis) }, { jobRunId: run.id });
    if (pick(run.payload.bookId) && !books.length) throw new JobError('That book is not accounted for by this client on that basis.');
    return { books, ran: books.filter((book) => book.runId).length };
  };
}

/**
 * The books as known at an earlier instant, for one book and basis (accounting_request_known_run queues it
 * when someone reads the Accounting page or asks the assistant with a past Known date). Works them out beside
 * the live books and changes nothing live; then drops as-known runs more than seven days old.
 */
export function accountingAsKnownHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    if (!run.clientId) throw new JobError('The books as known at a time are for one client.');
    const pick = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
    const bookId = pick(run.payload.bookId);
    const basis = pick(run.payload.basis);
    const knowledge = pick(run.payload.knowledge);
    if (!bookId || !basis || !knowledge) throw new JobError('Give the book, the basis and the time the books are known at.');
    const summary = await runBook(supabase, bookId, basis, { knowledge, jobRunId: run.id });
    const { data: pruned, error } = await supabase.rpc('accounting_prune_known_runs', { p_days: 7 });
    if (error) throw new Error(error.message);
    return { ...summary, pruned };
  };
}

/**
 * Queues a run of each book whose records changed since the watch last looked (job_run_accounting_watch,
 * supabase/migrations/20261213130000_accounting_watch.sql). Every minute, from a platform schedule.
 */
export function accountingWatchHandler(supabase: SupabaseClient): JobHandler {
  return async () => {
    const { data, error } = await supabase.rpc('job_run_accounting_watch');
    if (error) throw new Error(error.message);
    return data as Record<string, unknown>;
  };
}

/**
 * Reads what changed on the attributes and links compliance rules read, marks the results it
 * touches stale, and queues a scoped compliance.evaluate for them. See docs/COMPLIANCE_WATCH.md.
 */
export function complianceWatchHandler(supabase: SupabaseClient): JobHandler {
  return async () => {
    const { data, error } = await supabase.rpc('job_run_compliance_watch');
    if (error) throw new Error(error.message);
    return data as Record<string, unknown>;
  };
}

/**
 * Keeps the kept answers people asked for in the last 7 days ready (kept.warm,
 * supabase/migrations/20270630100000_kept_warm.sql). Every minute, from a platform schedule.
 */
export function keptWarmHandler(supabase: SupabaseClient): JobHandler {
  return async (run) => {
    const { data, error } = await supabase.rpc('job_run_kept_warm', {
      p_budget_ms: wholeNumber(run.payload.budgetMs, 20000, 1000, 45000),
      p_limit: wholeNumber(run.payload.limit, 12, 1, 50),
    });
    if (error) throw new Error(error.message);
    return (data || {}) as Record<string, unknown>;
  };
}

/**
 * Connectors refuse private and loopback addresses. FEED_ALLOW_PRIVATE_HOSTS=true
 * lifts that, for testing against a server on this machine. Never set it where
 * the worker can reach an internal network.
 */
function connectorOptions() {
  return { allowPrivate: process.env.FEED_ALLOW_PRIVATE_HOSTS === 'true' };
}

/**
 * Holds a run to the rule the API applies when a job is queued: a platform job
 * has no client and is queued by platform staff, and a client job has a client.
 * job_enqueue can be called without the API, by anyone who may manage jobs for
 * a client, so a run can reach the worker that the API would have refused.
 *
 * A platform job reads or writes every client, so it is not run when it names
 * a client, or when the person behind it is not platform staff now. A platform
 * run with no person behind it was queued by the system (a migration's
 * schedule, or a database trigger) and runs.
 */
export function scoped(supabase: SupabaseClient, handler: JobHandler): JobHandler {
  return async (run, job) => {
    const problem = jobScopeProblem(run.jobType, run.clientId);
    if (problem) throw new JobError(problem);
    const type = jobType(run.jobType);
    if (type?.scope === 'PLATFORM' && run.requestedBy && !(await isTenantAdmin(supabase, run.requestedBy))) {
      throw new JobError(`${type.label} is a platform job, and the person it runs for is not platform staff.`);
    }
    return handler(run, job);
  };
}

export function buildHandlers(supabase: SupabaseClient): Record<string, JobHandler> {
  // One set of tools: workflow steps and the morning brief share the service-account sessions.
  const tools = workflowTools(supabase, toolEnv());
  const handlers: Record<string, JobHandler> = {
    'dq.scan': dqScanHandler(supabase),
    'dq.profile': dqProfileHandler((clientId) => tools.clientFor(clientId)),
    'stale.scan': staleScanHandler(supabase),
    'accounting.process': accountingProcessHandler(supabase),
    'accounting.as_known': accountingAsKnownHandler(supabase),
    'accounting.watch': accountingWatchHandler(supabase),
    'calc.process': calcProcessHandler(supabase),
    'compliance.evaluate': complianceEvaluateHandler(supabase),
    'compliance.watch': complianceWatchHandler(supabase),
    'kept.warm': keptWarmHandler(supabase),
    'loader.run': loaderRunHandler(supabase),
    'feed.poll': feedPollHandler({ supabase, loadFile: mapFileLoader(supabase), http: connectorOptions() }),
    'feed.check': feedCheckHandler({ supabase }),
    'connection.check': connectionCheckHandler({ supabase, http: connectorOptions() }),
    'assistant.sweep': assistantSweepHandler(supabase),
    'assistant.brief': assistantBriefHandler(supabase, briefWriterDeps(tools)),
    'assistant.watch': assistantWatchHandler(supabase),
    'workflow.reviews_due': workflowReviewsDueHandler(supabase),
    'notify.deliver': notifyDeliverHandler(supabase),
    'workflow.portal_code': portalCodeHandler(supabase),
    'document.process': documentProcessHandler(supabase),
    'document.analyze': documentAnalyzeHandler(supabase),
    'document.draft': documentDraftHandler(supabase),
    'email.screen': emailScreenHandler({ supabase, scan: scannerFromEnv(), requireScan: process.env.EMAIL_REQUIRE_SCAN === 'true' }),
    'workflow.advance': workflowAdvanceHandler(engineDeps(supabase, tools)),
    'workflow.start': workflowStartHandler(supabase),
    'workflow.triggers': workflowTriggersHandler(supabase),
    'load.stage': loadStageHandler(supabase),
    'load.promote': loadPromoteHandler(supabase),
    'narrative.run': narrativeRunHandler({ supabase, clientFor: (clientId) => tools.clientFor(clientId) }),
  };
  return Object.fromEntries(Object.entries(handlers).map(([code, handler]) => [code, scoped(supabase, handler)]));
}
