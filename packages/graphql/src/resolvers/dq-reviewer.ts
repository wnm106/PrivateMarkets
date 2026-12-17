import type { Context } from '../context';
import { autoReviewTrigger, coveringRun, fullPassOf, hasReviewerAgent, mapSuggestion, openSuggestions, passGroupsLeft, reviewerRun, reviewerWorkflow } from '../lib/dq-reviewer';
import { DQ_REVIEWER_AGENT, DQ_REVIEW_WORKFLOW_CODE, WORKFLOW_TEMPLATES } from '../lib/workflow-templates';
import { DEFAULT_GROUPS, MAX_GROUPS, passBatches, passCost, passDelta, patternAttributeCodes, patternGroups, planAttributeCodes, planGroups, rankGroups, roughCost, seenIndex, valueHash, type GroupDelta, type PlanGroup } from '../lib/dq-review-plan';
import { allGroupMembers } from '../lib/dq-review-members';
import { readPatterns } from '../lib/dq-patterns';
import { mapTrigger } from './workflows';

/**
 * The data quality reviewer on the data quality screen. Everything is read and
 * changed through the functions the workflow, agent and suggestion pages use;
 * nothing here decides who may do what.
 */

type Row = Record<string, any>;

interface MutationError {
  field: string | null;
  message: string;
  code: string;
}

/** How many of the latest runs are read in full for their summaries. */
const RUNS_SHOWN = 6;
/** How many runs are listed (lightly) to follow a full pass and find every review still open. */
const RUNS_LISTED = 80;
/** The most runs read in full: the latest, every run with an open review, and the latest full pass's. */
const RUNS_READ = 30;

function failure(error: unknown, code: string): MutationError {
  const raw = error && typeof error === 'object' && 'message' in error ? String((error as { message: unknown }).message) : '';
  const pgCode = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  return { field: null, message: raw || 'The request failed.', code: pgCode === '42501' ? 'FORBIDDEN' : code };
}

/** The one client this session acts in, or null when there is none or more than one. */
async function soleClient(context: Context): Promise<string | null> {
  const { data, error } = await context.supabase.schema('tenancy').rpc('current_client_ids');
  if (error || !Array.isArray(data)) return null;
  const ids = [...new Set(data.map((row: unknown) => (typeof row === 'string' ? row : row && typeof row === 'object' ? String(Object.values(row)[0]) : '')).filter(Boolean))];
  return ids.length === 1 ? ids[0] : null;
}

