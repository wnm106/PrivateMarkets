-- Seed: the shared document template for NAV statements (an administrator's NAV pack, or a fund's 10-Q or 10-K).
--
-- Its sections are the ten parts of the NAV pack (docs/NAV_PACK.md). The four primary statements and the schedule
-- of investments are sections of their own, since a pack prints each under its own title, and also carry the
-- financial statements' tag. Each section tags every passage under it
-- (pack:capital-accounts, statement:cash-flows, ...), so a search can be kept to one part of the pack, and its
-- topics let a question about fees or investors find the tables that hold them (docs/DOCUMENTS.md, Search).
--
-- Shared (no client), so every client's NAV statements are tagged against it unless the client publishes its own.
-- Published as version 1 only when the type has no shared published template yet, so a template someone has
-- refined is left alone, and it runs twice without change. Search routes are built the first time a document
-- uses it. Needs 20261118150000_document_content and 20261118170000_document_refinement.

DO $$
DECLARE
    v_type UUID;
BEGIN
    SELECT id INTO v_type FROM docs.document_types WHERE type_code = 'NAV_STATEMENT' AND client_id IS NULL;
    IF v_type IS NULL THEN
        RAISE NOTICE 'Skipping the NAV pack template: the shared NAV_STATEMENT document type is missing';
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM docs.templates WHERE type_id = v_type AND client_id IS NULL AND status = 'PUBLISHED') THEN
        RAISE NOTICE 'The shared NAV statement template is already published; left as it is';
        RETURN;
    END IF;

    INSERT INTO docs.templates (client_id, type_id, version, status, sections, topics, notes, published_at)
    VALUES (
        NULL,
        v_type,
        COALESCE((SELECT MAX(version) FROM docs.templates WHERE type_id = v_type AND client_id IS NULL), 0) + 1,
        'PUBLISHED',
        $sections$[
  {"code":"NAV_BRIDGE","title":"NAV summary and bridge","parentCode":null,"aliases":["NAV Summary and Bridge","Net asset value summary","NAV bridge","NAV roll-forward","Summary of net asset value"],"tags":["pack:nav-bridge"],"guidance":"Opening NAV, contributions, distributions, income, expenses, gains and closing NAV for the period.","required":true,"order":1,"seenIn":0},
  {"code":"FINANCIAL_STATEMENTS","title":"Financial statements","parentCode":null,"aliases":["Financial Statements","Condensed financial statements","Consolidated financial statements"],"tags":["pack:financial-statements"],"guidance":"The four primary statements and the schedule of investments.","required":true,"order":2,"seenIn":0},
  {"code":"BALANCE_SHEET","title":"Statements of assets and liabilities","parentCode":null,"aliases":["Statement of Assets and Liabilities","Statements of Assets and Liabilities","Balance sheet","Balance sheets","Statements of financial condition","Statement of net assets"],"tags":["pack:financial-statements","statement:balance-sheet"],"guidance":"Investments, cash, receivables, debt, payables and net assets at the period end and the date compared with.","required":true,"order":3,"seenIn":0},
  {"code":"OPERATIONS","title":"Statements of operations","parentCode":null,"aliases":["Statement of Operations","Statements of Operations","Income statement","Statements of income"],"tags":["pack:financial-statements","statement:operations"],"guidance":"Investment income, expenses, net investment income, realized and unrealized gains.","required":true,"order":4,"seenIn":0},
  {"code":"CHANGES","title":"Statements of changes in net assets","parentCode":null,"aliases":["Statement of Changes in Net Assets","Statements of Changes in Net Assets","Statement of changes in partners' capital","Statements of changes in partners' capital"],"tags":["pack:financial-statements","statement:changes-in-net-assets"],"guidance":"How net assets moved: operations, contributions, distributions and other capital.","required":true,"order":5,"seenIn":0},
  {"code":"CASH_FLOWS","title":"Statements of cash flows","parentCode":null,"aliases":["Statement of Cash Flows","Statements of Cash Flows","Cash flow statement"],"tags":["pack:financial-statements","statement:cash-flows"],"guidance":"Operating, investing and financing cash flows and the change in cash.","required":true,"order":6,"seenIn":0},
  {"code":"SCHEDULE","title":"Schedule of investments","parentCode":null,"aliases":["Schedule of Investments","Consolidated Schedule of Investments","Schedules of investments","Portfolio of investments"],"tags":["pack:financial-statements","statement:schedule-of-investments"],"guidance":"Each investment: asset class, industry, company, rate, maturity, par, cost and fair value.","required":true,"order":7,"seenIn":0},
  {"code":"NOTES","title":"Notes to the financial statements","parentCode":null,"aliases":["Notes to the Financial Statements","Notes to Financial Statements","Notes to consolidated financial statements"],"tags":["pack:notes"],"guidance":"Organization, accounting policies, fair value, fees, borrowings, commitments and subsequent events.","required":true,"order":8,"seenIn":0},
  {"code":"TRIAL_BALANCE","title":"Trial balance","parentCode":null,"aliases":["Trial Balance","General ledger trial balance","GL trial balance"],"tags":["pack:trial-balance"],"guidance":"Every ledger account with its debit, credit and balance.","required":false,"order":9,"seenIn":0},
  {"code":"CAPITAL_ACCOUNTS","title":"Capital account summary","parentCode":null,"aliases":["Capital Account Summary","Partners' capital","Statement of partners' capital","PCAP","Investor capital accounts","Capital account statements"],"tags":["pack:capital-accounts"],"guidance":"Each investor's opening capital, contributions, distributions, allocated income, fees, carry and closing capital.","required":false,"order":10,"seenIn":0},
  {"code":"MANAGEMENT_FEE","title":"Management fee calculation","parentCode":null,"aliases":["Management Fee Calculation","Management fee","Fee calculation","Base management fee"],"tags":["pack:management-fee"],"guidance":"The fee basis, rate, days and the fee charged, by investor when it differs.","required":false,"order":11,"seenIn":0},
  {"code":"CARRIED_INTEREST","title":"Carried interest and waterfall","parentCode":null,"aliases":["Carried Interest: Hypothetical Liquidation Waterfall","Carried interest","Distribution waterfall","Hypothetical liquidation waterfall","Incentive fee calculation"],"tags":["pack:carried-interest"],"guidance":"Return of capital, preferred return, catch-up and carry split, and the carry held by the general partner.","required":false,"order":12,"seenIn":0},
  {"code":"VALUATION","title":"Valuation support","parentCode":null,"aliases":["Valuation Support Summary","Valuation summary","Valuation support","Fair value support"],"tags":["pack:valuation"],"guidance":"Each investment's fair value and the report, memo or model that supports it.","required":false,"order":13,"seenIn":0},
  {"code":"CAPITAL_ACTIVITY","title":"Capital calls and distributions","parentCode":null,"aliases":["Capital Calls and Distributions","Capital activity","Call and distribution summary","Capital call notices","Distribution notices"],"tags":["pack:capital-activity"],"guidance":"Calls and distributions in the period, their dates, amounts and what is still outstanding.","required":false,"order":14,"seenIn":0},
  {"code":"COMMITMENTS","title":"Commitments and unfunded commitments","parentCode":null,"aliases":["Commitments and Unfunded Commitments","Commitments","Unfunded commitments","Commitment schedule"],"tags":["pack:commitments"],"guidance":"Each investor's commitment, contributed to date and unfunded.","required":false,"order":15,"seenIn":0},
  {"code":"FX","title":"FX translation and exposure","parentCode":null,"aliases":["Foreign currency translation","FX exposure","Currency exposure","FX translation"],"tags":["pack:fx"],"guidance":"Rates applied, exposure by currency, FX gains and hedges.","required":false,"order":16,"seenIn":0}
]$sections$::jsonb,
        $topics$[
  {"code":"nav","title":"Net asset value","description":"Net assets, the NAV bridge, the roll-forward from opening to closing NAV, and NAV per share or unit."},
  {"code":"income","title":"Investment income","description":"Interest, PIK, dividends and fee income, accruals and interest receivable."},
  {"code":"expenses","title":"Fees and expenses","description":"The management fee, its basis and rate, professional and administration fees, interest on borrowings and other expenses."},
  {"code":"carry","title":"Carried interest","description":"The preferred return, catch-up, carry split and the carry held by or paid to the general partner."},
  {"code":"investors","title":"Investors and capital","description":"Investors' commitments, contributions, distributions, capital accounts, ownership and unfunded commitments."},
  {"code":"investments","title":"Investments and valuation","description":"The schedule of investments, fair value, cost, marks, valuation methods and support, realized and unrealized gains."},
  {"code":"financing","title":"Cash and financing","description":"Cash, the credit facility or subscription line, borrowings and repayments, and cash flows."}
]$topics$::jsonb,
        'The ten parts of an administrator''s NAV pack (docs/NAV_PACK.md). Seeded from supabase/seed/nav_pack_document_template.sql.',
        NOW()
    );
END $$;
