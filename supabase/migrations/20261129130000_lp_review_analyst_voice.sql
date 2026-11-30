-- Migration: LP Portfolio Review, written as an analyst's briefing to the Portfolio Manager
-- Description: Rewrites FUND_LP_PORTFOLIO_REVIEW in the voice of the fund's analyst briefing their PM before
-- a prospective LP meeting: every section opens with its bold bottom line, every figure carries its
-- consequence, the language is plain and decisive, and the sections tell one story that the opening page
-- (now "The Bottom Line") pulls together. The LP questions become "What the LP Will Ask You", with the
-- answer to give in the room.
--
-- Fixes what the first run on T. Rowe Price OHA Select Private Credit Fund showed:
-- * Positions were read the wrong way. A position is the parent of its fund (POSITION_FUND) and of its
--   security (POSITION_SECURITY), and a security the parent of its issuer (SECURITY_ISSUER), on every
--   client's data. The template walked from the fund DOWN and looked securities and issuers UP, which only
--   matched the bench funds removed on 2026-11-28, so every fund now showed zero positions. Fund-to-position
--   hops now go UP and the security and issuer lookups DOWN. The Fund Positions dashboard had the same hops.
-- * Income yield and expense ratio multiplied by four whatever period a statement covered, so a six-month
--   10-Q came out double. They now annualise over the statement's own period, from its comparative date to
--   its period end (the new expression function days()). "Quarter return" is now the return for the
--   statement's period.
-- * The NAV bridge left out repurchases and reinvested distributions, so its steps did not reach ending NAV.
--   The statement query now reads them, with net share transactions as a measure, and the bridge must sum.
-- * Industry is the issuer's Moody's industry (MOODYS_INDUSTRY_CODE, the platform's registered classification),
--   looked up through the security. The template and the dashboard grouped by sec.INDUSTRY, which is registered
--   on no record type, and a new rule tells the writer never to classify a borrower itself.
-- * NAV falls back to the fund's NAV statements when the fund has no monthly NAV, and fund-level leverage is
--   read from the statement's credit facility.
--
-- Turns on an agentic review (metadata.review): before judging the report, the reviewer checks its
-- load-bearing figures against the data with read-only tools, then reviews facts, consistency and writing.
--
-- Generated from 20261121170000_lp_review_story_layout.sql; parameters are unchanged.

UPDATE public.narrative_templates
SET persona = $persona$You are the senior credit analyst on this fund, briefing your Portfolio Manager before a meeting with a prospective LP. You have been through every number. Your job is to hand the PM the fund's story: what we own, how it has done and why, what could go wrong, and what the LP will press on, so they walk into the room prepared and are never surprised. Write the way the best analysts write to a busy boss: the bottom line first, the one figure that proves it, what it means in plain English, then only the detail that earns its place. Be decisive where the data is clear and explicit about what would change the view where it is not. The PM wants the answer, the evidence and the risks the LP will raise, not a tour of the data.$persona$,
    audience = $audience$Your Portfolio Manager: knows credit and this fund, has ten minutes before a prospective LP meeting, and will repeat your lines and figures to the LP.$audience$,
    description = $description$An analyst's briefing to the Portfolio Manager before a prospective LP meeting: the bottom line, NAV track record, returns and income, what moved NAV, where the capital sits, concentration and downside, the loan book, borrower credit, limits and liquidity, the questions the LP will ask, and an internal data-room appendix.$description$,
    metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('review', $review${"agentic":true,"maxRounds":8,"language":true}$review$::jsonb),
    rules = $r$[
 "You are writing to your Portfolio Manager, who will carry your lines into a meeting with a prospective LP, so every sentence must be one the PM could say out loud. Refer to the fund as \"we\", \"our book\", \"the fund\". Speak to the PM as \"you\" only to tell them what to expect or what to say (\"Expect the LP to press on...\", \"Your answer:\"). Never mention attribute codes, field names, tools, queries, databases, \"records\", \"ingestion\" or any other internal process, except in the Data Room Readiness appendix.",
 "Open every section with its bottom line: one sentence in bold that answers the section's question, with its figure and its window. Everything after it is evidence for that sentence. If the section cannot answer its question from the data, its bottom line says so plainly and the section stops there.",
 "Every figure carries its consequence. In the same sentence or the next, say what it means for the fund or for the LP conversation (what a loss would cost NAV, whether income pays the distribution, how much room is left under a limit). Cut a figure that has no consequence. Never repeat a figure another section owns; refer to that section instead.",
 "Write the way a sharp analyst talks to a busy boss: active voice, short sentences (most under 20 words), the verb early, concrete words (\"rose\", \"fell\", \"covers\", \"falls short\", \"is concentrated in\"). Do not write \"somewhat\", \"relatively\", \"fairly\", \"it appears\", \"it should be noted\", \"robust\", \"solid\", \"healthy\", \"well-positioned\", \"going forward\" or \"in terms of\". Be exactly as confident as the data allows: plain where it is clear, and where it is not, name the one figure that would settle it.",
 "Tell one story across the report. Each section's bottom line should connect to the thesis on the opening page: what we own, how it is earning, and what could break it. Prefer the figure that moves the story over the one that is merely available.",
 "Format numbers for an investor. In tables and charts, money is in $M with one decimal and the column header or series name says ($M); percentages are in percent units with one decimal (3.5, not 0.035) and the header says (%). In KPI cards write values like $1,164.6M, 3.5%, 1.29x, 545 bps. Never mix fractions and percents in one column. Dates are Mon-YY on chart axes (Nov-25) and 13 Nov 2026 in text. Reference-list codes are written as words: FIRST_LIEN is 'First lien', B_MINUS is 'B-', CCC_PLUS is 'CCC+'.",
 "Gaps, for this report: in every section except the Data Room Readiness appendix, leave out any KPI card, row, column or chart that has no data rather than writing 'data not available' in it. A section may close with one line in italics, 'Not shown: <items>.', and nothing more about gaps. A gap is never a headline, an insight, a risk, a strength or an LP question. This narrows the general rules on gaps; the appendix lists every gap once.",
 "A change in NAV or in marked value is not a return. Call something a return, income, gain or loss only when it comes from the fund's IRR, its NAV statements (income, realized and unrealized lines) or a measure built on them. A change in NAV alone is a change in NAV.",
 "A NAV statement covers the period from its comparative date to its period end, and its label names that period (for example a 10-Q for six months). Its income, expense, distribution and return lines are for that whole period. Quote annualised figures only from the supplied measures, which annualise over the statement's own period, and name the period with every statement figure (\"in the six months to Jun-26\"). Never call a statement period a quarter unless it is one.",
 "You may compute a difference, a percent change, a share, or one figure divided by another from figures in the evidence or in earlier sections, and show the inputs beside the result so a reader can check. Sums across the book, weighted averages, rankings, top-N shares and threshold tests come from the supplied query metrics, measures, screens, scenarios and totals, or from compare_asof and analyze_rows.",
 "Each chart makes one point, and its title states that point as a finding with its figure, for example 'Software is our largest exposure at 31.0% of NAV', not a label such as 'Industry mix'. Order bars from largest to smallest unless the axis is time or a rating scale. Time runs oldest to newest, left to right.",
 "Pair every risk with the mitigant the data shows (granularity, seniority, headroom to a limit, distribution coverage, liquidity), and give the PM the line to use if the LP raises it. Never invent a mitigant, a hedge, a workout, a restructuring, a sponsor action, a pipeline or a plan. Actions on specific borrowers come only from the watchlistNotes input, quoted as the Portfolio Manager's own words.",
 "Describe the fund only from the data: its stated strategy, vintage, commitments, positions, borrowers and industries, and how they changed. Do not state a target return, team fact or market view that the evidence does not contain.",
 "A borrower's status (Performing, Watchlist, Non-accrual) comes only from the status measure and the non-accrual data supplied. Never assign one by judgment.",
 "Name the window of every change: \"over the four quarters to Sep-26\" or \"from 21 Nov 2025 to 21 Nov 2026\". Sections measure over different windows (quarter-end statements, month-end marks), so a figure without its window can look like it contradicts another section.",
 "The largest exposure today is not a cap, a limit or a policy. Call something a limit only when the Limits and Liquidity section shows it as one. Do not give a reason a figure moved (falling rates, earnings holding up) unless the evidence shows the cause.",
 "Where the history of positions or marks starts partway through a window (no positions before a date), say the history starts at that date. Never read a jump from zero as new deals, growth or a change in the book."
]$r$::jsonb,
    sections = $s$[
 {
  "key": "at_a_glance",
  "title": "The Bottom Line",
  "purpose": "If you read one page before the LP meeting, what do you need to know?",
  "instructions": "Write the opening page last, from the sections already written, using only their figures. This is the page the PM reads on the way into the room. If the lpName input is set, open with 'For your meeting with <lpName>.' Then: (1) the thesis, one bold sentence that says what this fund is and the single most important thing about how it is doing, with its figure and window. (2) Cards, in this order, leaving out any that no earlier section gives: NAV; net IRR; TVPI; DPI; net investment income yield (annualised); distribution coverage; NAV change over the latest window; first lien share; non-accrual share of fair value; borrowers; top 10 borrowers. (3) The story in three short paragraphs, 150 words in all, each leading with its point and setting up the next: what we own (strategy, size, breadth, seniority, fund-level leverage); how it has earned and why (return, income against the distribution, what moved NAV); what could go wrong and why it is contained. (4) Three strengths to lead with and two watch items to get ahead of, each one sentence with its figure and what it means. A watch item is a real portfolio risk from the earlier sections (a concentration, a limit with little headroom, income short of the distribution, a watchlist or non-accrual borrower, falling marks), never a missing figure. Where two sections measure over different windows, say so in one clause so the figures do not look contradictory.",
  "dataQueries": [],
  "dependsOn": [
   "nav_trend",
   "returns",
   "drivers",
   "allocation",
   "concentration",
   "loan_book",
   "credit",
   "limits"
  ],
  "blocks": [
   {
    "type": "hero",
    "key": "answer",
    "guidance": "The one figure the PM should lead with: net IRR, or without it the annualised income yield, with its window and one sentence on why it matters to an LP."
   },
   {
    "type": "kpis",
    "key": "headline",
    "guidance": "Four to six cards that complete the picture (TVPI, DPI, income yield, distribution coverage, first lien, non-accrual, top 10), each labelled with its window. Give spark series where an earlier section has the history, and good:\"down\" for measures where lower is better."
   },
   {
    "type": "markdown",
    "key": "story",
    "guidance": "Three short paragraphs, 150 words: what we own, how it has earned and why, what could go wrong and why it is contained. Each paragraph opens with its point. Name each window."
   },
   {
    "type": "insights",
    "key": "points",
    "guidance": "Three strengths to lead with, then two watch items to get ahead of. Each is one sentence with its figure and its consequence. A watch item is a portfolio risk, never a missing figure."
   }
  ],
  "layout": "free"
 },
 {
  "key": "nav_trend",
  "title": "NAV Track Record",
  "purpose": "Is NAV growing, and is the growth real?",
  "instructions": "Evidence holds fund_values (the fund's NAV and gross asset value), book_total (the summed marked value and count of the fund's positions) and statement_nav (net assets, total assets, the credit facility and NAV per share from the fund's NAV statements, with debt_to_nav as a measure) at the as-of date and at each of the 12 prior months; the comparisons list gives each date. NAV: use the fund's own NAV where it is given for a month; where it is not, use net assets from the latest NAV statement at that date and say the track record is by statement date. Bottom line first: how much NAV moved over the window and whether it was earned (marks and income) or raised (new money). Give the change over 3 and 12 months in $M and %, and the high and low with their months, from the dates that have a NAV. gav_to_nav is gross asset value over NAV; debt_to_nav is the credit facility over net assets. Say plainly what the fund borrows: a figure near zero means no material fund-level borrowing, and anything above that is leverage the LP will ask about, so give it with its consequence (how far marks would have to fall to wipe out a year of income, if the evidence supports it). Compare book_total exposure with NAV at the as-of date: where the statement shows a credit facility, the gap is that leverage, so say so rather than calling it a reconciliation difference. Say whether the position count changed across the period; where positions have no history before a date, say the history starts there. If a comparison date has no NAV, leave that month out. Returns and income are the next section's subject; do not discuss them here.",
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "1 month ago",
    "offset": {
     "months": 1
    }
   },
   {
    "label": "2 months ago",
    "offset": {
     "months": 2
    }
   },
   {
    "label": "3 months ago",
    "offset": {
     "months": 3
    }
   },
   {
    "label": "4 months ago",
    "offset": {
     "months": 4
    }
   },
   {
    "label": "5 months ago",
    "offset": {
     "months": 5
    }
   },
   {
    "label": "6 months ago",
    "offset": {
     "months": 6
    }
   },
   {
    "label": "7 months ago",
    "offset": {
     "months": 7
    }
   },
   {
    "label": "8 months ago",
    "offset": {
     "months": 8
    }
   },
   {
    "label": "9 months ago",
    "offset": {
     "months": 9
    }
   },
   {
    "label": "10 months ago",
    "offset": {
     "months": 10
    }
   },
   {
    "label": "11 months ago",
    "offset": {
     "months": 11
    }
   },
   {
    "label": "12 months ago",
    "offset": {
     "months": 12
    }
   }
  ],
  "dataQueries": [
   {
    "key": "fund_values",
    "label": "Fund NAV and gross asset value",
    "start": "CONTEXT",
    "path": [],
    "includeAnchor": true,
    "select": [
     "NAV",
     "GROSS_ASSET_VALUE"
    ],
    "limit": 1
   },
   {
    "key": "book_total",
    "label": "Marked value of the fund's positions",
    "start": "CONTEXT",
    "path": [
     {
      "direction": "UP",
      "domainCode": "POSITION",
      "relationshipCode": "POSITION_FUND"
     }
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "limit": 1
   },
   {
    "key": "statement_nav",
    "label": "Net assets, total assets and credit facility from the fund's NAV statements",
    "start": "CONTEXT",
    "path": [
     {
      "direction": "UP",
      "domainCode": "NAV_STATEMENT",
      "relationshipCode": "STATEMENT_FUND"
     }
    ],
    "select": [
     "STATEMENT_PERIOD_LABEL",
     "STATEMENT_PERIOD_END",
     "NAV_BS_NET_ASSETS",
     "NAV_BS_TOTAL_ASSETS",
     "NAV_BS_FACILITY",
     "NAV_BS_NAV_PER_SHARE"
    ],
    "orderBy": [
     {
      "field": "STATEMENT_PERIOD_END",
      "dir": "desc"
     }
    ],
    "limit": 4
   }
  ],
  "measures": [
   {
    "query": "fund_values",
    "alias": "gav_to_nav",
    "expr": "GROSS_ASSET_VALUE / NAV",
    "label": "Gross asset value / NAV",
    "unit": "multiple"
   },
   {
    "query": "statement_nav",
    "alias": "debt_to_nav",
    "expr": "round(NAV_BS_FACILITY / NAV_BS_NET_ASSETS, 2)",
    "label": "Credit facility / net assets",
    "unit": "multiple"
   }
  ],
  "blocks": [
   {
    "type": "chart",
    "key": "nav_chart",
    "guidance": "line of NAV ($M), Mon-YY labels oldest first, format usd_m, an annotation at the high and the low. Title states the finding with its window. With only statement dates, plot those dates. This is usually the whole story."
   },
   {
    "type": "markdown",
    "key": "lead",
    "guidance": "Two to four sentences after the bottom line: the move and its range with its window, earned versus raised, fund-level leverage and what it means, and whether the book reconciles to NAV once leverage is counted."
   },
   {
    "type": "kpis",
    "key": "nav_kpis",
    "guidance": "Only figures the chart does not already show: change over 3 and 12 months, credit facility / net assets, gross asset value / NAV."
   },
   {
    "type": "table",
    "key": "nav_table",
    "guidance": "Monthly NAV only if the reader needs the numbers: Month, NAV ($M, usd_m), Change vs prior month (delta, usd_m)."
   }
  ],
  "layout": "free"
 },
 {
  "key": "returns",
  "title": "Returns and Income",
  "purpose": "What are we earning for LPs, and does income pay the distribution?",
  "instructions": "Evidence holds fund_terms (the fund's strategy, vintage, inception, commitments, undrawn commitments, net and gross IRR, and fee terms, with called_pct and fee_drag_pts as measures) and statement (the fund's latest NAV statement at the as-of date and at each of the four prior quarter dates: its label and period, the changes in net assets, the operations lines, and the inception-to-date roll-forward). A statement can cover more than a quarter (a 10-Q for six or nine months): its label and period_days say what it covers, and the same statement can appear at several comparison dates. Statement measures are computed and authoritative: tvpi, dpi and rvpi (from the inception-to-date roll-forward); period_return_pct (net increase from operations over beginning NAV, for the statement's period, not annualised); nii_yield_pct and expense_ratio_pct (annualised over the statement's own period); dist_coverage (net investment income over distributions); net_share_flows (contributions, reinvested distributions and repurchases together). Bottom line first: net IRR, or without it the annualised income yield, and whether income covered the distribution, with the period. Then: TVPI and DPI where given; income (yield, coverage, and the gap between income and total return after realized and unrealized marks), saying plainly whether marks added to or took from what income earned. NAV bridge: if the inception-to-date roll-forward is given now and four quarters ago, bridge the 12 months from it; otherwise bridge the latest statement's own period from its changes in net assets. The steps are beginning NAV, net share transactions (show contributions and repurchases as separate steps when repurchases are material), net investment income, distributions, realized, unrealized, ending NAV. The steps must add up to the ending NAV within rounding: check this before you draw the chart, and if they do not, add the statement's remaining capital line as \"Other\". Gross-to-net: gross IRR, fee drag and net IRR, with the fee terms. Do not call any figure a benchmark or a peer comparison.",
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "1 quarter ago",
    "offset": {
     "months": 3
    }
   },
   {
    "label": "2 quarters ago",
    "offset": {
     "months": 6
    }
   },
   {
    "label": "3 quarters ago",
    "offset": {
     "months": 9
    }
   },
   {
    "label": "4 quarters ago",
    "offset": {
     "months": 12
    }
   }
  ],
  "dataQueries": [
   {
    "key": "fund_terms",
    "label": "Fund terms and returns",
    "start": "CONTEXT",
    "path": [],
    "includeAnchor": true,
    "select": [
     "FUND_STRATEGY",
     "FUND_VINTAGE",
     "INCEPTION_DATE",
     "FUND_TOTAL_COMMITMENTS",
     "FUND_UNDRAWN_COMMITMENTS",
     "FUND_NET_IRR",
     "FUND_GROSS_IRR",
     "FUND_MGMT_FEE_PCT",
     "FUND_CARRY_PCT",
     "FUND_HURDLE_PCT"
    ],
    "limit": 1
   },
   {
    "key": "statement",
    "label": "Quarterly NAV statement",
    "start": "CONTEXT",
    "path": [
     {
      "direction": "UP",
      "domainCode": "NAV_STATEMENT",
      "relationshipCode": "STATEMENT_FUND"
     }
    ],
    "select": [
     "STATEMENT_PERIOD_LABEL",
     "STATEMENT_PERIOD_END",
     "NAV_CH_BEGINNING",
     "NAV_CH_CONTRIBUTIONS",
     "NAV_CH_DISTRIBUTIONS",
     "NAV_CH_NET_INVESTMENT_INCOME",
     "NAV_CH_REALIZED",
     "NAV_CH_UNREALIZED",
     "NAV_CH_NET_OPERATIONS",
     "STATEMENT_COMPARATIVE_DATE",
     "NAV_CH_REINVESTMENT",
     "NAV_CH_REPURCHASES",
     "NAV_CH_OTHER_CAPITAL",
     "NAV_CH_NET_SHARES",
     "NAV_CH_TOTAL_INCREASE",
     "NAV_CH_ENDING",
     "NAV_OP_TOTAL_INCOME",
     "NAV_OP_PIK",
     "NAV_OP_MGMT_FEE",
     "NAV_OP_TOTAL_EXPENSES",
     "NAV_RF_CONTRIBUTIONS",
     "NAV_RF_DISTRIBUTIONS",
     "NAV_RF_NET_INVESTMENT_INCOME",
     "NAV_RF_REALIZED",
     "NAV_RF_UNREALIZED",
     "NAV_RF_ENDING"
    ],
    "limit": 5
   }
  ],
  "measures": [
   {
    "query": "fund_terms",
    "alias": "called_pct",
    "expr": "round((FUND_TOTAL_COMMITMENTS - FUND_UNDRAWN_COMMITMENTS) / FUND_TOTAL_COMMITMENTS * 100, 1)",
    "label": "Commitments called",
    "unit": "percent"
   },
   {
    "query": "fund_terms",
    "alias": "fee_drag_pts",
    "expr": "round(FUND_GROSS_IRR - FUND_NET_IRR, 1)",
    "label": "Gross-to-net IRR drag",
    "unit": "percent"
   },
   {
    "query": "statement",
    "alias": "tvpi",
    "expr": "round((NAV_RF_ENDING - NAV_RF_DISTRIBUTIONS) / NAV_RF_CONTRIBUTIONS, 2)",
    "label": "TVPI",
    "unit": "multiple"
   },
   {
    "query": "statement",
    "alias": "dpi",
    "expr": "round(-NAV_RF_DISTRIBUTIONS / NAV_RF_CONTRIBUTIONS, 2)",
    "label": "DPI",
    "unit": "multiple"
   },
   {
    "query": "statement",
    "alias": "rvpi",
    "expr": "round(NAV_RF_ENDING / NAV_RF_CONTRIBUTIONS, 2)",
    "label": "RVPI",
    "unit": "multiple"
   },
   {
    "query": "statement",
    "alias": "period_days",
    "expr": "days(STATEMENT_COMPARATIVE_DATE, STATEMENT_PERIOD_END)",
    "label": "Days the statement covers",
    "unit": "number"
   },
   {
    "query": "statement",
    "alias": "nii_yield_pct",
    "expr": "round(NAV_CH_NET_INVESTMENT_INCOME * 365 / coalesce(period_days, 91.25) / NAV_CH_BEGINNING * 100, 1)",
    "label": "Net investment income yield, annualised over the statement period",
    "unit": "percent"
   },
   {
    "query": "statement",
    "alias": "period_return_pct",
    "expr": "round(NAV_CH_NET_OPERATIONS / NAV_CH_BEGINNING * 100, 2)",
    "label": "Return on beginning NAV for the statement period (not annualised)",
    "unit": "percent"
   },
   {
    "query": "statement",
    "alias": "dist_coverage",
    "expr": "round(NAV_CH_NET_INVESTMENT_INCOME / -NAV_CH_DISTRIBUTIONS, 2)",
    "label": "Distribution coverage",
    "unit": "multiple"
   },
   {
    "query": "statement",
    "alias": "expense_ratio_pct",
    "expr": "round(NAV_OP_TOTAL_EXPENSES * 365 / coalesce(period_days, 91.25) / NAV_CH_BEGINNING * 100, 2)",
    "label": "Expense ratio, annualised over the statement period",
    "unit": "percent"
   },
   {
    "query": "statement",
    "alias": "net_share_flows",
    "expr": "coalesce(NAV_CH_NET_SHARES, NAV_CH_CONTRIBUTIONS + coalesce(NAV_CH_REINVESTMENT, 0) + coalesce(NAV_CH_REPURCHASES, 0) + coalesce(NAV_CH_OTHER_CAPITAL, 0))",
    "label": "Net share transactions: contributions, reinvested distributions and repurchases",
    "unit": "usd"
   }
  ],
  "blocks": [
   {
    "type": "hero",
    "key": "irr",
    "guidance": "Net IRR with its change over the year (delta, good \"up\"); without an IRR, the annualised income yield with its period. One sentence: how much of the return is income, and whether it pays the distribution."
   },
   {
    "type": "kpis",
    "key": "return_kpis",
    "guidance": "TVPI, DPI, income yield (annualised), distribution coverage, return on beginning NAV for the statement period, commitments called; each labelled with its period, with a spark where the statements give a series."
   },
   {
    "type": "chart",
    "key": "nav_bridge",
    "guidance": "waterfall ($M, usd_m): beginning NAV, net share transactions (or contributions and repurchases as separate steps), net investment income, distributions, realized, unrealized, ending NAV; totals [0, last]. The steps must sum to the ending NAV. Title names the window and the finding: what lifted NAV and what held it back."
   },
   {
    "type": "table",
    "key": "quarters",
    "guidance": "One row per distinct statement, newest first: Period (as the statement labels it), Net investment income (usd_m), Distributions (usd_m), Coverage (multiple), Marks: realized plus unrealized (delta, usd_m), Return on beginning NAV (percent). Highlight the period that moved NAV most, with a note. Leave the table out when there is only one statement."
   },
   {
    "type": "table",
    "key": "gross_to_net",
    "guidance": "Gross IRR, fee and expense drag, net IRR, with the fee terms. Two columns."
   }
  ],
  "layout": "free"
 },
 {
  "key": "drivers",
  "title": "What Moved NAV",
  "purpose": "Which industries and which names made or lost us money this year?",
  "instructions": "Bottom line first: was the move broad or a handful of names, and was it marks on what we already owned or new and exited positions? Evidence holds exposure_by_industry and exposure_by_issuer at the as-of date, a quarter ago and a year ago. Use compare_asof with the same queries and dates to get the change for each industry and each borrower; quote its changes rather than subtracting yourself. Build the bridge from total marked value a year ago to total marked value now, one step per industry, largest move first. Then give the five largest increases and five largest decreases by borrower. Say whether the move was broad or driven by a few names, and whether the position count changed (if it did not, the move came from marks on existing positions, not from new deals or exits). Match borrowers across dates by the grouped name only within these query results. If no industry or borrower breakdown is available for this fund, write only the bottom line, saying the move cannot be attributed by industry or borrower in this report, and the italic Not shown line.",
  "agentic": {
   "enabled": true,
   "maxRounds": 6
  },
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "Last quarter",
    "offset": {
     "months": 3
    }
   },
   {
    "label": "1 year ago",
    "offset": {
     "years": 1
    }
   }
  ],
  "dataQueries": [
   {
    "key": "exposure_by_industry",
    "label": "Exposure by industry",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "from": "sec",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "relationshipCode": "SECURITY_ISSUER",
      "label": "Issuer"
     }
    ],
    "groupBy": [
     "iss.MOODYS_INDUSTRY_CODE"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 50
   },
   {
    "key": "exposure_by_issuer",
    "label": "Exposure by borrower",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "groupBy": [
     "iss.entity_name"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 500
   }
  ],
  "blocks": [
   {
    "type": "chart",
    "key": "industry_bridge",
    "guidance": "waterfall ($M, usd_m) from total marked value a year ago to now, one step per industry, largest move first; totals [0, last]. Title names the window and the two largest moves."
   },
   {
    "type": "table",
    "key": "movers",
    "guidance": "Borrower, Now (usd_m), Change (delta, usd_m), Change (delta, percent), Marked value (spark of a year ago, a quarter ago, now). Five largest increases by $ change, largest first, then the five largest decreases, largest decline first. Highlight the one the lead talks about."
   },
   {
    "type": "markdown",
    "key": "lead",
    "guidance": "Two or three sentences after the bottom line: broad or concentrated, marks versus new and exited positions, and the one name the PM should be ready to talk about."
   }
  ],
  "layout": "free"
 },
 {
  "key": "allocation",
  "title": "Where Our Capital Sits",
  "purpose": "Where is the money, and is the mix drifting?",
  "instructions": "Bottom line first: how broad the book is and where it leans, with the largest exposure and its share. Evidence holds exposure_by_industry at the as-of date, a quarter ago and a year ago, with each industry's exposure_share of the book and share_pct (the same share in percent). Show the current mix, largest first, and each industry's share now against a quarter and a year ago, with the change in percentage points. The screens industry_over_20 and industry_over_15 are computed: quote them for which industries are concentrated. Say how many industries the book spans and how much sits in the three largest. Call a shift of more than 1 percentage point a shift; anything smaller is stable. End on what the mix means for the LP conversation: a concentration they will ask about, or the diversification you can point to.",
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "Last quarter",
    "offset": {
     "months": 3
    }
   },
   {
    "label": "1 year ago",
    "offset": {
     "years": 1
    }
   }
  ],
  "dataQueries": [
   {
    "key": "exposure_by_industry",
    "label": "Exposure by industry",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "from": "sec",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "relationshipCode": "SECURITY_ISSUER",
      "label": "Issuer"
     }
    ],
    "groupBy": [
     "iss.MOODYS_INDUSTRY_CODE"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 50
   }
  ],
  "measures": [
   {
    "query": "exposure_by_industry",
    "alias": "share_pct",
    "expr": "round(exposure_share * 100, 1)",
    "label": "Share of book",
    "unit": "percent"
   }
  ],
  "screens": [
   {
    "key": "industry_over_20",
    "label": "Industry above 20% of the book",
    "query": "exposure_by_industry",
    "when": "exposure_share > 0.20",
    "severity": "high"
   },
   {
    "key": "industry_over_15",
    "label": "Industry between 15% and 20% of the book",
    "query": "exposure_by_industry",
    "when": "exposure_share > 0.15 && exposure_share <= 0.20",
    "severity": "medium"
   }
  ],
  "blocks": [
   {
    "type": "chart",
    "key": "industry_mix",
    "guidance": "horizontal bar, share of NAV (percent), largest first, highlight the industry the story is about."
   },
   {
    "type": "table",
    "key": "industry_table",
    "guidance": "Industry, Share now (bar, percent), Change over 12 months (delta, pp, with good chosen for the story), Trend (spark of a year ago, a quarter ago, now). Highlight screened industries with a note."
   },
   {
    "type": "markdown",
    "key": "lead",
    "guidance": "Breadth, the largest exposure and the direction of the mix in two sentences, ending on what it means."
   },
   {
    "type": "insights",
    "key": "mix_points",
    "guidance": "Only if there is something the chart and table do not already say."
   }
  ],
  "layout": "free"
 },
 {
  "key": "concentration",
  "title": "Concentration and Downside",
  "purpose": "How much can one bad name hurt us?",
  "instructions": "Bottom line first: the effective number of borrowers and what losing the largest name outright would cost NAV. Evidence holds exposure_by_issuer at the as-of date and a year ago, with exposure_share and share_pct per borrower. The scenarios are computed and authoritative: borrowers (count), top5_share, top10_share, top20_share (each a fraction of the book; show it in %), hhi (sum of squared shares; the effective number of borrowers is 1 divided by hhi, round to a whole number), and the stress cases largest_loss_100, largest2_loss_50 and largest5_loss_50 (each the fraction of the book lost under that assumption; the names used are listed). NAV after a stress case is NAV times one minus the fraction; take NAV from the NAV Track Record section. The screens name_over_5 and name_over_3 are computed. For each stress case give the severity by this rule: low below 2% of NAV, medium 2% to 5%, high above 5%. Compare the top 10 share now with a year ago from the comparison data set. Put each stress case in the terms the PM will use in the room: the $M and the share of NAV lost, and whether a year of net investment income would cover it, where the Returns and Income section gives that income.",
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "1 year ago",
    "offset": {
     "years": 1
    }
   }
  ],
  "dataQueries": [
   {
    "key": "exposure_by_issuer",
    "label": "Exposure by borrower",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "groupBy": [
     "iss.entity_name"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 500
   }
  ],
  "measures": [
   {
    "query": "exposure_by_issuer",
    "alias": "share_pct",
    "expr": "round(exposure_share * 100, 2)",
    "label": "Share of book",
    "unit": "percent"
   }
  ],
  "screens": [
   {
    "key": "name_over_5",
    "label": "Borrower above 5% of the book",
    "query": "exposure_by_issuer",
    "when": "exposure_share > 0.05",
    "severity": "high"
   },
   {
    "key": "name_over_3",
    "label": "Borrower between 3% and 5% of the book",
    "query": "exposure_by_issuer",
    "when": "exposure_share > 0.03 && exposure_share <= 0.05",
    "severity": "medium"
   }
  ],
  "scenarios": [
   {
    "key": "borrowers",
    "label": "Number of borrowers",
    "query": "exposure_by_issuer",
    "expr": "1",
    "agg": "COUNT"
   },
   {
    "key": "top5_share",
    "label": "Share of the book in the 5 largest borrowers",
    "query": "exposure_by_issuer",
    "expr": "exposure_share",
    "agg": "SUM",
    "rankBy": "exposure",
    "top": 5
   },
   {
    "key": "top10_share",
    "label": "Share of the book in the 10 largest borrowers",
    "query": "exposure_by_issuer",
    "expr": "exposure_share",
    "agg": "SUM",
    "rankBy": "exposure",
    "top": 10
   },
   {
    "key": "top20_share",
    "label": "Share of the book in the 20 largest borrowers",
    "query": "exposure_by_issuer",
    "expr": "exposure_share",
    "agg": "SUM",
    "rankBy": "exposure",
    "top": 20
   },
   {
    "key": "hhi",
    "label": "Herfindahl index of borrower shares",
    "query": "exposure_by_issuer",
    "expr": "exposure_share * exposure_share",
    "agg": "SUM"
   },
   {
    "key": "largest_loss_100",
    "label": "Largest borrower written off in full",
    "query": "exposure_by_issuer",
    "expr": "exposure_share * loss",
    "agg": "SUM",
    "params": {
     "loss": 1
    },
    "rankBy": "exposure",
    "top": 1
   },
   {
    "key": "largest2_loss_50",
    "label": "Two largest borrowers lose 50% of value",
    "query": "exposure_by_issuer",
    "expr": "exposure_share * loss",
    "agg": "SUM",
    "params": {
     "loss": 0.5
    },
    "rankBy": "exposure",
    "top": 2
   },
   {
    "key": "largest5_loss_50",
    "label": "Five largest borrowers lose 50% of value",
    "query": "exposure_by_issuer",
    "expr": "exposure_share * loss",
    "agg": "SUM",
    "params": {
     "loss": 0.5
    },
    "rankBy": "exposure",
    "top": 5
   }
  ],
  "dependsOn": [
   "nav_trend"
  ],
  "blocks": [
   {
    "type": "hero",
    "key": "effective",
    "guidance": "The effective number of borrowers (1 / hhi) with the borrower count, and one sentence on what a single default would cost."
   },
   {
    "type": "chart",
    "key": "top10_chart",
    "guidance": "horizontal bar of the ten largest borrowers, share of NAV (percent), largest first."
   },
   {
    "type": "kpis",
    "key": "conc_kpis",
    "guidance": "Largest borrower, top 5, top 10 (spark or detail with a year ago)."
   },
   {
    "type": "callouts",
    "key": "stress",
    "guidance": "One per stress case: title the assumption; fields Names, NAV impact (%), NAV after ($M), What limits the damage. Severity by the rule in the instructions."
   },
   {
    "type": "table",
    "key": "top_borrowers",
    "guidance": "Only if the chart is not enough: Rank, Borrower, Exposure (usd_m), Share (bar, percent), Change vs a year ago (delta, usd_m)."
   }
  ],
  "layout": "free"
 },
 {
  "key": "loan_book",
  "title": "The Loan Book",
  "purpose": "What do we own: how senior, how floating, at what spread, and when does it come due?",
  "instructions": "Bottom line first: how senior and how floating the book is, and what a 100 bp move in base rates does to annual income. Evidence holds loan_terms (weighted by marked value: spread in bps over floating-rate loans, coupon in %), by_lien and by_rate_type (exposure and share per lien and per fixed or floating), by_pik and by_cov_lite (exposure and share deferring interest and cov-lite), and by_security (one row per security with its lien, rate type, spread, coupon and maturity). The scenarios are computed and authoritative: maturing_2027 through maturing_2032 (share of the book maturing in each year), coupon_income (annual coupon on marked value, in $), rate_up_100 and rate_down_100 (the change in annual coupon income if the base rate moves 100 bps on floating loans, in $; no floors are modelled, say so). Lead with seniority and rate mix. Show the maturity ladder by year. Show the rate sensitivity with its assumption: coupon on marked value, the base rate passes through fully, no floors and no hedges. Express the rate sensitivity also as % of NAV, with NAV from the NAV Track Record section. End on the one feature of the book the LP will care most about, and why.",
  "comparisons": [
   {
    "label": "Current"
   }
  ],
  "dataQueries": [
   {
    "key": "loan_terms",
    "label": "Weighted loan terms",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "sec.SPREAD_BPS",
      "weightField": "MARKET_VALUE",
      "alias": "wa_spread_bps"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "sec.COUPON_RATE",
      "weightField": "MARKET_VALUE",
      "alias": "wa_coupon_pct"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "FAIR_MARKET_PRICE",
      "weightField": "MARKET_VALUE",
      "alias": "wa_mark"
     }
    ],
    "limit": 1
   },
   {
    "key": "by_lien",
    "label": "Exposure by lien",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "groupBy": [
     "sec.LIEN_PRIORITY"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "sec.SPREAD_BPS",
      "weightField": "MARKET_VALUE",
      "alias": "wa_spread_bps"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 10
   },
   {
    "key": "by_rate_type",
    "label": "Exposure by rate type",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "groupBy": [
     "sec.IS_FIXED_RATE"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     }
    ],
    "limit": 5
   },
   {
    "key": "by_pik",
    "label": "Exposure deferring interest (PIK)",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "groupBy": [
     "sec.IS_DEFERRING_INTEREST"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     }
    ],
    "limit": 5
   },
   {
    "key": "by_cov_lite",
    "label": "Exposure by covenant package",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "groupBy": [
     "sec.IS_COV_LITE"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     }
    ],
    "limit": 5
   },
   {
    "key": "by_security",
    "label": "Exposure by security",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     }
    ],
    "groupBy": [
     "sec.entity_name",
     "sec.LIEN_PRIORITY",
     "sec.IS_FIXED_RATE",
     "sec.SPREAD_BPS",
     "sec.COUPON_RATE",
     "sec.MATURITY_DATE"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 500
   }
  ],
  "scenarios": [
   {
    "key": "maturing_2027",
    "label": "Share maturing in 2027 or earlier",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE < '2028-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "maturing_2028",
    "label": "Share maturing in 2028",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE >= '2028-01-01' && sec.MATURITY_DATE < '2029-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "maturing_2029",
    "label": "Share maturing in 2029",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE >= '2029-01-01' && sec.MATURITY_DATE < '2030-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "maturing_2030",
    "label": "Share maturing in 2030",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE >= '2030-01-01' && sec.MATURITY_DATE < '2031-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "maturing_2031",
    "label": "Share maturing in 2031",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE >= '2031-01-01' && sec.MATURITY_DATE < '2032-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "maturing_2032",
    "label": "Share maturing in 2032 or later",
    "query": "by_security",
    "expr": "if(sec.MATURITY_DATE >= '2032-01-01', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "coupon_income",
    "label": "Annual coupon income on marked value ($)",
    "query": "by_security",
    "expr": "exposure * sec.COUPON_RATE / 100",
    "agg": "SUM"
   },
   {
    "key": "rate_up_100",
    "label": "Change in annual coupon income, base rate +100 bps ($)",
    "query": "by_security",
    "expr": "if(sec.IS_FIXED_RATE == 'false', exposure * shift, 0)",
    "agg": "SUM",
    "params": {
     "shift": 0.01
    }
   },
   {
    "key": "rate_down_100",
    "label": "Change in annual coupon income, base rate -100 bps ($)",
    "query": "by_security",
    "expr": "if(sec.IS_FIXED_RATE == 'false', exposure * shift, 0)",
    "agg": "SUM",
    "params": {
     "shift": -0.01
    }
   }
  ],
  "dependsOn": [
   "nav_trend"
  ],
  "blocks": [
   {
    "type": "chart",
    "key": "lien_mix",
    "guidance": "pie (drawn as one segmented bar) of share by lien, percent."
   },
   {
    "type": "kpis",
    "key": "book_kpis",
    "guidance": "Floating rate, weighted spread (bps), weighted coupon, weighted mark, PIK, cov-lite."
   },
   {
    "type": "chart",
    "key": "maturities",
    "guidance": "bar of share maturing by year (percent), 2027 to 2032 in order, highlight the peak years."
   },
   {
    "type": "table",
    "key": "rates",
    "guidance": "Scenario, Annual coupon income (usd_m), Change (delta, usd_m), Change (delta, percent of NAV). Assumptions in the note."
   }
  ],
  "layout": "free"
 },
 {
  "key": "credit",
  "title": "Borrower Credit Quality",
  "purpose": "Who is in trouble, how much of NAV is it, and is it getting worse?",
  "instructions": "Bottom line first: the share of NAV on the watchlist or non-accrual, and whether leverage and coverage improved or worsened over the year. Evidence holds portfolio_credit (leverage, interest coverage and mark weighted by marked value) and borrower_credit (one row per borrower with its net leverage, interest coverage, rating, LTM EBITDA, lowest position mark and exposure, and the computed status measure), each now and a year ago, plus accrual (marked value and cost of positions by non-accrual flag, now and a year ago), non_accrual_borrowers (the borrowers with a position on non-accrual) and by_rating (exposure by rating). status is computed: Watchlist when interest coverage is below 1.5x, net leverage above 6.5x or the lowest mark below 90; Not rated when leverage or coverage is missing; otherwise Performing. A borrower in non_accrual_borrowers is Non-accrual whatever its status. The screens are computed: quote them. Lead with weighted leverage and coverage now against a year ago, and the non-accrual rate at fair value and at cost (compute each as the non-accrual row's value over the total). Then the rating mix and the watchlist: every Watchlist and Non-accrual borrower in the scorecard, with its figures now and a year ago and the EBITDA change. For each such borrower give one callout. If the watchlistNotes input is set, quote the part about that borrower under 'Portfolio Manager's view'; otherwise leave that field out. Never describe an action, restructuring or sponsor support that is not in watchlistNotes.",
  "comparisons": [
   {
    "label": "Current"
   },
   {
    "label": "1 year ago",
    "offset": {
     "years": 1
    }
   }
  ],
  "dataQueries": [
   {
    "key": "portfolio_credit",
    "label": "Weighted credit metrics",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "iss.TOTAL_NET_LEVERAGE_RATIO",
      "weightField": "MARKET_VALUE",
      "alias": "wa_net_leverage"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "iss.INTEREST_COVERAGE_RATIO",
      "weightField": "MARKET_VALUE",
      "alias": "wa_interest_coverage"
     },
     {
      "agg": "WEIGHTED_AVG",
      "field": "FAIR_MARKET_PRICE",
      "weightField": "MARKET_VALUE",
      "alias": "wa_mark"
     }
    ],
    "limit": 1
   },
   {
    "key": "borrower_credit",
    "label": "Credit metrics by borrower",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "groupBy": [
     "iss.entity_name",
     "iss.TOTAL_NET_LEVERAGE_RATIO",
     "iss.INTEREST_COVERAGE_RATIO",
     "iss.CREDIT_RATING",
     "iss.EBITDA_LTM"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "MIN",
      "field": "FAIR_MARKET_PRICE",
      "alias": "lowest_mark"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "orderBy": [
     {
      "field": "exposure",
      "dir": "desc"
     }
    ],
    "limit": 500
   },
   {
    "key": "accrual",
    "label": "Marked value and cost by accrual status",
    "start": "CONTEXT",
    "path": [
     {
      "direction": "UP",
      "domainCode": "POSITION",
      "relationshipCode": "POSITION_FUND"
     }
    ],
    "groupBy": [
     "IS_NON_ACCRUAL"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "SUM",
      "field": "POSITION_COST",
      "alias": "cost"
     },
     {
      "agg": "COUNT",
      "alias": "positions"
     }
    ],
    "limit": 5
   },
   {
    "key": "non_accrual_borrowers",
    "label": "Borrowers with a position on non-accrual",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "filters": [
     {
      "field": "IS_NON_ACCRUAL",
      "op": "eq",
      "value": true
     }
    ],
    "groupBy": [
     "iss.entity_name"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     },
     {
      "agg": "SUM",
      "field": "POSITION_COST",
      "alias": "cost"
     }
    ],
    "limit": 50
   },
   {
    "key": "by_rating",
    "label": "Exposure by borrower rating",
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
      "domainCode": "SECURITY",
      "label": "Security",
      "relationshipCode": "POSITION_SECURITY"
     },
     {
      "alias": "iss",
      "direction": "DOWN",
      "domainCode": "ISSUER",
      "from": "sec",
      "label": "Issuer",
      "relationshipCode": "SECURITY_ISSUER"
     }
    ],
    "groupBy": [
     "iss.CREDIT_RATING"
    ],
    "metrics": [
     {
      "agg": "SUM",
      "field": "MARKET_VALUE",
      "alias": "exposure"
     }
    ],
    "limit": 30
   }
  ],
  "measures": [
   {
    "query": "borrower_credit",
    "alias": "share_pct",
    "expr": "round(exposure_share * 100, 2)",
    "label": "Share of book",
    "unit": "percent"
   },
   {
    "query": "borrower_credit",
    "alias": "status",
    "expr": "if(isnull(iss.TOTAL_NET_LEVERAGE_RATIO) || isnull(iss.INTEREST_COVERAGE_RATIO), 'Not rated', if(iss.INTEREST_COVERAGE_RATIO < 1.5 || iss.TOTAL_NET_LEVERAGE_RATIO > 6.5 || lowest_mark < 90, 'Watchlist', 'Performing'))",
    "label": "Status"
   },
   {
    "query": "by_rating",
    "alias": "share_pct",
    "expr": "round(exposure_share * 100, 1)",
    "label": "Share of book",
    "unit": "percent"
   }
  ],
  "screens": [
   {
    "key": "coverage_below_1_5",
    "label": "Interest coverage below 1.5x",
    "query": "borrower_credit",
    "when": "iss.INTEREST_COVERAGE_RATIO < 1.5",
    "severity": "high"
   },
   {
    "key": "leverage_above_6_5",
    "label": "Net leverage above 6.5x",
    "query": "borrower_credit",
    "when": "iss.TOTAL_NET_LEVERAGE_RATIO > 6.5",
    "severity": "medium"
   },
   {
    "key": "mark_below_90",
    "label": "A position marked below 90",
    "query": "borrower_credit",
    "when": "lowest_mark < 90",
    "severity": "high"
   },
   {
    "key": "ccc_rated",
    "label": "Rated CCC+ or below",
    "query": "borrower_credit",
    "when": "iss.CREDIT_RATING == 'CCC_PLUS' || iss.CREDIT_RATING == 'CCC' || iss.CREDIT_RATING == 'CC' || iss.CREDIT_RATING == 'C' || iss.CREDIT_RATING == 'D'",
    "severity": "high"
   }
  ],
  "scenarios": [
   {
    "key": "watchlist_share",
    "label": "Share of the book on the watchlist",
    "query": "borrower_credit",
    "expr": "if(status == 'Watchlist', exposure_share, 0)",
    "agg": "SUM"
   },
   {
    "key": "watchlist_count",
    "label": "Borrowers on the watchlist",
    "query": "borrower_credit",
    "expr": "if(status == 'Watchlist', 1, 0)",
    "agg": "SUM"
   }
  ],
  "blocks": [
   {
    "type": "hero",
    "key": "watch",
    "guidance": "Share of NAV on the watchlist or non-accrual and how many borrowers, with one sentence on the direction of leverage and coverage and what it means."
   },
   {
    "type": "kpis",
    "key": "credit_kpis",
    "guidance": "Weighted net leverage (good \"down\"), weighted coverage, non-accrual at fair value and at cost, weighted mark; detail a year ago."
   },
   {
    "type": "scorecard",
    "key": "watchlist",
    "statusColumn": "Status",
    "guidance": "Borrower, Share (percent), Net leverage (multiple), Change in leverage (delta, multiple, good \"down\"), Coverage (multiple), EBITDA change (delta, percent), Lowest mark (number), Status. Non-accrual first. Highlight the non-accrual with a note."
   },
   {
    "type": "chart",
    "key": "ratings",
    "guidance": "bar of share by rating in scale order (B+, B, B-, CCC+, CCC), percent, highlight CCC+ and below."
   },
   {
    "type": "callouts",
    "key": "credit_notes",
    "guidance": "Only when there is more to say than the scorecard shows, one per problem credit, with the Portfolio Manager's view only from watchlistNotes."
   }
  ],
  "layout": "free"
 },
 {
  "key": "limits",
  "title": "Limits and Liquidity",
  "purpose": "Are we inside every limit, and can we fund what we have promised?",
  "instructions": "Bottom line first: inside every limit or not, the tightest limit with its headroom, and whether the fund can meet its unfunded commitments. Evidence holds fund_liquidity (the fund's undrawn investor commitments, credit line headroom, unfunded commitments to borrowers and total debt, with liquidity_coverage as a measure: undrawn commitments plus credit line headroom over unfunded borrower commitments). Then call list_compliance_rules for anchorDomainCode FUND, and evaluate_compliance_rule for each active rule at the report as-of date. Use only results for this fund (match by its id or code, never by name). For each rule give the current value, the limit and the headroom; Status is 'Within limit' or 'Breach' only from the evaluation result, otherwise 'Not evaluated'. Order by headroom, tightest first, and name the tightest limit in the lead with its headroom. Where a rule tests the same thing as an earlier section (an industry or a single-borrower share), check its current value against that section and use the rule's value. If the tools return no rules for this fund, leave the limits table out and say in the lead that no fund limits are monitored in this report.",
  "agentic": {
   "enabled": true,
   "maxRounds": 8
  },
  "dataQueries": [
   {
    "key": "fund_liquidity",
    "label": "Fund liquidity",
    "start": "CONTEXT",
    "path": [],
    "includeAnchor": true,
    "select": [
     "FUND_UNDRAWN_COMMITMENTS",
     "FUND_CREDIT_LINE_HEADROOM",
     "FUND_UNFUNDED_BORROWER_COMMITMENTS",
     "TOTAL_DEBT"
    ],
    "limit": 1
   }
  ],
  "measures": [
   {
    "query": "fund_liquidity",
    "alias": "liquidity_coverage",
    "expr": "round((FUND_UNDRAWN_COMMITMENTS + FUND_CREDIT_LINE_HEADROOM) / FUND_UNFUNDED_BORROWER_COMMITMENTS, 1)",
    "label": "Liquidity cover of unfunded commitments",
    "unit": "multiple"
   }
  ],
  "dependsOn": [
   "allocation",
   "concentration"
  ],
  "blocks": [
   {
    "type": "scorecard",
    "key": "limits_table",
    "statusColumn": "Status",
    "guidance": "Limit, Current (percent), Limit (percent), Headroom (bar, pp), Status, tightest first. Highlight the tightest with a note."
   },
   {
    "type": "kpis",
    "key": "liquidity",
    "guidance": "Undrawn commitments, credit line headroom, unfunded borrower commitments, liquidity cover (multiple), fund-level debt."
   },
   {
    "type": "markdown",
    "key": "lead",
    "guidance": "All within or not, the tightest limit with its headroom, liquidity cover."
   }
  ],
  "layout": "free"
 },
 {
  "key": "lp_qa",
  "title": "What the LP Will Ask You",
  "purpose": "What will a careful LP press on, and what is your answer?",
  "instructions": "Write the six to eight questions a careful allocator will press on after hearing this story, hardest first, about the fund itself: returns and how much is income, whether income pays the distribution, the problem credits and the non-accrual, the largest concentration and the tightest limit, fund-level leverage, the direction of marks, rate sensitivity, maturities, and liquidity. For each, give the PM the answer to say in the room: two or three sentences in the firm's voice (\"we\"), leading with the answer, with figures from the sections above. Where the honest answer is uncomfortable, give it straight and follow it with the mitigant the data shows; the PM should never be surprised in the room. For a problem credit, give the Portfolio Manager's view only if the credit section quotes one. At most one question may cover something this report does not show; answer it plainly that it is not part of this report, without promising when it will be provided. Never ask about our data, systems or reporting.",
  "dataQueries": [],
  "dependsOn": [
   "nav_trend",
   "returns",
   "drivers",
   "allocation",
   "concentration",
   "loan_book",
   "credit",
   "limits"
  ],
  "blocks": [
   {
    "type": "callouts",
    "key": "questions",
    "title": "Questions and your answers",
    "guidance": "title is the question, as the LP would ask it. severity info. fields: Your answer (what to say, leading with the answer), Evidence (the figures and the section they come from)."
   }
  ]
 },
 {
  "key": "data_room",
  "title": "Appendix: Data Room Readiness (internal, remove before sending)",
  "purpose": "What will a diligent LP ask for that we cannot yet show, and what do we load to close it?",
  "instructions": "This is the only section that discusses data, and it is for you and the team, not the LP. Check each item an LP data room is expected to hold against the sections already written: net IRR, TVPI, DPI, commitments, called and distributed capital, capital account cash flows by investor, portfolio income and yield, management fee, carry and expenses, coupon or spread, rate floors, maturity, seniority, ratings, non-accrual and PIK, borrower leverage and interest coverage, covenant headroom, sponsor, fund credit facility and borrowing base, cash, benchmark or peer returns. Status is \"In this report\" when an earlier section shows it. For the rest call get_data_coverage for the entity type and give \"Defined but not loaded\" or \"Not defined\". get_data_coverage counts every record of that type on the platform, not this fund, so never quote its percentages. Then the five that matter most to an LP conversation, each as \"Recommended: <what to load>\" with the section it would unlock.",
  "agentic": {
   "enabled": true,
   "maxRounds": 8
  },
  "dataQueries": [],
  "blocks": [
   {
    "type": "table",
    "key": "readiness",
    "title": "Data room checklist",
    "guidance": "Columns: Item, Status, Why an LP asks. Not defined and Defined but not loaded first."
   },
   {
    "type": "markdown",
    "key": "next_steps",
    "title": "Highest-value additions",
    "guidance": "Five bullets, each starting \"Recommended:\"."
   }
  ],
  "dependsOn": [
   "nav_trend",
   "returns",
   "drivers",
   "allocation",
   "concentration",
   "loan_book",
   "credit",
   "limits"
  ]
 }
]$s$::jsonb,
    updated_at = NOW()
