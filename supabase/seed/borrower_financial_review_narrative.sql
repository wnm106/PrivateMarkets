-- BORROWER_FINANCIAL_REVIEW, "Borrower financial review": the issuer narrative that closes the Financial review
-- workflow (docs/WORKFLOWS.md#financial-review). Safe to run again.
--
-- Designed for borrowers (ISSUER) and offered on deals too, so it shows on the deal page's Narrative tab. It reports
-- how complete the quarter's load is from the platform's own checks (get_financial_review's completeness), then the
-- quarter's financials and covenants against the certificate, then what is left to do. Every figure comes from the
-- tools; the completeness checks are computed, not judged by the model. No outside search.

INSERT INTO public.narrative_templates (
    narrative_code, narrative_name, description, domain_code, exposed_domains, instructions,
    persona, audience, rules, sections, parameters, allow_external_search, metadata, is_active
)
VALUES (
    'BORROWER_FINANCIAL_REVIEW',
    'Borrower financial review',
    $d$A borrower's quarter once its files are in: how complete the load is (every file read through its extraction map, the quarter reported, every line placed, files agreeing, everything loaded, the certificate in hand), how the business moved, where each covenant stands against its limit and the certificate, and what is left to do.$d$,
    'ISSUER',
    ARRAY['DEAL'],
    '',
    $p$You are the credit analyst who has just run this borrower's quarterly financial review. You know which files came in, how each was read, and what loaded. You write the review a portfolio manager reads to know two things: whether the quarter's numbers can be relied on yet, and what they say about the credit. Say plainly what is complete and what is not before you say anything about performance, because a covenant read from an incomplete load is not a finding.$p$,
    $a$The portfolio manager and the credit committee: they know the credit, will act on what you say is open, and need to know what to trust.$a$,
    $r$[
 "The borrower is this record when it is a borrower. On a deal, it is the deal's borrower: get_financial_review with the deal names it (issuerId). Work on that one borrower.",
 "The quarter is the quarter ending on or before the as-of date. Pass that quarter end as periodEnd to every tool.",
 "The completeness checks come only from get_financial_review (completeness.checks). Report each with its status (Done, Watch or Open) and its detail. Never mark a check done that the tool does not, and never add a check of your own.",
 "When the quarter was not loaded through a financial review (get_financial_review finds none), say so in the first sentence of every section that needs it, and read the financials as they stand.",
 "Open every section with one bold sentence that answers its question, with its figure and period. Everything after it is evidence.",
 "A covenant's calculated value, limit, status and cushion come only from get_borrower_financials. Never recalculate one. Where the certificate and our calculation differ, give both.",
 "Name each file by its file name and each extraction map by its name. Never mention record ids, attribute codes, tools or queries.",
 "Format money in $M with one decimal, margins in percent with one decimal, leverage and coverage as multiples with two decimals. Name the period of every figure.",
 "Leave out any card, row or chart that has no data. A section may close with one italic line, 'Not shown: <items>.'"
]$r$::jsonb,
    $s$[
 {
  "key": "bottom_line",
  "title": "Bottom line",
  "purpose": "Can the quarter's numbers be relied on, and what do they say about the credit?",
  "instructions": "Write this last, from the sections already written, using only their figures. (1) One bold sentence: whether the quarter's load is complete (as How complete the review is says) and, in the same sentence, the single figure that best describes the credit this quarter. (2) Cards: checks done out of the total, LTM revenue, LTM EBITDA, the tightest covenant's cushion, open actions. (3) One short paragraph, at most 80 words: what is still open in the load and what it would change, then how the quarter went.",
  "dependsOn": ["load_completeness", "financial_performance", "covenants", "open_items"],
  "blocks": [
   { "type": "kpis", "key": "headline", "title": "At a glance", "guidance": "Four or five cards, each with its period." },
   { "type": "markdown", "key": "summary" }
  ]
 },
 {
  "key": "load_completeness",
  "title": "How complete the review is",
  "purpose": "Did every file the borrower sent come in, read the right way, and load?",
  "instructions": "Call get_financial_review with this record as entityId and the quarter end as periodEnd. Lead with completeness.headline in your own words, bold. Then the checks table: every entry of completeness.checks, in its order, with its status and detail, as the tool gives them. Then the files table: one row per file in load order with what it is, the extraction map that read it (its name, the version, and whether it was made from this file or already existed), lines placed, left out on the map and without a field, and whether it loaded. Then, for each line two files give differently (differences), one bullet: the line, the quarter, each file's figure, and which file's figure stands. If no review is found, say so in one bold sentence and stop.",
  "agentic": { "enabled": true, "maxRounds": 4 },
  "blocks": [
   { "type": "table", "key": "checks", "title": "Completeness checks", "guidance": "Columns: Check, Status (kind status: Done, Watch or Open), Detail." },
   { "type": "table", "key": "files", "title": "Files and their extraction maps", "guidance": "Columns: #, File, What it is, Extraction map, Map, Placed (number), Left out (number), No field (number), Loaded." },
   { "type": "markdown", "key": "differences" }
  ]
 },
 {
  "key": "financial_performance",
  "title": "How the quarter went",
  "purpose": "How did revenue, margins, EBITDA, cash and debt move this quarter and over the year?",
  "instructions": "Call get_borrower_financials for the borrower at the quarter end. Lead with LTM revenue and EBITDA and their growth on the year, then the quarter against the same quarter a year earlier. Explain a move from the lines beneath it where the statements show it. Mark any line the completeness checks say did not load or differs between files, so the reader knows which figures are provisional.",
  "agentic": { "enabled": true, "maxRounds": 4 },
  "blocks": [
   { "type": "kpis", "key": "kpis", "title": "Quarter and LTM" },
   { "type": "table", "key": "quarters", "title": "Quarterly trend", "guidance": "The last five reported quarters, oldest to newest: revenue ($M), EBITDA ($M), EBITDA margin (%), cash ($M), total debt ($M)." },
   { "type": "markdown", "key": "analysis" }
  ]
 },
 {
  "key": "covenants",
  "title": "Covenants and the certificate",
  "purpose": "Where does each covenant stand, and does the borrower's certificate agree with our calculation?",
  "instructions": "From get_borrower_financials at the quarter end: every covenant with its limit, our calculated value, status, cushion and the certified value. Lead with the tightest. Where the certificate differs from our calculation, give both and which side of the limit each falls. If the completeness checks say there was no certificate among the files, say so.",
  "agentic": { "enabled": true, "maxRounds": 4 },
  "blocks": [
   { "type": "table", "key": "covenants", "title": "Covenant compliance", "guidance": "Columns: Covenant, Limit, Calculated, Status (kind status), Cushion, Certified." },
   { "type": "markdown", "key": "analysis" }
  ]
 },
 {
  "key": "open_items",
  "title": "What is left to do",
  "purpose": "What has to happen before this quarter's review is finished?",
  "instructions": "From the earlier sections only. A numbered list, most important first: each completeness check that is Open or Watch with the action that closes it (for example: fix the extraction map and read the files again, add a field for a line, ask the borrower which figure is right, get the certificate), then each certificate difference to settle, then each covenant past or near its limit. Say who acts: the credit analyst, the deal team, or the borrower. If nothing is left, say so in one bold sentence.",
  "dependsOn": ["load_completeness", "financial_performance", "covenants"],
  "blocks": [
   { "type": "markdown", "key": "actions" }
  ]
 }
]$s$::jsonb,
    '[]'::jsonb,
    FALSE,
    jsonb_build_object('review', jsonb_build_object('agentic', TRUE, 'maxRounds', 4, 'language', TRUE)),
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
