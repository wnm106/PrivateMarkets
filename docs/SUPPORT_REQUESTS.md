# Support requests

People ask for help from any page, and platform support answers them on the
Support page. Each request belongs to one client, keeps a conversation and its
files, and records the page, tab and dates the person had open.

Migration: `supabase/migrations/20261203180000_support_requests.sql`.
Test: `scripts/db-tests/support-requests.sql` (in `npm run test:db`).

## Who sees a request

| Who | Sees | Can |
|---|---|---|
| The person who filed it | Their own requests | Reply, attach files, mark resolved, reopen |
| Anyone in the client with `support.manage` (Client Administrator) | Every request in the client | The same, on any of them |
| Platform staff (tenant admins, with a second factor) | Every client's requests | Reply as support, change status and priority, link a pull request |
| The client's support agent account | Every request in its client (`support.manage`) | Read only ([SUPPORT_AGENT.md](SUPPORT_AGENT.md)) |
| Anyone else in the client | Nothing | Nothing |

The rule is `ops.support_can_see` and every `support_*` function applies it.
The tables grant nothing directly.

## Where things are

| Part | Where |
|---|---|
| Tables | `ops.support_requests`, `ops.support_messages`, `ops.support_attachments`, `ops.support_reads` |
| Database functions | `support_requests_list`, `support_request_get`, `support_unread_count`, `support_request_create`, `support_message_add`, `support_request_update`, `support_attachment_add`, `support_mark_read` |
| Files | Storage bucket `support`, at `<client id>/<request id>/<file>`, 20 MB a file; read and added by whoever sees the request (`public.support_can_see_file`) |
| GraphQL | `supportRequests`, `supportRequest`, `supportUnreadCount`; `createSupportRequest`, `addSupportMessage`, `updateSupportRequest`, `addSupportAttachment`, `markSupportRequestRead` (`packages/graphql/src/resolvers/support.ts`) |
| Page | `/support` (`components/support/SupportWorkspace.tsx`): a tree of requests beside the chosen one's Conversation and Details tabs. People see their requests grouped by status; staff see a branch per client |
| Asking | Ask support for help at the foot of the Guide panel (the ? in the top bar), and Ask for help on the Support page; both open `components/support/GetHelpDialog.tsx`, drawn on the page body above every other layer |
| Sidebar | Support, with the number of open requests that have an unread reply (`components/support/SupportNavLink.tsx`) |
| Assistant | `list_support_requests` and `read_support_request` (read only), which build the same tabs as the page (`packages/graphql/src/lib/support-tabs.ts`) |
| Guide | `support` in `packages/graphql/src/lib/app-guide.ts` |

## Status

A request starts **Open**. A reply from support or the agent marks it
**Answered**; a reply from the client reopens an Answered, Waiting on client or
Resolved request. The client may mark it **Resolved** or reopen it. Staff set
any status: In progress, Waiting on client, Fix in progress, Closed. A closed
request takes no more client replies.

## The support agent's work

New requests and client replies are read by the support agent, which answers,
asks, hands the request to the support team, or logs a bug or enhancement for
engineering. Its replies are formatted HTML (`ops.support_messages.body_html`,
cleaned by `packages/graphql/src/lib/support-html.ts`, with `body` holding the
plain text). Staff see what it decided on each pass on the Details tab, and can
take a request from it or hand it back. See [SUPPORT_AGENT.md](SUPPORT_AGENT.md).

## Not built yet

- Email when a reply arrives. Replies show in the app only.
