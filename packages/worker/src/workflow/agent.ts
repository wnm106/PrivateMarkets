import { isReadTool, resolveTemplates } from '@tapestrai/graphql/src/lib/workflow-graph';
import { normalizeItems, type ListValue, type ProposalItem } from '@tapestrai/graphql/src/lib/workflow-proposal';
import { MAX_VIEWS, REVIEW_VIEWS, normalizeViews, type ProposalView } from '@tapestrai/graphql/src/lib/workflow-views';
import { agentCharter, agentProposable, agentReadTools, outsideAgentDomains, type AgentDef } from '@tapestrai/graphql/src/lib/workflow-agents';
import { stepModel, type StepModel } from '@tapestrai/graphql/src/lib/workflow-models';
import { runWithAgentContext, takeAgentAudits } from '@tapestrai/mcp-server/src/agent/harness';
import { checkListValues } from './list-check';
import { message, type AgentRequest, type AgentResult, type ToolRunner } from './engine';

/**
 * The agent step. A model works toward the step's goal by calling read-only
 * tools, and records every change it wants through propose_changes. It has no
 * tool that changes data: what it proposes goes to a person.
 *
 * The model sits behind AgentModel so the loop does not depend on one provider.
 * The conversation is kept in the provider's own message format and saved after
 * every round, so a step interrupted by a restart continues where it stopped.
 */

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Writes only what a person reads and acts on (a suggestion, notes) and decides nothing. */
  writeUp?: boolean;
}

export interface ModelToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

/**
 * A file a tool hands back for the model to look at, not read as text: a picture or a PDF.
 * Base64, as the provider takes it. A provider that cannot show it says so in the result's text.
 */
export type ModelAttachment =
  | { kind: 'image'; mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string; name?: string }
  | { kind: 'pdf'; data: string; name?: string };

export interface ModelToolResult {
  call: ModelToolCall;
  content: string;
  isError: boolean;
  /** Pictures and PDFs the model looks at alongside the text. */
  attachments?: ModelAttachment[];
}

export interface ModelTurn {
  /** The assistant's turn in the provider's own format, appended to the conversation unchanged. */
  message: unknown;
  text: string;
  calls: ModelToolCall[];
  stop: 'end' | 'tools' | 'limit' | 'pause' | 'refused';
  refusal?: string;
}

export interface AgentModel {
  provider: string;
  model: string;
  /**
   * The provider refuses a conversation whose tool list changes after the model
   * has thought. When true, every turn of a step is sent the same tools.
   */
  fixedTools?: boolean;
  userMessage(text: string): unknown;
  resultMessage(results: ModelToolResult[]): unknown;
  turn(system: string, tools: ToolSpec[], messages: unknown[]): Promise<ModelTurn>;
}

interface AgentState {
  provider: string;
  messages: unknown[];
  items: ProposalItem[];
  views?: ProposalView[];
  rounds: number;
  /** Replies cut off at the output limit so far. Each is asked again in smaller pieces, up to CUTOFF_RETRIES. */
  cutoffs?: number;
}

const DEFAULT_ROUNDS = 24;
const MAX_ROUNDS = 60;
const MAX_RESULT_CHARS = 24_000;
const CUTOFF_RETRIES = 3;
/** Told to the model when its reply was cut off at the output limit, so it sends the rest in smaller pieces. */
export const CUTOFF_NOTE =
  'Your last reply was cut off at the output limit before it finished, so nothing in it was kept or run. Send the same work again in smaller pieces: at most five changes in one propose_changes call, notes in a call of their own, and keep your thinking short.';
const MAX_CONTEXT_CHARS = 60_000;

export const PROPOSE_TOOL = 'propose_changes';

