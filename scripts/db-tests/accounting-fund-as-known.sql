-- Accounting: the fund-level reads as known at an earlier time. Run by scripts/db-tests/accounting-fund-as-known.ts.
-- Everything is rolled back; any failed check raises. See supabase/migrations/20270110250000_accounting_fund_as_known.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_fund UUID := gen_random_uuid();
    v_spv UUID := gen_random_uuid();
    v_late UUID := gen_random_uuid();
    v_domain TEXT;
    v_at TIMESTAMPTZ;
    v_run UUID;
    v_json JSONB;
    v_live JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AFK_A', 'As known A');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'afk-user@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Controller', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    SELECT domain_code INTO v_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_fund, 'AFK_F_' || left(v_fund::TEXT, 8), v_domain, 'Fund', v_a),
        (v_spv, 'AFK_S_' || left(v_spv::TEXT, 8), v_domain, 'SPV', v_a),
        (v_late, 'AFK_L_' || left(v_late::TEXT, 8), v_domain, 'Later SPV', v_a);

    PERFORM pg_temp.act_as(v_user);
    PERFORM public.accounting_set_coverage(v_fund, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_spv, 'GAAP', 'SHADOW', CURRENT_DATE - 90);
    PERFORM public.accounting_set_coverage(v_late, 'GAAP', 'SHADOW', CURRENT_DATE - 90);

    -- What is on record before the instant.
    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"A","name":"Class A","feeRate":0.02}');
    PERFORM public.accounting_set_interest(v_fund, '{"code":"LP1","ownerName":"Pension","classCode":"A"}');
    PERFORM public.accounting_set_carry_terms(v_fund, '{"carryRate":0.2,"preferredRate":0.08,"catchUpShare":1}');
    PERFORM public.accounting_set_holding(v_fund, v_spv, 'FAIR_VALUE', 0.5, CURRENT_DATE - 90);

    PERFORM pg_sleep(0.01);
    v_at := date_trunc('milliseconds', clock_timestamp());
    PERFORM pg_sleep(0.01);

    -- What changed after it.
    PERFORM public.accounting_set_fund_class(v_fund, '{"code":"A","name":"Class A","feeRate":0.03}');
    PERFORM public.accounting_set_interest(v_fund, '{"code":"LP2","ownerName":"Feeder","classCode":"A"}');
    PERFORM public.accounting_set_carry_terms(v_fund, '{"carryRate":0.1,"preferredRate":0.08,"catchUpShare":1}');
    PERFORM public.accounting_set_holding(v_fund, v_late, 'FAIR_VALUE', 0.3, CURRENT_DATE - 90);

    -- The book as known at the instant: an as-known run of it.
    INSERT INTO accounting.runs (client_id, book_id, basis_code, kind, knowledge_at, locked_through)
    VALUES (v_a, v_fund, 'GAAP', 'AS_KNOWN', v_at, NULL) RETURNING id INTO v_run;

    -- Owners: the class's fee and the interests as on record then; now, the changes.
    v_live := public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE);
    v_json := public.accounting_capital(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
    IF (v_live #>> '{classes,0,feeRate}')::NUMERIC <> 0.03 OR jsonb_array_length(v_live -> 'interests') <> 2 THEN RAISE EXCEPTION 'the live owners read wrongly: %', v_live; END IF;
    IF (v_json #>> '{classes,0,feeRate}')::NUMERIC <> 0.02 OR jsonb_array_length(v_json -> 'interests') <> 1 THEN RAISE EXCEPTION 'the owners as known read wrongly: %', v_json; END IF;
    IF (v_json ->> 'canManage')::BOOLEAN OR NOT (v_live ->> 'canManage')::BOOLEAN THEN RAISE EXCEPTION 'the owners as known can be changed'; END IF;

    -- Fees and carry: the terms as on record then.
    IF (public.accounting_fees_and_carry(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE) #>> '{terms,carryRate}')::NUMERIC <> 0.1 THEN RAISE EXCEPTION 'the live carry terms read wrongly'; END IF;
    IF (public.accounting_fees_and_carry(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run) #>> '{terms,carryRate}')::NUMERIC <> 0.2 THEN RAISE EXCEPTION 'the carry terms as known read wrongly'; END IF;

    -- Structure: the holding set later is not in it, and the SPV has no as-known run yet.
    v_json := public.accounting_structure(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
    IF jsonb_array_length(v_json -> 'holds') <> 1 OR v_json #>> '{holds,0,investeeId}' <> v_spv::TEXT THEN RAISE EXCEPTION 'the holdings as known read wrongly: %', v_json -> 'holds'; END IF;
    IF NOT (v_json #>> '{holds,0,knownRunMissing}')::BOOLEAN OR v_json #> '{holds,0,figures}' <> 'null'::JSONB THEN RAISE EXCEPTION 'an investee with no as-known run read from the live books: %', v_json -> 'holds'; END IF;
    IF jsonb_array_length(public.accounting_structure(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE) -> 'holds') <> 2 THEN RAISE EXCEPTION 'the live holdings read wrongly'; END IF;

    -- Once the SPV's run for the instant is worked out, its figures come from it.
    INSERT INTO accounting.runs (client_id, book_id, basis_code, kind, knowledge_at) VALUES (v_a, v_spv, 'GAAP', 'AS_KNOWN', v_at);
    v_json := public.accounting_structure(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
    IF (v_json #>> '{holds,0,knownRunMissing}')::BOOLEAN OR v_json #> '{holds,0,figures}' = 'null'::JSONB THEN RAISE EXCEPTION 'the investee''s as-known run was not read: %', v_json -> 'holds'; END IF;

    -- Consolidation: the family as known then.
    v_json := public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
    IF jsonb_array_length(v_json -> 'entities') <> 2 OR jsonb_array_length(v_json -> 'holdings') <> 1 THEN RAISE EXCEPTION 'the consolidation as known read wrongly: %', v_json; END IF;
    IF jsonb_array_length(public.accounting_consolidation(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE) -> 'entities') <> 3 THEN RAISE EXCEPTION 'the live consolidation read wrongly'; END IF;

    -- Allocations and the administrator's side take the run too.
    PERFORM public.accounting_owner_allocations(v_fund, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
    IF (public.accounting_admin_book(v_fund, CURRENT_DATE, 100, v_run) ->> 'canManage')::BOOLEAN THEN RAISE EXCEPTION 'the administrator''s side as known can be changed'; END IF;

    -- Another book's run is refused.
    BEGIN
        PERFORM public.accounting_capital(v_spv, 'GAAP', CURRENT_DATE - 30, CURRENT_DATE, v_run);
        RAISE EXCEPTION 'another book''s run was read';
    EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
    END;
END;
$$;
ROLLBACK;