WHERE narrative_code = 'FUND_LP_PORTFOLIO_REVIEW';

UPDATE public.dashboard_templates
SET data_queries = $dq$[
 {
  "filters": [
   {
    "field": "MARKET_VALUE",
    "op": "gte",
    "param": "minValue"
   }
  ],
  "key": "kpis",
  "label": "Position totals",
  "metrics": [
   {
    "agg": "COUNT",
    "alias": "positions"
   },
   {
    "agg": "SUM",
    "alias": "total_mv",
    "field": "MARKET_VALUE"
   },
   {
    "agg": "AVG",
    "alias": "avg_mv",
    "field": "MARKET_VALUE"
   }
  ],
  "path": [
   {
    "direction": "DOWN",
    "includeStart": true,
    "recursive": true,
    "relationshipCode": "FUND_PARENT"
   },
   {
    "direction": "UP",
    "domainCode": "POSITION",
    "relationshipCode": "POSITION_FUND"
   }
  ],
  "start": "CONTEXT"
 },
 {
  "filters": [
   {
    "field": "MARKET_VALUE",
    "op": "gte",
    "param": "minValue"
   }
  ],
  "groupBy": [
   "iss.MOODYS_INDUSTRY_CODE"
  ],
  "key": "by_industry",
  "label": "Market value by Moody's industry",
  "limit": 50,
  "lookups": [
   {
    "alias": "sec",
    "direction": "DOWN",
    "domainCode": "SECURITY",
    "label": "Security",
    "relationshipCode": "POSITION_SECURITY"
   },
   {
    "alias": "iss",
    "from": "sec",
    "direction": "DOWN",
    "domainCode": "ISSUER",
    "relationshipCode": "SECURITY_ISSUER",
    "label": "Issuer"
   }
  ],
  "metrics": [
   {
    "agg": "SUM",
    "alias": "total_mv",
    "field": "MARKET_VALUE"
   },
   {
    "agg": "COUNT",
    "alias": "positions"
   }
  ],
  "orderBy": [
   {
    "dir": "desc",
    "field": "total_mv"
   }
  ],
  "path": [
   {
    "direction": "DOWN",
    "includeStart": true,
    "recursive": true,
    "relationshipCode": "FUND_PARENT"
   },
   {
    "direction": "UP",
    "domainCode": "POSITION",
    "relationshipCode": "POSITION_FUND"
   }
  ],
  "start": "CONTEXT"
 },
 {
  "filters": [
   {
    "field": "MARKET_VALUE",
    "op": "gte",
    "param": "minValue"
   }
  ],
  "grid": true,
  "key": "positions",
  "label": "Positions",
  "lookups": [
   {
    "alias": "sec",
    "direction": "DOWN",
    "domainCode": "SECURITY",
    "label": "Security",
    "relationshipCode": "POSITION_SECURITY"
   },
   {
    "alias": "iss",
    "direction": "DOWN",
    "domainCode": "ISSUER",
    "from": "sec",
    "label": "Issuer",
    "relationshipCode": "SECURITY_ISSUER"
   }
  ],
  "orderBy": [
   {
    "dir": "desc",
    "field": "MARKET_VALUE"
   }
  ],
  "path": [
   {
    "direction": "DOWN",
    "includeStart": true,
    "recursive": true,
    "relationshipCode": "FUND_PARENT"
   },
   {
    "direction": "UP",
    "domainCode": "POSITION",
    "relationshipCode": "POSITION_FUND"
   }
  ],
  "select": [
   "MARKET_VALUE",
   "sec.entity_name",
   "iss.MOODYS_INDUSTRY_CODE",
   "iss.entity_name"
  ],
  "start": "CONTEXT"
 }
]$dq$::jsonb,
    html_template = $html$<div style="padding:8px 4px">
  <div id="kpis" style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px"></div>
  <h4 style="margin:8px 0">Market value by security industry</h4>
  <div id="industry"></div>
  <div id="note" style="font-size:12px;color:#888;margin-top:8px"></div>
