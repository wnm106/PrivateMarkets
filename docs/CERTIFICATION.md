# Certification: a close date for knowledge

When someone certifies a process (a fund's NAV close, a deal's allocation), the page they certified must keep showing what they certified, however the data changes later. The platform does this with the bi-temporal ledger instead of copying data:

- The database records the exact instant of certification (`knowledge_at`) together with the As Of date the page was read at.
- From then on, the page reads at that As Of date and that knowledge instant. Later loads, corrections and restatements are kept in the ledger with a later `system_from`, so the certified page does not see them.
- The key figures the person saw are stored with the certification. Every later read is compared with them, so a change the ledger cannot hold back (see [Limits](#limits)) is shown instead of slipping through.

## The records

`golden_master.certification_processes` lists what can be certified. A new surface that certifies adds a row; no code lists processes.

| code | label | has_period | subject record |
|---|---|---|---|
| `FUND_CLOSE` | NAV close | yes | the `FUND_CLOSE` record |
| `DEAL_ALLOCATION` | Deal allocation | no | the deal |

`golden_master.certifications` holds one row for each certification: the process, the subject record, the period end (when the process has one), `as_of_date`, `knowledge_at`, `figures`, `fingerprint`, a note, who certified it and when, `version`, `supersedes_id` and `depends_on`. Access follows the subject record (`tenancy.has_entity_access`).

- `golden_master.certify(process, subject, as_of, period_end, figures, note, depends_on)` stamps `knowledge_at = now()`. A caller cannot choose the instant. It fails if a certification is already active for the same subject and period.
- `golden_master.revoke_certification(id, reason)` reopens. A reason is required. The row is kept, with who reopened it, when and why.
- `golden_master.certification_at(process, subject, period_end, knowledge)` returns the certification in force at a knowledge instant. A certification is in force from `certified_at` until it is revoked.
- Rows are append-only. A trigger refuses every change except a single revoke, and refuses deletes, including from the service role.

GraphQL: `certification(processCode, subjectEntityId, periodEnd)`, `certificationHistory(subjectEntityId, processCode)`, `certify(input)` and `revokeCertification(id, reason)`.

## Re-certifying

Financial closes roll forward: a correction to a prior month end arrives later, dated in that month. Re-certifying reads the same As Of date with later knowledge.

1. **Reopen, with a reason.** The certification is revoked and kept. The page stops showing what was certified. It now reads the reopened version's As Of date as known now, and the banner shows which figures differ from that version.
2. **Fix and re-certify.** The new certification replaces the reopened one: `version` is one higher and `supersedes_id` points to it. It keeps the reopened version's As Of date. The database refuses a different As Of date, because a re-certification rolls knowledge forward, not the As Of date.
3. **Every version stays.** The banner lists them, each with its As Of date, knowledge instant, who certified it, and when and why it was reopened.

**Prior periods.** A close compares with the prior period as certified: at the exact knowledge instant of the prior period's certification that was in force at the close's own knowledge. This has two effects:
- An open close picks up a re-certified prior period.
- A close that is already certified keeps comparing with the version it was certified against, because its pinned knowledge comes before the re-certification.

The close records that prior certification in `depends_on`. When the prior version is later reopened, the close's banner says so. The close stays as certified, and the change goes into the next open period as a prior-period adjustment, unless someone reopens the close to re-certify it.

## Rules and saved versions

Two controls sit around a certification. Both are a client's choice for each process, held as data, and both are off until the client sets them.

| Rule | What it does |
|---|---|
| A second person must certify | The person who saved the last change to what is being certified cannot certify it. The database refuses it (a trigger on `golden_master.certifications`), so no page or tool can get round it. |
| Certify before the next step | The step that follows needs a certification in force. The process's own code asks (`proceedRefusal` in `certification-store.ts`). For a deal's allocation the step is Confirm allocation, and any move of the deal to a stage that books it. |

Migration: `supabase/migrations/20270460100000_certification_rules.sql`. Test: `scripts/db-tests/certification-rules.ts`.

- `golden_master.certification_rules` holds the choice per client and process. It is append-only and the latest row stands. `golden_master.set_certification_rule(process, subject, second_person, required_to_proceed)` sets it for the subject record's client and needs `compliance.manage`. `golden_master.certification_rule(process, subject)` reads it, with who last changed the subject and whether the caller may set the rule.
- `golden_master.certification_changes` holds each saved change to what a process certifies: who, when, and the key figures as saved, in the same shape as a certification's figures. It is append-only. A process records one with `golden_master.note_certified_change(process, subject, figures)` each time its subject is saved. `commitAllocation` does, with `allocationFigures` (`packages/graphql/src/lib/allocation-figures.ts`), the builder the certification itself uses.
- A process that never records a change is not held to the second-person rule, since there is no last change to compare with. Nothing in the migration names a process or a client.
- The service role (the worker) is not held to the second-person rule: it certifies with no person, as a month-end close does.

GraphQL: `certificationRule(processCode, subjectEntityId)`, `certificationChanges(processCode, subjectEntityId)` and `setCertificationRule(...)`.

On a page: `useCertificationControl(subject)` and `<CertificationControlBar control versions proceedLabel />` (`apps/web/components/certification/CertificationControl.tsx`) show the rule in words, a Certification rules fold with the two choices, and a Saved versions fold listing every save with what it changed from the one before and the certification made on it. Disable the page's Certify button with `control.certifyHeld`, and call `control.refresh()` after a save, a certification or a reopen. The functions without React are in `packages/graphql/src/lib/certification-control.ts`, so a surface reader publishes the same control (`loadAllocationControl` in `apps/web/lib/deal-tabs/allocation.ts`).

Saved versions count saves; certification versions count certifications. Several saved versions can lie between two certifications, and a saved version that was certified says which certification was made on it.

Not built: a rule that differs by fund, strategy or size of deal (it is per client and process); more than two people, or approvals in a set order; naming a saved version; a rule for the reopen.

## Pinning a surface

Code: `apps/web/lib/certification.ts` and `apps/web/components/certification/CertificationScope.tsx`.

```tsx
const scope = useCertification({ processCode: 'MY_PROCESS', subjectEntityId, periodEnd });
const { asOfDate, knowledgeDate } = scope.dates;     // use these for every load
// ...load with knowledgeDate (a day, or an exact instant when pinned)

return (
  <SurfaceDatesProvider value={scope.dates}>
    <CertifiedBanner scope={scope} figures={myFigures(loaded)} />
    {/* tabs: read dates with useSurfaceDates(), not the global store */}
  </SurfaceDatesProvider>
);
```

1. **Read the certification before the first load.** Wait for `scope.ready`, so the page does not first draw at the wrong dates.
2. **Load at `scope.dates`.** When a certification is active, these are its `asOfDate` and `knowledgeAt`. Otherwise they are the user's dates. Pass the knowledge date to every query; the GraphQL `DateTime` arguments accept an exact instant.
3. **Tabs read `useSurfaceDates()`.** A tab component that reads the global store does not follow the pin.
4. **Build figures the same way at certification and on every later read.** Leave out status that certifying itself changes (certified flags, health, steps done), or the certified read will never match.
5. **Certify only the saved state, as known now.** `certifyBlockedBy(userKnowledge)` refuses to certify while the user is browsing at an earlier Knowledge date. Write any records the certification depends on (a certified flag) before calling `scope.certify(figures, { dependsOn })`, so the stamped instant already includes them. After a reopen, `scope.dates.asOfDate` is the reopened version's As Of date, and `scope.certify` leaves the As Of date to the database.
6. **Close edits while certified.** The server refuses writes to a certified subject (for example, `commitAllocation`), and the page disables them. Reopen with `<ReopenButton onReopen={(reason) => ...}>`, which asks for the reason, and revoke the certification first.
7. **Publish it to the assistant.** Add the certification (who, when, `asOfDate`, `knowledgeAt`, which view is showing) to the tab data. `useCertification` also sets `pinnedDates` in the store, so the assistant's tool calls read at the same instant ([SURFACE_TABS.md](SURFACE_TABS.md)).

The banner lets the person switch between **Certified** (pinned) and **Current data**. In the certified view, figures that differ from the stored ones mean the replay no longer matches. In the current view, they are what changed since.

## Where it is used

- **Fund reconciliation** (`surfaces/fund-rec/src/components/Workspace.tsx`, through `host.useCertification`, `host.CertifiedBanner` and `host.ReopenButton`). Certify NAV marks the close records, then certifies on the `FUND_CLOSE` record for the period. Reopen revokes, then clears the marks. A close certified before certifications existed shows a "Certified, but not pinned" notice and can be recorded; it is then pinned at the time it is recorded, not the original time.
- **Deal allocation** (`components/allocation/AllocationBoard.tsx`). Certify allocation is enabled once the saved book is on screen, unless the client asks for a second person and the viewer saved it last. The control bar under the banner shows the rule and the saved versions. The preview, the saved-book compliance score and every deal tab that reads dates follow the pin.

## Limits

The pin holds back everything stored in the dated ledger: attribute values and relationships. It cannot hold back:

- Records changed in place outside the ledger, such as a source's precedence rank, a fund marked inactive, or a reference list.
- Changes to calculation code, such as the allocation engine or the reconciliation rules.
- The Hypo run and an edited (what-if) compliance score, which always read as known now.

The stored figures are the backstop. If any of these changes what a certified page shows, the banner lists each figure that no longer matches what was certified.
