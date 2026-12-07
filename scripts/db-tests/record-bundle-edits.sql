-- Record bundle edits: a person starts, changes, lists and discards their own draft through
-- public.bundle_start / bundle_edit / bundle_list / bundle_discard, and a draft built only that way
-- promotes. Run by scripts/db-tests/record-bundle-edits.ts, which puts the migrations in first when
-- the database does not have them yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261214170000_record_bundle_edits.sql and docs/RECORD_BUNDLES.md.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
CREATE OR REPLACE FUNCTION pg_temp.act_as_backend() RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claim.role', '', TRUE);
    PERFORM set_config('request.jwt.claims', '', TRUE);
END;
$f$;
DO $$
DECLARE
    v_client UUID;
    v_other_client UUID;
    v_ada UUID := gen_random_uuid();   -- entity.read and entity.write
    v_bob UUID := gen_random_uuid();   -- entity.read only, same client
    v_eve UUID := gen_random_uuid();   -- another client's admin
    v_writer UUID;
    v_reader UUID;
    v_other_admin UUID;
    v_source UUID;
    v_attribute UUID;
    v_attribute_code TEXT;
    v_domain TEXT;
    v_rel TEXT;
    v_rel_up BOOLEAN;
    v_other_domain TEXT;
    v_live UUID;
    v_e1 UUID;
    v_new UUID := gen_random_uuid();
    v_parent UUID;
    v_child UUID;
    v_batch UUID;
    v_spare UUID;
    v_draft JSONB;
    v_result JSONB;
    v_failed BOOLEAN;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    SELECT ar.id, ar.attribute_code, ar.domain_code, rt.relationship_code, rt.parent_domain_code = ar.domain_code,
           CASE WHEN rt.parent_domain_code = ar.domain_code THEN rt.child_domain_code ELSE rt.parent_domain_code END
      INTO v_attribute, v_attribute_code, v_domain, v_rel, v_rel_up, v_other_domain
    FROM metadata_register.attribute_register ar
    JOIN metadata_register.domain_types d ON d.domain_code = ar.domain_code AND d.client_id IS NULL AND d.is_active
    JOIN metadata_register.relationship_types rt
      ON ar.domain_code IN (rt.parent_domain_code, rt.child_domain_code)
     AND rt.parent_domain_code <> rt.child_domain_code
     AND COALESCE(rt.is_active, TRUE)
    JOIN metadata_register.domain_types od
      ON od.domain_code = CASE WHEN rt.parent_domain_code = ar.domain_code THEN rt.child_domain_code ELSE rt.parent_domain_code END
     AND od.client_id IS NULL AND od.is_active
    WHERE ar.client_id IS NULL
      AND ar.data_type IN ('STRING', 'TEXT')
      AND ar.restricted_permission IS NULL
      AND NOT COALESCE(ar.is_derived, FALSE)
    ORDER BY ar.attribute_code, rt.relationship_code
    LIMIT 1;
    IF v_attribute IS NULL OR v_source IS NULL THEN
        RAISE EXCEPTION 'setup: no text attribute with a relationship, or no MANUAL source';
    END IF;

    INSERT INTO tenancy.clients (client_code, client_name, curated_modules) VALUES ('BUNDLE_EDIT_TEST', 'Bundle edit test', FALSE) RETURNING id INTO v_client;
    INSERT INTO tenancy.clients (client_code, client_name, curated_modules) VALUES ('BUNDLE_EDIT_OTHER', 'Bundle edit other', FALSE) RETURNING id INTO v_other_client;
    INSERT INTO auth.users (id, email) VALUES (v_ada, 'ada@bundle-edit.test'), (v_bob, 'bob@bundle-edit.test'), (v_eve, 'eve@bundle-edit.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_ada, 'Ada', TRUE), (v_bob, 'Bob', TRUE), (v_eve, 'Eve', TRUE)
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_client, v_ada, TRUE), (v_client, v_bob, TRUE), (v_other_client, v_eve, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_client, 'BUNDLE_WRITER', 'Writer') RETURNING id INTO v_writer;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_writer, id FROM tenancy.permissions WHERE permission_code IN ('entity.read', 'entity.write');
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_client, 'BUNDLE_READER', 'Reader') RETURNING id INTO v_reader;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_reader, id FROM tenancy.permissions WHERE permission_code = 'entity.read';
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_other_client, 'BUNDLE_OTHER_ADMIN', 'Admin') RETURNING id INTO v_other_admin;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_other_admin, id FROM tenancy.permissions WHERE permission_code IN ('entity.read', 'entity.write', 'load.promote');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES
        (v_client, v_ada, v_writer), (v_client, v_bob, v_reader), (v_other_client, v_eve, v_other_admin);

    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_other_domain, 'BE-LIVE', 'Live record') RETURNING id INTO v_live;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'BE-E1', 'Changed by the draft') RETURNING id INTO v_e1;
    INSERT INTO golden_master.entity_attribute_values
        (entity_id, client_id, attribute_id, source_id, golden_value, valid_from, valid_to, precedence_rank, system_from)
    VALUES (v_e1, v_client, v_attribute, v_source, 'Old', '2026-01-01', '9999-12-31', 90, '2026-01-01');
    v_parent := CASE WHEN v_rel_up THEN v_new ELSE v_live END;
    v_child := CASE WHEN v_rel_up THEN v_live ELSE v_new END;

    -- ---------------------------------------------------------------
    -- Who may start a draft: a member of the client who reads records. Not another client's admin, not anonymous.
    -- ---------------------------------------------------------------
    PERFORM pg_temp.act_as(v_eve);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_start(v_client, 'Eve''s', '2026-06-30');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client''s admin started a draft here'; END IF;
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE anon;
        PERFORM public.bundle_start(v_client, 'Anon', '2026-06-30');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'an anonymous caller started a draft'; END IF;

    PERFORM pg_temp.act_as(v_ada);
    SET LOCAL ROLE authenticated;
    v_batch := public.bundle_start(v_client, '  ', '2026-06-30');
    RESET ROLE;
    v_draft := entity_instances.bundle_draft(v_batch);
    IF v_draft -> 'batch' ->> 'title' <> 'Untitled draft' OR v_draft -> 'batch' ->> 'status' <> 'STAGED' OR jsonb_array_length(v_draft -> 'records') <> 0 THEN
        RAISE EXCEPTION 'a new draft is not an empty staged draft: %', v_draft -> 'batch';
    END IF;

    -- ---------------------------------------------------------------
    -- Ada builds the draft: a new record linked to a live one, a value on it, a change to a live value.
    -- ---------------------------------------------------------------
    SET LOCAL ROLE authenticated;
    v_draft := public.bundle_edit(v_batch, jsonb_build_array(
        jsonb_build_object('op', 'title', 'title', 'Onboard BE', 'as_of_date', '2026-06-30'),
        jsonb_build_object('op', 'put_record', 'id', v_new, 'action', 'CREATE', 'domain_code', lower(v_domain), 'entity_code', 'BE-NEW', 'entity_name', ' New one '),
        jsonb_build_object('op', 'put_record', 'id', v_live, 'action', 'MATCH', 'domain_code', v_other_domain, 'entity_code', 'BE-LIVE', 'entity_name', 'Live record'),
        jsonb_build_object('op', 'put_record', 'id', v_e1, 'action', 'MATCH', 'domain_code', v_domain, 'entity_code', 'BE-E1', 'entity_name', 'Changed by the draft'),
        jsonb_build_object('op', 'put_value', 'record_id', v_new, 'attribute_id', v_attribute, 'attribute_code', v_attribute_code, 'source_id', v_source,
                           'text', 'First try', 'columns', jsonb_build_object('golden_value', 'First try')),
        jsonb_build_object('op', 'put_value', 'record_id', v_new, 'attribute_id', v_attribute, 'attribute_code', v_attribute_code, 'source_id', v_source,
                           'text', 'Fresh', 'columns', jsonb_build_object('golden_value', 'Fresh')),
        jsonb_build_object('op', 'put_value', 'record_id', v_e1, 'attribute_id', v_attribute, 'attribute_code', v_attribute_code, 'source_id', v_source,
                           'text', 'Changed', 'columns', jsonb_build_object('golden_value', 'Changed'),
                           'seen_source_id', v_source, 'seen_valid_from', '2026-01-01', 'seen_text', 'Old'),
        jsonb_build_object('op', 'put_link', 'relationship_code', lower(v_rel), 'parent_id', v_parent, 'child_id', v_child, 'is_primary', TRUE)
    ));
    RESET ROLE;
    IF v_draft -> 'batch' ->> 'title' <> 'Onboard BE'
       OR jsonb_array_length(v_draft -> 'records') <> 3
       OR jsonb_array_length(v_draft -> 'values') <> 2
       OR jsonb_array_length(v_draft -> 'links') <> 1 THEN
        RAISE EXCEPTION 'the draft does not hold what was put in it: %', v_draft;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_draft -> 'records') r WHERE (r ->> 'id')::UUID = v_new AND r ->> 'action' = 'CREATE' AND r ->> 'domain_code' = v_domain AND r ->> 'entity_name' = 'New one') THEN
        RAISE EXCEPTION 'the new record is not kept by its id, upper-cased type and trimmed name';
    END IF;
    IF (SELECT v ->> 'text' FROM jsonb_array_elements(v_draft -> 'values') v WHERE (v ->> 'record_id')::UUID = v_new) <> 'Fresh' THEN
        RAISE EXCEPTION 'a second value for the same attribute did not replace the first';
    END IF;
    IF (SELECT v ->> 'action' FROM jsonb_array_elements(v_draft -> 'values') v WHERE (v ->> 'record_id')::UUID = v_new) <> 'INSERT'
       OR (SELECT v ->> 'action' FROM jsonb_array_elements(v_draft -> 'values') v WHERE (v ->> 'record_id')::UUID = v_e1) <> 'UPDATE'
       OR (SELECT (v ->> 'valid_from')::DATE FROM jsonb_array_elements(v_draft -> 'values') v WHERE (v ->> 'record_id')::UUID = v_e1) <> '2026-06-30' THEN
        RAISE EXCEPTION 'values are not new for a new record and changes for a live one, from the draft''s date';
    END IF;
    IF (v_draft -> 'links' -> 0 ->> 'relationship_code') <> v_rel OR NOT (v_draft -> 'links' -> 0 ->> 'is_primary')::BOOLEAN THEN
        RAISE EXCEPTION 'the link is not kept as given: %', v_draft -> 'links';
    END IF;

    -- A list of changes is all or none: a bad link after a good record leaves neither.
    v_spare := gen_random_uuid();
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_edit(v_batch, jsonb_build_array(
            jsonb_build_object('op', 'put_record', 'id', v_spare, 'action', 'CREATE', 'domain_code', v_domain, 'entity_code', 'BE-SPARE', 'entity_name', 'Spare'),
            jsonb_build_object('op', 'put_link', 'relationship_code', v_rel, 'parent_id', gen_random_uuid(), 'child_id', gen_random_uuid())
        ));
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'a link with neither end in the draft was taken'; END IF;
    IF jsonb_array_length(entity_instances.bundle_draft(v_batch) -> 'records') <> 3 THEN RAISE EXCEPTION 'part of a refused list of changes was kept'; END IF;

    -- A record in the draft keeps whether it is new.
    v_failed := FALSE;
    BEGIN
        PERFORM public.bundle_edit(v_batch, jsonb_build_array(
            jsonb_build_object('op', 'put_record', 'id', v_new, 'action', 'MATCH', 'domain_code', v_domain, 'entity_code', 'BE-NEW', 'entity_name', 'New one')));
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a new record was turned into a live one'; END IF;

    -- Only who may use the draft changes it.
    FOREACH v_spare IN ARRAY ARRAY[v_bob, v_eve] LOOP
        PERFORM pg_temp.act_as(v_spare);
        v_failed := FALSE;
        BEGIN
            SET LOCAL ROLE authenticated;
            PERFORM public.bundle_edit(v_batch, '[{"op": "title", "title": "Mine now"}]');
        EXCEPTION WHEN no_data_found THEN v_failed := TRUE;
        END;
        RESET ROLE;
        IF NOT v_failed THEN RAISE EXCEPTION 'someone who may not use the draft changed it'; END IF;
    END LOOP;

    -- The author lists it; Bob does not.
    PERFORM pg_temp.act_as(v_ada);
    SET LOCAL ROLE authenticated;
    v_result := public.bundle_list();
    RESET ROLE;
    IF jsonb_array_length(v_result) <> 1 OR (v_result -> 0 ->> 'records')::INT <> 3 OR (v_result -> 0 ->> 'new_records')::INT <> 1 OR (v_result -> 0 ->> 'values')::INT <> 2 THEN
        RAISE EXCEPTION 'the author''s list is %', v_result;
    END IF;
    PERFORM pg_temp.act_as(v_bob);
    SET LOCAL ROLE authenticated;
    IF jsonb_array_length(public.bundle_list(TRUE)) <> 0 THEN RAISE EXCEPTION 'Bob lists Ada''s draft'; END IF;
    RESET ROLE;

    -- ---------------------------------------------------------------
    -- The draft built by edits promotes, as Ada, under row security.
    -- ---------------------------------------------------------------
    PERFORM pg_temp.act_as(v_ada);
    SET LOCAL ROLE authenticated;
    v_result := public.bundle_promote(v_batch);
    RESET ROLE;
    IF v_result IS DISTINCT FROM '{"recordsCreated": 1, "linksAdded": 1, "valuesWritten": 2, "valuesEnded": 0}'::jsonb THEN
        RAISE EXCEPTION 'promote answered %', v_result;
    END IF;
    PERFORM pg_temp.act_as_backend();
    IF NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE id = v_new AND entity_code = 'BE-NEW' AND entity_name = 'New one') THEN
        RAISE EXCEPTION 'the new record was not created';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM entity_instances.entity_relationships WHERE load_batch_id = v_batch AND parent_entity_id = v_parent AND child_entity_id = v_child AND is_primary) THEN
        RAISE EXCEPTION 'the link was not written as primary';
    END IF;
    PERFORM pg_temp.act_as(v_ada);
    v_failed := FALSE;
    BEGIN PERFORM public.bundle_edit(v_batch, '[{"op": "title", "title": "Too late"}]');
    EXCEPTION WHEN object_not_in_prerequisite_state THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a promoted draft was changed'; END IF;

    -- ---------------------------------------------------------------
    -- A second draft: taking a record out takes its values and links; discarding closes it and its scope.
    -- ---------------------------------------------------------------
    SET LOCAL ROLE authenticated;
    v_batch := public.bundle_start(v_client, 'To drop', '2026-07-31');
    v_spare := gen_random_uuid();
    v_draft := public.bundle_edit(v_batch, jsonb_build_array(
        jsonb_build_object('op', 'put_record', 'id', v_spare, 'action', 'CREATE', 'domain_code', v_domain, 'entity_code', 'BE-DROP', 'entity_name', 'Dropped'),
        jsonb_build_object('op', 'put_record', 'id', v_live, 'action', 'MATCH', 'domain_code', v_other_domain, 'entity_code', 'BE-LIVE', 'entity_name', 'Live record'),
        jsonb_build_object('op', 'put_value', 'record_id', v_spare, 'attribute_id', v_attribute, 'attribute_code', v_attribute_code, 'source_id', v_source,
                           'text', 'x', 'columns', jsonb_build_object('golden_value', 'x')),
        jsonb_build_object('op', 'put_link', 'relationship_code', v_rel,
                           'parent_id', CASE WHEN v_rel_up THEN v_spare ELSE v_live END, 'child_id', CASE WHEN v_rel_up THEN v_live ELSE v_spare END)
    ));
    IF (v_draft -> 'links' -> 0 ->> 'row_id') IS NULL THEN RAISE EXCEPTION 'the second draft has no link'; END IF;
    v_draft := public.bundle_edit(v_batch, jsonb_build_array(
        jsonb_build_object('op', 'remove_link', 'relationship_code', v_rel,
                           'parent_id', CASE WHEN v_rel_up THEN v_spare ELSE v_live END, 'child_id', CASE WHEN v_rel_up THEN v_live ELSE v_spare END),
        jsonb_build_object('op', 'remove_value', 'record_id', v_spare, 'attribute_id', v_attribute)));
    IF jsonb_array_length(v_draft -> 'links') <> 0 OR jsonb_array_length(v_draft -> 'values') <> 0 THEN RAISE EXCEPTION 'a link or value was not removed: %', v_draft; END IF;
    v_draft := public.bundle_edit(v_batch, jsonb_build_array(
        jsonb_build_object('op', 'put_value', 'record_id', v_spare, 'attribute_id', v_attribute, 'attribute_code', v_attribute_code, 'source_id', v_source,
                           'text', 'y', 'columns', jsonb_build_object('golden_value', 'y')),
        jsonb_build_object('op', 'put_link', 'relationship_code', v_rel,
                           'parent_id', CASE WHEN v_rel_up THEN v_spare ELSE v_live END, 'child_id', CASE WHEN v_rel_up THEN v_live ELSE v_spare END),
        jsonb_build_object('op', 'remove_record', 'id', v_spare)));
    IF jsonb_array_length(v_draft -> 'records') <> 1 OR jsonb_array_length(v_draft -> 'links') <> 0 OR jsonb_array_length(v_draft -> 'values') <> 0 THEN
        RAISE EXCEPTION 'taking a record out left its values or links: %', v_draft;
    END IF;
    PERFORM public.bundle_discard(v_batch);
    RESET ROLE;
    PERFORM pg_temp.act_as_backend();
    IF (SELECT status FROM entity_instances.load_batches WHERE id = v_batch) <> 'DISCARDED'
       OR (SELECT s.status FROM entity_instances.provisional_scopes s JOIN entity_instances.load_batches b ON b.scope_id = s.id WHERE b.id = v_batch) <> 'DISCARDED' THEN
        RAISE EXCEPTION 'discard did not close the draft and its scope';
    END IF;
    PERFORM pg_temp.act_as(v_ada);
    SET LOCAL ROLE authenticated;
    IF jsonb_array_length(public.bundle_list()) <> 0 OR jsonb_array_length(public.bundle_list(TRUE)) <> 2 THEN
        RAISE EXCEPTION 'the list shows closed drafts as open, or leaves them out of all: % / %', public.bundle_list(), public.bundle_list(TRUE);
    END IF;
    RESET ROLE;

    RAISE NOTICE 'Record bundle edits: every check passed';
END;
$$;
ROLLBACK;