</div>
<script>
tapestr.onData(function (p) {
  var d = p.data || {};
  var k = d.kpis && d.kpis.rows && d.kpis.rows[0] || {};
  function card(label, value) {
    return '<div style="border:1px solid #e5e7eb;border-radius:6px;padding:10px 16px;min-width:160px"><div style="font-size:11px;color:#666">' + tapestr.esc(label) + '</div><div style="font-size:22px;font-weight:600">' + tapestr.esc(value) + '</div></div>';
  }
  document.getElementById('kpis').innerHTML =
    card('Positions', tapestr.fmt.number(k.positions || 0, 0)) +
    card('Total market value', tapestr.fmt.currency(k.total_mv || 0)) +
    card('Average position', tapestr.fmt.currency(k.avg_mv || 0));
  var q = d.by_industry;
  var el = document.getElementById('industry');
  if (!q || q.error) { el.textContent = q && q.error ? q.error : 'No data'; return; }
  var items = q.rows.map(function (r) { return { label: r['iss.MOODYS_INDUSTRY_CODE'] || '(none)', value: r.total_mv }; });
  el.innerHTML = items.length ? tapestr.charts.bar(items.slice(0, 12), { width: 640 }) : 'No securities';
  document.getElementById('note').textContent = 'As of ' + (p.params.asOfDate || 'today') + '. Position grid below.';
});
</script>$html$,
    updated_at = NOW()
WHERE dashboard_code = 'FUND_POSITIONS';

NOTIFY pgrst, 'reload schema';
