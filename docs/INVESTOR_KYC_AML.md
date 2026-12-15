# Investor KYC and AML (design)

Status: design, not built. Nothing here exists yet beyond the investor's one KYC Status field.

Today an investor carries one hand-edited field, KYC Status (`INVESTOR_KYC_STATUS`: Cleared, In review, Refresh due, Not started). Every check behind that word happens somewhere else: a screening provider's portal, an administrator's spreadsheet, a shared drive of passports, an email chain for the sign-off. This design brings each of those checks into the platform as records, so that one place shows who an investor is, who owns and controls it, what it was screened against and what was found, how risky it is, what evidence is on file and when it expires, who decided, and what is waiting on someone now.

## 1. Scope

| In | What it covers |
|---|---|
| Customer due diligence | One review of one investor at a time: onboarding, periodic refresh, a trigger event, a subscription into a new fund |
| Ownership and control | Every person and entity that owns, controls or acts for the investor, through as many layers as there are, and the effective ownership each reaches |
| Identity verification | Each party's identity, the evidence for it, and when that evidence expires |
| Screening | Sanctions, PEP, adverse media and watch lists, each run and each potential match, its disposition and who approved it, plus ongoing monitoring |
| Risk rating | A score worked out from factors held as data, the rating it gives, and any override with its reason |
| Enhanced due diligence | The extra requirements a high-risk or PEP investor must meet: source of wealth, source of funds, senior approval |
| Tax and eligibility | FATCA and CRS classification and self-certification, accredited investor and qualified purchaser status |
| Transaction monitoring | Alerts on capital activity and bank movements (third-party payments, changed bank details, high-risk jurisdictions, transfers of interest), and escalation to a suspicious activity report |

