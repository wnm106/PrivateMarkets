-- Sample data: a full year of accounting for Halyard Senior Credit Fund II, so the Accounting landing
-- (the fund's GAV story, each position's accrual, activity and trial balance) has a story to tell.
--
-- What the earlier samples left out, and this adds:
--   * A USD Term SOFR 3M forward curve (market data). The fund's floating loans and its credit facility
--     carry a spread over Term SOFR but no fixing, so nothing accrued on them. The curve sits at 3.95%
--     through the third quarter (the coupons on file are spread + 3.95%) and resets to 3.85% on
--     September 30.
--   * Interest received for the first and second quarters, at the coupon on file, on the calendar
--     quarter ends the engine pays on. The third quarter's receipts were already on file.
--   * Fenwick Packaging, marked as exited, held $30m with no terms and a zero mark: it now has its terms
--     (Term SOFR + 5.25%), a par mark at the opening and is repaid at par with its last coupon on March 31.
--   * Marks from the loan servicing system (WSO) near par at the opening and March 31, after the
--     September 30 repayments, sales and purchases, and at the October and November month ends. The
--     earlier samples marked positions far from their par at the opening, and before the September 30
--     flows at quarter end. Interest accrued at the opening is one day's, December 31's: coupons were paid that day.
--   * Fourth quarter activity: a Cobalt add-on at 99.0, a Northwind cash sweep, a Vantage amendment fee,
--     a Kestrel delayed draw on December 2 and a Ridgeline prepayment on December 3.
--
-- Left as they are: the administrator's schedule (FUND_ADMIN) and our book's marks (INTERNAL) at
-- September 30, which the fund reconciliation compares, and every record and value the other samples wrote.
-- The opening values end June 29 so the reconciliation's June 30 look-back reads what it did.
--
-- Rerunning replaces what this seed wrote (metadata accountingStorySample), and nothing else.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"accountingStorySample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'WSO';
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HSCF2-POS-01')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.domain_templates WHERE template_code = 'FORWARD_CURVE_STANDARD') THEN
        RAISE NOTICE 'Skipping the Halyard accounting sample: fund %, source %, positions or the forward curve domain missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_flow (entity_code text, position_code text, flow_type text, flow_date date, amount numeric, face numeric, note text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    CREATE TEMP TABLE t_point (entity_code text, start_date date, rate numeric) ON COMMIT DROP;

    INSERT INTO t_flow VALUES
        ('HSCF2-CF-01-INTEREST-2026Q1', 'HSCF2-POS-01', 'INTEREST', DATE '2026-03-31', 1261000.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-01-INTEREST-2026Q2', 'HSCF2-POS-01', 'INTEREST', DATE '2026-06-30', 1275011.11, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-02-INTEREST-2026Q1', 'HSCF2-POS-02', 'INTEREST', DATE '2026-03-31', 1224000.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-02-INTEREST-2026Q2', 'HSCF2-POS-02', 'INTEREST', DATE '2026-06-30', 1237600.00, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-03-INTEREST-2026Q1', 'HSCF2-POS-03', 'INTEREST', DATE '2026-03-31', 1175625.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-03-INTEREST-2026Q2', 'HSCF2-POS-03', 'INTEREST', DATE '2026-06-30', 1188687.50, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-04-INTEREST-2026Q1', 'HSCF2-POS-04', 'INTEREST', DATE '2026-03-31', 945000.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-04-INTEREST-2026Q2', 'HSCF2-POS-04', 'INTEREST', DATE '2026-06-30', 955500.00, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-05-INTEREST-2026Q1', 'HSCF2-POS-05', 'INTEREST', DATE '2026-03-31', 937500.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-05-INTEREST-2026Q2', 'HSCF2-POS-05', 'INTEREST', DATE '2026-06-30', 947916.67, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-06-INTEREST-2026Q1', 'HSCF2-POS-06', 'INTEREST', DATE '2026-03-31', 913500.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-06-INTEREST-2026Q2', 'HSCF2-POS-06', 'INTEREST', DATE '2026-06-30', 923650.00, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-07-INTEREST-2026Q1', 'HSCF2-POS-07', 'INTEREST', DATE '2026-03-31', 828000.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-07-INTEREST-2026Q2', 'HSCF2-POS-07', 'INTEREST', DATE '2026-06-30', 837200.00, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-08-INTEREST-2026Q1', 'HSCF2-POS-08', 'INTEREST', DATE '2026-03-31', 718250.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-08-INTEREST-2026Q2', 'HSCF2-POS-08', 'INTEREST', DATE '2026-06-30', 726230.56, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-09-INTEREST-2026Q1', 'HSCF2-POS-09', 'INTEREST', DATE '2026-03-31', 812500.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-09-INTEREST-2026Q2', 'HSCF2-POS-09', 'INTEREST', DATE '2026-06-30', 821527.78, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-10-INTEREST-2026Q1', 'HSCF2-POS-10', 'INTEREST', DATE '2026-03-31', 696500.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-10-INTEREST-2026Q2', 'HSCF2-POS-10', 'INTEREST', DATE '2026-06-30', 704238.89, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-11-INTEREST-2026Q1', 'HSCF2-POS-11', 'INTEREST', DATE '2026-03-31', 663000.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-11-INTEREST-2026Q2', 'HSCF2-POS-11', 'INTEREST', DATE '2026-06-30', 670366.67, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-12-INTEREST-2026Q1', 'HSCF2-POS-12', 'INTEREST', DATE '2026-03-31', 447500.00, NULL, 'Interest for the quarter ended March 31, 2026.'),
        ('HSCF2-CF-12-INTEREST-2026Q2', 'HSCF2-POS-12', 'INTEREST', DATE '2026-06-30', 452472.22, NULL, 'Interest for the quarter ended June 30, 2026.'),
        ('HSCF2-CF-13-INTEREST-2026Q1', 'HSCF2-POS-13', 'INTEREST', DATE '2026-03-31', 690000.00, NULL, 'Final interest, paid with the repayment.'),
        ('HSCF2-CF-13-REPAYMENT-2026Q1', 'HSCF2-POS-13', 'REPAYMENT', DATE '2026-03-31', 30000000, 30000000, 'Repaid at par on refinancing.'),
        ('HSCF2-CF-03-ADDON-2026-10-20', 'HSCF2-POS-03', 'PURCHASE', DATE '2026-10-20', 4950000, 5000000, 'Incremental term loan, $5.0m at 99.0.'),
        ('HSCF2-CF-01-PAYDOWN-2026-11-14', 'HSCF2-POS-01', 'REPAYMENT', DATE '2026-11-14', 3000000, 3000000, 'Excess cash flow sweep.'),
        ('HSCF2-CF-11-FEE-2026-11-20', 'HSCF2-POS-11', 'FEE', DATE '2026-11-20', 130000, NULL, 'Amendment fee, 50 bps on the $26.0m consenting.'),
        ('HSCF2-CF-12-DDTL-2026-12-02', 'HSCF2-POS-12', 'PURCHASE', DATE '2026-12-02', 2000000, 2000000, 'Delayed draw funded at par.'),
        ('HSCF2-CF-10-PAYDOWN-2026-12-03', 'HSCF2-POS-10', 'REPAYMENT', DATE '2026-12-03', 1500000, 1500000, 'Partial prepayment from an asset sale.');

    INSERT INTO t_val VALUES
        ('HSCF2-POS-01', 'MARKET_VALUE', '52260000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-01', 'MARKET_VALUE', '52390000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-01', 'MARKET_VALUE', '37370000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-01', 'MARKET_VALUE', '37462500.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-01', 'MARKET_VALUE', '34510000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-01', 'ACCRUED_CASH_INTEREST_AMOUNT', '14011.11', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48120000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48240000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48360000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48480000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-02', 'MARKET_VALUE', '48480000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-02', 'ACCRUED_CASH_INTEREST_AMOUNT', '13600.00', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '45225000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '45337500.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '57712500.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '62310000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-03', 'MARKET_VALUE', '62465000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-03', 'ACCRUED_CASH_INTEREST_AMOUNT', '13062.50', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '39200000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '38800000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '38285000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '38083500.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-04', 'MARKET_VALUE', '37882000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-04', 'ACCRUED_CASH_INTEREST_AMOUNT', '10500.00', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '31200000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '31500000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '23320000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '23210000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-05', 'MARKET_VALUE', '23100000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-05', 'ACCRUED_CASH_INTEREST_AMOUNT', '10416.67', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42000000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42210000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42399000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42420000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-06', 'MARKET_VALUE', '42420000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-06', 'ACCRUED_CASH_INTEREST_AMOUNT', '10150.00', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '35820000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '36000000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '46708200.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '46777500.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-07', 'MARKET_VALUE', '46662000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-07', 'ACCRUED_CASH_INTEREST_AMOUNT', '9200.00', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '34000000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '34085000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '22066000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '22110000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-08', 'MARKET_VALUE', '22110000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-08', 'ACCRUED_CASH_INTEREST_AMOUNT', '7980.56', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24500000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24250000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24288000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24161500.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-09', 'MARKET_VALUE', '24035000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-09', 'ACCRUED_CASH_INTEREST_AMOUNT', '9027.78', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28140000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28210000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28308000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28280000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-10', 'MARKET_VALUE', '28350000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-10', 'ACCRUED_CASH_INTEREST_AMOUNT', '7738.89', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '25740000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '26000000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '40800000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '40800000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-11', 'MARKET_VALUE', '40700000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-11', 'ACCRUED_CASH_INTEREST_AMOUNT', '7366.67', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '20200000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '20300000.00', DATE '2026-03-31', DATE '2026-06-29'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '28420000.00', DATE '2026-09-30', DATE '2026-10-30'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '28490000.00', DATE '2026-10-31', DATE '2026-11-29'),
        ('HSCF2-POS-12', 'MARKET_VALUE', '28560000.00', DATE '2026-11-30', DATE '9999-12-31'),
        ('HSCF2-POS-12', 'ACCRUED_CASH_INTEREST_AMOUNT', '4972.22', DATE '2025-12-31', DATE '2026-06-29'),
        ('HSCF2-POS-13', 'MARKET_VALUE', '30000000.00', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-POS-13', 'ACCRUED_CASH_INTEREST_AMOUNT', '7666.67', DATE '2025-12-31', DATE '2026-03-30'),
        ('HSCF2-SEC-13', 'SPREAD_BPS', '525', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-SEC-13', 'COUPON_RATE', '9.2', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-SEC-13', 'IS_FIXED_RATE', 'false', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-SEC-13', 'LIEN_PRIORITY', 'FIRST_LIEN', DATE '2020-01-01', DATE '9999-12-31'),
        ('HSCF2-SEC-13', 'MATURITY_DATE', '2028-09-30', DATE '2020-01-01', DATE '9999-12-31');

    INSERT INTO t_point VALUES
        ('USD-TERM-SOFR-3M-2025-09-30', DATE '2025-09-30', 4.05),
        ('USD-TERM-SOFR-3M-2025-12-31', DATE '2025-12-31', 3.95),
        ('USD-TERM-SOFR-3M-2026-03-31', DATE '2026-03-31', 3.95),
        ('USD-TERM-SOFR-3M-2026-06-30', DATE '2026-06-30', 3.95),
        ('USD-TERM-SOFR-3M-2026-09-30', DATE '2026-09-30', 3.85),
        ('USD-TERM-SOFR-3M-2026-12-31', DATE '2026-12-31', 3.70),
        ('USD-TERM-SOFR-3M-2027-03-31', DATE '2027-03-31', 3.60),
        ('USD-TERM-SOFR-3M-2027-06-30', DATE '2027-06-30', 3.50),
        ('USD-TERM-SOFR-3M-2027-09-30', DATE '2027-09-30', 3.45),
        ('USD-TERM-SOFR-3M-2027-12-31', DATE '2027-12-31', 3.40);

    -- Records: the curve, its points and the cash flows.
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT n.entity_code, n.domain_code, t.id, n.entity_name, n.description, v_client, TRUE, v_mark
    FROM (
        SELECT 'USD-TERM-SOFR-3M' AS entity_code, 'FORWARD_CURVE' AS domain_code, 'USD Term SOFR 3M' AS entity_name,
               'Term SOFR 3M fixings and forwards, quarterly (sample).' AS description
        UNION ALL
        SELECT p.entity_code, 'FORWARD_RATE', 'Term SOFR 3M from ' || to_char(p.start_date, 'Mon DD, YYYY'), 'One quarter on the USD Term SOFR 3M curve.' FROM t_point p
        UNION ALL
        SELECT f.entity_code, 'CASH_FLOW', pos.entity_name || ' ' || f.flow_type || ' ' || f.flow_date::text, f.note
        FROM t_flow f JOIN entity_instances.master_entities pos ON pos.entity_code = f.position_code AND pos.client_id = v_client
    ) n
    JOIN metadata_register.domain_templates t ON t.template_code = CASE n.domain_code WHEN 'CASH_FLOW' THEN 'STANDARD_CASHFLOW' ELSE n.domain_code || '_STANDARD' END
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = n.entity_code AND x.client_id = v_client);

    -- The records' own values join the others to be written.
    INSERT INTO t_val
    SELECT 'USD-TERM-SOFR-3M', a, v, DATE '2020-01-01', DATE '9999-12-31'
    FROM (VALUES ('CURVE_NAME', 'USD Term SOFR 3M'), ('CURVE_CURRENCY', 'USD'), ('CURVE_INDEX', 'TERM_SOFR'), ('CURVE_AS_OF_DATE', '2026-11-30')) x(a, v);
    INSERT INTO t_val
    SELECT p.entity_code, x.a, x.v, DATE '2020-01-01', DATE '9999-12-31'
    FROM t_point p
    CROSS JOIN LATERAL (VALUES ('FORWARD_TENOR', '3M'), ('FORWARD_RATE_VALUE', p.rate::text), ('FORWARD_START_DATE', p.start_date::text),
                               ('FORWARD_MATURITY_DATE', ((p.start_date + INTERVAL '3 months')::date)::text)) x(a, v);
    INSERT INTO t_val
    SELECT f.entity_code, x.a, x.v, DATE '2020-01-01', DATE '9999-12-31'
    FROM t_flow f
    CROSS JOIN LATERAL (VALUES ('CASHFLOW_TYPE', f.flow_type), ('CASHFLOW_DATE', f.flow_date::text), ('AMOUNT', f.amount::text),
                               ('CASHFLOW_FACE_AMOUNT', f.face::text), ('PAYMENT_STATUS', 'RECEIVED'), ('CURRENCY', 'USD')) x(a, v)
    WHERE x.v IS NOT NULL;

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'accountingStorySample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.vfrom, v.vto, v_rank, v_mark
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    -- Links: each point to its curve, each cash flow to its position.
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, l.rel_code, TRUE, DATE '2020-01-01', v_mark
    FROM (
        SELECT 'USD-TERM-SOFR-3M' AS parent_code, entity_code AS child_code, 'CURVE_FORWARD_RATE' AS rel_code FROM t_point
        UNION ALL SELECT position_code, entity_code, 'POSITION_CASHFLOW' FROM t_flow
    ) l
    JOIN entity_instances.master_entities p ON p.entity_code = l.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = l.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = l.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = l.rel_code
    );

    RAISE NOTICE 'Halyard accounting sample: % cash flows, % curve points, % values', (SELECT count(*) FROM t_flow), (SELECT count(*) FROM t_point), (SELECT count(*) FROM t_val);
END $$;