async function readReviewer(context: Context) {
  const clientId = await soleClient(context);
  const [workflows, agents, suggestions, rules] = await Promise.all([
    context.supabase.rpc('workflow_list', {}),
    context.supabase.rpc('agents_list', { p_client_id: clientId }),
    context.supabase.rpc('dq_rule_suggestions_list', { p_status: null, p_limit: 40 }),
    context.supabase.rpc('dq_rules_for_client', { p_domain_code: null, p_client_id: null }),
  ]);
  /** What each rule is called, so a rule suggestion names it the way a person does and never by its code. */
  const ruleNames = new Map<string, string>();
  if (!rules.error) {
    for (const row of (rules.data as Row[] | null) || []) {
      if (row.rule_code && row.rule_name) ruleNames.set(String(row.rule_code).toUpperCase(), String(row.rule_name));
    }
  }
  const workflow = workflows.error ? null : reviewerWorkflow((workflows.data as Row[] | null) || [], clientId);
  const published = workflow?.published_version ?? null;
  let runs: ReturnType<typeof reviewerRun>[] = [];
  const inputs = new Map<string, Row>();
  let trigger: Row | null = null;
  let open: ReturnType<typeof openSuggestions> = { reviews: [], items: [] };
  let listed: Row[] = [];
  if (workflow) {
    const [list, triggers] = await Promise.all([
      context.supabase.rpc('workflow_runs_list', { p_workflow_id: workflow.id, p_status: null, p_limit: RUNS_LISTED }),
      context.supabase.rpc('workflow_triggers_list', { p_workflow_id: workflow.id }),
    ]);
    listed = list.error ? [] : (list.data as Row[] | null) || [];
    // Read in full: the latest runs, and every run still waiting for a person, so a full pass's reviews all reach the screen.
    const latest = listed.slice(0, RUNS_SHOWN).map((row) => String(row.id));
    const waiting = listed.filter((row) => Number(row.open_reviews) > 0).map((row) => String(row.id));
    const ids = [...new Set([...latest, ...waiting])].slice(0, RUNS_READ);
    const full = await Promise.all(ids.map((id) => context.supabase.rpc('workflow_run_get', { p_run_id: id })));
    const read = full.flatMap((result) => (result.error || !result.data ? [] : [reviewerRun(result.data as Row, ruleNames)]));
    // Recent reviews: the latest runs, and any older one still waiting for a person (a full pass's runs), newest first.
    runs = [...read].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    open = openSuggestions(full.flatMap((result) => (result.error || !result.data ? [] : [result.data as Row])), ruleNames);
    for (const result of full) if (!result.error && result.data) inputs.set(String((result.data as Row).id), ((result.data as Row).input || {}) as Row);
    const found = triggers.error ? null : autoReviewTrigger((triggers.data as Row[] | null) || []);
    trigger = found ? mapTrigger(found) : null;
  }
  const all = suggestions.error ? [] : ((suggestions.data as Row[] | null) || []).map(mapSuggestion);
  return {
    clientId,
    ready: Boolean(workflow && published),
    workflowId: workflow?.id ?? null,
    publishedVersion: published,
    canManage: workflow ? workflow.can_manage === true : null,
    hasAgent: agents.error ? false : hasReviewerAgent((agents.data as Row[] | null) || [], clientId),
    autoReview: trigger,
    runs,
    fullPass: fullPassOf(listed),
    suggestions: all,
    openReviews: open.reviews,
    openItems: open.items,
    // Not in the schema: what askDqReviewer reads to find a run that already covers the records, and startDqFullReview the groups open runs hold.
    inputs,
    listed,
  };
}

interface PlanArgs {
  domainCode?: string | null;
  entityId?: string | null;
  mine?: boolean | null;
}

/** Every group in scope, ranked: the dashboard read for the type or record on screen, grouped the way the reviewer's plan step groups it. */
async function readPlan(context: Context, args: PlanArgs) {
  const { data, error } = await context.supabase.rpc('data_quality_dashboard', {
    p_domain_code: args.domainCode || null,
    p_from_date: null,
    p_to_date: null,
    p_knowledge_date: null,
    p_entity_id: args.entityId || null,
    p_sections: [],
    ...(args.mine ? { p_mine: true } : {}),
  });
  if (error) throw error;
  // What the latest data profile found in data no rule measures: PATTERN groups, ranked with the rest.
  const patterns = await readPatterns(context.supabase, { withMembers: true });
  const dashboard = { ...((data || {}) as Row), patterns: patterns.findings };
  const codes = [...new Set([...planAttributeCodes(dashboard), ...patternAttributeCodes(patterns.findings)])].slice(0, 60);
  const usage = codes.length > 0 ? await context.supabase.rpc('dq_attribute_usage', { p_attribute_codes: codes }) : { data: [], error: null };
  if (usage.error) throw usage.error;
  const filter = { entityIds: args.entityId ? [args.entityId] : null };
  // On one record's page the dashboard is read for that record, so its missing values are already its own.
  const groups = rankGroups([
    ...planGroups(dashboard, (usage.data as Row[] | null) || [], { ...filter, missingWithin: 'as-read' }),
    ...patternGroups(patterns.findings, (usage.data as Row[] | null) || [], { ...filter, domainCode: args.domainCode || null }),
  ]);
  return { dashboard, groups };
}

