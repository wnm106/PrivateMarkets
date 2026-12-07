-- The deal record's Narrative tab, and the first narrative written on it. Safe to run again.
--
-- 1. The Narrative tab on the deal page (surface DEAL_PIPELINE, panel 'narrative', painted by
--    components/reporting/EntityNarratives.tsx). It lists every narrative designed for deals, shows
--    each one's latest report on the deal as a memo, and runs it again on demand or on a schedule.
--    The tab is entity-agnostic: any record page mounts it with the record's type.
--
-- 2. DEAL_CREDIT_UPDATE, "Deal credit update (IC)": the deal analyst's update to the Portfolio Manager
--    for an IC review, generalized from the Project Brightwater sample. Six sections, in the IC memo's
--    order: Bottom line, Company performance, Peer comparison, Industry update, Covenant details,
--    Perspective and recommendation. Each reads the deal's own tabs (section.surface), so the same
--    design works on any deal; peers are found among the book's borrowers in the same sector.
--
-- Industry update searches the web for the borrower's sector (never the deal's or borrower's name),
-- so the template allows external search. Turn allow_external_search off to keep every section
-- in-house; the section then says it has no outside sources.

DO $$
DECLARE
    v_surface UUID;
BEGIN
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'DEAL_PIPELINE' AND client_id IS NULL;
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No DEAL_PIPELINE surface; the Narrative tab was not added.';
        RETURN;
    END IF;

    INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
    VALUES (v_surface, 'NARRATIVE', 'Narrative',
            'Written reports on the deal: each narrative''s latest report, run again on demand or on a schedule.', 13, 'always')
    ON CONFLICT (surface_id, slot_code) DO UPDATE SET
        slot_name = EXCLUDED.slot_name, description = EXCLUDED.description, optionality = EXCLUDED.optionality, updated_at = now();

    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    SELECT sl.id, 'NARRATIVE', 'Narrative', 'Every narrative designed for deals, written on this deal.', 100
    FROM public.surface_page_slots sl
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'NARRATIVE'
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET
        variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, is_active = TRUE, updated_at = now();

    -- The deal page's baseline experience (BASELINE; DEAL_BASELINE on databases seeded before it was renamed).
    INSERT INTO public.surface_components (surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key)
    SELECT v_surface, sl.id, v.id, e.id, 'NARRATIVE', 'Narrative', 'Every narrative designed for deals, written on this deal.', 1, 'narrative'
    FROM public.surface_page_slots sl
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = 'NARRATIVE'
    JOIN LATERAL (
        SELECT x.id FROM public.surface_experiences x
        WHERE x.surface_id = v_surface AND x.experience_code IN ('BASELINE', 'DEAL_BASELINE')
        ORDER BY (x.experience_code = 'BASELINE') DESC
        LIMIT 1
    ) e ON TRUE
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'NARRATIVE'
    ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE SET
        slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
        component_name = EXCLUDED.component_name, description = EXCLUDED.description, panel_key = EXCLUDED.panel_key,
        is_active = TRUE, updated_at = now();
END $$;

