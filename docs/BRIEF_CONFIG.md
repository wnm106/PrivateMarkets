# Brief configuration by client

The morning brief (`packages/worker/src/brief-writer.ts`) is written for a persona and pays attention to focus areas. Clients run different businesses: a credit manager follows borrowers, covenants and CLO tests, while an OCIO follows client programs and their sleeves against allocation targets, commitment pacing, the pipeline and manager reviews. This document covers how each client gets its own personas, focus areas and, later, the shape of the brief, without any code that names a client.

## The rule: shipped set in code, a client's changes in data

The platform ships five personas (`brief-personas.ts`) and eight focus areas (`brief-focus.ts`). A client changes them with rows, one per code:

| Row | Effect for that client |
|---|---|
| New code | Adds a persona or area after the shipped ones |
| Shipped code | Replaces the shipped one, whole, in its place |
| `is_hidden` | Removes it. A hidden row needs no content |

The tables are `ops.brief_personas` and `ops.brief_focus_areas` (migration `20261201180000_brief_client_config.sql`). A row that is not hidden must be complete, and the database refuses one that is not. `packages/graphql/src/lib/brief-config.ts` is the one reader: `briefConfig(rows)` returns the client's set, and the worker, the GraphQL resolver and the Assistant page all go through it. A client with no rows gets exactly the shipped set, as the same objects, so its brief is unchanged.

The shipped set stays in code, not as seed rows, so a fresh database or a client created tomorrow has a working brief with nothing to seed.

### Which persona applies

First that applies (`ops.brief_persona_for`):

1. The persona the person chose on the Assistant page. **The person's own choice wins.**
2. The default for one of their roles in the client (`ops.brief_persona_defaults`).
3. The client's default (the same table, no role).
4. `EXECUTIVE`, or the client's first persona if it hid that one.

A choice of a persona the client hid is passed over, so the next rule applies.

A person in several clients has a brief in each, with each client's persona and focus. A brief runs in its own client whatever the person has open: `ops.act_as` pins the job to its client, so support mode elsewhere does not stop it (migration `20261201190000_jobs_run_in_their_own_client.sql`). Support mode lets a job run in the client being supported only while the session lasts. A standing brief there needs a membership.

### What a focus area gathers

A focus area names the evidence it needs, never a code the worker tests for:

- `surfaceTabs`: surface tabs compared at the window start, the last quarter-end and a year earlier (`brief-focus-pass.ts`).
- `domains` and `sections`: new records, and the field sections whose changes count (`brief-changes.ts`).
- `passes`: extra work. `BORROWER_FINANCIALS` reads new borrower financials quarter over quarter and year over year (`brief-credit-pass.ts`). The shipped `CREDIT` area has it; a client's own area can too.

## Phases

1. **Done.** Tables, the resolver and the wiring, with the shipped set unchanged. The Assistant page lists the client's personas (`briefPersonas`) and focus areas.
2. **Admin page** `/admin/briefs`: a tree of Personas and Focus areas. Persona tabs are Reader, Themes, Focus and Who gets it (role and client defaults in `ops.brief_persona_defaults`). Focus area tabs are Evidence and Thresholds. **Customize** copies a shipped entry into a client row. Pickers offer only the domains and surface tabs the client is granted. Save goes through admin RPCs that check the caller administers the client. The page also gets its guide entry and publishes its tabs.
3. **The brief's shape by client.** The drill-in levels (`brief-hierarchy.ts`: Fund, Issuers, Positions and so on) become data: each level names its record type and the relationship to walk down. A persona lists the levels it uses. The writer's opening line and its "Your funds, top down" framing come from a client "house" description instead of the credit-manager text in `briefSystemPrompt`.
4. **Harbor Lite seed and Preview.** OCIO personas (mandate portfolio manager, client relationship lead, manager research), focus areas (allocation against targets, commitments and pacing, pipeline, manager reviews, mandate compliance) and levels (client program, sleeve, manager and commitment, mandate limits), in `supabase/seed`. Preview writes a brief for a chosen person without delivering it.
