-- Elections on the record they are for: a book's, facility's or position's policy is a dated attribute on
-- that record, a later one ends the one before, a client's policy is still a row, and choices are still
-- checked. Run by scripts/db-tests/accounting-elections.ts, which puts the shared setup in first, and the
-- migrations too when the database does not have them yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261213140000_accounting_elections.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.election(p_entity UUID, p_code TEXT) RETURNS TEXT LANGUAGE sql AS $f$
    SELECT string_agg(eav.valid_from || '..' || eav.valid_to || '=' || eav.golden_value, ' ' ORDER BY eav.valid_from)
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register a ON a.id = eav.attribute_id AND a.attribute_code = p_code
    WHERE eav.entity_id = p_entity AND eav.system_to = golden_master.open_system_to();
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_pos UUID := gen_random_uuid();
    v_sec UUID := gen_random_uuid();
    v_got TEXT;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AEL_A', 'Elections A');
    INSERT INTO auth.users (id, email) VALUES (v_admin, 'ael-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_admin, 'Admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_admin, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_admin, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'AEL_BOOK_' || left(v_book::TEXT, 8), 'FUND', 'Elections fund', v_a),
        (v_pos, 'AEL_POS_' || left(v_pos::TEXT, 8), 'POSITION', 'Elections loan', v_a),
        (v_sec, 'AEL_SEC_' || left(v_sec::TEXT, 8), 'SECURITY', 'Elections facility', v_a);
    INSERT INTO accounting.coverage (client_id, book_id, basis_code, mode, starts_on, set_by)
    VALUES (v_a, v_book, 'GAAP', 'SHADOW', DATE '2026-01-01', v_admin);

    IF (SELECT COUNT(*) FROM metadata_register.attribute_register WHERE metadata ->> 'basis' = 'GAAP' AND metadata ? 'accounting_policy') <> 6 THEN
        RAISE EXCEPTION 'GAAP elections not registered';
    END IF;
    IF (SELECT COUNT(DISTINCT t.domain_code) FROM metadata_register.template_attribute_assignments ta
        JOIN metadata_register.domain_templates t ON t.id = ta.template_id
        JOIN metadata_register.attribute_register a ON a.id = ta.attribute_id AND a.attribute_code = 'ACCT_GAAP_LOT_RELIEF') <> 3 THEN
        RAISE EXCEPTION 'lot relief election not on the fund, position and security templates';
    END IF;

    PERFORM pg_temp.act_as(v_admin);
    -- A position elects FIFO, then LIFO from 1 June: two dated values, the first ending the day before.
    PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'fifo', v_book, v_pos, NULL, NULL, NULL);
    PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'LIFO', v_book, v_pos, DATE '2026-06-01', NULL, NULL);
    v_got := pg_temp.election(v_pos, 'ACCT_GAAP_LOT_RELIEF');
    IF v_got IS DISTINCT FROM '1900-01-01..2026-05-31=FIFO 2026-06-01..9999-12-31=LIFO' THEN RAISE EXCEPTION 'position election: %', v_got; END IF;
    -- A facility's and a book's elections go on them.
    PERFORM public.accounting_set_policy('GAAP', 'AMORTIZATION_METHOD', 'STRAIGHT_LINE', NULL, NULL, NULL, v_a, v_sec);
    IF pg_temp.election(v_sec, 'ACCT_GAAP_AMORTIZATION_METHOD') IS DISTINCT FROM '1900-01-01..9999-12-31=STRAIGHT_LINE' THEN
        RAISE EXCEPTION 'facility election: %', pg_temp.election(v_sec, 'ACCT_GAAP_AMORTIZATION_METHOD');
    END IF;
    PERFORM public.accounting_set_policy('GAAP', 'TRADE_RECOGNITION', 'SETTLE_DATE', v_book, NULL, DATE '2026-02-01', NULL, NULL);
    IF pg_temp.election(v_book, 'ACCT_GAAP_TRADE_RECOGNITION') IS DISTINCT FROM '2026-02-01..9999-12-31=SETTLE_DATE' THEN
        RAISE EXCEPTION 'book election: %', pg_temp.election(v_book, 'ACCT_GAAP_TRADE_RECOGNITION');
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.policies WHERE client_id = v_a) THEN RAISE EXCEPTION 'a record election was kept as a policy row'; END IF;

    -- The client's own policy is still a row.
    PERFORM public.accounting_set_policy('GAAP', 'PAYDOWN_RELIEF', 'PRO_RATA', NULL, NULL, NULL, v_a, NULL);
    IF NOT EXISTS (SELECT 1 FROM accounting.policies WHERE client_id = v_a AND policy_key = 'PAYDOWN_RELIEF' AND book_id IS NULL AND value = 'PRO_RATA') THEN
        RAISE EXCEPTION 'client policy not kept as a row';
    END IF;

    -- Choices are still checked.
    v_failed := FALSE;
    BEGIN
        PERFORM public.accounting_set_policy('GAAP', 'LOT_RELIEF', 'WHATEVER', v_book, v_pos, NULL, NULL, NULL);
    EXCEPTION WHEN SQLSTATE '22023' THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a choice that is not one was written'; END IF;

    -- IFRS and the Luxembourg tax ledger are bases of their own, on a copy of GAAP's shared rules
    -- (20270490100000 and the seed), and the tax ledger starts at lower of cost and value.
    IF (SELECT count(*) FROM accounting.bases WHERE client_id IS NULL AND code IN ('IFRS', 'LUX_TAX') AND engine_ready) <> 2 THEN
        RAISE EXCEPTION 'the IFRS and Luxembourg tax bases are not both seeded';
    END IF;
    IF EXISTS (
        SELECT 1 FROM (VALUES ('IFRS'), ('LUX_TAX')) AS b(code)
        WHERE (SELECT count(*) FROM accounting.posting_rules WHERE client_id IS NULL AND basis_code = b.code)
              IS DISTINCT FROM (SELECT count(*) FROM accounting.posting_rules WHERE client_id IS NULL AND basis_code = 'GAAP')
           OR EXISTS (
                SELECT event_type, line_no, role_code, side, amount_key, cause FROM accounting.posting_rules WHERE client_id IS NULL AND basis_code = 'GAAP'
                EXCEPT
                SELECT event_type, line_no, role_code, side, amount_key, cause FROM accounting.posting_rules WHERE client_id IS NULL AND basis_code = b.code)
    ) THEN
        RAISE EXCEPTION 'a copied basis does not carry GAAP''s shared rules';
    END IF;
    IF (SELECT count(*) FROM accounting.policies WHERE client_id IS NULL AND basis_code = 'LUX_TAX' AND policy_key = 'VALUATION' AND value = 'LOWER_OF_COST') <> 1 THEN
        RAISE EXCEPTION 'the tax ledger''s starting valuation policy is not seeded once';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'ACCT_LUX_TAX_VALUATION')
       OR NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'ACCT_IFRS_VALUATION') THEN
        RAISE EXCEPTION 'the valuation election is not registered for the new bases';
    END IF;
    -- A book's own valuation election, and the client's own policy beside the shared row.
    PERFORM public.accounting_set_policy('LUX_TAX', 'VALUATION', 'NONE', v_book, NULL, DATE '2026-03-01', NULL, NULL);
    IF pg_temp.election(v_book, 'ACCT_LUX_TAX_VALUATION') IS DISTINCT FROM '2026-03-01..9999-12-31=NONE' THEN
        RAISE EXCEPTION 'valuation election: %', pg_temp.election(v_book, 'ACCT_LUX_TAX_VALUATION');
    END IF;
    PERFORM public.accounting_set_policy('IFRS', 'VALUATION', 'fair_value', NULL, NULL, NULL, v_a, NULL);
    IF NOT EXISTS (SELECT 1 FROM accounting.policies WHERE client_id = v_a AND basis_code = 'IFRS' AND policy_key = 'VALUATION' AND value = 'FAIR_VALUE') THEN
        RAISE EXCEPTION 'client valuation policy not kept';
    END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.accounting_set_policy('LUX_TAX', 'VALUATION', 'MARKET', NULL, NULL, NULL, v_a, NULL);
    EXCEPTION WHEN SQLSTATE '22023' THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a valuation choice that is not one was written'; END IF;

    RAISE NOTICE 'accounting elections: all checks passed';
END $$;
ROLLBACK;