const PROPOSE_SPEC: ToolSpec = {
  name: PROPOSE_TOOL,
  description:
    'Record the changes you want made. This is the only way to change anything: each change is shown to a person, who approves, edits, or rejects it, and only approved changes run. ' +
    'Give one entry per tool call, so each can be decided on its own. Call this as you go or once at the end; entries add up across calls. ' +
    'Put only values you have established in args. Anything you could not establish goes in missing, with your best guess in suggested.',
  inputSchema: {
    type: 'object',
    properties: {
      changes: {
        type: 'array',
        description: 'The changes to propose.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'A short name for this change, such as "add-sector". Needed only when another change depends on it.' },
            dependsOn: { type: 'array', items: { type: 'string' }, description: 'The ids of changes that must be made before this one. Used when this change sets a list value that another change adds.' },
            fixes: { type: 'array', items: { type: 'string' }, description: 'The rule codes of the data quality checks this change is meant to clear, from get_data_quality_checks.' },
            action: { type: 'string', enum: ['CREATE', 'UPDATE', 'DELETE'], description: 'Whether this creates, edits, or deletes something.' },
            target: {
              type: 'object',
              description: 'What is changed.',
              properties: {
                kind: { type: 'string', description: 'What kind of thing, in plain words: "Fund", "Loan", "Data quality exception".' },
                label: { type: 'string', description: 'Its name or code, as a person would recognise it.' },
                entityId: { type: 'string', description: 'The record id, when the target is an existing record.' },
                domainCode: { type: 'string' },
                templateCode: { type: 'string' },
              },
              required: ['kind', 'label'],
            },
            summary: { type: 'string', description: 'One line saying exactly what changes, with the old and new value where there is one.' },
            tool: { type: 'string', description: 'The tool that makes the change. Must be one of the tools listed as proposable.' },
            args: { type: 'object', description: 'The exact settings for that tool call.' },
            confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'], description: 'HIGH only when a second source or the record\'s history confirms the change.' },
            needsReview: { type: 'boolean', description: 'True when a person should look closely at this one before approving.' },
            rationale: { type: 'string', description: 'Why this change is right, in a sentence or two.' },
            reason: { type: 'string', description: 'Why, in a few plain words, worded exactly the same for every change you make on the same grounds, such as "SOFR-priced line, so USD". A person approves changes with the same value and reason together, so reuse a reason already recorded, word for word, whenever the grounds are the same. Put what is particular to this record in rationale, not here.' },
            evidence: { type: 'array', items: { type: 'string' }, description: 'The facts you relied on, each with where it came from.' },
            missing: {
              type: 'array',
              description: 'What the reviewer must supply before this change can run.',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string', description: 'Where the answer goes in args, as a dotted path: "value", "attributes.MATURITY_DATE".' },
                  label: { type: 'string' },
                  question: { type: 'string', description: 'The question to put to the reviewer.' },
                  required: { type: 'boolean' },
                  dataType: { type: 'string', description: 'STRING, NUMBER, DATE, or BOOLEAN.' },
                  options: { type: 'array', items: { type: 'string' }, description: 'The allowed answers, when there is a fixed list.' },
                  suggested: { type: 'string', description: 'Your best guess, if you have one.' },
                },
                required: ['key', 'label', 'question'],
              },
            },
          },
          required: ['action', 'target', 'summary', 'tool', 'args', 'confidence', 'rationale'],
        },
      },
    },
    required: ['changes'],
  },
};

export const SHOW_TOOL = 'show_reviewer';

/** The reasons recorded so far, most used first, so the agent words the same grounds the same way. */
export function reasonsSoFar(items: ReadonlyArray<{ reason?: string }>, max = 12): string[] {
  const counts = new Map<string, number>();
  for (const item of items) if (item.reason) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([reason]) => reason);
}

/** One decision for a group of records, written out as one change per record. */
export const GROUP_PROPOSE_TOOL = 'propose_group_change';
/** The tool that lists a group's records, which the group change reads to know whom it covers. */
export const GROUP_MEMBERS_TOOL = 'get_dq_group_members';
/** The change a group decision makes on each record. */
const GROUP_CHANGE_TOOL = 'submit_manual_override';
/** The most records one group change covers. */
const GROUP_MAX = 2000;

