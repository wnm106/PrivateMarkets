# Entering a client

There is one way into a client, for everyone, platform staff included: your own
account in it. An account is an active row in `tenancy.client_users` for you and
that client, with the roles the client gave you. You hold those roles there and
nothing more.

Support mode, which let a tenant admin open any client and hold every
permission in it without an account, is retired
(`supabase/migrations/20270130100000_enter_client_by_membership.sql`).
`tenancy.start_impersonation` refuses, open support sessions were ended, and
nothing else writes `tenancy.impersonation_sessions`. The table is kept as the
record of past sessions.

## In the browser

- **Switching.** Your name, then a client under Client. Only your own clients
  are listed. `enterClient` calls `tenancy.enter_client`, which binds this
  sign-in to the client (`tenancy.session_clients`, the same row Excel's choice
  uses), so `client_session_ok` narrows every read and write to it.
- **As a fresh sign-in.** After the switch the browser clears this tab's session
  state and replaces the page with the client's home (`openClientHome` in
  `apps/web/lib/change-client.ts`). Nothing from the previous client stays on
  screen or in the back history.
- **Second factor.** A client that requires one refuses a password-only sign-in.
  The refusal leaves the sign-in where it was. Sign out and in again with the
  authenticator code.
- **At sign-in.** Every sign-in works in exactly one client. The middleware
  (`apps/web/lib/client-gate.ts`) holds every app page until the sign-in has
  entered one: with one account it enters it without asking, with several it
  sends the person to Choose a client (`/choose-client`), with none to No access.
  There is no "see both" mode.
- **The database enforces it.** A person's sign-in (any token carrying a session
  id) that entered no client acts in none: `tenancy.client_session_ok` is false
  for every client (`20270180100000_client_required_per_sign_in.sql`). Server
  code and job sessions (no session id) and a workflow service account's
  sessions are not narrowed.
- **Every entry is recorded** in `tenancy.client_entries` (switch, sign-in or
  Excel), which is in the access log (`tenancy.audit_log`).

## In Excel and the MCP endpoint

The sign-in page offers your own clients only (`tenancy.session_client_choices`)
and `tenancy.choose_session_client` accepts only those. Excel always records a
choice, even for a person with one client, and refuses to connect an account
with none. The add-in will not use a session that names no client, so one kept
from before this rule asks for a new sign-in. A choice is once per sign-in: sign
in again to change it. See [EXCEL_ADDIN.md](EXCEL_ADDIN.md).

The MCP endpoint's shared address (`/api/mcp`) works in the client the sign-in
chose, or the person's only client; with several it refuses and asks for the
per-client address (`/api/mcp/<client>`).

## Giving staff access to a client

Invite them to that client with the roles they need: Admin, Tenancy, Members &
Roles, choose the client, Invite a user. An existing sign-in is added, not
re-invited. The client's administrators see who is in their client, and the
membership and every entry are in the access log.
