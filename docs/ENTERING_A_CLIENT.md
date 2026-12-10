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
- **At sign-in.** `resumeLastClient` calls `tenancy.enter_last_client` once per
  sign-in: the client you last entered, if you still have an account there, or
  your only client. With accounts in several and none entered yet, the No client
  chosen notice offers each.
- **Every entry is recorded** in `tenancy.client_entries` (switch, sign-in or
  Excel), which is in the access log (`tenancy.audit_log`).

## In Excel and the MCP endpoint

The sign-in page offers your own clients only (`tenancy.session_client_choices`)
and `tenancy.choose_session_client` accepts only those. A choice is once per
sign-in: sign in again to change it. See [EXCEL_ADDIN.md](EXCEL_ADDIN.md).

## Giving staff access to a client

Invite them to that client with the roles they need: Admin, Tenancy, Members &
Roles, choose the client, Invite a user. An existing sign-in is added, not
re-invited. The client's administrators see who is in their client, and the
membership and every entry are in the access log.