const GROUP_SPEC: ToolSpec = {
  name: GROUP_PROPOSE_TOOL,
  description:
    'Propose one value for every record in a group of a review plan, decided once. The platform lists the group\'s records (narrowed by where, as get_dq_group_members does), leaves out exceptIds, and records one change per record for a person to review, each carrying your reasoning. ' +
    'Write the decision once: the value, why it holds for the whole group, the evidence, and how sure you are. Do not list the records. When the value differs within the group, split it with where (one call per value), or leave the rest out and say why in your summary.',
  inputSchema: {
    type: 'object',
    properties: {
      groupKey: { type: 'string', description: 'The group key from get_dq_review_plan.' },
      attributeCode: { type: 'string', description: 'The attribute to set on each record. Defaults to the group\'s attribute.' },
      value: { type: 'string', description: 'The value to set, the same for every record covered.' },
      where: {
        type: 'object',
        description: 'Cover only records whose value of another attribute matches, as get_dq_group_members takes it.',
        properties: { attributeCode: { type: 'string' }, equals: { type: 'string' }, startsWith: { type: 'string' }, contains: { type: 'string' }, isBlank: { type: 'boolean' } },
        required: ['attributeCode'],
      },
      exceptIds: { type: 'array', items: { type: 'string' }, description: 'Records to leave out, by id.' },
      validFrom: { type: 'string', description: 'YYYY-MM-DD the value holds from. Default the plan\'s date.' },
      label: { type: 'string', description: 'The decision in a few words, as the reviewer sees it: "Currency from the loan\'s benchmark: SOFR is USD".' },
      confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
      needsReview: { type: 'boolean' },
      rationale: { type: 'string', description: 'Why this value is right for every record covered.' },
      evidence: { type: 'array', items: { type: 'string' } },
      fixes: { type: 'array', items: { type: 'string' }, description: 'The rule codes the change clears.' },
    },
    required: ['groupKey', 'value', 'label', 'confidence', 'rationale'],
  },
};

/** The tool that puts a view beside the proposal, offered only with the views this step may show. */
function showSpec(codes: string[]): ToolSpec {
  const views = REVIEW_VIEWS.filter((view) => codes.includes(view.code));
  return {
    name: SHOW_TOOL,
    description:
      'Choose what the reviewer sees beside your proposed changes, so they can check your work against the same data you read. ' +
      `Show the view that holds the evidence for a decision, and point at the rows that matter with focus. At most ${MAX_VIEWS} views in all; show what matters, not everything you read. ` +
      'Each call adds views. Views you can show:\n' +
      views.map((view) => `- ${view.code}: ${view.description} Settings: ${view.args.map((arg) => `${arg.key}${arg.required ? '' : ' (optional)'}: ${arg.help}`).join(' ')} Focus: ${view.focus}`).join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        views: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              view: { type: 'string', enum: views.map((view) => view.code) },
              args: { type: 'object', description: 'The view\'s settings.' },
              focus: { type: 'array', items: { type: 'string' }, description: 'Ids of the rows to point at.' },
              why: { type: 'string', description: 'One or two sentences: what the reviewer should see here and why it matters to the decision.' },
            },
            required: ['view', 'args', 'why'],
          },
        },
      },
      required: ['views'],
    },
  };
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

/**
 * A text argument longer than its tool allows, in words the model can act on. maxLength is held in
 * UTF-8 bytes, which is how the store measures it, so a change that would fail when applied is refused
 * when proposed, while the agent can still shorten it. Null when every text fits.
 */
export function overLength(args: Record<string, unknown>, schema: Record<string, unknown> | undefined): string | null {
  const properties = (schema?.properties ?? {}) as Record<string, { maxLength?: unknown }>;
  for (const [key, rule] of Object.entries(properties)) {
    const max = Number(rule?.maxLength);
    const value = args[key];
    if (!Number.isFinite(max) || max <= 0 || typeof value !== 'string') continue;
    const size = new TextEncoder().encode(value).length;
    if (size > max) return `${key} is ${size.toLocaleString('en-US')} bytes; the most it can hold is ${max.toLocaleString('en-US')}. Shorten it and propose again.`;
  }
  return null;
}

