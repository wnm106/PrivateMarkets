# Matching a file's values to what is on file

When a file is loaded, each value that should be on a list (an asset class, an industry) or should name a record (a fund, an issuer, a position) is matched in one way, by one matcher: `packages/graphql/src/lib/entity-resolution/resolve.ts`.

## The order

Matching stops at the first step that finds something.

| Step | A list value | A record | Confidence |
|---|---|---|---|
| 1. Exact | Its code, label or a synonym, ignoring case | Its id, code, or name. Names ignore case, punctuation and legal suffixes ("Halyard Senior Credit Fund II, L.P." is "Halyard Senior Credit Fund II") | 100 |
| 2. Alias | — | Another name of the record (`entity_aliases`) | 100 |
| 3. Identifier | — | An identifier the file gives (LEI, CUSIP, ISIN, ...), or the value itself when it is one. The identifiers are the record type's `entity_identifier_definitions` | 100 |
| 4. Scored name | Suggested only | Scored by the match rules (Jaro-Winkler, Levenshtein, Jaccard), each rule's clauses weighted | 0 to 100 |

Two names whose series numbers differ never match: Fund I and Fund II, Fund 2 and Fund 3. Roman numerals count from II.

A record whose identifier conflicts with the file's is ruled out of step 4, however close its name.

## Confidence bands

Each match rule (`metadata_register.match_rules`) sets its bands, as data:

| Score | What happens |
|---|---|
| At or above the rule's **auto score** (`auto_score`, blank is 97), and at least 5 points ahead of the next record | Matched on its own. The load records how (`reference_match: fuzzy`, `reference_confidence`) and lists it under the load's `matched` |
| From the rule's **minimum score** (`min_score`) up to the auto score | Suggested. The load is held for a person |
| Below the minimum score | Not matched |

A rule scores names only for the record types it lists (`domain_codes`, "Scores names for" on the Entity resolution page). The stock rule `LEGAL_ENTITY` lists FUND, ISSUER and INVESTOR (`supabase/seed/001_seed_data.sql`). Securities and positions are left off: the tranches of one issuer have near-identical names.

**A list value is never matched on a score.** Short classification wording scores high against the wrong category, so the closest values are only suggested. In practice the clause thresholds already keep a lookalike out: "Asset-Based Loans" against "Asset-Backed Securities" scores below the minimum and is not offered.

## Where it is used

| Where | What is matched | On a suggestion |
|---|---|---|
| The file loader, list fields (`feeds/feed-loader.ts`) | A value off its list | The value is stored as typed, as before, and the reject carries `suggestions` |
| The file loader, reference fields (`feeds/references.ts`) | A value naming a record | Stored as typed, with `suggestions` |
| The file loader, the records a file creates (`feeds/entity-match.ts`) | A row against the stored records of its type | The load stops with a decision (`resolutions`, `via: fuzzy`), each candidate with its score: use one, create a new record, or skip |
| A filed report, its fund (`feeds/nav-report.ts`, `resolveFund`) | The entity name the report gives | The report is held, the close funds first among the choices |
| A filed report, its schedule (`matchSchedulePositions`) | Each investment's company against the fund's positions, their securities' and issuers' names and aliases, scored with the rules for ISSUER | Held. A row that is matched loads onto that position, keeping its code, name, security and issuer, so a report updates the positions it shows rather than adding them again |

A schedule row takes a position only when that position is the only one of the fund's to match it and no other row takes it. Tranches of one company, where the book holds two positions or the schedule two rows, load as new positions and say why.

## Accepting a suggestion

**Accept** under **Close matches** on a held report stores the file's wording where the next file finds it exactly:

- A list value: added as a synonym of that value (`addValueSynonyms`).
- A record (a fund, a position): added as an alias of it (`saveEntityAlias`).

The report is then read again. Nothing is loaded until the person loads it.

## Setting up

Apply `supabase/migrations/20261202110000_match_rule_auto_score.sql`, then run the match-rule block of `supabase/seed/001_seed_data.sql`. Until then no rule lists a record type, so loads match exactly, by alias and by identifier as before, and list values still get suggestions.

## Not built yet

- Scoring a security or position on its own terms (maturity, spread) as well as its name. Schedule rows are matched to positions through the company.
- Accepting a suggestion from Load data's own review screen. It is offered on a held report; in Load data the suggestion is in the reject's message.
