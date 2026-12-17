# Roles and rights

A person gets rights in a client by holding roles there. A role is a set of rights (permission codes),
and `tenancy.has_permission(client, code)` is the one check, used by row security and by every
function that writes. Rights add up across a person's roles. Shared roles (`client_id` NULL) are the
standard profiles every client gets; a client can add its own, whose codes may not reuse a shared code.

Migration: `supabase/migrations/20270210100000_role_profiles.sql`. Test: `scripts/db-tests/role-profiles.ts`.
Admin: Security > Members & Roles (invite with a profile) and Security > Role Profiles (what each role may do,
new client roles).

## Rights by area

Each right carries `area`, `label` and `sort_order` in `tenancy.permissions`.

| Area | Rights |
|---|---|
| Records | `entity.read`, `entity.write`, `entity.delete`, `entity_access.manage`, `responsibility.manage` |
| Data intake | `feed.manage`, `load.promote`, `job.manage` |
| Data quality | `dq.manage` |
| Portfolio compliance | `compliance.manage` (client rule editing: docs/COMPLIANCE_CLIENT_RULES.md; the certification rules: docs/CERTIFICATION.md) |
| KYC and AML | `kyc.read`, `kyc.manage`, `kyc.approve`, `kyc.pii.read`, `kyc.sar` |
| Accounting | `accounting.manage` (book, run, lock days, submit a month), `accounting.approve` (approve another person's booking or journal; return, close or reopen a month; approve, reject or turn on a cash match rule someone else proposed, docs/CASH_RULES.md) |
| Workflows and agents | `workflow.run`, `workflow.review`, `workflow.manage`, `agent.manage` |
| Reporting and documents | `document.manage`, `report.design` |
| Workspace setup | `surface.manage`, `assistant.connections.manage` |
| Administration | `user.manage`, `role.manage`, `support.manage`, `client.manage` (staff) |

Rights do not depend on dates: who may read a record may read it as of any As Of and Known date.

## Shared roles

`tenancy.roles.profile_kind` is PROFILE (a job), ADD_ON (stacked on a profile) or SERVICE (a service
account, never offered for a person).

| Role | Kind | Rights |
|---|---|---|
| Client Administrator | Profile | Everything except `kyc.approve`, `kyc.pii.read`, `kyc.sar`, `client.manage` |
| Configuration Admin | Profile | `entity.read`, `surface.manage`, `report.design`, `document.manage`, `workflow.manage`, `agent.manage`, `assistant.connections.manage` |
| Deal Team | Profile | `entity.read`, `entity.write`, `responsibility.manage`, `document.manage`, `workflow.run`, `kyc.read` |
| Credit Analyst | Profile | `entity.read`, `entity.write`, `document.manage`, `workflow.run` |
| Fund Accountant | Profile | `entity.read`, `entity.write`, `accounting.manage`, `load.promote`, `document.manage`, `workflow.run` |
| Controller | Profile | Fund Accountant plus `accounting.approve`, `workflow.review` |
| Compliance | Profile | `entity.read`, `compliance.manage`, `kyc.read`, `kyc.manage`, `kyc.approve`, `kyc.pii.read` |
| MLRO | Profile | `entity.read`, every `kyc.*` right including `kyc.sar` |
| Data Steward | Profile | `entity.read`, `entity.write`, `entity.delete`, `dq.manage`, `feed.manage`, `load.promote`, `job.manage`, `workflow.run`, `workflow.review` |
| Investor Relations | Profile | `entity.read`, `entity.write`, `kyc.read`, `kyc.manage`, `document.manage`, `workflow.run` |
| Analyst | Profile | `entity.read`, `kyc.read`, `workflow.run` |
| Auditor | Profile | `entity.read`, `kyc.read` |
| Viewer | Profile | `entity.read` (a new sign-in's role) |
| Workflow Approver | Add-on | `entity.read`, `workflow.review` |
| Workflow Service, Support Agent | Service | Unchanged |

Separation the database enforces: nobody approves their own booking or journal; only `kyc.sar` holders
see SAR details.

## Not built yet

From docs/SECURITY_REVAMP.md: domain-scoped grants (so Deal Team edits only deals and Credit Analyst only
issuers and financials), `compliance.manage` wired to client rule editing, private and shared views,
hiding edit controls per right, and limiting `role.manage` to rights the grantor holds.
