# Guided onboarding: New security, New deal, New fund, New investor

The New records page (`/onboarding`) sets up a record together with the records it links to, in one pass, with a check before anything is written. The + New security, + New deal, + New fund and + New investor buttons on those lists open it; Blank form still opens the plain create form. New loan in Accounting, Workflows uses the same pieces for its borrower and its facility's fields.

## Required fields and More fields

What a record must carry is the catalog's, not the code's:

- **Required (\*)**: the fields the record's template marks required (`template_attribute_assignments.is_required`), plus the few a flow cannot do without (`needs` in `flows.ts`, such as a commitment's amount and date). A required yes/no left blank is saved as No.
- **Up front**: the required fields, then a short list of key fields per flow (`essentials`). A code the template lacks is skipped.
- **More fields**: the rest of the template, grouped by its sections. Worked-out (`is_derived`), read-only (`is_editable = false`) and hidden fields are left out.

The template is the client's own for the type when it has one, else the type's standard template (`<TYPE>_STANDARD`), else the one with the most fields; a record may choose another. So a client that needs a different required set gets its own template: data, not code.

On hosted, template Required flags were copied from the data quality program's completeness list (migration `20261117060000`). `supabase/seed/onboarding_required_fields.sql` unticks the ones a record cannot have on its first day (a fund's NAV, NAV date and NAV currency; an issuer's LEI, Country and Sector). The attribute's own required flag, which the completeness checks read, is left alone.

## Related records: on file or new

Each flow is a tree of records (`packages/graphql/src/lib/onboarding/flows.ts`):

| Flow | Root | Related (on file or new) | Rows (new) |
|---|---|---|---|
| Security | Security | Issuer | |
| Deal | Deal | Company (issuer), Sponsor (optional), Lead fund (optional) | Tranches, each with its Tranche security (on file or new; a new one is issued by the deal's company) |
| Fund | Fund | Parent fund (optional) | Credit facilities; Commitments, each with its Investor (on file or new); Books |
| Investor | Investor | | Commitments, each with its Fund (on file or new) |

A link is written when either end is new; a record picked on file is linked to, not changed. `whenNew` limits a link to a new record (a tranche security picked on file keeps its own issuer). Every new record must also have the links its type requires (relationship types marked required, `required-parents.ts`). The capital structure is not set up in New deal: it is worked out from the borrower's statement periods.

## Check and Create

`onboardingPreview` plans the input (`plan.ts`, pure): each record new or on file, its code (given, or made from the type and name and numbered past codes on file), its values, the links, the fund's books, what blocks and what to note. `createOnboarding` plans it again and writes only when nothing blocks: the records, every value in one `golden_master.write_values` call (Manual source, from Values hold from), the links, then the fund's books through `accounting_set_coverage`. If a step fails, the records made are deleted, or switched off for someone who may not delete.

## What the assistant reads

Each tab publishes its records (how each is filled in, its template, required and up-front fields, how many More fields, the links its type must have) and its last Check, from `onboardingTabs` in `tabs.ts`. `read_surface` reads the same builder as `ONBOARDING` (New records), for a record that could be picked in a flow.

## Not built yet

Per-client flow shapes (adding, hiding or reordering steps for one client, such as a targets step for Harbor Lite) and a per-template "show up front" flag. Today a client varies the fields through its templates only.
