-- How the ledger works out the NAV chart's totals, and the lines no account posts to
-- (migration 20270250100000_statement_lines). A book's statements on Accounting > Statements add
-- each chart line up from the accounts that report on it (accounting.accounts.statement_line);
-- a line with a ledgerSum is worked out from other lines instead:
--
--   {"line": CODE}                  that line's figure; "sign": -1 takes it away
--   {"section": S, "role": "LINE"}  every line of that role in the section
--   "at": "opening"                 the figure the day before the period ("moved": closing less opening)
--
-- The administrator's figures are not touched: these are only how our ledger lays out the same lines.
-- Safe to run again.

UPDATE metadata_register.attribute_register r
SET validation_rules = jsonb_set(r.validation_rules, '{navLine,ledgerSum}', s.sums::JSONB)
FROM (VALUES
    ('NAV_BS_TOTAL_ASSETS', '[{"line":"NAV_BS_INVESTMENTS"},{"section":"BS_ASSET","role":"LINE"},{"section":"BS_ASSET","role":"DETAIL"}]'),
    ('NAV_BS_TOTAL_LIABILITIES', '[{"section":"BS_LIABILITY","role":"LINE"}]'),
    ('NAV_BS_NET_ASSETS', '[{"line":"NAV_BS_TOTAL_ASSETS"},{"line":"NAV_BS_TOTAL_LIABILITIES","sign":-1}]'),
    ('NAV_BS_ACCUMULATED', '[{"line":"NAV_BS_NET_ASSETS"},{"line":"NAV_BS_CONTRIBUTIONS","sign":-1},{"line":"NAV_BS_DISTRIBUTIONS","sign":-1},{"line":"NAV_BS_SHARES_AT_PAR","sign":-1},{"line":"NAV_BS_PAID_IN_CAPITAL","sign":-1}]'),
    ('NAV_BS_TOTAL_LIABILITIES_NET_ASSETS', '[{"line":"NAV_BS_TOTAL_LIABILITIES"},{"line":"NAV_BS_NET_ASSETS"}]'),
    ('NAV_OP_TOTAL_INCOME', '[{"line":"NAV_OP_CASH_INTEREST"},{"line":"NAV_OP_PIK"},{"line":"NAV_OP_FEE_INCOME"}]'),
    ('NAV_OP_GROSS_EXPENSES', '[{"line":"NAV_OP_MGMT_FEE"},{"line":"NAV_OP_INCENTIVE_FEE"},{"line":"NAV_OP_FACILITY_INTEREST"},{"line":"NAV_OP_SERVICING_FEES"},{"line":"NAV_OP_PROFESSIONAL"},{"line":"NAV_OP_OTHER"}]'),
    ('NAV_OP_TOTAL_EXPENSES', '[{"line":"NAV_OP_GROSS_EXPENSES"},{"line":"NAV_OP_EXPENSE_SUPPORT"}]'),
    ('NAV_OP_NET_INVESTMENT_INCOME', '[{"line":"NAV_OP_TOTAL_INCOME"},{"line":"NAV_OP_TOTAL_EXPENSES","sign":-1}]'),
    ('NAV_OP_REALIZED_TOTAL', '[{"line":"NAV_OP_REALIZED"},{"line":"NAV_OP_REALIZED_OTHER"}]'),
    ('NAV_OP_UNREALIZED_TOTAL', '[{"line":"NAV_OP_UNREALIZED"},{"line":"NAV_OP_UNREALIZED_OTHER"}]'),
    ('NAV_OP_TOTAL_GAIN', '[{"line":"NAV_OP_REALIZED_TOTAL"},{"line":"NAV_OP_UNREALIZED_TOTAL"}]'),
    ('NAV_OP_NET_INCREASE', '[{"line":"NAV_OP_NET_INVESTMENT_INCOME"},{"line":"NAV_OP_TOTAL_GAIN"}]'),
    ('NAV_CH_NET_INVESTMENT_INCOME', '[{"line":"NAV_OP_NET_INVESTMENT_INCOME"}]'),
    ('NAV_CH_REALIZED', '[{"line":"NAV_OP_REALIZED_TOTAL"}]'),
    ('NAV_CH_UNREALIZED', '[{"line":"NAV_OP_UNREALIZED_TOTAL"}]'),
    ('NAV_CH_NET_OPERATIONS', '[{"line":"NAV_CH_NET_INVESTMENT_INCOME"},{"line":"NAV_CH_REALIZED"},{"line":"NAV_CH_UNREALIZED"}]'),
    ('NAV_CH_CONTRIBUTIONS', '[{"line":"NAV_BS_CONTRIBUTIONS","at":"moved"}]'),
    ('NAV_CH_DISTRIBUTIONS', '[{"line":"NAV_BS_DISTRIBUTIONS","at":"moved"}]'),
    ('NAV_CH_OTHER_CAPITAL', '[{"line":"NAV_BS_NET_ASSETS","at":"moved"},{"line":"NAV_CH_NET_OPERATIONS","sign":-1},{"line":"NAV_CH_CONTRIBUTIONS","sign":-1},{"line":"NAV_CH_DISTRIBUTIONS","sign":-1},{"line":"NAV_CH_REINVESTMENT","sign":-1},{"line":"NAV_CH_REPURCHASES","sign":-1}]'),
    ('NAV_CH_NET_CAPITAL', '[{"line":"NAV_CH_CONTRIBUTIONS"},{"line":"NAV_CH_DISTRIBUTIONS"},{"line":"NAV_CH_REINVESTMENT"},{"line":"NAV_CH_REPURCHASES"},{"line":"NAV_CH_OTHER_CAPITAL"}]'),
    ('NAV_CH_TOTAL_INCREASE', '[{"line":"NAV_CH_NET_OPERATIONS"},{"line":"NAV_CH_NET_CAPITAL"}]'),
    ('NAV_CH_BEGINNING', '[{"line":"NAV_BS_NET_ASSETS","at":"opening"}]'),
    ('NAV_CH_ENDING', '[{"line":"NAV_CH_BEGINNING"},{"line":"NAV_CH_TOTAL_INCREASE"}]')
) AS s(code, sums)
WHERE r.attribute_code = s.code
  AND r.domain_code = 'NAV_STATEMENT'
  AND r.validation_rules ? 'navLine';
