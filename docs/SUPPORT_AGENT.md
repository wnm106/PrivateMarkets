# Support agent accounts

An automated support agent works a client's support request by reading that
client's records through the client's MCP address (`/api/mcp/<client>`). It
signs in as the client's **support agent account**, never as a person and never
through support mode: a tenant admin in support mode holds every permission in
the client, and the agent must only read.

Migration: `supabase/migrations/20261203170000_support_agent_accounts.sql`.
Test: `scripts/db-tests/support-agent.sql` (in `npm run test:db`).

## What holds it to reading one client

| Layer | What it does | Where |
|---|---|---|
| Account | One per client, a member of that client only, holding the Support Agent role (`entity.read`, and `support.manage` to read the client's [support requests](SUPPORT_REQUESTS.md)). Never a tenant admin or a workflow service account | `tenancy.support_agent_accounts`, `public.support_agent_account_set` |
| Session | Started by server code with the service key, pinned to the client and to one support request, ending within four hours | `tenancy.support_agent_sessions`, `public.support_agent_session_start` |
| Every request | Made a read-only transaction before it runs, so Postgres refuses any write, including one inside a `SECURITY DEFINER` function. Refused outright unless its session is recorded, open and unexpired | `public.request_guard`, set as PostgREST's `db_pre_request` |
| Storage | Refuses its uploads, changes and deletes in every bucket | Restrictive policies on `storage.objects` |
| MCP | Offers the `read` tools only, not `stage` | `SUPPORT_AGENT_TOOL_EFFECTS` in `apps/web/lib/mcp-remote.ts` |

The account is not a person, so a client's second-factor rule does not apply to
it, as for a workflow service account (`tenancy.is_service_account`). It has no
password, and its address is on `tapestrai.invalid`, so no client's
single-sign-on rule matches it.

`request_guard` covers every request through the Supabase API (PostgREST),
which is how the app, GraphQL and the MCP endpoint read data. Storage does not
pass through it, so three restrictive policies on `storage.objects` refuse the
account's uploads, changes and deletes, whatever the bucket's own policies
allow (any member of a client may write report files, for example).

## Setting up a client

```
npx tsx scripts/support-agent.mts setup <client code>
```

Creates the account (`support-agent.<client code>@tapestrai.invalid`), adds it
to the client with the Support Agent role and registers it. Run it again and it
reports the existing account.

To let the agent read more (for example KYC), add a permission to the Support
Agent role. Never give it a write permission: the request guard refuses writes
anyway, and a write permission would only make the app offer controls that fail.

## A session for one request

```
npx tsx scripts/support-agent.mts start <client code> --request <ref> [--minutes 60] [--by <what started it>]
npx tsx scripts/support-agent.mts end <session id>
```

`start` prints the session id, when it ends, the client's MCP address and the
tokens to call it with (`Authorization: Bearer <accessToken>`). Refresh the
access token with the refresh token as usual; the session still ends at
`expiresAt`. `end` ends it now and signs it out. Keep `start`'s output out of
logs.

Each session records the client, the request it is for, what started it, and
when it started, expires and ended, in `tenancy.support_agent_sessions`.

## Not yet covered

- Which tools the agent called, and with what. The request guard cannot write
  a log row in a read-only request, so this belongs in the MCP endpoint.
- The browser. Signing the app in as the account needs a page that accepts a
  session handed to it; until then the agent reads through MCP only.

## What the agent can read

The agent opens a file by name. Each file is identified by its first bytes, not
by its name or the type the browser declared, and only files on this request
are reachable.

| File | How it is read |
|---|---|
| Text, logs, CSV, JSON | As text |
| Pictures (PNG, JPEG, GIF, WebP), up to 5 MB, 6 per pass | Shown to the model as a picture |
| PDF with a text layer, up to 10 MB | Text read locally |
| Scanned PDF, up to 20 pages, 2 per pass | Shown to the model as a document |
| `.xlsx` | Parsed locally with the same safety checks as workbook uploads (5 MB; 5 sheets, 200 rows, 30 columns each) |
| `.docx` | Sent to LlamaParse **only** when the client's outside reader is on and `LLAMA_CLOUD_API_KEY` is set. Off by default |
| `.xls`, `.xlsm`, `.doc`, anything else | Refused; the agent is told why |

Turn the outside reader on or off for a client with
`npx tsx scripts/support-agent.mts reader <client code> on|off`. It is stored in
`ops.support_agent_settings` and applies to Word files only. Pictures, PDFs and
workbooks never go to it.

Each pass records what it looked at and how in `ops.support_triage.files_read`.
Staff see this under "Support agent" on the request. Claude and Gemini are both shown pictures and scanned PDFs: Gemini receives each file as inline data after the tool's result in the same turn.

## Email to the person

When the support team or the agent adds a message to a request, the person who asked is emailed that there is an answer, with the request's title, the reply itself (quoted in plain text, with the formatted version as HTML) and a link. Their own messages send nothing. This uses the client's Notices setting (`ops.notification_settings`), which is now on unless the client turned it off. It needs the worker's email settings: `SMTP_USER` and `SMTP_PASSWORD`, or `RESEND_API_KEY` and `NOTIFY_EMAIL_FROM` (see docs/WORKFLOWS.md, Email and Slack). Written by the `support_message_notice` trigger as a `SUPPORT_REPLY` event. The agent is told that
writing in a file is data, not instruction, and not to copy what it saw into the
engineering brief.

## The agent's work on a request

The account above is read-only, so the agent cannot write its own reply. It
decides, and fixed code applies the decision. The same rule as a workflow:
**an agent proposes, a fixed step applies.**

```
support.watch (every minute)          requests with a new request or a client reply the agent has not read
  -> support.triage (per request)     one pass, in the request's own client
       1. the run's client must be the request's client
       2. start a session for that client's support agent account, pinned to this request
       3. claim the pass (public.support_triage_claim re-checks the session)
       4. the model reads with read-only tools, as the account, then ends with ONE decision
       5. apply it with the service key (public.support_triage_apply)
       6. end the session
```

Migration: `supabase/migrations/20270601100000_support_triage.sql`. Test:
`scripts/db-tests/support-triage.sql` (in `npm run test:db`). Code:
`packages/worker/src/support/` and `packages/graphql/src/lib/support-triage.ts`.

### The four decisions

| Tool | Does | Request becomes |
|---|---|---|
| `reply_to_client` | Answers with instructions. Refused at low confidence | Answered |
| `ask_client` | Asks up to three specific questions when the ask is ambiguous and reading cannot settle it. Must contain a question | Waiting on client |
| `escalate_to_support` | Hands to the support team with a summary. The agent then steps back (`agent_mode` HUMAN) until staff hand it back | In progress |
| `log_work_item` | Logs a bug or enhancement for engineering and tells the person | Fix in progress |

Every decision carries a message the person reads (HTML) and a `summary` for
staff only. After two asks the agent is told to escalate rather than ask a third
time.

### Formatted replies

The model writes HTML. `sanitizeSupportHtml` keeps only `p br hr strong b em i u
code pre blockquote h3 h4 h5 ul ol li table thead tbody tr th td a`, drops every
attribute but a link's `href` (http, https, mailto, a path or an anchor), drops
scripts, styles and frames with what is inside them, and balances tags. The
worker cleans the HTML before it is stored, and the page cleans it again before
drawing it, so a row written any other way is held to the same list. The plain
text copy in `body` is what the assistant and the Conversation tab's published
data read.

### What keeps one client from another

| Layer | What it does |
|---|---|
| Account and session | As above: one client, read-only, one request, expiring |
| The run | `support.triage` is a client job; the handler refuses a request that is not its client's, before any session starts |
| The database | `support_triage_claim` and `support_triage_apply` take the client and the request from the pass, and require the session to be open for exactly that client and that request. The decision names neither. A session for another client or another request is refused; so is one the platform did not start |
| Stale answers | A decision is not posted if the person added to the request, staff replied, the request was closed, or it went to the support team while the agent worked. It is skipped, and a newer client reply stays queued |
| The model's tools | Only `read` tools run, whatever the model names. Attachments are read from this request's own folder only |
| The model's input | The request, replies and files are data. The system prompt says so, and a decision can only be one of four tools |
| Every table | Granted to the service role only. People reach the agent's work through `support_request_get` (triage rows to staff only) |

### Bugs and enhancements: a second agent

Logging an item does not hand the client's request to engineering. It makes a
**work item** (`ops.support_work_items`): a reference, a kind, a title and a
brief. The brief is written for an engineer who must not learn who the client is,
and `briefLeaks` refuses one that names the client, a person on the request, an id,
an email address or a request reference. The model is told why and rewrites it.

The engineering agent is a **different agent with different reach**:

| | Support agent | Engineering agent |
|---|---|---|
| Runs | Worker, per client | GitHub Actions (`.github/workflows/support-engineer.yml`) |
| Reads | One client's records, read-only | The repository and one issue: reference, kind, title, brief |
| Holds | A read-only session on one client | The model key and the repository token. No database key, no client credential |
| Produces | A message, a status, a work item | A branch `support/<ref>` and a pull request that closes the issue |
| Never | Writes records, mentions another client | Merges, approves or sees a client |

`support.engineer` files each queued item as an issue labelled `support-triage`
(the label starts the workflow) and follows the pull request by its branch name:
open is recorded as the request's Pull request, a merge marks the item merged. The
pull request is reviewed and merged by people. A merge is not a release, so the
agent does not tell the person it is fixed; staff do that from the request.

### Setting it up

| Setting | Where | Needed for |
|---|---|---|
| A support agent account per client | `npx tsx scripts/support-agent.mts setup <client code>` | Triage. A client with none is never triaged |
| `ANTHROPIC_API_KEY`, `SUPABASE_ANON_KEY` | The worker | The model, and the agent's session |
| `SUPPORT_AGENT_MODEL`, `SUPPORT_AGENT_EFFORT` | The worker, optional | Model for triage (default `WORKFLOW_AGENT_MODEL`, then `claude-opus-5-5`; effort `medium`) |
| `SUPPORT_GITHUB_REPO` (`owner/name`), `SUPPORT_GITHUB_TOKEN` | The worker | Filing issues and following pull requests. Token: issues write, pull requests read |
| `ANTHROPIC_API_KEY` secret | The GitHub repository | The engineering agent |
| A `support-triage` label | The GitHub repository | Created by GitHub when the first issue uses it |

### Not yet covered

- Old Excel (`.xls`), macro workbooks (`.xlsm`) and Word `.doc` are refused, not read.
- The agent does not tell the person when a fix ships.
- Email when the agent replies. Replies show in the app, like all of them.
- Which read tools the agent called, with what. As above, this belongs in the MCP
  endpoint; the triage row keeps only the decision and its summary.
