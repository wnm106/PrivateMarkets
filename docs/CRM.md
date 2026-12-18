# CRM

The CRM keeps the firm's relationships: companies, the people at them, and every
email, meeting, call, note and task with them. It is shaped like DealCloud's: one
Company per firm, people tied to companies by affiliations that carry their role,
and activity measured at the company level. It is the `crm` surface, at `/s/crm`,
with an Outlook add-in that publishes emails into it.

## Records

| Record | Domain | What it holds |
| --- | --- | --- |
| Company | `COMPANY` | One per firm. Roles (borrower, sponsor, investor, lender, counterparty, custodian, adviser, law firm, consultant, service provider, prospect), status, coverage tier, contact cadence, coverage owner, website, email domains, phone, address. |
| Contact | `CONTACT` | A person. Names, email and other emails, work and mobile phones, address, LinkedIn, status (active, left, do not contact), coverage owner. |
| Affiliation | `CONTACT_AFFILIATION` | A person at a company: their role (executive, finance, principal, deal lead, analyst, investor relations, investment officer, operations, legal, adviser, board, assistant, other), title, main affiliation, from and to dates. A person who moves keeps the old affiliation with an end date. |

They are ordinary records: values have sources and dates, and right-click shows them.

**Roles come from the records you already have.** An Issuer, Sponsor, Investor or
Lender record (and counterparty and custodian records) links to its Company with
`ISSUER_COMPANY`, `SPONSOR_COMPANY` and so on. Which link gives which role is data:
the `link` key on each value of the `CRM_COMPANY_ROLE` list. A company's roles are
its linked records' roles plus any set on its Roles value. Setup lists role records
with no company and makes companies for them, one per firm, matching names.

## Activity

Interactions live in the `crm` schema, not the value tables: an interaction is an
event, not an attribute.

- `crm.interactions`: kind (EMAIL, MEETING, CALL, NOTE, TASK), subject, when, direction,
  where, body (text and HTML, searchable), due and done dates for tasks, source
  (APP, OUTLOOK), the email's message id (unique per client, so publishing twice
  updates), private flag.
- `crm.interaction_parties`: everyone on it, as an address and, when known, a person
  or a company or any other record (a deal, a fund). One email is tagged to many
  people and companies.
- `crm.interaction_attachments`: files, kept in the `crm-mail` bucket.
- `crm.staged_contacts`: addresses on activity that match nobody, waiting for review.
- `crm.internal_domains`: the firm's own email domains, which mark its own people.

A private interaction is seen in full only by the person who saved it. Everyone else
sees that it happened, with whom and when, so staleness and KPIs stay true.

Writes go through `public.crm_save_interaction`, `crm_decide_staged` and the other
`crm_*` functions; reads through `crm_activity`, `crm_last_touches`, `crm_interaction`,
`crm_search` and `crm_staged`. Every one acts in the caller's one working client.

## New contacts are staged

