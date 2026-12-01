import { appPath, type BriefDoc, type BriefStatus, type BriefTopic } from '@tapestrai/graphql/src/lib/brief-format';
import { resolveFocus, type FocusChoice, type FocusRow } from '@tapestrai/graphql/src/lib/brief-focus';
import { BRIEF_LEVELS, DEFAULT_MIN_NAV_BPS, LEVEL_ORDER, LEVEL_TITLE, type BriefLevel } from '@tapestrai/graphql/src/lib/brief-hierarchy';
import { briefConfig, personaIn, type BriefConfigRows } from '@tapestrai/graphql/src/lib/brief-config';
import { briefPersona, briefWindow, themesToCheck, windowLabel, type BriefPersona } from '@tapestrai/graphql/src/lib/brief-personas';
import { domainHref } from '@tapestrai/graphql/src/lib/domain-routes';
import { runWithAgentContext } from '@tapestrai/mcp-server/src/agent/harness';
import type { AgentModel, ModelToolResult, ToolSpec } from './workflow/agent';
import type { Actor } from './workflow/engine';
import { scanChanges, scanText, type ChangeScan } from './brief-changes';
import { focusPass, focusText, type FocusPass } from './brief-focus-pass';
import { creditPass, creditText, type CreditPass } from './brief-credit-pass';

/**
 * Writes the morning brief the way an analyst would, for the person's persona
 * (brief-personas.ts): a portfolio manager hears about new investments,
 * realizations and company financials quarter over quarter; investor relations
 * about closes, calls and distributions; risk about breaches and headroom;
 * operations about the close. Each topic has a status, the line that matters,
 * a few key points, and a fuller read underneath.
 *
 * Before the model starts, the worker scans what was recorded in the window
 * (brief-changes.ts) for the kinds of record the persona watches, so "what is
 * new" comes from the data, not from the model's guess.
 *
 * The model reads the person's records with the same read-only tools a
 * workflow step has, run as the person (their grants apply), and hands the
 * brief back through write_brief. It cannot change anything.
 *
 * Without a model, or when the model fails, the brief is the changes grouped
 * by topic, and says that no analysis was written.
 */

export interface BriefFollow {
  id: string;
  subjectType: string;
  subjectId: string | null;
  subjectCode: string | null;
  label: string;
}

export interface BriefInputEvent {
  id: string;
  kind?: string;
  summary: string;
  occurredAt: string;
  subjectType?: string;
  subjectId?: string | null;
  subjectCode?: string | null;
  href?: string;
}

export interface BriefRequest {
  actor: Actor;
  follows: BriefFollow[];
  events: BriefInputEvent[];
  truncated: boolean;
  now: Date;
  /** The persona code; unknown or missing is the default persona. */
  persona?: string | null;
  /** How far back to look; missing is the persona's default. */
  windowDays?: number | null;
  /** When the last brief was written, if there was one. */
  lastBriefAt?: string | null;
  /** The person's own focus choices (ops.brief_focus); missing areas follow the persona. */
  focus?: FocusRow[] | null;
  /** The client's own personas and focus areas (ops.brief_config_rows); missing is the shipped set. */
  config?: BriefConfigRows | null;
}

export interface BriefTools {
  specs(): ToolSpec[];
  run(name: string, args: Record<string, unknown>, actor: Actor, need: 'read'): Promise<unknown>;
}

export interface BriefWriterDeps {
  tools: BriefTools;
  model: () => AgentModel;
}

export interface WrittenBrief {
  doc: BriefDoc;
  /** False when the changes were listed without analysis. */
  analysed: boolean;
  problem?: string;
}

/** The tools an analyst catching someone up needs: read the records, the numbers, the exceptions, the files. */
export const BRIEF_TOOLS = [
  'search_entities',
  'get_entity',
  'list_entities',
  'get_model_map',
  'query_data',
  'compare_asof',
  'analyze_rows',
  'get_temporal_history',
  'list_compliance_rules',
  'list_compliance_breaches',
  'get_dq_summary',
  'list_dq_exceptions',
  'list_fund_closes',
  'get_nav_breaks',
  'get_nav_reconciliation',
  'list_load_batches',
  'list_position_file_imports',
  'list_documents',
  'search_documents',
  'get_borrower_financials',
  'list_narrative_runs',
  'get_narrative_run',
  'read_surface',
] as const;

export const WRITE_BRIEF = 'write_brief';