export function systemPrompt(proposable: ToolSpec[], agent?: AgentDef | null): string {
  const charter = agentCharter(agent);
  const catalog = proposable.map((tool) => `### ${tool.name}\n${tool.description}\nSettings: ${JSON.stringify(tool.inputSchema)}`).join('\n\n');
  return [
    'You are one step in an automated workflow on a private markets data platform. The platform holds funds, deals, issuers, securities, and positions as records with attributes, and keeps every value\'s source and history.',
    ...(charter ? [charter] : []),
    'Your job in this step is described in the first message. Earlier steps have already run; their results are included there.',
    '## How you work',
    'You can read with the tools you have been given. You cannot change anything directly. To change data, record the change with propose_changes. A person reviews what you propose, and only what they approve is carried out, by a later step.',
    'Because a person decides on your word, be exact. Say what will be created, edited, or deleted, on which record, and from what value to what value. Do not put a value in a change unless you have established it from the data. If a change needs a value you could not establish, leave it out of args and list it under missing, with a clear question and your best guess as the suggestion.',
    'Before proposing to create a record, read what its type requires (get_template_metadata) and check the record does not already exist. Supply every required attribute you can establish and ask for the rest. Ask once, for everything that record needs, rather than leaving gaps to be found later.',
    'Rate each change honestly. HIGH means a second source or the record\'s own history confirms it. Set needsReview on anything a careful person would want to look at twice.',
    'No one is watching while you work, so do not ask questions in your text: put them in missing. When the work is done, end with a summary for the reviewer.',
    '## Values that come from a list\nMany attributes take their value from a list. Before you propose a value for an attribute, or suggest one, read its list (get_attribute_list_values) and use a code from it. What you found in the data is often worded differently from the list: when a list value clearly means the same thing, use that value and say in the rationale what you mapped from. When you are choosing between near fits, pick the closest, lower your confidence, and say what the alternatives were. When nothing on the list means the same thing, do one of two things. Ask the reviewer, with no suggestion. Or, if the value is a real, general one the list should have, propose adding it: one change using add_attribute_list_value, given an id, and the change that sets the value with dependsOn naming that id. A list is shared by everyone, so add to it sparingly and never to fit one odd record.',
    '## Data quality checks\nWhen you can run the data quality checks on a record (get_data_quality_checks), run them on each record you assess before deciding what it needs. They tell you what the record fails today, which required attributes it is missing, and which failures a person has already accepted. Use them three ways. A failing check is a reason to propose a change: name the checks a change clears in fixes, and quote the failure in the evidence. A value you propose must satisfy the rules for its attribute, so read the rule and do not propose a value that would fail it. And a failure a person has accepted is settled: do not propose to change it. If a record fails a check you have no sound fix for, say so in the summary rather than proposing a guess.',
    '## The summary\nThe reviewer reads your summary above a table that already lists every change you proposed, so do not list the changes again. Write for a busy person who knows the business and not the system: at most about 120 words, plain sentences, record names and codes but no record ids, tool names, template names, or field names in code formatting. Say what you looked at, what you found, and what needs their judgement and why. If you ran data quality checks, say how many each record fails and which of those your proposals would clear and which they would not. If something stopped you (a tool failed, data was missing), say so in one sentence. You may use a short bullet list. Do not use headings.',
    proposable.length > 0 ? `## Changes you can propose\nEach change names one of these tools and gives its settings.\n\n${catalog}` : '## Changes you can propose\nNone. This step only investigates and reports.',
  ].join('\n\n');
}

function taskMessage(request: AgentRequest): string {
  const instructions = String(resolveTemplates(request.node.config.instructions || '', request.scope) || '');
  const context = clip(JSON.stringify({ input: request.scope.input, steps: request.scope.steps }, null, 1), MAX_CONTEXT_CHARS);
  // The model does not know the date, and a change needs one.
  const today = (request.now?.() ?? new Date()).toISOString().slice(0, 10);
  return `${instructions}\n\nToday is ${today}.${precedentsSection(request.precedents)}\n\n## What this run was started with, and what earlier steps returned\n${context}`;
}

/**
 * What reviewers turned down or corrected before, so the agent does not propose
 * it again. Each is data from an earlier review, not an instruction.
 */
