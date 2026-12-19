-- Document analysis (supabase/migrations/20270711100000_document_analysis.sql, docs/DOCUMENT_ANALYSIS.md).
-- Run by scripts/db-tests/document-analysis.ts against a database built from supabase/migrations
-- and the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a family is built and read in order; a reading is queued as FULL for an agreement and
-- OVERLAY for an amendment, with its job; a stored reading is current from the moment it is stored
-- and not before (Known date); a person's correction supersedes the model's answer and is carried
-- into the next reading; a new reading supersedes the last and both stay readable; the framework and
-- playbook in force follow the Known date, and a client's playbook is laid over the shared one;
-- auto-analysis queues once; another client sees and changes none of it.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT END, TRUE);
END $$;

CREATE FUNCTION pg_temp.as_service() RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', TRUE);
END $$;

CREATE FUNCTION pg_temp.check(p_ok BOOLEAN, p_what TEXT) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    IF p_ok IS NOT TRUE THEN
        RAISE EXCEPTION 'FAILED: %', p_what;
    END IF;
END $$;

-- The checks run while signed in as a person too.
GRANT EXECUTE ON FUNCTION pg_temp.check(BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION pg_temp.sign_in(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION pg_temp.as_service() TO authenticated;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user_a UUID := gen_random_uuid();
    v_user_b UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_type UUID;
    v_framework UUID;
    v_original UUID := gen_random_uuid();
    v_amendment UUID := gen_random_uuid();
    v_fresh UUID := gen_random_uuid();
    v_family JSONB;
    v_family_id UUID;
    v_x1 JSONB;
    v_x2 JSONB;
    v_x3 JSONB;
    v_read JSONB;
    v_field UUID;
    v_before_store TIMESTAMPTZ;
    v_before_fix TIMESTAMPTZ;
    v_config JSONB;
    v_failed BOOLEAN;
    v_count INTEGER;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'DA_A', 'Analysis A'), (v_b, 'DA_B', 'Analysis B');
    INSERT INTO auth.users (id, email) VALUES (v_user_a, 'da-a@example.test'), (v_user_b, 'da-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user_a, 'A', TRUE), (v_user_b, 'B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user_a, TRUE), (v_b, v_user_b, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'DA_MANAGER', 'Manager') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'DA_MANAGER', 'Manager') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM tenancy.permissions p CROSS JOIN (VALUES (v_role_a), (v_role_b)) AS r(id) WHERE p.permission_code = 'document.manage';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_user_a, v_role_a), (v_b, v_user_b, v_role_b);

    SELECT id INTO v_type FROM docs.document_types WHERE client_id IS NULL AND type_code = 'CREDIT_AGREEMENT';
    PERFORM pg_temp.check(v_type IS NOT NULL, 'the shared credit agreement type exists');

    -- Client A's own framework and playbook, so the test does not depend on the shared seed.
    INSERT INTO docs.frameworks (client_id, type_id, code, name, version, status, definition, published_at)
    VALUES (v_a, v_type, 'CREDIT_AGREEMENT', 'Test framework', 1, 'PUBLISHED',
            '{"autoAnalyze": true, "domains": [{"code": "LME", "label": "LME"}], "fields": [{"code": "serta_blocker", "domain": "LME", "label": "Serta", "type": "enum"}]}',
            clock_timestamp() - interval '1 day')
    RETURNING id INTO v_framework;
    INSERT INTO docs.playbooks (client_id, type_id, name, version, status, definition, published_at)
    VALUES (v_a, v_type, 'A house', 1, 'PUBLISHED', '{"targets": {"SERTA": "STRONG"}, "settings": {"materialShortfall": 0.4}}', clock_timestamp() - interval '1 day');

    INSERT INTO docs.documents (id, client_id, type_id, title, file_name, sha256, storage_path, status, document_date, processed_at)
    VALUES
        (v_original, v_a, v_type, 'Credit Agreement', 'ca.pdf', repeat('a', 64), v_a::text || '/x/ca.pdf', 'READY', '2025-03-01', NOW()),
        (v_amendment, v_a, v_type, 'Amendment No. 1', 'a1.pdf', repeat('b', 64), v_a::text || '/x/a1.pdf', 'READY', '2025-09-01', NOW()),
        (v_fresh, v_a, v_type, 'New deal', 'nd.pdf', repeat('c', 64), v_a::text || '/x/nd.pdf', 'READY', '2026-01-01', NOW());

    -- Config: client A's framework; its playbook laid over the shared one when there is one.
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_config := public.document_analysis_config(v_type, NULL, NULL);
    PERFORM pg_temp.check((v_config -> 'framework' ->> 'id')::uuid = v_framework, 'client A is scored with its own framework');
    PERFORM pg_temp.check(v_config -> 'playbook' -> 'definition' -> 'settings' ->> 'materialShortfall' = '0.4', 'the client''s playbook setting wins');
    PERFORM pg_temp.check(v_config -> 'playbook' -> 'definition' -> 'targets' ->> 'SERTA' = 'STRONG', 'the client''s target is there');
    v_config := public.document_analysis_config(v_type, NULL, clock_timestamp() - interval '2 days');
    PERFORM pg_temp.check(v_config -> 'framework' IS NULL OR (v_config -> 'framework' ->> 'client_id') IS NULL, 'before it was published, client A''s framework was not in force');

    -- A family: the original, then the amendment.
    v_family := public.document_family_save(NULL, v_a, v_type, 'Acme facility', NULL);
    v_family_id := (v_family ->> 'id')::uuid;
    PERFORM public.document_family_member_set(v_family_id, v_amendment, 'AMENDMENT', 'No. 1', NULL, NULL);
    v_family := public.document_family_member_set(v_family_id, v_original, 'ORIGINAL', NULL, 0, NULL);
    PERFORM pg_temp.check(jsonb_array_length(v_family -> 'members') = 2, 'the family has two members');
    PERFORM pg_temp.check(v_family -> 'members' -> 0 ->> 'document_id' = v_original::text, 'the original comes first, by its effective date');
    PERFORM pg_temp.check(v_family -> 'members' -> 1 ->> 'effective_date' = '2025-09-01', 'a member takes the document''s date when none is given');

    -- Readings are queued with their jobs: the agreement read in full, the amendment for what it changes.
    v_x1 := public.document_analysis_queue(v_original);
    PERFORM pg_temp.check(v_x1 ->> 'mode' = 'FULL' AND v_x1 ->> 'status' = 'QUEUED', 'the original is read in full');
    PERFORM pg_temp.check((public.document_analysis_queue(v_original) ->> 'id') = v_x1 ->> 'id', 'a document has one open reading');
    v_x2 := public.document_analysis_queue(v_amendment);
    PERFORM pg_temp.check(v_x2 ->> 'mode' = 'OVERLAY', 'an amendment is read for what it changes');
    EXECUTE 'RESET ROLE';
    SELECT COUNT(*) INTO v_count FROM ops.job_runs WHERE job_type = 'document.analyze' AND client_id = v_a;
    PERFORM pg_temp.check(v_count = 2, 'each reading has its job');

    -- Client B sees none of it and cannot queue it.
    PERFORM pg_temp.sign_in(v_user_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.document_analysis_read(ARRAY[v_original], NULL)), 'another client reads nothing');
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.document_families_list(NULL, NULL) AS f WHERE (f ->> 'id')::uuid = v_family_id), 'another client sees no family');
    v_failed := FALSE;
    BEGIN
        PERFORM public.document_analysis_queue(v_original);
    EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
    END;
    PERFORM pg_temp.check(v_failed, 'another client cannot queue a reading');
    EXECUTE 'RESET ROLE';

    -- The worker stores the reading.
    v_before_store := clock_timestamp();
    PERFORM pg_sleep(0.01);
    PERFORM pg_temp.as_service();
    PERFORM public.document_analysis_job_context((v_x1 ->> 'id')::uuid);
    PERFORM public.document_analysis_store((v_x1 ->> 'id')::uuid, 'test-model',
        '[{"fieldCode": "serta_blocker", "status": "FOUND", "value": "NONE", "confidence": 0.9, "citations": [{"quote": "Required Lenders may subordinate", "verified": true}], "definitions": ["required lenders"]}]', NULL);
    v_read := public.document_analysis_job_context((v_x2 ->> 'id')::uuid);
    PERFORM pg_temp.check(v_read -> 'family' -> 0 -> 'fields' -> 0 ->> 'value' = 'NONE', 'the amendment''s job sees the original''s reading');

    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT r INTO v_read FROM public.document_analysis_read(ARRAY[v_original], NULL) AS r;
    PERFORM pg_temp.check(v_read -> 'extraction' ->> 'status' = 'READY' AND v_read -> 'extraction' ->> 'model' = 'test-model', 'the reading is current');
    PERFORM pg_temp.check(v_read -> 'fields' -> 0 ->> 'source' = 'MODEL', 'the field is the model''s');
    PERFORM pg_temp.check(v_read -> 'member' ->> 'role' = 'ORIGINAL', 'the reading carries the family role');
    v_field := (v_read -> 'fields' -> 0 ->> 'id')::uuid;
    SELECT r INTO v_read FROM public.document_analysis_read(ARRAY[v_original], v_before_store) AS r;
    PERFORM pg_temp.check(v_read -> 'extraction' IS NULL OR jsonb_typeof(v_read -> 'extraction') = 'null', 'before it was stored, nothing was read (Known date)');

    -- A person corrects it.
    v_before_fix := clock_timestamp();
    PERFORM pg_sleep(0.01);
    PERFORM public.document_field_correct(v_field, 'FOUND', '"ALL_LENDERS_FULL"', 'Section 9.02(b)(viii) covers subordination.');
    SELECT r INTO v_read FROM public.document_analysis_read(ARRAY[v_original], NULL) AS r;
    PERFORM pg_temp.check(v_read -> 'fields' -> 0 ->> 'source' = 'PERSON' AND v_read -> 'fields' -> 0 ->> 'value' = 'ALL_LENDERS_FULL', 'the person''s answer is current');
    PERFORM pg_temp.check(jsonb_array_length(v_read -> 'fields' -> 0 -> 'citations') = 1, 'the correction keeps the citation');
    SELECT r INTO v_read FROM public.document_analysis_read(ARRAY[v_original], v_before_fix) AS r;
    PERFORM pg_temp.check(v_read -> 'fields' -> 0 ->> 'source' = 'MODEL', 'before the correction, the model''s answer was what was known');
    v_failed := FALSE;
    BEGIN
        PERFORM public.document_field_correct(v_field, 'FOUND', '"NONE"', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
    END;
    PERFORM pg_temp.check(v_failed, 'a replaced answer cannot be corrected again');

    -- Read again: the new reading supersedes the last, and the person's answer is carried over the model's.
    v_x3 := public.document_analysis_queue(v_original);
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.as_service();
    PERFORM pg_sleep(0.01);
    PERFORM public.document_analysis_store((v_x3 ->> 'id')::uuid, 'test-model-2',
        '[{"fieldCode": "serta_blocker", "status": "FOUND", "value": "NONE"}, {"fieldCode": "jcrew_blocker", "status": "FOUND", "value": "HARD"}]', NULL);
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT r INTO v_read FROM public.document_analysis_read(ARRAY[v_original], NULL) AS r;
    PERFORM pg_temp.check(v_read -> 'extraction' ->> 'id' = v_x3 ->> 'id', 'the newest reading is current');
    PERFORM pg_temp.check(EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_read -> 'fields') AS f WHERE f ->> 'field_code' = 'serta_blocker' AND f ->> 'source' = 'PERSON' AND f ->> 'value' = 'ALL_LENDERS_FULL'
    ), 'the person''s correction is carried into the new reading');
    PERFORM pg_temp.check(jsonb_array_length(v_read -> 'fields') = 2, 'the new reading has both fields, once each');
    SELECT COUNT(*) INTO v_count FROM public.document_analysis_runs(v_original, NULL);
    PERFORM pg_temp.check(v_count = 2, 'both readings stay readable');
    PERFORM pg_temp.check(EXISTS (
        SELECT 1 FROM public.document_analysis_runs(v_original, NULL) AS r
        WHERE r ->> 'id' = v_x1 ->> 'id' AND r -> 'fields' -> 0 ->> 'source' = 'PERSON'
    ), 'the first reading reads as it stood when it was replaced');
    SELECT COUNT(*) INTO v_count FROM public.document_analysis_index(NULL, NULL) AS r WHERE (r ->> 'document_id')::uuid = v_original;
    PERFORM pg_temp.check(v_count = 1, 'the analyzed document is offered for comparison');
    EXECUTE 'RESET ROLE';

    -- The worker queues a new document once, when its framework reads every new document.
    PERFORM pg_temp.as_service();
    PERFORM pg_temp.check(public.document_analysis_auto_queue(v_fresh) IS NOT NULL, 'a new document is queued');
    PERFORM pg_temp.check(public.document_analysis_auto_queue(v_fresh) IS NULL, 'and only once');
    PERFORM pg_temp.check(public.document_analysis_auto_queue(v_original) IS NULL, 'a document read since it was processed is left alone');

    -- The clause library: a shared clause and each client's own, retired not deleted.
    INSERT INTO docs.clause_library (client_id, type_id, criterion_code, tier, title, text, fields, source_kind, source_name, created_at)
    VALUES (NULL, v_type, 'SERTA', 'STRONG', 'Shared filing', 'without the consent of each Lender directly and adversely affected', '{"serta_blocker": "ALL_LENDERS_FULL"}', 'PUBLIC_FILING', 'A filing', clock_timestamp() - interval '1 day');
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_read := public.document_clause_save(NULL, v_a, v_type, 'serta', 'STRONG', 'Our model clause', 'No amendment shall subordinate ...', '{"serta_blocker": "ALL_LENDERS_FULL"}', NULL, NULL, NULL, NULL, NULL, NULL);
    PERFORM pg_temp.check(v_read ->> 'criterion_code' = 'SERTA' AND v_read ->> 'source_kind' = 'MODEL_CLAUSE', 'a model clause is saved for the client');
    SELECT COUNT(*) INTO v_count FROM public.document_clause_library(v_type, 'SERTA', NULL) AS c WHERE c ->> 'title' IN ('Shared filing', 'Our model clause');
    PERFORM pg_temp.check(v_count = 2, 'client A is offered the shared clause and its own');
    v_failed := FALSE;
    BEGIN
        PERFORM public.document_clause_save(NULL, NULL, v_type, 'SERTA', 'STRONG', 'Sneaky', 'text', '{}', NULL, NULL, NULL, NULL, NULL, NULL);
    EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
    END;
    PERFORM pg_temp.check(v_failed, 'a client cannot add a shared clause');
    v_before_fix := clock_timestamp();
    PERFORM pg_sleep(0.01);
    PERFORM pg_temp.check(public.document_clause_retire((v_read ->> 'id')::uuid), 'a clause is retired');
    SELECT COUNT(*) INTO v_count FROM public.document_clause_library(v_type, 'SERTA', NULL) AS c WHERE c ->> 'title' = 'Our model clause';
    PERFORM pg_temp.check(v_count = 0, 'a retired clause is no longer offered');
    SELECT COUNT(*) INTO v_count FROM public.document_clause_library(v_type, 'SERTA', v_before_fix) AS c WHERE c ->> 'title' = 'Our model clause';
    PERFORM pg_temp.check(v_count = 1, 'but it was offered at the Known date before it was retired');

    -- A draft is queued with its job and what it was given, and the worker stores it.
    v_x1 := public.document_clause_draft_queue(v_original, 'SERTA', 'STRONG', '{"changes": [{"field": "serta_blocker"}], "precedents": [{"id": "p1", "title": "Shared filing"}]}');
    EXECUTE 'RESET ROLE';
    SELECT COUNT(*) INTO v_count FROM ops.job_runs WHERE job_type = 'document.draft' AND payload ->> 'draftId' = v_x1 ->> 'id';
    PERFORM pg_temp.check(v_count = 1, 'the draft has its job');
    PERFORM pg_temp.as_service();
    PERFORM pg_temp.check(public.document_clause_draft_context((v_x1 ->> 'id')::uuid) -> 'request' -> 'changes' -> 0 ->> 'field' = 'serta_blocker', 'the job is given what the draft was asked from');
    PERFORM public.document_clause_draft_store((v_x1 ->> 'id')::uuid, 'READY', 'test-model', 'No amendment shall subordinate ...', 'Adds a sacred right.', '{"reaches": true, "tierReached": "STRONG"}', NULL);
    PERFORM pg_temp.sign_in(v_user_b);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.document_clause_drafts(v_original, NULL)), 'another client sees no draft');
    PERFORM pg_temp.check(NOT EXISTS (SELECT 1 FROM public.document_clause_library(v_type, 'SERTA', NULL) AS c WHERE c ->> 'title' = 'Our model clause'), 'nor another client''s model clause');
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT d INTO v_read FROM public.document_clause_drafts(v_original, NULL) AS d;
    PERFORM pg_temp.check(v_read ->> 'status' = 'READY' AND (v_read -> 'verification' ->> 'reaches')::boolean, 'the draft is ready, read back as reaching the tier');
    PERFORM pg_temp.check(v_read -> 'precedents' -> 0 ->> 'title' = 'Shared filing' AND NOT (v_read ? 'request'), 'the draft lists its precedents, not the whole request');
    EXECUTE 'RESET ROLE';

    -- Removing a member leaves the document and its readings.
    PERFORM pg_temp.sign_in(v_user_a);
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM pg_temp.check(public.document_family_member_remove(v_amendment), 'a member is removed');
    v_family := public.document_family_get(v_family_id, NULL);
    PERFORM pg_temp.check(jsonb_array_length(v_family -> 'members') = 1, 'the family has one member left');
    EXECUTE 'RESET ROLE';
END $$;

ROLLBACK;
