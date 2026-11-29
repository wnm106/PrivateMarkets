# Agentic behaviour: where the platform stands, what was built, where to go next

November 2026. Written from the code. The write-up of ideas mentioned with the request did not reach this session, so it is not reflected here; compare it against section 3 when it is to hand.

## 1. What already exists

The platform is further along than most. Its agents are bounded by a principle the engine enforces: **an agent proposes, a person approves, a fixed step applies.** Every capability below is built around it.

| Capability | Where | Maturity |
|---|---|---|
| **Chat assistant** with about 160 tools, ten context profiles, screen context (what the person is looking at, with their As Of and Knowledge dates), attachments, voice | `apps/web/app/api/chat/route.ts`, `packages/mcp-server/src/tools`, `lib/context-profiles.ts` | Strong. Gemini only, at most 10 tool rounds a turn |
| **Held writes.** Every tool declares `read`, `stage` or `write`; a write runs only on the person's Confirm, signed, single-use, expiring | `apps/web/lib/held-actions.ts`, `chat_held_action_uses` | Strong. A clean answer to prompt injection |
| **Guided skills**: multi-turn specs (report design, entity setup) that collect decisions before any tool runs | `packages/mcp-server/src/lib/chat-skills.ts` | Good |
| **Lessons**: phrases the business uses, matched into the prompt | `chat-lessons.ts`, `public.chat_lessons` | Basic. Hand-written; matched by words, not meaning |
| **Clients' own MCP servers** (CRM, administrator) in the same conversation, with an id crosswalk | [ASSISTANT_CONNECTIONS.md](ASSISTANT_CONNECTIONS.md) | Good. One credential per client |
| **Platform as an MCP server** for claude.ai and other clients, over HTTP | `packages/mcp-server/src/http.ts` | Good |
| **Workflows** with agent steps (Claude by default), `propose_changes` with confidence, evidence and questions, `show_reviewer` views, required-field and list-value checks, checkpoints and resume | [WORKFLOWS.md](WORKFLOWS.md), `packages/worker/src/workflow` | Strong |
| **Named agents**: charter, activities, domains, tools; narrow a step, never widen it; route reviews to the people responsible | `ops.agents`, Admin → Agents | Good |
| **Triggers and schedules**: DQ failures, breaches, value changes, feed events, filed reports; batched into one run | `workflow_triggers` | Strong |
| **Review routing**: assignees, responsibility, multi-approval, due dates, escalation, email and Slack | `workflow_review_*` | Strong |
| **Usage receipts**: every model call recorded with tokens and cost, by agent and feature | `packages/mcp-server/src/agent/harness.ts`, Admin → Agent usage | Good |
| **Assistant briefs**: a digest or immediate note of what changed in what a person follows | `packages/worker/src/assistant.ts` | Basic. Templated; the model is not called |
| **Feed intake**: deterministic mapping, with a model as a second opinion on columns | `packages/mcp-server/src/feeds/semantic-review.ts` | Good |
| **Narratives**: sectioned, evidence-backed reports, same definition in app and over MCP | [NARRATIVES.md](NARRATIVES.md) | Good |

## 2. The gap this work closed: agents did not learn, and could not earn trust

Every change an agent proposed waited for a person, however often the same agent had been right about the same kind of change. And nothing a reviewer decided ever reached the agent again: the agent that proposed taking a maturity date from the credit agreement summary, and was rejected with "use the agent bank notice", would propose it again next week. The review queue grew with automation instead of shrinking.