An address on a saved interaction that matches no person's email or other emails,
and is not one of ours, is staged. Staged contacts (on the firm's tabs) lists them
with how often they were seen and a company guessed from the email domain. Approve
makes a person (and their affiliation); Merge adds the address to an existing
person's other emails; Dismiss stops it being staged again. Approve and Merge
relink the earlier activity, so it counts at once.

## Staleness and KPIs

Each company has a cadence: its Contact Every value, else its coverage tier's
(`cadence_days` on `CRM_COVERAGE_TIER`: tier 1 30 days, tier 2 60, tier 3 120,
watch 365), else 180 days. Days since its last touch (an email, meeting, call or note
with it or anyone at it; tasks do not count) against the cadence gives its status:
current below three quarters, due soon to the cadence, stale past it, never with no
touch. A person's staleness reads their main company's cadence.

Company KPIs, to the As Of date: touches in 90 and 365 days by kind, the trend
against the 90 days before, emails in and out, meetings, people touched against
people there (coverage), our people engaged, and open tasks. Every figure on the
surface opens how it is worked out on right-click.

## Coverage model

The CRM answers one question first: which relationships need us this week, and who
does what about it. The pure rules are in `surfaces/crm/src/lib/metrics.ts`, under
unit tests in `apps/web/lib/crm-metrics.test.ts`.

- **Lenses.** Each value of `CRM_COMPANY_ROLE` carries a `lens` key in its metadata
  (`CRM_LENS`: Sponsors, Investors, Lenders and capital markets). A
  company's lenses are its roles' lenses plus any set by hand on `COMPANY_LENSES`. A
  company with no lens is reference data (advisers, law firms, or issuers and
  borrowers with no coverage lens) and is not scored; issuers and borrowers are still
  listed under their own Issuers / borrowers tree group from the Borrower role. Deal
  sources (`DEAL_SOURCE`) are a source tag for activity, not a coverage lens; their
  companies are reference data.
- **Cadence.** As above: Contact Every, else the tier's `cadence_days`, else 180 days.
  Do-not-contact and archived companies (`CRM_COMPANY_STATUS` values with `unscored: true`) are
  never scored, suggested or listed as prospects.
- **Attention.** Companies past cadence, ranked by tier, then how far past, then
  `COMPANY_EXPOSURE` (what we hold with them), then name. Never touched, no owner and
  no tier are their own queues.
- **Key seats.** `CRM_KEY_SEAT` lists the seats a company should have someone in (CEO,
  CFO or finance, deal lead, investor relations), matched from affiliation roles.
- **Signals.** Rule-based phrases on recent activity (a refinancing, a new fund, a
  departure). Add task or Dismiss is kept in `crm.signal_decisions`, so a signal is
  answered once.
- **Team.** `crm_team` lists our people (owners and anyone who saved activity), with
  initials. Each interaction keeps `team_member`, so Who covers whom and Team load
  count the person who did the touching, not who saved it.

## Deals and fundraising

Deals are the platform's `DEAL` records. The CRM shows them by stage with their
owner (`DEAL_TEAM`), size, next step (`DEAL_NEXT_STEP`, `DEAL_NEXT_STEP_DUE`) and the
activity tagged to them. Stage is changed on the deal page, because a stage change
writes book allocations; the CRM only reads it. Each deal carries the companies
linked by its issuer (borrower) and sponsor records and its lender companies from
the syndicate book (`SYNDICATE_SEAT` linked by `SEAT_DEAL` and `SEAT_LENDER`, with
`SEAT_ROLE` and `ASSIGNMENT_STATUS`), so the CRM can tailor its deal dashboard to
the relationship type: borrower deals, sponsor deals, and facilities where a bank
or lender is named as lender or agent bank.

A fundraise is a `FUNDRAISE` record (target, hard cap, first and final close, an
optional `FUNDRAISE_FUND` link). Each investor in it is a `RAISE_INVESTOR` record
linked to the raise and the investor's company, with a stage from `CRM_RAISE_STAGE`
(prospect, contacted, meeting, DDQ, soft circle, committed, closed), a soft
amount and a committed amount. The stage list's metadata says which stages hold an
amount and their probability; `packages/graphql/src/lib/crm-raise.ts` checks writes.
Every amount is read as of the As Of and Known dates.

Tagging activity to a deal or a raise adds a `TAGGED` party. Untagged activity with a
deal company is listed so it can be tagged.

## Inbox and setup

Staged addresses wait in Inbox with a suggested action: add as a contact at the
company their domain matches, merge into a person with the same name, mark as one of
ours (adds the domain to `crm.internal_domains` and marks every open address on it
`INTERNAL`), or dismiss. Every decision can be undone (`REOPEN`). Setup groups
unmapped role records into suggested companies by name; Make 1 company creates one,
Exclude all keeps them out of the list (`crm.excluded_records`).

## The surface

A tree on the left shows only the companies the CRM tracks: All relationships, then
Issuers / borrowers (companies with the Borrower role, linked from Issuer records),
each lens with companies in it (Sponsors, Investors, Lenders and capital markets),
then Reference data. An empty or non-tracked lens (Deal sources) is not shown.
Internal coverage is a filter above the tabs (All people, No owner, or one of our
people), not a tree item. Deals and fundraising campaigns are taggable entities, not
tree items: open a deal from the Deals tab and a campaign from the Fundraising closes
pipeline tab (or from an activity tag). Choosing a group or lens, or changing the
Internal coverage filter, filters the firm's tabs; the Showing bar says what is
applied. Issuers and borrowers without a lens stay reference data and are not scored.
`/` opens search across companies, people, deals, raises and activity. Tab labels are
names only. Tabs by what is chosen:

- All relationships: Coverage, Team, Contacts, Activity, Deals, Fundraising closes, Inbox, Setup.
- A company: Overview, Coverage, Contacts, Deals, Inbox, Activity.
- A person: Profile, Activity.
- A deal: Deal, Communications. A campaign: Campaign, Investors, Communications.

Coverage opens by default. The CRM tailors its Deals tab to the relationship type. With Issuers / borrowers, Sponsors or Lenders chosen in the tree, Deals is a deal dashboard for that type: every deal where a borrower in the group is the issuer, every deal where a sponsor showed the deal, or every facility where a lender company is named as a lender or agent bank on the syndicate book. With Investors, Fundraising closes is the campaign pipeline. A company of one of those types shows its own tailored sections in its Deals tab, with separate sections for each relationship type it holds (borrower deals, sponsor deals, lender facilities and agent bank roles, campaigns as investor). The Deals dashboard reads the deal's borrower (issuer) and sponsor company links and syndicate seats (`SYNDICATE_SEAT`, with `SEAT_ROLE`, `SEAT_LENDER` and `SEAT_DEAL`) from `crm-store.ts`; a company is a borrower from its Borrower role or a sponsor from its Sponsor role.

Every tab is published to the assistant by `surfaces/crm/src/lib/publish.ts`, which
the assistant's `read_surface` also uses when the page is not open (registered in
`packages/mcp-server/src/tools/surface-tools.ts`). The book is read by
`packages/graphql/src/lib/crm-store.ts` (`crmBook`).

