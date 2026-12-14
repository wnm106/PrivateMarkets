-- Onboarding runs (supabase/migrations/20270280100000_onboarding_runs.sql, docs/ONBOARDING.md,
-- "Save and finish later"). Run by scripts/db-tests/onboarding-runs.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a member keeps a run in their client and finds it by a record it made; they cannot start one
-- in another client or as someone else, nor move one out of their client; a member of another client
-- sees none of it; nobody signed in can delete a run.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT END, TRUE);
END $$;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user_a UUID := gen_random_uuid();
    v_user_b UUID := gen_random_uuid();
    v_entity UUID;
    v_run UUID;
    v_count INT;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'OR_A', 'Runs A'), (v_b, 'OR_B', 'Runs B');
    INSERT INTO auth.users (id, email) VALUES (v_user_a, 'or-a@example.test'), (v_user_b, 'or-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user_a, 'A', TRUE), (v_user_b, 'B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user_a, TRUE), (v_b, v_user_b, TRUE);
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
        VALUES (v_a, 'SECURITY', 'OR-SEC-1', 'Runs security') RETURNING id INTO v_entity;

    -- A keeps a run in client A, holding the record it made.
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    INSERT INTO public.onboarding_runs (client_id, flow_key, status, title, input, records, gaps, gap_count, root_entity_id, created_by)
        VALUES (v_a, 'SECURITY', 'OPEN', 'New security: Runs security', '{"root": {}}',
                jsonb_build_array(jsonb_build_object('ref', 'security', 'id', v_entity)), '[{"text": "Security: give currency.", "count": 1}]', 1, v_entity, v_user_a)
        RETURNING id INTO v_run;
    SELECT count(*) INTO v_count FROM public.onboarding_runs WHERE status = 'OPEN' AND records @> jsonb_build_array(jsonb_build_object('id', v_entity));
    IF v_count <> 1 THEN RAISE EXCEPTION 'A should find the run by the record it made, found %', v_count; END IF;
    UPDATE public.onboarding_runs SET status = 'DONE', gaps = '[]', gap_count = 0 WHERE id = v_run;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 1 THEN RAISE EXCEPTION 'A should be able to continue the run'; END IF;

    -- Not in another client, not as someone else, and not moved out of A.
    v_failed := FALSE;
    BEGIN
        INSERT INTO public.onboarding_runs (client_id, flow_key, title, created_by) VALUES (v_b, 'SECURITY', 'x', v_user_a);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A started a run in client B'; END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO public.onboarding_runs (client_id, flow_key, title, created_by) VALUES (v_a, 'SECURITY', 'x', v_user_b);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A started a run as B'; END IF;
    v_failed := FALSE;
    BEGIN
        UPDATE public.onboarding_runs SET client_id = v_b WHERE id = v_run;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A moved a run to client B'; END IF;
    v_failed := FALSE;
    BEGIN
        DELETE FROM public.onboarding_runs WHERE id = v_run;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A deleted a run'; END IF;
    EXECUTE 'RESET ROLE';

    -- B, in another client, sees nothing of it and cannot change it.
    PERFORM pg_temp.sign_in(v_user_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_count FROM public.onboarding_runs WHERE id = v_run;
    IF v_count <> 0 THEN RAISE EXCEPTION 'B sees client A''s run'; END IF;
    UPDATE public.onboarding_runs SET title = 'taken' WHERE id = v_run;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count <> 0 THEN RAISE EXCEPTION 'B changed client A''s run'; END IF;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'onboarding runs: every check passed';
END $$;

ROLLBACK;
