-- Shipped report templates (shared by every client). Written from
-- packages/graphql/src/lib/report-engine/templates/*.json by template-seed.ts; do not edit by hand.
-- A template already in the database is left as it is, so a designer's changes survive a re-seed.

-- COMPANY_TEAR_SHEET: Company tear sheet
INSERT INTO public.report_templates (client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, definition, version)
SELECT NULL, 'COMPANY_TEAR_SHEET', 'Company tear sheet', 'A portfolio company on one sheet, with the figures behind it: profile and deal, headline credit figures, a quarter-over-quarter chart of revenue and EBITDA, facilities and our hold, covenant cushion, eight quarters of results and covenant tests, and our positions by fund. Figures read from records are live formulas the Tapestrai add-in refreshes: type another company in Record on Live settings and the workbook reads that company, its facilities table keeping room for up to six. Worked-out columns and totals are live Excel formulas over them.', 'ISSUER', ARRAY[]::TEXT[], 'workbook', $definition${
  "code": "COMPANY_TEAR_SHEET",
  "name": "Company tear sheet",
  "description": "A portfolio company on one sheet, with the figures behind it: profile and deal, headline credit figures, a quarter-over-quarter chart of revenue and EBITDA, facilities and our hold, covenant cushion, eight quarters of results and covenant tests, and our positions by fund. Figures read from records are live formulas the Tapestrai add-in refreshes: type another company in Record on Live settings and the workbook reads that company, its facilities table keeping room for up to six. Worked-out columns and totals are live Excel formulas over them.",
  "domainCode": "ISSUER",
  "canvas": "workbook",
  "tap": true,
  "followRecord": true,
  "theme": {
    "family": "Carlito"
  },
  "page": {
    "width": 792,
    "height": 612,
    "margin": {
      "top": 36,
      "right": 36,
      "bottom": 36,
      "left": 36
    }
  },
  "footer": {
    "left": "Company tear sheet · {{ SUBJECT_NAME }} · As of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}"
  },
  "queries": [
    {
      "key": "company",
      "label": "The company",
      "start": "CONTEXT",
      "includeAnchor": true,
      "path": [],
      "select": [
        "entity_code",
        "entity_name",
        "ISSUER_LEGAL_NAME",
        "SECTOR",
        "COUNTRY_OF_DOMICILE",
        "MOODYS_INDUSTRY_CODE"
      ]
    },
    {
      "key": "deal",
      "label": "Deals with the company",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "DEAL_ISSUER",
          "domainCode": "DEAL"
        }
      ],
      "lookups": [
        {
          "alias": "sp",
          "direction": "DOWN",
          "relationshipCode": "DEAL_SPONSOR",
          "domainCode": "SPONSOR",
          "label": "Sponsor"
        }
      ],
      "select": [
        "entity_id",
        "entity_code",
        "entity_name",
        "sp.entity_id",
        "sp.entity_name",
        "DEAL_DESCRIPTION",
        "DEAL_STAGE",
        "DEAL_STRATEGY",
        "DEAL_TEAM",
        "DEAL_TARGET_CLOSE_DATE",
        "DEAL_MATURITY_DATE",
        "DEAL_FACILITY_SIZE",
        "DEAL_PRICING_SUMMARY",
        "DEAL_OID_PRICE",
        "DEAL_ALL_IN_YIELD",
        "DEAL_EBITDA",
        "DEAL_LEVERAGE_SENIOR",
        "DEAL_LEVERAGE_TOTAL",
        "SERVICING_RATING",
        "SERVICING_MARK",
        "SERVICING_MARK_DATE"
      ],
      "orderBy": [
        {
          "field": "DEAL_TARGET_CLOSE_DATE",
          "dir": "desc"
        }
      ]
    },
    {
      "key": "tranches",
      "label": "Facilities",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "DEAL_ISSUER",
          "domainCode": "DEAL"
        },
        {
          "direction": "UP",
          "relationshipCode": "TRANCHE_DEAL",
          "domainCode": "DEAL_TRANCHE"
        }
      ],
      "select": [
        "entity_id",
        "entity_code",
        "entity_name",
        "TRANCHE_RANK",
        "TRANCHE_SENIORITY",
        "TRANCHE_PRICING",
        "TRANCHE_CALL_PROTECTION",
        "TRANCHE_SIZE",
        "TRANCHE_HOLD_AMOUNT"
      ],
      "orderBy": [
        {
          "field": "TRANCHE_RANK",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "financials",
      "label": "Reported quarters, latest first",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "STATEMENT_ISSUER",
          "domainCode": "STATEMENT_PERIOD"
        }
      ],
      "filters": [
        {
          "field": "STATEMENT_END",
          "op": "lte",
          "param": "asOfDate"
        }
      ],
      "select": [
        "entity_id",
        "entity_code",
        "entity_name",
        "STATEMENT_END",
        "STATEMENT_REVENUE",
        "STATEMENT_COGS",
        "STATEMENT_SM",
        "STATEMENT_RD",
        "STATEMENT_GA",
        "STATEMENT_INTEREST",
        "STATEMENT_DEBT",
        "STATEMENT_CASH",
        "STATEMENT_COV_NET_LEVERAGE",
        "STATEMENT_COV_NET_LEVERAGE_LIMIT",
        "STATEMENT_COV_INTEREST_COVERAGE",
        "STATEMENT_COV_INTEREST_COVERAGE_LIMIT",
        "STATEMENT_COV_LIQUIDITY",
        "STATEMENT_COV_LIQUIDITY_LIMIT"
      ],
      "orderBy": [
        {
          "field": "STATEMENT_END",
          "dir": "desc"
        }
      ],
      "limit": 8
    },
    {
      "key": "ltm",
      "label": "Last four reported quarters",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "STATEMENT_ISSUER",
          "domainCode": "STATEMENT_PERIOD"
        }
      ],
      "filters": [
        {
          "field": "STATEMENT_END",
          "op": "lte",
          "param": "asOfDate"
        }
      ],
      "select": [
        "entity_id",
        "entity_code",
        "STATEMENT_END",
        "STATEMENT_REVENUE",
        "STATEMENT_COGS",
        "STATEMENT_SM",
        "STATEMENT_RD",
        "STATEMENT_GA"
      ],
      "orderBy": [
        {
          "field": "STATEMENT_END",
          "dir": "desc"
        }
      ],
      "limit": 4
    },
    {
      "key": "positions",
      "label": "Our booked positions",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "SECURITY_ISSUER",
          "domainCode": "SECURITY"
        },
        {
          "direction": "UP",
          "relationshipCode": "POSITION_SECURITY",
          "domainCode": "POSITION"
        }
      ],
      "lookups": [
        {
          "alias": "fund",
          "direction": "DOWN",
          "relationshipCode": "POSITION_FUND",
          "domainCode": "FUND",
          "label": "Fund"
        },
        {
          "alias": "sec",
          "direction": "DOWN",
          "relationshipCode": "POSITION_SECURITY",
          "domainCode": "SECURITY",
          "label": "Security"
        }
      ],
      "select": [
        "entity_id",
        "entity_code",
        "entity_name",
        "fund.entity_id",
        "fund.entity_name",
        "sec.entity_id",
        "sec.entity_name",
        "FUNDED_PAR_AMOUNT",
        "UNFUNDED_COMMITMENT_AMOUNT",
        "MARKET_VALUE"
      ],
      "filters": [
        {
          "field": "POSITION_IS_HYPOTHETICAL",
          "op": "neq",
          "value": true
        }
      ]
    }
  ],
  "names": [
    {
      "name": "LATEST_END",
      "label": "Latest reported quarter",
      "formula": "MAX(financials.STATEMENT_END)",
      "format": "quarter"
    },
    {
      "name": "LTM_REVENUE",
      "label": "Revenue, last four quarters",
      "formula": "SUM(ltm.STATEMENT_REVENUE)",
      "format": "usd_m"
    },
    {
      "name": "LTM_EBITDA",
      "label": "EBITDA, last four quarters",
      "formula": "SUM(ltm.STATEMENT_REVENUE) - SUM(ltm.STATEMENT_COGS) - SUM(ltm.STATEMENT_SM) - SUM(ltm.STATEMENT_RD) - SUM(ltm.STATEMENT_GA)",
      "format": "usd_m"
    },
    {
      "name": "LTM_MARGIN",
      "label": "EBITDA margin, last four quarters",
      "formula": "LTM_EBITDA / LTM_REVENUE",
      "format": "ratio_pct:1"
    },
    {
      "name": "NET_DEBT",
      "label": "Net debt at the latest quarter",
      "formula": "financials.STATEMENT_DEBT - financials.STATEMENT_CASH",
      "format": "usd_m"
    },
    {
      "name": "FAIR_VALUE",
      "label": "Our positions at fair value",
      "formula": "SUM(positions.MARKET_VALUE)",
      "format": "usd_m"
    },
    {
      "name": "FUNDED_PAR",
      "label": "Our funded par",
      "formula": "SUM(positions.FUNDED_PAR_AMOUNT)",
      "format": "usd_m"
    },
    {
      "name": "LEVERAGE_CUSHION",
      "label": "Net leverage cushion",
      "formula": "1 - financials.STATEMENT_COV_NET_LEVERAGE / financials.STATEMENT_COV_NET_LEVERAGE_LIMIT",
      "format": "ratio_pct:1"
    },
    {
      "name": "COVERAGE_CUSHION",
      "label": "Interest coverage cushion",
      "formula": "financials.STATEMENT_COV_INTEREST_COVERAGE / financials.STATEMENT_COV_INTEREST_COVERAGE_LIMIT - 1",
      "format": "ratio_pct:1"
    }
  ],
  "checks": [
    {
      "key": "ltm_quarters",
      "label": "four reported quarters make up the last-twelve-month figures",
      "formula": "COUNT(ltm.STATEMENT_END) - 4",
      "tolerance": 0,
      "format": "int"
    },
    {
      "key": "hold_within_facility",
      "label": "our hold is no larger than the facilities",
      "formula": "IF(SUM(tranches.TRANCHE_HOLD_AMOUNT) > SUM(tranches.TRANCHE_SIZE), SUM(tranches.TRANCHE_HOLD_AMOUNT) - SUM(tranches.TRANCHE_SIZE), 0)",
      "tolerance": 0,
      "format": "usd_m"
    }
  ],
  "body": [
    {
      "kind": "sheet",
      "name": "Tear sheet",
      "tabColor": "1B3A4B",
      "freezeHeader": false,
      "blocks": [
        {
          "kind": "heading",
          "text": "{{ SUBJECT_NAME }}",
          "level": 1
        },
        {
          "kind": "paragraph",
          "text": "{{ COALESCE(company.SECTOR, \"Sector not recorded\") }} · Sponsor {{ COALESCE(deal.sp.entity_name, \"not recorded\") }} · {{ COALESCE(deal.DEAL_DESCRIPTION, \"No deal description\") }}. Latest financials {{ LATEST_END | quarter }}; as of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}.",
          "tone": "muted"
        },
        {
          "kind": "kpis",
          "items": [
            {
              "label": "Our fair value",
              "value": "FAIR_VALUE",
              "format": "usd_m"
            },
            {
              "label": "LTM revenue",
              "value": "LTM_REVENUE",
              "format": "usd_m"
            },
            {
              "label": "LTM EBITDA",
              "value": "LTM_EBITDA",
              "format": "usd_m"
            },
            {
              "label": "EBITDA margin",
              "value": "LTM_MARGIN",
              "format": "ratio_pct:1"
            },
            {
              "label": "Net leverage",
              "value": "financials.STATEMENT_COV_NET_LEVERAGE",
              "format": "x"
            },
            {
              "label": "Interest coverage",
              "value": "financials.STATEMENT_COV_INTEREST_COVERAGE",
              "format": "x"
            }
          ]
        },
        {
          "kind": "kpis",
          "items": [
            {
              "label": "Funded par",
              "value": "FUNDED_PAR",
              "format": "usd_m"
            },
            {
              "label": "Latest mark",
              "value": "deal.SERVICING_MARK",
              "format": "num:2"
            },
            {
              "label": "Net debt",
              "value": "NET_DEBT",
              "format": "usd_m"
            },
            {
              "label": "Leverage cushion",
              "value": "LEVERAGE_CUSHION",
              "format": "ratio_pct:1"
            },
            {
              "label": "Coverage cushion",
              "value": "COVERAGE_CUSHION",
              "format": "ratio_pct:1"
            },
            {
              "label": "Liquidity",
              "value": "financials.STATEMENT_COV_LIQUIDITY",
              "format": "usd_m"
            }
          ]
        },
        {
          "kind": "lines",
          "caption": "Company and deal",
          "columnHeader": "",
          "empty": "No deal is recorded with this company.",
          "lines": [
            {
              "label": "Deal",
              "value": "deal.entity_name",
              "format": "text"
            },
            {
              "label": "Strategy",
              "value": "deal.DEAL_STRATEGY",
              "format": "words"
            },
            {
              "label": "Closed",
              "value": "deal.DEAL_TARGET_CLOSE_DATE",
              "format": "date"
            },
            {
              "label": "Maturity",
              "value": "deal.DEAL_MATURITY_DATE",
              "format": "date"
            },
            {
              "label": "Pricing",
              "value": "deal.DEAL_PRICING_SUMMARY",
              "format": "text"
            },
            {
              "label": "All-in yield at close",
              "value": "deal.DEAL_ALL_IN_YIELD",
              "format": "pct:2"
            },
            {
              "label": "Total leverage at close",
              "value": "deal.DEAL_LEVERAGE_TOTAL",
              "format": "x:1"
            },
            {
              "label": "Internal rating",
              "value": "deal.SERVICING_RATING",
              "format": "text"
            }
          ]
        },
        {
          "kind": "chart",
          "type": "column",
          "caption": "Revenue and EBITDA by quarter",
          "from": "financials",
          "category": "STATEMENT_END",
          "categoryFormat": "quarter",
          "order": "category",
          "dir": "asc",
          "series": [
            {
              "label": "Revenue",
              "value": "SUM(STATEMENT_REVENUE)",
              "format": "usd_m"
            },
            {
              "label": "EBITDA",
              "value": "SUM(STATEMENT_REVENUE) - SUM(STATEMENT_COGS) - SUM(STATEMENT_SM) - SUM(STATEMENT_RD) - SUM(STATEMENT_GA)",
              "format": "usd_m"
            }
          ],
          "axisFormat": "usd_m:0",
          "labels": false,
          "beside": true,
          "empty": "No reported quarters to chart."
        },
        {
          "kind": "table",
          "caption": "Facilities and our hold",
          "from": "tranches",
          "reserve": 6,
          "columns": [
            {
              "header": "Facility",
              "width": 230,
              "value": "entity_name"
            },
            {
              "header": "Seniority",
              "width": 140,
              "value": "TRANCHE_SENIORITY"
            },
            {
              "header": "Pricing",
              "width": 150,
              "value": "TRANCHE_PRICING"
            },
            {
              "header": "Size ($)",
              "width": 100,
              "align": "right",
              "value": "TRANCHE_SIZE",
              "format": "usd",
              "total": "SUM(TRANCHE_SIZE)"
            },
            {
              "header": "Our hold ($)",
              "width": 100,
              "align": "right",
              "value": "TRANCHE_HOLD_AMOUNT",
              "format": "usd",
              "total": "SUM(TRANCHE_HOLD_AMOUNT)"
            },
            {
              "header": "Hold share",
              "width": 80,
              "align": "right",
              "value": "TRANCHE_HOLD_AMOUNT / TRANCHE_SIZE",
              "format": "ratio_pct:1",
              "total": "SUM(TRANCHE_HOLD_AMOUNT) / SUM(TRANCHE_SIZE)"
            }
          ],
          "total": {
            "label": "All facilities"
          },
          "empty": "No facilities are recorded for this company's deals."
        },
        {
          "kind": "check",
          "key": "hold_within_facility"
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Financials",
      "blocks": [
        {
          "kind": "heading",
          "text": "Quarterly results to {{ LATEST_END | quarter }}",
          "level": 1
        },
        {
          "kind": "table",
          "caption": "Results by quarter",
          "from": "financials",
          "sort": [
            {
              "by": "STATEMENT_END",
              "dir": "asc"
            }
          ],
          "columns": [
            {
              "header": "Quarter",
              "width": 70,
              "value": "STATEMENT_END",
              "format": "quarter"
            },
            {
              "header": "Revenue",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_REVENUE",
              "format": "usd_m"
            },
            {
              "header": "Cost of revenue",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COGS",
              "format": "usd_m"
            },
            {
              "header": "Gross profit",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_REVENUE - STATEMENT_COGS",
              "format": "usd_m"
            },
            {
              "header": "Sales and marketing",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_SM",
              "format": "usd_m"
            },
            {
              "header": "R&D",
              "width": 70,
              "align": "right",
              "value": "STATEMENT_RD",
              "format": "usd_m"
            },
            {
              "header": "G&A",
              "width": 70,
              "align": "right",
              "value": "STATEMENT_GA",
              "format": "usd_m"
            },
            {
              "header": "EBITDA",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_REVENUE - STATEMENT_COGS - STATEMENT_SM - STATEMENT_RD - STATEMENT_GA",
              "format": "usd_m"
            },
            {
              "header": "EBITDA margin",
              "width": 70,
              "align": "right",
              "value": "(STATEMENT_REVENUE - STATEMENT_COGS - STATEMENT_SM - STATEMENT_RD - STATEMENT_GA) / STATEMENT_REVENUE",
              "format": "ratio_pct:1"
            },
            {
              "header": "Interest expense",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_INTEREST",
              "format": "usd_m"
            }
          ],
          "empty": "No reported financials are on file for this company."
        },
        {
          "kind": "check",
          "key": "ltm_quarters"
        },
        {
          "kind": "table",
          "caption": "Debt and cash by quarter",
          "from": "financials",
          "sort": [
            {
              "by": "STATEMENT_END",
              "dir": "asc"
            }
          ],
          "columns": [
            {
              "header": "Quarter",
              "width": 70,
              "value": "STATEMENT_END",
              "format": "quarter"
            },
            {
              "header": "Term debt",
              "width": 90,
              "align": "right",
              "value": "STATEMENT_DEBT",
              "format": "usd_m"
            },
            {
              "header": "Cash",
              "width": 90,
              "align": "right",
              "value": "STATEMENT_CASH",
              "format": "usd_m"
            },
            {
              "header": "Net debt",
              "width": 90,
              "align": "right",
              "value": "STATEMENT_DEBT - STATEMENT_CASH",
              "format": "usd_m"
            }
          ],
          "empty": "No balance sheet figures are on file for this company."
        },
        {
          "kind": "table",
          "caption": "Covenant tests by quarter",
          "from": "financials",
          "where": "NOT(ISBLANK(STATEMENT_COV_NET_LEVERAGE_LIMIT))",
          "sort": [
            {
              "by": "STATEMENT_END",
              "dir": "asc"
            }
          ],
          "columns": [
            {
              "header": "Quarter",
              "width": 70,
              "value": "STATEMENT_END",
              "format": "quarter"
            },
            {
              "header": "Net leverage",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_NET_LEVERAGE",
              "format": "x"
            },
            {
              "header": "Leverage maximum",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_NET_LEVERAGE_LIMIT",
              "format": "x"
            },
            {
              "header": "Leverage cushion",
              "width": 80,
              "align": "right",
              "value": "1 - STATEMENT_COV_NET_LEVERAGE / STATEMENT_COV_NET_LEVERAGE_LIMIT",
              "format": "ratio_pct:1"
            },
            {
              "header": "Interest coverage",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_INTEREST_COVERAGE",
              "format": "x"
            },
            {
              "header": "Coverage minimum",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_INTEREST_COVERAGE_LIMIT",
              "format": "x"
            },
            {
              "header": "Coverage cushion",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_INTEREST_COVERAGE / STATEMENT_COV_INTEREST_COVERAGE_LIMIT - 1",
              "format": "ratio_pct:1"
            },
            {
              "header": "Liquidity",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_LIQUIDITY",
              "format": "usd_m"
            },
            {
              "header": "Liquidity minimum",
              "width": 80,
              "align": "right",
              "value": "STATEMENT_COV_LIQUIDITY_LIMIT",
              "format": "usd_m"
            }
          ],
          "empty": "No covenant tests are reported for this company."
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Positions",
      "blocks": [
        {
          "kind": "table",
          "caption": "Our positions by security",
          "from": "positions",
          "sort": [
            {
              "by": "MARKET_VALUE",
              "dir": "desc"
            }
          ],
          "groupBy": {
            "value": "sec.entity_name",
            "blank": "Security not recorded",
            "sortBy": "SUM(MARKET_VALUE)",
            "dir": "desc",
            "subtotals": "always"
          },
          "columns": [
            {
              "header": "Fund",
              "width": 240,
              "value": "fund.entity_name"
            },
            {
              "header": "Funded par ($)",
              "width": 110,
              "align": "right",
              "value": "FUNDED_PAR_AMOUNT",
              "format": "usd",
              "total": "SUM(FUNDED_PAR_AMOUNT)"
            },
            {
              "header": "Unfunded ($)",
              "width": 100,
              "align": "right",
              "value": "UNFUNDED_COMMITMENT_AMOUNT",
              "format": "usd",
              "total": "SUM(UNFUNDED_COMMITMENT_AMOUNT)"
            },
            {
              "header": "Fair value ($)",
              "width": 110,
              "align": "right",
              "value": "MARKET_VALUE",
              "format": "usd",
              "total": "SUM(MARKET_VALUE)"
            },
            {
              "header": "Share of our fair value",
              "width": 100,
              "align": "right",
              "value": "MARKET_VALUE / FAIR_VALUE",
              "format": "ratio_pct:1",
              "total": "SUM(MARKET_VALUE) / FAIR_VALUE"
            }
          ],
          "total": {
            "label": "All our positions"
          },
          "empty": "We hold no booked positions in this company's securities. Proposed allocations (hypothetical positions) are left out."
        }
      ]
    }
  ]
}$definition$::jsonb, 1
WHERE NOT EXISTS (SELECT 1 FROM public.report_templates WHERE client_id IS NULL AND template_code = 'COMPANY_TEAR_SHEET');

INSERT INTO public.report_template_versions (template_id, version, definition, note)
SELECT t.id, 1, t.definition, 'Shipped template' FROM public.report_templates t
WHERE t.client_id IS NULL AND t.template_code = 'COMPANY_TEAR_SHEET'
  AND NOT EXISTS (SELECT 1 FROM public.report_template_versions v WHERE v.template_id = t.id AND v.version = 1);

-- FUND_BACKING_BOOK: Fund backing book
INSERT INTO public.report_templates (client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, definition, version)
SELECT NULL, 'FUND_BACKING_BOOK', 'Fund backing book', 'The figures behind a fund''s quarterly report as an Excel workbook: a summary, the statements, holdings by industry with subtotals, commitments, partners'' capital and capital activity. Totals are live Excel formulas over the rows.', 'FUND', ARRAY[]::TEXT[], 'workbook', $definition${
  "code": "FUND_BACKING_BOOK",
  "name": "Fund backing book",
  "description": "The figures behind a fund's quarterly report as an Excel workbook: a summary, the statements, holdings by industry with subtotals, commitments, partners' capital and capital activity. Totals are live Excel formulas over the rows.",
  "domainCode": "FUND",
  "canvas": "workbook",
  "theme": {
    "family": "Carlito"
  },
  "page": {
    "width": 792,
    "height": 612,
    "margin": {
      "top": 36,
      "right": 36,
      "bottom": 36,
      "left": 36
    }
  },
  "footer": {
    "left": "Fund backing book · {{ SUBJECT_NAME }} · As of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}"
  },
  "queries": [
    {
      "key": "fund",
      "start": "CONTEXT",
      "includeAnchor": true,
      "path": [],
      "select": [
        "entity_code",
        "entity_name",
        "NAV",
        "FUND_NET_IRR",
        "FUND_TOTAL_COMMITMENTS"
      ]
    },
    {
      "key": "statement",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "STATEMENT_FUND",
          "domainCode": "NAV_STATEMENT"
        }
      ],
      "orderBy": [
        {
          "field": "STATEMENT_PERIOD_END",
          "dir": "desc"
        }
      ],
      "limit": 1,
      "select": [
        "STATEMENT_PERIOD_END",
        "NAV_BS_INVESTMENTS",
        "NAV_BS_CASH",
        "NAV_BS_RECEIVABLE",
        "NAV_BS_TOTAL_ASSETS",
        "NAV_BS_FACILITY",
        "NAV_BS_ACCRUED_FEE",
        "NAV_BS_ACCRUED_EXPENSES",
        "NAV_BS_TOTAL_LIABILITIES",
        "NAV_BS_NET_ASSETS",
        "NAV_OP_CASH_INTEREST",
        "NAV_OP_PIK",
        "NAV_OP_FEE_INCOME",
        "NAV_OP_TOTAL_INCOME",
        "NAV_OP_MGMT_FEE",
        "NAV_OP_FACILITY_INTEREST",
        "NAV_OP_PROFESSIONAL",
        "NAV_OP_OTHER",
        "NAV_OP_TOTAL_EXPENSES",
        "NAV_OP_NET_INVESTMENT_INCOME",
        "NAV_OP_REALIZED",
        "NAV_OP_UNREALIZED",
        "NAV_OP_NET_INCREASE",
        "NAV_CH_BEGINNING",
        "NAV_CH_CONTRIBUTIONS",
        "NAV_CH_DISTRIBUTIONS",
        "NAV_CH_NET_INVESTMENT_INCOME",
        "NAV_CH_REALIZED",
        "NAV_CH_UNREALIZED",
        "NAV_CH_ENDING"
      ]
    },
    {
      "key": "commitments",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "COMMITMENT_FUND",
          "domainCode": "INVESTOR_COMMITMENT"
        }
      ],
      "lookups": [
        {
          "alias": "inv",
          "direction": "DOWN",
          "relationshipCode": "COMMITMENT_INVESTOR",
          "domainCode": "INVESTOR",
          "label": "Investor"
        }
      ],
      "select": [
        "inv.entity_id",
        "inv.entity_name",
        "inv.INVESTOR_TYPE",
        "COMMITMENT_AMOUNT",
        "COMMITMENT_DATE",
        "COMMITMENT_STATUS"
      ],
      "orderBy": [
        {
          "field": "COMMITMENT_AMOUNT",
          "dir": "desc"
        }
      ]
    },
    {
      "key": "capitalAccounts",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "CAPACCT_FUND",
          "domainCode": "CAPITAL_ACCOUNT"
        }
      ],
      "lookups": [
        {
          "alias": "inv",
          "direction": "DOWN",
          "relationshipCode": "CAPACCT_INVESTOR",
          "domainCode": "INVESTOR",
          "label": "Investor"
        }
      ],
      "select": [
        "inv.entity_id",
        "inv.entity_name",
        "CAPACCT_PERIOD_END",
        "CAPACCT_COMMITMENT",
        "CAPACCT_OPENING",
        "CAPACCT_CONTRIBUTIONS",
        "CAPACCT_DISTRIBUTIONS",
        "CAPACCT_PNL",
        "CAPACCT_MGMT_FEE",
        "CAPACCT_CLOSING",
        "CAPACCT_UNFUNDED",
        "CAPACCT_OWNERSHIP_PCT"
      ],
      "orderBy": [
        {
          "field": "CAPACCT_PERIOD_END",
          "dir": "desc"
        }
      ]
    },
    {
      "key": "activity",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "ACTIVITY_FUND",
          "domainCode": "CAPITAL_ACTIVITY"
        }
      ],
      "select": [
        "ACTIVITY_KIND",
        "ACTIVITY_DATE",
        "ACTIVITY_AMOUNT",
        "ACTIVITY_STATUS",
        "ACTIVITY_NOTICE"
      ],
      "orderBy": [
        {
          "field": "ACTIVITY_DATE",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "holdings",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "POSITION_FUND",
          "domainCode": "POSITION"
        }
      ],
      "lookups": [
        {
          "alias": "sec",
          "direction": "DOWN",
          "relationshipCode": "POSITION_SECURITY",
          "domainCode": "SECURITY",
          "label": "Security"
        },
        {
          "alias": "iss",
          "from": "sec",
          "direction": "DOWN",
          "relationshipCode": "SECURITY_ISSUER",
          "domainCode": "ISSUER",
          "label": "Issuer"
        }
      ],
      "select": [
        "entity_name",
        "MARKET_VALUE",
        "iss.entity_id",
        "iss.entity_name",
        "iss.SECTOR",
        "iss.MOODYS_INDUSTRY_CODE",
        "sec.entity_id",
        "sec.LIEN_PRIORITY"
      ],
      "orderBy": [
        {
          "field": "MARKET_VALUE",
          "dir": "desc"
        }
      ]
    }
  ],
  "names": [
    {
      "name": "PERIOD_END",
      "label": "Statement period",
      "formula": "COALESCE(statement.STATEMENT_PERIOD_END, AS_OF)",
      "format": "date"
    },
    {
      "name": "NET_ASSETS",
      "label": "Net assets",
      "formula": "COALESCE(statement.NAV_BS_NET_ASSETS, fund.NAV)",
      "format": "usd_m"
    },
    {
      "name": "COMMITTED",
      "label": "Total commitments",
      "formula": "SUM(commitments.COMMITMENT_AMOUNT)",
      "format": "usd_m"
    },
    {
      "name": "HOLDINGS",
      "label": "Investments at fair value",
      "formula": "SUM(holdings.MARKET_VALUE)",
      "format": "usd_m"
    },
    {
      "name": "LATEST_ACCOUNTS",
      "label": "Latest capital account period",
      "formula": "MAX(capitalAccounts.CAPACCT_PERIOD_END)",
      "format": "quarter"
    },
    {
      "name": "HAS_STATEMENT",
      "label": "A NAV statement is on file",
      "formula": "NOT(ISBLANK(statement.STATEMENT_PERIOD_END))"
    }
  ],
  "checks": [
    {
      "key": "changes",
      "label": "beginning net assets plus each movement equals ending net assets",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_CH_BEGINNING + statement.NAV_CH_CONTRIBUTIONS + statement.NAV_CH_DISTRIBUTIONS + statement.NAV_CH_NET_INVESTMENT_INCOME + statement.NAV_CH_REALIZED + statement.NAV_CH_UNREALIZED - statement.NAV_CH_ENDING"
    },
    {
      "key": "operations",
      "label": "total investment income less total expenses equals net investment income",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_OP_TOTAL_INCOME - statement.NAV_OP_TOTAL_EXPENSES - statement.NAV_OP_NET_INVESTMENT_INCOME"
    },
    {
      "key": "balance",
      "label": "total assets less total liabilities equals net assets",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_BS_TOTAL_ASSETS - statement.NAV_BS_TOTAL_LIABILITIES - statement.NAV_BS_NET_ASSETS"
    }
  ],
  "body": [
    {
      "kind": "sheet",
      "name": "Summary",
      "tabColor": "1B3A4B",
      "blocks": [
        {
          "kind": "heading",
          "text": "{{ SUBJECT_NAME }}",
          "level": 1
        },
        {
          "kind": "paragraph",
          "text": "Backing book as of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}. Every figure is read from Tapestrai at those dates; totals on each sheet are Excel formulas over the rows above them.",
          "tone": "muted"
        },
        {
          "kind": "kpis",
          "items": [
            {
              "label": "Net assets",
              "value": "NET_ASSETS",
              "format": "usd"
            },
            {
              "label": "Holdings at fair value",
              "value": "HOLDINGS",
              "format": "usd"
            },
            {
              "label": "Commitments",
              "value": "COMMITTED",
              "format": "usd"
            },
            {
              "label": "Positions",
              "value": "COUNT(holdings)",
              "format": "int"
            }
          ]
        },
        {
          "kind": "check",
          "key": "balance"
        },
        {
          "kind": "check",
          "key": "operations"
        },
        {
          "kind": "check",
          "key": "changes"
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Statements",
      "blocks": [
        {
          "kind": "heading",
          "text": "Statements, {{ PERIOD_END | quarter }}",
          "level": 1
        },
        {
          "kind": "lines",
          "caption": "Statement of assets and liabilities",
          "columnHeader": "{{ PERIOD_END | date }}",
          "empty": "No NAV statement is on file.",
          "lines": [
            {
              "label": "Investments at fair value",
              "value": "statement.NAV_BS_INVESTMENTS",
              "format": "usd"
            },
            {
              "label": "Cash and equivalents",
              "value": "statement.NAV_BS_CASH",
              "format": "usd"
            },
            {
              "label": "Interest receivable",
              "value": "statement.NAV_BS_RECEIVABLE",
              "format": "usd"
            },
            {
              "label": "Total assets",
              "value": "statement.NAV_BS_TOTAL_ASSETS",
              "format": "usd",
              "kind": "subtotal"
            },
            {
              "label": "Credit facility",
              "value": "statement.NAV_BS_FACILITY",
              "format": "usd"
            },
            {
              "label": "Accrued management fee",
              "value": "statement.NAV_BS_ACCRUED_FEE",
              "format": "usd"
            },
            {
              "label": "Accrued expenses",
              "value": "statement.NAV_BS_ACCRUED_EXPENSES",
              "format": "usd"
            },
            {
              "label": "Total liabilities",
              "value": "statement.NAV_BS_TOTAL_LIABILITIES",
              "format": "usd",
              "kind": "subtotal"
            },
            {
              "label": "Net assets",
              "value": "statement.NAV_BS_NET_ASSETS",
              "format": "usd",
              "kind": "total"
            }
          ]
        },
        {
          "kind": "lines",
          "caption": "Statement of operations",
          "columnHeader": "{{ PERIOD_END | quarter }}",
          "empty": "No NAV statement is on file.",
          "lines": [
            {
              "label": "Cash interest",
              "value": "statement.NAV_OP_CASH_INTEREST",
              "format": "usd"
            },
            {
              "label": "PIK interest",
              "value": "statement.NAV_OP_PIK",
              "format": "usd"
            },
            {
              "label": "Fee and other income",
              "value": "statement.NAV_OP_FEE_INCOME",
              "format": "usd"
            },
            {
              "label": "Total investment income",
              "value": "statement.NAV_OP_TOTAL_INCOME",
              "format": "usd",
              "kind": "subtotal"
            },
            {
              "label": "Management fee",
              "value": "statement.NAV_OP_MGMT_FEE",
              "format": "usd"
            },
            {
              "label": "Facility interest",
              "value": "statement.NAV_OP_FACILITY_INTEREST",
              "format": "usd"
            },
            {
              "label": "Professional fees",
              "value": "statement.NAV_OP_PROFESSIONAL",
              "format": "usd"
            },
            {
              "label": "Other expenses",
              "value": "statement.NAV_OP_OTHER",
              "format": "usd"
            },
            {
              "label": "Total expenses",
              "value": "statement.NAV_OP_TOTAL_EXPENSES",
              "format": "usd",
              "kind": "subtotal"
            },
            {
              "label": "Net investment income",
              "value": "statement.NAV_OP_NET_INVESTMENT_INCOME",
              "format": "usd",
              "kind": "subtotal"
            },
            {
              "label": "Net realized gain",
              "value": "statement.NAV_OP_REALIZED",
              "format": "usd"
            },
            {
              "label": "Net change in unrealized",
              "value": "statement.NAV_OP_UNREALIZED",
              "format": "usd"
            },
            {
              "label": "Net increase from operations",
              "value": "statement.NAV_OP_NET_INCREASE",
              "format": "usd",
              "kind": "total"
            }
          ]
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Holdings",
      "blocks": [
        {
          "kind": "table",
          "caption": "Holdings by industry",
          "from": "holdings",
          "sort": [
            {
              "by": "MARKET_VALUE",
              "dir": "desc"
            }
          ],
          "groupBy": {
            "value": "IF(ISBLANK(iss.MOODYS_INDUSTRY_CODE), COALESCE(iss.SECTOR, \"Unclassified\"), WORDS(iss.MOODYS_INDUSTRY_CODE))",
            "sortBy": "SUM(MARKET_VALUE)",
            "dir": "desc",
            "subtotals": "always"
          },
          "columns": [
            {
              "header": "Issuer",
              "width": 200,
              "value": "iss.entity_name"
            },
            {
              "header": "Position",
              "width": 220,
              "value": "entity_name"
            },
            {
              "header": "Lien",
              "width": 90,
              "value": "sec.LIEN_PRIORITY",
              "format": "words"
            },
            {
              "header": "Fair value ($)",
              "width": 100,
              "align": "right",
              "value": "MARKET_VALUE",
              "format": "usd",
              "total": "SUM(MARKET_VALUE)"
            },
            {
              "header": "Share of holdings",
              "width": 90,
              "align": "right",
              "value": "MARKET_VALUE / HOLDINGS",
              "format": "ratio_pct:1"
            }
          ],
          "total": {
            "label": "Total holdings"
          },
          "empty": "No positions are held at this date."
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Commitments",
      "blocks": [
        {
          "kind": "table",
          "caption": "Commitments by investor",
          "from": "commitments",
          "sort": [
            {
              "by": "COMMITMENT_AMOUNT",
              "dir": "desc"
            }
          ],
          "columns": [
            {
              "header": "Investor",
              "width": 220,
              "value": "inv.entity_name"
            },
            {
              "header": "Type",
              "width": 110,
              "value": "inv.INVESTOR_TYPE",
              "format": "words"
            },
            {
              "header": "Committed on",
              "width": 90,
              "align": "right",
              "value": "COMMITMENT_DATE",
              "format": "date"
            },
            {
              "header": "Commitment ($)",
              "width": 110,
              "align": "right",
              "value": "COMMITMENT_AMOUNT",
              "format": "usd",
              "total": "SUM(COMMITMENT_AMOUNT)"
            },
            {
              "header": "Status",
              "width": 90,
              "value": "COMMITMENT_STATUS",
              "format": "words"
            }
          ],
          "total": {
            "label": "Total commitments"
          },
          "empty": "No commitments are recorded."
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Partners' capital",
      "blocks": [
        {
          "kind": "table",
          "caption": "Partners' capital, {{ LATEST_ACCOUNTS | quarter }}",
          "from": "capitalAccounts",
          "where": "CAPACCT_PERIOD_END = LATEST_ACCOUNTS",
          "columns": [
            {
              "header": "Investor",
              "width": 200,
              "value": "inv.entity_name"
            },
            {
              "header": "Commitment",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_COMMITMENT",
              "format": "usd",
              "total": "SUM(CAPACCT_COMMITMENT)"
            },
            {
              "header": "Opening",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_OPENING",
              "format": "usd",
              "total": "SUM(CAPACCT_OPENING)"
            },
            {
              "header": "Paid in",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_CONTRIBUTIONS",
              "format": "usd",
              "total": "SUM(CAPACCT_CONTRIBUTIONS)"
            },
            {
              "header": "Paid out",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_DISTRIBUTIONS",
              "format": "usd",
              "total": "SUM(CAPACCT_DISTRIBUTIONS)"
            },
            {
              "header": "Income",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_PNL",
              "format": "usd",
              "total": "SUM(CAPACCT_PNL)"
            },
            {
              "header": "Fees",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_MGMT_FEE",
              "format": "usd",
              "total": "SUM(CAPACCT_MGMT_FEE)"
            },
            {
              "header": "Closing",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_CLOSING",
              "format": "usd",
              "total": "SUM(CAPACCT_CLOSING)"
            },
            {
              "header": "Unfunded",
              "width": 95,
              "align": "right",
              "value": "CAPACCT_UNFUNDED",
              "format": "usd",
              "total": "SUM(CAPACCT_UNFUNDED)"
            },
            {
              "header": "Unfunded share",
              "width": 80,
              "align": "right",
              "value": "CAPACCT_UNFUNDED / CAPACCT_COMMITMENT",
              "format": "ratio_pct:1"
            }
          ],
          "total": {
            "label": "Total"
          },
          "empty": "No capital accounts are on file."
        }
      ]
    },
    {
      "kind": "sheet",
      "name": "Activity",
      "blocks": [
        {
          "kind": "table",
          "caption": "Capital calls and distributions",
          "from": "activity",
          "columns": [
            {
              "header": "Date",
              "width": 90,
              "value": "ACTIVITY_DATE",
              "format": "date"
            },
            {
              "header": "Kind",
              "width": 110,
              "value": "ACTIVITY_KIND",
              "format": "words"
            },
            {
              "header": "Amount ($)",
              "width": 110,
              "align": "right",
              "value": "ACTIVITY_AMOUNT",
              "format": "usd",
              "total": "SUM(ACTIVITY_AMOUNT)"
            },
            {
              "header": "Status",
              "width": 90,
              "value": "ACTIVITY_STATUS",
              "format": "words"
            },
            {
              "header": "Notice",
              "width": 220,
              "value": "ACTIVITY_NOTICE"
            }
          ],
          "total": {
            "label": "Net"
          },
          "empty": "No capital calls or distributions are recorded."
        }
      ]
    }
  ]
}$definition$::jsonb, 1
WHERE NOT EXISTS (SELECT 1 FROM public.report_templates WHERE client_id IS NULL AND template_code = 'FUND_BACKING_BOOK');

INSERT INTO public.report_template_versions (template_id, version, definition, note)
SELECT t.id, 1, t.definition, 'Shipped template' FROM public.report_templates t
WHERE t.client_id IS NULL AND t.template_code = 'FUND_BACKING_BOOK'
  AND NOT EXISTS (SELECT 1 FROM public.report_template_versions v WHERE v.template_id = t.id AND v.version = 1);

-- FUND_INVESTOR_REPORT: Report to investors
INSERT INTO public.report_templates (client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, definition, version)
SELECT NULL, 'FUND_INVESTOR_REPORT', 'Report to investors', 'Quarterly report to a fund''s investors: the quarter in brief, the NAV statements with their tie-outs, the portfolio, commitments, capital activity and partners'' capital.', 'FUND', ARRAY[]::TEXT[], 'document', $definition${
  "code": "FUND_INVESTOR_REPORT",
  "name": "Report to investors",
  "description": "Quarterly report to a fund's investors: the quarter in brief, the NAV statements with their tie-outs, the portfolio, commitments, capital activity and partners' capital.",
  "domainCode": "FUND",
  "canvas": "document",
  "page": {
    "width": 612,
    "height": 792,
    "margin": {
      "top": 72,
      "right": 54,
      "bottom": 60,
      "left": 54
    }
  },
  "header": {
    "left": "Report to investors",
    "right": "{{ SUBJECT_NAME }} · As of {{ AS_OF | date }}"
  },
  "footer": {
    "left": "Confidential. For the investors of {{ SUBJECT_NAME }} only. As of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}."
  },
  "queries": [
    {
      "key": "fund",
      "start": "CONTEXT",
      "includeAnchor": true,
      "path": [],
      "select": [
        "entity_code",
        "entity_name",
        "NAV",
        "FUND_NET_IRR",
        "FUND_TOTAL_COMMITMENTS"
      ]
    },
    {
      "key": "statement",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "STATEMENT_FUND",
          "domainCode": "NAV_STATEMENT"
        }
      ],
      "orderBy": [
        {
          "field": "STATEMENT_PERIOD_END",
          "dir": "desc"
        }
      ],
      "limit": 1,
      "select": [
        "STATEMENT_PERIOD_END",
        "NAV_BS_INVESTMENTS",
        "NAV_BS_CASH",
        "NAV_BS_RECEIVABLE",
        "NAV_BS_TOTAL_ASSETS",
        "NAV_BS_FACILITY",
        "NAV_BS_ACCRUED_FEE",
        "NAV_BS_ACCRUED_EXPENSES",
        "NAV_BS_TOTAL_LIABILITIES",
        "NAV_BS_NET_ASSETS",
        "NAV_OP_CASH_INTEREST",
        "NAV_OP_PIK",
        "NAV_OP_FEE_INCOME",
        "NAV_OP_TOTAL_INCOME",
        "NAV_OP_MGMT_FEE",
        "NAV_OP_FACILITY_INTEREST",
        "NAV_OP_PROFESSIONAL",
        "NAV_OP_OTHER",
        "NAV_OP_TOTAL_EXPENSES",
        "NAV_OP_NET_INVESTMENT_INCOME",
        "NAV_OP_REALIZED",
        "NAV_OP_UNREALIZED",
        "NAV_OP_NET_INCREASE",
        "NAV_CH_BEGINNING",
        "NAV_CH_CONTRIBUTIONS",
        "NAV_CH_DISTRIBUTIONS",
        "NAV_CH_NET_INVESTMENT_INCOME",
        "NAV_CH_REALIZED",
        "NAV_CH_UNREALIZED",
        "NAV_CH_ENDING"
      ]
    },
    {
      "key": "commitments",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "COMMITMENT_FUND",
          "domainCode": "INVESTOR_COMMITMENT"
        }
      ],
      "lookups": [
        {
          "alias": "inv",
          "direction": "DOWN",
          "relationshipCode": "COMMITMENT_INVESTOR",
          "domainCode": "INVESTOR",
          "label": "Investor"
        }
      ],
      "select": [
        "inv.entity_id",
        "inv.entity_name",
        "inv.INVESTOR_TYPE",
        "COMMITMENT_AMOUNT",
        "COMMITMENT_DATE",
        "COMMITMENT_STATUS"
      ],
      "orderBy": [
        {
          "field": "COMMITMENT_AMOUNT",
          "dir": "desc"
        }
      ]
    },
    {
      "key": "capitalAccounts",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "CAPACCT_FUND",
          "domainCode": "CAPITAL_ACCOUNT"
        }
      ],
      "lookups": [
        {
          "alias": "inv",
          "direction": "DOWN",
          "relationshipCode": "CAPACCT_INVESTOR",
          "domainCode": "INVESTOR",
          "label": "Investor"
        }
      ],
      "select": [
        "inv.entity_id",
        "inv.entity_name",
        "CAPACCT_PERIOD_END",
        "CAPACCT_COMMITMENT",
        "CAPACCT_OPENING",
        "CAPACCT_CONTRIBUTIONS",
        "CAPACCT_DISTRIBUTIONS",
        "CAPACCT_PNL",
        "CAPACCT_MGMT_FEE",
        "CAPACCT_CLOSING",
        "CAPACCT_UNFUNDED",
        "CAPACCT_OWNERSHIP_PCT"
      ],
      "orderBy": [
        {
          "field": "CAPACCT_PERIOD_END",
          "dir": "desc"
        }
      ]
    },
    {
      "key": "activity",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "ACTIVITY_FUND",
          "domainCode": "CAPITAL_ACTIVITY"
        }
      ],
      "select": [
        "ACTIVITY_KIND",
        "ACTIVITY_DATE",
        "ACTIVITY_AMOUNT",
        "ACTIVITY_STATUS",
        "ACTIVITY_NOTICE"
      ],
      "orderBy": [
        {
          "field": "ACTIVITY_DATE",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "holdings",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "POSITION_FUND",
          "domainCode": "POSITION"
        }
      ],
      "lookups": [
        {
          "alias": "sec",
          "direction": "DOWN",
          "relationshipCode": "POSITION_SECURITY",
          "domainCode": "SECURITY",
          "label": "Security"
        },
        {
          "alias": "iss",
          "from": "sec",
          "direction": "DOWN",
          "relationshipCode": "SECURITY_ISSUER",
          "domainCode": "ISSUER",
          "label": "Issuer"
        }
      ],
      "select": [
        "entity_name",
        "MARKET_VALUE",
        "iss.entity_id",
        "iss.entity_name",
        "iss.SECTOR",
        "iss.MOODYS_INDUSTRY_CODE",
        "sec.entity_id",
        "sec.LIEN_PRIORITY"
      ],
      "orderBy": [
        {
          "field": "MARKET_VALUE",
          "dir": "desc"
        }
      ]
    }
  ],
  "names": [
    {
      "name": "PERIOD_END",
      "label": "Statement period",
      "formula": "COALESCE(statement.STATEMENT_PERIOD_END, AS_OF)",
      "format": "date"
    },
    {
      "name": "NET_ASSETS",
      "label": "Net assets",
      "formula": "COALESCE(statement.NAV_BS_NET_ASSETS, fund.NAV)",
      "format": "usd_m"
    },
    {
      "name": "COMMITTED",
      "label": "Total commitments",
      "formula": "SUM(commitments.COMMITMENT_AMOUNT)",
      "format": "usd_m"
    },
    {
      "name": "HOLDINGS",
      "label": "Investments at fair value",
      "formula": "SUM(holdings.MARKET_VALUE)",
      "format": "usd_m"
    },
    {
      "name": "LATEST_ACCOUNTS",
      "label": "Latest capital account period",
      "formula": "MAX(capitalAccounts.CAPACCT_PERIOD_END)",
      "format": "quarter"
    },
    {
      "name": "HAS_MOVEMENTS",
      "label": "The statement reports the quarter's movements",
      "formula": "NOT(ISBLANK(statement.NAV_CH_BEGINNING)) AND NOT(ISBLANK(statement.NAV_CH_ENDING))"
    },
    {
      "name": "HAS_STATEMENTS",
      "label": "The statement has detail beyond net assets",
      "formula": "NOT(ISBLANK(statement.NAV_CH_BEGINNING)) OR NOT(ISBLANK(statement.NAV_OP_TOTAL_INCOME)) OR NOT(ISBLANK(statement.NAV_BS_TOTAL_ASSETS))"
    },
    {
      "name": "HAS_STATEMENT",
      "label": "A NAV statement is on file",
      "formula": "NOT(ISBLANK(statement.STATEMENT_PERIOD_END))"
    }
  ],
  "checks": [
    {
      "key": "changes",
      "label": "beginning net assets plus each movement equals ending net assets",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_CH_BEGINNING + statement.NAV_CH_CONTRIBUTIONS + statement.NAV_CH_DISTRIBUTIONS + statement.NAV_CH_NET_INVESTMENT_INCOME + statement.NAV_CH_REALIZED + statement.NAV_CH_UNREALIZED - statement.NAV_CH_ENDING"
    },
    {
      "key": "operations",
      "label": "total investment income less total expenses equals net investment income",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_OP_TOTAL_INCOME - statement.NAV_OP_TOTAL_EXPENSES - statement.NAV_OP_NET_INVESTMENT_INCOME"
    },
    {
      "key": "balance",
      "label": "total assets less total liabilities equals net assets",
      "format": "usd_m:2",
      "tolerance": 50000,
      "formula": "statement.NAV_BS_TOTAL_ASSETS - statement.NAV_BS_TOTAL_LIABILITIES - statement.NAV_BS_NET_ASSETS"
    }
  ],
  "body": [
    {
      "kind": "heading",
      "text": "{{ SUBJECT_NAME }}",
      "level": 1
    },
    {
      "kind": "when",
      "test": "HAS_STATEMENT",
      "then": [
        {
          "kind": "paragraph",
          "tone": "muted",
          "text": "Report to investors for the quarter ended {{ PERIOD_END | date }}"
        }
      ],
      "otherwise": [
        {
          "kind": "paragraph",
          "tone": "muted",
          "text": "Report to investors as of {{ AS_OF | date }}. No NAV statement is on file for this fund."
        }
      ]
    },
    {
      "kind": "kpis",
      "items": [
        {
          "label": "Net assets",
          "value": "NET_ASSETS",
          "format": "usd_m"
        },
        {
          "label": "Total commitments",
          "value": "IF(COUNT(commitments) > 0, COMMITTED)",
          "format": "usd_m"
        },
        {
          "label": "Net investment income",
          "value": "statement.NAV_OP_NET_INVESTMENT_INCOME",
          "format": "usd_m"
        },
        {
          "label": "Net IRR since inception",
          "value": "fund.FUND_NET_IRR",
          "format": "pct"
        }
      ]
    },
    {
      "kind": "heading",
      "text": "The quarter in brief"
    },
    {
      "kind": "when",
      "test": "HAS_MOVEMENTS",
      "then": [
        {
          "kind": "paragraph",
          "text": "Net assets {{ IF(statement.NAV_CH_ENDING >= statement.NAV_CH_BEGINNING, \"rose\", \"fell\") }} from {{ statement.NAV_CH_BEGINNING | usd_m }} to {{ statement.NAV_CH_ENDING | usd_m }} in the quarter. Capital contributions of {{ statement.NAV_CH_CONTRIBUTIONS | usd_m }} and net investment income of {{ statement.NAV_CH_NET_INVESTMENT_INCOME | usd_m }} {{ IF(statement.NAV_CH_CONTRIBUTIONS + statement.NAV_CH_NET_INVESTMENT_INCOME >= ABS(statement.NAV_CH_DISTRIBUTIONS), \"more than covered\", \"did not cover\") }} distributions of {{ ABS(statement.NAV_CH_DISTRIBUTIONS) | usd_m }}. Net realized gains were {{ statement.NAV_CH_REALIZED | usd_m }} and the change in unrealized appreciation was {{ statement.NAV_CH_UNREALIZED | usd_m }}."
        }
      ],
      "otherwise": [
        {
          "kind": "when",
          "test": "HAS_STATEMENT",
          "then": [
            {
              "kind": "paragraph",
              "tone": "muted",
              "text": "The fund's NAV statement for {{ PERIOD_END | date }} reports net assets of {{ NET_ASSETS | usd_m }} but not the movements in the quarter, so this report does not describe them."
            }
          ],
          "otherwise": [
            {
              "kind": "paragraph",
              "tone": "muted",
              "text": "Without a NAV statement on file, this report cannot describe the quarter."
            }
          ]
        }
      ]
    },
    {
      "kind": "when",
      "test": "COUNT(commitments) > 0",
      "then": [
        {
          "kind": "paragraph",
          "text": "Investors have committed {{ COMMITTED | usd_m }} to the fund across {{ COUNT(commitments) | int }} commitments."
        }
      ]
    },
    {
      "kind": "heading",
      "text": "Financial statements"
    },
    {
      "kind": "when",
      "test": "HAS_STATEMENTS",
      "then": [
        {
          "kind": "lines",
          "caption": "Statement of changes in net assets",
          "columnHeader": "{{ PERIOD_END | quarter }} ($M)",
          "empty": "The statement does not report the changes in net assets.",
          "lines": [
            {
              "label": "Net assets, beginning of period",
              "value": "statement.NAV_CH_BEGINNING",
              "format": "m"
            },
            {
              "label": "Capital contributions",
              "value": "statement.NAV_CH_CONTRIBUTIONS",
              "format": "m"
            },
            {
              "label": "Distributions",
              "value": "statement.NAV_CH_DISTRIBUTIONS",
              "format": "m"
            },
            {
              "label": "Net investment income",
              "value": "statement.NAV_CH_NET_INVESTMENT_INCOME",
              "format": "m"
            },
            {
              "label": "Net realized gain (loss)",
              "value": "statement.NAV_CH_REALIZED",
              "format": "m"
            },
            {
              "label": "Net change in unrealized appreciation",
              "value": "statement.NAV_CH_UNREALIZED",
              "format": "m"
            },
            {
              "label": "Net assets, end of period",
              "value": "statement.NAV_CH_ENDING",
              "format": "m",
              "kind": "total"
            }
          ]
        },
        {
          "kind": "check",
          "key": "changes"
        },
        {
          "kind": "lines",
          "caption": "Statement of operations",
          "columnHeader": "{{ PERIOD_END | quarter }} ($M)",
          "empty": "The statement does not report operations.",
          "lines": [
            {
              "label": "Cash interest",
              "value": "statement.NAV_OP_CASH_INTEREST",
              "format": "m"
            },
            {
              "label": "Payment-in-kind interest",
              "value": "statement.NAV_OP_PIK",
              "format": "m"
            },
            {
              "label": "Fee income",
              "value": "statement.NAV_OP_FEE_INCOME",
              "format": "m"
            },
            {
              "label": "Total investment income",
              "value": "statement.NAV_OP_TOTAL_INCOME",
              "format": "m",
              "kind": "subtotal"
            },
            {
              "label": "Management fee",
              "value": "statement.NAV_OP_MGMT_FEE",
              "format": "m"
            },
            {
              "label": "Interest on the credit facility",
              "value": "statement.NAV_OP_FACILITY_INTEREST",
              "format": "m"
            },
            {
              "label": "Professional fees",
              "value": "statement.NAV_OP_PROFESSIONAL",
              "format": "m"
            },
            {
              "label": "Other expenses",
              "value": "statement.NAV_OP_OTHER",
              "format": "m"
            },
            {
              "label": "Total expenses",
              "value": "statement.NAV_OP_TOTAL_EXPENSES",
              "format": "m",
              "kind": "subtotal"
            },
            {
              "label": "Net investment income",
              "value": "statement.NAV_OP_NET_INVESTMENT_INCOME",
              "format": "m",
              "kind": "subtotal"
            },
            {
              "label": "Net realized gain (loss)",
              "value": "statement.NAV_OP_REALIZED",
              "format": "m"
            },
            {
              "label": "Net change in unrealized appreciation",
              "value": "statement.NAV_OP_UNREALIZED",
              "format": "m"
            },
            {
              "label": "Net increase in net assets from operations",
              "value": "statement.NAV_OP_NET_INCREASE",
              "format": "m",
              "kind": "total"
            }
          ]
        },
        {
          "kind": "check",
          "key": "operations"
        },
        {
          "kind": "lines",
          "caption": "Statement of assets and liabilities",
          "columnHeader": "{{ PERIOD_END | quarter }} ($M)",
          "empty": "The statement does not report assets and liabilities.",
          "lines": [
            {
              "label": "Investments at fair value",
              "value": "statement.NAV_BS_INVESTMENTS",
              "format": "m"
            },
            {
              "label": "Cash and cash equivalents",
              "value": "statement.NAV_BS_CASH",
              "format": "m"
            },
            {
              "label": "Interest and other receivables",
              "value": "statement.NAV_BS_RECEIVABLE",
              "format": "m"
            },
            {
              "label": "Total assets",
              "value": "statement.NAV_BS_TOTAL_ASSETS",
              "format": "m",
              "kind": "subtotal"
            },
            {
              "label": "Credit facility",
              "value": "statement.NAV_BS_FACILITY",
              "format": "m"
            },
            {
              "label": "Management fee payable",
              "value": "statement.NAV_BS_ACCRUED_FEE",
              "format": "m"
            },
            {
              "label": "Accrued expenses",
              "value": "statement.NAV_BS_ACCRUED_EXPENSES",
              "format": "m"
            },
            {
              "label": "Total liabilities",
              "value": "statement.NAV_BS_TOTAL_LIABILITIES",
              "format": "m",
              "kind": "subtotal"
            },
            {
              "label": "Net assets",
              "value": "statement.NAV_BS_NET_ASSETS",
              "format": "m",
              "kind": "total"
            }
          ]
        },
        {
          "kind": "check",
          "key": "balance"
        }
      ],
      "otherwise": [
        {
          "kind": "when",
          "test": "HAS_STATEMENT",
          "then": [
            {
              "kind": "paragraph",
              "tone": "muted",
              "text": "The detailed statements are not available: the NAV statement on file for {{ PERIOD_END | date }} carries only the headline net assets."
            }
          ],
          "otherwise": [
            {
              "kind": "paragraph",
              "tone": "muted",
              "text": "No NAV statement is on file for this fund, so there are no statements to show."
            }
          ]
        }
      ]
    },
    {
      "kind": "pagebreak"
    },
    {
      "kind": "heading",
      "text": "Portfolio"
    },
    {
      "kind": "when",
      "test": "COUNT(holdings) > 0",
      "then": [
        {
          "kind": "when",
          "test": "NOT(ISBLANK(HOLDINGS))",
          "then": [
            {
              "kind": "paragraph",
              "text": "{{ COUNT(holdings) | int }} positions with a fair value of {{ HOLDINGS | usd_m }}, {{ HOLDINGS / NET_ASSETS | ratio_pct }} of net assets."
            }
          ],
          "otherwise": [
            {
              "kind": "paragraph",
              "tone": "muted",
              "text": "{{ COUNT(holdings) | int }} positions; no fair values are on file for them at this date."
            }
          ]
        },
        {
          "kind": "bars",
          "caption": "Fair value by industry",
          "from": "holdings",
          "labelWidth": 200,
          "group": "IF(ISBLANK(iss.MOODYS_INDUSTRY_CODE), iss.SECTOR, WORDS(iss.MOODYS_INDUSTRY_CODE))",
          "value": "SUM(MARKET_VALUE)",
          "format": "usd_m",
          "empty": "No fair values are on file to chart."
        },
        {
          "kind": "table",
          "caption": "Largest holdings",
          "from": "holdings",
          "limit": 10,
          "hideEmptyColumns": true,
          "sort": [
            {
              "by": "MARKET_VALUE",
              "dir": "desc"
            }
          ],
          "empty": "The fund holds no positions.",
          "columns": [
            {
              "header": "Issuer",
              "width": 170,
              "value": "iss.entity_name"
            },
            {
              "header": "Industry",
              "width": 140,
              "value": "IF(ISBLANK(iss.MOODYS_INDUSTRY_CODE), COALESCE(iss.SECTOR, \"Unclassified\"), WORDS(iss.MOODYS_INDUSTRY_CODE))"
            },
            {
              "header": "Lien",
              "width": 70,
              "value": "sec.LIEN_PRIORITY",
              "format": "words"
            },
            {
              "header": "Fair value ($M)",
              "width": 64,
              "align": "right",
              "value": "MARKET_VALUE",
              "format": "m"
            },
            {
              "header": "% of net assets",
              "width": 60,
              "align": "right",
              "value": "MARKET_VALUE / NET_ASSETS",
              "format": "ratio_pct"
            }
          ]
        }
      ],
      "otherwise": [
        {
          "kind": "paragraph",
          "tone": "muted",
          "text": "The fund holds no positions at this date."
        }
      ]
    },
    {
      "kind": "heading",
      "text": "Investors and capital"
    },
    {
      "kind": "table",
      "caption": "Commitments by investor",
      "from": "commitments",
      "empty": "No investor commitments are recorded for this fund.",
      "total": {
        "label": "Total commitments"
      },
      "columns": [
        {
          "header": "Investor",
          "width": 150,
          "value": "inv.entity_name"
        },
        {
          "header": "Type",
          "width": 90,
          "value": "inv.INVESTOR_TYPE",
          "format": "words"
        },
        {
          "header": "Committed on",
          "width": 78,
          "align": "right",
          "value": "COMMITMENT_DATE",
          "format": "date"
        },
        {
          "header": "Commitment ($M)",
          "width": 66,
          "align": "right",
          "value": "COMMITMENT_AMOUNT",
          "format": "m",
          "total": "SUM(COMMITMENT_AMOUNT)"
        },
        {
          "header": "Share",
          "width": 50,
          "align": "right",
          "value": "COMMITMENT_AMOUNT / COMMITTED",
          "format": "ratio_pct",
          "total": "SUM(COMMITMENT_AMOUNT) / COMMITTED"
        },
        {
          "header": "Status",
          "width": 70,
          "value": "COMMITMENT_STATUS",
          "format": "words"
        }
      ]
    },
    {
      "kind": "table",
      "caption": "Capital calls and distributions",
      "from": "activity",
      "empty": "No capital calls or distributions are recorded for this fund.",
      "columns": [
        {
          "header": "Date",
          "width": 74,
          "align": "right",
          "value": "ACTIVITY_DATE",
          "format": "date"
        },
        {
          "header": "Kind",
          "width": 96,
          "value": "ACTIVITY_KIND",
          "format": "words"
        },
        {
          "header": "Amount ($M)",
          "width": 64,
          "align": "right",
          "value": "ACTIVITY_AMOUNT",
          "format": "m"
        },
        {
          "header": "Status",
          "width": 70,
          "value": "ACTIVITY_STATUS",
          "format": "words"
        },
        {
          "header": "Notice",
          "width": 200,
          "value": "ACTIVITY_NOTICE"
        }
      ]
    },
    {
      "kind": "when",
      "test": "COUNT(capitalAccounts) > 0",
      "then": [
        {
          "kind": "table",
          "caption": "Partners' capital, {{ LATEST_ACCOUNTS | quarter }} ($M)",
          "from": "capitalAccounts",
          "where": "CAPACCT_PERIOD_END = LATEST_ACCOUNTS",
          "sort": [
            {
              "by": "CAPACCT_CLOSING",
              "dir": "desc"
            }
          ],
          "empty": "No capital accounts for the latest period.",
          "total": {
            "label": "Total"
          },
          "columns": [
            {
              "header": "Investor",
              "width": 104,
              "value": "inv.entity_name"
            },
            {
              "header": "Commit.",
              "width": 46,
              "align": "right",
              "value": "CAPACCT_COMMITMENT",
              "format": "m:2",
              "total": "SUM(CAPACCT_COMMITMENT)"
            },
            {
              "header": "Opening",
              "width": 46,
              "align": "right",
              "value": "CAPACCT_OPENING",
              "format": "m:2",
              "total": "SUM(CAPACCT_OPENING)"
            },
            {
              "header": "Paid in",
              "width": 44,
              "align": "right",
              "value": "CAPACCT_CONTRIBUTIONS",
              "format": "m:2",
              "total": "SUM(CAPACCT_CONTRIBUTIONS)"
            },
            {
              "header": "Paid out",
              "width": 46,
              "align": "right",
              "value": "CAPACCT_DISTRIBUTIONS",
              "format": "m:2",
              "total": "SUM(CAPACCT_DISTRIBUTIONS)"
            },
            {
              "header": "Income",
              "width": 42,
              "align": "right",
              "value": "CAPACCT_PNL",
              "format": "m:2",
              "total": "SUM(CAPACCT_PNL)"
            },
            {
              "header": "Fees",
              "width": 38,
              "align": "right",
              "value": "CAPACCT_MGMT_FEE",
              "format": "m:2",
              "total": "SUM(CAPACCT_MGMT_FEE)"
            },
            {
              "header": "Closing",
              "width": 46,
              "align": "right",
              "value": "CAPACCT_CLOSING",
              "format": "m:2",
              "total": "SUM(CAPACCT_CLOSING)"
            },
            {
              "header": "Unfunded",
              "width": 52,
              "align": "right",
              "value": "CAPACCT_UNFUNDED",
              "format": "m:2",
              "total": "SUM(CAPACCT_UNFUNDED)"
            },
            {
              "header": "Share",
              "width": 40,
              "align": "right",
              "value": "CAPACCT_OWNERSHIP_PCT",
              "format": "pct:2",
              "total": "SUM(CAPACCT_OWNERSHIP_PCT)"
            }
          ]
        }
      ],
      "otherwise": [
        {
          "kind": "paragraph",
          "tone": "muted",
          "text": "Partners' capital accounts are not kept for this fund in the platform."
        }
      ]
    },
    {
      "kind": "heading",
      "text": "Notes"
    },
    {
      "kind": "paragraph",
      "tone": "note",
      "text": "Figures are from the fund's records in the platform as of {{ AS_OF | date }}, as known on {{ KNOWN_AT | date }}. Statement figures are from the fund's NAV statement for {{ PERIOD_END | date }}. Amounts are in millions of dollars and are rounded only for display. A borrower's industry is its issuer's Moody's industry; where none is recorded, its sector."
    }
  ]
}$definition$::jsonb, 1
WHERE NOT EXISTS (SELECT 1 FROM public.report_templates WHERE client_id IS NULL AND template_code = 'FUND_INVESTOR_REPORT');

INSERT INTO public.report_template_versions (template_id, version, definition, note)
SELECT t.id, 1, t.definition, 'Shipped template' FROM public.report_templates t
WHERE t.client_id IS NULL AND t.template_code = 'FUND_INVESTOR_REPORT'
  AND NOT EXISTS (SELECT 1 FROM public.report_template_versions v WHERE v.template_id = t.id AND v.version = 1);

-- IC_DECK: Investment Committee deck
INSERT INTO public.report_templates (client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, definition, version)
SELECT NULL, 'IC_DECK', 'Investment Committee deck', 'The Investment Committee review of one deal, as a PowerPoint deck: the summary, thesis and returns, risks, the borrower''s financials, structure and covenants, our position, and approvals and open items.', 'DEAL', ARRAY[]::TEXT[], 'deck', $definition${
  "code": "IC_DECK",
  "name": "Investment Committee deck",
  "description": "The Investment Committee review of one deal, as a PowerPoint deck: the summary, thesis and returns, risks, the borrower's financials, structure and covenants, our position, and approvals and open items.",
  "domainCode": "DEAL",
  "canvas": "deck",
  "theme": {
    "family": "Carlito"
  },
  "page": {
    "width": 960,
    "height": 540,
    "margin": {
      "top": 84,
      "right": 40,
      "bottom": 40,
      "left": 40
    }
  },
  "footer": {
    "left": "Investment Committee · {{ SUBJECT_NAME }} · Confidential · Data as of {{ AS_OF | date }}, known {{ KNOWN_AT | date }}"
  },
  "queries": [
    {
      "key": "deal",
      "label": "The deal",
      "start": "CONTEXT",
      "includeAnchor": true,
      "path": [],
      "select": [
        "entity_code",
        "entity_name",
        "DEAL_STAGE",
        "DEAL_TYPE",
        "DEAL_STRATEGY",
        "DEAL_SECTOR",
        "DEAL_DESCRIPTION",
        "DEAL_TEAM",
        "DEAL_IC_DATE",
        "DEAL_TARGET_CLOSE_DATE",
        "DEAL_FACILITY_SIZE",
        "DEAL_TARGET_HOLD",
        "DEAL_ALLOCATED_AMOUNT",
        "DEAL_PRICING_SUMMARY",
        "DEAL_OID_PRICE",
        "DEAL_MATURITY_DATE",
        "DEAL_EBITDA",
        "DEAL_LEVERAGE_TOTAL",
        "DEAL_LEVERAGE_SENIOR",
        "DEAL_INTEREST_COVERAGE",
        "DEAL_GROSS_IRR",
        "DEAL_NET_IRR",
        "DEAL_GROSS_MOIC",
        "DEAL_NET_MOIC",
        "DEAL_ALL_IN_YIELD",
        "DEAL_CASH_YIELD",
        "DEAL_WAL_YEARS",
        "DEAL_WEIGHTED_SPREAD",
        "DEAL_GROSS_TO_NET_SPREAD_BPS"
      ]
    },
    {
      "key": "issuer",
      "label": "Borrower",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "DOWN",
          "relationshipCode": "DEAL_ISSUER",
          "domainCode": "ISSUER"
        }
      ],
      "select": [
        "entity_id",
        "entity_name",
        "SECTOR",
        "COUNTRY_OF_DOMICILE"
      ]
    },
    {
      "key": "sponsor",
      "label": "Sponsor",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "DOWN",
          "relationshipCode": "DEAL_SPONSOR",
          "domainCode": "SPONSOR"
        }
      ],
      "select": [
        "entity_id",
        "entity_name",
        "SPONSOR_NAME",
        "SPONSOR_TYPE"
      ]
    },
    {
      "key": "tranches",
      "label": "Tranches",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "TRANCHE_DEAL",
          "domainCode": "DEAL_TRANCHE"
        }
      ],
      "select": [
        "entity_id",
        "entity_name",
        "TRANCHE_RANK",
        "TRANCHE_SENIORITY",
        "TRANCHE_SIZE",
        "TRANCHE_HOLD_AMOUNT",
        "TRANCHE_HOLD_PCT",
        "TRANCHE_PRICING",
        "TRANCHE_CALL_PROTECTION"
      ],
      "orderBy": [
        {
          "field": "TRANCHE_RANK",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "memo",
      "label": "Memo points",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "MEMO_POINT_DEAL",
          "domainCode": "DEAL_MEMO_POINT"
        }
      ],
      "select": [
        "entity_id",
        "MEMO_POINT_KIND",
        "MEMO_POINT_ORDER",
        "MEMO_POINT_TITLE",
        "MEMO_POINT_BODY"
      ],
      "orderBy": [
        {
          "field": "MEMO_POINT_ORDER",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "covenants",
      "label": "Covenants",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "COVENANT_DEAL",
          "domainCode": "DEAL_COVENANT"
        }
      ],
      "select": [
        "entity_id",
        "entity_name",
        "COVENANT_METRIC",
        "COVENANT_DIRECTION",
        "COVENANT_UNIT",
        "COVENANT_LEVEL",
        "COVENANT_CURRENT",
        "COVENANT_FIRST_TEST"
      ]
    },
    {
      "key": "approvals",
      "label": "Committee",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "APPROVAL_DEAL",
          "domainCode": "IC_APPROVAL"
        }
      ],
      "select": [
        "entity_id",
        "APPROVAL_MEMBER",
        "APPROVAL_ROLE",
        "APPROVAL_DECISION",
        "APPROVAL_DATE",
        "APPROVAL_ORDER"
      ],
      "orderBy": [
        {
          "field": "APPROVAL_ORDER",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "openItems",
      "label": "Open items",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "OPEN_ITEM_DEAL",
          "domainCode": "DEAL_OPEN_ITEM"
        }
      ],
      "select": [
        "entity_id",
        "OPEN_ITEM_TITLE",
        "OPEN_ITEM_STATUS",
        "OPEN_ITEM_ORDER"
      ],
      "orderBy": [
        {
          "field": "OPEN_ITEM_ORDER",
          "dir": "asc"
        }
      ]
    },
    {
      "key": "funding",
      "label": "Funding plan",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "UP",
          "relationshipCode": "FUNDING_DEAL",
          "domainCode": "DEAL_FUNDING_PLAN"
        }
      ],
      "lookups": [
        {
          "alias": "fund",
          "direction": "DOWN",
          "relationshipCode": "FUNDING_FUND",
          "domainCode": "FUND",
          "label": "Fund"
        }
      ],
      "select": [
        "entity_id",
        "fund.entity_id",
        "fund.entity_name",
        "FUNDING_CASH_AMOUNT",
        "FUNDING_LINE_AMOUNT",
        "FUNDING_CALL_AMOUNT",
        "FUNDING_STATUS"
      ]
    },
    {
      "key": "financials",
      "label": "Borrower financials",
      "start": "CONTEXT",
      "path": [
        {
          "direction": "DOWN",
          "relationshipCode": "DEAL_ISSUER",
          "domainCode": "ISSUER"
        },
        {
          "direction": "UP",
          "relationshipCode": "STATEMENT_ISSUER",
          "domainCode": "STATEMENT_PERIOD"
        }
      ],
      "select": [
        "entity_id",
        "STATEMENT_END",
        "STATEMENT_REVENUE",
        "STATEMENT_COGS",
        "STATEMENT_SM",
        "STATEMENT_RD",
        "STATEMENT_GA",
        "STATEMENT_COV_NET_LEVERAGE",
        "STATEMENT_COV_INTEREST_COVERAGE"
      ],
      "orderBy": [
        {
          "field": "STATEMENT_END",
          "dir": "asc"
        }
      ]
    }
  ],
  "names": [
    {
      "name": "TOTAL_HOLD",
      "label": "Our hold across tranches",
      "formula": "SUM(tranches.TRANCHE_HOLD_AMOUNT)",
      "format": "usd_m"
    },
    {
      "name": "TOTAL_FACILITY",
      "label": "Facility across tranches",
      "formula": "SUM(tranches.TRANCHE_SIZE)",
      "format": "usd_m"
    },
    {
      "name": "TOTAL_FUNDING",
      "label": "Funding planned across funds",
      "formula": "SUM(funding.FUNDING_CASH_AMOUNT) + SUM(funding.FUNDING_LINE_AMOUNT) + SUM(funding.FUNDING_CALL_AMOUNT)",
      "format": "usd_m"
    }
  ],
  "checks": [
    {
      "key": "FUNDING_TIES_HOLD",
      "label": "The funding plan covers our hold",
      "formula": "IF(COUNT(funding) > 0, TOTAL_FUNDING - TOTAL_HOLD, 0)",
      "tolerance": 0.5,
      "format": "usd_m"
    }
  ],
  "body": [
    {
      "kind": "slide",
      "master": "title",
      "title": "{{ SUBJECT_NAME }}",
      "subtitle": "Investment Committee review · {{ AS_OF | date }}",
      "frames": [
        {
          "x": 56,
          "y": 360,
          "w": 848,
          "h": 76,
          "name": "Headline figures",
          "block": {
            "kind": "kpis",
            "items": [
              {
                "label": "Facility size",
                "value": "deal.DEAL_FACILITY_SIZE",
                "format": "usd_m"
              },
              {
                "label": "Our target hold",
                "value": "deal.DEAL_TARGET_HOLD",
                "format": "usd_m"
              },
              {
                "label": "Total leverage",
                "value": "deal.DEAL_LEVERAGE_TOTAL",
                "format": "x:1"
              },
              {
                "label": "Net IRR",
                "value": "deal.DEAL_NET_IRR",
                "format": "pct:1"
              }
            ]
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: summary",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 880,
          "h": 76,
          "name": "Headline figures",
          "block": {
            "kind": "kpis",
            "items": [
              {
                "label": "Facility size",
                "value": "deal.DEAL_FACILITY_SIZE",
                "format": "usd_m"
              },
              {
                "label": "Our target hold",
                "value": "deal.DEAL_TARGET_HOLD",
                "format": "usd_m"
              },
              {
                "label": "Pricing",
                "value": "deal.DEAL_PRICING_SUMMARY"
              },
              {
                "label": "Total leverage",
                "value": "deal.DEAL_LEVERAGE_TOTAL",
                "format": "x:1"
              }
            ]
          }
        },
        {
          "x": 40,
          "y": 180,
          "w": 440,
          "h": 20,
          "block": {
            "kind": "heading",
            "text": "The deal",
            "level": 2
          }
        },
        {
          "x": 40,
          "y": 204,
          "w": 440,
          "h": 290,
          "name": "Description",
          "overflow": "shrink",
          "block": {
            "kind": "paragraph",
            "text": "{{ IF(ISBLANK(deal.DEAL_DESCRIPTION), \"No description is recorded on the deal.\", deal.DEAL_DESCRIPTION) }}"
          }
        },
        {
          "x": 520,
          "y": 180,
          "w": 400,
          "h": 310,
          "name": "Facts",
          "block": {
            "kind": "lines",
            "caption": "",
            "columnHeader": "",
            "empty": "No facts are recorded on the deal.",
            "lines": [
              {
                "label": "Borrower",
                "value": "issuer.entity_name"
              },
              {
                "label": "Sponsor",
                "value": "sponsor.SPONSOR_NAME"
              },
              {
                "label": "Sector",
                "value": "deal.DEAL_SECTOR"
              },
              {
                "label": "Strategy",
                "value": "deal.DEAL_STRATEGY",
                "format": "words"
              },
              {
                "label": "Stage",
                "value": "deal.DEAL_STAGE",
                "format": "words"
              },
              {
                "label": "IC date",
                "value": "deal.DEAL_IC_DATE",
                "format": "date"
              },
              {
                "label": "Target close",
                "value": "deal.DEAL_TARGET_CLOSE_DATE",
                "format": "date"
              },
              {
                "label": "Maturity",
                "value": "deal.DEAL_MATURITY_DATE",
                "format": "date"
              },
              {
                "label": "Deal team",
                "value": "deal.DEAL_TEAM"
              }
            ]
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: investment thesis and returns",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 480,
          "h": 410,
          "name": "Thesis",
          "overflow": "shrink",
          "block": {
            "kind": "table",
            "caption": "Why we like it",
            "from": "memo",
            "where": "MEMO_POINT_KIND = \"THESIS\"",
            "columns": [
              {
                "header": "Thesis",
                "width": 480,
                "value": "MEMO_POINT_BODY"
              }
            ],
            "empty": "No thesis is recorded on the memo."
          }
        },
        {
          "x": 560,
          "y": 84,
          "w": 360,
          "h": 400,
          "name": "Returns",
          "block": {
            "kind": "lines",
            "caption": "Underwritten returns",
            "columnHeader": "Model",
            "empty": "No returns are modelled.",
            "lines": [
              {
                "label": "Gross IRR",
                "value": "deal.DEAL_GROSS_IRR",
                "format": "pct:1"
              },
              {
                "label": "Net IRR",
                "value": "deal.DEAL_NET_IRR",
                "format": "pct:1"
              },
              {
                "label": "Gross MOIC",
                "value": "deal.DEAL_GROSS_MOIC",
                "format": "x:2"
              },
              {
                "label": "Net MOIC",
                "value": "deal.DEAL_NET_MOIC",
                "format": "x:2"
              },
              {
                "label": "All-in yield",
                "value": "deal.DEAL_ALL_IN_YIELD",
                "format": "pct:2"
              },
              {
                "label": "Cash yield",
                "value": "deal.DEAL_CASH_YIELD",
                "format": "pct:2"
              },
              {
                "label": "Weighted spread",
                "value": "deal.DEAL_WEIGHTED_SPREAD",
                "format": "pct:2"
              },
              {
                "label": "Gross to net spread",
                "value": "deal.DEAL_GROSS_TO_NET_SPREAD_BPS",
                "format": "bps"
              },
              {
                "label": "Weighted average life (years)",
                "value": "deal.DEAL_WAL_YEARS",
                "format": "num:1"
              },
              {
                "label": "OID price",
                "value": "deal.DEAL_OID_PRICE",
                "format": "num:1"
              }
            ]
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: key risks and mitigants",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 880,
          "h": 410,
          "name": "Risks",
          "overflow": "continue",
          "block": {
            "kind": "table",
            "caption": "",
            "from": "memo",
            "where": "MEMO_POINT_KIND = \"RISK\"",
            "columns": [
              {
                "header": "Risk",
                "width": 230,
                "value": "IF(ISBLANK(MEMO_POINT_TITLE), entity_name, MEMO_POINT_TITLE)"
              },
              {
                "header": "Assessment and mitigant",
                "width": 650,
                "value": "MEMO_POINT_BODY"
              }
            ],
            "empty": "No risks are recorded on the memo."
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: {{ issuer.entity_name }} financials",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 430,
          "h": 300,
          "name": "EBITDA chart",
          "block": {
            "kind": "chart",
            "type": "column",
            "caption": "Quarterly EBITDA",
            "from": "financials",
            "where": "STATEMENT_END <= AS_OF",
            "category": "STATEMENT_END",
            "categoryFormat": "quarter",
            "order": "category",
            "series": [
              {
                "label": "EBITDA",
                "value": "SUM(STATEMENT_REVENUE - STATEMENT_COGS - STATEMENT_SM - STATEMENT_RD - STATEMENT_GA)",
                "format": "m:1"
              }
            ],
            "axisFormat": "m",
            "labels": false,
            "empty": "No financial statements are on file for the borrower."
          }
        },
        {
          "x": 40,
          "y": 400,
          "w": 430,
          "h": 90,
          "name": "How EBITDA is worked out",
          "overflow": "shrink",
          "block": {
            "kind": "paragraph",
            "text": "EBITDA is revenue less cost of goods sold, sales and marketing, research and development, and general and administrative costs, from {{ issuer.entity_name }}'s reported statements to {{ AS_OF | date }}."
          }
        },
        {
          "x": 500,
          "y": 84,
          "w": 420,
          "h": 410,
          "name": "Quarterly table",
          "overflow": "continue",
          "block": {
            "kind": "table",
            "caption": "",
            "from": "financials",
            "where": "STATEMENT_END <= AS_OF",
            "sort": [
              {
                "by": "STATEMENT_END",
                "dir": "desc"
              }
            ],
            "columns": [
              {
                "header": "Quarter",
                "width": 70,
                "value": "STATEMENT_END",
                "format": "quarter"
              },
              {
                "header": "Revenue ($M)",
                "width": 72,
                "align": "right",
                "value": "STATEMENT_REVENUE",
                "format": "m:1"
              },
              {
                "header": "EBITDA ($M)",
                "width": 70,
                "align": "right",
                "value": "STATEMENT_REVENUE - STATEMENT_COGS - STATEMENT_SM - STATEMENT_RD - STATEMENT_GA",
                "format": "m:1"
              },
              {
                "header": "Margin",
                "width": 60,
                "align": "right",
                "value": "(STATEMENT_REVENUE - STATEMENT_COGS - STATEMENT_SM - STATEMENT_RD - STATEMENT_GA) / STATEMENT_REVENUE",
                "format": "ratio_pct:1"
              },
              {
                "header": "Net leverage",
                "width": 74,
                "align": "right",
                "value": "STATEMENT_COV_NET_LEVERAGE",
                "format": "x:2"
              },
              {
                "header": "Interest cover",
                "width": 74,
                "align": "right",
                "value": "STATEMENT_COV_INTEREST_COVERAGE",
                "format": "x:2"
              }
            ],
            "empty": "No financial statements are on file for the borrower."
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: structure and terms",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 880,
          "h": 180,
          "name": "Tranches",
          "overflow": "shrink",
          "block": {
            "kind": "table",
            "caption": "Tranches",
            "from": "tranches",
            "columns": [
              {
                "header": "Tranche",
                "width": 230,
                "value": "entity_name"
              },
              {
                "header": "Seniority",
                "width": 150,
                "value": "TRANCHE_SENIORITY",
                "format": "words"
              },
              {
                "header": "Size ($M)",
                "width": 76,
                "align": "right",
                "value": "TRANCHE_SIZE",
                "format": "m:1",
                "total": "SUM(TRANCHE_SIZE)"
              },
              {
                "header": "Our hold ($M)",
                "width": 92,
                "align": "right",
                "value": "TRANCHE_HOLD_AMOUNT",
                "format": "m:1",
                "total": "SUM(TRANCHE_HOLD_AMOUNT)"
              },
              {
                "header": "Hold",
                "width": 56,
                "align": "right",
                "value": "TRANCHE_HOLD_PCT",
                "format": "pct:0"
              },
              {
                "header": "Pricing",
                "width": 106,
                "value": "TRANCHE_PRICING"
              },
              {
                "header": "Call protection",
                "width": 170,
                "value": "TRANCHE_CALL_PROTECTION"
              }
            ],
            "total": {
              "label": "Total"
            },
            "empty": "No tranches are recorded on the deal."
          }
        },
        {
          "x": 40,
          "y": 284,
          "w": 880,
          "h": 210,
          "name": "Covenants",
          "overflow": "shrink",
          "block": {
            "kind": "table",
            "caption": "Financial covenants",
            "from": "covenants",
            "columns": [
              {
                "header": "Covenant",
                "width": 220,
                "value": "entity_name"
              },
              {
                "header": "Metric",
                "width": 150,
                "value": "COVENANT_METRIC",
                "format": "words"
              },
              {
                "header": "Test",
                "width": 90,
                "value": "IF(COVENANT_DIRECTION = \"MIN\", \"Minimum\", \"Maximum\")"
              },
              {
                "header": "Level (x, % or $M)",
                "width": 100,
                "align": "right",
                "value": "IF(COVENANT_UNIT = \"CURRENCY\", COVENANT_LEVEL / 1000000, COVENANT_LEVEL)",
                "format": "num:2"
              },
              {
                "header": "Current (x, % or $M)",
                "width": 100,
                "align": "right",
                "value": "IF(COVENANT_UNIT = \"CURRENCY\", COVENANT_CURRENT / 1000000, COVENANT_CURRENT)",
                "format": "num:2"
              },
              {
                "header": "Headroom",
                "width": 100,
                "align": "right",
                "value": "IF(COVENANT_DIRECTION = \"MIN\", (COVENANT_CURRENT - COVENANT_LEVEL) / ABS(COVENANT_LEVEL), (COVENANT_LEVEL - COVENANT_CURRENT) / ABS(COVENANT_LEVEL))",
                "format": "ratio_pct:1"
              },
              {
                "header": "First test",
                "width": 120,
                "align": "right",
                "value": "COVENANT_FIRST_TEST",
                "format": "date"
              }
            ],
            "empty": "No financial covenants are recorded on the deal."
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: our position",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 430,
          "h": 300,
          "name": "Size and hold chart",
          "block": {
            "kind": "chart",
            "type": "column",
            "caption": "Facility and our hold by tranche ($M)",
            "from": "tranches",
            "category": "entity_name",
            "order": "category",
            "series": [
              {
                "label": "Facility",
                "value": "SUM(TRANCHE_SIZE)",
                "format": "m:1"
              },
              {
                "label": "Our hold",
                "value": "SUM(TRANCHE_HOLD_AMOUNT)",
                "format": "m:1"
              }
            ],
            "axisFormat": "m",
            "empty": "No tranches are recorded on the deal."
          }
        },
        {
          "x": 500,
          "y": 84,
          "w": 420,
          "h": 300,
          "name": "Funding chart",
          "block": {
            "kind": "chart",
            "type": "bar",
            "caption": "Funding plan by fund ($M)",
            "from": "funding",
            "category": "fund.entity_name",
            "stack": "stacked",
            "series": [
              {
                "label": "Cash",
                "value": "SUM(FUNDING_CASH_AMOUNT)",
                "format": "m:1"
              },
              {
                "label": "Credit line",
                "value": "SUM(FUNDING_LINE_AMOUNT)",
                "format": "m:1"
              },
              {
                "label": "Capital call",
                "value": "SUM(FUNDING_CALL_AMOUNT)",
                "format": "m:1"
              }
            ],
            "axisFormat": "m",
            "empty": "No funding plan is recorded yet."
          }
        },
        {
          "x": 40,
          "y": 404,
          "w": 880,
          "h": 76,
          "name": "Position figures",
          "block": {
            "kind": "kpis",
            "items": [
              {
                "label": "Facility across tranches",
                "value": "TOTAL_FACILITY",
                "format": "usd_m"
              },
              {
                "label": "Our hold",
                "value": "TOTAL_HOLD",
                "format": "usd_m"
              },
              {
                "label": "Share of the facility",
                "value": "IF(TOTAL_FACILITY > 0, TOTAL_HOLD / TOTAL_FACILITY, 0)",
                "format": "ratio_pct:0"
              },
              {
                "label": "Funding planned",
                "value": "TOTAL_FUNDING",
                "format": "usd_m"
              }
            ]
          }
        }
      ]
    },
    {
      "kind": "slide",
      "title": "{{ SUBJECT_NAME }}: approvals and open items",
      "frames": [
        {
          "x": 40,
          "y": 84,
          "w": 480,
          "h": 380,
          "name": "Open items",
          "overflow": "continue",
          "block": {
            "kind": "table",
            "caption": "Open items",
            "from": "openItems",
            "columns": [
              {
                "header": "Item",
                "width": 370,
                "value": "OPEN_ITEM_TITLE"
              },
              {
                "header": "Status",
                "width": 110,
                "value": "OPEN_ITEM_STATUS",
                "format": "words"
              }
            ],
            "empty": "No open items."
          }
        },
        {
          "x": 550,
          "y": 84,
          "w": 370,
          "h": 300,
          "name": "Committee",
          "overflow": "shrink",
          "block": {
            "kind": "table",
            "caption": "Investment Committee",
            "from": "approvals",
            "columns": [
              {
                "header": "Member",
                "width": 140,
                "value": "APPROVAL_MEMBER"
              },
              {
                "header": "Role",
                "width": 70,
                "value": "APPROVAL_ROLE",
                "format": "words"
              },
              {
                "header": "Decision",
                "width": 80,
                "value": "APPROVAL_DECISION",
                "format": "words"
              },
              {
                "header": "Date",
                "width": 80,
                "align": "right",
                "value": "APPROVAL_DATE",
                "format": "date"
              }
            ],
            "empty": "No committee members are assigned."
          }
        },
        {
          "x": 550,
          "y": 400,
          "w": 370,
          "h": 60,
          "name": "Funding check",
          "block": {
            "kind": "check",
            "key": "FUNDING_TIES_HOLD"
          }
        }
      ]
    }
  ]
}$definition$::jsonb, 1
WHERE NOT EXISTS (SELECT 1 FROM public.report_templates WHERE client_id IS NULL AND template_code = 'IC_DECK');

INSERT INTO public.report_template_versions (template_id, version, definition, note)
SELECT t.id, 1, t.definition, 'Shipped template' FROM public.report_templates t
WHERE t.client_id IS NULL AND t.template_code = 'IC_DECK'
  AND NOT EXISTS (SELECT 1 FROM public.report_template_versions v WHERE v.template_id = t.id AND v.version = 1);
