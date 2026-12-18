-- See dq-dashboard-overrides.ts. Every check runs inside a transaction that is rolled back.
-- The Data quality dashboard lists only the overrides ready to clear; every override in
-- effect is read on its own (sections allOverrides + overridesOnly), and stale values are
-- kept like the dashboard (20270720100000_dq_dashboard_lean.sql).
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_steward UUID := gen_random_uuid();
    v_domain TEXT;
    v_attr UUID;
    v_other UUID;
    v_manual UUID;
    v_ready UUID;
    v_open UUID;
    v_json JSONB;
    v_live JSONB;
BEGIN
    SELECT id INTO v_other FROM entity_instances.source_registry WHERE is_active AND source_code = 'BLOOMBERG';
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    SELECT ar.id, ar.domain_code INTO v_attr, v_domain
    FROM metadata_register.attribute_register ar
    WHERE ar.client_id IS NULL AND ar.data_type IN ('STRING', 'TEXT') AND ar.restricted_permission IS NULL
      AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions cd WHERE cd.attribute_id = ar.id)
      AND ar.domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY ar.attribute_code LIMIT 1;
    IF v_other IS NULL OR v_manual IS NULL OR v_attr IS NULL THEN
        RAISE EXCEPTION 'this database lacks the Bloomberg or Manual source, or a plain text attribute';
    END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'DQ_LEAN_TEST', 'Lean dashboard test');
    INSERT INTO auth.users (id, email) VALUES (v_steward, 'lean-steward@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_steward, 'Lean steward', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_steward, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, v_steward, ro.id FROM tenancy.roles ro WHERE ro.role_code = 'DATA_STEWARD' AND ro.client_id IS NULL;

    -- One manual value another source now agrees with (ready), and one with no other source.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'LEAN-READY', 'Ready override') RETURNING id INTO v_ready;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'LEAN-OPEN', 'Manual only') RETURNING id INTO v_open;
    PERFORM golden_master.write_value(v_ready, v_attr, v_manual, DATE '2026-01-01', jsonb_build_object('golden_value', 'same'));
    PERFORM golden_master.write_value(v_ready, v_attr, v_other, DATE '2026-01-01', jsonb_build_object('golden_value', 'same'));
    PERFORM golden_master.write_value(v_open, v_attr, v_manual, DATE '2026-01-01', jsonb_build_object('golden_value', 'alone'));

    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';

    -- 1. The page's own read: only the ready override.
    v_json := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY[]::text[], false);
    IF jsonb_array_length(v_json -> 'overrideMatches') <> 1
       OR (v_json -> 'overrideMatches' -> 0 ->> 'id')::uuid IS DISTINCT FROM v_ready
       OR NOT (v_json -> 'overrideMatches' -> 0 ->> 'ready')::boolean
       OR (v_json -> 'summary' ->> 'overrideMatchCount')::int <> 1 THEN
        RAISE EXCEPTION 'the dashboard should list the one ready override: %', v_json -> 'overrideMatches';
    END IF;
    RAISE NOTICE 'ok: the dashboard lists only the override ready to clear';

    -- 2. All asked for: both, and the rest of the answer as before.
    v_live := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY['allOverrides']::text[], false);
    IF jsonb_array_length(v_live -> 'overrideMatches') <> 2 OR (v_live - 'overrideMatches') IS DISTINCT FROM (v_json - 'overrideMatches') THEN
        RAISE EXCEPTION 'allOverrides should add the override that is not ready and change nothing else: %', v_live -> 'overrideMatches';
    END IF;
    IF jsonb_array_length(public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, NULL, false) -> 'overrideMatches') <> 2 THEN
        RAISE EXCEPTION 'a call naming no sections should still get every part, every override included';
    END IF;
    RAISE NOTICE 'ok: allOverrides lists every override in effect';

    -- 3. Only the overrides: the same list, nothing else worked out.
    v_json := public.data_quality_dashboard(v_domain, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY['allOverrides', 'overridesOnly']::text[], false);
    IF (v_json -> 'overrideMatches') IS DISTINCT FROM (v_live -> 'overrideMatches')
       OR v_json -> 'summary' <> 'null'::jsonb OR v_json -> 'quality' <> '[]'::jsonb OR v_json -> 'availability' <> '[]'::jsonb THEN
        RAISE EXCEPTION 'overridesOnly should return the overrides alone: %', v_json;
    END IF;
    RAISE NOTICE 'ok: overridesOnly returns the overrides alone';

    -- 4. Stale values, kept: the same answer as the live read.
    v_live := public.stale_attributes(v_domain, 1, CURRENT_DATE, NULL, NULL, false);
    v_json := public.stale_attributes_kept(v_domain, 1, CURRENT_DATE, NULL, NULL, false);
    IF v_json IS DISTINCT FROM v_live THEN
        RAISE EXCEPTION 'the kept stale values differ from the live read: % against %', v_json, v_live;
    END IF;
    IF public.stale_attributes_kept(v_domain, 1, CURRENT_DATE, NULL, NULL, false) IS DISTINCT FROM v_live THEN
        RAISE EXCEPTION 'the second read of kept stale values differs';
    END IF;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: stale values kept equal the live read';
END;
$$;
ROLLBACK;
