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

See section 5. It was reviewed from the code, since the running stack (Supabase, the GraphQL worker) is not available in this session.
