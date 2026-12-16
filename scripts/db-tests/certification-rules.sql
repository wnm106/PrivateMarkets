-- Certification rules: a client's choice per process that a second person certifies and that the
-- step after needs a certification; who changed what is certified last; only compliance.manage sets
-- the rule; rows are kept as written. Run by scripts/db-tests/certification-rules.ts, which puts the
-- migration in first when the database does not have it yet. Everything is rolled back; any failed
-- check raises. See supabase/migrations/20270460100000_certification_rules.sql and docs/CERTIFICATION.md.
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
    v_b UUID := gen_random_uuid();
    v_maker UUID := gen_random_uuid();
    v_checker UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_deal UUID := gen_random_uuid();
    v_deal_b UUID := gen_random_uuid();
    v_process TEXT;
    v_rule JSONB;
    v_cert golden_master.certifications;
    v_failed BOOLEAN;
BEGIN
    -- Any process without periods will do: the rules name none.
    SELECT code INTO v_process FROM golden_master.certification_processes WHERE NOT has_period ORDER BY code LIMIT 1;
    IF v_process IS NULL THEN RAISE EXCEPTION 'No process without periods to test with'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CRT_A', 'Rules A'), (v_b, 'CRT_B', 'Rules B');
    INSERT INTO auth.users (id, email) VALUES (v_maker, 'crt-maker@example.test'), (v_checker, 'crt-checker@example.test'), (v_viewer, 'crt-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_maker, 'Maker', TRUE), (v_checker, 'Checker', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_maker, TRUE), (v_a, v_checker, TRUE), (v_a, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, u, r.id FROM unnest(ARRAY[v_maker, v_checker]) u, tenancy.roles r WHERE r.role_code = 'CLIENT_ADMIN' AND r.client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    INSERT INTO entity_instances.master_entities (id, domain_code, entity_code, entity_name, client_id)
    VALUES (v_deal, 'DEAL', 'CRT-DEAL-A', 'Rules deal A', v_a), (v_deal_b, 'DEAL', 'CRT-DEAL-B', 'Rules deal B', v_b);

    -- 1. With no rule, both parts are off and the maker certifies their own change.
    PERFORM pg_temp.act_as(v_maker);
    v_rule := golden_master.certification_rule(v_process, v_deal);
    IF (v_rule->>'secondPerson')::BOOLEAN OR (v_rule->>'requiredToProceed')::BOOLEAN THEN RAISE EXCEPTION '1: a rule never set should be off, got %', v_rule; END IF;
    IF NOT (v_rule->>'canSet')::BOOLEAN THEN RAISE EXCEPTION '1: a client administrator should be able to set the rule'; END IF;
    PERFORM golden_master.note_certified_change(v_process, v_deal, '{"allocated": {"label": "Allocated", "value": 10}}'::jsonb);
    v_cert := golden_master.certify(v_process, v_deal, DATE '2026-12-01');
    PERFORM golden_master.revoke_certification(v_cert.id, 'Test reopen');

    -- 2. A viewer cannot set the rule, and cannot record a change.
    PERFORM pg_temp.act_as(v_viewer);
    IF (golden_master.certification_rule(v_process, v_deal)->>'canSet')::BOOLEAN THEN RAISE EXCEPTION '2: a viewer should not be able to set the rule'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM golden_master.set_certification_rule(v_process, v_deal, TRUE, TRUE); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '2: a viewer set the rule'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM golden_master.note_certified_change(v_process, v_deal, '{}'::jsonb); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '2: a viewer recorded a change'; END IF;

    -- 3. With a second person asked for, the maker of the last change is refused and another person is not.
    PERFORM pg_temp.act_as(v_checker);
    v_rule := golden_master.set_certification_rule(v_process, v_deal, TRUE, TRUE);
    IF NOT ((v_rule->>'secondPerson')::BOOLEAN AND (v_rule->>'requiredToProceed')::BOOLEAN) THEN RAISE EXCEPTION '3: the rule did not read back on, got %', v_rule; END IF;
    IF v_rule->>'lastChangedBy' <> 'Maker' OR (v_rule->>'lastChangedByCaller')::BOOLEAN THEN RAISE EXCEPTION '3: the last change should be the maker''s, got %', v_rule; END IF;
    PERFORM pg_temp.act_as(v_maker);
    IF NOT (golden_master.certification_rule(v_process, v_deal)->>'lastChangedByCaller')::BOOLEAN THEN RAISE EXCEPTION '3: the maker should read as the last to change it'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM golden_master.certify(v_process, v_deal, NULL); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '3: the maker certified their own change with a second person asked for'; END IF;
    PERFORM pg_temp.act_as(v_checker);
    v_cert := golden_master.certify(v_process, v_deal, NULL);
    IF v_cert.version <> 2 THEN RAISE EXCEPTION '3: the second person''s certification should be version 2, got %', v_cert.version; END IF;
    PERFORM golden_master.revoke_certification(v_cert.id, 'Test reopen');

    -- 4. Once the checker saves a change, the checker is held and the maker is free.
    PERFORM golden_master.note_certified_change(v_process, v_deal, '{"allocated": {"label": "Allocated", "value": 12}}'::jsonb);
    v_failed := FALSE;
    BEGIN PERFORM golden_master.certify(v_process, v_deal, NULL); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '4: the checker certified their own change'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    v_cert := golden_master.certify(v_process, v_deal, NULL);

    -- 5. The rule is the client's: another client's record is not held to it, and a user outside it reads nothing.
    IF (SELECT r.second_person FROM golden_master.certification_rules r WHERE r.client_id = v_b LIMIT 1) IS NOT NULL THEN RAISE EXCEPTION '5: client B has a rule'; END IF;
    IF golden_master.certification_rule(v_process, v_deal_b) IS NOT NULL THEN RAISE EXCEPTION '5: a user outside client B read its rule'; END IF;

    -- 6. Turning the rule off is a new row; the earlier ones are kept and cannot be changed or deleted.
    PERFORM golden_master.set_certification_rule(v_process, v_deal, FALSE, FALSE);
    IF (SELECT COUNT(*) FROM golden_master.certification_rules WHERE client_id = v_a) <> 2 THEN RAISE EXCEPTION '6: each setting should be kept'; END IF;
    IF (golden_master.certification_rule(v_process, v_deal)->>'secondPerson')::BOOLEAN THEN RAISE EXCEPTION '6: the latest setting should stand'; END IF;
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
    v_failed := FALSE;
    BEGIN UPDATE golden_master.certification_rules SET second_person = TRUE WHERE client_id = v_a; EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '6: a rule row was changed'; END IF;
    v_failed := FALSE;
    BEGIN DELETE FROM golden_master.certification_changes WHERE subject_entity_id = v_deal; EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION '6: a change row was deleted'; END IF;
    IF (SELECT COUNT(*) FROM golden_master.certification_changes WHERE subject_entity_id = v_deal) <> 2 THEN RAISE EXCEPTION '6: both saved changes should be kept'; END IF;
END;
$$;
ROLLBACK;
