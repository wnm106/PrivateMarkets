/**
 * Runs a stored narrative: start a run, compose each section (a batch at a time), finish it, review it.
 *
 * One module for every caller. The app's route (app/api/narratives/run) calls one step per request, so
 * the browser shows progress. The worker's narrative.run job (packages/worker/src/narratives.ts) calls
 * runNarrativeToEnd, which takes the same steps in one go, for a run on a schedule.
 *
 * No '@/' imports: the worker imports this file. Each caller passes its own Supabase client, so every
 * read and write is made as that caller, under row security.
 */
import type { ClientUsage } from '@tapestrai/mcp-server/src/agent/harness';
import type { ReviewSectionInput, RunReview } from '@tapestrai/graphql/src/lib/narrative-review';
import { assembleRun, narrativePlan, narrativeSpecFromRow, validateNarrative } from '@tapestrai/graphql/src/lib/narrative-engine';
import {
  blocksToMarkdown,
  collapseGapColumns,
  mergeBatchBlocks,
  narrativeSections,
  type NarrativeBlock,
  type NarrativeSection,
} from '@tapestrai/graphql/src/lib/narrative-spec';
import { DEFAULT_NARRATIVE_MODEL, executeSection, reviewRun } from './narrative-runner';

export type Row = Record<string, any>;

/** Where a run came from: the app, an outside assistant over MCP, or a schedule the worker ran. */
export type RunOrigin = 'APP' | 'MCP' | 'SCHEDULE';

/** What an agent call is recorded as, for usage. */
export interface AuditMeta {
  activity: string;
  agent: string;
  subject: { type: string; id: string; label: string | null } | null;
  metadata?: Record<string, unknown>;
}

/**
 * Wraps a model call so its usage is recorded against the caller. The app records it (withAgentCaller);
 * a caller with nothing to record passes noAudit.
 */
export type Audit = <T>(meta: AuditMeta, fn: () => Promise<T>) => Promise<{ result: T; usage?: ClientUsage }>;

export const noAudit: Audit = async (_meta, fn) => ({ result: await fn() });

export class NarrativeRunError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const sectionRecord = (r: Row) => ({
  id: r.id ?? null,
  runId: r.run_id ?? null,
  sectionKey: r.section_key,
  ord: r.ord ?? 0,
  title: r.title ?? null,
  status: r.status,
  blocks: r.blocks ?? [],
  research: r.research ?? {},
  verification: r.verification ?? {},
  notes: r.notes ?? [],
  errorMessage: r.error_message ?? null,
  model: r.model ?? null,
  updatedAt: r.updated_at ?? null,
});

export const runRecord = (r: Row, sections: Row[]) => ({
  id: r.id ?? null,
  narrativeId: r.narrative_id ?? null,
  entityId: r.entity_id ?? null,
  parameters: r.parameters ?? {},
  blocks: r.blocks ?? [],
  status: r.status,
  errorMessage: r.error_message ?? null,
  model: r.model ?? null,
  createdAt: r.created_at ?? new Date().toISOString(),
  asOfDate: r.as_of_date ?? null,
  sources: r.sources ?? [],
  verification: r.verification ?? {},
  plan: r.plan ?? [],
  origin: r.origin ?? 'APP',
  createdByLabel: r.created_by_label ?? null,
  publishedAt: r.published_at ?? null,
  publishedBy: r.published_by ?? null,
  publishedByLabel: r.published_by_label ?? null,
  publishedLabel: r.published_label ?? null,
  sections: sections.map(sectionRecord),
});

export const sectionBrief = (s: NarrativeSection) => ({
  key: s.key,
  title: s.title,
  purpose: s.purpose,
  dependsOn: s.dependsOn ?? [],
  batched: !!s.batch,
  research: !!s.research,
  agentic: !!s.agentic?.enabled,
});

/**
 * Moves the run's clock forward. A run that stops moving is closed as abandoned, so a long run
 * must keep reporting progress.
 */
export async function touchRun(supabase: any, runId: string | null): Promise<void> {
  if (!runId) return;
  await supabase.from('narrative_runs').update({ updated_at: new Date().toISOString() }).eq('id', runId);
}

