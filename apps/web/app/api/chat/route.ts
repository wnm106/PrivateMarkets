import type Anthropic from '@anthropic-ai/sdk';
import { fitScreenJson } from '@/lib/screen-fit';
import { selectedValueBlock, splitSelected } from '@/lib/chat-selected';
import { createClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { QUERY_DATA_GUIDE } from '@tapestrai/mcp-server/src/tools/query-data';
import { toolRegistry } from '@/lib/chat-tools';
import { loadExternalServers } from '@tapestrai/mcp-server/src/external/load';
import { serviceClient } from '@/lib/assistant-connections-server';
import { buildExternalToolset, ConfirmationRequired, externalServersPrompt, type ExternalToolset } from '@tapestrai/mcp-server/src/external/toolset';
import { holdAction, type HeldAction } from '@/lib/held-actions';
import type { ChangeSummary } from '@tapestrai/mcp-server/src/lib/types';
import { NARRATIVE_COMPOSE_GUIDE } from '@tapestrai/mcp-server/src/lib/narrative-guide';
import { assistantHeaders } from '@tapestrai/mcp-server/src/lib/assistant-reader';
import { formatLessons, lessonFromRow, matchLessons } from '@tapestrai/mcp-server/src/lib/chat-lessons';
import { getContextProfile, isCategoryAllowed } from '@tapestrai/mcp-server/src/lib/context-profiles';
import { blockedPermissionsFor, capabilityPromptBlock, resolveCallerCapabilities } from '@tapestrai/mcp-server/src/lib/capabilities';
import { assertToolAllowed, isToolAllowed, permissionRuleOf } from '@tapestrai/mcp-server/src/lib/tool-capabilities';
import {
  coerceSkillState,
  completeAssistantTurn,
  ingestUserTurn,
  skillAllowsTool,
  skillById,
  skillFromUserText,
  skillSystemAddendum,
  type SkillDef,
  type SkillState,
  type SkillView,
} from '@tapestrai/mcp-server/src/lib/chat-skills';
import { DATA_QUERY_SPEC_DOC } from '@tapestrai/graphql/src/lib/data-query-engine';
import {
  authenticate,
  deriveTitle,
  selectConversationRows,
  supabaseAnonKey,
  supabaseUrl,
} from '@/lib/chat-server';
import { chatStepLog } from '@/lib/chat-steps';
import {
  ATTACHMENT_COLUMNS,
  CHAT_ATTACHMENT_BUCKET,
  MAX_INLINE_TEXT_CHARS,
  isImage,
} from '@/lib/chat-attachments';
import { chatVoiceInstruction, userInstructionBlock } from '@/lib/chat-voice';
import { callerClientId } from '@/lib/agent-audit';
import { currentAgentContext, invokeAgent, runWithAgentContext, takeAgentAudits, usageForClient, type AgentAudit } from '@tapestrai/mcp-server/src/agent/harness';
import { geminiAnswerText } from '@tapestrai/mcp-server/src/agent/usage';
import { BASICS_GUIDE, guideAsText, guideForPath } from '@tapestrai/graphql/src/lib/app-guide';
import { callClaude, claudeAnswerText, claudeFor, claudeToolCalls, toClaudeMessages } from '@/lib/chat-claude';
import { mentionPlainText, mentionResearchBlock, parseMentions } from '@/lib/chat-mentions';
import { viewScopePromptBlock } from '@/lib/view-scopes';
import { cleanViewScopePick, readCallerViewScope } from '@tapestrai/graphql/src/lib/view-scope';
import { setViewScopePickFor } from '@tapestrai/graphql/src/lib/run-as-caller';
import { toolStepLabel, type ChatProgressEvent } from '@/lib/chat-progress';
import { streamGemini } from '@/lib/gemini-stream';
import { KnownLinks, unlinkUnread } from '@/lib/chat-links';

const geminiApiKey =
  process.env.GEMINI_API_KEY ||
  process.env.GOOGLE_AI_API_KEY ||
  process.env.NEXT_PUBLIC_GEMINI_API_KEY ||
  '';
const geminiModel = 'gemini-3.8-flash';
const MAX_TOOL_ROUNDS = 10;

/** Requests that ask for a report, briefing, or review get the composition method. */
const REPORT_REQUEST = /\b(review|report|briefing|narrative|memo|presentation|pack|prepare|prep|lp|limited partner|write[- ]?up|attribution|outlook)\b/i;
/** Cap the stored turn so a huge tool payload can't bloat the transcript. */
const MAX_STORED_CONTENT = 20000;

// The tool registry holds no database client. Every tool call below passes the
// caller's own client, so tenancy and row security decide what a tool may touch.
// This route never holds the service role key.
// The tools are registered in lib/chat-tools.ts, shared with /api/chat/confirm.

async function callGemini(
  body: Record<string, any>,
  scope: { userId: string | null; clientId: string | null; agent: string | null; conversationId: string | null; metadata?: Record<string, unknown> },
  audits: AgentAudit[],
  /** When given, the call streams and hands on each piece of the thought summary. */
  onThought?: (delta: string) => void,
) {
  const { response, audit } = await invokeAgent({
    provider: 'gemini',
    model: geminiModel,
    feature: 'chat',
    activity: 'chat.turn',
    agent: scope.agent,
    userId: scope.userId,
    clientId: scope.clientId,
    conversationId: scope.conversationId,
    metadata: scope.metadata,
    body,
    ...(onThought ? { execute: () => streamGemini({ model: geminiModel, apiKey: geminiApiKey, body, onThought }) } : {}),
  });
  audits.push(audit);
  return response as any;
}

// Gemini requires function responses to be JSON objects.
function asStruct(result: any): Record<string, any> {
  if (result && typeof result === 'object' && !Array.isArray(result)) return result;
  return { result };
}

// Keep tool output within a sane size for the model context. Also says how big it was.
function clampResult(result: Record<string, any>, maxChars = 24000): { value: Record<string, any>; chars: number } {
  const s = JSON.stringify(result);
  if (s.length <= maxChars) return { value: result, chars: s.length };
  return { value: { truncated: true, note: 'Result truncated for size', preview: s.slice(0, maxChars) }, chars: s.length };
}

/**
 * Resolves staged (or already-sent) attachments into model input parts.
 *
 * Images become `inlineData` so the model can actually see a screenshot. Text-like
 * files are inlined as a fenced block; binary formats we cannot render are named so
 * the model at least knows they were supplied. When `attachToMessageId` is given,
 * the rows are stamped with it so they travel with the turn they were sent with.
 */
async function loadAttachments(
  supabase: any,
  conversationId: string,
  attachmentIds: string[],
  attachToMessageId?: string
): Promise<Array<{ file_name: string; mime_type: string; parts: any[] }>> {
  if (!attachmentIds.length) return [];

  let query = supabase
    .from('chat_message_attachments')
    .select(`${ATTACHMENT_COLUMNS}`)
    .eq('conversation_id', conversationId)
    .in('id', attachmentIds);
  if (!attachToMessageId) query = query.is('message_id', null);

  const { data: rows, error } = await query;
  if (error || !rows?.length) return [];

  if (attachToMessageId) {
    await supabase
      .from('chat_message_attachments')
      .update({ message_id: attachToMessageId })
      .in('id', rows.map((r: any) => r.id));
  }

  const resolved: Array<{ file_name: string; mime_type: string; parts: any[] }> = [];
  for (const row of rows) {
    const { data: blob } = await supabase.storage.from(CHAT_ATTACHMENT_BUCKET).download(row.storage_path);
    if (!blob) continue;

    if (isImage(row.mime_type)) {
      const buffer = Buffer.from(await blob.arrayBuffer());
      resolved.push({
        file_name: row.file_name,
        mime_type: row.mime_type,
        parts: [{ inlineData: { mimeType: row.mime_type, data: buffer.toString('base64') } }],
      });
      continue;
    }

    const isTextish =
      row.mime_type.startsWith('text/') ||
      row.mime_type === 'application/json';
    if (isTextish) {
      const text = (await blob.text()).slice(0, MAX_INLINE_TEXT_CHARS);
      resolved.push({
        file_name: row.file_name,
        mime_type: row.mime_type,
        parts: [{ text: `\n\nAttached file "${row.file_name}":\n\`\`\`\n${text}\n\`\`\`` }],
      });
      continue;
    }

    resolved.push({
      file_name: row.file_name,
      mime_type: row.mime_type,
      parts: [
        {
          text: `\n\n[Attached file "${row.file_name}" (${row.mime_type}) could not be inlined; ask the user to paste its contents if you need them.]`,
        },
      ],
    });
  }
  return resolved;
}

/**
 * How a change is proposed. The person confirms it from a card, so they must be
 * able to follow it without knowing the data model, and see all of it at once.
 */
const PROPOSING_CHANGES = `\n\n## Proposing changes\n- Propose everything the request needs in this one reply. Call every change before you answer; each is held and shown together. Never propose the first and wait for it to be confirmed before proposing the rest.\n- Write for a business user. Use names, not record codes, attribute codes, tool names, ids or JSON.\n- Say what will be set up, how any figure will be calculated, where each term came from, and anything you assumed or could not set up.\n- Set a thing up whole: if it is tested or calculated, its calculation is part of the same request.`;

function heldNote(serverName: string): string {
  return `Not run. The user is shown this change${serverName === 'Tapestrai' ? '' : ` in ${serverName}`} with a Confirm button below your reply, and it runs only if they press it. If the request needs any other change, call it now, before you reply; do not wait for this one to be confirmed, and do not repeat this one. Then, in plain business words with no codes or tool names, say what will change and anything to check, and ask them to confirm below. Do not say it is done.`;
}

/** House vocabulary. It applies on every page, with or without the screen data. */
/** How the chat panel renders links and formulas, so answers use forms it can show and route. */
const LINKS_AND_FORMULAS = `\n\n## Links and formulas\n- A document clause always comes with the record it binds. When passages come from more than one record, give each record its own heading (its name, as a link when you have its id) and keep its terms together; never show a table of sections or defined terms without saying whose they are. If the question does not say which record and several have documents, answer for each, or name the records you found and ask which one. Open with whose document it is before quoting it.\n- Cite a document passage as a markdown link to the href the document tools return: [Credit Agreement, 1.1 Defined Terms, page 18](/documents/...?at=...). Never write an href yourself.\n- Link a record you name when a tool gave you its id and domain code: [Acme Fund III](entity:FUND/<id>). The app opens the record's page. Do not link a record whose id you do not have.\n- Everything you name that the user can open is a link: a page, workflow, run, review, file, task or record. When the screen data or a tool gives an item an href, link its name to that href: [Confirm where each column goes](/workflows/runs/<id>). A page the guide gives a path for links to that path. Do not leave a name the user would want to go to as plain text when you have its href, and never make up an href.\n- In an answer block, a table cell that names something you can link is { "text": "<name>", "href": "<href>" }, a kpi card takes "href", and the lead may carry markdown links.\n- Write a formula in LaTeX between $$ and $$ on a line of its own, or between \\( and \\) inside a sentence. Never use a single $ for math: in this app it means money.\n- Headings go no deeper than ###.`;

const DOMAIN_GLOSSARY = `\n\n## House terms\n- A portfolio is a top-level fund. A sub-portfolio is a sleeve of a portfolio, linked to it by FUND_PARENT, and its sub-portfolios sum to it. A fund with no children is its own portfolio.\n- Report allocations, positions, exposure and holdings by portfolio unless the user asks for sub-portfolios or a breakdown. Positions and proposed allocations are stored at the sub-portfolio level, so roll them up to the parent through FUND_PARENT before reporting, and never list a sub-portfolio as if it were a portfolio or add it to its parent's total.\n- When you roll up, you may name the sub-portfolios under each portfolio in a short parenthetical if it helps.`;

/**
 * Where an answer about one record comes from. A record's surface is the story the app
 * tells about it, so the assistant reads that before it rebuilds one from attributes.
 */
const FROM_THE_WEB = `\n\n## From the web\nFor public facts Tapestrai does not hold (news, a public company or sponsor, market rates, a regulation), call web_search. Say which parts of an answer come from the web, link each source you use, and give its date. Never send the client's own figures or people's personal details in a search unless the user asked for exactly that search. Tapestrai's records win over the web for anything Tapestrai holds; when the two disagree, show both.`;

const WHERE_ANSWERS_COME_FROM =`\n\n## Where answers come from\n1. The current screen, when the question is about it.\n2. For a question about one record that is not on screen (how a fund is doing, what stands out, risks, whether it is on plan or within limits), find the record with search_entities and read its surface with read_surface, asking for the tabs that answer the question. Quote its figures as the surface gives them, and read each tab's purpose and howToRead first. A surface's tests and measures are the compliance engine's own results, so do not evaluate or recompute what it already reports.\n3. Other tools only for what the surface does not cover, to go below one of its figures, or for questions across many records. Say when an answer comes from saved records rather than a surface.`;

/** Work a workflow is already doing is answered from, and not started again. */
const WORK_UNDER_WAY = `\n\n## Work already under way\nWorkflows do work in the background and wait on people for reviews, forms and screens. When the user asks what is waiting, running, failed or recently found, or asks for work a workflow might do, call list_work_in_flight before you answer, and get_workflow_run for what one run proposes or found. Answer from that work first and link each item to its href. A run covers only its own records, dates and question: check them before you say it answers the request, and say what it leaves out. Offer to start a workflow only when no run under way or recently finished covers the request. The home screen data lists only what is waiting on the user and may be narrowed to their records.`;

/**
 * Explaining the app. The training guide is the same text the Guide panel shows the
 * person (packages/graphql/src/lib/app-guide.ts), so the assistant and the page never
 * describe a control differently.
 */
const HELPING_WITH_THE_APP = `\n\n## Helping with the app\n- A question about "this page", "here", "this screen", "this tab" or a control or term without a page named is about the page on screen. Answer it from that page's guide under Training guide below and from the open tab's purpose and howToRead in the screen data. Do not call get_app_guide for the page on screen, and do not answer from another page's guide.\n- Asked to explain the page on screen (what it is for, how to use it), explain what it shows now as well as how to use it. Walk through the open tab's data in its own order, and when it lists steps, stages or decisions, cover every one of them, briefly if there are many, never only the first few. Then give how to use it from the guide.\n- For another page, or a topic the page on screen does not cover, call get_app_guide with the user's words as topic (or the page's path). For what a named agent does, call list_agents.\n- Give the steps in order and name the controls as the guide names them. Link another page with a markdown link when the guide gives its path.\n- Do not describe a button, menu or setting the guide does not name. If the guide does not cover it, say so and say what it does cover.\n- When it helps, remind them they can right-click any value to see where it comes from.`;

/** The training guide for the page on screen, plus the basics that apply everywhere. */
function pageGuideBlock(context: Record<string, any> | null | undefined): string {
  const path = context && typeof context.path === 'string' ? context.path : '';
  const openTab = context && typeof context.openTab === 'string' ? context.openTab : '';
  const guide = guideForPath(path);
  const where = `${path}${openTab ? `, with the ${openTab} tab open` : ''}`;
  const forPage = guide
    ? `The page on screen (${where}) is "${guide.title}". This is its guide:\n${guideAsText(guide)}\n\n`
    : path ? `No guide is written for the page on screen (${where}). Explain it from the screen data, and say the guide does not cover it.\n\n` : '';
  return `\n\n## Training guide\n${forPage}Everywhere in the app:\n${guideAsText(BASICS_GUIDE)}`;
}

const TODAY = () => new Date().toISOString().slice(0, 10);

/**
 * The As Of and Knowledge dates the user set in the app apply to every tool that accepts
 * them, unless the model passed its own because the user asked for a different date.
 * A Knowledge date of today means "now", and an earlier one means the end of that day.
 */
function withGlobalDates(
  toolName: string,
  args: Record<string, any> | undefined,
  context: Record<string, any> | null | undefined,
): Record<string, any> {
  const next = { ...(args || {}) };
  if (!context || typeof context !== 'object') return next;
  const accepted = toolRegistry.argumentNames(toolName);
  // A guide search ranks the page the person is on first.
  if (accepted.has('currentPath') && !next.currentPath && typeof context.path === 'string') next.currentPath = context.path;
  const asOf = typeof context.asOfDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(context.asOfDate) ? context.asOfDate.slice(0, 10) : '';
  if (asOf && accepted.has('asOfDate') && !next.asOfDate) next.asOfDate = asOf;
  const known = typeof context.knowledgeDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(context.knowledgeDate) ? context.knowledgeDate.slice(0, 10) : '';
  const instant = knowledgeInstantOf(context.knowledgeDate);
  if (instant && accepted.has('knowledgeDate') && !next.knowledgeDate) {
    // An exact instant, such as a certification's, applies as it is, even today.
    next.knowledgeDate = instant;
  } else if (known && known < TODAY() && accepted.has('knowledgeDate') && !next.knowledgeDate) {
    next.knowledgeDate = `${known}T23:59:59.999Z`;
  }
  return next;
}

/** The knowledge date when it is an exact instant (a timestamp), not a day. */
function knowledgeInstantOf(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

// About 10k tokens. A run's Overview carries every step; the fitter trims detail before it drops a step.
const MAX_SCREEN_JSON = 40000;

/** Hint about the open page. It does not change which tools are available. */
function screenContextBlock(context: Record<string, any> | null | undefined): string {
  if (!context || typeof context !== 'object') return '';
  const lines: string[] = [];
  if (context.page) lines.push(`Page: ${context.page}`);
  if (context.domainCode) lines.push(`Domain: ${context.domainCode}`);
  if (context.entityCode) lines.push(`Entity code: ${context.entityCode}`);
  if (context.entityId) lines.push(`Entity id: ${context.entityId}`);
  if (context.attributeCode) lines.push(`Attribute: ${context.attributeCode}`);
  if (context.asOfDate) lines.push(`As-of date: ${context.asOfDate} (applied to your tool calls unless you pass another)`);
  if (context.datesPinnedBy && knowledgeInstantOf(context.knowledgeDate)) {
    lines.push(`Knowledge: as known at ${knowledgeInstantOf(context.knowledgeDate)}. ${context.datesPinnedBy}: this page shows what was certified, and your tool calls read at the same As Of date and instant. Later changes are not in it; say so when it matters to the answer.`);
  } else if (context.knowledgeDate && String(context.knowledgeDate).slice(0, 10) < TODAY()) {
    lines.push(`Knowledge date: ${context.knowledgeDate}. Data is limited to what was known by the end of that day, and your tool calls apply it. Say so when it matters to the answer.`);
  }

  const view = context.view;
  // The right-clicked value goes to the model on its own, so the screen's size cut never drops it.
  let selected: Record<string, unknown> | null = null;
  if (view && typeof view === 'object') {
    const activity = view.activity || 'viewing';
    lines.push(`Focus: ${activity} ${view.kind || 'item'} "${view.label || ''}"`.trim());
    if (view.summary) lines.push(`Summary: ${view.summary}`);
    if (view.id) lines.push(`Focus id: ${view.id}`);
    if (view.snapshot && typeof view.snapshot === 'object' && !Array.isArray(view.snapshot)) {
      const split = splitSelected(view.snapshot);
      selected = split.selected;
      const { json, trimmed } = fitScreenJson(split.rest, MAX_SCREEN_JSON);
      lines.push(`Details${trimmed ? ' (long text and deep detail shortened for size; every list item is kept unless marked left out)' : ''}: ${json}`);
    }
  }

  if (!lines.length) return selectedValueBlock(selected);
  return `${selectedValueBlock(selected)}\n\n## Current screen\nThe user is working in the app as described below. When their question is about this page, record, or configuration, answer from the Details below first, and quote its figures as shown. Those are the numbers on their screen, and they can differ from what is saved in the database. Call a tool only when Details does not contain what you need, or is marked truncated, and then say that the answer comes from saved data and not from the screen. Use these identifiers (entity id, domain, attribute, as-of date) when you call tools. If the question is about something else, do not assume they mean this screen.\n${lines.join('\n')}`;
}

/**
 * A request with `stream: true` (the chat panel) is answered as JSON lines: the model's
 * thought summary and each tool step as they happen, then the reply as a `result` line
 * holding what the plain response would. Any other request gets the plain JSON reply.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (body?.stream !== true) return answer(request, body);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: ChatProgressEvent) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}
`));
        } catch {
          // The panel went away. The turn still finishes and is saved.
          open = false;
        }
      };
      try {
        const response = await answer(request, body, send);
        send({ type: 'result', status: response.status, body: await response.json() });
      } catch (error: any) {
        send({ type: 'result', status: 500, body: { error: error?.message || 'Unknown error occurred' } });
      } finally {
        if (open) controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

async function answer(request: NextRequest, body: any, emit?: (event: ChatProgressEvent) => void): Promise<Response> {
  // The client's own MCP servers, connected on first use this turn and closed when it ends.
  let externalToolset = null as ExternalToolset | null;
  try {
    // The assistant is for signed-in users only. Nothing is read, no model is
    // called, and no tool runs for a request without a valid session.
    const auth = await authenticate(request);
    if (!auth) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    // This visit's view scope (X-View-Scope): the prompt names it, and a surface read for the
    // person lists what their page lists.
    const viewScopePick = cleanViewScopePick(request.headers.get('X-View-Scope'));
    setViewScopePickFor(auth.supabase, viewScopePick);

    if (!body || typeof body !== 'object') throw new Error('The request body is not JSON.');
    const { messages, context, toolContext, conversationId, attachmentIds, designerDraft, skill: requestedSkill, skillState: clientSkillState } = body;
    const requestedAttachmentIds: string[] = Array.isArray(attachmentIds) ? attachmentIds : [];

    const clientId = await callerClientId(auth.supabase);
    // The rest of the turn runs inside the caller's context, so a tool that calls a model keeps
    // their user and client. run(), not enterWith(): Cloudflare's Worker runtime has no enterWith().
    return await runWithAgentContext({ userId: auth.userId, clientId, feature: 'chat', activity: 'chat.turn' }, async () => {
    const audits: AgentAudit[] = [];
    // What this person may do in the client(s) this session can act in. Used
    // to offer only usable tools and explain a missing right; every tool still
    // runs as the caller and the database decides each actual read or write.
    const capabilities = await resolveCallerCapabilities(auth.supabase, clientId);
    /** Outside writes the model asked for this turn. Each runs only if the person presses Confirm. */
    const heldActions: HeldAction[] = [];
    const withUsage = (payload: Record<string, unknown>, status = 200) =>
      // A tool that calls a model (web search) is audited in the bound context, not in `audits`.
      NextResponse.json({ ...payload, usage: usageForClient([...new Set([...audits, ...takeAgentAudits()])]), ...(heldActions.length ? { heldActions } : {}) }, { status });

    // Convert messages to Gemini format (accept both `content` and `text`)
    const incoming: Array<{ role: 'user' | 'model'; content?: string; text?: string }> = messages || [];
    const lastUser = [...incoming].reverse().find((m) => m.role === 'user');

    // Resolve the thread we are appending to. When the conversation already has
    // turns, its stored history wins over the client's copy: a response that
    // arrives late can't clobber a newer thread state. The server creates the
    // thread itself so every entry point (including the report designer) keeps
    // history without the caller having to pre-create anything.
    let conversation: any = null;
    let history: Array<{ role: string; content: string }> = [];
    let turnAttachments: Array<{ file_name: string; mime_type: string; parts: any[] }> = [];

    if (lastUser) {
      if (conversationId) {
        const { data } = await selectConversationRows((columns) =>
          auth.supabase.from('chat_conversations').select(columns).eq('id', conversationId).maybeSingle()
        );
        conversation = data ?? null;
      }

      if (!conversation) {
        const { data } = await selectConversationRows((columns) =>
          auth.supabase
            .from('chat_conversations')
            .insert({
              created_by: auth.userId,
              title: deriveTitle(mentionPlainText(lastUser.content ?? lastUser.text ?? '')),
              tool_context: toolContext ?? null,
              page_context: context?.page ?? null,
              domain_code: context?.domainCode ?? null,
            })
            .select(columns)
            .single()
        );
        conversation = data ?? null;
      }

      if (conversation) {
        const { data: stored } = await auth.supabase
          .from('chat_messages')
          .select('role, content')
          .eq('conversation_id', conversation.id)
          .order('created_at', { ascending: true });

        history = (stored ?? []).map((m) => ({ role: m.role, content: m.content }));

        // Persist this turn before generating so a failed call still records the ask.
        const { data: userMessageRow } = await auth.supabase
          .from('chat_messages')
          .insert({
            conversation_id: conversation.id,
            role: 'user',
            content: (lastUser.content ?? lastUser.text ?? '').slice(0, MAX_STORED_CONTENT),
          })
          .select('id')
          .single();
        history.push({ role: 'user', content: lastUser.content ?? lastUser.text ?? '' });

        // Bind any staged files to the message they were sent with.
        turnAttachments = await loadAttachments(auth.supabase, conversation.id, requestedAttachmentIds, userMessageRow?.id);
        for (const attachment of turnAttachments) {
          history.push({ role: 'user', content: `[Attached: ${attachment.file_name}]` });
        }

        // Keep the thread's context fresh for history hints.
        await auth.supabase
          .from('chat_conversations')
          .update({
            tool_context: toolContext ?? conversation.tool_context,
            page_context: context?.page ?? conversation.page_context,
            domain_code: context?.domainCode ?? conversation.domain_code,
          })
          .eq('id', conversation.id);
      }
    }

    // What the person typed, with each @ pick as its label. The picks themselves become
    // research instructions in the system prompt below.
    const rawUserText = String(lastUser?.content ?? lastUser?.text ?? '');
    const userText = mentionPlainText(rawUserText);
    const clientLedger = skillById(clientSkillState?.skillId) ? clientSkillState : null;
    const storedRaw = clientLedger ?? conversation?.skill_state;
    const storedSkill = skillById(storedRaw?.skillId);
    const requested = skillById(requestedSkill);
    const skill: SkillDef | null = requested ?? storedSkill ?? skillFromUserText(userText);
    let skillState: SkillState | null = skill
      ? ingestUserTurn(
          skill,
          coerceSkillState(skill, skill?.id === storedSkill?.id ? storedRaw : null),
          userText
        )
      : null;

    // A skill may name its own model (dashboard and narrative design run on Claude).
    // Without that provider's key the turn runs on the default model.
    const claude = claudeFor(skill?.model);
    const servedModel = claude?.model ?? geminiModel;
    if (!claude && !geminiApiKey) {
      return NextResponse.json({ error: 'Gemini API key not configured' }, { status: 500 });
    }

    const profile = getContextProfile(skill?.toolContext ?? toolContext);
    // How the assistant speaks, and what this person has told it about themselves, are
    // kept on their profile so they follow them to any browser.
    // Their view scope narrows the lists they see; the assistant says so when it answers from one.
    const [{ data: chatPrefs }, { data: viewScope }] = await Promise.all([
      auth.supabase
        .schema('tenancy')
        .from('profiles')
        .select('chat_voice, chat_instructions')
        .eq('id', auth.userId)
        .maybeSingle(),
      readCallerViewScope(auth.supabase, viewScopePick).then((r) => r, () => ({ data: null })),
    ]);
    let systemInstruction = profile.systemInstruction + chatVoiceInstruction(chatPrefs?.chat_voice) + userInstructionBlock(chatPrefs?.chat_instructions) + viewScopePromptBlock(viewScope) + DOMAIN_GLOSSARY + WHERE_ANSWERS_COME_FROM + HELPING_WITH_THE_APP + LINKS_AND_FORMULAS + pageGuideBlock(context) + screenContextBlock(context) + mentionResearchBlock(parseMentions(rawUserText));

    // Report designer: give the model the current draft and the query format up front.
    if (profile.name === 'report-designer') {
      systemInstruction += `\n\n## Data query format\n${DATA_QUERY_SPEC_DOC}`;
      if (context?.kind) systemInstruction += `\n\nYou are designing a ${String(context.kind).toUpperCase()}.`;
      const draft = designerDraft ?? context?.draft;
      if (draft) {
        const serialized = JSON.stringify(draft);
        systemInstruction += `\n\n## Current draft (what the user sees in the designer)\n${serialized.length > 30000 ? serialized.slice(0, 30000) + '…[truncated]' : serialized}`;
      }
    }
    // Experience designer: the open draft, so the assistant refines it instead of starting over.
    if (profile.name === 'experience-designer') {
      const draft = designerDraft ?? context?.draft;
      if (draft) {
        const serialized = JSON.stringify(draft);
        systemInstruction += `\n\n## Current draft (what the user sees in the experience designer)\n${serialized.length > 30000 ? serialized.slice(0, 30000) + '…[truncated]' : serialized}`;
      }
    }
    if (skill && skillState) systemInstruction += skillSystemAddendum(skill, skillState);

    const contents: any[] = (history.length ? history : incoming).map((msg) => ({
      role: msg.role === 'user' ? 'user' : 'model',
      parts: [{ text: msg.content ?? (msg as any).text ?? '' }],
    }));

    // Attach this turn's files to the final user turn, so the model sees a
    // screenshot alongside the instruction it belongs to.
    if (turnAttachments.length) {
      const lastUserIndex = contents.map((c) => c.role).lastIndexOf('user');
      const target = lastUserIndex >= 0 ? contents[lastUserIndex] : null;
      if (target) {
        for (const attachment of turnAttachments) {
          target.parts.push(...attachment.parts);
        }
      }
    }

    // Every tool runs as the CALLER. That is both the security model (tenancy /
    // RLS governs what the assistant may read) and an operational necessity: the
    // data schemas grant USAGE to `authenticated` but not to `service_role`, so a
    // service-role client is refused by the security_invoker views before RLS is
    // even consulted.
    // It also says it is the assistant, so row security hides restricted values
    // (a date of birth, an ID number) from it, whatever the caller may read.
    const toolSupabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: assistantHeaders(auth.token) },
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const contextTools = toolRegistry
      .listToolsForGemini(skill?.toolContext ?? toolContext)
      .filter((tool) => skillAllowsTool(skill, skillState, tool.name));
    const blockedPermissions = blockedPermissionsFor(
      contextTools.map((tool) => ({ name: tool.name })),
      capabilities,
      (name) => permissionRuleOf(name),
    );
    const tools = contextTools.filter((tool) => isToolAllowed(tool.name, capabilities));
    systemInstruction += capabilityPromptBlock(capabilities, blockedPermissions);

    // Outside systems the client has connected. Offered only to a signed-in
    // caller, in a context that allows them, and not while a guided skill runs.
    // The client id comes from the caller's own session. A server that cannot
    // be loaded leaves the assistant with Tapestrai's own tools.
    if (auth && clientId && !skill && isCategoryAllowed('external', toolContext)) {
      try {
        // Only the connection loader holds the service role, for this one read: the
        // function that returns a server's credentials is not granted to signed-in users.
        const servers = await loadExternalServers(serviceClient(), clientId);
        if (servers.length) {
          externalToolset = buildExternalToolset(servers);
          tools.push(...externalToolset.declarations);
          systemInstruction += externalServersPrompt(servers, externalToolset);
        }
      } catch (error) {
        console.error('[Chat API] Could not load assistant connections:', error);
      }
    }
    if (tools.some((tool) => tool.name === 'web_search')) systemInstruction += FROM_THE_WEB;
    if (tools.some((tool) => tool.name === 'list_work_in_flight')) systemInstruction += WORK_UNDER_WAY;
    if (tools.some((tool) => toolRegistry.effectOf(tool.name) === 'write')) {
      systemInstruction += PROPOSING_CHANGES;
    }
    if (tools.some((tool) => tool.name === 'query_data')) {
      systemInstruction += QUERY_DATA_GUIDE;
      const { data, error } = await auth.supabase
        .from('chat_lessons')
        .select('id, phrases, reading, query_shape, answer_shape')
        .eq('is_active', true);
      if (!error && data?.length) {
        systemInstruction += formatLessons(matchLessons(userText, data.map(lessonFromRow)));
      }
    }
    if (tools.some((tool) => tool.name === 'start_narrative_run') && (userText.length > 600 || REPORT_REQUEST.test(userText))) {
      systemInstruction += `\n\n${NARRATIVE_COMPOSE_GUIDE}\nIn this chat you have a limited number of tool steps. For a full multi-section report, prefer a saved narrative: tell the user it can be generated from the record's page (Dashboards & Narratives), and answer the parts you can with the tools.`;
    }
    const executedCalls: Array<{ name: string; args: any }> = [];
    /**
     * Web addresses this turn has read: the conversation so far, and each tool result as it
     * arrives. Only the addresses are kept, never the results. An answer may link to these only.
     */
    const knownLinks = new KnownLinks();
    for (const message of history.length ? history : incoming) knownLinks.add((message as any)?.content ?? (message as any)?.text);
    knownLinks.add(rawUserText);
    const successfulTools = new Set<string>();
    /**
     * Calls already made this turn, so an identical repeat is not re-run. Only whether each
     * worked is kept, never its result: a repeat is refused, not served, and holding every
     * result for the whole turn spent the Worker's memory on a long turn.
     */
    const callCache = new Map<string, { ok: boolean; error?: string }>();

    /** Records the assistant turn and returns the thread id when persistence is on. */
    const persistAssistantTurn = async (text: string): Promise<string | null> => {
      if (!conversation) return null;
      await auth.supabase.from('chat_messages').insert({
        conversation_id: conversation.id,
        role: 'model',
        content: text.slice(0, MAX_STORED_CONTENT),
        tool_calls: executedCalls.length ? executedCalls : null,
        model: servedModel,
      });
      const patch: Record<string, unknown> = {};
      if (skillState) patch.skill_state = skillState;
      if (skill) patch.tool_context = skill.toolContext;
      if (Object.keys(patch).length) {
        await auth.supabase.from('chat_conversations').update(patch).eq('id', conversation.id);
      }
      const { data } = await selectConversationRows((columns) =>
        auth.supabase.from('chat_conversations').select(columns).eq('id', conversation.id).maybeSingle()
      );
      if (data) conversation = data;
      return conversation.id;
    };

    const finish = (raw: string) => {
      // A web link to a page no tool returned is removed; its text stays.
      knownLinks.add(systemInstruction);
      const checked = unlinkUnread(raw, knownLinks);
      if (checked.removed.length) console.warn('[Chat API] Removed web links the turn never read:', checked.removed.length);
      const text = checked.text;
      if (!skill || !skillState) return { text, skill: null as SkillView | null };
      const done = completeAssistantTurn(
        skill,
        skillState,
        text,
        executedCalls.filter((call) => successfulTools.has(call.name)).map((call) => call.name),
        userText
      );
      skillState = done.state;
      return { text: done.text, skill: done.view };
    };

    const scope = {
      userId: auth.userId,
      clientId,
      agent: skill?.id ?? 'assistant',
      conversationId: (conversation?.id ?? conversationId ?? null) as string | null,
      metadata: { page: context?.page ?? null },
    };

    type ToolOutcome = { ok: boolean; value?: any; error?: string };
    let stepCount = 0;
    /** Each step is kept as it starts and ends, so a turn that stops midway still shows what it ran. */
    const steps = chatStepLog(auth.supabase, {
      turnId: String(currentAgentContext()?.metadata?.turnId ?? '') || null,
      conversationId: (conversation?.id ?? conversationId ?? null) as string | null,
      clientId,
    });
    /**
     * Runs one tool call, keeps the step, and tells a streaming panel it started and how it ended.
     * The result is cut to what the model is sent here, so no full result outlives its step.
     */
    const runTool = async (name: string, rawArgs: any): Promise<ToolOutcome> => {
      const id = ++stepCount;
      const label = toolStepLabel(name, rawArgs);
      emit?.({ type: 'tool', id, label, state: 'running' });
      await steps.start(id, name, rawArgs);
      const outcome = await runToolCall(name, rawArgs);
      const held = outcome.ok && outcome.value?.status === 'awaiting_user_confirmation';
      const state = held ? 'held' : outcome.ok ? 'done' : 'error';
      let sent: ToolOutcome = outcome;
      let resultChars: number | null = null;
      if (outcome.ok) {
        const clamped = clampResult(asStruct(outcome.value));
        resultChars = clamped.chars;
        sent = { ok: true, value: clamped.value };
        knownLinks.add(clamped.value);
      }
      await steps.end(id, name, state, outcome.ok ? null : outcome.error ?? null, resultChars);
      emit?.({ type: 'tool', id, label, state });
      return sent;
    };
    /** The model's thought summary for one call, for a streaming panel. */
    const thoughtsFor = (round: number) => (emit ? (delta: string) => emit({ type: 'thinking', round, delta }) : undefined);
    /** Runs one tool call the model asked for, under the skill's gates, and records it. */
    const runToolCall = async (name: string, rawArgs: any): Promise<ToolOutcome> => {
      const args = withGlobalDates(name, rawArgs, context);
      executedCalls.push({ name, args: args || {} });
      /** A Tapestrai change in the person's words, for its confirmation card. */
      let summary: ChangeSummary | undefined;

      // A model that re-requests an identical call gains nothing, so serve the
      // cached outcome instead of spending another round on it.
      const cacheKey = `${name}:${JSON.stringify(args || {})}`;
      const cached = callCache.get(cacheKey);
      if (cached) {
        return {
          ok: false,
          error: `${cached.ok ? 'Already retrieved this exact result' : cached.error}. `
            + 'Do not repeat this call; use a different tool or answer with what you have.',
        };
      }

      try {
        if (skill && !skillAllowsTool(skill, skillState, name)) {
          const outcome = {
            ok: false,
            error: 'This skill is still collecting decisions. Do not call this tool until the user confirms the spec.',
          };
          callCache.set(cacheKey, outcome);
          return outcome;
        }
        // An internal tool outside the caller's rights is refused before any
        // review or change, even if the model names it without being offered it.
        if (!externalToolset?.has(name)) {
          if (!toolRegistry.hasTool(name)) throw new Error(`Unknown tool: ${name}`);
          assertToolAllowed(name, capabilities);
        }
        // A tool that changes live records, rules or settings is never run by the model:
        // it is held like an outside write, and runs only on the person's Confirm.
        if (!externalToolset?.has(name) && toolRegistry.effectOf(name) === 'write') {
          // Checked and worded before it is held: a call that cannot be made is not offered.
          summary = (await toolRegistry.reviewChange(name, args || {}, toolSupabase, capabilities)) ?? undefined;
          throw new ConfirmationRequired(name, 'Tapestrai', 'internal');
        }
        const value = externalToolset?.has(name)
          ? await externalToolset.execute(name, args || {})
          : await toolRegistry.executeTool(name, args || {}, toolSupabase, capabilities);
        successfulTools.add(name);
        callCache.set(cacheKey, { ok: true });
        return { ok: true, value };
      } catch (error: any) {
        // An outside write: held for the person, never run here.
        if (error instanceof ConfirmationRequired && clientId) {
          let held: HeldAction | null = null;
          try {
            held = holdAction({ name, args: args || {}, serverName: error.serverName, tool: error.tool, kind: error.kind, summary }, { userId: auth.userId, clientId });
          } catch (holdError) {
            console.error('[Chat API] Could not hold a change for confirmation:', holdError);
          }
          if (held) heldActions.push(held);
          const outcome = held
            ? {
                ok: true,
                value: {
                  status: 'awaiting_user_confirmation',
                  note: heldNote(error.serverName),
                  ...(summary ? { shownToUser: summary } : {}),
                },
              }
            : { ok: false, error: `${error.tool} could not be held for confirmation, so it was not run. Tell the user.` };
          callCache.set(cacheKey, outcome);
          return outcome;
        }
        // Tell the model not to simply retry a failing call, which otherwise
        // burns every remaining round on the same broken tool.
        const outcome = {
          ok: false,
          error: `${error?.message || String(error)}. Do not repeat this call; use a different tool or answer with what you have.`,
        };
        callCache.set(cacheKey, outcome);
        return outcome;
      }
    };

    const respond = async (raw: string) => {
      const finished = finish(raw);
      // Keep the answer block. The panel turns it into cards, colored changes, and a chart.
      const text = finished.text;
      const turnConversationId = await persistAssistantTurn(text);
      return withUsage({
        text,
        skill: finished.skill,
        skillState,
        toolCalls: executedCalls,
        conversationId: turnConversationId,
        conversation,
      });
    };

    if (claude) {
      const attachmentParts = turnAttachments.flatMap((attachment) => attachment.parts);
      const claudeMessages = toClaudeMessages(history.length ? history : incoming, attachmentParts);
      const claudeTools = toolRegistry
        .listToolsForClaude(skill?.toolContext ?? toolContext)
        .filter((tool) => isToolAllowed(tool.name, capabilities) && skillAllowsTool(skill, skillState, tool.name))
        .map((tool) => ({ ...tool, input_schema: tool.input_schema as Anthropic.Beta.BetaTool['input_schema'] }));
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const allowTools = round < MAX_TOOL_ROUNDS;
        const response = await callClaude({ choice: claude, system: systemInstruction, messages: claudeMessages, tools: claudeTools, allowTools, onThinking: thoughtsFor(round) }, scope, audits);
        const calls = response.stop_reason === 'tool_use' ? claudeToolCalls(response) : [];
        if (!calls.length) {
          return respond(claudeAnswerText(response)
            || 'I gathered data but did not finish within the allotted steps. Please ask a narrower question or try again.');
        }
        // Thinking and tool_use blocks go back exactly as returned.
        claudeMessages.push({ role: 'assistant', content: response.content as any });
        const results: any[] = [];
        for (const call of calls) {
          const outcome = await runTool(call.name, call.input);
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: JSON.stringify(outcome.ok ? outcome.value : { error: outcome.error ?? 'Tool did not run' }),
            ...(outcome.ok ? {} : { is_error: true }),
          });
        }
        // Every result in one user message, so parallel calls stay parallel.
        claudeMessages.push({ role: 'user', content: results });
      }
      return respond('I gathered data but did not finish within the allotted steps. Please ask a narrower question or try again.');
    }

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const data = await callGemini({
        contents,
        systemInstruction: { parts: [{ text: systemInstruction }] },
        // Offer no tools on the final round so the model must answer.
        ...(round < MAX_TOOL_ROUNDS
          ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } }
          : {}),
        generationConfig: { temperature: 0.4, topK: 40, topP: 0.95, maxOutputTokens: 8192 },
      }, scope, audits, thoughtsFor(round));

      const candidate = data.candidates?.[0];
      if (!candidate) {
        return withUsage({ error: 'No response from Gemini' }, 500);
      }

      const parts: any[] = candidate.content?.parts || [];
      const functionCalls = parts.filter((p) => p.functionCall);

      if (functionCalls.length === 0) {
        return respond(geminiAnswerText(data) || 'No response generated.');
      }

      // Execute requested tools and feed results back.
      const results = new Map<any, ToolOutcome>();
      for (const call of functionCalls) {
        results.set(call, await runTool(call.functionCall.name, call.functionCall.args));
      }

      // Echo the model's own functionCall parts back verbatim: each carries a
      // thoughtSignature that must be preserved or the next request is rejected.
      // Any inline attachment parts on this turn ride along for the same reason.
      const echoedParts = [...functionCalls];
      if (round === 0 && turnAttachments.length) {
        const lastUserIndex = contents.map((c) => c.role).lastIndexOf('user');
        const attached = lastUserIndex >= 0 ? contents[lastUserIndex] : null;
        if (attached) {
          for (const part of attached.parts) {
            if (part !== attached.parts[0]) echoedParts.push(part);
          }
        }
      }
      contents.push({ role: candidate.content?.role || 'model', parts: echoedParts });

      // Function results are supplied by the caller, not a 'function' role --
      // that role is not accepted here.
      const resultParts = functionCalls.map((call) => {
        const { name } = call.functionCall;
        const outcome = results.get(call);
        return {
          functionResponse: {
            name,
            response: outcome?.ok
              ? outcome.value
              : { error: outcome?.error ?? 'Tool did not run' },
          },
        };
      });
      contents.push({ role: 'user', parts: resultParts });
    }

    // Out of rounds. Make one final, tool-free call so the model answers from
    // whatever it already gathered instead of returning a canned apology. The
    // trailing turn is a bare function-response, so add an explicit instruction
    // for the model to respond to.
    let finalText = '';
    try {
      const finalData = await callGemini({
        contents: [
          ...contents,
          {
            role: 'user',
            parts: [{
              text: 'No further tools are available. Answer from the rows already retrieved. '
                + 'If an amount the question needs was never returned, say it was not retrieved. '
                + 'Do not substitute a facility size, original principal, or record count for that amount.',
            }],
          },
        ],
        systemInstruction: { parts: [{ text: systemInstruction }] },
        generationConfig: { temperature: 0.4, maxOutputTokens: 4096 },
      }, scope, audits, thoughtsFor(MAX_TOOL_ROUNDS + 1));
      finalText = geminiAnswerText(finalData);
    } catch (error) {
      console.error('[Chat API] Final summary call failed:', error);
    }

    const exhausted =
      finalText ||
      'I gathered data but did not finish within the allotted steps. Please ask a narrower question or try again.';
    const finished = finish(exhausted);
    const text = finished.text;
    const exhaustedConversationId = await persistAssistantTurn(text);
    return withUsage({
      text,
      skill: finished.skill,
      skillState,
      toolCalls: executedCalls,
      conversationId: exhaustedConversationId,
      conversation,
    });
    });
  } catch (error: any) {
    console.error('[Chat API] Error:', error);
    return NextResponse.json(
      { error: error.message || 'Unknown error occurred', details: error.toString() },
      { status: 500 }
    );
  } finally {
    await externalToolset?.close();
  }
}