const STATUSES: BriefStatus[] = ['ACTION', 'WATCH', 'ON_TRACK', 'QUIET'];

const WRITE_BRIEF_SPEC: ToolSpec = {
  name: WRITE_BRIEF,
  description: 'Hand back the finished brief. Call it once, when every topic is researched. Nothing is sent until you call it.',
  inputSchema: {
    type: 'object',
    required: ['overview', 'topics'],
    properties: {
      overview: {
        type: 'string',
        description: 'Two to four sentences across the whole book: what moved, what needs the reader today, and what can wait. Plain prose, no headings or lists.',
      },
      topics: {
        type: 'array',
        description: 'One card per followed fund, CLO or deal (a feeder or sleeve whose parent fund is followed goes inside the parent\'s card), then "Elsewhere in the book" when needed, then "Data operations" when a file blocks something.',
        items: {
          type: 'object',
          required: ['followIds', 'title', 'kind', 'status', 'headline', 'points', 'sections'],
          properties: {
            followIds: { type: 'array', items: { type: 'string' }, description: 'The follow ids this topic covers, from the task.' },
            title: { type: 'string', description: 'The record or theme, as the reader knows it, e.g. "Meridian Direct Lending IV".' },
            kind: { type: 'string', description: 'What it is, one or two words: Fund, CLO, Deal, Data operations.' },
            status: { type: 'string', enum: STATUSES, description: 'ACTION: the reader must do something. WATCH: moving the wrong way or unresolved. ON_TRACK: fine, with evidence. QUIET: nothing to report.' },
            headline: { type: 'string', description: 'One sentence about the fund as a whole: the single thing that matters, with its number.' },
            points: {
              type: 'array',
              items: { type: 'string' },
              description: 'Two to four key points, top down: the fund first, then its issuers, then its positions. Each one short sentence with a figure.',
            },
            sections: {
              type: 'array',
              description: 'The drill-in, one per level that has something material, top down. Leave out a level with nothing to say, unless it is pinned.',
              items: {
                type: 'object',
                required: ['level', 'body'],
                properties: {
                  level: { type: 'string', enum: LEVEL_ORDER, description: BRIEF_LEVELS.map((level) => `${level.code}: ${level.title}`).join('. ') },
                  body: { type: 'string', description: 'Markdown: what moved at this level, why, what it means for the fund, and the next step. A small table where it helps. 60 to 200 words.' },
                },
              },
            },
            detail: { type: 'string', description: 'Optional: anything that fits no level.' },
          },
        },
      },
    },
  },
};

const MAX_ROUNDS = 18;
const TOOL_RESULT_CHARS = 14000;
const SNAPSHOT_CHARS = 6000;

function clip(value: unknown, limit: number): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > limit ? `${text.slice(0, limit)}… [cut at ${limit} characters]` : text;
}

/** The focus areas that are on, pinned first, each with what it covers and when a move counts. */
export function focusLines(choices: FocusChoice[]): string {
  return choices
    .filter((choice) => choice.enabled)
    .sort((x, y) => Number(y.pinned) - Number(x.pinned))
    .map(
      (choice) =>
        `- **${choice.area.name}**${choice.pinned ? ' (pinned: always said, even when quiet)' : ''}: ${choice.area.description} Material: a move of ${choice.minChangePct}% or more, or ${choice.minChangePoints} points or more for rates, shares and multiples; any change of status.`,
    )
    .join('\n');
}

