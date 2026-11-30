# Security audit and roles revamp plan

Audit date: 2026-11-26. Evidence comes from the hosted database catalog (policies, grants, function bodies), the migrations, the GraphQL layer, the Next routes and middleware, the worker, and the MCP server. Each probe was a read-only query or a rolled-back transaction.

## 1. Verdict

The foundation is sound. Every table has row security on. The GraphQL API, the assistant and the MCP server all act as the signed-in caller, not as the service role. Tenant isolation is enforced in the database. There is a real roles and permissions model in `tenancy`, plus per-record access lists, MFA-gated support mode and an audit trail for security changes.

What is missing is the layer you asked about: **creation and edit rights per component**. The current permissions cover records (`entity.*`), operations (workflows, jobs, feeds, agents, documents) and security admin. Configuration has no rights of its own: compliance rules, DQ rules, views, dashboards, surfaces, templates, attributes and precedence. Today it falls into one of three buckets:

| Bucket | Who can write | Components |
|---|---|---|
| Platform staff only | `is_tenant_admin` | compliance rules, DQ rules, dashboards, narratives, record experiences, precedence and match rules, identifiers, intersection types, sources, calculations |
| Anyone who can edit records | `entity.write` | attributes, domain types, templates, reference lists, relationship types, reconciliation definitions, surfaces |
| Anyone in the client | membership only | saved views (`entity_views`), assistant lessons (`chat_lessons` update) |

Two permissions, `compliance.manage` and `dq.manage`, are granted to roles but **nothing checks them**. The UI has no common way to know what the user may do. Read-only users see edit controls and only learn otherwise when the database refuses.

## 2. Findings, most severe first

| # | Severity | Finding | Evidence |
|---|---|---|---|
| F1 | High | **Saved views have no rights or ownership.** Any member of a client, a Viewer included, can create, overwrite or delete any view in that client. A view has `created_by` but no sharing flag. | `public.entity_views` INSERT/UPDATE/DELETE policies check `client_id IN current_client_ids()` only |
| F2 | High | **Assistant lessons can be rewritten by any member.** The UPDATE policy on `chat_lessons` checks only client membership, and lessons steer the assistant for everyone in the client. | `public.chat_lessons` UPDATE policy |
| F3 | High | **Holding `role.manage` gives full client control.** Its holder can give themselves `CLIENT_ADMIN`, or create a custom role with any permission except `client.manage`. Nothing limits a grant to the permissions the grantor holds. Today only CLIENT_ADMIN has `role.manage`, so this is latent, but it blocks delegating role admin to anyone else. | `tenancy.user_roles` and `role_permissions` policies; the only trigger guards `client.manage` |
| F4 | High | **Workflows run with the service account's rights, not the starter's.** Anyone with `workflow.run` reads and writes through the client's Workflow Service account (`entity.read`, `entity.write`, `dq.manage`), including records restricted from them. This is documented as a known limit. | docs/WORKFLOWS.md "Who a step runs as"; `workflow_run_start` |
| F5 | Medium | **Schema rights are the same as record rights.** A Data Steward who edits records can also change attributes, templates, reference lists and surfaces for the whole client. | `tenancy.can_write_schema_row` → `has_permission(client, 'entity.write')` |
| F6 | Medium | **Clients cannot manage their own compliance rules or DQ rules.** Only platform staff can write them, while the `compliance.manage` and `dq.manage` permissions do nothing. | `compliance.rules`, `data_quality.dq_rules` policies are `is_tenant_admin()` only |
| F7 | Medium | **The service role can read and write the core data schemas.** docs/WORKFLOWS.md says the worker key "cannot read the data schemas". That is stale: `service_role` has SELECT/DML on `master_entities`, `entity_attribute_values`, every compliance table and most of `metadata_register`, across every client. The key is held by the web server, worker, inbound email, API worker and agent harness. | `has_table_privilege('service_role', …)` |
| F8 | Medium | **No UI capability layer.** Only workflows, agents, responsibilities, assistant connections and entity access return `canManage`/`canEdit`. Record pages, grids, views, surfaces, compliance and DQ screens show write controls to everyone. A `myPermissions` query exists in the schema but no page uses it. | grep across apps/web |
| F9 | Low | **Middleware and database disagree on staff.** Middleware treats `profiles.is_tenant_admin` as staff without MFA. The database also requires MFA (`session_has_mfa`). The result is pages that open and then fail. Path gating is also a hand-kept prefix list (`lib/admin-access.ts`). `/admin/jobs`, `/admin/feeds`, `/admin/surfaces`, `/admin/skills`, `/admin/experiences` and `/admin/document-templates` are not on it. | `apps/web/middleware.ts`, `lib/admin-access.ts` |
| F10 | Low | **`public.create_tenant_admin` is executable by every signed-in user.** It is SECURITY DEFINER and has no check of its own. The profile guard triggers block it, which I confirmed with a rolled-back call as a non-staff user, so it is not exploitable today. It should not be granted at all. | `has_function_privilege('authenticated', …)` = true |
| F11 | Low | **The audit trail covers security tables only.** It covers users, roles, grants and impersonation. Changes to compliance rules, views, surfaces, templates, workflows and permissions-relevant settings are not in `tenancy.audit_log`. Bitemporal history covers records, not config. | `audit_change` triggers exist on 10 tenancy tables only |
| F12 | Low | **The held-action signing key is derived from the service role key.** Rotating the service key silently voids open confirmations. It also ties two secrets together. | `apps/web/lib/held-actions.ts` |

