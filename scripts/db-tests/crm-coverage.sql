-- The CRM coverage revision: our own addresses marked as ours (and undone), signal decisions,
-- role records kept out of mapping, our team, and the coverage lists. Run by
-- scripts/db-tests/crm-coverage.ts against a database built from supabase/migrations and the
-- seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270530100000_crm_coverage.sql.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_company UUID := gen_random_uuid();
    v_issuer UUID := gen_random_uuid();
    v_issuer_b UUID := gen_random_uuid();
    v_note UUID;
    v_task UUID;
    v_staged UUID;
    v_json JSONB;
    v_n INTEGER;
    v_text TEXT;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CRMCOV_A', 'Coverage A'), (v_b, 'CRMCOV_B', 'Coverage B');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'pat.lee@crmcov.test'), (v_viewer, 'viewer@crmcov.test'), (v_other, 'other@crmcov.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Pat Lee', TRUE), (v_viewer, 'Vic', TRUE), (v_other, 'Oli', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user, TRUE), (v_a, v_viewer, TRUE), (v_b, v_other, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_user, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_b, v_other, id FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_company, 'CRMCOV_CO', 'COMPANY', 'Atlas Credit', v_a),
        (v_issuer, 'CRMCOV_IS', 'ISSUER', 'Sample Obligor 01', v_a),
        (v_issuer_b, 'CRMCOV_IB', 'ISSUER', 'Other client obligor', v_b);

    -- The lists and record types the revision adds.
    SELECT count(*) INTO v_n FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
    WHERE l.list_code = 'CRM_RAISE_STAGE' AND (v.metadata ->> 'holds_amount')::BOOLEAN IS TRUE;
    IF v_n <> 3 THEN RAISE EXCEPTION 'expected 3 raise stages that hold an amount, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.reference_list_values v JOIN metadata_register.reference_lists l ON l.id = v.list_id
    WHERE l.list_code = 'CRM_COMPANY_ROLE' AND v.metadata ? 'lens';
    IF v_n < 5 THEN RAISE EXCEPTION 'expected sponsor, investor, lender, deal source and capital markets roles to carry a lens, got %', v_n; END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'RAISE_INVESTOR') THEN RAISE EXCEPTION 'no RAISE_INVESTOR record type'; END IF;
    RAISE NOTICE 'ok: lenses on roles, raise stages and the raise record types are there';

    PERFORM pg_temp.act_as(v_user);
    INSERT INTO crm.interactions (client_id, kind, subject, occurred_at, body_text, created_by)
    VALUES (v_a, 'NOTE', 'New CFO starting', NOW() - INTERVAL '2 days', 'Their CFO is leaving', v_user) RETURNING id INTO v_note;
    INSERT INTO crm.interaction_parties (interaction_id, client_id, entity_id, party_role) VALUES (v_note, v_a, v_company, 'TAGGED');
    INSERT INTO crm.interaction_parties (interaction_id, client_id, address, party_role) VALUES (v_note, v_a, 'sam@ourfirm.test', 'CC');
    INSERT INTO crm.interactions (client_id, kind, subject, occurred_at, created_by) VALUES (v_a, 'TASK', 'Call the new CFO', NOW(), v_user) RETURNING id INTO v_task;
    INSERT INTO crm.staged_contacts (client_id, address, domain, display_name) VALUES (v_a, 'sam@ourfirm.test', 'ourfirm.test', 'Sam') RETURNING id INTO v_staged;

    -- A signal: a task made from it, then taken back, then dismissed.
    v_json := public.crm_decide_signal(v_note, 'CFO_CHANGE', 'TASK_CREATED', v_task);
    IF v_json ->> 'status' <> 'TASK_CREATED' THEN RAISE EXCEPTION 'signal not recorded: %', v_json; END IF;
    v_json := public.crm_signal_decisions();
    IF jsonb_array_length(v_json) <> 1 OR v_json -> 0 ->> 'taskId' <> v_task::TEXT THEN RAISE EXCEPTION 'decisions wrong: %', v_json; END IF;
    PERFORM public.crm_decide_signal(v_note, 'CFO_CHANGE', 'CLEAR');
    IF jsonb_array_length(public.crm_signal_decisions()) <> 0 THEN RAISE EXCEPTION 'clear left a decision'; END IF;
    PERFORM public.crm_decide_signal(v_note, 'CFO_CHANGE', 'DISMISSED');
    v_failed := FALSE;
    BEGIN PERFORM public.crm_decide_signal(v_note, 'CFO_CHANGE', 'MAYBE'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an unknown signal decision was taken'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.crm_decide_signal(v_note, 'CFO_CHANGE', 'TASK_CREATED', v_note); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a note was taken as the task made from a signal'; END IF;
    RAISE NOTICE 'ok: a signal is acted on, taken back or dismissed, and only a task counts as its task';

    -- Our own domain marks the open address as ours; undo reopens it once the domain is gone.
    PERFORM public.crm_save_internal_domains(ARRAY['ourfirm.test']);
    SELECT status INTO v_text FROM crm.staged_contacts WHERE id = v_staged;
    IF v_text <> 'INTERNAL' THEN RAISE EXCEPTION 'address on our domain not marked ours: %', v_text; END IF;
    IF NOT (SELECT is_internal FROM crm.interaction_parties WHERE interaction_id = v_note AND address = 'sam@ourfirm.test') THEN RAISE EXCEPTION 'party not marked our side'; END IF;
    PERFORM public.crm_save_internal_domains(ARRAY[]::TEXT[]);
    PERFORM public.crm_decide_staged(v_staged, 'REOPEN');
    SELECT status INTO v_text FROM crm.staged_contacts WHERE id = v_staged;
    IF v_text <> 'OPEN' THEN RAISE EXCEPTION 'undo did not reopen: %', v_text; END IF;
    IF (SELECT is_internal FROM crm.interaction_parties WHERE interaction_id = v_note AND address = 'sam@ourfirm.test') THEN RAISE EXCEPTION 'undo left the party as our side'; END IF;
    PERFORM public.crm_decide_staged(v_staged, 'INTERNAL');
    SELECT status INTO v_text FROM crm.staged_contacts WHERE id = v_staged;
    IF v_text <> 'INTERNAL' THEN RAISE EXCEPTION 'This is us did not mark it: %', v_text; END IF;
    RAISE NOTICE 'ok: our domains and This is us mark an address as ours, and Undo puts it back';

    -- Role records kept out of mapping: only the client's own.
    v_n := public.crm_exclude_records(ARRAY[v_issuer, v_issuer_b], TRUE, 'Placeholder');
    IF v_n <> 1 THEN RAISE EXCEPTION 'expected only our own record excluded, got %', v_n; END IF;
    IF jsonb_array_length(public.crm_excluded_records()) <> 1 THEN RAISE EXCEPTION 'excluded list wrong'; END IF;
    v_n := public.crm_exclude_records(ARRAY[v_issuer], FALSE);
    IF v_n <> 1 OR jsonb_array_length(public.crm_excluded_records()) <> 0 THEN RAISE EXCEPTION 'bringing a record back failed'; END IF;
    RAISE NOTICE 'ok: role records are kept out of mapping and brought back, never another client''s';

    -- Our team: the client's people with initials, never another client's.
    v_json := public.crm_team();
    IF jsonb_array_length(v_json) <> 2 THEN RAISE EXCEPTION 'team should be the 2 people of the client: %', v_json; END IF;
    IF NOT v_json @> '[{"name":"Pat Lee","initials":"PL","email":"pat.lee@crmcov.test"}]'::JSONB THEN RAISE EXCEPTION 'team member wrong: %', v_json; END IF;
    IF NOT v_json @> '[{"name":"Vic","initials":"V"}]'::JSONB THEN RAISE EXCEPTION 'a one-word name has no initials: %', v_json; END IF;
    RAISE NOTICE 'ok: our team is the client''s people with their initials';

    -- A viewer cannot decide, and another client sees none of it.
    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.crm_decide_signal(v_note, 'CFO_CHANGE', 'CLEAR'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer decided a signal'; END IF;
    PERFORM pg_temp.act_as(v_other);
    SET LOCAL ROLE authenticated;
    IF jsonb_array_length(public.crm_signal_decisions()) <> 0 THEN RAISE EXCEPTION 'another client sees our signal decisions'; END IF;
    RESET ROLE;
    RAISE NOTICE 'ok: a viewer cannot decide, and another client sees nothing';
END;
$$;
ROLLBACK;
