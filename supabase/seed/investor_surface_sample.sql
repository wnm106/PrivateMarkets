-- Sample records for the Investor surface. Safe to run again. Needs 20261126100000.
--
-- Before this seed the sample client had twelve investors, each with one commitment to one
-- fund (Halyard Senior Credit Fund II), no capital account statements, and nothing on a fund
-- to say what kind of vehicle it is. This adds what one investor read across funds needs:
--
--   * Investor profiles: domicile, tax status, assets, private markets target, investor
--     since, KYC status and consultant on the twelve investors, and six more investors.
--   * Vehicle roles on the Halyard fund programs and their vehicles, and a strategy, vintage
--     and total commitments on the five vehicles investors come in through:
--       Cascade CO II: Main Fund (main fund)        Cascade CO II: Co-Invest (co-invest vehicle)
--       Meridian DL IV: Onshore LP (main fund)      Meridian DL IV: Pension SMA (separate account)
--       Pioneer OC: Overseas Feeder (feeder)
--   * 27 commitments to those vehicles. On each vehicle they add up to the vehicle's total
--     commitments, so the fund reconciliation's commitments check ties.
--   * A capital account statement (PCAP) for every one of those commitments for every quarter
--     from the vehicle's first close to 30 June 2026. Each rolls from opening to closing.
--
-- Gross to net. Each statement's profit is the vehicle's own gross return less what an
-- investor pays, so net is always below gross by the fees, expenses and carry:
--   gross      the quarter's return on the vehicle's positions (market value at the start
--              and end of the quarter and the cash flows between), as the Performance surface
--              measures gross, applied to the investor's opening capital. A quarter with no
--              positions to measure falls back to the schedule's gross_pct.
--   fee        the management fee charged (CAPACCT_MGMT_FEE): the fee rate on commitment for
--              the quarter. Larger investors pay 1.00% where the headline rate is above that.
--   expenses   fund expenses at the vehicle's expense rate on opening capital.
--   profit     CAPACCT_PNL = gross - fee - expenses, the profit allocated after fee and expenses.
--   carry      CAPACCT_CARRY = the vehicle's carry share of a positive profit, as a negative.
--   closing    opening + contributions - distributions + profit + carry.
-- Contributions and distributions are dated at the quarter end, as the statement shows them,
-- so they earn nothing in the quarter they arrive.
--
-- Two things are left out on purpose:
--   * The 30 September 2026 statements. The fund reconciliation reads capital accounts dated
--     at a fund's statement period end and checks that they add up to its net assets. The
--     Halyard vehicles' NAV statements are dated 30 September 2026 and hold two lines each, so
--     statements at that date would show as breaks there. On the Investor surface the quarter
--     shows as a statement not yet on file.
--   * Statements for Halyard Senior Credit Fund II. Its investors show their commitment share
--     of the fund's calls, distributions and NAV, marked as estimated, which is what the
--     surface does for any commitment with no statement on file.
--
-- A value a record already holds is kept. Every row is stamped with the date it was true
-- from, so an earlier knowledge date finds it.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    c record;
    s record;
    v_opening numeric;
    v_contributed numeric;
    v_distributed numeric;
    v_contrib numeric;
    v_dist numeric;
    v_gross numeric;
    v_fee numeric;
    v_fee_rate numeric;
    v_expenses numeric;
    v_pnl numeric;
    v_carry numeric;
    v_mv uuid;
    v_flow_amount uuid;
    v_flow_date uuid;
    d date;
    v_closing numeric;
    v_code text;
    v_quarter text;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'FUND_VEHICLE_ROLE')
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'HALY-FUND-CCF-MAIN') THEN
        RAISE NOTICE 'Skipping the investor surface seed: client %, source %, the vehicle role attribute or the Halyard funds are missing', v_client, v_src;
        RETURN;
    END IF;

    -- ---------- investors ----------
    CREATE TEMP TABLE t_inv (
        code text, name text, is_new boolean, itype text, domicile text, tax text, aum text, pm text,
        since text, kyc text, consultant text) ON COMMIT DROP;
    INSERT INTO t_inv VALUES
        ('HSCF2-INV-ashford',   'Ashford Endowment',               FALSE, 'ENDOWMENT',       'US', 'TAX_EXEMPT', '4200000000',  '32', '2021-06-15', 'CLEARED',     'Larkspur Advisors'),
        ('HSCF2-INV-brandt',    'Brandt Holdings',                 FALSE, 'FAMILY_OFFICE',   'US', 'TAXABLE',    '1100000000',  '25', '2022-09-01', 'REFRESH_DUE', NULL),
        ('HSCF2-INV-calder',    'Calder Family Trust',             FALSE, 'FAMILY_OFFICE',   'US', 'TAXABLE',    '450000000',   '20', '2023-03-20', 'CLEARED',     NULL),
        ('HSCF2-INV-crestline', 'Crestline Insurance Co.',         FALSE, 'INSURANCE',       'US', 'TAXABLE',    '38000000000', '9',  '2020-11-02', 'CLEARED',     'Fenwick Consulting Group'),
        ('HSCF2-INV-eastbrook', 'Eastbrook Pension Plan',          FALSE, 'PENSION',         'US', 'TAX_EXEMPT', '62000000000', '14', '2019-05-10', 'CLEARED',     'Northbay Investment Consulting'),
        ('HSCF2-INV-gp',        'GP and affiliates',               FALSE, 'GENERAL_PARTNER', 'US', 'TAXABLE',    NULL,          NULL, '2019-01-01', 'CLEARED',     NULL),
        ('HSCF2-INV-lakeshore', 'Lakeshore Insurance',             FALSE, 'INSURANCE',       'US', 'TAXABLE',    '21000000000', '8',  '2021-02-18', 'CLEARED',     'Fenwick Consulting Group'),
        ('HSCF2-INV-marlow',    'Marlow Family Office',            FALSE, 'FAMILY_OFFICE',   'GB', 'NON_US',     '2300000000',  '28', '2022-01-12', 'IN_REVIEW',   NULL),
        ('HSCF2-INV-northgate', 'Northgate Teachers'' Retirement', FALSE, 'PENSION',         'US', 'TAX_EXEMPT', '88000000000', '16', '2019-03-01', 'CLEARED',     'Northbay Investment Consulting'),
        ('HSCF2-INV-oakhaven',  'Oakhaven Foundation',             FALSE, 'FOUNDATION',      'US', 'TAX_EXEMPT', '1600000000',  '22', '2023-07-07', 'CLEARED',     'Larkspur Advisors'),
        ('HSCF2-INV-pinnacle',  'Pinnacle Re',                     FALSE, 'INSURANCE',       'BM', 'NON_US',     '12000000000', '6',  '2022-05-25', 'CLEARED',     NULL),
        ('HSCF2-INV-sterling',  'Sterling Wealth Platform',        FALSE, 'FUND_OF_FUNDS',   'US', 'TAXABLE',    '9500000000',  '12', '2021-10-04', 'REFRESH_DUE', NULL),
        ('HALY-INV-kestrel',    'Kestrel Public Employees'' Pension', TRUE, 'PENSION',       'US', 'TAX_EXEMPT', '47000000000', '15', '2024-06-28', 'CLEARED',     'Northbay Investment Consulting'),
        ('HALY-INV-wyndham',    'Wyndham University Endowment',    TRUE,  'ENDOWMENT',       'US', 'TAX_EXEMPT', '7800000000',  '35', '2024-06-28', 'CLEARED',     'Larkspur Advisors'),
        ('HALY-INV-norvik',     'Norvik Pensjonskasse',            TRUE,  'PENSION',         'NO', 'NON_US',     '31000000000', '11', '2024-09-30', 'CLEARED',     NULL),
        ('HALY-INV-castellan',  'Castellan Life Assurance',        TRUE,  'INSURANCE',       'GB', 'NON_US',     '54000000000', '7',  '2024-06-28', 'IN_REVIEW',   'Fenwick Consulting Group'),
        ('HALY-INV-tamarind',   'Tamarind Capital Partners',       TRUE,  'FUND_OF_FUNDS',   'SG', 'NON_US',     '3400000000',  '100', '2024-09-30', 'CLEARED',    NULL),
        ('HALY-INV-holloway',   'Holloway Family Office',          TRUE,  'FAMILY_OFFICE',   'US', 'TAXABLE',    '900000000',   '30', '2024-09-30', 'NOT_STARTED', NULL);

    -- ---------- vehicles: role, strategy, vintage, and for the five investors come in through, the terms ----------
    CREATE TEMP TABLE t_fund (code text, role text, strategy text, vintage text) ON COMMIT DROP;
    INSERT INTO t_fund VALUES
        ('HSCF2-FUND',         'MAIN_FUND', NULL,                    NULL),
        ('HALY-FUND-CCF',      'PROGRAM',   'SPECIAL_SITUATIONS',    '2024'),
        ('HALY-FUND-CCF-MAIN', 'MAIN_FUND', 'SPECIAL_SITUATIONS',    '2024'),
        ('HALY-FUND-CCF-CO',   'CO_INVEST', 'SPECIAL_SITUATIONS',    '2024'),
        ('HALY-FUND-MDL',      'PROGRAM',   'DIRECT_LENDING',        '2024'),
        ('HALY-FUND-MDL-ON',   'MAIN_FUND', 'DIRECT_LENDING',        '2024'),
        ('HALY-FUND-MDL-OFF',  'FEEDER',    'DIRECT_LENDING',        '2024'),
        ('HALY-FUND-MDL-SMA',  'SMA',       'DIRECT_LENDING',        '2024'),
        ('HALY-FUND-POC',      'PROGRAM',   'OPPORTUNISTIC_CREDIT',  '2025'),
        ('HALY-FUND-POC-MAIN', 'MAIN_FUND', 'OPPORTUNISTIC_CREDIT',  '2025'),
        ('HALY-FUND-POC-OVS',  'FEEDER',    'OPPORTUNISTIC_CREDIT',  '2025');

    -- short: used in record codes. fee (percent a year on commitment), expense_pct (percent a year
    -- on capital) and carry_share: the vehicle's terms as they reach an investor's statement.
    CREATE TEMP TABLE t_veh (code text, short text, first_close date, total numeric, fee numeric, carry_share numeric, expense_pct numeric) ON COMMIT DROP;
    INSERT INTO t_veh VALUES
        ('HALY-FUND-CCF-MAIN', 'CCFMAIN', DATE '2024-09-30', 600000000, 1.25, 0.10, 0.20),
        ('HALY-FUND-CCF-CO',   'CCFCO',   DATE '2024-09-30', 300000000, 0.25, 0.05, 0.10),
        ('HALY-FUND-MDL-ON',   'MDLON',   DATE '2024-06-28', 750000000, 1.25, 0.10, 0.20),
        ('HALY-FUND-MDL-SMA',  'MDLSMA',  DATE '2024-06-28', 200000000, 0.85, 0.05, 0.10),
        ('HALY-FUND-POC-OVS',  'POCOVS',  DATE '2025-03-31', 175000000, 1.25, 0.10, 0.20);

    -- Each quarter: percent of commitment called, percent of commitment distributed, and the
    -- quarter's gross return, used only when the vehicle has no positions to measure it from.
    CREATE TEMP TABLE t_sched (code text, period_end date, call_pct numeric, dist_pct numeric, gross_pct numeric) ON COMMIT DROP;
    INSERT INTO t_sched VALUES
        ('HALY-FUND-CCF-MAIN', DATE '2024-09-30', 20, 0,   0.4), ('HALY-FUND-CCF-MAIN', DATE '2024-12-31', 15, 0,   2.2),
        ('HALY-FUND-CCF-MAIN', DATE '2025-03-31', 14, 1.0, 2.6), ('HALY-FUND-CCF-MAIN', DATE '2025-06-30', 12, 1.5, 2.8),
        ('HALY-FUND-CCF-MAIN', DATE '2025-09-30', 10, 2.0, 2.5), ('HALY-FUND-CCF-MAIN', DATE '2025-12-31', 8,  2.5, 3.0),
        ('HALY-FUND-CCF-MAIN', DATE '2026-03-31', 7,  3.0, 2.4), ('HALY-FUND-CCF-MAIN', DATE '2026-06-30', 5,  3.5, 2.7),
        ('HALY-FUND-CCF-CO',   DATE '2024-09-30', 20, 0,   0.6), ('HALY-FUND-CCF-CO',   DATE '2024-12-31', 15, 0,   2.6),
        ('HALY-FUND-CCF-CO',   DATE '2025-03-31', 14, 1.0, 3.0), ('HALY-FUND-CCF-CO',   DATE '2025-06-30', 12, 1.5, 3.2),
        ('HALY-FUND-CCF-CO',   DATE '2025-09-30', 10, 2.0, 2.8), ('HALY-FUND-CCF-CO',   DATE '2025-12-31', 8,  2.5, 3.4),
        ('HALY-FUND-CCF-CO',   DATE '2026-03-31', 7,  3.0, 2.7), ('HALY-FUND-CCF-CO',   DATE '2026-06-30', 4,  3.5, 3.1),
        ('HALY-FUND-MDL-ON',   DATE '2024-06-30', 18, 0,   0.3), ('HALY-FUND-MDL-ON',   DATE '2024-09-30', 14, 0,   2.0),
        ('HALY-FUND-MDL-ON',   DATE '2024-12-31', 12, 1.0, 2.3), ('HALY-FUND-MDL-ON',   DATE '2025-03-31', 11, 1.5, 2.4),
        ('HALY-FUND-MDL-ON',   DATE '2025-06-30', 10, 2.0, 2.5), ('HALY-FUND-MDL-ON',   DATE '2025-09-30', 9,  2.0, 2.3),
        ('HALY-FUND-MDL-ON',   DATE '2025-12-31', 8,  2.5, 2.6), ('HALY-FUND-MDL-ON',   DATE '2026-03-31', 6,  2.5, 2.2),
        ('HALY-FUND-MDL-ON',   DATE '2026-06-30', 4,  3.0, 2.4),
        ('HALY-FUND-MDL-SMA',  DATE '2024-06-30', 18, 0,   0.3), ('HALY-FUND-MDL-SMA',  DATE '2024-09-30', 14, 0,   2.1),
        ('HALY-FUND-MDL-SMA',  DATE '2024-12-31', 12, 1.0, 2.4), ('HALY-FUND-MDL-SMA',  DATE '2025-03-31', 11, 1.5, 2.5),
        ('HALY-FUND-MDL-SMA',  DATE '2025-06-30', 10, 2.0, 2.6), ('HALY-FUND-MDL-SMA',  DATE '2025-09-30', 9,  2.0, 2.4),
        ('HALY-FUND-MDL-SMA',  DATE '2025-12-31', 8,  2.5, 2.7), ('HALY-FUND-MDL-SMA',  DATE '2026-03-31', 4,  2.5, 2.3),
        ('HALY-FUND-MDL-SMA',  DATE '2026-06-30', 2,  3.0, 2.5),
        ('HALY-FUND-POC-OVS',  DATE '2025-03-31', 25, 0,   0.5), ('HALY-FUND-POC-OVS',  DATE '2025-06-30', 18, 0,   2.9),
        ('HALY-FUND-POC-OVS',  DATE '2025-09-30', 15, 1.0, 3.4), ('HALY-FUND-POC-OVS',  DATE '2025-12-31', 12, 1.5, -1.2),
        ('HALY-FUND-POC-OVS',  DATE '2026-03-31', 10, 2.0, 3.1), ('HALY-FUND-POC-OVS',  DATE '2026-06-30', 8,  2.5, 2.8);

    -- ---------- each vehicle's gross return by quarter, from its own positions ----------
    -- Read the way the Performance surface reads gross: the winning MARKET_VALUE of each
    -- position on the day, and each cash flow's CASHFLOW_INVESTOR_AMOUNT (money out negative)
    -- dated inside the quarter. The quarter's return is the gain over the capital at work, with
    -- the flows counted for half the quarter: (end - start + flows) / (start - flows / 2).
    SELECT id INTO v_mv FROM metadata_register.attribute_register WHERE attribute_code = 'MARKET_VALUE';
    SELECT id INTO v_flow_amount FROM metadata_register.attribute_register WHERE attribute_code = 'CASHFLOW_INVESTOR_AMOUNT';
    SELECT id INTO v_flow_date FROM metadata_register.attribute_register WHERE attribute_code = 'CASHFLOW_DATE';

    CREATE TEMP TABLE t_pos ON COMMIT DROP AS
    SELECT DISTINCT v.code, CASE WHEN r.child_entity_id = f.id THEN r.parent_entity_id ELSE r.child_entity_id END AS pid
    FROM t_veh v
    JOIN entity_instances.master_entities f ON f.entity_code = v.code AND f.client_id = v_client
    JOIN entity_instances.entity_relationships r
      ON r.relationship_code = 'POSITION_FUND' AND f.id IN (r.parent_entity_id, r.child_entity_id)
     AND r.system_to > now() AND r.valid_to > current_date;

    CREATE TEMP TABLE t_flow ON COMMIT DROP AS
    WITH links AS (
        SELECT p.code, r.child_entity_id AS fid
        FROM t_pos p
        JOIN entity_instances.entity_relationships r
          ON r.parent_entity_id = p.pid AND r.relationship_code = 'POSITION_CASHFLOW' AND r.system_to > now()
    ), won AS (
        SELECT w.entity_id, w.attribute_id, w.golden_value, w.golden_value_numeric
        FROM golden_master.winning_attribute_values(
            (SELECT array_agg(DISTINCT fid) FROM links), ARRAY[v_flow_amount, v_flow_date], current_date, now()) w
    )
    SELECT l.code,
           left(dt.golden_value, 10)::date AS day,
           amt.golden_value_numeric AS amount
    FROM links l
    JOIN won amt ON amt.entity_id = l.fid AND amt.attribute_id = v_flow_amount AND amt.golden_value_numeric IS NOT NULL
    JOIN won dt ON dt.entity_id = l.fid AND dt.attribute_id = v_flow_date AND dt.golden_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}';

    -- Market value of each vehicle's positions at every quarter end the statements need.
    CREATE TEMP TABLE t_mark (code text, day date, value numeric) ON COMMIT DROP;
    FOR d IN
        SELECT DISTINCT x.day FROM t_sched sc
        CROSS JOIN LATERAL (VALUES (sc.period_end), ((date_trunc('month', sc.period_end) - INTERVAL '2 months' - INTERVAL '1 day')::date)) AS x(day)
    LOOP
        INSERT INTO t_mark
        SELECT p.code, d, sum(w.golden_value_numeric)
        FROM golden_master.winning_attribute_values((SELECT array_agg(DISTINCT pid) FROM t_pos), ARRAY[v_mv], d, now()) w
        JOIN t_pos p ON p.pid = w.entity_id
        GROUP BY p.code;
    END LOOP;

    -- start: the prior quarter end. A quarter whose start has no value, or no capital at work,
    -- keeps the schedule's gross_pct.
    CREATE TEMP TABLE t_gross ON COMMIT DROP AS
    SELECT sc.code, sc.period_end,
           COALESCE(
               CASE WHEN m0.value - COALESCE(fl.total, 0) / 2 > 0
                    THEN round((m1.value - m0.value + COALESCE(fl.total, 0)) / (m0.value - COALESCE(fl.total, 0) / 2) * 100, 4) END,
               sc.gross_pct) AS gross_pct
    FROM t_sched sc
    LEFT JOIN t_mark m0 ON m0.code = sc.code AND m0.day = (date_trunc('month', sc.period_end) - INTERVAL '2 months' - INTERVAL '1 day')::date
    LEFT JOIN t_mark m1 ON m1.code = sc.code AND m1.day = sc.period_end
    LEFT JOIN LATERAL (
        SELECT sum(f.amount) AS total FROM t_flow f
        WHERE f.code = sc.code AND f.day > (date_trunc('month', sc.period_end) - INTERVAL '2 months' - INTERVAL '1 day')::date AND f.day <= sc.period_end
    ) fl ON TRUE;

    -- On each vehicle the commitments add up to its total commitments.
    CREATE TEMP TABLE t_cmt (fund_code text, inv_code text, amount numeric) ON COMMIT DROP;
    INSERT INTO t_cmt VALUES
        ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-northgate', 150000000), ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-crestline', 100000000),
        ('HALY-FUND-CCF-MAIN', 'HALY-INV-kestrel',     90000000), ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-lakeshore',  75000000),
        ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-sterling',   60000000), ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-ashford',    50000000),
        ('HALY-FUND-CCF-MAIN', 'HALY-INV-wyndham',     50000000), ('HALY-FUND-CCF-MAIN', 'HSCF2-INV-oakhaven',   25000000),
        ('HALY-FUND-CCF-CO',   'HSCF2-INV-northgate', 120000000), ('HALY-FUND-CCF-CO',   'HSCF2-INV-crestline',  80000000),
        ('HALY-FUND-CCF-CO',   'HALY-INV-kestrel',     60000000), ('HALY-FUND-CCF-CO',   'HSCF2-INV-marlow',     40000000),
        ('HALY-FUND-MDL-ON',   'HALY-INV-kestrel',    130000000), ('HALY-FUND-MDL-ON',   'HSCF2-INV-northgate', 100000000),
        ('HALY-FUND-MDL-ON',   'HSCF2-INV-lakeshore',  90000000), ('HALY-FUND-MDL-ON',   'HSCF2-INV-sterling',   80000000),
        ('HALY-FUND-MDL-ON',   'HALY-INV-castellan',   80000000), ('HALY-FUND-MDL-ON',   'HALY-INV-wyndham',     70000000),
        ('HALY-FUND-MDL-ON',   'HSCF2-INV-ashford',    60000000), ('HALY-FUND-MDL-ON',   'HALY-INV-holloway',    50000000),
        ('HALY-FUND-MDL-ON',   'HSCF2-INV-oakhaven',   40000000), ('HALY-FUND-MDL-ON',   'HSCF2-INV-brandt',     30000000),
        ('HALY-FUND-MDL-ON',   'HSCF2-INV-calder',     20000000),
        ('HALY-FUND-MDL-SMA',  'HSCF2-INV-eastbrook', 200000000),
        ('HALY-FUND-POC-OVS',  'HALY-INV-norvik',      90000000), ('HALY-FUND-POC-OVS',  'HALY-INV-tamarind',    45000000),
        ('HALY-FUND-POC-OVS',  'HSCF2-INV-pinnacle',   40000000);
    IF EXISTS (
        SELECT 1 FROM t_veh v WHERE v.total <> (SELECT sum(amount) FROM t_cmt x WHERE x.fund_code = v.code)
    ) THEN
        RAISE EXCEPTION 'A vehicle''s commitments do not add up to its total commitments';
    END IF;

    -- ---------- records ----------
    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, valid_from date) ON COMMIT DROP;
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text, valid_from date) ON COMMIT DROP;

    INSERT INTO t_ent
    SELECT code, 'INVESTOR', 'INVESTOR_STANDARD', name, 'Investor in the Halyard funds.' FROM t_inv WHERE is_new;

    -- An investor's profile holds from the day the relationship began.
    INSERT INTO t_val
    SELECT i.code, v.attribute_code, v.val, i.since::date
    FROM t_inv i
    CROSS JOIN LATERAL (VALUES
        ('INVESTOR_TYPE', CASE WHEN i.is_new THEN i.itype END),
        ('INVESTOR_DOMICILE', i.domicile), ('INVESTOR_TAX_STATUS', i.tax), ('INVESTOR_AUM', i.aum),
        ('INVESTOR_PM_TARGET_PCT', i.pm), ('INVESTOR_SINCE', i.since), ('INVESTOR_KYC_STATUS', i.kyc),
        ('INVESTOR_CONSULTANT', i.consultant)
    ) AS v(attribute_code, val)
    WHERE v.val IS NOT NULL;

    INSERT INTO t_val
    SELECT f.code, v.attribute_code, v.val, DATE '2020-01-01'
    FROM t_fund f
    CROSS JOIN LATERAL (VALUES ('FUND_VEHICLE_ROLE', f.role), ('FUND_STRATEGY', f.strategy), ('FUND_VINTAGE', f.vintage)) AS v(attribute_code, val)
    WHERE v.val IS NOT NULL;
    INSERT INTO t_val SELECT code, 'FUND_TOTAL_COMMITMENTS', total::text, first_close FROM t_veh;
    INSERT INTO t_val SELECT code, 'FUND_COMMITMENTS_CLOSED', first_close::text, first_close FROM t_veh;

    -- The first fund's commitments were made at its first close, before its first call.
    INSERT INTO t_val
    SELECT me.entity_code, 'COMMITMENT_DATE', '2024-10-31', DATE '2024-10-31'
    FROM entity_instances.master_entities me
    WHERE me.client_id = v_client AND me.domain_code = 'INVESTOR_COMMITMENT' AND me.entity_code LIKE 'HSCF2-CMT-%';

    FOR c IN
        SELECT x.fund_code, x.inv_code, x.amount, v.short, v.first_close, v.total, v.fee, v.carry_share, v.expense_pct,
               i.name AS inv_name, f.entity_name AS fund_name, split_part(x.inv_code, '-INV-', 2) AS inv_short
        FROM t_cmt x
        JOIN t_veh v ON v.code = x.fund_code
        JOIN t_inv i ON i.code = x.inv_code
        JOIN entity_instances.master_entities f ON f.entity_code = x.fund_code AND f.client_id = v_client
        ORDER BY x.fund_code, x.amount DESC
    LOOP
        v_code := 'HALY-CMT-' || c.short || '-' || c.inv_short;
        INSERT INTO t_ent VALUES (v_code, 'INVESTOR_COMMITMENT', 'INVESTOR_COMMITMENT_STANDARD',
            c.inv_name || ' commitment to ' || c.fund_name, 'Commitment of ' || c.inv_name || ' to ' || c.fund_name || '.');
        INSERT INTO t_val VALUES
            (v_code, 'COMMITMENT_AMOUNT', c.amount::text, c.first_close),
            (v_code, 'COMMITMENT_STATUS', 'CURRENT', c.first_close),
            (v_code, 'COMMITMENT_DATE', c.first_close::text, c.first_close);
        INSERT INTO t_rel VALUES
            (v_code, c.inv_code, 'COMMITMENT_INVESTOR', c.first_close),
            (v_code, c.fund_code, 'COMMITMENT_FUND', c.first_close);

        v_opening := 0;
        v_contributed := 0;
        v_distributed := 0;
        -- A larger investor pays a lower fee where the headline rate is above 1.00%.
        v_fee_rate := CASE WHEN c.amount >= 100000000 AND c.fee > 1 THEN 1.00 ELSE c.fee END;
        FOR s IN
            SELECT t.*, g.gross_pct AS gross FROM t_sched t JOIN t_gross g ON g.code = t.code AND g.period_end = t.period_end
            WHERE t.code = c.fund_code ORDER BY t.period_end
        LOOP
            v_contrib := round(c.amount * s.call_pct / 100);
            v_dist := round(c.amount * s.dist_pct / 100);
            -- Gross to net: the vehicle's gross return on opening capital, less the fee, the
            -- fund's expenses and carry. Money called at the quarter end earns from the next.
            v_gross := round(v_opening * s.gross / 100);
            v_fee := CASE WHEN v_opening + v_contrib > 0 THEN round(c.amount * v_fee_rate / 100 / 4) ELSE 0 END;
            v_expenses := round(v_opening * c.expense_pct / 100 / 4);
            v_pnl := v_gross - v_fee - v_expenses;
            v_carry := -round(greatest(v_pnl, 0) * c.carry_share);
            v_closing := v_opening + v_contrib - v_dist + v_pnl + v_carry;
            v_contributed := v_contributed + v_contrib;
            v_distributed := v_distributed + v_dist;
            v_quarter := 'Q' || extract(quarter FROM s.period_end)::int || ' ' || extract(year FROM s.period_end)::int;
            v_code := 'HALY-PCAP-' || c.short || '-' || c.inv_short || '-' || extract(year FROM s.period_end)::int || 'Q' || extract(quarter FROM s.period_end)::int;
            INSERT INTO t_ent VALUES (v_code, 'CAPITAL_ACCOUNT', 'CAPITAL_ACCOUNT_STANDARD',
                c.inv_name || ' · ' || c.fund_name || ' · ' || v_quarter,
                'Capital account statement of ' || c.inv_name || ' in ' || c.fund_name || ' for ' || v_quarter || '.');
            INSERT INTO t_val VALUES
                (v_code, 'CAPACCT_PERIOD_END', s.period_end::text, s.period_end),
                (v_code, 'CAPACCT_OPENING', v_opening::text, s.period_end),
                (v_code, 'CAPACCT_CONTRIBUTIONS', v_contrib::text, s.period_end),
                (v_code, 'CAPACCT_DISTRIBUTIONS', v_dist::text, s.period_end),
                (v_code, 'CAPACCT_PNL', v_pnl::text, s.period_end),
                (v_code, 'CAPACCT_MGMT_FEE', v_fee::text, s.period_end),
                (v_code, 'CAPACCT_FEE_RATE_PCT', v_fee_rate::text, s.period_end),
                (v_code, 'CAPACCT_CARRY', v_carry::text, s.period_end),
                (v_code, 'CAPACCT_CLOSING', v_closing::text, s.period_end),
                (v_code, 'CAPACCT_COMMITMENT', c.amount::text, s.period_end),
                (v_code, 'CAPACCT_CONTRIBUTED_ITD', v_contributed::text, s.period_end),
                (v_code, 'CAPACCT_DISTRIBUTED_ITD', v_distributed::text, s.period_end),
                (v_code, 'CAPACCT_UNFUNDED', (c.amount - v_contributed)::text, s.period_end),
                (v_code, 'CAPACCT_OWNERSHIP_PCT', round(c.amount / c.total * 100, 4)::text, s.period_end);
            INSERT INTO t_rel VALUES
                (v_code, c.fund_code, 'CAPACCT_FUND', s.period_end),
                (v_code, c.inv_code, 'CAPACCT_INVESTOR', s.period_end);
            v_opening := v_closing;
        END LOOP;
    END LOOP;

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT t.entity_code, t.domain_code, dt.id, t.entity_name, t.description, v_client, TRUE, '{"investorSurfaceSample": true}'::jsonb
    FROM t_ent t LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = t.template_code
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    -- Rerunning replaces what this seed wrote, and nothing else.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'investorSurfaceSample' = 'true';

    -- A value a record already holds, from any source, is kept.
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           NULL, NULL,
           v.valid_from, DATE '9999-12-31', 100, '{"investorSurfaceSample": true}'::jsonb, v.valid_from::timestamptz
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code
    WHERE NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values held
        WHERE held.entity_id = me.id AND held.attribute_id = ar.id
          AND held.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    );

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, metadata, system_from)
    SELECT p.id, ch.id, rt.relationship_name, t.rel_code, TRUE, t.valid_from, DATE '9999-12-31', '{"investorSurfaceSample": true}'::jsonb, t.valid_from::timestamptz
    FROM t_rel t
    JOIN entity_instances.master_entities p ON p.entity_code = t.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities ch ON ch.entity_code = t.child_code AND ch.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = t.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships r
        WHERE r.parent_entity_id = p.id AND r.child_entity_id = ch.id AND r.relationship_code = t.rel_code
    );
END $$;