Built (see [WORKFLOWS.md, What an agent learns, and the autonomy it earns](WORKFLOWS.md#what-an-agent-learns-and-the-autonomy-it-earns)):

| Piece | What it does |
|---|---|
| **Track record** | Per agent and tool: approved as proposed, edited, rejected, and the rate. Read from existing reviews; no new recording. Admin → Agents → Track record, and `get_agent_track_record` for the assistant |
| **Precedents** | Before a named agent runs, it is told what reviewers recently rejected or corrected, the run's own records first, with the notes |
| **Add to charter** | A correction that should hold for good becomes a charter line in one click |
| **Earned autonomy** | A grant lets an agent's proven kinds of change skip the queue. All-or-nothing per review; confident, no open question, never a deletion, never a two-person review; the grantor stays answerable and is re-checked at apply. Opt-out per review step; any reviewer can revoke |
| **Verdicts in the review** | When a review still waits, each change says why ("Only 12 decided create_entity changes in 90 days; the grant needs 20") |

Design choices worth keeping:

- **Earned from people only.** Changes a grant approved never count toward the rate, so autonomy cannot feed itself.
- **One interpreter.** Whether a change qualifies is decided in `ops.agent_autonomy_verdict` and nowhere else; the worker and the pages read its verdict, in line with [GUARDRAILS.md](GUARDRAILS.md).
- **A named person stands behind every approval.** The grant does not invent a system approver. It approves in the grantor's name, and the existing checks (they must hold `workflow.review` and `entity.write`, and not have started the run when the step keeps the starter apart) apply to them.
- **Stopping is cheaper than starting.** Granting needs three permissions; revoking needs one.

Verified: a database test (`scripts/db-tests/agent-autonomy.sql`, nine checks) on a database rebuilt from migrations, six engine tests, web helper tests, `npm run guard`, `guard:db`, and the tenant-isolation suite, including the definer sweep over the new functions. The panel was checked in a browser at 1440x900 and 1920x1080: no text below 12px, nothing clipped, no horizontal scroll.

### Also built: the data quality reviewer

An agent on the data quality screen that reviews records in context. It reads each record's history, its sources, related and comparable records, and where each value is used (compliance rules, calculations, reports, identifiers). It proposes fixes and suggests rule improvements. Rule suggestions go to a tenant admin, because rules are shared by every client. It can run on demand, or automatically after each scan. See [WORKFLOWS.md, The data quality reviewer](WORKFLOWS.md#the-data-quality-reviewer). It is the first concrete case of item 1 below: an agent that notices, not only one that is started.

## 3. Where to go next, ranked

Each item names what exists to build on. The first three would most change what using the platform feels like.

1. **Agents that notice, not only agents that are started.** Triggers start workflows on events, but nothing looks across them. Add a standing "analyst" sweep: after each `dq.scan`, breach evaluation or feed load, a model reads what changed for a person's universe and writes the brief, ranked by consequence, with the one action that matters linked as a held action or a workflow start. Builds on `assistant.brief` (templated today), `home-decisions.ts`, `start_workflow_run`.
2. **Delegate from chat and come back later.** The chat turn is capped at 10 tool rounds and must finish in one request. Let the assistant hand a long job to a workflow run ("reconcile these three funds and tell me what breaks"), show it as a task in the chat, and post the result back into the conversation when the run finishes. Builds on `start_workflow_run`, run events, `assistant.watch`.
3. **Partial autonomy and self-suspension.** Today a grant approves a whole review or none of it. Next: approve the qualifying changes and leave the rest open in the same review; suspend a grant and tell its grantor when the rate falls below the threshold; offer "shadow mode" (would have approved N of the last M reviews) before a grant is made. Builds on the verdicts already stored on each change.
4. **Lessons that write themselves.** Corrections reach the agent as precedents; chat corrections do not reach lessons at all. When a person corrects the assistant ("by NAV I mean ending NAV net of carry"), propose a lesson for an admin to accept. Match lessons by meaning (Voyage is already wired for document search), not only by words.
5. **Evaluate an agent before changing it.** A charter edit or a model change is live at once. Replay the agent's last N decided reviews against the new charter or model, without proposing anything, and report how its proposals would have changed against what people decided. The track record is the answer key.
6. **One model layer for chat and workflows.** Chat is Gemini-shaped (`asStruct`, Gemini schema conversion); workflow agents run on Claude or Gemini through `packages/worker/src/workflow/claude.ts` and `gemini.ts`. Put the chat route on the same provider interface so either can be chosen per client and compared on the same receipts.
7. **Per-person credentials for outside systems.** Assistant connections use one credential per client, so every user reaches the CRM with the same rights. OAuth per person (already listed under "Not covered yet") is the prerequisite for letting the assistant write to those systems.
8. **Agents that draft workflows.** The engine, templates and graph validation exist; a guided skill could draft a workflow graph from a description ("every month-end, check covenant certificates for the borrowers in fund III"), validate it with `validateGraph`, and open it in the editor unpublished.
9. **Parallel agent paths.** Split paths do not block each other but run one step at a time. Running agent steps on different paths at once would cut wall-clock time for multi-fund packs.
10. **Agent on the record page.** Run workflow exists on a record's page; an "Ask an agent to look at this record" button that starts the record's data-cleanup agent with the record chosen, and shows its proposals inline, would put agents where people already are.

## 4. UX critique

Reviewed from the code; the running stack (Supabase, the GraphQL worker) was not available in this session. Paths are under `apps/web`. Claims were checked against the code.

### What works

- **The run's step pane is honest.** It shows what each step read, proposed and changed, and who did what (`components/workflows/StepPane.tsx`).
- **Held writes are safe.** Nothing outside the platform changes without a press of Confirm.
- **The home page closes the loop.** "You asked: …" shows work the person handed off (`components/home/AgentsAtWork.tsx`).
- **One store feeds every task count**, and "Waiting on someone else" is its own section (`lib/tasks.ts`).

### Top five problems, by impact

1. **Nothing an agent changed can be undone.** Cancelling a run warns that "changes already applied stay" (`app/workflows/runs/[id]/page.tsx`). The step pane lists the changes made, with no way back. Approved reviews, inbox approvals and confirmed chat actions have no revert either.
   - *Fix:* add "Reverse this change" for each applied change, writing a correction through the same bi-temporal path and logging it in the run. Add a short Undo after an approval. This matters more now that autonomy approves without waiting.
2. **"Approve all" signs off changes the person never sees.** A home decision card shows three lines, then "and N more", and its button is "Approve all N" (`lib/home-decisions.ts`, `components/home/DecisionCards.tsx`). The inbox's Approve explains itself only in a tooltip (`components/layout/TaskCenter.tsx`).
   - *Fix:* above three changes, open the full list inline or confirm with the count and the records affected.
3. **Held actions in chat are hard to judge and are forgotten.**
   - The card's header is the raw server and tool name, and its body is raw JSON (`components/layout/ChatPanel.tsx`).
   - Its safety note is 11px (`styles/globals.css`, `.chat-proposal-hint`).
   - Whether an action was confirmed or declined lives only in component state, so it is gone after a reload. A decline is never sent to the server.
   - The chat never says which tools it called.
   - *Fix:* show a plain before-and-after sentence, with the JSON under Details. Store the outcome with the message. Add a collapsed "What I looked at".
4. **A long review is fragile.**
   - Decisions live only in React state until Apply, so a reload loses them (`components/workflows/ReviewPanel.tsx`).
   - Change rows open by mouse only, as a `<tr onClick>` with no key handling.
   - "Approve the N confident" counts changes already decided. The action skips them, but the label does not.
   - There is no filter by flagged, undecided or record.
   - *Fix:* save a draft as the person decides, make rows keyboard buttons, count only undecided changes, and add filters.
5. **Raw codes and mixed words.**
   - Tool codes appear on the canvas, in the pickers, in the step pane, and in the new track record table.
   - Confidence is "Confident / Fairly sure / Unsure" in one place and "High / Medium / Low confidence" in another.
   - A failed run is "Stopped" but a failed step is "Failed".
   - The chat's empty state talks about "entities" and "lineage".
   - *Fix:* give each tool a plain label in its definition (for example "Set a value by hand" for `submit_manual_override`), show codes only under a Technical disclosure, and pick one word set for confidence and failure.

### By area

- **Chat panel.** Guided skills are not offered in the empty state, and once one starts there is no way to leave it. There is no stop button while it answers.
- **Assistant settings** (`app/assistant/page.tsx`). The step numbers disagree between the page and what it publishes to the assistant. A failed load has no retry. Labels are 11px.
- **Workflows.**
  - Canvas chips are 10px, checklist chips 10.5px, and inspector labels 11px.
  - About 470 inline style blocks break the one-stylesheet rule, and their hard-coded light colours will not follow a dark theme.
  - No value answers right-click.
  - The start-run dialog has no focus trap.
- **Task center.**
  - A first load that fails shows "Reading…" forever, because failures are dropped silently (`lib/tasks.ts`).
  - Opening the inbox marks everything seen before it has loaded.
  - Text is 9 to 10.5px.
  - Why a person cannot act (`blocker`, `canAct`) is fetched but never shown.
- **Home.**
  - "Needs review" links to the run, not to the decision. `taskHref` already builds that link.
  - Failed runs show no reason or retry.
  - Every waiting agent reads "waiting on you", even when it waits on someone else.
- **Admin, Agents.**
  - The track record panel's revoke used `window.prompt`; it is now an inline form.
  - A charter has no history, which matters now that a correction can be added to it.
  - A failed tool list shows as an empty list.
- **Admin, Agent usage.** Raw feature, activity and model ids are shown, and a call cannot open the chat or run it came from.
- **Platform-wide.** The global `.btn` is 11px. The new panel overrides it to 12px; the class itself should change.

### Suggested order

1. Undo for applied changes. It is the safety net autonomy needs.
2. Draft-saving and filters in reviews.
3. Plain labels for tools.
4. Held actions that are remembered and readable.
5. Clear failure states in the task center and on the home page.
6. The 12px floor and the stylesheet consolidation, done screen by screen.
