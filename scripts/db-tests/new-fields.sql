-- New fields: candidates from files, a reviewer's decisions, and Known dates on aliases.
-- Run by scripts/db-tests/new-fields.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270220100000_new_field_candidates.sql and docs/NEW_FIELDS.md.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_ua UUID := gen_random_uuid();
    v_ub UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_inst UUID := gen_random_uuid();
    v_field UUID;
    v_cand UUID;
    v_cand2 UUID;
    v_cand3 UUID;
    v_alias UUID;
    v_result JSONB;
    v_failed BOOLEAN;
    v_n INTEGER;
    v_before TIMESTAMPTZ;
    v_status TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'NF_A', 'Client A'), (v_b, 'NF_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES (v_ua, 'nf-ua@example.test'), (v_ub, 'nf-ub@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_ua, 'Ua', TRUE), (v_ub, 'Ub', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_ua, TRUE), (v_b, v_ub, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'NF_EDITOR', 'Editor') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'NF_EDITOR', 'Editor') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r, p.id FROM unnest(ARRAY[v_role_a, v_role_b]) AS r, tenancy.permissions p WHERE p.permission_code IN ('entity.write', 'entity.read');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_ua, v_role_a), (v_b, v_ub, v_role_b);
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code)
        VALUES ('NF_REVENUE', 'NF Revenue', 'NUMBER', 'FUND') RETURNING id INTO v_field;

    -- The feed code (the service role, no session) notes what a file held.
    v_cand := metadata_register.note_field_sighting(v_a, 'FUND', 'Net  sales', jsonb_build_object(
        'source', 'load_map', 'how', 'unplaced', 'import_instance_id', v_inst, 'file_name', 'q3.csv', 'file_as_of', '2026-09-30',
        'samples', jsonb_build_array('100', '120'), 'data_type', 'NUMBER'));
    PERFORM metadata_register.note_field_sighting(v_a, 'FUND', 'net sales', jsonb_build_object(
        'source', 'load_map', 'how', 'unplaced', 'import_instance_id', v_inst, 'file_name', 'q3.csv', 'file_as_of', '2026-09-30'));
    SELECT sighting_count INTO v_n FROM metadata_register.field_candidates WHERE id = v_cand;
    IF v_n <> 1 THEN RAISE EXCEPTION 'the same file read again made % sightings, not 1', v_n; END IF;
    PERFORM metadata_register.note_field_sighting(v_a, 'FUND', 'Net sales', jsonb_build_object('source', 'load_map', 'how', 'unplaced', 'file_name', 'q4.csv', 'file_as_of', '2026-12-31'));
    SELECT sighting_count INTO v_n FROM metadata_register.field_candidates WHERE id = v_cand;
    IF v_n <> 2 THEN RAISE EXCEPTION 'a second file made % sightings, not 2', v_n; END IF;
    IF (SELECT wording FROM metadata_register.field_candidates WHERE id = v_cand) <> 'Net sales' THEN RAISE EXCEPTION 'wording not kept as first printed'; END IF;
    RAISE NOTICE 'ok: one candidate per client, entity type and phrase; one sighting per file';

    -- Client B's member cannot see or decide client A's candidate.
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.decide_field_candidate(v_cand, 'ignore', '{}'::jsonb); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B decided client A''s candidate'; END IF;
    SET LOCAL ROLE authenticated;
    SELECT count(*) INTO v_n FROM metadata_register.field_candidates WHERE id = v_cand;
    RESET ROLE;
    IF v_n <> 0 THEN RAISE EXCEPTION 'client B can read client A''s candidate'; END IF;
    RAISE NOTICE 'ok: another client neither sees nor decides a candidate';

    -- Client A's editor: shared is refused, the client's own alias is kept with Known dates.
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.decide_field_candidate(v_cand, 'alias', jsonb_build_object('attribute_id', v_field, 'scope', 'shared')); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client editor added a shared alias'; END IF;
    v_result := metadata_register.decide_field_candidate(v_cand, 'alias', jsonb_build_object('attribute_id', v_field, 'scope', 'client', 'reason', 'Same figure as revenue'));
    v_alias := (v_result ->> 'alias_id')::uuid;
    IF (SELECT client_id FROM metadata_register.attribute_aliases WHERE id = v_alias) IS DISTINCT FROM v_a THEN RAISE EXCEPTION 'the alias is not client A''s'; END IF;
    IF (SELECT known_from FROM metadata_register.attribute_aliases WHERE id = v_alias) IS NULL THEN RAISE EXCEPTION 'the alias has no Known date'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.decide_field_candidate(v_cand, 'ignore', '{}'::jsonb); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a decided candidate was decided again'; END IF;
    RAISE NOTICE 'ok: an editor keeps an alias for their own client only, known from now';

    -- Undo retires the alias: the row stays, closed, and a read as Known before the undo still has it.
    v_before := clock_timestamp();
    UPDATE metadata_register.attribute_aliases SET known_from = v_before - interval '1 hour' WHERE id = v_alias;
    PERFORM metadata_register.reopen_field_candidate(v_cand, 'Wrong field');
    UPDATE metadata_register.attribute_aliases SET known_to = v_before + interval '1 minute' WHERE id = v_alias;
    IF (SELECT is_active FROM metadata_register.attribute_aliases WHERE id = v_alias) THEN RAISE EXCEPTION 'undo left the alias in use'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases_known(v_a, v_before, 'FUND') WHERE alias_id = v_alias;
    IF v_n <> 1 THEN RAISE EXCEPTION 'the alias is missing from a read as Known before the undo'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases_known(v_a, NULL, 'FUND') WHERE alias_id = v_alias;
    IF v_n <> 0 THEN RAISE EXCEPTION 'the retired alias is still read today'; END IF;
    IF (SELECT status FROM metadata_register.field_candidates WHERE id = v_cand) <> 'open' THEN RAISE EXCEPTION 'undo did not open the candidate'; END IF;
    RAISE NOTICE 'ok: undo closes the alias at a Known date and keeps it for earlier reads';

    -- Deciding the alias again reuses the code although a retired row holds it.
    v_result := metadata_register.decide_field_candidate(v_cand, 'alias', jsonb_build_object('attribute_id', v_field, 'scope', 'client'));
    IF (v_result ->> 'alias_id')::uuid = v_alias THEN RAISE EXCEPTION 'the retired alias was brought back instead of a new row'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases WHERE source_candidate_id = v_cand;
    IF v_n <> 2 THEN RAISE EXCEPTION 'expected the retired and the new alias, found %', v_n; END IF;
    RAISE NOTICE 'ok: a second decision writes a new alias row and keeps the retired one';

    -- A new field the check judged the same as an existing one needs a reason.
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    v_cand2 := metadata_register.note_field_sighting(v_a, 'FUND', 'Adjusted revenue', jsonb_build_object('source', 'load_map', 'how', 'unplaced', 'file_name', 'q3.csv'));
    PERFORM metadata_register.set_field_recommendation(v_cand2, jsonb_build_object('verdict', 'alias', 'attributeCode', 'NF_REVENUE', 'attributeName', 'NF Revenue', 'confidence', 0.9));
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.decide_field_candidate(v_cand2, 'new_field', jsonb_build_object('attribute_code', 'NF_ADJ_REVENUE', 'attribute_name', 'Adjusted revenue')); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a field judged the same was created without a reason'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.decide_field_candidate(v_cand2, 'new_field', jsonb_build_object('attribute_code', 'NF_REVENUE', 'not_same_reason', 'x')); EXCEPTION WHEN unique_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a new field took a code already in use'; END IF;
    v_result := metadata_register.decide_field_candidate(v_cand2, 'new_field', jsonb_build_object(
        'attribute_code', 'nf adj revenue', 'attribute_name', 'NF Adjusted revenue', 'related_attribute_id', v_field,
        'not_same_reason', 'Adds back one-off items'));
    IF (SELECT client_id FROM metadata_register.attribute_register WHERE attribute_code = 'NF_ADJ_REVENUE') IS DISTINCT FROM v_a THEN RAISE EXCEPTION 'the new field is not client A''s'; END IF;
    IF (SELECT related_attribute_id FROM metadata_register.attribute_register WHERE attribute_code = 'NF_ADJ_REVENUE') IS DISTINCT FROM v_field THEN RAISE EXCEPTION 'the related field was not kept'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases WHERE attribute_id = (v_result ->> 'attribute_id')::uuid AND alias_label = 'Adjusted revenue';
    IF v_n <> 1 THEN RAISE EXCEPTION 'the file wording was not kept as the new field''s alias'; END IF;
    IF EXISTS (SELECT 1 FROM metadata_register.domain_templates WHERE domain_code = 'FUND' AND client_id IS NULL AND COALESCE(is_active, TRUE))
       AND NOT EXISTS (SELECT 1 FROM metadata_register.template_attribute_assignments WHERE attribute_id = (v_result ->> 'attribute_id')::uuid) THEN
        RAISE EXCEPTION 'the new field was not put on the record type''s template';
    END IF;
    RAISE NOTICE 'ok: a new field judged the same needs a reason, takes a free code, keeps the file wording and joins the template';

    -- A person's mapping on a load keeps the wording as the client's alias at once.
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    v_cand3 := metadata_register.note_field_sighting(v_a, 'FUND', 'Turnover', jsonb_build_object('source', 'load_map', 'how', 'person_confirmed', 'file_name', 'q3.csv', 'mapped_attribute_id', v_field));
    v_alias := metadata_register.keep_confirmed_wording(v_cand3, v_field, v_ua);
    SELECT status INTO v_status FROM metadata_register.field_candidates WHERE id = v_cand3;
    IF v_status <> 'added' OR v_alias IS NULL THEN RAISE EXCEPTION 'a confirmed wording was not added (status %)', v_status; END IF;
    -- A reviewer ignoring it retires the added alias.
    PERFORM metadata_register.decide_field_candidate(v_cand3, 'ignore', jsonb_build_object('reason', 'Not a revenue line here'));
    IF (SELECT is_active FROM metadata_register.attribute_aliases WHERE id = v_alias) THEN RAISE EXCEPTION 'ignoring left the added alias in use'; END IF;
    RAISE NOTICE 'ok: a confirmed wording is added at once and a reviewer can overrule it';

    -- Staff only make it shared.
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.share_field_candidate(v_cand2); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client editor made a field shared'; END IF;
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM metadata_register.share_field_candidate(v_cand2);
    IF (SELECT client_id FROM metadata_register.attribute_register WHERE attribute_code = 'NF_ADJ_REVENUE') IS NOT NULL THEN RAISE EXCEPTION 'the field did not become shared'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases WHERE source_candidate_id = v_cand2 AND client_id IS NULL AND is_active;
    IF v_n <> 1 THEN RAISE EXCEPTION 'the wording did not become a shared alias'; END IF;
    RAISE NOTICE 'ok: staff make a client''s field and its wording shared';
END;
$$;
ROLLBACK;