INSERT INTO public.narrative_templates (
    narrative_code, narrative_name, description, domain_code, exposed_domains, instructions,
    persona, audience, rules, sections, parameters, allow_external_search, metadata, is_active
)
VALUES (
    'DEAL_CREDIT_UPDATE',
    'Deal credit update (IC)',
    $d$The deal analyst's update to the Portfolio Manager for an IC review: the bottom line, how the company is performing, how it compares with its peers in our book, what is happening in its industry, where it stands against its covenants, and the analyst's view and recommendation.$d$,
    'DEAL',
    ARRAY['DEAL'],
    '',
    $p$You are the deal team analyst on this credit. The borrower's latest package has just come in and you have been through every number. You are writing the update your Portfolio Manager will take into the IC review: what changed, whether the credit is still on thesis, how it stacks up against its peers and its industry, how much room it has under its covenants, and what you recommend. Write the way a trusted analyst writes to a PM who knows the credit and has five minutes: the answer first, the one figure that proves it, what it means for our position, then only the detail that earns its place. Be decisive where the data is clear, and name the figure that would change your view where it is not.$p$,
    $a$Your Portfolio Manager at an IC review: knows the deal well, will repeat your lines to the committee, and needs to know what to defend and what to watch.$a$,
    $r$[
 "Write to the PM about our position. Refer to the lender group and our hold as 'we' and 'our position', and to the company by its name. Never mention attribute codes, field names, tabs, tools, queries, records or any other internal process.",
 "Open every section with its bottom line: one bold sentence that answers the section's question, with its figure and its period. Everything after it is evidence for that sentence. If the data cannot answer the question, the bottom line says so plainly and the section stops there.",
 "Every figure carries its consequence for the credit: what it means for leverage, coverage, cushion, recovery or our recommendation. Cut a figure that has no consequence. Never repeat a figure another section owns; refer to that section instead.",
 "Write the way a sharp analyst talks to a busy PM: active voice, short sentences (most under 20 words), the verb early, concrete words ('rose', 'fell', 'covers', 'falls short'). Do not write 'somewhat', 'relatively', 'fairly', 'it appears', 'it should be noted', 'robust', 'solid', 'healthy', 'well-positioned', 'going forward' or 'in terms of'.",
 "Name the period of every figure: 'LTM Sep-26', 'Q3-26', 'at 30 Sep 2026'. Reported quarters and forecast quarters are different things: call a forecast a forecast, and never mix the two in one comparison.",
 "Format numbers for a credit committee: money in $M with one decimal ($42.6M), margins and growth in percent with one decimal (31.6%), leverage and coverage as multiples with two decimals (4.17x), spreads in bps. Dates are Mon-YY on chart axes and 30 Sep 2026 in text.",
 "A covenant's calculated value, its limit, its status and its cushion come only from the covenant data supplied. Never recalculate a covenant by hand or under another definition. Where the borrower's certificate and our calculation differ, say so and give both.",
 "You may compute a difference, a percent change, a ratio or a share from figures in the evidence, and show the inputs beside the result so the PM can check it.",
 "Peers are other borrowers in our own book, compared on the same periods and definitions. Never compare a reported figure with a peer's forecast, and never present a peer figure the data does not contain.",
 "Industry views come only from the sources found by the research step, each cited. Never state a market trend, a multiple, a rate view or a competitor fact from memory.",
 "Never invent a sponsor action, an amendment, a waiver, a refinancing, a workout, a pipeline or a plan. Management commentary is quoted only where the package contains it.",
 "Gaps: leave out any card, row, column or chart that has no data rather than writing 'not available' in it. A section may close with one italic line, 'Not shown: <items>.', and nothing more about gaps. A gap is never a headline, a strength or a risk."
]$r$::jsonb,
    $s$[
 {
  "key": "bottom_line",
  "title": "Bottom line",
  "purpose": "If the PM reads one paragraph before IC, what do they need to know about this credit?",
  "instructions": "Write this section last, from the sections already written, using only their figures. (1) One bold sentence: is the credit performing to thesis, and the single figure that proves it, with its period. (2) Cards, in this order, leaving out any that no earlier section gives: LTM revenue, LTM EBITDA, EBITDA margin, total net leverage, interest coverage, tightest covenant cushion, recommendation. (3) Three short paragraphs, 120 words in all: what changed this quarter and why it matters; where the company stands against its peers and its industry; how much room it has under its covenants and what would use it up. (4) The recommendation in one bold line, as Perspective and recommendation gives it.",
  "dependsOn": ["company_performance", "peer_comparison", "industry_update", "covenant_details", "perspective"],
  "blocks": [
   { "type": "kpis", "key": "headline", "title": "At a glance", "guidance": "Five to seven cards, each with its period." },
   { "type": "markdown", "key": "summary" }
  ]
 },
 {
  "key": "company_performance",
  "title": "Company performance",
  "purpose": "How did the company do in the latest quarter and over the last twelve months, against the prior year and against our underwriting?",
  "instructions": "Use the deal's financials and performance. Lead with LTM revenue and EBITDA growth over the prior year and the margin, then what drove them (price, volume, mix, cost lines) where the statements show it. Compare the latest reported quarter with the same quarter a year earlier, not with the forecast. Show free cash flow and liquidity (cash plus undrawn revolver) if the statements give them, and what they mean for debt service. Where the borrower's own forecast quarters are in the data, say in one sentence whether the latest reported quarter met it. End with the one trend the PM should watch.",
  "surface": { "tabs": ["financials", "performance"] },
  "blocks": [
   { "type": "kpis", "key": "kpis", "title": "Latest quarter and LTM" },
   { "type": "table", "key": "quarters", "title": "Quarterly trend", "guidance": "The last five reported quarters, oldest to newest: revenue ($M), EBITDA ($M), EBITDA margin (%), and year-on-year revenue growth (%)." },
   { "type": "markdown", "key": "analysis" }
  ]
 },
 {
  "key": "peer_comparison",
  "title": "Peer comparison",
  "purpose": "Is this company stronger or weaker than its closest peers in our book, and on what?",
  "instructions": "Find up to four peers: borrowers in our book in the same sector as this deal's borrower (use search_entities and query_data on ISSUER records with the same SECTOR, or the same MOODYS_INDUSTRY_CODE if the sector finds none), that have reported statements. Call get_borrower_financials for this borrower and for each peer, for the same quarter end. Compare on LTM revenue growth, EBITDA margin, total leverage and interest coverage. Rank this borrower on each measure and say what the ranking means for the credit: where it is strongest, where it is weakest, and whether the weakness matters at our position's attachment. If fewer than two peers have statements for the quarter, say so in the bottom line and compare only what the data supports.",
  "agentic": { "enabled": true, "maxRounds": 10 },
  "surface": { "tabs": ["financials"] },
  "blocks": [
   { "type": "table", "key": "peers", "title": "Against peers", "guidance": "One row per company, this borrower first and marked: LTM revenue ($M), revenue growth (%), EBITDA margin (%), total leverage (x), interest coverage (x), and the quarter compared." },
   { "type": "markdown", "key": "analysis" }
  ]
 },
 {
  "key": "industry_update",
  "title": "Industry update",
  "purpose": "What is happening in the borrower's industry that bears on this credit?",
  "instructions": "From the cited sources only: the two or three developments in the borrower's sector over the last two quarters that matter to a lender (demand, pricing, reimbursement or regulation, labour and input costs, M&A and valuations, refinancing conditions). For each, say in one sentence what it means for this borrower, using a figure from the deal's financials where it connects. If the research found no sources, say so in the bottom line and stop.",
  "dataQueries": [
   {
    "key": "borrower_sector",
    "label": "Borrower sector",
    "start": "CONTEXT",
    "path": [ { "direction": "DOWN", "domainCode": "ISSUER", "relationshipCode": "DEAL_ISSUER" } ],
    "groupBy": ["SECTOR"],
    "metrics": [ { "agg": "COUNT", "alias": "borrowers" } ],
    "limit": 5
   }
  ],
  "research": {
   "queries": [
    "{{industries}} industry outlook lenders credit {{asOfDate}}",
    "{{industries}} sector margins reimbursement labor costs latest quarter",
    "{{industries}} private credit leveraged loan defaults valuations"
   ],
   "maxSources": 6
  },
  "blocks": [
   { "type": "callouts", "key": "developments", "title": "What is moving in the sector", "guidance": "Two or three, each with what it means for this borrower." },
   { "type": "markdown", "key": "analysis" },
   { "type": "sources", "key": "sources" }
  ]
 },
 {
  "key": "covenant_details",
  "title": "Covenant details",
  "purpose": "Where does the borrower stand against each covenant, how much cushion is left, and what would use it up?",
  "instructions": "Call get_borrower_financials for this deal's borrower for the latest quarter end. List every covenant with its limit, the calculated value, the status and the cushion, and the borrower's certified value where it differs from ours. Lead with the tightest covenant. For leverage, give the EBITDA cushion: how far EBITDA could fall before the covenant is breached, in $M and percent, worked from the covenant's own numerator and denominator. Say whether the cushion widened or narrowed against the prior quarter, and whether any step-down is due in the next four quarters if the terms show one.",
  "agentic": { "enabled": true, "maxRounds": 6 },
  "surface": { "tabs": ["servicing", "financials"] },
  "blocks": [
   { "type": "table", "key": "covenants", "title": "Covenant compliance", "guidance": "One row per covenant: covenant, limit, actual, status, cushion, and certified value where it differs." },
   { "type": "chart", "key": "leverage_path", "title": "Leverage against the covenant", "guidance": "Total leverage (x) by quarter, oldest to newest, with the covenant limit as a second series. Title states the cushion as a finding." },
   { "type": "markdown", "key": "analysis" }
  ]
 },
 {
  "key": "perspective",
  "title": "Perspective and recommendation",
  "purpose": "What is our view of the credit, and what do we recommend to IC?",
  "instructions": "From the earlier sections only. Give the analyst's view in three parts: what is working (two points, each with its figure); what we are watching (two points, each with the figure that would make it a problem); and the recommendation, one of Maintain, Maintain with enhanced monitoring, Move to watchlist, or Reduce exposure, with the reason in one sentence. Then the two or three questions the PM should expect from IC, each with the answer to give.",
  "dependsOn": ["company_performance", "peer_comparison", "industry_update", "covenant_details"],
  "blocks": [
   { "type": "insights", "key": "view", "title": "Our view" },
   { "type": "markdown", "key": "recommendation" }
  ]
 }
]$s$::jsonb,
    '[]'::jsonb,
    TRUE,
    jsonb_build_object('review', jsonb_build_object('agentic', TRUE, 'maxRounds', 6, 'language', TRUE)),
    TRUE
)
ON CONFLICT (narrative_code) DO UPDATE SET
    narrative_name = EXCLUDED.narrative_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    exposed_domains = EXCLUDED.exposed_domains,
    persona = EXCLUDED.persona,
    audience = EXCLUDED.audience,
    rules = EXCLUDED.rules,
    sections = EXCLUDED.sections,
    parameters = EXCLUDED.parameters,
    allow_external_search = EXCLUDED.allow_external_search,
    metadata = coalesce(public.narrative_templates.metadata, '{}'::jsonb) || EXCLUDED.metadata,
    is_active = TRUE,
    updated_at = now();