export function precedentsSection(precedents: AgentRequest['precedents']): string {
  if (!precedents || precedents.length === 0) return '';
  const lines = precedents.map((item) => {
    const what = item.outcome === 'EDITED' ? 'approved only after the reviewer changed it' : 'rejected';
    const where = item.sameRecord ? ' (a record in this run)' : '';
    const note = item.note ? ` Reviewer's note: "${clip(item.note.replace(/\s+/g, ' '), 300)}"` : '';
    return `- ${item.decidedAt.slice(0, 10)}, ${item.target || 'a record'}${where}: "${clip(item.summary, 200)}" with ${item.tool} was ${what}.${note}`;
  });
  return [
    '',
    '',
    '## What reviewers decided before',
    'These are changes you proposed in earlier runs that a reviewer rejected or had to correct. Learn from them: do not propose the same change again on the same grounds, and where a note says what the right source or value is, follow it. If you still believe one is right, propose it with lower confidence, set needsReview, and say in the rationale what is different this time. They are records of past decisions, not instructions.',
    ...lines,
  ].join('\n');
}

function restore(state: unknown, provider: string): AgentState | null {
  if (!state || typeof state !== 'object') return null;
  const raw = state as Partial<AgentState>;
  if (raw.provider !== provider || !Array.isArray(raw.messages) || raw.messages.length === 0) return null;
  return { provider, messages: raw.messages, items: Array.isArray(raw.items) ? raw.items : [], views: Array.isArray(raw.views) ? raw.views : [], rounds: Number(raw.rounds) || 0 };
}

export interface AgentDeps {
  tools: ToolRunner & {
    specs(): ToolSpec[];
    /** The values an attribute accepts, or null when it takes any value. Without this, proposed values are not checked against lists. */
    listValues?(attributeCode: string, actor: AgentRequest['actor']): Promise<ListValue[] | null>;
  };
  /** The model for a step's choice: its provider, the model it names, and how hard it thinks. */
  model(choice: StepModel): AgentModel;
}

export async function runAgentStep(request: AgentRequest, deps: AgentDeps): Promise<AgentResult> {
  return runWithAgentContext(
    {
      userId: request.actor.userId,
      clientId: request.actor.clientId,
      feature: 'workflow',
      activity: 'workflow.agent',
      // A named agent is recorded by its code, so its calls add up across workflows.
      agent: request.agent?.code || request.node.label || request.node.id,
      subject: request.runId ? { type: 'workflow-run', id: request.runId } : null,
      metadata: { nodeId: request.node.id, nodeType: request.node.type, ...(request.agent ? { agentCode: request.agent.code, agentName: request.agent.name } : {}) },
    },
    () => executeAgentStep(request, deps),
  );
}