function isMissingFunction(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

interface PassArgs extends PlanArgs {
  /** Review every record again, whatever the reviewer saw before. */
  fresh?: boolean | null;
}

/**
 * What a full pass would send: every group in scope that no open run holds,
 * narrowed to the records the reviewer has not seen with their current value
 * (all of them when fresh), most valuable first.
 */
async function passPlan(context: Context, args: PassArgs, clientId: string | null, listed: Row[]) {
  const { dashboard, groups } = await readPlan(context, args);
  const filters = args.entityId ? { entityIds: [args.entityId] } : {};
  const free = new Set(passGroupsLeft(groups.map((group) => group.key), listed, filters));
  const open = groups.filter((group) => free.has(group.key));
  const members = await allGroupMembers(context.supabase, dashboard, open, null, args.entityId ? [args.entityId] : []);
  // The reviewer's memory. Until the database keeps it, every record counts as new.
  let remembers = true;
  let seenRows: Row[] = [];
  if (!args.fresh && clientId) {
    const seen = await context.supabase.rpc('dq_reviewer_seen', { p_client_id: clientId });
    if (seen.error && !isMissingFunction(seen.error)) throw seen.error;
    remembers = !seen.error;
    seenRows = Array.isArray(seen.data) ? (seen.data as Row[]) : [];
  }
  // A data pattern is remembered as one finding, by the fingerprint of its records and values: it comes back when they change.
  const delta = passDelta(open.map((group) => ({
    key: group.key,
    members: group.pattern ? [{ id: group.pattern.findingId, value: group.pattern.fingerprint }] : (members.get(group.key) || []).map((row) => ({ id: row.id, value: row.value })),
  })).filter((group) => group.members.length > 0 && group.members.every((member) => member.id)), seenIndex(seenRows), Boolean(args.fresh));
  const byKey = new Map(groups.map((group) => [group.key, group]));
  const cost = passCost(delta.length);
  const total = { groups: groups.length, records: groups.reduce((sum, group) => sum + group.records, 0) };
  return {
    filters,
    delta,
    byKey,
    remembers,
    preview: {
      groups: delta.length,
      records: delta.reduce((sum, group) => sum + group.records.length, 0),
      runs: cost.runs,
      cost: cost.cost,
      inScopeGroups: total.groups,
      inScopeRecords: total.records,
      heldGroups: groups.length - open.length,
      seenGroups: open.length - delta.length,
      seenRecords: open.reduce((sum, group) => sum + (group.pattern ? 1 : (members.get(group.key) || []).length), 0) - delta.reduce((sum, group) => sum + group.records.length, 0),
      patternGroups: delta.filter((group) => byKey.get(group.key)?.kind === 'PATTERN').length,
      remembers,
      fresh: Boolean(args.fresh),
      top: delta.slice(0, 20).map((group) => {
        const plan = byKey.get(group.key) as PlanGroup;
        return { key: group.key, label: plan?.label ?? group.key, domainCode: plan?.domainCode ?? null, records: group.records.length, inGroup: group.members };
      }),
    },
  };
}

/** Whether the published reviewer workflow narrows a full pass's groups to what each run was given (its plan step takes passId). */
async function narrowsPasses(context: Context, workflowId: string, version: number | null): Promise<boolean> {
  const { data, error } = await context.supabase.rpc('workflow_get', { p_id: workflowId, p_version: version });
  if (error || !data) return false;
  const nodes: Row[] = Array.isArray((data as Row).graph?.nodes) ? (data as Row).graph.nodes : [];
  return nodes.some((node) => node.id === 'plan' && node.config?.args && 'passId' in node.config.args);
}

export const dqReviewerResolvers = {
  DqPlanGroup: {
    patternSummary: (group: PlanGroup) => group.pattern?.summary ?? null,
    patternExpression: (group: PlanGroup) => group.pattern?.expression ?? null,
  },
  Query: {
    dqReviewer: (_: unknown, __: unknown, context: Context) => readReviewer(context),

    /** The failures in scope as groups, ranked by what fixing them is worth, for the person to choose what a run covers. */
    dqReviewPlan: async (_: unknown, args: PlanArgs, context: Context) => {
      const { groups } = await readPlan(context, args);
      const pass = passCost(groups.length);
      return {
        groups: groups.slice(0, 40),
        totalGroups: groups.length,
        totalRecords: groups.reduce((sum, group) => sum + group.records, 0),
        defaultGroups: DEFAULT_GROUPS,
        maxGroups: MAX_GROUPS,
        costPerRun: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(roughCost),
        fullPass: { groups: groups.length, records: groups.reduce((sum, group) => sum + group.records, 0), runs: pass.runs, cost: pass.cost },
      };
    },

    /**
     * What a full pass would send now, and roughly what it costs: the groups no
     * open run holds, narrowed to records the reviewer has not seen with their
     * current value. Reads every group's records, so it is asked for on demand.
     */
    dqFullReviewPreview: async (_: unknown, args: PassArgs, context: Context) => {
      const current = await readReviewer(context);
      const { preview } = await passPlan(context, args, current.clientId, current.listed);
      return preview;
    },

    /** The latest data profile and what it found in data no rule measures. Members are cut to a few: the Patterns tab lists examples. */
    dataPatterns: async (_: unknown, args: { status?: string | null }, context: Context) => readPatterns(context.supabase, { status: args.status || 'OPEN' }),
  },

  Mutation: {
    /** Creates the reviewer agent if the client has none, and saves and publishes the reviewer workflow from its template. */
    setUpDqReviewer: async (_: unknown, __: unknown, context: Context) => {
      const clientId = await soleClient(context);
      if (!clientId) return { reviewer: null, errors: [{ field: null, message: 'Open one client first: the reviewer is set up for a client.', code: 'VALIDATION' }] };
      const template = WORKFLOW_TEMPLATES.find((candidate) => candidate.code === DQ_REVIEW_WORKFLOW_CODE);
      if (!template) return { reviewer: null, errors: [{ field: null, message: 'The reviewer template is missing.', code: 'NOT_FOUND' }] };
      try {
        const agents = await context.supabase.rpc('agents_list', { p_client_id: clientId });
        if (agents.error) throw agents.error;
        // The client's own reviewer agent is brought up to date with the tools the template now uses; a shared one is left alone.
        const own = ((agents.data as Row[] | null) || []).find((row) => row.agent_code === DQ_REVIEWER_AGENT.code && row.client_id === clientId);
        if (own) {
          const tools = [...new Set([...(Array.isArray(own.tool_names) ? own.tool_names : []), ...DQ_REVIEWER_AGENT.toolNames])];
          if (tools.length !== (own.tool_names || []).length) {
            const updated = await context.supabase.rpc('agent_save', {
              p_id: own.id, p_client_id: clientId, p_code: own.agent_code, p_name: own.agent_name, p_description: own.description,
              p_charter: own.charter, p_activities: own.activity_codes || [], p_domains: own.domain_codes || [], p_tools: tools, p_is_active: own.is_active !== false,
            });
            if (updated.error) throw updated.error;
          }
        } else if (!hasReviewerAgent((agents.data as Row[] | null) || [], clientId)) {
          const saved = await context.supabase.rpc('agent_save', {
            p_id: null,
            p_client_id: clientId,
            p_code: DQ_REVIEWER_AGENT.code,
            p_name: DQ_REVIEWER_AGENT.name,
            p_description: DQ_REVIEWER_AGENT.description,
            p_charter: DQ_REVIEWER_AGENT.charter,
            p_activities: [],
            p_domains: [],
            p_tools: DQ_REVIEWER_AGENT.toolNames,
            p_is_active: true,
          });
          if (saved.error) throw saved.error;
        }
        const list = await context.supabase.rpc('workflow_list', {});
        if (list.error) throw list.error;
        const existing = reviewerWorkflow((list.data as Row[] | null) || [], clientId);
        const saved = await context.supabase.rpc('workflow_save', {
          p_id: existing?.id || null,
          p_client_id: clientId,
          p_code: template.code,
          p_name: template.name,
          p_description: template.description,
          p_graph: template.graph,
          p_change_note: existing ? `Updated from the ${template.name} template` : `Set up from the data quality screen`,
        });
        if (saved.error) throw saved.error;
        const row = saved.data as Row;
        const published = await context.supabase.rpc('workflow_publish', { p_id: row.id, p_version: row.latest_version });
        if (published.error) throw published.error;
        return { reviewer: await readReviewer(context), errors: [] };
      } catch (error) {
        return { reviewer: null, errors: [failure(error, 'SETUP_FAILED')] };
      }
    },

    /**
     * Starts a review of what is on screen. When an open review already covers
     * the same records it is returned instead, unless force is set.
     */
    askDqReviewer: async (_: unknown, args: { filters: Row; groups?: string[] | null; focus?: string | null; force?: boolean | null }, context: Context) => {
      const current = await readReviewer(context);
      if (!current.workflowId || !current.ready) return { run: null, existing: null, errors: [{ field: null, message: 'Set up the reviewer first.', code: 'VALIDATION' }] };
      const filters = args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters) ? args.filters : {};
      const groups = (args.groups || []).map(String).filter(Boolean).slice(0, MAX_GROUPS);
      const covering = args.force ? null : coveringRun(current.runs, filters, current.inputs, groups);
      if (covering) return { run: null, existing: covering, errors: [] };
      const { data, error } = await context.supabase.rpc('workflow_run_start', {
        p_workflow_id: current.workflowId,
        p_client_id: current.clientId,
        p_input: { filters, ...(groups.length > 0 ? { groups } : {}), ...(args.focus ? { focus: String(args.focus).slice(0, 500) } : {}) },
        p_version: null,
      });
      if (error) return { run: null, existing: null, errors: [failure(error, 'START_FAILED')] };
      return { run: { id: String(data) }, existing: null, errors: [] };
    },

    /**
     * A full pass: every group in scope, most valuable first, split into runs of
     * at most MAX_GROUPS and all started at once. The job worker does them in
     * the background; each run's proposals wait for a person in its own review.
     * Groups an open run already holds are left out, so pressing it again only
     * starts what is not under way.
     */
    startDqFullReview: async (_: unknown, args: PassArgs & { focus?: string | null }, context: Context) => {
      const current = await readReviewer(context);
      if (!current.workflowId || !current.ready) return { pass: null, errors: [{ field: null, message: 'Set up the reviewer first.', code: 'VALIDATION' }] };
      try {
        const plan = await passPlan(context, args, current.clientId, current.listed);
        if (plan.delta.length === 0) {
          const message = plan.preview.inScopeGroups === 0
            ? 'Nothing fails a rule, lacks a required value or looks wrong in the latest data profile here.'
            : 'Nothing new to review: every group is in a review under way or waiting for you, or the reviewer has seen each record with its current value. Choose Review everything again to look afresh.';
          return { pass: null, errors: [{ field: null, message, code: 'NOTHING_TO_DO' }] };
        }
        // Narrowing to the delta needs the latest reviewer workflow; without it a run would review whole groups.
        const narrowed = plan.remembers && (await narrowsPasses(context, current.workflowId, current.publishedVersion));
        if (plan.remembers && !narrowed && !args.fresh && plan.delta.some((group) => group.records.length < group.members)) {
          return { pass: null, errors: [{ field: null, message: 'Press Update the reviewer first: the full pass sends only new and changed records, which needs the reviewer\u2019s latest workflow.', code: 'UPDATE_REVIEWER' }] };
        }
        const batches = passBatches(plan.delta.map((group) => group.key));
        const deltaByKey = new Map<string, GroupDelta>(plan.delta.map((group) => [group.key, group]));
        const passId = crypto.randomUUID();
        const startedAt = new Date().toISOString();
        const focus = args.focus ? String(args.focus).slice(0, 500) : null;
        let started = 0;
        let groupsStarted = 0;
        for (const [index, batch] of batches.entries()) {
          const { data, error } = await context.supabase.rpc('workflow_run_start', {
            p_workflow_id: current.workflowId,
            p_client_id: current.clientId,
            p_input: { filters: plan.filters, groups: batch, ...(focus ? { focus } : {}), pass: { id: passId, run: index + 1, of: batches.length, startedAt } },
            p_version: null,
          });
          if (error) {
            if (started === 0) throw error;
            break;
          }
          started += 1;
          groupsStarted += batch.length;
          // What this run was given: the reviewer's memory for the next pass, and the records its plan step narrows each group to.
          if (plan.remembers) {
            const items = batch.flatMap((key) => (deltaByKey.get(key)?.records || []).map((record) => ({ groupKey: key, entityId: record.id, valueHash: valueHash(record.value) })));
            const marked = await context.supabase.rpc('dq_reviewer_mark_seen', { p_run_id: String(data), p_items: items });
            if (marked.error) throw marked.error;
          }
        }
        return {
          pass: { id: passId, runs: started, plannedRuns: batches.length, groups: groupsStarted, records: batches.slice(0, started).flat().reduce((sum, key) => sum + (deltaByKey.get(key)?.records.length || 0), 0), cost: started === batches.length ? plan.preview.cost : null },
          errors: [],
        };
      } catch (error) {
        return { pass: null, errors: [failure(error, 'START_FAILED')] };
      }
    },

    /** Turns reviewing new data quality failures automatically on or off. Runs start as the caller. */
    setDqAutoReview: async (_: unknown, args: { on: boolean }, context: Context) => {
      try {
        const current = await readReviewer(context);
        if (!current.workflowId || !current.ready) return { reviewer: null, errors: [{ field: null, message: 'Set up the reviewer first.', code: 'VALIDATION' }] };
        if (!current.autoReview && !args.on) return { reviewer: current, errors: [] };
        const { error } = await context.supabase.rpc('workflow_trigger_save', {
          p_id: current.autoReview?.id || null,
          p_workflow_id: current.workflowId,
          p_name: 'Review new data quality failures',
          p_source: 'DQ_FAILURES',
          p_match: current.autoReview?.match || {},
          p_input: { focus: 'Records that began failing a check since the last scan' },
          p_is_active: args.on,
        });
        if (error) throw error;
        return { reviewer: await readReviewer(context), errors: [] };
      } catch (error) {
        return { reviewer: null, errors: [failure(error, 'TRIGGER_SAVE_FAILED')] };
      }
    },

    /** Queues a profile of the open client, as of the dates on screen. The job worker reads every attribute and stores what looks wrong. */
    requestDataProfile: async (_: unknown, args: { asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) => {
      const asOf = args.asOfDate && /^\d{4}-\d{2}-\d{2}/.test(String(args.asOfDate)) ? String(args.asOfDate).slice(0, 10) : null;
      const raw = args.knowledgeDate ? String(args.knowledgeDate).trim() : '';
      // A Known day means the end of that day; an instant stays as it is. The database keeps it no later than now.
      const knowledge = !raw ? null : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw;
      const { data, error } = await context.supabase.rpc('dq_profile_request', { p_as_of: asOf, p_knowledge: knowledge, p_client_id: null });
      if (error) return { status: null, jobRunId: null, errors: [failure(error, 'PROFILE_FAILED')] };
      const body = (data || {}) as Row;
      return { status: body.status ?? null, jobRunId: body.jobRunId ?? null, errors: [] };
    },

    setDataPatternStatus: async (_: unknown, args: { key: string; status: string; reason?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_profile_set_status', { p_finding_key: args.key, p_status: args.status, p_reason: args.reason || null, p_client_id: null });
      if (error) return { key: null, status: null, errors: [failure(error, 'DECIDE_FAILED')] };
      const body = (data || {}) as Row;
      return { key: body.key ?? args.key, status: body.status ?? null, errors: [] };
    },

    decideDqRuleSuggestion: async (_: unknown, args: { id: string; outcome: string; note?: string | null; scope?: string | null }, context: Context) => {
      const { data, error } = await context.supabase.rpc('dq_rule_suggestion_decide', {
        p_id: args.id, p_outcome: args.outcome, p_note: args.note || null, p_for: args.scope === 'CLIENT' ? 'CLIENT' : 'SHARED',
      });
      if (error) return { suggestion: null, errors: [failure(error, 'DECIDE_FAILED')] };
      return { suggestion: mapSuggestion(data as Row), errors: [] };
    },
  },
};