export function briefSystemPrompt(
  now: Date,
  persona: BriefPersona = briefPersona(null),
  windowDays = persona.windowDays,
  choices: FocusChoice[] = resolveFocus(persona.focus, null),
  minNavBps = DEFAULT_MIN_NAV_BPS,
): string {
  const today = now.toISOString().slice(0, 10);
  const asks = persona.themes.map((theme) => `- ${theme.label}: ${theme.ask}`).join('\n');
  const levels = BRIEF_LEVELS.map((level) => `${BRIEF_LEVELS.indexOf(level) + 1}. ${level.title} (${level.code}): ${level.description}`).join('\n');
  return `You are a senior analyst on a private markets investment team. Each morning you catch up ${persona.audience} on the book before their first meeting. Today is ${today}. This brief covers the ${windowLabel(windowDays)}.

## What this reader wants
${persona.description}
${persona.voice}

## Top down
Start high and drill down. The overview is the whole book in two to four sentences. Then one card per followed fund, CLO or deal, most pressing first. A feeder or sleeve whose parent fund is also followed goes inside the parent's card, not on its own.

Each card's headline and points are about the fund as a whole. Its drill-in has sections, in this order, only where something is material:
${levels}

Never report a position on its own. A position matters only for what it does to its fund: say the fund-level effect first, then the positions that drove it, each with its share of NAV or its dollar effect. Positions smaller than ${minNavBps} bps of the fund's NAV are already rolled up in the task: report them as one line, if at all. An issuer's financials belong in the Issuer financial review of each fund that holds it, with what the fund holds. An issuer no followed fund holds goes on one card at the end, "Elsewhere in the book", only if it is material.

## Their focus areas
These decide what is material. A change outside them is not news to this reader: an edited contract, a memo, an identifier, a description, a re-delivered value. Leave it out; say the week was quiet instead.
${focusLines(choices)}

Followed alerts and feeds (late, failed or waiting files) share one "Data operations" card, last, and only when a file blocks something in the reader's focus.

## What this reader asks, by theme
${asks}

## How you work
- Start from "Your funds, top down": each followed record's surface figures that moved past the thresholds, already placed at their level, against the window start, the last quarter-end and a year earlier. Explain the fund-level moves first, then what drove them. Open the record with read_surface or query_data when you need the cause.
- Then "Company financials": each borrower with new financials, quarter over quarter and year over year with covenant cushions, and which followed funds hold it. Do not call get_borrower_financials again for the same borrowers.
- Then "What was recorded": new records in the reader's focus. Something is new when it was not known at the start of the window.
- Quantify everything: amounts, prices, percentages, multiples, dates. Name the company, the fund, the investor.
- Keep it tight: a few well-chosen calls. Stop when you can write the cards well.

## How you write
- Lead with what changed and what it means for the fund, then what to do about it. The reader reads the headline and the points; the sections are for drilling in.
- Write like an analyst, not a system: no "the record shows", no field codes, no tab paths, no ids, no hedging filler. Short sentences. Direct, and opinionated where the evidence supports it.
- Every figure comes from a tool result or the task in this conversation. Never invent a number, a date or a name. If something that matters is not on file, say so.

## Finishing
Call ${WRITE_BRIEF} once with every card. Do not write the brief as a plain message.`;
}

const STATUS_RANK: Record<BriefStatus, number> = { ACTION: 0, WATCH: 1, ON_TRACK: 2, QUIET: 3 };
const LAST_CARDS = ['elsewhere in the book', 'data operations'];

/** Funds most pressing first; "Elsewhere in the book" and "Data operations" last. The model's order breaks ties. */
export function orderCards(topics: BriefTopic[]): BriefTopic[] {
  const rank = (topic: BriefTopic) => {
    const last = LAST_CARDS.indexOf(topic.title.trim().toLowerCase()) >= 0 ? LAST_CARDS.indexOf(topic.title.trim().toLowerCase()) : LAST_CARDS.indexOf(topic.kind.trim().toLowerCase());
    return last >= 0 ? 100 + last : STATUS_RANK[topic.status];
  };
  return topics.map((topic, index) => ({ topic, index })).sort((x, y) => rank(x.topic) - rank(y.topic) || x.index - y.index).map((entry) => entry.topic);
}

