-- Sample data: a retroactive PIK-toggle loan in Halyard Senior Credit Fund II, booked as the New loan
-- workflow books one (security, issuer, interest contracts, position, purchase and fee), with the
-- payments since: the second quarter's cash interest, the third quarter's PIK and an off-schedule paydown.
--
-- Osprey Cold Chain Holdings, second lien term loan, $4,000,000, Term SOFR 3M, Actual/360, paid quarterly
-- on calendar quarter ends, maturing April 7, 2031:
--   * Funded April 7, 2026 at 98.0 (200 bps OID): $3,920,000 paid for $4,000,000 face.
--   * Origination fee of $40,000 received at funding.
--   * Cash pay, Term SOFR + 850, from funding to June 30 (the first period). Paid $116,200.00 on June 30
--     (3.95% + 8.50% = 12.45% on $4.0m for 84 days).
--   * PIK, Term SOFR + 1000, for the quarter June 30 to September 30 (the borrower's toggle election):
--     13.95% on $4.0m for 92 days, $142,600.00 capitalized on September 30. Face $4,142,600.
--   * Cash pay, Term SOFR + 850, from September 30 on.
--   * Off-schedule prepayment of $20,000 on November 7, 2026, at par. Face $4,122,600.
-- The fourth quarter's interest is due December 31 and is accrued, not received.
--
-- Rerunning replaces the values this seed wrote (metadata ospreyLoanBooking) and creates no record twice.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"ospreyLoanBooking": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'USD-TERM-SOFR-3M') THEN
        RAISE NOTICE 'Skipping the Osprey loan: fund %, source % or the Term SOFR 3M curve missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_rec (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    CREATE TEMP TABLE t_link (parent_code text, child_code text, rel_code text, vfrom date) ON COMMIT DROP;

    INSERT INTO t_rec VALUES
        ('HSCF2-ISS-14', 'ISSUER', 'ISSUER_STANDARD', 'Osprey Cold Chain Holdings', 'Temperature-controlled warehousing and logistics.'),
        ('HSCF2-SEC-14', 'SECURITY', 'SECURITY_STANDARD', 'Osprey Cold Chain second lien term loan', 'Second lien term loan, Term SOFR + 850 with a PIK toggle at Term SOFR + 1000.'),
        ('HSCF2-SEC-14-C1', 'INTEREST_CONTRACT', 'INTEREST_CONTRACT_STANDARD', 'Cash pay SOFR + 850', 'From funding to June 30, 2026.'),
        ('HSCF2-SEC-14-C2', 'INTEREST_CONTRACT', 'INTEREST_CONTRACT_STANDARD', 'PIK pay SOFR + 1000', 'PIK toggle elected for the quarter to September 30, 2026.'),
        ('HSCF2-SEC-14-C3', 'INTEREST_CONTRACT', 'INTEREST_CONTRACT_STANDARD', 'Cash pay SOFR + 850 from 2026-09-30', 'Back to cash pay from September 30, 2026.'),
        ('HSCF2-POS-14', 'POSITION', 'POSITION_STANDARD', 'Osprey Cold Chain Holdings', 'Halyard Senior Credit Fund II in the Osprey second lien term loan.'),
        ('HSCF2-CF-14-PURCHASE-2026-04-07', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Osprey Cold Chain Holdings PURCHASE 2026-04-07', 'Funded $4,000,000 at 98.0 (200 bps OID).'),
        ('HSCF2-CF-14-FEE-2026-04-07', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Osprey Cold Chain Holdings ORIGINATION_FEE 2026-04-07', 'Origination fee received at funding.'),
        ('HSCF2-CF-14-INTEREST-2026Q2', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Osprey Cold Chain Holdings INTEREST 2026-06-30', 'Cash interest, April 7 to June 30, 2026, at 12.45%.'),
        ('HSCF2-CF-14-PIK-2026Q3', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Osprey Cold Chain Holdings PIK 2026-09-30', 'PIK interest capitalized, June 30 to September 30, 2026, at 13.95%.'),
        ('HSCF2-CF-14-PREPAYMENT-2026-11-07', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Osprey Cold Chain Holdings PREPAYMENT 2026-11-07', 'Off-schedule prepayment at par.');

    INSERT INTO t_val VALUES
        ('HSCF2-ISS-14', 'COUNTRY', 'United States', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'CURRENCY', 'USD', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'MATURITY_DATE', '2031-04-07', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'INTEREST_PAYMENT_FREQUENCY', 'QUARTERLY', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'DAY_COUNT_CONVENTION', 'ACT_360', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'IS_FIXED_RATE', 'false', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'SPREAD_BPS', '850', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'LIEN_PRIORITY', 'SECOND_LIEN', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-SEC-14', 'CURRENT_OUTSTANDING_AMOUNT', '4000000', DATE '2026-04-07', DATE '2026-09-29'),
        ('HSCF2-SEC-14', 'CURRENT_OUTSTANDING_AMOUNT', '4142600', DATE '2026-09-30', DATE '2026-11-06'),
        ('HSCF2-SEC-14', 'CURRENT_OUTSTANDING_AMOUNT', '4122600', DATE '2026-11-07', DATE '9999-12-31'),
        ('HSCF2-POS-14', 'POSITION_CURRENCY', 'USD', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-POS-14', 'POSITION_TYPE', 'DEBT', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-POS-14', 'POSITION_STRATEGY', 'MEZZANINE', DATE '2026-04-07', DATE '9999-12-31'),
        ('HSCF2-POS-14', 'TRADE_DATE', '2026-04-07', DATE '2026-04-07', DATE '9999-12-31');

    -- The three contracts: one per election period, each ending where the next starts.
    INSERT INTO t_val
    SELECT c.code, x.a, x.v, c.vfrom, DATE '9999-12-31'
    FROM (VALUES
        ('HSCF2-SEC-14-C1', 1, 'Cash pay SOFR + 850', '2026-04-07', '2026-06-30', '850', 'CASH', 'ROLLED', '4000000', DATE '2026-04-07'),
        ('HSCF2-SEC-14-C2', 2, 'PIK pay SOFR + 1000', '2026-06-30', '2026-09-30', '1000', 'FULL', 'ROLLED', '4000000', DATE '2026-06-30'),
        ('HSCF2-SEC-14-C3', 3, 'Cash pay SOFR + 850 from 2026-09-30', '2026-09-30', NULL, '850', 'CASH', 'ACTIVE', '4142600', DATE '2026-09-30')
    ) c(code, seq, label, eff, ends, spread, election, status, amount, vfrom)
    CROSS JOIN LATERAL (VALUES
        ('CONTRACT_SEQUENCE', c.seq::text), ('CONTRACT_LABEL', c.label), ('CONTRACT_EFFECTIVE_DATE', c.eff), ('CONTRACT_END_DATE', c.ends),
        ('CONTRACT_RATE_TYPE', 'FLOATING'), ('CONTRACT_BASE_RATE', 'TERM_SOFR_3M'), ('CONTRACT_SPREAD_BPS', c.spread),
        ('CONTRACT_PIK_ELECTION', c.election), ('CONTRACT_DAY_COUNT', 'ACT_360'), ('CONTRACT_PAYMENT_FREQUENCY', 'QUARTERLY'),
        ('CONTRACT_RESET_FREQUENCY', 'QUARTERLY'), ('CONTRACT_CURRENCY', 'USD'), ('CONTRACT_STATUS', c.status), ('CONTRACT_AMOUNT', c.amount)
    ) x(a, v)
    WHERE x.v IS NOT NULL;

    -- The cash flows, as the workflows write them.
    INSERT INTO t_val
    SELECT f.code, x.a, x.v, f.day, DATE '9999-12-31'
    FROM (VALUES
        ('HSCF2-CF-14-PURCHASE-2026-04-07', 'PURCHASE', DATE '2026-04-07', '3920000', '4000000', 'PAID'),
        ('HSCF2-CF-14-FEE-2026-04-07', 'ORIGINATION_FEE', DATE '2026-04-07', '40000', NULL, 'RECEIVED'),
        ('HSCF2-CF-14-INTEREST-2026Q2', 'INTEREST', DATE '2026-06-30', '116200.00', NULL, 'RECEIVED'),
        ('HSCF2-CF-14-PIK-2026Q3', 'PIK', DATE '2026-09-30', '142600.00', '142600.00', 'RECEIVED'),
        ('HSCF2-CF-14-PREPAYMENT-2026-11-07', 'PREPAYMENT', DATE '2026-11-07', '20000', '20000', 'RECEIVED')
    ) f(code, kind, day, amount, face, status)
    CROSS JOIN LATERAL (VALUES
        ('CASHFLOW_TYPE', f.kind), ('CASHFLOW_DATE', f.day::text), ('CASHFLOW_SETTLE_DATE', f.day::text), ('AMOUNT', f.amount),
        ('CASHFLOW_FACE_AMOUNT', f.face), ('PAYMENT_STATUS', f.status), ('CURRENCY', 'USD')
    ) x(a, v)
    WHERE x.v IS NOT NULL;

    INSERT INTO t_link VALUES
        ('HSCF2-SEC-14', 'HSCF2-ISS-14', 'SECURITY_ISSUER', DATE '2026-04-07'),
        ('HSCF2-SEC-14', 'HSCF2-SEC-14-C1', 'SECURITY_CONTRACT', DATE '2026-04-07'),
        ('HSCF2-SEC-14', 'HSCF2-SEC-14-C2', 'SECURITY_CONTRACT', DATE '2026-06-30'),
        ('HSCF2-SEC-14', 'HSCF2-SEC-14-C3', 'SECURITY_CONTRACT', DATE '2026-09-30'),
        ('HSCF2-POS-14', 'HSCF2-FUND', 'POSITION_FUND', DATE '2026-04-07'),
        ('HSCF2-POS-14', 'HSCF2-SEC-14', 'POSITION_SECURITY', DATE '2026-04-07');
    INSERT INTO t_link SELECT 'HSCF2-POS-14', entity_code, 'POSITION_CASHFLOW', DATE '2026-04-07' FROM t_rec WHERE domain_code = 'CASH_FLOW';

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT r.entity_code, r.domain_code, t.id, r.entity_name, r.description, v_client, TRUE, v_mark
    FROM t_rec r JOIN metadata_register.domain_templates t ON t.template_code = r.template_code
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = r.entity_code AND x.client_id = v_client);

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'ospreyLoanBooking' = 'true';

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

    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, l.rel_code, TRUE, l.vfrom, v_mark
    FROM t_link l
    JOIN entity_instances.master_entities p ON p.entity_code = l.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = l.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = l.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = l.rel_code
    );

    RAISE NOTICE 'Osprey loan: % records, % values, % links', (SELECT count(*) FROM t_rec), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_link);
END $$;
