import { NextRequest, NextResponse } from 'next/server';
import { withAgentCaller } from '@/lib/agent-audit';
import { authenticate } from '@/lib/chat-server';
import type { ClientUsage } from '@tapestrai/mcp-server/src/agent/harness';
import { DEFAULT_NARRATIVE_MODEL, executeSection, hasModelKey } from '@/lib/narrative-runner';
import {
  composeRunSection,
  finishRun,
  NarrativeRunError,
  reviewAndSave,
  fixAndSave,
  runRecord,
  sectionBrief,
  sectionRecord,
  startRun,
  type Audit,
  type Row,
} from '@/lib/narrative-orchestrator';
import { resolveEntityId } from '@tapestrai/graphql/src/lib/data-query-engine';
import { narrativeSpecFromRow, todayIso, validateNarrative } from '@tapestrai/graphql/src/lib/narrative-engine';
import { narrativeSections, type NarrativeBlock, type NarrativeSpec } from '@tapestrai/graphql/src/lib/narrative-spec';

/** One request composes one section (or one batch), so a long report is many short requests. */
export const maxDuration = 300;

/**
 * The steps live in lib/narrative-orchestrator.ts, which the worker's narrative.run job shares. A stored
 * narrative on a record is written by the worker ('request'); the page follows the saved run. The
 * step actions remain for a designer's unsaved draft, a narrative with no record, and re-running one
 * section.
 */

const fail = (message: string, status = 400, extra: Record<string, unknown> = {}) =>
  NextResponse.json({ error: message, ...extra }, { status });