## Outlook add-in

`apps/outlook-addin` is a mail add-in for reading an email. **Publish to CRM** on the
message ribbon opens a pane for the open email that shows:

1. **Synced or not.** A banner says whether the email is already in the CRM (found by its
   message id, `crm_interaction_by_external`), when it was published and updated, how many
   records it is tagged to and how many files were kept.
2. **In Tapestrai.** Every record the email touches, with why it is listed: the people on it,
   their companies (or the company an unknown address's domain points to), each company's
   role records (its borrower or sponsor record), the records tied to those by the role's
   `related` relationships (`CRM_COMPANY_ROLE` metadata: a deal to its issuer or sponsor),
   and everything tagged by hand. A person or company opens to the CRM's own card (built by
   `recordCard` in `surfaces/crm/src/lib/publish.ts`, from the same pieces as the Overview,
   People and Profile tabs): staleness against its cadence, touches in 90 days and the trend,
   people touched, open tasks, key people and the latest activity. Any other record (a deal,
   a fund) offers **Show details from Tapestrai**, which reads it through its registered surface,
   as `read_surface` does, and shows the surface's pane summary (`docs/SURFACE_TABS.md`,
   "Pane summary"): its four most important tabs, each with the figures picked for it (for a
   deal: Allocation, Capital structure, IC memo and Compliance). That read can take seconds
   for a deal, so it runs only when asked and is kept for the pane session.
3. **Tag to a deal or other record.** Search any record, filtered to Deals, Funds, Companies
   or People, to tag the email to something it does not mention. Before publishing, the tag
   goes with the publish. On a synced email it is tagged at once (`crmTagInteraction`,
   `crm_tag_interaction`), and **Untag** on its card takes it off. Tags never remove the
   people on the email.
4. **Addresses on this email**, **Files** and **Private**, for publishing (and **Publish
   again…** on a synced email): unticking an address leaves it off the record; files are kept
   with the email and filed in Documents against every tagged record unless the email is
   private. Images in the body and files over 25 MB are left out.

Publishing calls `crmPublishEmail`: the email is saved by its message id (publishing
again updates it and keeps the hand tags), direction is worked out from our email domains,
unknown addresses are staged, and the body is filed as a document so it is searched with
the record's other papers.

The pane's reads are two web routes, each with the add-in's bearer token:
`/api/outlook/context` (`apps/web/lib/outlook-context.ts`: sync state, address matches and
the records with their cards) and `/api/outlook/record` (one record's surface).

Sign-in is the Excel add-in's (`docs/EXCEL_ADDIN.md`): the same Office dialog opens
`/excel/connect?app=outlook`, the person chooses a client, and the pane holds its own
session.

**Build and install.** The web app's `predev` and `prebuild` build it into
`apps/web/public/outlook/addin/`. Set `OUTLOOK_ADDIN_ORIGIN` (or `EXCEL_ADDIN_ORIGIN`)
to the app's https origin and `OUTLOOK_ADDIN_ID` per environment. Install
`<origin>/outlook/addin/manifest.xml` in the Microsoft 365 admin center (Integrated
apps, Upload custom apps), or sideload it from Outlook (Get Add-ins, My add-ins, Add a
custom add-in). It needs Mailbox 1.8 (Outlook on the web, new Outlook, and current
desktop Outlook).
