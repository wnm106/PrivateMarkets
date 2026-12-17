-- CLO model portfolio sample: a CLO in its warehouse, with a model portfolio, part filled.
-- Read by the cloModel query (packages/graphql/src/lib/clo-model-store.ts). Records come from
-- 20270300100000_clo_model_portfolio.
--
-- Run after supabase/seed/clo_book.sql (it uses that seed's loans and obligors, CLOB-SEC-* and
-- CLOB-ISS-*) and before supabase/seed/explicit_rule_targets.sql (which writes the indenture
-- limits into the new fund's rule rows). Safe to run again: this seed's records keep their ids,
-- and its values and links are rewritten.
--
-- What it writes, in the client that owns the CLO book sample:
--   * Cedar Point CLO 2027-1 (CLOM-CP-FUND): closing 2027-03-18, so in its warehouse today. Its
--     indenture terms (CLOM-CP-TXN), the planned note classes (par as planned) and trustee accounts.
--   * Cedar Point Warehouse (CLOM-CP-WH): a separate warehouse fund linked to the CLO by
--     CLO_WAREHOUSE_FUND. It books four of the fills; the CLO fund books the rest.
--   * The model (CLOM-CP-MODEL), opened 2026-09-15, with 40 targets (CLOM-CP-TGT-*): 30 loans
--     held elsewhere in the CLO book sample and 10 offered in the market, about $10m each.
--   * One reshape, recorded 2026-11-16: two targets dropped (a rating change and a risk view),
--     two market loans added in their place, and five targets repriced half a point up. Read at a
--     Known date before 2026-11-16 the model is the one the desk opened with.
--   * 18 fills (CLOM-CP-POS-*) traded 2026-09-22 to 2026-12-08: most full, some part filled, one
--     over its target, one in a target later dropped, and one loan bought outside the model.
--     Each value is recorded on its trade date, so a Known date before a trade does not see it.
--     Trades in the last ten days before 2026-12-14 are flagged unsettled.
--   * A current price (CURRENT_PRICE, BLOOMBERG source) on every loan the model or the fills
--     touch, moving on 2026-11-16 for the repriced names, so the remaining par is priced at
--     today's market and price drift shows.
--   * Enrollment of the CLO fund in every CLO rule, as the CLO book seed enrolls its funds.
--
-- Every record and value carries metadata cloModelSample = true. Records are coded CLOM-* so the
-- CLO book seed, which rewrites CLOB-* records, never touches them. To remove the sample, delete
-- the CLOM-* records of that client (their values and links go with them) and the BLOOMBERG
-- CURRENT_PRICE values with cloModelSample.

DO $$
DECLARE
    v_client uuid;
    v_internal uuid;
    v_manual uuid;
    v_price_src uuid;
    v_opened CONSTANT date := DATE '2026-09-15';
    v_reshape CONSTANT date := DATE '2026-11-16';
    v_opened_at CONSTANT timestamptz := TIMESTAMPTZ '2026-09-15 14:00:00+00';
    v_reshape_at CONSTANT timestamptz := TIMESTAMPTZ '2026-11-16 15:30:00+00';
    v_today CONSTANT date := DATE '2026-12-14';
    v_sofr CONSTANT numeric := 3.48;
    v_target CONSTANT numeric := 400000000;
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'CLOB-GP-FUND' ORDER BY created_at LIMIT 1;
    SELECT id INTO v_internal FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL' ORDER BY precedence_rank LIMIT 1;
    SELECT id INTO v_price_src FROM entity_instances.source_registry WHERE source_code = 'BLOOMBERG' ORDER BY precedence_rank LIMIT 1;
    IF v_client IS NULL OR v_internal IS NULL OR v_manual IS NULL OR to_regclass('metadata_register.attribute_register') IS NULL
       OR NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'CLO_MODEL_TARGET') THEN
        RAISE NOTICE 'Skipping the CLO model sample: run supabase/seed/clo_book.sql and migration 20270300100000 first';
        RETURN;
    END IF;
    v_price_src := COALESCE(v_price_src, v_internal);

    -- ------------------------------------------------------------------
    -- Targets. o = target number; k = the loan (CLOB-SEC-k). Pool loans first, then the market.
    -- added = recorded at the reshape; dropped = dropped at the reshape; repriced = up 0.5 then.
    -- ------------------------------------------------------------------
    DROP TABLE IF EXISTS t_tgt;
    CREATE TEMP TABLE t_tgt ON COMMIT DROP AS
    WITH loans AS (
        SELECT row_number() OVER () AS o, k
        FROM unnest(ARRAY[1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 16, 17, 19, 20, 21, 22, 24, 27,
                          29, 30, 31, 33, 34, 36, 37, 38, 40, 14,
                          71, 72, 73, 74, 76, 77, 78, 79, 80, 81, 82, 86]) AS k
    )
    SELECT l.o, l.k, lpad(l.k::text, 3, '0') AS sk, 'CLOM-CP-TGT-' || lpad(l.o::text, 2, '0') AS code,
           (10000000 + (((l.o * 37) % 5) - 2) * 500000)::numeric AS par,
           COALESCE(compliance.get_numeric_value(sec.id, 'CLO_OFFER_PRICE', v_today, now(), NULL), 99 + (l.k % 4) * 0.25) AS price,
           l.o IN (41, 42) AS added,
           l.k IN (13, 31) AS dropped,
           l.k IN (4, 10, 22, 34, 73) AS repriced,
           CASE WHEN l.k IN (13) THEN 'RATING_CHANGE' WHEN l.k IN (31) THEN 'RISK_VIEW' WHEN l.o IN (41, 42) THEN 'SUBSTITUTION'
                WHEN l.k IN (4, 10, 22, 34, 73) THEN 'PRICE_MOVED' END AS reason,
           l.o AS priority
    FROM loans l
    JOIN entity_instances.master_entities sec ON sec.entity_code = 'CLOB-SEC-' || lpad(l.k::text, 3, '0') AND sec.client_id = v_client;

    -- ------------------------------------------------------------------
    -- Fills: loan, fund (CLO or warehouse), trade date, how much of the target, and the price
    -- paid against the target price. A share of 1 fills the target; the unplanned buy has a par.
    -- ------------------------------------------------------------------
    DROP TABLE IF EXISTS t_fill;
    CREATE TEMP TABLE t_fill ON COMMIT DROP AS
    SELECT row_number() OVER (ORDER BY f.traded) AS n, f.k, lpad(f.k::text, 3, '0') AS sk, f.wh, f.traded, f.share, f.par_given, f.vs_target
    FROM (VALUES
        (1, FALSE, DATE '2026-09-22', 1.0, NULL::numeric, 0.25),
        (2, FALSE, DATE '2026-09-24', 1.0, NULL, 0.50),
        (17, TRUE, DATE '2026-09-30', 1.0, NULL, -0.25),
        (3, FALSE, DATE '2026-10-01', 0.5, NULL, 0.00),
        (4, FALSE, DATE '2026-10-06', 1.0, NULL, 0.75),
        (5, FALSE, DATE '2026-10-09', 1.1, NULL, 0.25),
        (9, FALSE, DATE '2026-10-14', 1.0, NULL, -0.50),
        (19, TRUE, DATE '2026-10-15', 1.0, NULL, 0.00),
        (10, FALSE, DATE '2026-10-20', 0.6, NULL, 0.50),
        (12, FALSE, DATE '2026-10-27', 1.0, NULL, 0.25),
        (13, FALSE, DATE '2026-10-29', 0.4, NULL, -0.25),
        (15, FALSE, DATE '2026-11-04', 1.0, NULL, 0.00),
        (20, TRUE, DATE '2026-11-05', 0.5, NULL, 0.25),
        (16, FALSE, DATE '2026-11-10', 0.5, NULL, -0.25),
        (71, FALSE, DATE '2026-11-18', 1.0, NULL, -0.25),
        (73, FALSE, DATE '2026-12-01', 0.5, NULL, 0.75),
        (92, FALSE, DATE '2026-12-05', NULL, 6000000, NULL),
        (21, TRUE, DATE '2026-12-08', 1.0, NULL, 0.50)
    ) AS f(k, wh, traded, share, par_given, vs_target);

    -- Current price of each loan: the target price, or the offer price for a loan outside the
    -- model, moved a little; the repriced names move up a point at the reshape.
    DROP TABLE IF EXISTS t_px;
    CREATE TEMP TABLE t_px ON COMMIT DROP AS
    SELECT s.sk, s.k,
           round(s.base - 0.25 + (s.k % 3) * 0.25, 3) AS before,
           round(s.base - 0.25 + (s.k % 3) * 0.25 + CASE WHEN s.repriced THEN 1.0 ELSE 0 END, 3) AS after
    FROM (
        SELECT t.sk, t.k, t.price AS base, t.repriced FROM t_tgt t
        UNION
        SELECT f.sk, f.k, COALESCE(compliance.get_numeric_value(sec.id, 'CLO_OFFER_PRICE', v_today, now(), NULL), 99.5), FALSE
        FROM t_fill f JOIN entity_instances.master_entities sec ON sec.entity_code = 'CLOB-SEC-' || f.sk AND sec.client_id = v_client
        WHERE NOT EXISTS (SELECT 1 FROM t_tgt t WHERE t.k = f.k)
    ) s;

    DROP TABLE IF EXISTS t_fillv;
    CREATE TEMP TABLE t_fillv ON COMMIT DROP AS
    SELECT f.*, 'CLOM-CP-POS-' || lpad(f.n::text, 2, '0') AS code,
           COALESCE(f.par_given, round(t.par * f.share / 250000) * 250000) AS par,
           COALESCE(round(t.price + f.vs_target, 3), p.before) AS cost,
           CASE WHEN f.traded >= v_reshape THEN p.after ELSE p.before END AS px_then,
           p.after AS px_now,
           COALESCE(compliance.get_numeric_value(sec.id, 'SPREAD_BPS', v_today, now(), NULL), 0) AS spread,
           sec.entity_name AS loan
    FROM t_fill f
    LEFT JOIN t_tgt t ON t.k = f.k
    JOIN t_px p ON p.k = f.k
    JOIN entity_instances.master_entities sec ON sec.entity_code = 'CLOB-SEC-' || f.sk AND sec.client_id = v_client;

    -- ------------------------------------------------------------------
    -- Records
    -- ------------------------------------------------------------------
    DROP TABLE IF EXISTS t_ent;
    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    INSERT INTO t_ent VALUES
        ('CLOM-CP-FUND', 'FUND', 'FUND_STANDARD', 'Cedar Point CLO 2027-1', 'Sample CLO in its warehouse, managed by Cedar Point Credit Advisors.'),
        ('CLOM-CP-WH', 'FUND', 'FUND_STANDARD', 'Cedar Point Warehouse', 'Sample warehouse vehicle that books part of Cedar Point CLO 2027-1''s fills before closing.'),
        ('CLOM-CP-TXN', 'CLO_TRANSACTION', 'CLO_TRANSACTION_STANDARD', 'Cedar Point CLO 2027-1 indenture terms', 'Indenture terms and test parameters, as planned for closing.'),
        ('CLOM-CP-MODEL', 'CLO_MODEL', 'CLO_MODEL_STANDARD', 'Cedar Point CLO 2027-1 model portfolio', 'The portfolio the warehouse builds toward.'),
        ('CLOM-CP-BASE-OPEN', 'CLO_MODEL_BASELINE', 'CLO_MODEL_BASELINE_STANDARD', 'Model at warehouse open', 'The model as the desk opened the warehouse with it.');
    INSERT INTO t_ent SELECT 'CLOM-CP-ACCT-' || a.code, 'CLO_ACCOUNT', 'CLO_ACCOUNT_STANDARD', a.label, 'Trustee account of Cedar Point CLO 2027-1.'
    FROM (VALUES ('PRIN', 'Principal collection account'), ('INT', 'Interest collection account'),
                 ('EXP', 'Expense reserve account'), ('RAMP', 'Ramp-up account')) AS a(code, label);
    INSERT INTO t_ent SELECT 'CLOM-CP-NOTE-' || n.cls, 'CLO_NOTE_CLASS', 'CLO_NOTE_CLASS_STANDARD', n.label, 'Planned note class of Cedar Point CLO 2027-1.'
    FROM (VALUES ('A', 'Class A Senior Secured Floating Rate Notes'), ('B', 'Class B Senior Secured Floating Rate Notes'),
                 ('C', 'Class C Secured Deferrable Floating Rate Notes'), ('D', 'Class D Secured Deferrable Floating Rate Notes'),
                 ('E', 'Class E Secured Deferrable Floating Rate Notes'), ('SUB', 'Subordinated Notes')) AS n(cls, label);
    INSERT INTO t_ent SELECT t.code, 'CLO_MODEL_TARGET', 'CLO_MODEL_TARGET_STANDARD', 'Target: ' || sec.entity_name, 'Planned holding in the Cedar Point CLO 2027-1 model.'
    FROM t_tgt t JOIN entity_instances.master_entities sec ON sec.entity_code = 'CLOB-SEC-' || t.sk AND sec.client_id = v_client;
    INSERT INTO t_ent SELECT f.code, 'POSITION', 'POSITION_STANDARD',
           CASE WHEN f.wh THEN 'Cedar Point Warehouse' ELSE 'Cedar Point CLO 2027-1' END || ' holding: ' || f.loan, 'Sample warehouse fill.'
    FROM t_fillv f;

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT t.entity_code, t.domain_code, dt.id, t.entity_name, t.description, v_client, TRUE, '{"cloModelSample": true}'::jsonb
    FROM t_ent t LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = t.template_code
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    -- ------------------------------------------------------------------
    -- Values: (record, attribute, value, valid from, valid to, recorded, recorded until, source)
    -- ------------------------------------------------------------------
    DROP TABLE IF EXISTS t_val;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date, sfrom timestamptz, sto timestamptz, src uuid) ON COMMIT DROP;

    -- funds and terms: known from the warehouse open
    INSERT INTO t_val SELECT e.code, a.attr, a.val, DATE '2026-01-01', DATE '9999-12-31', v_opened_at, NULL, v_internal
    FROM (VALUES ('CLOM-CP-FUND'), ('CLOM-CP-WH')) AS e(code)
    CROSS JOIN LATERAL (VALUES ('FUND_TYPE', CASE WHEN e.code = 'CLOM-CP-WH' THEN 'CLO Warehouse' ELSE 'CLO' END), ('NAV_CURRENCY', 'USD')) AS a(attr, val);
    INSERT INTO t_val SELECT 'CLOM-CP-TXN', a.attr, a.val, DATE '2026-01-01', DATE '9999-12-31', v_opened_at, NULL, v_internal
    FROM (VALUES
        ('CLO_CLOSING_DATE', '2027-03-18'), ('CLO_EFFECTIVE_DATE', '2027-09-20'),
        ('CLO_REINVESTMENT_PERIOD_END', '2032-04-20'), ('CLO_NON_CALL_END', '2029-04-20'),
        ('CLO_STATED_MATURITY', '2040-04-20'), ('CLO_NEXT_DETERMINATION_DATE', '2027-07-13'),
        ('CLO_NEXT_PAYMENT_DATE', '2027-07-20'), ('CLO_PAYMENT_FREQUENCY', 'Quarterly'),
        ('CLO_BENCHMARK_FALLBACK', 'Daily simple SOFR plus the ISDA spread adjustment'),
        ('CLO_TARGET_INITIAL_PAR', v_target::text), ('CLO_PERMITTED_JURISDICTIONS', 'US, CA, GB'),
        ('CLO_COLLATERAL_MANAGER', 'Cedar Point Credit Advisors'), ('CLO_TRUSTEE', 'Atlantic Trust Company'),
        ('CLO_SENIOR_MGMT_FEE_BPS', '15'), ('CLO_SUB_MGMT_FEE_BPS', '30'),
        ('CLO_MAX_SINGLE_OBLIGOR_PCT', '2.5'), ('CLO_MAX_CCC_PCT', '7.5'), ('CLO_MAX_COV_LITE_PCT', '60'),
        ('CLO_MAX_SECOND_LIEN_PCT', '10'), ('CLO_MAX_FIXED_RATE_PCT', '5'), ('CLO_MAX_DISCOUNT_PCT', '10'),
        ('CLO_MAX_NON_USD_PCT', '5'), ('CLO_MAX_DELAYED_DRAW_REVOLVER_PCT', '5'), ('CLO_MAX_PARTICIPATION_PCT', '5'),
        ('CLO_MAX_DEFERRING_PCT', '5'), ('CLO_MAX_WARF', '3100'), ('CLO_MIN_WAS_BPS', '340'),
        ('CLO_MIN_WARR', '44'), ('CLO_MIN_DIVERSITY_SCORE', '30'), ('CLO_MAX_WAL_YEARS', '7.0'),
        ('CLO_SENIOR_EXPENSES', '100000'), ('CLO_BENCHMARK_RATE_PCT', v_sofr::text)
    ) AS a(attr, val);

    -- planned notes: the capital structure the CLO will issue at closing
    INSERT INTO t_val SELECT 'CLOM-CP-NOTE-' || n.cls, a.attr, a.val, DATE '2026-01-01', DATE '9999-12-31', v_opened_at, NULL, v_internal
    FROM (VALUES
        ('A', 1, 0.62, 135, 121.0, 120.0, 'AAA', 'Aaa'),
        ('B', 2, 0.11, 180, 121.0, 120.0, 'AA', 'Aa2'),
        ('C', 3, 0.065, 230, 113.6, 115.0, 'A', 'A2'),
        ('D', 4, 0.06, 360, 107.9, 110.0, 'BBB-', 'Baa3'),
        ('E', 5, 0.045, 650, 104.8, 105.0, 'BB-', 'Ba3'),
        ('SUB', 6, 0.10, 0, NULL, NULL, NULL, NULL)
    ) AS n(cls, rank, frac, spread, oc, ic, sp, mo)
    CROSS JOIN LATERAL (VALUES
        ('CLO_NOTE_CLASS_CODE', n.cls), ('CLO_NOTE_SENIORITY_RANK', n.rank::text),
        ('CLO_NOTE_IS_DEFERRABLE', (n.rank >= 3)::text), ('CLO_NOTE_ORIGINAL_PAR', round(v_target * n.frac)::text),
        ('CLO_NOTE_PAR_OUTSTANDING', round(v_target * n.frac)::text), ('CLO_NOTE_SPREAD_BPS', n.spread::text),
        ('CLO_NOTE_OC_TRIGGER', n.oc::text), ('CLO_NOTE_IC_TRIGGER', n.ic::text),
        ('CLO_NOTE_DEFERRED_INTEREST', '0'),
        ('CLO_NOTE_INTEREST_DUE', CASE WHEN n.cls = 'SUB' THEN '0' ELSE round(v_target * n.frac * (v_sofr + n.spread / 100.0) / 100 / 4, 2)::text END),
        ('CLO_NOTE_RATING_SP', n.sp), ('CLO_NOTE_RATING_MOODYS', n.mo)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;

    -- trustee accounts: empty while the warehouse facility funds the buys
    INSERT INTO t_val SELECT 'CLOM-CP-ACCT-' || a.code, a.attr, a.val, DATE '2026-01-01', DATE '9999-12-31', v_opened_at, NULL, v_internal
    FROM (VALUES ('PRIN', 'PRINCIPAL'), ('INT', 'INTEREST'), ('EXP', 'EXPENSE_RESERVE'), ('RAMP', 'RAMP_UP')) AS t(code, typ)
    CROSS JOIN LATERAL (VALUES (t.code, 'CLO_ACCT_TYPE', t.typ), (t.code, 'CLO_ACCT_CURRENCY', 'USD'),
                               (t.code, 'CLO_ACCT_BALANCE', '0'), (t.code, 'CLO_ACCT_UNINVESTED_PROCEEDS', '0')) AS a(code, attr, val);

    -- the model
    INSERT INTO t_val SELECT 'CLOM-CP-MODEL', a.attr, a.val, v_opened, DATE '9999-12-31', v_opened_at, NULL, v_manual
    FROM (VALUES ('MODEL_NAME', 'Cedar Point 2027-1 model'), ('MODEL_TARGET_PAR', v_target::text),
                 ('MODEL_STATUS', 'LIVE'), ('MODEL_OPENED_DATE', v_opened::text),
                 ('MODEL_NOTE', 'Built for a $400m CLO: about 40 first-lien loans of $10m, B2 average, 3.5% spread.')) AS a(attr, val);
    INSERT INTO t_val SELECT 'CLOM-CP-BASE-OPEN', a.attr, a.val, v_opened, DATE '9999-12-31', v_opened_at, NULL, v_manual
    FROM (VALUES ('BASELINE_LABEL', 'Model at warehouse open'), ('BASELINE_KNOWN_AT', v_opened_at::text),
                 ('BASELINE_AS_OF', v_opened::text)) AS a(attr, val);

    -- targets as opened: every target but the two added later
    INSERT INTO t_val SELECT t.code, a.attr, a.val, v_opened, DATE '9999-12-31', v_opened_at,
           CASE WHEN a.changes THEN v_reshape_at END, v_manual
    FROM t_tgt t CROSS JOIN LATERAL (VALUES
        ('TARGET_PAR', t.par::text, FALSE),
        ('TARGET_PRICE', t.price::text, t.repriced),
        ('TARGET_MAX_PRICE', LEAST(t.price + 1, 100.5)::text, t.repriced),
        ('TARGET_STATUS', 'ACTIVE', t.dropped),
        ('TARGET_PRIORITY', t.priority::text, FALSE),
        ('TARGET_CHANGE_REASON', 'INITIAL', t.reason IS NOT NULL)
    ) AS a(attr, val, changes)
    WHERE NOT t.added;
    -- the reshape: what was true before it stays, now valid to the day before, and the new value
    -- holds from the reshape day; both recorded at the reshape
    INSERT INTO t_val SELECT t.code, a.attr, a.old_val, v_opened, v_reshape - 1, v_reshape_at, NULL, v_manual
    FROM t_tgt t CROSS JOIN LATERAL (VALUES
        ('TARGET_PRICE', t.price::text, t.repriced),
        ('TARGET_MAX_PRICE', LEAST(t.price + 1, 100.5)::text, t.repriced),
        ('TARGET_STATUS', 'ACTIVE', t.dropped),
        ('TARGET_CHANGE_REASON', 'INITIAL', t.reason IS NOT NULL AND NOT t.added)
    ) AS a(attr, old_val, changes)
    WHERE a.changes AND NOT t.added;
    INSERT INTO t_val SELECT t.code, a.attr, a.val, v_reshape, DATE '9999-12-31', v_reshape_at, NULL, v_manual
    FROM t_tgt t CROSS JOIN LATERAL (VALUES
        ('TARGET_PRICE', (t.price + 0.5)::text, t.repriced AND NOT t.added),
        ('TARGET_MAX_PRICE', LEAST(t.price + 1.5, 100.5)::text, t.repriced AND NOT t.added),
        ('TARGET_STATUS', 'DROPPED', t.dropped),
        ('TARGET_CHANGE_REASON', t.reason, t.reason IS NOT NULL AND NOT t.added),
        ('TARGET_NOTE', CASE t.reason WHEN 'RATING_CHANGE' THEN 'Downgraded to B3 with a negative outlook; out of the model.'
                                       WHEN 'RISK_VIEW' THEN 'Sponsor added leverage in the add-on; the desk passed.'
                                       WHEN 'PRICE_MOVED' THEN 'Traded up after earnings; target moved half a point.' END,
         t.reason IS NOT NULL AND NOT t.added),
        -- the two substitutes, added whole at the reshape
        ('TARGET_PAR', t.par::text, t.added),
        ('TARGET_PRICE', t.price::text, t.added),
        ('TARGET_MAX_PRICE', LEAST(t.price + 1, 100.5)::text, t.added),
        ('TARGET_STATUS', 'ACTIVE', t.added),
        ('TARGET_PRIORITY', t.priority::text, t.added),
        ('TARGET_CHANGE_REASON', 'SUBSTITUTION', t.added),
        ('TARGET_NOTE', 'Replaces a dropped name in the same industry bucket.', t.added)
    ) AS a(attr, val, changes)
    WHERE a.changes;

    -- current prices: the market moves on the reshape day for the repriced names
    INSERT INTO t_val SELECT 'CLOB-SEC-' || p.sk, 'CURRENT_PRICE', p.before::text, v_opened, CASE WHEN p.after <> p.before THEN v_reshape - 1 ELSE DATE '9999-12-31' END,
           v_opened_at, NULL, v_price_src
    FROM t_px p;
    INSERT INTO t_val SELECT 'CLOB-SEC-' || p.sk, 'CURRENT_PRICE', p.after::text, v_reshape, DATE '9999-12-31', v_reshape_at, NULL, v_price_src
    FROM t_px p WHERE p.after <> p.before;

    -- fills, each recorded on its trade date
    INSERT INTO t_val SELECT f.code, a.attr, a.val, f.traded, DATE '9999-12-31', f.traded::timestamptz + interval '18 hours', NULL, v_internal
    FROM t_fillv f CROSS JOIN LATERAL (VALUES
        ('FUNDED_PAR_AMOUNT', f.par::text), ('UNFUNDED_COMMITMENT_AMOUNT', '0'), ('POSITION_IS_HYPOTHETICAL', 'false'),
        ('TRADE_DATE', f.traded::text), ('COST_BASIS_PRICE', f.cost::text), ('CLO_ACQUISITION_DATE', f.traded::text),
        ('CLO_IS_DISCOUNT_OBLIGATION', 'false'), ('CLO_REINVESTMENT_ELIGIBLE', 'true'),
        ('CLO_IS_UNSETTLED', (f.traded > v_today - 10)::text),
        ('CLO_EXPECTED_INTEREST', round(f.par * (v_sofr + f.spread / 100.0) / 100 / 4, 2)::text),
        ('CLO_DEFAULT_CARRY_VALUE', '0'), ('CLO_DISCOUNT_HAIRCUT', '0'), ('CLO_IS_CREDIT_RISK', 'false')
    ) AS a(attr, val);
    -- marks: the price on the trade date, and the reshape's move for a fill before it
    INSERT INTO t_val SELECT f.code, a.attr, a.val, f.traded, CASE WHEN f.traded < v_reshape AND f.px_now <> f.px_then THEN v_reshape - 1 ELSE DATE '9999-12-31' END,
           f.traded::timestamptz + interval '18 hours', NULL, v_internal
    FROM t_fillv f CROSS JOIN LATERAL (VALUES
        ('FAIR_MARKET_PRICE', f.px_then::text), ('MARKET_VALUE', round(f.par * f.px_then / 100, 2)::text)
    ) AS a(attr, val);
    INSERT INTO t_val SELECT f.code, a.attr, a.val, v_reshape, DATE '9999-12-31', v_reshape_at, NULL, v_internal
    FROM t_fillv f CROSS JOIN LATERAL (VALUES
        ('FAIR_MARKET_PRICE', f.px_now::text), ('MARKET_VALUE', round(f.par * f.px_now / 100, 2)::text)
    ) AS a(attr, val)
    WHERE f.traded < v_reshape AND f.px_now <> f.px_then;

    -- Rewrite this seed's values.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND me.entity_code LIKE 'CLOM-CP-%';
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND me.entity_code LIKE 'CLOB-SEC-%'
      AND ar.id = eav.attribute_id AND ar.attribute_code = 'CURRENT_PRICE' AND eav.metadata ->> 'cloModelSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to, system_from, system_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, t.src, t.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND t.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN t.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND t.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN t.val::date END,
           CASE WHEN ar.data_type = 'TIMESTAMP' THEN t.val::timestamptz END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN t.val::boolean END,
           t.vfrom, t.vto, t.sfrom, COALESCE(t.sto, TIMESTAMPTZ '9999-12-31 23:59:59+00'),
           sr.precedence_rank, '{"cloModelSample": true}'::jsonb
    FROM t_val t
    JOIN entity_instances.master_entities me ON me.entity_code = t.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = t.attribute_code AND ar.client_id IS NULL
    JOIN entity_instances.source_registry sr ON sr.id = t.src
    WHERE t.val IS NOT NULL;

    -- ------------------------------------------------------------------
    -- Links. A fund is the parent of its CLO records and of its warehouse; the model points at the
    -- fund, each target at the model and its loan, each fill at its fund and loan.
    -- ------------------------------------------------------------------
    DELETE FROM entity_instances.entity_relationships rel
    USING entity_instances.master_entities me
    WHERE me.client_id = v_client AND me.entity_code LIKE 'CLOM-CP-%'
      AND (rel.parent_entity_id = me.id OR rel.child_entity_id = me.id);

    DROP TABLE IF EXISTS t_rel;
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text, vfrom date, sfrom timestamptz) ON COMMIT DROP;
    INSERT INTO t_rel VALUES
        ('CLOM-CP-FUND', 'CLOM-CP-TXN', 'FUND_CLO_TRANSACTION', DATE '2026-01-01', v_opened_at),
        ('CLOM-CP-FUND', 'CLOM-CP-WH', 'CLO_WAREHOUSE_FUND', DATE '2026-01-01', v_opened_at),
        ('CLOM-CP-MODEL', 'CLOM-CP-FUND', 'MODEL_FUND', v_opened, v_opened_at),
        ('CLOM-CP-BASE-OPEN', 'CLOM-CP-MODEL', 'BASELINE_MODEL', v_opened, v_opened_at);
    INSERT INTO t_rel SELECT 'CLOM-CP-FUND', 'CLOM-CP-NOTE-' || n, 'FUND_CLO_NOTE_CLASS', DATE '2026-01-01', v_opened_at
    FROM unnest(ARRAY['A', 'B', 'C', 'D', 'E', 'SUB']) AS n;
    INSERT INTO t_rel SELECT 'CLOM-CP-FUND', 'CLOM-CP-ACCT-' || a, 'FUND_CLO_ACCOUNT', DATE '2026-01-01', v_opened_at
    FROM unnest(ARRAY['PRIN', 'INT', 'EXP', 'RAMP']) AS a;
    INSERT INTO t_rel SELECT t.code, 'CLOM-CP-MODEL', 'TARGET_MODEL', CASE WHEN t.added THEN v_reshape ELSE v_opened END,
           CASE WHEN t.added THEN v_reshape_at ELSE v_opened_at END FROM t_tgt t;
    INSERT INTO t_rel SELECT t.code, 'CLOB-SEC-' || t.sk, 'TARGET_SECURITY', CASE WHEN t.added THEN v_reshape ELSE v_opened END,
           CASE WHEN t.added THEN v_reshape_at ELSE v_opened_at END FROM t_tgt t;
    INSERT INTO t_rel SELECT f.code, CASE WHEN f.wh THEN 'CLOM-CP-WH' ELSE 'CLOM-CP-FUND' END, 'POSITION_FUND', f.traded, f.traded::timestamptz + interval '18 hours' FROM t_fillv f;
    INSERT INTO t_rel SELECT f.code, 'CLOB-SEC-' || f.sk, 'POSITION_SECURITY', f.traded, f.traded::timestamptz + interval '18 hours' FROM t_fillv f;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, system_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, t.rel_code, TRUE, t.vfrom, DATE '9999-12-31', t.sfrom, '{"cloModelSample": true}'::jsonb
    FROM t_rel t
    JOIN entity_instances.master_entities p ON p.entity_code = t.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = t.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = t.rel_code;

    -- ------------------------------------------------------------------
    -- Enrollment, as the CLO book seed enrolls its funds: a blank row where the deal holds the
    -- limit (supabase/seed/explicit_rule_targets.sql then writes it in), the rule's own number
    -- for the eligibility counts, and the library's rank rows.
    -- ------------------------------------------------------------------
    DELETE FROM compliance.rule_thresholds WHERE notes LIKE 'CLO model sample:%';
    INSERT INTO compliance.rule_thresholds (rule_id, entity_id, hard_limit_value, limit_direction, applies, notes)
    SELECT r.id, f.id,
           CASE WHEN v.metadata ? 'limit_term'
                  OR EXISTS (SELECT 1 FROM compliance.rule_measure_lines ml WHERE ml.rule_version_id = v.id AND ml.side = 'LIMIT')
                THEN NULL ELSE v.hard_limit_value END,
           COALESCE(v.limit_direction, 'MAX'), TRUE, 'CLO model sample: enrolled at the deal''s own limits'
    FROM compliance.rules r
    CROSS JOIN LATERAL (
        SELECT rv.* FROM compliance.rule_versions rv
        WHERE rv.rule_id = r.id AND rv.is_active AND rv.valid_from <= CURRENT_DATE AND rv.valid_to >= CURRENT_DATE
        ORDER BY rv.version_number DESC
        LIMIT 1
    ) v
    CROSS JOIN (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-FUND' AND client_id = v_client) f
    WHERE r.rule_code LIKE 'CLO\_%' AND r.client_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM compliance.rule_thresholds t
          WHERE t.rule_id = r.id AND t.entity_id = f.id AND t.group_value IS NULL AND t.rank_from IS NULL AND t.rank_to IS NULL
      );
    INSERT INTO compliance.rule_thresholds (rule_id, entity_id, rank_from, hard_limit_value, limit_direction, applies, notes)
    SELECT g.rule_id, f.id, g.rank_from, g.hard_limit_value, g.limit_direction, TRUE, 'CLO model sample: ' || COALESCE(g.notes, 'rank limit')
    FROM compliance.rule_thresholds g
    JOIN compliance.rules r ON r.id = g.rule_id AND r.rule_code LIKE 'CLO\_%'
    CROSS JOIN (SELECT id FROM entity_instances.master_entities WHERE entity_code = 'CLOM-CP-FUND' AND client_id = v_client) f
    WHERE g.entity_id IS NULL AND g.rank_from IS NOT NULL
      AND NOT EXISTS (
          SELECT 1 FROM compliance.rule_thresholds t
          WHERE t.rule_id = g.rule_id AND t.entity_id = f.id AND t.rank_from = g.rank_from
      );

    RAISE NOTICE 'CLO model sample: % records, % values, % targets, % fills',
        (SELECT count(*) FROM t_ent), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_tgt), (SELECT count(*) FROM t_fillv);
END $$;

NOTIFY pgrst, 'reload schema';
