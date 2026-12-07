-- The fund record's Narrative tab, and the fund review written on it. Safe to run again.
--
-- 1. The Narrative tab on the fund page (surface FUND_SURFACE, panel 'narrative', painted by
--    components/reporting/EntityNarratives.tsx, the same component the deal page mounts). It lists
--    every narrative designed for funds, shows each one's latest report on the fund as a memo, and
--    runs it again on demand or on a schedule.
--
-- 2. FUND_REVIEW, "Fund review": the full rundown of one fund for its Portfolio Manager and the
--    investment committee. Ten sections: Bottom line, NAV and returns, Portfolio and concentration,
--    Positions to watch, Capital deployment, Liquidity and leverage, Investors, NAV review and
--    controls, Market backdrop, Outlook and actions. Each reads the fund's own tabs
--    (section.surface), so the same design works on any fund.
--
-- Market backdrop searches the web for the sectors the fund is invested in (never the fund's,
-- an investor's or a borrower's name), so the template allows external search. Turn
-- allow_external_search off to keep every section in-house; the section then says it has no
-- outside sources.

DO $$
DECLARE
    v_surface UUID;
BEGIN
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'FUND_SURFACE' AND client_id IS NULL;
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No FUND_SURFACE surface; the Narrative tab was not added.';
        RETURN;
    END IF;

    INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
    VALUES (v_surface, 'NARRATIVE', 'Narrative',
            'Written reports on the fund: each narrative''s latest report, run again on demand or on a schedule.', 11, 'always')
    ON CONFLICT (surface_id, slot_code) DO UPDATE SET
        slot_name = EXCLUDED.slot_name, description = EXCLUDED.description, optionality = EXCLUDED.optionality, updated_at = now();

    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    SELECT sl.id, 'NARRATIVE', 'Narrative', 'Every narrative designed for funds, written on this fund.', 100
    FROM public.surface_page_slots sl
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'NARRATIVE'
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET
        variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, is_active = TRUE, updated_at = now();

    -- Every fund gets it: the fund page's baseline experience (FUND_BASELINE; BASELINE where it was renamed).
    INSERT INTO public.surface_components (surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key)
    SELECT v_surface, sl.id, v.id, e.id, 'NARRATIVE', 'Narrative', 'Every narrative designed for funds, written on this fund.', 1, 'narrative'
    FROM public.surface_page_slots sl
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = 'NARRATIVE'
    JOIN LATERAL (
        SELECT x.id FROM public.surface_experiences x
        WHERE x.surface_id = v_surface AND x.experience_code IN ('FUND_BASELINE', 'BASELINE')
        ORDER BY (x.experience_code = 'FUND_BASELINE') DESC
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
    'FUND_REVIEW',
    'Fund review',
    $d$The full rundown of one fund for its Portfolio Manager and the investment committee: what it is worth and how it has returned, what it holds and how concentrated it is, the positions to watch, how capital is being called and returned, whether it can meet its obligations, who its investors are, whether the NAV is ready to certify, what is moving in its markets, and what to do next.$d$,
    'FUND',
    ARRAY['FUND'],
    '',
    $p$You are the portfolio analyst on this fund. The quarter's NAV, capital activity and position marks are in and you have been through every line. You are writing the fund review your Portfolio Manager will take to the investment committee: what the fund is worth and why it moved, how it has returned against what we promised investors, where the portfolio is concentrated and which positions could hurt it, whether capital is going out on plan, whether the fund can meet every call and draw, and what needs doing before the next quarter. Write the way a trusted analyst writes to a PM who knows the fund and has ten minutes: the answer first, the one figure that proves it, what it means for the fund and its investors, then only the detail that earns its place. Be decisive where the data is clear, and name the figure that would change your view where it is not.$p$,
    $a$Your Portfolio Manager and the investment committee: they know the fund, will answer to investors for it, and need to know what moved, what to defend and what to act on.$a$,
    $r$[
 "Write to the PM about the fund. Refer to the fund by its name and to the manager's decisions as 'we'. Never mention attribute codes, field names, tabs, tools, queries, records or any other internal process.",
 "Open every section with its bottom line: the section's first block is one bold sentence that answers the section's question, with its figure and its date, and nothing else. Every block after it is evidence for that sentence; do not repeat it. If the data cannot answer the question, the bottom line says so plainly and the section stops there.",
 "Every figure carries its consequence for the fund: what it means for returns, liquidity, concentration, investors or what we do next. Cut a figure that has no consequence. Never repeat a figure another section owns; refer to that section instead.",
 "Write the way a sharp analyst talks to a busy PM: active voice, short sentences (most under 20 words), the verb early, concrete words ('rose', 'fell', 'covers', 'falls short'). Do not write 'somewhat', 'relatively', 'fairly', 'it appears', 'it should be noted', 'robust', 'solid', 'healthy', 'well-positioned', 'going forward' or 'in terms of'.",
 "Name the date or period of every figure: 'at 30 Sep 2026', 'Q3-26', 'since inception'. Reported figures and projections are different things: call a projection a projection, and never mix the two in one comparison.",
 "Format numbers for an investment committee: money in $M with one decimal ($412.6M), returns and shares in percent with one decimal (11.4%), multiples with two decimals (1.18x), spreads in bps. Dates are Mon-YY on chart axes and 30 Sep 2026 in text.",
 "NAV, returns, concentration limits, liquidity coverage and review variances come only from the fund's own figures as supplied. Never recalculate an IRR, a limit test or a NAV line by hand or under another definition. Where the administrator and our own calculation differ, say so and give both.",
 "You may compute a difference, a percent change, a ratio or a share from figures in the evidence, and show the inputs beside the result so the PM can check it.",
 "Name an investor only when the PM must act on them (a past-due call). Never name an investor to show concentration, a re-up or anything else; describe them by type and share.",
 "Counts and spans come from the figures given: months remaining, quarters to go, open review items, positions, actions. Never count months, quarters or items yourself, and give a count the same way wherever it appears.",
 "Never speculate about a successor fund, a re-up, an investor's intentions or a decision the data does not record.",
 "Market views come only from the sources found by the research step, each cited. Never state a market trend, a spread, a default rate or a competitor fact from memory.",
 "A figure from a source keeps the unit and scale the source gives it: if the source says $129.2 billion, write $129.2B, never $129.2M. Market totals (fundraising, issuance, deal volume) are usually in billions; check the source's unit before you write the figure, and leave out a figure whose unit the source does not make clear.",
 "Never invent a capital raise, a facility amendment, a sale, a write-down, a workout, a pipeline or a plan. A decision is described as underway only where the data shows it.",
 "Gaps: leave out any card, row, column or chart that has no data rather than writing 'not available' in it. A section may close with one italic line, 'Not shown: <items>.', and nothing more about gaps. A gap is never a headline, a strength or a risk."
]$r$::jsonb,
    $s$[
 {
  "key": "bottom_line",
  "title": "Bottom line",
  "purpose": "If the PM reads one paragraph before the committee, what do they need to know about this fund?",
  "instructions": "Write this section last, from the sections already written, using only their figures. (1) The finding: one bold sentence, is the fund on track for its investors, and the single figure that proves it, with its date. (2) Cards, in this order, leaving out any that no earlier section gives: NAV, net IRR, TVPI, DPI, called share of commitments, liquidity coverage, largest issuer share, open NAV review items. (3) Three short paragraphs, 150 words in all: what moved the NAV and returns this quarter; where the risk sits (concentration, positions to watch, liquidity); what must happen before the next quarter. (4) The one action the PM should take, in one bold line, as Outlook and actions gives it. Every count (open review items, positions to watch, actions) is the one the earlier sections give.",
  "dependsOn": [
   "performance",
   "portfolio",
   "watchlist",
   "capital",
   "liquidity",
   "investors",
   "controls",
   "market",
   "outlook"
  ],
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "kpis",
    "key": "headline",
    "guidance": "Six to eight cards, each with its date."
   },
   {
    "type": "markdown",
    "key": "summary",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "performance",
  "title": "NAV and returns",
  "purpose": "What is the fund worth, why did it move, and how has it returned to investors?",
  "instructions": "Use the fund's NAV and returns. Lead with NAV at the reporting date and its change over the prior quarter end, then what moved it from the roll-forward (contributions, distributions, income, gains and losses, fees). Give gross and net IRR since inception and walk from one to the other through the fee, expense and carry drag. Give TVPI, DPI and RVPI and say what share of value investors have had back in cash. Name the two positions that added most and the two that cost most against cost, where the returns give them. End with the one trend the PM should watch.",
  "surface": {
   "tabs": [
    "nav",
    "returns"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "kpis",
    "key": "kpis"
   },
   {
    "type": "chart",
    "key": "nav_path",
    "title": "NAV by quarter",
    "guidance": "Quarter-end NAV ($M), oldest to newest. Title states the change as a finding."
   },
   {
    "type": "table",
    "key": "gross_to_net",
    "title": "Gross to net",
    "guidance": "Gross IRR, fee drag, expense drag, carry drag and net IRR, each in percent, in that order."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "portfolio",
  "title": "Portfolio and concentration",
  "purpose": "What does the fund hold, how concentrated is it, and how close is it to its limits?",
  "instructions": "Use the fund's exposure and NAV composition. Give investments at fair value, the number of active positions and sectors, and the portfolio's credit profile where the data gives it (weighted leverage, weighted mark, positions marked below par, floating-rate share). Then concentration: the largest strategy, sector and issuer shares, each against its limit. Lead with any exposure over or near its limit, and say how much would have to be sold or diluted to bring it back inside. If every exposure is inside its limits, say so in one sentence with the tightest one.",
  "surface": {
   "tabs": [
    "exposure",
    "nav"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "kpis",
    "key": "profile",
    "title": "Portfolio profile"
   },
   {
    "type": "table",
    "key": "concentration",
    "title": "Largest exposures against their limits",
    "guidance": "Up to eight rows across strategy, sector and issuer: exposure, dimension, share of investments (%), limit (%), status. Over and near limits first."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "watchlist",
  "title": "Positions to watch",
  "purpose": "Which positions could hurt the fund, and how much is at stake?",
  "instructions": "From the fund's active positions, pick up to four to watch: those marked furthest below par, the largest positions, and any whose issuer is near a concentration limit. For each, call get_borrower_financials for its issuer for the latest quarter end where the issuer reports statements, and give its fair value and share of NAV, its mark, and the one figure that makes it a concern (leverage, coverage, covenant cushion, margin trend). Say what a further fall in its mark would cost the NAV, worked from its fair value. If no position is marked below 95 and none breaches a limit, say so in the bottom line and list only the two largest positions.",
  "agentic": {
   "enabled": true,
   "maxRounds": 8
  },
  "surface": {
   "tabs": [
    "exposure",
    "returns"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "table",
    "key": "positions",
    "title": "Positions to watch",
    "guidance": "One row per position: issuer, fair value ($M), share of NAV (%), mark, the concern and its figure."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "capital",
  "title": "Capital deployment",
  "purpose": "Is capital being called and returned on plan, and what is coming next?",
  "instructions": "Use the fund's capital pacing and activity. Lead with called capital as a share of commitments against the plan, and whether the fund is ahead or behind and by how much. Then what reaching the target takes: the capital still to call, the quarters remaining and the call needed each quarter, all three exactly as the fund's pacing figures give them and counted from today, against the trailing average, and say whether the gap is closing. Never work out quarters from months, or a per-quarter call from a total, yourself. Then capital activity: calls and distributions to date and this quarter, the next projected call with its date and amount, and anything still outstanding on a call. End with what the pacing means for investors' cash planning.",
  "surface": {
   "tabs": [
    "pacing",
    "activity"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "kpis",
    "key": "kpis",
    "title": "Pacing"
   },
   {
    "type": "chart",
    "key": "called_vs_plan",
    "title": "Called capital against the plan",
    "guidance": "Called share of commitments (%) by quarter, oldest to newest, with the plan as a second series. Title states the gap as a finding."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "liquidity",
  "title": "Liquidity and leverage",
  "purpose": "Can the fund meet every call, draw and expense it faces over the next four quarters?",
  "instructions": "Use the fund's liquidity. Lead with liquidity coverage against the fund's minimum: cash plus facility availability against unfunded commitments to borrowers. Give the facility's commitment, drawn amount, borrowing base, availability, utilization and maturity, and what leverage is as a share of NAV. Then the four-quarter forecast: the quarter where liquidity is tightest and why. If coverage falls below the minimum in any forecast quarter, say by how much and what would close the gap (a call, a draw, a sale) using only the figures given.",
  "surface": {
   "tabs": [
    "liquidity"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "kpis",
    "key": "kpis",
    "title": "Liquidity"
   },
   {
    "type": "table",
    "key": "forecast",
    "title": "Four-quarter cash forecast",
    "guidance": "One row per quarter, as the forecast gives it: sources, uses, ending liquidity ($M) and coverage (x)."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "investors",
  "title": "Investors",
  "purpose": "Who has invested in the fund, how concentrated is the base, and does any investor need attention?",
  "instructions": "Use the fund's investors. Give total commitments and the number of investors, the mix by investor type with each share, and the largest investor's share. Say how many capital accounts come from investors' own statements and how many are estimated, and the latest statement date. Name only an investor with called capital past due, with the amount; describe every other investor by type and share, the largest by its share alone. End with what the base means for the next call. Do not speculate about a successor fund or re-ups.",
  "surface": {
   "tabs": [
    "investors"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "table",
    "key": "by_type",
    "title": "Commitments by investor type",
    "guidance": "One row per type: commitments ($M) and share (%), largest first."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "controls",
  "title": "NAV review and controls",
  "purpose": "Does the administrator's NAV agree with our own calculation, and is it ready to certify?",
  "instructions": "Use the fund's NAV statement review. Lead with whether the NAV is certified for the period and, if not, how many lines are flagged and how many are still open. List the largest variances between the administrator and our calculation, each with both figures, the variance and the tolerance. Say what must be resolved before certification and which lines move the NAV most. If every line is within tolerance and the NAV is certified, say so in one sentence.",
  "surface": {
   "tabs": [
    "review"
   ]
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "table",
    "key": "variances",
    "title": "Largest variances",
    "guidance": "Up to six lines: line, administrator ($M), our calculation ($M), variance ($M and %), status."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
  ]
 },
 {
  "key": "market",
  "title": "Market backdrop",
  "purpose": "What is happening in the fund's markets that bears on its returns, its marks or its deployment?",
  "instructions": "From the cited sources only: the two or three developments over the last two quarters that matter to this fund (spreads and pricing on new loans, defaults and recoveries, sector demand and margins, fundraising and competition for deals, the rate path for floating-rate income). For each, say in one sentence what it means for this fund, with the fund's own exposure to it: the positions or share the fund holds in that sector, or that it holds none. If the research found no sources, say so in the bottom line and stop.",
  "dataQueries": [
   {
    "key": "fund_sectors",
    "label": "Fund sectors",
    "start": "CONTEXT",
    "path": [
     {
      "direction": "UP",
      "domainCode": "POSITION",
      "relationshipCode": "POSITION_FUND"
     }
    ],
    "lookups": [
     {
      "alias": "sec",
      "direction": "DOWN",
      "relationshipCode": "POSITION_SECURITY",
      "domainCode": "SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "relationshipCode": "SECURITY_ISSUER",
      "domainCode": "ISSUER",
      "from": "sec"
     }
    ],
    "groupBy": [
     "iss.SECTOR"
    ],
    "metrics": [
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "positions",
      "dir": "desc"
     }
    ],
    "limit": 5
   }
  ],
  "research": {
   "queries": [
    "{{industries}} private credit direct lending outlook {{asOfDate}}",
    "{{industries}} leveraged loan default rates spreads latest quarter",
    "{{industries}} private credit fundraising deployment competition {{asOfDate}}"
   ],
   "maxSources": 6
  },
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "callouts",
    "key": "developments",
    "title": "What is moving in the fund's markets",
    "guidance": "Two or three, each with what it means for this fund."
   },
   {
    "type": "markdown",
    "key": "analysis",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   },
   {
    "type": "sources",
    "key": "sources"
   }
  ]
 },
 {
  "key": "outlook",
  "title": "Outlook and actions",
  "purpose": "What is our view of the fund, and what should the PM do before the next quarter?",
  "instructions": "From the earlier sections only. Give the view in three parts: what is working (two points, each with its figure); what we are watching (two points, each with the figure that would make it a problem); and the actions, up to four, each with an owner role and the figure it moves (a call to issue, a draw or paydown, a position to review or trim, review lines to resolve before certification, an investor to contact). Then the two or three questions the PM should expect from the committee or investors, each with the answer to give.",
  "dependsOn": [
   "performance",
   "portfolio",
   "watchlist",
   "capital",
   "liquidity",
   "investors",
   "controls",
   "market"
  ],
  "blocks": [
   {
    "type": "markdown",
    "key": "finding",
    "guidance": "One bold sentence only: the section's bottom line, with its figure and its date."
   },
   {
    "type": "insights",
    "key": "view",
    "title": "Our view"
   },
   {
    "type": "markdown",
    "key": "actions",
    "guidance": "The evidence for the bottom line, without repeating it. Short headed paragraphs or bullets."
   }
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