async function loadTemplate(supabase: any, narrativeId: string) {
  const { data, error } = await supabase.from('narrative_templates').select('*').eq('id', narrativeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Row | null;
}

export async function POST(request: NextRequest) {
  const auth = await authenticate(request);
  if (!auth) return fail('Authentication required', 401);
  const { supabase } = auth;

  try {
    const body = await request.json();
    const action: string | undefined = body.action;

    // ------------------------------------------------------------------
    // request: hand a stored narrative's whole run to the worker (narrative.run). The worker writes it
    // for the caller, so it finishes even if they leave the page.
    // ------------------------------------------------------------------
    if (action === 'request') {
      if (!body.narrativeId || !body.entityId) return fail('narrativeId and entityId required');
      const entityId = await resolveEntityId(supabase, body.entityId, null);
      const { data, error } = await supabase.rpc('narrative_run_request', {
        p_narrative_id: body.narrativeId,
        p_entity_id: entityId,
        p_as_of_date: String(body.asOfDate || todayIso()).slice(0, 10),
      });
      if (error) return fail(error.message, error.code === '42501' ? 403 : 400);
      return NextResponse.json({ request: data });
    }

    // requests: the record's narratives being written, and those finished in the last hour.
    if (action === 'requests') {
      if (!body.entityId) return fail('entityId required');
      const { data, error } = await supabase.rpc('narrative_run_requests', { p_entity_id: body.entityId });
      if (error) return fail(error.message, 500);
      return NextResponse.json({ requests: Array.isArray(data) ? data : [] });
    }

    // Every other step calls the model here.
    if (!hasModelKey()) return fail('Gemini API key not configured', 500);
    const params: Record<string, unknown> = body.params ?? {};
    const asOfDate = String(body.asOfDate || params.asOfDate || todayIso()).slice(0, 10);

    // Model calls are recorded against the signed-in caller.
    const audit: Audit = (meta, fn) => withAgentCaller(supabase, auth.userId, { feature: 'narrative', ...meta }, fn);

    // ------------------------------------------------------------------
    // start: create the run and its pending sections
    // ------------------------------------------------------------------
    if (action === 'start') {
      if (!body.narrativeId) return fail('narrativeId required');
      const started = await startRun(supabase, { narrativeId: body.narrativeId, entityId: body.entityId || null, asOfDate, params, origin: 'APP' });
      return NextResponse.json({
        run: runRecord(started.run, started.rows),
        order: started.order,
        sections: started.sections.map(sectionBrief),
        allowExternalSearch: !!started.spec.allowExternalSearch,
      });
    }

    // ------------------------------------------------------------------
    // section: compose one section (or one batch of it)
    // ------------------------------------------------------------------
    if (action === 'section') {
      const sectionKey: string = body.sectionKey;
      const batchIndex = Number.isInteger(body.batchIndex) ? body.batchIndex : 0;
      /** Problems a reviewer found in this section's earlier version; the new version must fix them. */
      const reviewNotes = typeof body.reviewNotes === 'string' && body.reviewNotes.trim() ? body.reviewNotes.slice(0, 4000) : undefined;

      if (body.runId) {
        const composed = await composeRunSection(supabase, { runId: body.runId, sectionKey, batchIndex, reviewNotes }, audit);
        return NextResponse.json({ section: composed.section, batch: composed.batch, usage: composed.usage });
      }
      if (!body.draft) return fail('runId or draft required');

      // An unsaved designer draft: nothing is stored, and the browser keeps each batch's blocks.
      const spec = { ...(body.draft as NarrativeSpec) } as NarrativeSpec & { model?: string | null };
      const problems = validateNarrative(spec);
      if (problems.length) return fail(`Invalid narrative: ${problems.slice(0, 5).join('; ')}`);
      const section = narrativeSections(spec).find((s) => s.key === sectionKey);
      if (!section) return fail(`No section "${sectionKey}"`, 404);
      const prior = ((body.prior ?? []) as Array<{ key: string; title: string; markdown: string }>);
      try {
        const ran = await audit({ activity: 'narrative.section', agent: sectionKey, subject: null, metadata: { sectionKey } }, () => executeSection({
          supabase, spec, section, entityId: body.entityId ?? null, asOfDate, params, prior, batchIndex, reviewNotes,
        }));
        const outcome = ran.result;
        const saved = {
          section_key: sectionKey, ord: 0, title: section.title, status: 'COMPLETED', blocks: outcome.blocks,
          research: outcome.research, verification: outcome.verification, notes: outcome.notes,
          model: spec.model || DEFAULT_NARRATIVE_MODEL, updated_at: new Date().toISOString(),
        };
        return NextResponse.json({
          section: sectionRecord(saved),
          batch: outcome.batch ? { ...outcome.batch, done: outcome.batch.index + 1 >= outcome.batch.count } : null,
          batchBlocks: outcome.blocks,
          usage: ran.usage,
        });
      } catch (e: any) {
        return NextResponse.json({ section: sectionRecord({ section_key: sectionKey, status: 'FAILED', error_message: e?.message || String(e), title: section.title }), batch: null, usage: e?.usage });
      }
    }

    // ------------------------------------------------------------------
    // review: a second reader checks the finished report against its evidence
    // ------------------------------------------------------------------
    if (action === 'review') {
      if (!body.runId) return fail('runId required');
      return NextResponse.json(await reviewAndSave(supabase, body.runId, audit));
    }

    // ------------------------------------------------------------------
    // fix: one review-and-correct round, so the report is corrected before its reader sees it
    // ------------------------------------------------------------------
    if (action === 'fix') {
      if (!body.runId) return fail('runId required');
      return NextResponse.json(await fixAndSave(supabase, body.runId, audit, { manual: body.manual === true }));
    }

    // ------------------------------------------------------------------
    // finish: assemble the saved sections into the run
    // ------------------------------------------------------------------
    if (action === 'finish') {
      if (!body.runId) return fail('runId required');
      const finished = await finishRun(supabase, body.runId);
      return NextResponse.json({ run: runRecord(finished.run, finished.rows) });
    }

    // ------------------------------------------------------------------
    // Legacy single call: a saved or draft narrative with one section
    // ------------------------------------------------------------------
    let spec: NarrativeSpec & { model?: string | null };
    let narrativeId: string | null = body.narrativeId ?? null;
    if (body.draft) {
      spec = { ...(body.draft as NarrativeSpec) };
      narrativeId = null;
    } else {
      if (!narrativeId) return fail('narrativeId required');
      const template = await loadTemplate(supabase, narrativeId);
      if (!template) return fail('Narrative not found', 404);
      spec = narrativeSpecFromRow(template);
    }
    const sections = narrativeSections(spec);
    if (sections.length > 1 || sections[0].batch) {
      return fail('This narrative has several sections. Start a run and compose each section (action: "start", then "section", then "finish").');
    }
    const problems = validateNarrative(spec);
    if (problems.length) return fail(`Invalid data queries: ${problems.slice(0, 5).join('; ')}`);
    const entityId = body.entityId ? await resolveEntityId(supabase, body.entityId, null) : null;

    let status: 'COMPLETED' | 'FAILED' = 'COMPLETED';
    let errorMessage: string | null = null;
    let blocks: NarrativeBlock[] = [];
    let dataSummary: Row = {};
    let usage: ClientUsage | undefined;
    try {
      const ran = await withAgentCaller(supabase, auth.userId, {
        feature: 'narrative',
        activity: 'narrative.section',
        agent: sections[0].key,
        subject: narrativeId ? { type: 'narrative', id: narrativeId, label: spec.narrativeName ?? null } : null,
      }, () => executeSection({
        supabase, spec, section: sections[0], entityId, asOfDate, params, prior: [],
      }));
      const outcome = ran.result;
      usage = ran.usage;
      blocks = outcome.blocks;
      dataSummary = { notes: outcome.notes, verification: outcome.verification };
    } catch (e: any) {
      status = 'FAILED';
      errorMessage = e?.message || String(e);
      usage = e?.usage;
    }
    const run: Row = {
      id: null, narrative_id: narrativeId, entity_id: entityId, parameters: params, blocks, status,
      error_message: errorMessage, model: spec.model || DEFAULT_NARRATIVE_MODEL, as_of_date: asOfDate,
    };
    if (!body.draft && narrativeId) {
      const { data: saved, error } = await supabase
        .from('narrative_runs')
        .insert({
          narrative_id: narrativeId, entity_id: entityId, parameters: params, blocks, status,
          error_message: errorMessage, model: run.model, data_summary: dataSummary, as_of_date: asOfDate, origin: 'APP',
        })
        .select('*')
        .single();
      if (error) console.error('[narratives/run] failed to store run:', error.message);
      else Object.assign(run, saved);
    }
    return NextResponse.json({ run: runRecord(run, []), usage });
  } catch (error: any) {
    if (error instanceof NarrativeRunError) return fail(error.message, error.status);
    console.error('[narratives/run] Error:', error);
    return fail(error.message || 'Unknown error', 500);
  }
}