Out: the platform does not screen names itself. Screening providers (World-Check, Dow Jones, ComplyAdvantage, LexisNexis Bridger, or an administrator's own screening) send their results in through a feed, and the platform holds, reviews and reports on them.

## 2. What it reuses

No part of this is a second engine. Each concept is held or run by something the platform already has.

| Need | Reused | How |
|---|---|---|
| Cases, parties, requirements, screenings, hits, alerts | EAV records (`master_entities`, `entity_attribute_values`, `entity_relationships`) | New entity types with their own attributes and links. Every value is bi-temporal, sourced, and opens its sources on right-click |
| "What did we know on the day we accepted the subscription?" | Knowledge date | Comes free with the EAV ledger. The regulator's favourite question is a date picker |
| Passports, certificates of incorporation, W-8s, source-of-wealth letters | Documents (`docs`, [DOCUMENTS.md](DOCUMENTS.md)) | New document types. A document is linked to the requirement it evidences and to the party it is about |
| Collect, check, approve | Workflows ([WORKFLOWS.md](WORKFLOWS.md)) | Templates for each process. Ask for information sends the investor a portal link; an agent step reads the evidence and proposes; a Human review with Approvals needed gives four eyes; Apply writes the outcome |
| Maker and checker | `ops.workflow_review_blocker` | The starter cannot review, and a high-risk approval or a sanctions disposition needs two approvers. Same rules, same reasons on screen |
| Provider results | Feeds ([FEEDS.md](FEEDS.md)) and the import block | A screening connector maps the provider's file or API onto screening and hit records. A new result starts the review workflow by a feed trigger |
| Which requirements apply to whom, which investors need EDD | Populations (`public.population_filters`) matched by `compliance.entity_matches_condition_set` | A requirement rule names a population. No code decides who needs what |
| Expired evidence, commitments to uncleared investors, stale status | Data quality rules (`dq_rules`) | Rule rows in seed. Failures show on Data quality and start the refresh workflow by a DQ trigger |
| Refresh cycle | Workflow schedules | A daily run opens refresh cases for investors coming due |
| SAR confidentiality | Record grants (`entity_grants`) | Alert records that reach a SAR are granted only to the MLRO role (see section 7) |

## 3. Entity model

### 3.1 The records and how they link

```text
                              INVESTOR  (existing)
                                 │
        ┌────────────────────────┼──────────────────────────────┬──────────────────────┐
        │                        │                              │                      │
   KYC_CASE ◄─── KYC_REQUIREMENT │                        SCREENING_RESULT        AML_ALERT
   (one review)   (one item the  │                        (one run on one          (one flag on
        │          case must     │                         name)                    money movement)
        │          meet) ──► document                          │                      │
        │                        │                        SCREENING_HIT           CAPITAL_ACTIVITY /
        │                  KYC_PARTY_ROLE                 (one potential           BANK_TRANSACTION
        │                  (a party's role in this         match)                 (existing)
        │                   investor: owner 40%,
        │                   director, signatory)
        │                        │
        │                    KYC_PARTY ◄─────── SCREENING_RESULT (a party is screened too)
        │                  (a person or an entity;
        │                   one record however many
        │                   investors it is in)
        └─ optional: INVESTOR_COMMITMENT that triggered it, FUND whose AML programme it is under
```

A party's role is its own record, the way a commitment is its own record between an investor and a fund. One person who signs for two pension plans is one `KYC_PARTY` with two `KYC_PARTY_ROLE` records, screened once. A chain of ownership (the investor is owned by Holdco, Holdco by a trust, the trust by a person) is a role whose `KYCROLE_THROUGH` link names the intermediate party. Every role still links to the investor whose ownership it describes, so one read by investor finds the whole tree.

### 3.2 Entity types

All join the `FUNDS` group beside `INVESTOR`, with `INVESTOR` as parent.

| Code | Name | One record is |
|---|---|---|
| `KYC_CASE` | KYC Case | One due diligence review of one investor: why it was opened, its risk rating, what it required, the decision and who made it |
| `KYC_REQUIREMENT` | KYC Requirement | One item a case must meet, such as "certified passport of each beneficial owner", with its status, its evidence and when the evidence expires |
| `KYC_PARTY` | KYC Party | A natural person or legal entity that owns, controls or acts for an investor: identity, residence, PEP standing |
| `KYC_PARTY_ROLE` | KYC Party Role | One party's role in one investor: owner with a share, controller, director, trustee, settlor, authorised signatory, general partner |
| `SCREENING_RESULT` | Screening Result | One screening of one name (an investor or a party) by one provider at one time, against the lists it names |
| `SCREENING_HIT` | Screening Hit | One potential match a screening returned, and how it was disposed of |
| `AML_ALERT` | AML Alert | One flag raised on an investor's money movement or on a change to it, and what was decided |

### 3.3 Attributes

Attribute codes carry the type's prefix. "List" means a reference list in `metadata_register.reference_lists` (section 3.5). "Time-varying" values hold a `valid_from`, so a rating or a status has a history.

**INVESTOR** (added to the existing type)

| Code | Name | Type | Notes |
|---|---|---|---|
| `INVESTOR_KYC_STATUS` | KYC Status | List | Exists. Gains Rejected and On hold. Written by the decision of a case, no longer hand-edited (section 9) |
| `INVESTOR_RISK_RATING` | AML Risk Rating | List, time-varying | Low, Medium, High, Prohibited. Written by the case decision |
| `INVESTOR_KYC_APPROVED_ON` | KYC Approved On | Date | The date the last case was approved |
| `INVESTOR_KYC_NEXT_REVIEW` | Next KYC Review | Date | Approval date plus the refresh period for the rating (`kyc.policies`) |
| `INVESTOR_LEGAL_FORM` | Legal Form | List | Natural person, corporation, LLC, partnership, trust, foundation, pension plan, sovereign body, fund |
| `INVESTOR_REGISTRATION_NO` | Registration Number | String | Company or charity number |
| `INVESTOR_LEI` | LEI | String | |
| `INVESTOR_FATCA_CLASS` | FATCA Classification | List | US person, participating FFI, active NFFE, passive NFFE, exempt beneficial owner… |
| `INVESTOR_CRS_CLASS` | CRS Classification | List | Financial institution, active NFE, passive NFE, individual |
| `INVESTOR_GIIN` | GIIN | String | |
| `INVESTOR_ELIGIBILITY` | Investor Eligibility | List, multi-valued | Accredited investor, qualified purchaser, qualified client, professional investor |
| `INVESTOR_SOURCE_OF_WEALTH` | Source of Wealth | Long text | Required for EDD |
| `INVESTOR_ONGOING_MONITORING` | Ongoing Monitoring | Boolean | The investor's name is enrolled with the screening provider |

**FUND** (added to the existing type)

| Code | Name | Type | Notes |
|---|---|---|---|
| `FUND_KYC_PERFORMED_BY` | KYC Performed By | List: Manager, Administrator | Administrator means the fund's administrator runs KYC on its investors and reports the result; cases for that fund are Administrator report cases linked to it (4.6) |
| `FUND_SCREENING_PROVIDER` | Screening Provider | List: `SCREENING_PROVIDER` | The provider the manager's screening uses for this fund's investors, when it differs from the client's default in `kyc.policies` |

**KYC_CASE**

| Code | Name | Type | Notes |
|---|---|---|---|
| `KYCCASE_TYPE` | Case Type | List | Onboarding, Periodic refresh, Trigger event, New subscription, Administrator report |
| `KYCCASE_TRIGGER` | Trigger | List | Change of ownership, Screening match, Adverse media, Transfer of interest, Change of bank details, Regulator request, Other |
| `KYCCASE_STATUS` | Case Status | List, time-varying | Open, Awaiting investor, In review, Awaiting approval, Approved, Approved with conditions, Rejected, Withdrawn |
| `KYCCASE_DUE_LEVEL` | Due Diligence Level | List | Simplified, Standard, Enhanced |
| `KYCCASE_OPENED_ON` | Opened On | Date | |
| `KYCCASE_DUE_ON` | Due On | Date | Opened plus the policy's days for the case type |
| `KYCCASE_RISK_SCORE` | Risk Score | Decimal | Worked out by `kyc.assess_risk` when the case goes for approval, stored so the decision keeps the score it was made on |
| `KYCCASE_RISK_PROPOSED` | Proposed Rating | List | The rating the score gives |
| `KYCCASE_RISK_APPROVED` | Approved Rating | List | The rating the approvers set. Differs from proposed only with an override reason |
| `KYCCASE_OVERRIDE_REASON` | Override Reason | Long text | Required when the approved rating differs |
| `KYCCASE_SOURCE_OF_FUNDS` | Source of Funds | Long text | Where the money for this subscription comes from |
| `KYCCASE_DECISION_NOTE` | Decision Rationale | Long text | Required on any decision |
| `KYCCASE_CONDITIONS` | Conditions | Long text | For Approved with conditions: what must follow, by when |
| `KYCCASE_DECIDED_ON` | Decided On | Date | |
| `KYCCASE_DECIDED_BY` | Decided By | String | Approvers in order, from the workflow review |
| `KYCCASE_RUN_ID` | Workflow Run | String | The run that carries the case, so the case opens its run |

**KYC_REQUIREMENT**

| Code | Name | Type | Notes |
|---|---|---|---|
| `KYCREQ_TYPE` | Requirement | List | Certified ID, Proof of address, Certificate of incorporation, Register of members, Register of directors, Trust deed, Ownership chart, Authorised signatory list, W-9, W-8BEN, W-8BEN-E, CRS self-certification, Source of wealth, Source of funds, Accreditation letter, Senior management approval, Other |
| `KYCREQ_STATUS` | Status | List, time-varying | Outstanding, Received, Verified, Waived, Expired, Rejected |
| `KYCREQ_REQUESTED_ON` | Requested On | Date | |
| `KYCREQ_RECEIVED_ON` | Received On | Date | |
| `KYCREQ_VERIFIED_ON` | Verified On | Date | |
| `KYCREQ_VERIFIED_BY` | Verified By | String | |
| `KYCREQ_EXPIRES_ON` | Evidence Expires On | Date | The ID's expiry, or the received date plus the validity months of the rule (proof of address: 3) |
| `KYCREQ_WAIVER_REASON` | Waiver Reason | Long text | Required for Waived |
| `KYCREQ_RULE` | Required By | String | The requirement rule that added it, so "why is this asked for?" has an answer |

**KYC_PARTY**

Identity fields are restricted (section 7). They are masked for anyone without `kyc.pii.read`, on screen, in sources and to the assistant.

| Code | Name | Type | Restricted |
|---|---|---|---|
| `KYCPARTY_KIND` | Party Kind | List: Natural person, Legal entity | |
| `KYCPARTY_LEGAL_NAME` | Full Legal Name | String | |
| `KYCPARTY_OTHER_NAMES` | Other Names | String, multi-valued | |
| `KYCPARTY_BIRTH_DATE` | Date of Birth | Date | Yes |
| `KYCPARTY_NATIONALITY` | Nationality | List: COUNTRY, multi-valued | |
| `KYCPARTY_RESIDENCE` | Country of Residence | List: COUNTRY | |
| `KYCPARTY_INCORPORATED_IN` | Country of Incorporation | List: COUNTRY | |
| `KYCPARTY_ADDRESS` | Address | Long text | Yes |
| `KYCPARTY_ID_TYPE` | ID Type | List: Passport, National ID, Driving licence, Company registration | |
| `KYCPARTY_ID_NUMBER` | ID Number | String | Yes |
| `KYCPARTY_ID_EXPIRES_ON` | ID Expires On | Date | |
| `KYCPARTY_TAX_ID` | Tax ID | String | Yes |
| `KYCPARTY_PEP_CLASS` | PEP Class | List: Not a PEP, Domestic PEP, Foreign PEP, International organisation, Relative or close associate | |
| `KYCPARTY_PEP_POSITION` | PEP Position | String | |
| `KYCPARTY_BEARER_SHARES` | Bearer Shares or Nominees | Boolean | A risk factor |
| `KYCPARTY_VERIFIED` | Identity Verified | List: Not verified, Verified electronically, Verified by document, Verified by certified copy | |

**KYC_PARTY_ROLE**

| Code | Name | Type | Notes |
|---|---|---|---|
| `KYCROLE_TYPE` | Role | List | Owner, Controller, Director, Senior managing official, Trustee, Settlor, Protector, Beneficiary, General partner, Authorised signatory, Investment adviser |
| `KYCROLE_OWNERSHIP_PCT` | Direct Ownership | Percentage, time-varying | Share of the record directly above it: the investor, or the party named by `KYCROLE_THROUGH` |
| `KYCROLE_CONTROL_BASIS` | Control Basis | String | For a controller: voting rights, board appointment, contract |
| `KYCROLE_START` / `KYCROLE_END` | Since / Until | Date | An ended role keeps its history; it leaves the tree at its end date |

**SCREENING_RESULT**

| Code | Name | Type | Notes |
|---|---|---|---|
| `SCREEN_PROVIDER` | Provider | List | LSEG World-Check, ComplyAdvantage, Dow Jones Risk & Compliance, Fund administrator. Held as data; a new provider is a list value and a feed map |
| `SCREEN_PROVIDER_REF` | Provider Case Reference | String | Links back to the provider's own record |
| `SCREEN_LISTS` | Lists Screened | List, multi-valued | Sanctions, PEP, Adverse media, Enforcement, State-owned |
| `SCREEN_RUN_AT` | Screened At | Timestamp | |
| `SCREEN_KIND` | Screening Kind | List | Initial, Rescreen, Ongoing monitoring alert |
| `SCREEN_NAME_USED` | Name Screened | String | What was sent, so a later name change is visible |
| `SCREEN_HIT_COUNT` | Potential Matches | Integer | As the provider returned it |
| `SCREEN_OUTCOME` | Outcome | List | Clear, Potential match, Confirmed match. Worked out from its hits' dispositions, stored by the apply step |

**SCREENING_HIT**

| Code | Name | Type | Notes |
|---|---|---|---|
| `SCRHIT_MATCHED_NAME` | Matched Name | String | |
| `SCRHIT_LIST_TYPE` | List Type | List | Sanctions, PEP, Adverse media, Enforcement, State-owned |
| `SCRHIT_LIST_SOURCE` | List | String | OFAC SDN, EU consolidated, UK HMT, UN, a newspaper |
| `SCRHIT_SCORE` | Match Score | Percentage | The provider's |
| `SCRHIT_MATCHED_ON` | Matched On | String, multi-valued | Name, Date of birth, Nationality, Address… as the provider reports |
| `SCRHIT_DETAILS` | Hit Details | Long text | The provider's profile text and link |
| `SCRHIT_DISPOSITION` | Disposition | List, time-varying | Open, False positive, True match, Escalated |
| `SCRHIT_REASON` | Disposition Reason | Long text | Required for any disposition |
| `SCRHIT_DECIDED_BY` / `SCRHIT_DECIDED_ON` | Decided By / On | String / Date | From the workflow review |

**AML_ALERT**

| Code | Name | Type | Notes |
|---|---|---|---|
| `AMLALERT_TYPE` | Alert Type | List | Third-party payment, Payment to a different name, High-risk jurisdiction, Change of bank details, Transfer of interest, Early or unusual redemption, Structuring, Other |
| `AMLALERT_RAISED_ON` | Raised On | Date | |
| `AMLALERT_AMOUNT` | Amount | Currency | |
| `AMLALERT_DETAIL` | What Was Seen | Long text | Written by the rule that raised it |
| `AMLALERT_STATUS` | Status | List, time-varying | Open, Cleared, Escalated, Reported |
| `AMLALERT_REASON` | Reason | Long text | |
| `AMLALERT_SAR_FILED_ON` | SAR Filed On | Date | Restricted to `kyc.sar` |
| `AMLALERT_SAR_REF` | SAR Reference | String | Restricted to `kyc.sar` |

### 3.4 Relationship types

| Code | From → to | Cardinality | Required |
|---|---|---|---|
| `KYCCASE_INVESTOR` | KYC_CASE → INVESTOR | many to one | yes |
| `KYCCASE_COMMITMENT` | KYC_CASE → INVESTOR_COMMITMENT | many to one | no |
| `KYCCASE_FUND` | KYC_CASE → FUND | many to one | no. Set when the fund's KYC is run by its administrator (`FUND_KYC_PERFORMED_BY` is Administrator): the case then covers the investor in that fund only. Blank means the manager's own case, covering every fund the manager runs KYC for |
| `ACTIVITY_COMMITMENT` | CAPITAL_ACTIVITY → INVESTOR_COMMITMENT | many to one | no. New: a call or distribution allocated to one investor's commitment. Today activity is recorded per fund only, so this link is what lets the hold refuse one investor's share (3.8) |
| `BANK_TXN_INVESTOR` | BANK_TRANSACTION → INVESTOR | many to one | no. New: the investor a bank movement was paid by or to. Read by transaction monitoring (4.5) and refused while the investor is On hold (3.8) |
| `KYCREQ_CASE` | KYC_REQUIREMENT → KYC_CASE | many to one | yes |
| `KYCREQ_PARTY` | KYC_REQUIREMENT → KYC_PARTY | many to one | no. Set when the requirement is about one party |
| `KYCROLE_INVESTOR` | KYC_PARTY_ROLE → INVESTOR | many to one | yes |
| `KYCROLE_PARTY` | KYC_PARTY_ROLE → KYC_PARTY | many to one | yes. The party holding the role |
| `KYCROLE_THROUGH` | KYC_PARTY_ROLE → KYC_PARTY | many to one | no. The intermediate party the role is held through |
| `SCREEN_SUBJECT_INVESTOR` | SCREENING_RESULT → INVESTOR | many to one | one of the two subject links is required (`required_unless_attribute_code` on a `SCREEN_SUBJECT_IS_PARTY` flag) |
| `SCREEN_SUBJECT_PARTY` | SCREENING_RESULT → KYC_PARTY | many to one | as above |
| `SCREEN_CASE` | SCREENING_RESULT → KYC_CASE | many to one | no |
| `SCRHIT_RESULT` | SCREENING_HIT → SCREENING_RESULT | many to one | yes |
| `AMLALERT_INVESTOR` | AML_ALERT → INVESTOR | many to one | yes |
| `AMLALERT_ACTIVITY` | AML_ALERT → CAPITAL_ACTIVITY | many to one | no |
| `AMLALERT_BANK_TXN` | AML_ALERT → BANK_TRANSACTION | many to one | no |

The required links are checked by `packages/graphql/src/lib/required-parents.ts` on every write path and by `scripts/guard/required-parents.sql` on seeds, as for every other type.

### 3.5 Lists

New reference lists, with synonyms so imports and the assistant map providers' wording: `INVESTOR_RISK_RATING`, `INVESTOR_LEGAL_FORM`, `FATCA_CLASS`, `CRS_CLASS`, `INVESTOR_ELIGIBILITY`, `KYC_CASE_TYPE`, `KYC_CASE_TRIGGER`, `KYC_CASE_STATUS`, `KYC_DUE_LEVEL`, `KYC_REQUIREMENT_TYPE`, `KYC_REQUIREMENT_STATUS`, `KYC_PARTY_KIND`, `KYC_ID_TYPE`, `PEP_CLASS`, `KYC_VERIFICATION`, `KYC_ROLE_TYPE`, `SCREENING_PROVIDER`, `SCREENING_LIST_TYPE`, `SCREENING_KIND`, `SCREENING_OUTCOME`, `SCREENING_DISPOSITION`, `AML_ALERT_TYPE`, `AML_ALERT_STATUS`. `INVESTOR_KYC_STATUS` gains `REJECTED` (Rejected) and `ON_HOLD` (On hold: a confirmed match or an open sanctions hit stops calls and distributions).

### 3.6 Policy held as data

Four configuration tables in a new `kyc` schema. The migration creates them; each client's rows go in `supabase/seed`. No code names a client, a country, a requirement or a factor.

| Table | One row is | Columns |
|---|---|---|
| `kyc.policies` | A client's AML policy | `default_screening_provider`, `ubo_threshold_pct` (25), `high_risk_ubo_threshold_pct` (10), refresh months by rating (Low 36, Medium 24, High 12), approvals needed by rating (Low 1, Medium 1, High 2), approvals needed by hit list type (PEP 1, Adverse media 1, Sanctions 2, whatever the disposition), days to finish a case by type, rating bands by score (0–3 Low, 4–7 Medium, 8+ High) |
| `kyc.requirement_rules` | One requirement that applies to a population | `requirement_type_code`, `applies_to` (investor, or party with a role), `population_filter_id` (matched by `compliance.entity_matches_condition_set`), `from_due_level` (Standard, Enhanced), `validity_months`, `blocks_approval` |
| `kyc.risk_factors` | One factor in the risk score | `factor_code`, `label`, `reads` (an attribute code, or a named measure from section 3.7), `bands` (jsonb: value or range → points), `prohibits` (a value that makes the rating Prohibited whatever the score) |
| `kyc.country_risk` | One country's AML risk from a date | `country_code`, `rating` (Low, Medium, High, Prohibited), `basis` (FATF grey list, FATF black list, Basel AML Index, internal), `valid_from`, `valid_to` |

Example factor rows a client would seed: investor type (public pension 0, fund of funds 1, family office 2, individual 3, trust 3); domicile and every owner's residence through `kyc.country_risk` (Low 0, Medium 2, High 4, Prohibited prohibits); PEP among the parties (0 or 4); ownership layers (1 → 0, 2 → 1, 3 or more → 3); bearer shares or nominees (0 or 4); confirmed adverse media (0 or 3); confirmed sanctions match (prohibits).

`kyc.assess_risk(p_investor uuid, p_as_of date)` is the one interpreter. It reads the factors and returns each factor's value, points and source, the score, and the rating. The KYC tab, the register, the case's approval step and the assistant all call it. Nothing else scores risk.

### 3.7 Worked out when read

Like the capital structure, these are not stored. They are worked out in `packages/graphql/src/lib/kyc.ts`, a plain module with no React, so the surface and `read_surface` give the same answer.

| Figure | How |
|---|---|
| Effective ownership of a party | The product of direct ownership along each chain from the investor to the party, summed across chains. Ended roles are left out at the As Of date |
| Beneficial owner | A natural person whose effective ownership reaches the policy threshold (the high-risk threshold when the investor is High), or who holds a Controller role. When none reaches it, the Senior managing official is named instead, and the screen says so |
| Ownership layers | The longest chain from the investor to a natural person |
| Ownership identified | Direct ownership recorded at each level over 100%. Under 100% means owners are missing; the tree shows the gap as a row |
| Requirement coverage | Requirements Verified or Waived over those the rules apply. A requirement whose evidence expires before the As Of date counts as Expired |
| KYC standing | `kyc.investor_standing(p_investor, p_fund, p_as_of)`, in SQL because the hold (3.8) needs it on every write: the stored status, except Refresh due when the next review date has passed, and On hold when an open sanctions hit or a confirmed match exists. With a fund, it reads the administrator's case for that fund when there is one, else the manager's. With no fund, it is the worst standing across the funds the investor has a commitment in force in. `kycStanding()` in `kyc.ts` only calls it; the ribbon, the pipeline, the register and the data quality rules all read it |
| Open items | Count of open hits, open alerts, outstanding requirements and open cases, by investor |

### 3.8 The hold

An investor On hold has its money stopped (decision 5). The platform refuses, rather than flags, three writes while `kyc.investor_standing` is On hold at the write's valid date:

- a call or distribution allocated to one of the investor's commitments (an `ACTIVITY_COMMITMENT` link);
- a bank transaction linked as a payment to or from the investor;
- a new commitment for the investor.

Which links are refused is data: `relationship_types.refused_while_on_hold` is true on those link types, set in seed. One trigger on `entity_relationships` checks it, so the create API, imports, feeds, workflow steps and the assistant are all held to it with no code of their own. The refusal names the investor and the reason, so the person or the workflow step that tried it sees why.

The fund-level call or distribution itself is never refused, because the other investors are not on hold. The held investor's allocation stays unrecorded until a decision lifts the hold, and a data quality rule lists the gap on the fund. A value loaded before the hold began stays as it was; the data quality rule in 4.7 shows it for review.

Only a case decision (Approved, or a sanctions hit decided False positive by two people) lifts the hold. A Rejected decision keeps the investor On hold until the relationship is wound up.

## 4. Processes

Each is a workflow template in `packages/graphql/src/lib/workflow-templates.ts`. The rule holds throughout: **an agent proposes, a person approves, a fixed step applies.** A case's outcome is written only by an Apply step, so every status, rating and disposition has a run and an approver behind it in its sources.

### 4.1 Onboarding and new subscription: "Investor KYC review"

| Step | Kind | What it does |
|---|---|---|
| Open the case | Run a tool | Creates the `KYC_CASE`, links it to the investor (and the commitment, and the fund), sets due date and due diligence level from the policy |
| Add the requirements | Run a tool | Matches each `kyc.requirement_rules` row's population against the investor and each party and adds a `KYC_REQUIREMENT` for each, with `KYCREQ_RULE` saying which rule |
| Ask the investor | Ask for information, outside the firm, sign-in required | Portal link to the investor's contact: the ownership details and the outstanding documents. Because it asks for identity documents, the contact signs in with a one-time code sent to the step's address before the form opens (6). Uploads arrive as documents linked to their requirements |
| Read the evidence | Agent | Reads each document, proposes party records, roles and ownership shares, identity fields and requirement status. Flags a document that does not match the party it is for (name, date of birth, expired) |
| Confirm parties and evidence | Human review | One person confirms what the agent read |
| Screen | Call a connection | Sends the investor and every party to the screening provider (the fund's `FUND_SCREENING_PROVIDER`, else the client's default in `kyc.policies`) and enrols them in ongoing monitoring. A party already screened by the same provider in the refresh period is not sent again. Results come back by the feed (4.2) |
| Wait for screening | Condition | Waits until every screening result is in and no hit is Open |
| Assess risk | Run a tool | `kyc.assess_risk`; stores score and proposed rating on the case. Enhanced level adds the EDD requirements and loops back to Ask the investor |
| Approve | Human review | Approvals needed from `kyc.policies` for the proposed rating (two for High). The starter cannot approve. An override needs its reason |
| Apply | Apply approved changes | Writes the case decision, and on the investor: KYC Status, AML Risk Rating, Approved On, Next KYC Review |

### 4.2 Screening and disposition: "Screening alert review"

Started by a feed trigger when a screening result with potential matches arrives, whether from 4.1, a rescreen or ongoing monitoring.

| Step | Kind | What it does |
|---|---|---|
| Load | Feed and import block | The provider's result becomes a `SCREENING_RESULT` and its `SCREENING_HIT` records |
| Compare | Agent | For each hit, compares the list record with the party's own record (date of birth, nationality, residence, other names, the photo where one is on file) and proposes False positive, True match or Escalate, with the fields that agree and differ |
| Decide | Human review | The surface's Alerts tab and Review queue show this review in place (section 5). Approvals needed: one for PEP and adverse media, two for any sanctions hit, a false positive included (`kyc.policies`) |
| Apply | Apply | Writes each disposition, then the result's outcome. A True match on a sanctions list sets the investor On hold and opens a Trigger event case |

### 4.3 Periodic refresh: "KYC refresh"

Scheduled daily. A population of investors whose `kycStanding` is Refresh due, or whose next review is within the policy's notice days, splits into one run per investor that opens a Periodic refresh case and continues as 4.1, asking only for requirements that are expired or new.

### 4.4 Trigger events

A data quality rule or an import raises the trigger and starts 4.1 with case type Trigger event: a change to a party role's ownership, a new party, a confirmed adverse media hit, a transfer of interest, a change of the investor's bank details, a regulator's request (started by hand).

### 4.5 Transaction monitoring: "AML alert review"

Data quality rules over `CAPITAL_ACTIVITY` and `BANK_TRANSACTION` raise `AML_ALERT` records: a contribution from an account not in the investor's name, a distribution to a bank in a country other than the investor's or rated High, a bank detail change within N days of a distribution, a transfer of interest, a redemption request soon after a large contribution. The thresholds are rule data. The workflow asks an agent to gather the investor's activity and parties into a summary, and a person clears or escalates. Escalated alerts go to a review assigned to the MLRO role only, who decides whether to report; reporting records the SAR date and reference, which only `kyc.sar` can read.

### 4.6 Administrator-run KYC: "Administrator KYC report"

For a fund whose `FUND_KYC_PERFORMED_BY` is Administrator. Started by the file arriving (a feed or Load data), so the administrator's status is never typed in by hand (decision 3).

| Step | Kind | What it does |
|---|---|---|
| Load | Import block | The administrator's report becomes one Administrator report case per investor, linked to the fund, with its status, rating, approval date and next review, and its screening results and hits where the report gives them |
| Check | Agent | Compares each case with what the platform knows: a party or owner the administrator did not list, a hit the platform holds that the report does not mention, a rating lower than `kyc.assess_risk` gives, a review date past due |
| Accept | Human review | One approver accepts each case or queries it with the administrator. A difference the agent found must be answered before it can be accepted |
| Apply | Apply | Writes the case decision. The investor's standing in that fund is the administrator's; its overall standing is the worst across its funds |

### 4.7 Data quality rules (seed rows)

- Evidence expires within 30 days, or has expired.
- A commitment is in force for an investor whose standing is not Cleared.
- A capital call or distribution allocated to the investor is dated while it is On hold. New ones are refused (3.8); this finds those loaded before the hold began, or loaded with a valid date that a later decision put inside the hold.
- A fund-level call or distribution has no allocation for an investor that was On hold on its date.
- Ownership identified is under 100% on an approved investor.
- A beneficial owner has no screening in the last refresh period, or is not enrolled in monitoring.
- A party's identity is not verified on an approved investor.

## 5. Surface screens

### 5.1 Where each screen goes

Placed by "Where a new piece of content goes" in [NAVIGATION.md](NAVIGATION.md).

| Content | Step | Goes |
|---|---|---|
| Everything across investors waiting on a compliance decision | 2, a new question about all investors | A new tab at the surface's top level: **Review queue** |
| Every investor's KYC standing, for an audit or a regulator | 2 | A new top-level tab: **KYC register** |
| One investor's standing, risk and cases | 2, a new question about the investor | A new investor tab: **KYC**, with its cases as a tree level (step 3: cases are children) |
| Who owns and controls one investor | 2 | A new investor tab: **Parties**, with the ownership chain as a tree |
| What one investor's names and money have flagged | 2 | A new investor tab: **Alerts** |
| A hit's or an alert's details and decision | Detail for one row | A drawer beside the row, not a block below the table |
| KYC standing and risk rating in the ribbon | 1, the ribbon already answers "who is this investor" | Replaces the editable KYC field |

That gives the surface three top-level tabs and eight investor tabs, the most the navigation rules allow. A ninth investor tab would mean merging two.

```text
/s/investors                                 ?tab=investors (default) | review | register
  ├─ Investors        (the existing pipeline)
  ├─ Review queue     ?kind=hits|alerts|cases|refresh|evidence  ?item=<id> opens the drawer
  └─ KYC register     ?rating= ?standing=
/s/investors?investor=<id>                   ?tab=investments (default) | capital | lookthrough |
  │                                               statements | structure | kyc | parties | alerts
  ├─ … the five existing tabs
  ├─ KYC              ?case=<id> (default: the open case, else the latest)
  ├─ Parties          ?party=<id> (default: the investor itself)
  └─ Alerts           ?item=<id> opens the drawer
```

### 5.2 Ribbon

The KYC entry becomes three read-only values, each answering right-click:

```text
 KYC  Cleared · approved 14 Mar 2026     Risk  Medium (score 5)     Next review  14 Mar 2028
```

- KYC is `kycStanding()`, derived: its how lists the stored status, the case that set it, and any open sanctions hit or past review date that overrides it.
- Risk is `INVESTOR_RISK_RATING`, bound: its sources show the case and approvers that set it.
- Next review is bound; it turns amber within the policy's notice days and red when past.
- When the investor is On hold, a red banner under the ribbon says why and links to the hit or case: "On hold: an open sanctions match on Ivan Petrov (OFAC SDN). Calls and distributions are stopped until it is decided."

### 5.3 Review queue (top level)

**Purpose:** Everything across all investors waiting on a compliance decision: screening hits, AML alerts, cases in progress, refreshes coming due and evidence about to expire, soonest due first.

```text
┌ Review queue ────────────────────────────────────────────────────────────────────────────────────┐
│  Open hits  14        Sanctions  2        AML alerts  3       Cases  9 (2 overdue)               │
│  Refreshes due ≤60d  11                   Evidence expiring ≤30d  6       Investors on hold  1   │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ [All 43] [Screening hits 14] [AML alerts 3] [Cases 9] [Refreshes 11] [Evidence 6]   Mine ☐  🔍   │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Item               Investor            About            Detail                  Risk  Due    Who │
│ ● Sanctions hit    Northgate Family Tr  Ivan Petrov      OFAC SDN · 92% · agent:  High  today  You│
│                                                          true match? (DOB agrees)                │
│ ● PEP hit          Lakeshore Endowment  M. Okafor        Foreign PEP · 81% ·      Med   2 Dec  —  │
│                                                          agent: false positive                   │
│ ● Case overdue     Harbor Ridge Pension —                Onboarding · 7 of 9      Low   28 Nov Ops│
│                                                          requirements verified                   │
│ ● AML alert        Corvid Capital LP    Distribution     To account not in the    Med   5 Dec  —  │
│                                        $2.4M            investor's name                          │
│ ● Evidence expires Northgate Family Tr  A. Lindqvist     Passport expires 18 Dec  High  18 Dec —  │
│ …                                                                    (scrolls in its own frame)  │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
          Selecting a hit or an alert opens its drawer on the right (5.8); a case, refresh or
          evidence row opens the investor on its KYC tab with that case selected.
```

- `host.Grid`, grouped by kind or by investor (a toolbar choice). The chips are a filter bar, not tabs.
- "Who" is the review's assignee from the workflow; "Mine" leaves the items you can decide (the same rule as Tasks).
- The query asks for open items only, a page at a time. It does not fetch every hit and filter.
- Published data: the counts first, then up to 80 items, each with kind, investor, about, detail, risk, due, assignee, the agent's recommendation and whether you can decide it.
- howToRead: "Due is the review's due date, or the evidence's expiry, or the next review date. Risk is the investor's approved rating. The agent's recommendation is a proposal; nothing is decided until a person approves it. Sanctions hits need two approvers."

### 5.4 KYC register (top level)

**Purpose:** Every investor's KYC standing: rating, when it was last approved and is next due, ownership identified, beneficial owners verified and screened, open items, and tax and eligibility classifications.

```text
┌ KYC register ─────────────────────────────────────────────────────────────────────────────────────┐
│  Investors 18    Cleared 13   In review 2   Refresh due 2   On hold 1     High 3  Medium 6  Low 9 │
├───────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Investor            Standing     Risk  Approved    Next review  Owners id'd  UBOs  Screened  Open  FATCA        Eligibility │
│ Harbor Ridge Pens.  In review    Low   —           —            100%         0/0   ✓ 2 Nov    3    Exempt BO    QP          │
│ Northgate Fam. Tr.  On hold      High  3 Feb 2025  3 Feb 2026   85% ▲gap     3/3   ✓ 29 Nov   2    Passive NFFE AI          │
│ Lakeshore Endow.    Cleared      Med   14 Mar 2026 14 Mar 2028  100%         1/1   ✓ 30 Nov   1    Exempt BO    QP          │
│ …                                                                                                 │
└───────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- `host.Grid` with a filter under each header, so "High risk, refresh due" is two filters. Export goes through the grid's own export.
- Every cell is bound (attribute) or derived (`kycStanding`, coverage, UBO count, open items).
- Published data: the counts, then up to 120 investors with the columns above.

### 5.5 KYC tab (investor)

**Purpose:** Where the investor stands on due diligence: its rating and why, the open case's requirements and their evidence, and every past decision.

```text
┌ Cases ───────────────┐┌ Periodic refresh · opened 2 Nov 2026 · due 2 Dec 2026 ────────────────────────┐
│ ▸ Periodic refresh   ││  Status  Awaiting investor   Level  Enhanced   Requirements  7 of 11 verified │
│   open · due 2 Dec   ││  Score  10 → High (was Medium)   Approvals needed  2       Run  Open the run ↗ │
│   Trigger event      │├ Risk assessment ───────────────────────────────────────────────────────────────┤
│   approved Jun 2026  ││  Factor                  Value                        Points                  │
│   Onboarding         ││  Investor type           Trust                          3                     │
│   approved Feb 2025  ││  Domicile and residence  Jersey (Low); one owner in     4                     │
│                      ││                          a High country                                       │
│                      ││  PEP among parties       None confirmed                 0                     │
│                      ││  Ownership layers        3                              3   ← new since Jun   │
│                      ││  Adverse media           None                           0                     │
│                      ││  Rating bands  0–3 Low · 4–7 Medium · 8+ High              Score 10 → High    │
│                      │├ Requirements ──────────────────────────────────────────────────────────────────┤
│                      ││  Requirement              For             Status     Evidence      Expires    │
│                      ││  Certified ID             A. Lindqvist    Verified   passport.pdf  18 Dec ▲   │
│                      ││  Certified ID             Holm Holdings   Outstanding  —  requested 2 Nov     │
│                      ││  Source of wealth         Investor        Received   sow.pdf       —          │
│                      ││  W-8BEN-E                 Investor        Verified   w8.pdf        31 Dec 2029│
│                      ││  …                       + Add a requirement (with a reason)                  │
│                      │├ Decision ──────────────────────────────────────────────────────────────────────┤
│                      ││  Not decided. Approvers: Compliance officer, then Head of compliance.         │
│                      ││  (A decided case shows rating, rationale, conditions, approvers and dates.)   │
└──────────────────────┘└───────────────────────────────────────────────────────────────────────────────┘
```

- The tree lists the investor's cases, open first, then by date. The selected case is `?case=`. Four headed sections: summary, Risk assessment, Requirements, Decision.
- A requirement's Evidence opens the document; "Verify" and "Waive" (with reason) are actions for `kyc.manage`, written as manual entries the way the ribbon writes today. Outstanding with no request is one quiet line with "Request from investor", which starts the case's Ask for information step again.
- Each factor's points are derived; its how shows the band it fell in and the values it read, each opening its sources. The score's how lists the factors.
- Published data per case: type, status, level, dates, score, proposed and approved rating, factors with value and points, requirements with party, status and expiry (no file names), decision and approvers. The other cases as one line each.
- howToRead: "Points come from the client's risk factors; the rating is the band the score falls in. Approved rating can differ from proposed only with an override reason. A requirement whose evidence expires before the As Of date counts as Expired."

### 5.6 Parties tab (investor)

**Purpose:** Who owns, controls and acts for the investor, through every layer: each party's effective ownership, role, identity verification and screening.

```text
┌ Ownership and control ─────────────┐┌ Anna Lindqvist · Natural person ────────────────────────────────┐
│ 🔍                                  ││  Effective ownership  32.0%   Beneficial owner  Yes (≥ 10%,      │
│ Northgate Family Trust   ID'd 85%  ││  High-risk threshold)   Identity  Verified by certified copy     │
│ ├ Holm Holdings Ltd   60%  Owner   ││  Screening  Clear · 29 Nov · monitored     PEP  Not a PEP        │
│ │ ├ Anna Lindqvist  ★ 32.0%  ✓ ●   │├ Identity ───────────────────────────────────────────────────────┤
│ │ └ Erik Lindqvist  ★ 28.0%  ✓ ●   ││  Full legal name   Anna Maria Lindqvist   Nationality  Sweden   │
│ │                                  ││  Date of birth     ••••-••-14  (needs PII access)               │
│ ├ Ivan Petrov       ★ 25.0%  ✓ ▲   ││  Residence         Monaco      ID  Passport ••••4471, exp 18 Dec │
│ ├ (owners not identified) 15.0%    │├ Roles in this investor ─────────────────────────────────────────┤
│ Control                            ││  Owner of Holm Holdings Ltd   53.3% direct  since 2019          │
│ ├ Jersey Trustees Ltd   Trustee    ││  Settlor of Northgate Family Trust          since 2019          │
│ ├ Anna Lindqvist        Settlor    ││  Also a party to: Lindqvist Foundation (opens that investor)    │
│ Signatories                        │├ Evidence and screening ─────────────────────────────────────────┤
│ ├ P. Moreau   Authorised signatory ││  Certified ID      Verified 4 Nov 2026   expires 18 Dec 2026 ▲  │
│                                    ││  Proof of address  Verified 4 Nov 2026   expires 4 Feb 2027     │
│ ★ beneficial owner  ✓ verified     ││  Screenings  29 Nov Clear · 2 Nov 1 hit, false positive         │
│ ● screened clear  ▲ open hit       ││                                                                 │
└────────────────────────────────────┘└─────────────────────────────────────────────────────────────────┘
```

- The tree is the ownership chain, then Control, then Signatories, sticky and searchable. Gaps where direct ownership at a level is under 100% show as an "(owners not identified)" row, so a missing owner is visible, not silent. `?party=`.
- Effective ownership is derived; its how is the chain: "60% of Northgate × 53.3% of Holm = 32.0%".
- Restricted fields show masked to anyone without `kyc.pii.read`; right-click on a masked value says why rather than opening the value.
- Add a party, add a role and set ownership are for `kyc.manage`. A change to ownership on an approved investor raises the Trigger event case (4.4).
- Published data: ownership identified, beneficial owners, layers, and each party with kind, roles, direct and effective ownership, verification, PEP class and latest screening outcome. Never dates of birth, ID numbers, addresses or tax ids.
- howToRead: "Effective ownership multiplies direct shares down each chain and adds the chains. A beneficial owner is a natural person at or over the threshold shown, or anyone with a Controller role. Ownership identified under 100% means some owners are not recorded."

### 5.7 Alerts tab (investor)

**Purpose:** What the investor's and its parties' names and its money have flagged, and how each flag was decided.

```text
┌ Alerts ──────────────────────────────────────────────────────────────────────────────────────────┐
│  Open  2      Screenings 9 (last 29 Nov)     Monitored  6 of 6 names      AML alerts  1 open      │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ [Open 2] [All 14]    [Screening] [Transactions]                                                  │
├──────────────────────────────────────────────────────────────────────────────────────────────────┤
│ Raised    About            Kind        List / type        Score  Agent says        Disposition   │
│ 29 Nov    Ivan Petrov      Sanctions   OFAC SDN           92%    True match?       Open · 0 of 2 │
│ 27 Nov    Distribution     AML         Bank not in        —      Clear: trustee    Open          │
│           $2.4M                        investor's name           account on file                 │
│ 2 Nov     Anna Lindqvist   PEP         Dow Jones PEP      71%    False positive    False positive│
│                                                                                   · 2 approvers │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- `host.Grid`; the chips are filters. Selecting a row opens the drawer (5.8).
- Published data: the counts, then open items first, up to 60, each with kind, subject, list, score, agent recommendation, disposition and approvers so far. No SAR fields.

### 5.8 Hit drawer (Review queue and Alerts)

```text
┌ Sanctions hit · OFAC SDN · score 92% ──────────────────────────────── ✕ ┐
│              Our record                   List record                    │
│ Name         Ivan Sergeyevich Petrov      PETROV, Ivan Sergeevich   ≈    │
│ Born         ••••-03-11                   1961-03-11                 =   │
│ Nationality  Russia                       Russia                     =   │
│ Residence    Cyprus                       Russia                     ≠   │
│ Other names  —                            Ivan Petroff              —    │
│ Programme                                 UKRAINE-EO13661                │
│                                                                          │
│ Agent proposes  True match. Name, date of birth and nationality agree.   │
│ ▸ What it checked (3)                                                    │
│                                                                          │
│ Disposition  ( ) False positive  (•) True match  ( ) Escalate            │
│ Reason       [ required ……………………………………………………………………… ]                 │
│ Approvals    0 of 2. You can approve.                                    │
│ [ Approve ]  [ Reject the proposal ]          Open the run ↗             │
│                                                                          │
│ A true match puts the investor On hold and opens a trigger-event case.   │
└──────────────────────────────────────────────────────────────────────────┘
```

- The decision buttons call the workflow review's own mutation, so the maker-checker rules, due dates, reassignment and history are the workflow's, and the reason a person cannot decide ("You started this run…") is the one `ops.workflow_review_blocker` gives.
- Each of "Our record" is bound to the party's attribute; each list value is bound to the hit's details.

### 5.9 Standards each screen meets

- Every value answers right-click: attributes through `host.inspectAttribute` with `data-attr`, worked-out figures (standing, coverage, effective ownership, points, score, counts) through `host.inspectDerived` with their records.
- Lists are `host.Grid`, scrolling in their own frame with a sticky header. Names wrap.
- Every tab is published, open or not, from `lib/publish.ts`, built from the same variables the tab draws; an unloaded tab publishes `data: null`. The publish builder stays a plain function so the investor surface can be registered with `registerReadableSurface` and the assistant can answer "which investors have open sanctions hits?" off the page.
- One stylesheet: the new classes join the existing `x-` block in `styles.ts`.
- Each tab fetches only its rows: the queue asks for open items, the Parties tab follows `KYCROLE_INVESTOR` then `KYCROLE_PARTY` a level at a time, the Alerts tab asks for the investor's and its parties' results.
- Acceptance: `surfaces/investors/acceptance.js` on all eleven tabs at 1440x900 and 1920x1080.

## 6. GraphQL and modules

| Piece | Where |
|---|---|
| Ownership, standing, coverage, open items | `packages/graphql/src/lib/kyc.ts` (pure, with tests) |
| Risk score | `kyc.assess_risk` (SQL), read through `kycRisk(investorId)` |
| Queries | `kycQueue(kind, mine, first, after)`, `kycRegister`, `investorKyc(investorId)` (cases, requirements, risk), `investorParties(investorId)`, `investorAlerts(investorId, open)` in `typeDefs.ts` (hand-edited) |
| Mutations | `verifyKycRequirement`, `waiveKycRequirement`, `upsertKycParty`, `setKycPartyRole`, `requestKycEvidence` (restarts the form). Dispositions and case decisions go through the existing workflow review mutations |
| Restricted values | A column `attribute_register.is_restricted` and a permission per restriction (`kyc.pii.read`, `kyc.sar`), enforced in the shared value readers so the grid, sources panel, export and assistant all mask the same way. This is a platform change and ships as its own PR first |
| Screening connectors | `packages/mcp-server/src/feeds/`: World-Check One, ComplyAdvantage and Dow Jones Risk & Compliance by their APIs, each with a feed map, and the providers' ongoing-monitoring alerts as feed events. An administrator's KYC report is a file through the import block onto an Administrator report case and its screening results |
| The hold | A column `relationship_types.refused_while_on_hold`, set on `ACTIVITY_COMMITMENT`, `BANK_TXN_INVESTOR` and `COMMITMENT_INVESTOR` in seed, and one trigger on `entity_relationships` that refuses such a link while `kyc.investor_standing` is On hold at the link's valid date (3.8). The refusal reads "Northgate Family Trust is on hold: an open sanctions match. Calls and distributions are refused until it is decided." |
| Portal sign-in | A "Sign-in required" setting on Ask for information: the portal sends a one-time code to the step's address and opens the form only after it. A workflows platform change, its own PR, with `scripts/db-tests` cases |
| Perf cases | `kycQueue`, `investorParties` and `kyc.assess_risk` get cases in `scripts/perf/cases.ts` |

## 7. Permissions and privacy

| Permission | Lets a person | Default holders |
|---|---|---|
| `kyc.read` | See the new tabs and the register | Compliance, Investor relations, Operations |
| `kyc.manage` | Add parties and roles, verify and waive evidence, start a case | Compliance, Operations |
| `kyc.approve` | Be named as an approver on cases and dispositions (the workflow's Who reviews names roles holding it) | Compliance officer, Head of compliance |
| `kyc.pii.read` | See restricted identity fields unmasked | Compliance only (decision 4). Investor relations and Operations see them masked |
| `kyc.sar` | See SAR fields and escalated alerts | MLRO only |

- The surface shows the three KYC investor tabs and the two new top-level tabs only when `host.permissions` includes `kyc.read`; the manifest's `requiredPermissions` stays as it is, so a person without it sees the surface as today. Row-level security is still what keeps the data from them.
- The assistant receives no restricted field and nothing about SARs, whatever the reader's permissions. Which restricted values the assistant may read is data: `tenancy.permissions.assistant_may_read` is true only on `kyc.read`, so for a person who holds it the assistant reads standing, cases, parties and hits, and never identity fields (`kyc.pii.read`) or SAR fields (`kyc.sar`). "Tipping off" is a criminal offence in most regimes; no screen or published tab says an investor has been reported.
- Retention: a case and its evidence are kept for the policy's years after the investor's last commitment ends (a `kyc.policies` column); nothing is deleted by the platform.

## 8. Guide

The manifest's `guide` gains these tasks, with the controls as the screens will label them, and these terms:

- "Review a screening hit": open Review queue, choose Screening hits, select the hit, compare Our record with List record, choose a Disposition, write the Reason, Approve.
- "See who owns an investor": open the investor, open Parties, select a party in Ownership and control.
- "Find out why an investor is High risk": open the investor, open KYC, read Risk assessment; right-click a factor's points.
- "Record a document as evidence": open KYC, find the requirement, Verify (or Request from investor).
- "List investors due for refresh": open KYC register, filter Next review.
- Terms: Beneficial owner, Effective ownership, PEP, False positive, True match, On hold, Enhanced due diligence, Refresh due.

## 9. Left out or changed

- **Changed:** the ribbon's KYC field is no longer editable by hand, for any client (decision 3). The status is written by a case decision and read through `kyc.investor_standing`. The investor sample seed's hand-set statuses become Administrator report cases so their history keeps a source.
- **Changed:** calls and distributions can be recorded per investor (`ACTIVITY_COMMITMENT`), which they cannot today. The fund-level activity record is unchanged and is never refused; only an on-hold investor's allocation is.
- **Changed:** `INVESTOR_KYC_STATUS` gains Rejected and On hold.
- **Left out:** screening names ourselves; identity verification by selfie or liveness (a provider's result can be stored as evidence); e-signature of subscription documents; filing a SAR with a regulator (the platform records that it was filed).
- **Depends on:** restricted attributes (section 6) before any PII is loaded; portal sign-in (section 6) before the onboarding workflow asks for identity documents; domain-scoped grants (SECURITY_REVAMP phase 7) would let `kyc.manage` be limited to the KYC types, and until then `kyc.manage` holders also need `entity.write`.

## 10. Decisions (settled 2026-11-30)

| # | Question | Decision | Where it lands |
|---|---|---|---|
| 1 | Who screens | All four: LSEG World-Check, ComplyAdvantage and Dow Jones Risk & Compliance, plus fund administrators for the funds whose KYC they run | Three provider connectors and an administrator file map (6). `FUND_KYC_PERFORMED_BY` on the fund decides whether a case runs per investor or per investor and fund (3.3, 3.4, 4.6) |
| 2 | Approvals | One approver for Low and Medium cases and for PEP and adverse media hits. Two for High-risk cases and for every sanctions hit, false positives included | `kyc.policies` seed rows (3.6), steps 4.1 and 4.2 |
| 3 | Hand-edited KYC status | No, for any client. Status is written only by a case decision. An administrator's result comes in as an Administrator report case that one person approves | 3.3, 4.6, 9 |
| 4 | Restricted identity data | Held in the hosted database, masked for anyone without `kyc.pii.read`, which only Compliance holds. Investor relations and Operations see masked values | 6, 7 |
| 5 | On hold | Refused. While an investor is On hold the platform refuses to record a call or distribution allocated to it, a payment to or from it, or a new commitment, on every write path, until a decision lifts the hold | 3.8, 6 |
| 6 | Portal | Identity documents need the investor's contact to sign in with a one-time email code. Other forms keep the private link | 4.1, 6 |

## 11. Build order

1. Platform PRs: restricted attributes and the `kyc.*` permissions; portal sign-in for Ask for information.
2. Migration: entity types, attributes, lists, relationships, document types, the `kyc` schema and `kyc.assess_risk`. Seed: one client's policy, requirement rules, risk factors, country risk, and sample cases, parties and screenings on the investor sample (with past `system_from`).
3. `kyc.ts`, the queries, and the Parties and KYC tabs, with the ribbon change.
4. The screening feed map, the Screening alert review workflow, the Alerts tab, the drawer and the Review queue.
5. The onboarding, refresh, administrator report and AML alert workflows, the hold trigger with `ACTIVITY_COMMITMENT`, data quality rules and the KYC register.
6. Register the investor surface as readable; guide; acceptance on every tab; `npm run guard`, `npm run perf -- --pending`.