Checked and found sound: RLS on all 142 tables. Anonymous callers have no usage on any data schema, and the only anon-executable definer functions are the token-checked workflow portal pair. The assistant and the MCP server run tools as the caller. The Next API routes authenticate through `requireFeedUser` and `callerSession`. Every `ops`/`docs` RPC checks through `ops.can_*` helpers. `user.role` is read from `app_metadata`, never `user_metadata`. Profile privilege columns are guarded. Support mode needs MFA and expires after 8 hours.

## 3. Coverage by component today

| Component | Read | Create / edit | Delete | Publish / run / approve | Gap |
|---|---|---|---|---|---|
| Records (entities, values, links) | `entity.read` + record ACL | `entity.write` + ACL | `entity.delete` | n/a | No per-domain rights (for example, may edit Deals but not Funds) |
| Record access lists | n/a | `entity_access.manage` | same | n/a | none |
| Attributes, domains, templates, lists, relationship types | client member | `entity.write` | `entity.write` | n/a | F5 |
| Precedence, match rules, identifiers, sources, calcs | everyone | staff only | staff only | n/a | No client delegation |
| Compliance rules | client member | staff only | staff only | none | F6; no draft/publish split |
| DQ rules | everyone | staff only | staff only | n/a | F6 |
| Saved views | client member | **any member** | **any member** | n/a | F1 |
| Dashboards, narratives, record experiences | client member | staff only | staff only | n/a | No client delegation |
| Surfaces | client member | `entity.write` | `entity.write` | n/a | F5; no publish right |
| Workflows | client member | `workflow.manage` | `workflow.manage` | run `workflow.run`, approve `workflow.review` | F4 |
| Jobs, feeds, agents, documents, connections | client member | `job.manage`, `feed.manage`, `agent.manage`, `document.manage`, `assistant.connections.manage` | same | `load.promote` | none at the database; UI partly gated |
| Users, roles | client member | `user.manage`, `role.manage` | same | n/a | F3 |

## 4. Target model

### 4.1 Permission catalogue

There is one code per component and action, written `<component>.<action>`. The actions are `read`, `create`, `edit`, `delete`, plus `publish`, `run` or `approve` where the component has a lifecycle. Existing codes are kept and become aliases, so no role loses access.

