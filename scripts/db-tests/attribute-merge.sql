-- Merging fields: a client's own field into a shared field or another of its own.
-- Run by scripts/db-tests/attribute-merge.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270220110000_attribute_merge.sql and docs/NEW_FIELDS.md.
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_ua UUID := gen_random_uuid();
    v_ub UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_src UUID;
    v_shared UUID;
    v_x UUID;
    v_y UUID;
    v_z UUID;
    v_other UUID;
    v_e1 UUID := gen_random_uuid();
    v_e2 UUID := gen_random_uuid();
    v_map UUID;
    v_version INT;
    v_result JSONB;
    v_failed BOOLEAN;
    v_n INTEGER;
    v_text TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'AM_A', 'Client A'), (v_b, 'AM_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES (v_ua, 'am-ua@example.test'), (v_ub, 'am-ub@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_ua, 'Ua', TRUE), (v_ub, 'Ub', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_ua, TRUE), (v_b, v_ub, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'AM_EDITOR', 'Editor') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'AM_EDITOR', 'Editor') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r, p.id FROM unnest(ARRAY[v_role_a, v_role_b]) AS r, tenancy.permissions p WHERE p.permission_code IN ('entity.write', 'entity.read');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_ua, v_role_a), (v_b, v_ub, v_role_b);
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';

    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code)
        VALUES ('AM_FUND_SIZE', 'AM Fund size', 'NUMBER', 'FUND') RETURNING id INTO v_shared;
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code, client_id)
        VALUES ('AM_A_TOTAL_COMMITMENTS', 'AM Total commitments', 'DECIMAL', 'FUND', v_a) RETURNING id INTO v_x;
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code, client_id)
        VALUES ('AM_A_HARD_CAP', 'AM Hard cap', 'NUMBER', 'FUND', v_a) RETURNING id INTO v_y;
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code, client_id)
        VALUES ('AM_A_MAX_SIZE', 'AM Maximum size', 'NUMBER', 'FUND', v_a) RETURNING id INTO v_z;
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code, client_id)
        VALUES ('AM_A_FUND_NOTE', 'AM Fund note', 'STRING', 'FUND', v_a) RETURNING id INTO v_other;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_e1, 'AM_E1_' || left(v_e1::TEXT, 8), 'FUND', 'Fund one', v_a),
        (v_e2, 'AM_E2_' || left(v_e2::TEXT, 8), 'FUND', 'Fund two', v_a);
    -- Fund one has both fields for the same dates; fund two only the client's own.
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric, valid_from, precedence_rank)
    VALUES (v_e1, v_a, v_x, v_src, '10', 10, DATE '2026-01-01', 10),
           (v_e1, v_a, v_shared, v_src, '99', 99, DATE '2026-01-01', 10),
           (v_e2, v_a, v_x, v_src, '20', 20, DATE '2026-03-31', 10),
           (v_e1, v_a, v_y, v_src, '5', 5, DATE '2026-01-01', 10),
           (v_e1, v_a, v_z, v_src, '7', 7, DATE '2026-01-01', 10);
    INSERT INTO metadata_register.attribute_aliases (attribute_id, alias_label, alias_code, domain_code, match_kind, confidence, is_active, client_id)
    VALUES (v_x, 'Commitments total', metadata_register.alias_code_for('Commitments total'), 'FUND', 'manual', 1, TRUE, v_a);
    INSERT INTO entity_instances.feed_maps (map_code, source_id, map_name, column_mappings, client_id)
    VALUES ('AM_MAP_' || left(v_a::TEXT, 8), v_src, 'AM map',
        jsonb_build_object('assignments', jsonb_build_array(
            jsonb_build_object('sourceColumn', 'Fund', 'role', 'entity_name', 'domainCode', 'FUND'),
            jsonb_build_object('sourceColumn', 'Total commitments', 'role', 'attribute', 'domainCode', 'FUND', 'attributeCode', 'AM_A_TOTAL_COMMITMENTS'))),
        v_a)
    RETURNING id, version INTO v_map, v_version;

    -- Client B's member can neither see nor merge client A's field.
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.merge_attributes(v_shared, v_x); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B merged client A''s field'; END IF;
    RAISE NOTICE 'ok: another client cannot see or merge a client''s field';

    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    -- What stops a merge.
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.merge_attributes(v_y, v_shared); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a shared field was merged away'; END IF;
    v_result := metadata_register.attribute_merge_preview(v_other, v_x);
    IF jsonb_array_length(v_result -> 'blockers') = 0 THEN RAISE EXCEPTION 'a number field merged into a text field had no blocker'; END IF;
    v_result := metadata_register.attribute_merge_preview(v_shared, v_x);
    IF jsonb_array_length(v_result -> 'blockers') <> 0 THEN RAISE EXCEPTION 'unexpected blockers: %', v_result -> 'blockers'; END IF;
    IF (v_result ->> 'values')::int <> 2 OR (v_result ->> 'conflicts')::int <> 1 OR (v_result ->> 'maps')::int <> 1 OR (v_result ->> 'aliases')::int <> 1 THEN
        RAISE EXCEPTION 'preview counts wrong: %', v_result;
    END IF;
    RAISE NOTICE 'ok: a shared field and a field of another kind cannot be merged away; the preview counts what moves';

    -- Client A merges its own field into the shared one; the shared field's value stands where both hold one.
    v_result := metadata_register.merge_attributes(v_shared, v_x, 'kept', 'Same figure');
    IF (v_result ->> 'values')::int <> 1 OR (v_result ->> 'valuesNotMoved')::int <> 1 THEN RAISE EXCEPTION 'merge counts wrong: %', v_result; END IF;
    RESET ROLE;
    SELECT golden_value INTO v_text FROM golden_master.entity_attribute_values
    WHERE client_id = v_a AND entity_id = v_e1 AND attribute_id = v_shared AND system_to = v_open;
    IF v_text <> '99' THEN RAISE EXCEPTION 'the kept field''s value did not stand: %', v_text; END IF;
    SELECT golden_value INTO v_text FROM golden_master.entity_attribute_values
    WHERE client_id = v_a AND entity_id = v_e2 AND attribute_id = v_shared AND system_to = v_open AND valid_from = DATE '2026-03-31';
    IF v_text IS DISTINCT FROM '20' THEN RAISE EXCEPTION 'fund two''s value did not move with its As Of date'; END IF;
    SELECT count(*) INTO v_n FROM golden_master.entity_attribute_values WHERE client_id = v_a AND attribute_id = v_x AND system_to = v_open;
    IF v_n <> 0 THEN RAISE EXCEPTION 'the merged field still has % current values', v_n; END IF;
    -- The merged field's rows are closed, not removed, so a read as Known before the merge has them.
    -- (Inside one transaction now() does not move, so the check is on the rows, not on a time.)
    SELECT golden_value INTO v_text FROM golden_master.entity_attribute_values
    WHERE client_id = v_a AND entity_id = v_e1 AND attribute_id = v_x AND system_to <> v_open;
    IF v_text IS DISTINCT FROM '10' THEN RAISE EXCEPTION 'the merged field''s value was not kept as history'; END IF;
    IF (SELECT metadata ->> 'merged_from_attribute_code' FROM golden_master.entity_attribute_values
        WHERE client_id = v_a AND entity_id = v_e2 AND attribute_id = v_shared AND system_to = v_open) IS DISTINCT FROM 'AM_A_TOTAL_COMMITMENTS' THEN
        RAISE EXCEPTION 'the moved value does not say where it came from';
    END IF;
    RAISE NOTICE 'ok: values move with their As Of dates, and the old field''s rows stay as history';

    -- Aliases and saved maps.
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases
    WHERE attribute_id = v_shared AND client_id = v_a AND is_active AND alias_label IN ('Commitments total', 'AM Total commitments', 'AM_A_TOTAL_COMMITMENTS');
    IF v_n <> 3 THEN RAISE EXCEPTION 'the kept field has % of the merged field''s 3 words', v_n; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases
    WHERE attribute_id = v_x AND NOT is_active AND known_to IS NOT NULL AND alias_label = 'Commitments total';
    IF v_n <> 1 THEN RAISE EXCEPTION 'the merged field''s alias was not closed and kept'; END IF;
    SELECT count(*) INTO v_n FROM metadata_register.attribute_aliases WHERE attribute_id = v_shared AND client_id IS NULL AND alias_label = 'Commitments total';
    IF v_n <> 0 THEN RAISE EXCEPTION 'a client''s word became a shared alias'; END IF;
    IF (SELECT column_mappings -> 'assignments' -> 1 ->> 'attributeCode' FROM entity_instances.feed_maps WHERE id = v_map) <> 'AM_FUND_SIZE' THEN
        RAISE EXCEPTION 'the saved map still sends the column to the merged field';
    END IF;
    IF (SELECT version FROM entity_instances.feed_maps WHERE id = v_map) <= v_version THEN RAISE EXCEPTION 'the map change is not a new version'; END IF;
    IF (SELECT merged_into_id FROM metadata_register.attribute_register WHERE id = v_x) IS DISTINCT FROM v_shared THEN RAISE EXCEPTION 'merged_into_id not set'; END IF;
    IF (SELECT count(*) FROM metadata_register.attribute_merges WHERE retired_attribute_id = v_x AND client_id = v_a) <> 1 THEN RAISE EXCEPTION 'no merge record'; END IF;
    RAISE NOTICE 'ok: the client''s words and saved maps move to the kept field for the client only, as new versions';

    -- A merged field cannot be merged again or merged into.
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.merge_attributes(v_y, v_x); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a merged field was merged again'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM metadata_register.merge_attributes(v_x, v_y); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a field was merged into a merged field'; END IF;

    -- Client field into client field, the merged field's value standing.
    v_result := metadata_register.merge_attributes(v_y, v_z, 'merged', NULL);
    IF (v_result ->> 'keptValuesReplaced')::int <> 1 THEN RAISE EXCEPTION 'the kept value was not replaced: %', v_result; END IF;
    RESET ROLE;
    SELECT golden_value INTO v_text FROM golden_master.entity_attribute_values
    WHERE client_id = v_a AND entity_id = v_e1 AND attribute_id = v_y AND system_to = v_open;
    IF v_text <> '7' THEN RAISE EXCEPTION 'the merged field''s value did not stand: %', v_text; END IF;
    SELECT count(*) INTO v_n FROM golden_master.entity_attribute_values
    WHERE client_id = v_a AND entity_id = v_e1 AND attribute_id = v_y AND golden_value = '5' AND system_to < v_open;
    IF v_n <> 1 THEN RAISE EXCEPTION 'the replaced value is not kept as history'; END IF;
    RAISE NOTICE 'ok: a client field merges into another client field, and a replaced value stays as history';

    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
END;
$$;
ROLLBACK;