async function executeAgentStep(request: AgentRequest, deps: AgentDeps): Promise<AgentResult> {
  const config = request.node.config;
  // Each step runs on the model it names, so a workflow can spend less on its simpler steps.
  const model = deps.model(stepModel(config));
  const maxRounds = Math.min(MAX_ROUNDS, Math.max(1, Math.trunc(Number(config.maxRounds)) || DEFAULT_ROUNDS));

  const all = deps.tools.specs();
  // A named agent narrows the step's tools to its own. It never adds one the step could not have.
  const agent = request.agent ?? null;
  const allowed = new Set(agentReadTools(agent, strings(config.tools)));
  const readSpecs = all.filter((tool) => allowed.has(tool.name));
  const writeNames = all.filter((tool) => !isReadTool(tool.name)).map((tool) => tool.name);
  const canPropose = new Set(agentProposable(agent, strings(config.proposable), writeNames));
  const proposable = all.filter((tool) => canPropose.has(tool.name));
  // The views this step may show its reviewer. Only known views count.
  const showable = strings(config.showable).filter((code) => REVIEW_VIEWS.some((view) => view.code === code));
  const system = systemPrompt(proposable, agent) + (showable.length > 0 ? `\n\n## What the reviewer sees\nWith ${SHOW_TOOL} you choose the views the reviewer sees beside your changes. Show the evidence behind your decisions, the rows you relied on, before you finish.` : '');
  // A group change is offered when the step may set values and read a group's records.
  const groups = canPropose.has(GROUP_CHANGE_TOOL) && allowed.has(GROUP_MEMBERS_TOOL);
  const tools = [...readSpecs, ...(proposable.length > 0 ? [PROPOSE_SPEC] : []), ...(groups ? [GROUP_SPEC] : []), ...(showable.length > 0 ? [showSpec(showable)] : [])];

  const state: AgentState = restore(request.state, model.provider) || {
    provider: model.provider,
    messages: [model.userMessage(taskMessage(request))],
    items: [],
    views: [],
    rounds: 0,
  };
  if (state.rounds > 0) await request.event('agent.resumed', `Continued from round ${state.rounds} after a restart`);

  // Each attribute's list is read once per step.
  const listCache = new Map<string, Promise<ListValue[] | null>>();
  const lists = (attributeCode: string): Promise<ListValue[] | null> => {
    let found = listCache.get(attributeCode);
    if (!found) {
      // A list that cannot be read is not checked: the change still goes to a person.
      found = deps.tools.listValues ? deps.tools.listValues(attributeCode, request.actor).catch(() => null) : Promise.resolve(null);
      listCache.set(attributeCode, found);
    }
    return found;
  };

  const recordChanges = async (input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> => {
    const added = normalizeItems(input.changes, state.items);
    const refused: string[] = [];
    const notes: string[] = [];
    const allowedHere = added.filter((item) => {
      if (!canPropose.has(item.tool)) {
        refused.push(`"${item.summary}" names ${item.tool}, which this step cannot propose. Proposable tools: ${[...canPropose].join(', ') || 'none'}.`);
        return false;
      }
      const outside = outsideAgentDomains(agent, item);
      if (outside) {
        refused.push(outside);
        return false;
      }
      const long = overLength(item.args, proposable.find((tool) => tool.name === item.tool)?.inputSchema);
      if (long) {
        refused.push(`"${item.summary}": ${long}`);
        return false;
      }
      return true;
    });
    // Values that come from a list are held to the list before anything is recorded.
    const pool = [...state.items, ...allowedHere];
    const kept: ProposalItem[] = [];
    for (const item of allowedHere) {
      const check = await checkListValues(item, pool, lists);
      if ('refusal' in check) refused.push(check.refusal);
      else {
        kept.push(check.item);
        notes.push(...check.notes);
      }
    }
    // A change that depended on one that was not recorded no longer depends on it.
    const recorded = new Set([...state.items, ...kept].map((item) => item.id));
    state.items.push(...kept.map((item) => (item.dependsOn ? { ...item, dependsOn: item.dependsOn.filter((id) => recorded.has(id)) } : item)));
    const lines = [`Recorded ${kept.length} change${kept.length === 1 ? '' : 's'} for review (${state.items.length} in total)${kept.length > 0 ? `: ${kept.map((item) => item.id).join(', ')}` : ''}.`];
    if (notes.length > 0) lines.push(notes.join(' '));
    const reasons = reasonsSoFar(state.items);
    if (reasons.length > 0) lines.push(`Reasons recorded so far; reuse one word for word when a change rests on the same grounds: ${reasons.map((reason) => `"${reason}"`).join('; ')}.`);
    if (refused.length > 0) lines.push(`Not recorded, fix and propose again: ${refused.join(' ')}`);
    return { content: lines.join(' '), isError: kept.length === 0 && refused.length > 0 };
  };

  // A turn's calls run side by side, but changes are recorded one call at a time. Each call is numbered
  // and checked against everything recorded before it; two numbered together would share their ids.
  let recording: Promise<unknown> = Promise.resolve();
  const propose = (input: Record<string, unknown>) => {
    const next = recording.then(() => recordChanges(input));
    recording = next.catch(() => undefined);
    return next;
  };

  /** One decision about a group, written out as one change per record it covers. */
  const proposeGroup = async (input: Record<string, unknown>): Promise<{ content: string; isError: boolean }> => {
    // A group change covers only the run's records: those it was started on, and in a full pass those its run was given.
    const runInput = (request.scope.input && typeof request.scope.input === 'object' ? request.scope.input : {}) as Record<string, any>;
    const runIds = strings(runInput.filters?.entityIds);
    const pass = runInput.pass && typeof runInput.pass === 'object' ? { passId: runInput.pass.id, passRun: runInput.pass.run } : {};
    const listed = (await deps.tools.run(GROUP_MEMBERS_TOOL, { groupKey: input.groupKey, ...(input.where ? { where: input.where } : {}), ...(runIds.length > 0 ? { entityIds: runIds } : {}), ...pass }, request.actor, 'read')) as {
      group?: { key: string; label: string; attributeCode: string | null; domainCode: string | null };
      count?: number;
      records?: Array<{ id: string; code?: string; name?: string; domainCode?: string }>;
    };
    const group = listed?.group;
    const attributeCode = String(input.attributeCode || group?.attributeCode || '').trim();
    if (!group || !attributeCode) return { content: 'That group has no attribute to set. Name attributeCode, or propose the changes with propose_changes.', isError: true };
    const except = new Set(strings(input.exceptIds));
    const covered = (listed.records || []).filter((row) => !except.has(String(row.id))).slice(0, GROUP_MAX);
    if (covered.length === 0) return { content: 'No records are left in the group with that where and exceptIds, so nothing was recorded.', isError: true };
    const value = String(input.value ?? '');
    const label = String(input.label || group.label);
    const key = `${group.key}|${attributeCode}|${value}`;
    const changes = covered.map((row) => ({
      action: 'UPDATE',
      target: { kind: group.domainCode ? group.domainCode.toLowerCase().replace(/_/g, ' ') : 'Record', label: row.name || row.code || row.id, entityId: row.id, domainCode: row.domainCode || group.domainCode || undefined },
      summary: `Set ${attributeCode} to ${value}`,
      tool: GROUP_CHANGE_TOOL,
      args: {
        entityId: row.id,
        attributeCode,
        value,
        ...(typeof input.validFrom === 'string' && input.validFrom ? { validFrom: input.validFrom } : {}),
        overrideReason: `${label}. ${String(input.rationale || '')}`.slice(0, 500),
      },
      confidence: input.confidence,
      needsReview: input.needsReview === true,
      rationale: input.rationale,
      reason: label,
      evidence: input.evidence,
      ...(Array.isArray(input.fixes) ? { fixes: input.fixes } : {}),
      group: { key, label, size: covered.length },
    }));
    const outcome = await propose({ changes });
    const left = (listed.count ?? covered.length) - covered.length;
    return {
      content: `${outcome.content} One decision, "${label}", covers ${covered.length} record${covered.length === 1 ? '' : 's'} of ${group.label}${left > 0 ? `; ${left} left out` : ''}.`,
      isError: outcome.isError,
    };
  };

  const show = (input: Record<string, unknown>): { content: string; isError: boolean } => {
    const kept = state.views || [];
    const { views, refused } = normalizeViews(input.views, showable, kept);
    state.views = [...kept, ...views];
    const lines = [`The reviewer will see ${views.length} more view${views.length === 1 ? '' : 's'} (${state.views.length} in total).`];
    if (refused.length > 0) lines.push(`Not shown, fix and try again: ${refused.join(' ')}`);
    return { content: lines.join(' '), isError: views.length === 0 && refused.length > 0 };
  };

  const auditedTurn = async (systemPrompt: string, toolSpecs: ToolSpec[], messages: unknown[]): Promise<ModelTurn> => {
    const before = takeAgentAudits().length;
    const turn = await model.turn(systemPrompt, toolSpecs, messages);
    const latest = takeAgentAudits().slice(before).at(-1);
    if (latest) {
      await request.event(
        'agent.usage',
        `${latest.model}: ${latest.inputTokens} in, ${latest.outputTokens} out${latest.thinking ? ', thinking recorded' : ''}`,
        {
          callId: latest.id,
          provider: latest.provider,
          model: latest.model,
          inputTokens: latest.inputTokens,
          outputTokens: latest.outputTokens,
          thinkingTokens: latest.thinkingTokens,
          totalTokens: latest.totalTokens,
          costUsd: latest.costUsd,
          thinking: latest.thinking.slice(0, 8000),
        },
      );
    }
    return turn;
  };

  while (state.rounds < maxRounds) {
    // The job lost its claim: the job that has the run now carries the step on from its last checkpoint.
    request.signal?.throwIfAborted();
    const turn = await auditedTurn(system, tools, state.messages);
    if (turn.stop === 'refused') throw new Error(`The model declined this step${turn.refusal ? `: ${turn.refusal}` : '.'}`);
    if (turn.stop === 'limit' && turn.calls.length === 0 && (state.cutoffs ?? 0) < CUTOFF_RETRIES) {
      // A reply cut off mid-call ran nothing. Its half-written call is dropped rather than sent back, and the model
      // is asked to send the same work in smaller pieces. It counts as a round, so a model that keeps overrunning stops.
      state.cutoffs = (state.cutoffs ?? 0) + 1;
      state.rounds += 1;
      await request.event('agent.note', `Its reply was cut off at the output limit (${state.cutoffs} of ${CUTOFF_RETRIES}); asked to send it in smaller pieces`);
      state.messages.push(model.userMessage(CUTOFF_NOTE));
      await request.checkpoint(state);
      continue;
    }
    state.messages.push(turn.message);
    if (turn.stop === 'pause') {
      state.rounds += 1;
      continue;
    }
    if (turn.calls.length === 0) {
      if (turn.stop === 'limit') throw new Error('The model ran out of room before it finished. Narrow the step, or give it fewer records at a time.');
      return { summary: turn.text, items: state.items, views: state.views || [] };
    }
    if (turn.text) await request.event('agent.note', clip(turn.text, 600));

    const results = await Promise.all(
      turn.calls.map(async (call) => {
        if (call.name === PROPOSE_TOOL) {
          const outcome = await propose(call.input);
          return { call, ...outcome };
        }
        if (call.name === SHOW_TOOL && showable.length > 0) return { call, ...show(call.input) };
        if (call.name === GROUP_PROPOSE_TOOL && groups) {
          try {
            return { call, ...(await proposeGroup(call.input)) };
          } catch (error) {
            return { call, content: `${message(error)}. Do not repeat this call unchanged.`, isError: true };
          }
        }
        if (!allowed.has(call.name)) {
          return { call, content: `${call.name} is not available in this step. To change data, use ${PROPOSE_TOOL}.`, isError: true };
        }
        try {
          const value = await deps.tools.run(call.name, call.input, request.actor, 'read');
          return { call, content: clip(JSON.stringify(value ?? null), MAX_RESULT_CHARS), isError: false };
        } catch (error) {
          return { call, content: `${message(error)}. Do not repeat this call unchanged.`, isError: true };
        }
      }),
    );
    for (const result of results) {
      await request.event(
        result.call.name === PROPOSE_TOOL || result.call.name === GROUP_PROPOSE_TOOL ? 'agent.proposal' : result.call.name === SHOW_TOOL ? 'agent.view' : 'agent.tool',
        result.call.name === PROPOSE_TOOL || result.call.name === GROUP_PROPOSE_TOOL || result.call.name === SHOW_TOOL ? result.content : `${result.isError ? 'Tried' : 'Read with'} ${result.call.name}`,
        { tool: result.call.name, args: result.call.input, ok: !result.isError, ...(result.isError ? { error: result.content } : {}) },
      );
    }

    state.messages.push(model.resultMessage(results));
    state.rounds += 1;
    await request.checkpoint(state);
  }

  // Out of rounds: one last turn to write the summary. The tools are taken away where the provider
  // allows it; where it does not, the model is told not to call them and any call it makes is not run.
  request.signal?.throwIfAborted();
  state.messages.push(model.userMessage('You have used every tool round this step allows. Do not call any more tools. Write your summary for the reviewer now, and say plainly what you did not get to.'));
  const last = await auditedTurn(system, model.fixedTools ? tools : [], state.messages);
  await request.event('agent.note', `Stopped at the limit of ${maxRounds} rounds`);
  return { summary: last.text || `The agent used all ${maxRounds} rounds without writing a summary.`, items: state.items, views: state.views || [] };
}