| Component | Codes |
|---|---|
| Records | `entity.read` `entity.create` `entity.edit` `entity.delete` (today's `entity.write` = create + edit) |
| Schema (attributes, domains, templates, lists, relationship types) | `schema.read` `schema.edit` `schema.publish` |
| Matching and precedence | `precedence.edit` `match.edit` `source.edit` `calc.edit` |
| Compliance | `compliance.read` `compliance.edit` `compliance.publish` `compliance.override` |
| Data quality | `dq.read` `dq.edit` `dq.resolve` |
| Views | `view.create` `view.share` `view.manage` (edit or delete others' shared views) |
| Dashboards and surfaces | `dashboard.edit` `dashboard.publish` `surface.edit` `surface.publish` `narrative.edit` |
| Workflows | `workflow.manage` `workflow.run` `workflow.review` (unchanged) |
| Operations | `job.manage` `feed.manage` `load.promote` `agent.manage` `document.manage` `assistant.connections.manage` (unchanged) |
| Security | `user.manage` `role.manage` `entity_access.manage` `audit.read` |

Codes live in `tenancy.permissions` as data, with `component`, `action`, `description` and `implies` columns, so `entity.write` can imply `entity.create` and `entity.edit`. No code anywhere branches on a role name (docs/GUARDRAILS.md).

### 4.2 Scope

A grant can be narrowed by **client** (as today), by **domain** (a role grants `entity.edit` on `DEAL` only), and by **record** (the existing `entity_grants`). Owned objects (views, dashboards, home layouts, chat lessons) add an **owner** rule. The owner can always edit their own private object. Shared objects need `view.manage` (or the matching `*.manage`) to change someone else's.

### 4.3 Default roles

| Role | Adds |
|---|---|
| Viewer | `*.read`, `view.create` (private views only) |
| Analyst | Viewer + `view.share`, `dashboard.edit`, `workflow.run` |
| Data Steward | Analyst + `entity.create/edit`, `dq.resolve`, `feed.manage`, `load.promote` |
| Compliance Officer (new) | Analyst + `compliance.edit/publish/override`, `dq.edit` |
| Config Admin (new) | `schema.*`, `surface.*`, `dashboard.publish`, `precedence/match/source/calc.edit` |
| Client Admin | all client permissions, `user.manage`, `role.manage`, `audit.read` |
| Platform staff | unchanged, MFA-gated support mode |

The roles are seed data, and clients can clone and adjust them.

### 4.4 Delegation rule

A person can grant only permissions they hold themselves, at a scope no wider than their own. A trigger on `role_permissions`, `user_roles` and `entity_grants` enforces this. It fixes F3 and lets a client hand role admin to someone other than the Client Admin.

## 5. Enforcement architecture

Guardrails apply: **one interpreter per concept**.

1. **One decision function.** `tenancy.can(p_client uuid, p_permission text, p_domain text default null, p_owner uuid default null) returns boolean` resolves implications, domain scope, ownership and support mode. `tenancy.require(...)` raises `42501` with a readable message. `has_permission`, `can_write_schema_row`, `ops.can_*`, `docs.can_manage` and the rest become thin calls to it, and their signatures stay the same.
2. **Policies call it.** Every INSERT, UPDATE and DELETE policy calls `tenancy.can` (or `has_entity_access`, which calls it). No write policy may rest on `is_tenant_admin()` or membership alone.
3. **Definer functions call it.** Each SECURITY DEFINER function granted to `authenticated` calls `tenancy.require`/`can`, or an `ops.can_*` wrapper, before it writes, or it appears on a reviewed allowlist (for example the token-checked portal functions).
4. **One capability read for the UI.** GraphQL `myCapabilities(clientId)` returns the resolved codes with their scopes. Web `useCan('compliance.edit', { domain })` and a `<Can>` wrapper hide or disable controls. Middleware reads the same function and replaces the hand-kept `PLATFORM_ADMIN_PREFIXES` with a route-to-permission map. The database stays the authority, and the UI only mirrors it.
5. **Workflows run with no more than the starter's rights** (F4). A step's effective rights are what both the service account and the starter hold. `workflow_queue_advance` stamps the starter, and `tenancy.can` and `has_entity_access` honour `ops.acting_for` when it is set. Scheduled and trigger runs use the trigger's saver, as they already do.
6. **Narrow the service role** (F7). Revoke `service_role` DML on `entity_instances.master_entities`, `golden_master.*` and `compliance.*`, keeping only the tables the worker and loaders really use. Then correct docs/WORKFLOWS.md.
7. **Audit config changes** (F11). Attach `tenancy.audit_change` to the compliance, DQ, schema, surface, view, workflow-definition and permission tables. Add `audit.read`.

## 6. Phases

Each phase is a migration (or a few) plus seed rows, and ships on its own.

| Phase | Scope | Fixes | Checks added |
|---|---|---|---|
| 0. Quick hardening | Revoke `create_tenant_admin` from `authenticated`. Owner rule on `entity_views` and `chat_lessons`. MFA-aware staff check in middleware. Add the missing admin prefixes. Separate held-action secret. | F1 (interim), F2, F9, F10, F12 | Rolled-back tests as Viewer: cannot edit another person's view or lesson |
| 1. Catalogue and `tenancy.can` | `permissions` gets component, action and implies columns. Seed new codes and aliases. `tenancy.can`/`require`. Re-point existing helpers. Delegation trigger. | F3 | `guard:db`: every definer function granted to `authenticated` that writes calls a `can`/`require` helper or is allowlisted. `test:db`: a role.manage holder cannot grant beyond their own rights |
| 2. Config rights | Rewrite write policies for schema, compliance, DQ, precedence/match/source/calc, dashboards, narratives, experiences and surfaces to `tenancy.can`. Add a draft/publish split for compliance and surfaces. New roles seeded. | F5, F6 | `guard:db`: no write policy is `is_tenant_admin()`-only or membership-only (allowlist for platform catalog rows with `client_id IS NULL`) |
| 3. Views and owned objects | `entity_views.visibility` (private, client), `view.share`/`view.manage`. The same owner rule for dashboards and home layouts. | F1 | `test:db` view matrix |
| 4. UI capability layer | `myCapabilities`, `useCan`, `<Can>`. Gate the edit, new and delete controls on record pages, grids, views, surfaces, compliance, DQ and admin pages. Middleware route map. | F8 | Static guard: an admin page without a route-map entry fails. Per-surface acceptance includes the read-only user view |
| 5. Workflow acting-for | Starter-rights intersection for workflow steps. Update docs/WORKFLOWS.md. | F4 | `test:db`: a run started by a user without access to a restricted record cannot read it |
| 6. Service role and audit | Narrow `service_role` grants. Attach config audit triggers. Add an audit viewer in admin. | F7, F11 | `guard:db`: `service_role` grants on data tables match an allowlist |
| 7. Domain-scoped grants | `role_permissions.domain_code` (nullable). `tenancy.can` honours it. Admin UI to scope a role to domains. | per-domain create rights | `test:db` domain matrix |

Phases 0 and 1 are the prerequisites. Phases 2, 3 and 6 can run in parallel after phase 1. Phase 4 follows phase 2, because it needs the codes.

## 7. Decisions (settled 2026-11-26)

1. **Clients manage their own compliance and DQ rules.** A new Compliance Officer role edits and publishes its client's compliance and DQ rules. Platform staff keep the shared catalog rules (`client_id IS NULL`). Phase 2 builds this, and `compliance.manage` and `dq.manage` become aliases of the new codes.
2. **Views are private by default.** A new view belongs to its owner. Sharing it with the client needs `view.share`, and changing or deleting someone else's shared view needs `view.manage`. Phase 3 backfills existing views as shared to the client, so nothing disappears for anyone.
3. **A workflow run has no more rights than its starter.** Each step gets only what both the service account and the starter hold (phase 5). Scheduled and trigger runs use the trigger's saver, and their rights are checked at each step, not only at start.
4. **Domain-scoped grants come later (phase 7).** Phase 1's `tenancy.can` already takes a `p_domain` argument, which is ignored until phase 7. No call site needs to change when that phase lands.