/** The drill-in, top down: each level's section under its title, in level order. A heading the model wrote inside a section is kept below it. */
export function assembleSections(sections: unknown, extra: string): string {
  const bodies = new Map<BriefLevel, string[]>();
  for (const item of Array.isArray(sections) ? sections : []) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const level = String(row.level || '') as BriefLevel;
    const body = typeof row.body === 'string' ? row.body.trim() : '';
    if (!LEVEL_ORDER.includes(level) || !body) continue;
    bodies.set(level, [...(bodies.get(level) || []), body.replace(/^#{1,3}\s+/gm, '#### ')]);
  }
  const parts = LEVEL_ORDER.filter((level) => bodies.has(level)).map((level) => `### ${LEVEL_TITLE[level]}\n\n${bodies.get(level)!.join('\n\n')}`);
  const rest = extra.trim();
  return [rest ? rest.replace(/^#{1,3}\s+/gm, '#### ') : '', ...parts].filter(Boolean).join('\n\n');
}

/** Where a follow's topic links to. */
export function followHref(follow: BriefFollow, domainCode: string | null): string | null {
  if (follow.subjectType === 'ENTITY' && follow.subjectId && domainCode) return `${domainHref(domainCode)}/${follow.subjectId}`;
  if (follow.subjectType === 'FEED' || follow.subjectType === 'KIND') return '/admin/feeds';
  return null;
}

/** The events that belong to one follow. A record's own events; a feed's; a kind of alert's. */
export function eventsFor(follow: BriefFollow, events: BriefInputEvent[]): BriefInputEvent[] {
  return events.filter((event) =>
    follow.subjectType === 'KIND'
      ? event.kind === follow.subjectCode
      : !!follow.subjectId && (event.subjectId === follow.subjectId || (follow.subjectType === 'ENTITY' && event.subjectCode != null && event.subjectCode === follow.subjectCode)),
  );
}

/** The records a snapshot (get_entity) sits under: its parents of the same kind, such as the fund a feeder feeds. */
export function parentsOf(snapshot: unknown): string[] {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const row = snapshot as Record<string, unknown>;
  const own = typeof row.domain_code === 'string' ? row.domain_code : null;
  const links = Array.isArray(row.parent_relationships) ? (row.parent_relationships as Array<Record<string, unknown>>) : [];
  return links
    .filter((link) => typeof link.parent_entity_id === 'string' && (!own || link.parent_domain_code === own))
    .map((link) => link.parent_entity_id as string);
}

function domainOf(snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== 'object') return null;
  const row = snapshot as Record<string, unknown>;
  for (const key of ['domain_code', 'domainCode']) if (typeof row[key] === 'string') return row[key] as string;
  for (const key of ['entity', 'data', 'record']) {
    const inner = domainOf(row[key]);
    if (inner) return inner;
  }
  return null;
}

function taskMessage(
  request: BriefRequest,
  snapshots: Map<string, unknown>,
  scan: ChangeScan | null,
  persona: BriefPersona = briefPersona(request.persona),
  choices: FocusChoice[] = resolveFocus(persona.focus, request.focus),
  pass: FocusPass | null = null,
  credit: CreditPass | null = null,
): string {
  const lines: string[] = ['# What the reader follows', ''];
  for (const follow of request.follows) {
    const what =
      follow.subjectType === 'ENTITY'
        ? `record ${follow.subjectId}`
        : follow.subjectType === 'FEED'
          ? `file feed ${follow.subjectId}`
          : `every alert of kind ${follow.subjectCode}`;
    lines.push(`- follow ${follow.id}: "${follow.label}" (${what})`);
  }
  if (pass) lines.push('', focusText(pass));
  if (credit) lines.push('', creditText(credit));
  if (scan) {
    lines.push('', scanText(scan));
    const areas = choices.filter((choice) => choice.enabled).map((choice) => ({ label: choice.area.name, domains: choice.area.domains }));
    const checks = themesToCheck(areas, scan.domains.map((domain) => domain.domain));
    if (checks.length > 0) {
      lines.push('', '# Required checks', 'These themes had activity in the window. Open the records named above for each, decide whether something is new or changed, and either write the card or say in the overview that you checked and found nothing.');
      for (const check of checks) lines.push(`- ${check.label}: ${check.domains.join(', ')}`);
    }
  }
  lines.push('', '# Change notes since the last brief');
  if (request.events.length === 0) lines.push('None.');
  for (const event of request.events) lines.push(`- ${event.occurredAt.slice(0, 16).replace('T', ' ')} UTC ${event.kind || ''}: ${event.summary}`);
  if (request.truncated) lines.push('- (More changes are waiting; these are the oldest.)');
  if (snapshots.size > 0) {
    lines.push('', '# Each followed record as it stands (from get_entity, cut short)');
    for (const [id, snapshot] of snapshots) lines.push('', `## ${id}`, clip(snapshot, SNAPSHOT_CHARS));
  }
  lines.push('', `Write top down: each followed fund, then its issuers, then its positions. Then call ${WRITE_BRIEF}.`);
  return lines.join('\n');
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : [];
}

/** The model's brief, held to the shape, with each topic linked from its follow. */
export function normalizeBrief(input: Record<string, unknown>, follows: BriefFollow[], domains: Map<string, string | null>): BriefDoc | null {
  const overview = typeof input.overview === 'string' ? input.overview.trim() : '';
  const raw = Array.isArray(input.topics) ? input.topics : [];
  const byId = new Map(follows.map((follow) => [follow.id, follow]));
  const topics: BriefTopic[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title) continue;
    const status = STATUSES.includes(row.status as BriefStatus) ? (row.status as BriefStatus) : 'QUIET';
    // The model sometimes names the record id, or no id at all: match those too, then the title.
    const named = strings(row.followIds);
    const covered = [
      ...named.map((id) => byId.get(id) || follows.find((follow) => follow.subjectId === id)),
      follows.find((follow) => follow.label.trim().toLowerCase() === title.toLowerCase()),
    ].filter((follow): follow is BriefFollow => !!follow);
    const first = covered[0];
    topics.push({
      title,
      kind: typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : 'Topic',
      status,
      href: first ? appPath(followHref(first, first.subjectId ? domains.get(first.subjectId) ?? null : null)) : null,
      headline: typeof row.headline === 'string' ? row.headline.trim() : '',
      points: strings(row.points).slice(0, 5),
      detail: assembleSections(row.sections, typeof row.detail === 'string' ? row.detail : ''),
    });
  }
  if (!overview && topics.length === 0) return null;
  return { overview, topics };
}

/** The changes, grouped by what they are about, with no analysis. */
export function listedBrief(request: BriefRequest, problem: string | null, domains: Map<string, string | null> = new Map()): BriefDoc {
  const used = new Set<string>();
  const line = (event: BriefInputEvent) => {
    used.add(event.id);
    return `${event.summary} (${event.occurredAt.slice(0, 16).replace('T', ' ')} UTC)`;
  };
  const topics: BriefTopic[] = request.follows.map((follow) => {
    const mine = eventsFor(follow, request.events);
    return {
      title: follow.label,
      kind: follow.subjectType === 'ENTITY' ? 'Record' : follow.subjectType === 'FEED' ? 'Feed' : 'Alerts',
      status: 'QUIET' as BriefStatus,
      href: appPath(followHref(follow, follow.subjectId ? domains.get(follow.subjectId) ?? null : null)),
      headline: mine.length === 0 ? 'No changes since the last brief.' : `${mine.length} change${mine.length === 1 ? '' : 's'} since the last brief.`,
      points: mine.slice(0, 4).map(line),
      detail: mine.length > 4 ? mine.slice(4).map((event) => `- ${line(event)}`).join('\n') : '',
    };
  });
  const rest = request.events.filter((event) => !used.has(event.id));
  if (rest.length > 0) {
    topics.push({ title: 'Other changes', kind: 'Changes', status: 'QUIET', href: null, headline: `${rest.length} other change${rest.length === 1 ? '' : 's'}.`, points: rest.slice(0, 4).map(line), detail: '' });
  }
  const why = problem ? ` No analysis was written today: ${problem}` : '';
  return {
    overview: `${request.events.length === 0 ? 'Nothing you follow changed since the last brief.' : `${request.events.length} change${request.events.length === 1 ? '' : 's'} across what you follow.`}${why}`,
    topics,
  };
}

async function snapshotsFor(request: BriefRequest, tools: BriefTools): Promise<Map<string, unknown>> {
  const snapshots = new Map<string, unknown>();
  await Promise.all(
    request.follows
      .filter((follow) => follow.subjectType === 'ENTITY' && follow.subjectId)
      .map(async (follow) => {
        try {
          snapshots.set(follow.subjectId as string, await tools.run('get_entity', { entityId: follow.subjectId }, request.actor, 'read'));
        } catch (error) {
          snapshots.set(follow.subjectId as string, { problem: error instanceof Error ? error.message : String(error) });
        }
      }),
  );
  return snapshots;
}

export async function writeBrief(request: BriefRequest, deps: BriefWriterDeps): Promise<WrittenBrief> {
  return runWithAgentContext(
    { userId: request.actor.userId, clientId: request.actor.clientId, feature: 'assistant', activity: 'assistant.brief', agent: 'morning-brief' },
    () => compose(request, deps),
  );
}

async function compose(request: BriefRequest, deps: BriefWriterDeps): Promise<WrittenBrief> {
  const config = briefConfig(request.config);
  const persona = personaIn(config, request.persona);
  const windowDays = briefWindow(request.windowDays, persona);
  const since = new Date(request.now.getTime() - windowDays * 86_400_000);
  const lens = `${persona.name} brief · ${windowLabel(windowDays)}`;
  const choices = resolveFocus(persona.focus, request.focus, config.focusAreas);
  const enabled = choices.filter((choice) => choice.enabled);
  const scanDomains = [...new Set(enabled.flatMap((choice) => choice.area.domains))];
  const sections = [...new Set(enabled.flatMap((choice) => choice.area.sections))];
  const followed = request.follows.filter((follow) => follow.subjectType === 'ENTITY' && follow.subjectId);
  // The scan first, then the surface reads: run together, the heavy surface loads starve the scan's queries into timeouts.
  const scanOnce = () => scanChanges(deps.tools, request.actor, scanDomains.length > 0 ? scanDomains : persona.domains, since, request.now, sections);
  const [snapshots, firstScan] = await Promise.all([snapshotsFor(request, deps.tools), scanOnce().catch(() => null)]);
  const scan = firstScan && firstScan.problems.length > 0 ? await scanOnce().catch(() => firstScan) : firstScan;
  // A followed fund under another followed fund (a feeder, a sleeve) is read as part of its parent's card.
  const followedIds = new Set(followed.map((follow) => follow.subjectId as string));
  const records = followed.map((follow) => ({
    id: follow.subjectId as string,
    label: follow.label,
    parentId: parentsOf(snapshots.get(follow.subjectId as string)).find((id) => followedIds.has(id)) ?? null,
  }));
  const creditOn = enabled.some((choice) => choice.area.passes.includes('BORROWER_FINANCIALS'));
  const pass = await focusPass(deps.tools, request.actor, records, choices, since, request.now).catch(() => null);
  // After the funds are read, so each borrower can be placed under the funds that hold it.
  const credit = creditOn ? await creditPass(deps.tools, request.actor, scan, pass?.records ?? []).catch(() => null) : null;
  const domains = new Map([...snapshots].map(([id, snapshot]) => [id, domainOf(snapshot)]));

  let model: AgentModel;
  try {
    model = deps.model();
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    return { doc: { ...listedBrief(request, problem, domains), lens }, analysed: false, problem };
  }

  const allowed = new Set<string>(BRIEF_TOOLS);
  const tools = [...deps.tools.specs().filter((tool) => allowed.has(tool.name)), WRITE_BRIEF_SPEC];
  const system = briefSystemPrompt(request.now, persona, windowDays, choices);
  const messages: unknown[] = [model.userMessage(taskMessage(request, snapshots, scan, persona, choices, pass, credit))];

  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const turn = await model.turn(system, tools, messages);
      messages.push(turn.message);
      if (turn.stop === 'refused') throw new Error(turn.refusal || 'The model declined to write the brief.');

      const written = turn.calls.find((call) => call.name === WRITE_BRIEF);
      if (written) {
        const doc = normalizeBrief(written.input, request.follows, domains);
        if (doc) {
          return { doc: { ...doc, lens, topics: orderCards(doc.topics) }, analysed: true };
        }
      }
      if (turn.calls.length === 0) {
        const last = round >= MAX_ROUNDS - 2;
        messages.push(model.userMessage(last ? `Stop researching. Call ${WRITE_BRIEF} now with what you have.` : `Call ${WRITE_BRIEF} with the finished brief.`));
        continue;
      }
      const results: ModelToolResult[] = await Promise.all(
        turn.calls.map(async (call): Promise<ModelToolResult> => {
          if (call.name === WRITE_BRIEF) {
            return { call, content: 'The brief needs an overview or at least one topic with a title. Call write_brief again.', isError: true };
          }
          if (!allowed.has(call.name)) return { call, content: `"${call.name}" is not available for the brief.`, isError: true };
          try {
            return { call, content: clip(await deps.tools.run(call.name, call.input, request.actor, 'read'), TOOL_RESULT_CHARS), isError: false };
          } catch (error) {
            return { call, content: error instanceof Error ? error.message : String(error), isError: true };
          }
        }),
      );
      // The warning rides on the last result, so two user turns are never sent in a row.
      if (round === MAX_ROUNDS - 3 && results.length > 0) {
        const last = results[results.length - 1];
        results[results.length - 1] = { ...last, content: `${last.content}

(You have two rounds left. Call ${WRITE_BRIEF} next.)` };
      }
      messages.push(model.resultMessage(results));
    }
    throw new Error(`The analyst did not finish within ${MAX_ROUNDS} rounds.`);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    return { doc: { ...listedBrief(request, problem, domains), lens }, analysed: false, problem };
  }
}

