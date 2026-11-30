-- Shipped report templates (shared by every client). Written from
-- packages/graphql/src/lib/report-engine/templates/*.json by template-seed.ts; do not edit by hand.
-- A template already in the database is left as it is, so a designer's changes survive a re-seed.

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
