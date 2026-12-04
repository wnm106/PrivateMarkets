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