export async function loadTemplate(supabase: any, narrativeId: string): Promise<Row | null> {
  const { data, error } = await supabase.from('narrative_templates').select('*').eq('id', narrativeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Row | null;
}

export function priorFor(section: NarrativeSection, rows: Row[]) {
  return (section.dependsOn ?? []).map((key) => {
    const row = rows.find((r) => r.section_key === key);
    return { key, title: row?.title ?? key, markdown: blocksToMarkdown((row?.blocks ?? []) as NarrativeBlock[]).slice(0, 8000), done: row?.status === 'COMPLETED' };
  });
}

export interface StartArgs {
  narrativeId: string;
  entityId?: string | null;
  asOfDate: string;
  params?: Record<string, unknown>;
  origin?: RunOrigin;
  /** Who the run is for, when that is not the signed-in caller (a schedule run by the worker). */
  createdByLabel?: string | null;
  scheduleId?: string | null;
  requestedBy?: string | null;
}

/** Creates the run and one pending row per section, in the order they are shown. */
export async function startRun(supabase: any, args: StartArgs) {
  const template = await loadTemplate(supabase, args.narrativeId);
  if (!template) throw new NarrativeRunError('Narrative not found', 404);
  const spec = narrativeSpecFromRow(template);
  const problems = validateNarrative(spec);
  if (problems.length) throw new NarrativeRunError(`This narrative has problems: ${problems.slice(0, 5).join('; ')}`);
  const { sections, order } = narrativePlan(spec);

  // Runs that stopped reporting progress are closed first, so they are never shown as the latest report.
  await Promise.resolve(supabase.rpc('close_stale_narrative_runs', { p_minutes: 30 })).catch(() => undefined);

  const { data: run, error } = await supabase
    .from('narrative_runs')
    .insert({
      narrative_id: template.id,
      entity_id: args.entityId || null,
      parameters: args.params ?? {},
      blocks: [],
      status: 'RUNNING',
      as_of_date: args.asOfDate,
      plan: order,
      origin: args.origin ?? 'APP',
      model: spec.model || DEFAULT_NARRATIVE_MODEL,
      ...(args.createdByLabel ? { created_by_label: args.createdByLabel } : {}),
      ...(args.scheduleId ? { schedule_id: args.scheduleId } : {}),
      ...(args.requestedBy ? { requested_by: args.requestedBy } : {}),
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  const { data: rows, error: se } = await supabase
    .from('narrative_run_sections')
    .insert(sections.map((s, i) => ({ run_id: run.id, section_key: s.key, ord: i, title: s.title, status: 'PENDING' })))
    .select('*');
  if (se) throw new Error(se.message);
  return { run: run as Row, rows: (rows ?? []) as Row[], order, sections, spec };
}

export interface ComposeArgs {
  runId: string;
  sectionKey: string;
  batchIndex?: number;
  /** Problems a reviewer found in this section's earlier version; the new version must fix them. */
  reviewNotes?: string;
}

export interface Composed {
  section: ReturnType<typeof sectionRecord>;
  batch: { index: number; count: number; done: boolean } | null;
  usage?: ClientUsage;
}

/** Composes one section of a stored run, or one batch of it, and saves it with the run. */
export async function composeRunSection(supabase: any, args: ComposeArgs, audit: Audit = noAudit): Promise<Composed> {
  const { runId, sectionKey } = args;
  const batchIndex = Number.isInteger(args.batchIndex) ? (args.batchIndex as number) : 0;
  const { data: r, error } = await supabase.from('narrative_runs').select('*').eq('id', runId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!r) throw new NarrativeRunError('Run not found', 404);
  const template = await loadTemplate(supabase, r.narrative_id);
  if (!template) throw new NarrativeRunError('The narrative for this run no longer exists', 404);
  const spec = narrativeSpecFromRow(template);
  const { data: sectionRows, error: se } = await supabase.from('narrative_run_sections').select('*').eq('run_id', r.id);
  if (se) throw new Error(se.message);
  const rows: Row[] = sectionRows ?? [];

  const section = narrativeSections(spec).find((s) => s.key === sectionKey);
  if (!section) throw new NarrativeRunError(`No section "${sectionKey}"`, 404);
  const prior = priorFor(section, rows);
  const notReady = prior.filter((p) => !p.done).map((p) => p.key);
  if (notReady.length) throw new NarrativeRunError(`Compose these sections first: ${notReady.join(', ')}`, 409);

  await supabase.from('narrative_run_sections')
    .update({ status: 'RUNNING', error_message: null, updated_at: new Date().toISOString() })
    .eq('run_id', runId).eq('section_key', sectionKey);
  await touchRun(supabase, runId);

  let outcome;
  let usage: ClientUsage | undefined;
  try {
    const ran = await audit({
      activity: 'narrative.section',
      agent: sectionKey,
      subject: { type: 'narrative-run', id: runId, label: spec.narrativeName ?? null },
      metadata: { runId, sectionKey },
    }, () => executeSection({
      supabase, spec, section, entityId: r.entity_id, asOfDate: String(r.as_of_date ?? '').slice(0, 10), params: r.parameters ?? {},
      prior: prior.map(({ key, title, markdown }) => ({ key, title, markdown })), batchIndex, reviewNotes: args.reviewNotes,
      reuseFindings: batchIndex > 0
        ? (rows.find((x) => x.section_key === sectionKey)?.evidence?.batches?.['0']?.toolFindings as string | undefined)
        : undefined,
    }));
    outcome = ran.result;
    usage = ran.usage;
  } catch (e: any) {
    const message = e?.message || String(e);
    await supabase.from('narrative_run_sections')
      .update({ status: 'FAILED', error_message: message.slice(0, 1000), updated_at: new Date().toISOString() })
      .eq('run_id', runId).eq('section_key', sectionKey);
    return { section: sectionRecord({ section_key: sectionKey, status: 'FAILED', error_message: message, title: section.title }), batch: null, usage: e?.usage };
  }

  // Stitch batches: keep each batch's blocks, merge in order, complete when all are in.
  const existing = rows.find((x) => x.section_key === sectionKey);
  let blocks = outcome.blocks;
  let complete = true;
  let batchBlocks: Record<string, NarrativeBlock[]> | undefined;
  if (outcome.batch) {
    const perBatch: Record<string, NarrativeBlock[]> = { ...((existing?.research ?? {}).batchBlocks ?? {}) };
    // A re-run of the first batch starts the section over.
    if (outcome.batch.index === 0) for (const k of Object.keys(perBatch)) delete perBatch[k];
    perBatch[String(outcome.batch.index)] = outcome.blocks;
    batchBlocks = perBatch;
    const ordered = Object.keys(perBatch).map(Number).sort((a, b) => a - b).map((i) => perBatch[String(i)]);
    // Only the finished set can say a column is empty for every row.
    blocks = collapseGapColumns(mergeBatchBlocks(ordered));
    complete = Object.keys(perBatch).length >= outcome.batch.count;
  }

  // Verification covers every batch, not just the last one saved.
  let verification: Row = outcome.verification;
  if (outcome.batch && outcome.batch.index > 0 && existing?.verification && typeof existing.verification.checked === 'number') {
    verification = {
      checked: (existing.verification.checked ?? 0) + outcome.verification.checked,
      matched: (existing.verification.matched ?? 0) + outcome.verification.matched,
      unmatched: [...(existing.verification.unmatched ?? []), ...outcome.verification.unmatched].slice(0, 80),
    };
  }

  const saved: Row = {
    run_id: runId,
    section_key: sectionKey,
    ord: existing?.ord ?? 0,
    title: section.title,
    status: complete ? 'COMPLETED' : 'RUNNING',
    blocks,
    research: { ...outcome.research, ...(batchBlocks ? { batchBlocks } : {}) },
    verification,
    notes: outcome.notes,
    evidence: outcome.batch ? { batchCount: outcome.batch.count, batches: { ...((existing?.evidence ?? {}).batches ?? {}), [outcome.batch.index]: outcome.evidence } } : outcome.evidence,
    error_message: null,
    model: spec.model || DEFAULT_NARRATIVE_MODEL,
    updated_at: new Date().toISOString(),
  };
  const { error: ue } = await supabase.from('narrative_run_sections').update({
    status: saved.status, blocks: saved.blocks, research: saved.research, verification: saved.verification,
    notes: saved.notes, evidence: saved.evidence, error_message: null, model: saved.model, updated_at: saved.updated_at,
  }).eq('run_id', runId).eq('section_key', sectionKey);
  if (ue) throw new Error(ue.message);
  await touchRun(supabase, runId);
  return {
    section: sectionRecord(saved),
    batch: outcome.batch ? { ...outcome.batch, done: complete } : null,
    usage,
  };
}

/** Assembles the saved sections into the run: COMPLETED, or PARTIAL when some did not finish. */
export async function finishRun(supabase: any, runId: string) {
  const { data: run, error } = await supabase.from('narrative_runs').select('*').eq('id', runId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!run) throw new NarrativeRunError('Run not found', 404);
  const { data: rows, error: se } = await supabase.from('narrative_run_sections').select('*').eq('run_id', run.id).order('ord', { ascending: true });
  if (se) throw new Error(se.message);
  const assembled = assembleRun((rows ?? []) as any[]);
  const patch = {
    status: assembled.status,
    blocks: assembled.blocks,
    sources: assembled.sources,
    verification: assembled.verification,
    error_message: assembled.missing.length ? `Sections not completed: ${assembled.missing.join(', ')}` : null,
    updated_at: new Date().toISOString(),
  };
  const { data: updated, error: ue } = await supabase.from('narrative_runs').update(patch).eq('id', run.id).select('*').single();
  if (ue) throw new Error(ue.message);
  return { run: updated as Row, rows: (rows ?? []) as Row[] };
}

/**
 * A second reader checks the finished report against its evidence. Stored with the run so every
 * reader sees it; only the run's creator may change the run, so a review by someone else is returned
 * but not kept (saved: false).
 */
export async function reviewAndSave(
  supabase: any,
  runId: string,
  audit: Audit = noAudit,
): Promise<{ review: RunReview; saved: boolean; usage?: ClientUsage }> {
  const { data: run, error } = await supabase.from('narrative_runs').select('*').eq('id', runId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!run) throw new NarrativeRunError('Run not found', 404);
  const { data: rows, error: se } = await supabase.from('narrative_run_sections').select('*').eq('run_id', run.id).order('ord', { ascending: true });
  if (se) throw new Error(se.message);
  const done = (rows ?? []).filter((r: Row) => r.status === 'COMPLETED');
  if (!done.length) throw new NarrativeRunError('There is nothing to review yet: no section has finished.', 409);
  const template = await loadTemplate(supabase, run.narrative_id);

  const inputs: ReviewSectionInput[] = done.map((r: Row) => {
    const evidence = r.evidence ?? {};
    return {
      key: r.section_key,
      title: r.title ?? r.section_key,
      markdown: blocksToMarkdown((r.blocks ?? []) as NarrativeBlock[]),
      notes: (r.notes ?? []) as string[],
      findings: String(evidence.toolFindings ?? evidence.batches?.['0']?.toolFindings ?? ''),
      untraced: ((r.verification?.unmatched ?? []) as Array<{ figure: string }>).map((u) => u.figure),
    };
  });
  const reviewed = await audit({
    activity: 'narrative.review',
    agent: 'reviewer',
    subject: { type: 'narrative-run', id: run.id, label: template ? narrativeSpecFromRow(template).narrativeName ?? null : null },
    metadata: { runId: run.id },
  }, () => reviewRun({
    model: template?.model,
    sections: inputs,
    spec: template ? narrativeSpecFromRow(template) : undefined,
    // An agentic review checks figures against the data as the caller, at the run's record and date.
    asOfDate: run.as_of_date ? String(run.as_of_date).slice(0, 10) : null,
    entityCode: (done.map((r: Row) => r.evidence?.entity?.entityCode).find((c: unknown) => typeof c === 'string' && c) as string | undefined) ?? null,
    toolSupabase: supabase,
  }));
  const review = reviewed.result;
  const { data: saved } = await supabase
    .from('narrative_runs')
    .update({ verification: { ...(run.verification ?? {}), review }, updated_at: new Date().toISOString() })
    .eq('id', run.id)
    .select('id');
  return { review, saved: (saved ?? []).length > 0, usage: reviewed.usage };
}

/** At most this many batches per section in one unattended run, so a runaway list cannot loop for ever. */
const MAX_BATCHES = 50;

export interface WholeRun {
  runId: string;
  status: string;
  sections: number;
  failed: string[];
  reviewed: boolean;
  reviewError?: string;
}

/**
 * Every step of a run in one call: start, each section in plan order (every batch), finish, then the
 * review. A failed section does not stop the others; the run finishes PARTIAL. Used where no browser
 * drives the loop (a schedule).
 */
export async function runNarrativeToEnd(
  supabase: any,
  args: StartArgs,
  audit: Audit = noAudit,
  onSection?: (key: string, status: string) => void,
): Promise<WholeRun> {
  const started = await startRun(supabase, args);
  const runId = String(started.run.id);
  const failed: string[] = [];
  for (const key of started.order) {
    let batchIndex = 0;
    for (let guard = 0; guard < MAX_BATCHES; guard += 1) {
      let composed: Composed;
      try {
        composed = await composeRunSection(supabase, { runId, sectionKey: key, batchIndex }, audit);
      } catch (e: any) {
        // A section that depends on a failed one cannot start; it is recorded as failed and the run goes on.
        const message = e?.message || String(e);
        await supabase.from('narrative_run_sections')
          .update({ status: 'FAILED', error_message: message.slice(0, 1000), updated_at: new Date().toISOString() })
          .eq('run_id', runId).eq('section_key', key);
        composed = { section: sectionRecord({ section_key: key, status: 'FAILED', error_message: message }), batch: null };
      }
      if (composed.section.status === 'FAILED') {
        failed.push(key);
        break;
      }
      if (composed.batch && !composed.batch.done) {
        batchIndex = composed.batch.index + 1;
        continue;
      }
      break;
    }
    onSection?.(key, failed.includes(key) ? 'FAILED' : 'COMPLETED');
  }
  const finished = await finishRun(supabase, runId);
  let reviewed = false;
  let reviewError: string | undefined;
  if (finished.rows.some((r) => r.status === 'COMPLETED')) {
    try {
      await reviewAndSave(supabase, runId, audit);
      reviewed = true;
    } catch (e: any) {
      // A failed review must not lose a finished report.
      reviewError = e?.message || String(e);
    }
  }
  return { runId, status: String(finished.run.status), sections: started.order.length, failed, reviewed, ...(reviewError ? { reviewError } : {}) };
}

export { scheduledAsOf } from './narrative-schedule';
