-- Sample data: a unitranche loan split into a senior A-note and a residual B-note under a note-on-note
-- financing, with Halyard Senior Credit Fund II holding the B-note and an outside lender the A-note.
--
-- Heron Ridge Veterinary Partners, unitranche term loan, $50,000,000, Term SOFR 3M + 600, Actual/360,
-- paid quarterly on calendar quarter ends, funded June 30, 2026, maturing June 30, 2031, bullet.
-- The loan is split by an agreement among lenders (docs/INVESTMENT_ACCOUNTING.md, "First-out and
-- last-out"; docs/CASHFLOW_ENGINE.md, "Distribution rules"):
--   * Senior A-note: 60% ($30,000,000) at Term SOFR + 350, held by the note-on-note lender, Northbridge
--     Bank, N.A., outside the platform. First-out: no PIK, principal first after a trigger.
--   * Residual B-note: 40% ($20,000,000), held by HSCF2 (HSCF2-POS-15). It earns what is left of the
--     borrower's interest: (600 - 60% x 350) / 40% = Term SOFR + 975. Last-out.
--   * Principal pro rata until a trigger date; none is on file.
-- So the facility's Global tab shows the whole $50m loan, our 40% and the 60% held outside, which is the
-- senior note; the position's Accrual terms show the residual rate and how it is worked out.
--
-- Our B-note was bought at 98.5 on June 30, 2026: $19,700,000 paid for $20,000,000 face.
-- Third-quarter interest paid September 30, 2026: Term SOFR 3.95% + 9.75% = 13.70% on $20,000,000 for
-- 92 days = $700,222.22 (the whole loan paid $1,271,388.89 at 9.95%; the A-note's $571,166.67 at 7.45%
-- went to Northbridge). The fourth quarter's interest is due December 31 and is accrued, not received.
--
-- The values are known from the day this seed is applied: Known dates before it show none of this.
-- Rerunning replaces the values this seed wrote (metadata noteOnNoteSample) and creates no record twice.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"noteOnNoteSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HSCF2-FUND' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'USD-TERM-SOFR-3M')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'AAL_FIRST_OUT_SHARE')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'GLOBAL_COMMITMENT_AMOUNT') THEN
        RAISE NOTICE 'Skipping the Heron Ridge note-on-note loan: fund %, source %, the Term SOFR 3M curve, or the split or global fields missing', v_client, v_src;
        RETURN;
    END IF;

    CREATE TEMP TABLE t_rec (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    CREATE TEMP TABLE t_link (parent_code text, child_code text, rel_code text, vfrom date) ON COMMIT DROP;

    INSERT INTO t_rec VALUES
        ('HSCF2-ISS-15', 'ISSUER', 'ISSUER_STANDARD', 'Heron Ridge Veterinary Partners', 'Veterinary clinic platform, sponsor-backed.'),
        ('HSCF2-SEC-15', 'SECURITY', 'SECURITY_STANDARD', 'Heron Ridge unitranche term loan',
         'Unitranche, Term SOFR + 600, $50m. Split under a note-on-note financing: senior A-note 60% at Term SOFR + 350 held by Northbridge Bank, N.A.; residual B-note 40% held by Halyard Senior Credit Fund II.'),
        ('HSCF2-SEC-15-C1', 'INTEREST_CONTRACT', 'INTEREST_CONTRACT_STANDARD', 'Cash pay SOFR + 600', 'The whole loan''s rate from funding. Each note''s rate comes from it under the agreement among lenders.'),
        ('HSCF2-POS-15', 'POSITION', 'POSITION_STANDARD', 'Heron Ridge Veterinary Partners (B-note)', 'Halyard Senior Credit Fund II in the residual B-note of the Heron Ridge unitranche; the senior A-note is held outside by the note-on-note lender.'),
        ('HSCF2-CF-15-PURCHASE-2026-06-30', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Heron Ridge Veterinary Partners PURCHASE 2026-06-30', 'Bought the $20,000,000 B-note at 98.5.'),
        ('HSCF2-CF-15-INTEREST-2026Q3', 'CASH_FLOW', 'STANDARD_CASHFLOW', 'Heron Ridge Veterinary Partners INTEREST 2026-09-30', 'B-note cash interest, June 30 to September 30, 2026, at 13.70% (Term SOFR + 975).');

    INSERT INTO t_val VALUES
        ('HSCF2-ISS-15', 'COUNTRY', 'United States', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'CURRENCY', 'USD', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'MATURITY_DATE', '2031-06-30', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'INTEREST_PAYMENT_FREQUENCY', 'QUARTERLY', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'DAY_COUNT_CONVENTION', 'ACT_360', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'IS_FIXED_RATE', 'false', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'SPREAD_BPS', '600', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'LIEN_PRIORITY', 'FIRST_LIEN', DATE '2026-06-30', DATE '9999-12-31'),
        -- The whole loan, for every holder: the A-note outside plus our B-note.
        ('HSCF2-SEC-15', 'GLOBAL_COMMITMENT_AMOUNT', '50000000', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'CURRENT_OUTSTANDING_AMOUNT', '50000000', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'FACILITY_ROLE', 'LENDER', DATE '2026-06-30', DATE '9999-12-31'),
        -- The split: the senior A-note is the first-out piece.
        ('HSCF2-SEC-15', 'AAL_FIRST_OUT_SHARE', '60', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-SEC-15', 'AAL_FIRST_OUT_SPREAD_BPS', '350', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-POS-15', 'POSITION_AAL_PIECE', 'LAST_OUT', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-POS-15', 'POSITION_CURRENCY', 'USD', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-POS-15', 'POSITION_TYPE', 'DEBT', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-POS-15', 'POSITION_STRATEGY', 'UNITRANCHE', DATE '2026-06-30', DATE '9999-12-31'),
        ('HSCF2-POS-15', 'TRADE_DATE', '2026-06-30', DATE '2026-06-30', DATE '9999-12-31');

    -- The whole loan's interest contract.
    INSERT INTO t_val
    SELECT 'HSCF2-SEC-15-C1', x.a, x.v, DATE '2026-06-30', DATE '9999-12-31'
    FROM (VALUES
        ('CONTRACT_SEQUENCE', '1'), ('CONTRACT_LABEL', 'Cash pay SOFR + 600'), ('CONTRACT_EFFECTIVE_DATE', '2026-06-30'),
        ('CONTRACT_RATE_TYPE', 'FLOATING'), ('CONTRACT_BASE_RATE', 'TERM_SOFR_3M'), ('CONTRACT_SPREAD_BPS', '600'),
        ('CONTRACT_PIK_ELECTION', 'CASH'), ('CONTRACT_DAY_COUNT', 'ACT_360'), ('CONTRACT_PAYMENT_FREQUENCY', 'QUARTERLY'),
        ('CONTRACT_RESET_FREQUENCY', 'QUARTERLY'), ('CONTRACT_CURRENCY', 'USD'), ('CONTRACT_STATUS', 'ACTIVE'), ('CONTRACT_AMOUNT', '50000000')
    ) x(a, v);

    -- Our cash flows on the B-note, as the workflows write them.
    INSERT INTO t_val
    SELECT f.code, x.a, x.v, f.day, DATE '9999-12-31'
    FROM (VALUES
        ('HSCF2-CF-15-PURCHASE-2026-06-30', 'PURCHASE', DATE '2026-06-30', '19700000', '20000000', 'PAID'),
        ('HSCF2-CF-15-INTEREST-2026Q3', 'INTEREST', DATE '2026-09-30', '700222.22', NULL, 'RECEIVED')
    ) f(code, kind, day, amount, face, status)
    CROSS JOIN LATERAL (VALUES
        ('CASHFLOW_TYPE', f.kind), ('CASHFLOW_DATE', f.day::text), ('CASHFLOW_SETTLE_DATE', f.day::text), ('AMOUNT', f.amount),
        ('CASHFLOW_FACE_AMOUNT', f.face), ('PAYMENT_STATUS', f.status), ('CURRENCY', 'USD')
    ) x(a, v)
    WHERE x.v IS NOT NULL;

    INSERT INTO t_link VALUES
        ('HSCF2-SEC-15', 'HSCF2-ISS-15', 'SECURITY_ISSUER', DATE '2026-06-30'),
        ('HSCF2-SEC-15', 'HSCF2-SEC-15-C1', 'SECURITY_CONTRACT', DATE '2026-06-30'),
        ('HSCF2-POS-15', 'HSCF2-FUND', 'POSITION_FUND', DATE '2026-06-30'),
        ('HSCF2-POS-15', 'HSCF2-SEC-15', 'POSITION_SECURITY', DATE '2026-06-30');
    INSERT INTO t_link SELECT 'HSCF2-POS-15', entity_code, 'POSITION_CASHFLOW', DATE '2026-06-30' FROM t_rec WHERE domain_code = 'CASH_FLOW';

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT r.entity_code, r.domain_code, t.id, r.entity_name, r.description, v_client, TRUE, v_mark
    FROM t_rec r JOIN metadata_register.domain_templates t ON t.template_code = r.template_code
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = r.entity_code AND x.client_id = v_client);

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'noteOnNoteSample' = 'true';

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

    RAISE NOTICE 'Heron Ridge note-on-note loan: % records, % values, % links', (SELECT count(*) FROM t_rec), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_link);
END $$;
