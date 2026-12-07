-- Record bundles: a draft of related records promotes whole, as the caller, or not at all, and a
-- promoted bundle reverts exactly. Run by scripts/db-tests/record-bundles.ts, which puts the migration
-- in first when the database does not have it yet. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261214160000_record_bundles.sql and docs/RECORD_BUNDLES.md.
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
-- The text of the value that wins for a record and attribute on a date, as known at a time.
CREATE OR REPLACE FUNCTION pg_temp.winner(p_entity UUID, p_attribute UUID, p_on DATE, p_known TIMESTAMPTZ)
RETURNS TEXT LANGUAGE sql AS $f$
    SELECT w.golden_value || '@' || w.valid_from
    FROM golden_master.winning_attribute_values(ARRAY[p_entity], ARRAY[p_attribute], p_on, p_known) w
    LIMIT 1;
$f$;
DO $$
DECLARE
    v_client UUID;
    v_other_client UUID;
    v_ada UUID := gen_random_uuid();   -- entity.read and entity.write; stages the drafts
    v_bob UUID := gen_random_uuid();   -- entity.read only
    v_eve UUID := gen_random_uuid();   -- another client's admin
    v_writer UUID;
    v_reader UUID;
    v_other_admin UUID;
    v_source UUID;
    v_attribute UUID;
    v_domain TEXT;          -- the attribute's entity type: the new record and the records whose values change
    v_rel TEXT;             -- a relationship from that type to another
    v_rel_up BOOLEAN;       -- true when the new record is the relationship's parent
    v_other_domain TEXT;
    v_live UUID;            -- a live record of the other type, which the new record links to
    v_e1 UUID;              -- a live record whose value draft 1 changes
    v_e2 UUID;              -- a live record whose value someone else changes under draft 2
    v_new UUID := gen_random_uuid();
    v_batch UUID;
    v_scope UUID;
    v_record UUID;
    v_result JSONB;
    v_failed BOOLEAN;
    v_message TEXT;
    v_count INT;
    v_known TIMESTAMPTZ;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    -- A shared, writable, unrestricted text attribute on a shared entity type that has a relationship to another shared type.
    SELECT ar.id, ar.domain_code, rt.relationship_code, rt.parent_domain_code = ar.domain_code,
           CASE WHEN rt.parent_domain_code = ar.domain_code THEN rt.child_domain_code ELSE rt.parent_domain_code END
      INTO v_attribute, v_domain, v_rel, v_rel_up, v_other_domain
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

    INSERT INTO tenancy.clients (client_code, client_name, curated_modules) VALUES ('BUNDLE_TEST', 'Bundle test', FALSE) RETURNING id INTO v_client;
    INSERT INTO tenancy.clients (client_code, client_name, curated_modules) VALUES ('BUNDLE_OTHER', 'Bundle other', FALSE) RETURNING id INTO v_other_client;
    INSERT INTO auth.users (id, email) VALUES (v_ada, 'ada@bundle.test'), (v_bob, 'bob@bundle.test'), (v_eve, 'eve@bundle.test');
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

    -- Live records. Their values were known long ago, so every knowledge time below sees them.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_other_domain, 'BT-LIVE', 'Live record') RETURNING id INTO v_live;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'BT-E1', 'Changed by draft 1') RETURNING id INTO v_e1;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'BT-E2', 'Changed under draft 2') RETURNING id INTO v_e2;
    INSERT INTO golden_master.entity_attribute_values
        (entity_id, client_id, attribute_id, source_id, golden_value, valid_from, valid_to, precedence_rank, system_from)
    VALUES
        (v_e1, v_client, v_attribute, v_source, 'Old', '2026-01-01', '9999-12-31', 90, '2026-01-01'),
        (v_e2, v_client, v_attribute, v_source, 'Old', '2026-01-01', '9999-12-31', 90, '2026-01-01');

    -- A draft is a staged batch of origin BUNDLE under a MANUAL scope.
    CREATE TEMP TABLE drafts (name TEXT PRIMARY KEY, batch_id UUID) ON COMMIT DROP;
    CREATE OR REPLACE FUNCTION pg_temp.new_draft(p_name TEXT, p_client UUID, p_by UUID) RETURNS UUID LANGUAGE plpgsql AS $f$
    DECLARE v_scope UUID; v_batch UUID;
    BEGIN
        INSERT INTO entity_instances.provisional_scopes (client_id, kind, created_by) VALUES (p_client, 'MANUAL', p_by) RETURNING id INTO v_scope;
        INSERT INTO entity_instances.load_batches (client_id, file_name, as_of_date, origin, staged_by, scope_id)
        VALUES (p_client, p_name, '2026-06-30', 'BUNDLE', p_by, v_scope) RETURNING id INTO v_batch;
        INSERT INTO drafts VALUES (p_name, v_batch);
        RETURN v_batch;
    END;
    $f$;

    -- ---------------------------------------------------------------
    -- Draft 1: a new record linked to a live one, a value on it, and a change to a live record's value.
    -- ---------------------------------------------------------------
    v_batch := pg_temp.new_draft('Draft 1', v_client, v_ada);
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, provisional_entity_id)
    VALUES (v_batch, v_domain, 'BT-NEW-1', 'New one', 'CREATE', v_new) RETURNING id INTO v_record;
    INSERT INTO entity_instances.load_batch_values (batch_id, record_id, attribute_id, attribute_code, source_id, valid_from, action, proposed_value, value_columns)
    SELECT v_batch, v_record, v_attribute, attribute_code, v_source, '2026-06-30', 'INSERT', 'Fresh', '{"golden_value": "Fresh"}'
    FROM metadata_register.attribute_register WHERE id = v_attribute;
    INSERT INTO entity_instances.load_batch_links (batch_id, record_id, relationship_code, parent_entity_id, child_entity_id, valid_from)
    VALUES (v_batch, v_record, v_rel, CASE WHEN v_rel_up THEN v_new ELSE v_live END, CASE WHEN v_rel_up THEN v_live ELSE v_new END, '2026-06-30');
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, entity_id)
    VALUES (v_batch, v_other_domain, 'BT-LIVE', 'Live record', 'MATCH', v_live);
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, entity_id)
    VALUES (v_batch, v_domain, 'BT-E1', 'Changed by draft 1', 'MATCH', v_e1) RETURNING id INTO v_record;
    INSERT INTO entity_instances.load_batch_values (batch_id, record_id, attribute_id, attribute_code, source_id, valid_from, action, proposed_value, value_columns, seen_source_id, seen_valid_from, current_value)
    SELECT v_batch, v_record, v_attribute, attribute_code, v_source, '2026-06-30', 'UPDATE', 'Changed', '{"golden_value": "Changed"}', v_source, '2026-01-01', 'Old'
    FROM metadata_register.attribute_register WHERE id = v_attribute;

    -- Nothing is live before it is promoted.
    IF EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE id = v_new) THEN RAISE EXCEPTION 'draft record is live before promote'; END IF;

    -- Only who may use the draft reads it: not a reader who did not stage it, not another client's admin, not anonymous.
    PERFORM pg_temp.act_as(v_ada);
    IF jsonb_array_length(entity_instances.bundle_draft(v_batch) -> 'records') <> 3
       OR jsonb_array_length(entity_instances.bundle_draft(v_batch) -> 'values') <> 2
       OR jsonb_array_length(entity_instances.bundle_draft(v_batch) -> 'links') <> 1 THEN
        RAISE EXCEPTION 'the author does not read the whole draft';
    END IF;
    IF jsonb_array_length(public.bundle_conflicts(v_batch)) <> 0 THEN RAISE EXCEPTION 'a fresh draft reports conflicts'; END IF;
    FOREACH v_record IN ARRAY ARRAY[v_bob, v_eve] LOOP
        PERFORM pg_temp.act_as(v_record);
        v_failed := FALSE;
        BEGIN PERFORM entity_instances.bundle_draft(v_batch); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
        IF NOT v_failed THEN RAISE EXCEPTION 'someone who may not use the draft reads it'; END IF;
    END LOOP;
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    v_failed := FALSE;
    BEGIN PERFORM entity_instances.bundle_draft(v_batch); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an anonymous caller reads the draft'; END IF;

    -- ---------------------------------------------------------------
    -- Draft 2: someone else changes the value after the person saw it. Promote refuses and writes nothing.
    -- ---------------------------------------------------------------
    PERFORM pg_temp.act_as_backend();
    v_batch := pg_temp.new_draft('Draft 2', v_client, v_ada);
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, entity_id)
    VALUES (v_batch, v_domain, 'BT-E2', 'Changed under draft 2', 'MATCH', v_e2) RETURNING id INTO v_record;
    INSERT INTO entity_instances.load_batch_values (batch_id, record_id, attribute_id, attribute_code, source_id, valid_from, action, proposed_value, value_columns, seen_source_id, seen_valid_from, current_value)
    SELECT v_batch, v_record, v_attribute, attribute_code, v_source, '2026-06-30', 'UPDATE', 'Mine', '{"golden_value": "Mine"}', v_source, '2026-01-01', 'Old'
    FROM metadata_register.attribute_register WHERE id = v_attribute;
    PERFORM golden_master.write_value(v_e2, v_attribute, v_source, '2026-01-01', '{"golden_value": "Theirs"}');

    PERFORM pg_temp.act_as(v_ada);
    v_result := public.bundle_conflicts(v_batch);
    IF jsonb_array_length(v_result) <> 1 OR v_result -> 0 -> 'now' ->> 'text' <> 'Theirs' OR v_result -> 0 ->> 'draft' <> 'Mine' THEN
        RAISE EXCEPTION 'the conflict is not reported: %', v_result;
    END IF;
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_promote(v_batch);
    EXCEPTION WHEN serialization_failure THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'a draft with a conflict promoted'; END IF;
    PERFORM pg_temp.act_as_backend();
    IF (SELECT status FROM entity_instances.load_batches WHERE id = v_batch) <> 'STAGED' THEN RAISE EXCEPTION 'a refused promote left the draft %', (SELECT status FROM entity_instances.load_batches WHERE id = v_batch); END IF;
    IF pg_temp.winner(v_e2, v_attribute, '2026-07-01', NOW()) <> 'Theirs@2026-01-01' THEN RAISE EXCEPTION 'a refused promote changed a value'; END IF;

    -- ---------------------------------------------------------------
    -- Draft 3: Bob may read but not write. His draft does not promote, and nothing of it is written.
    -- ---------------------------------------------------------------
    v_batch := pg_temp.new_draft('Draft 3', v_client, v_bob);
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, provisional_entity_id)
    VALUES (v_batch, v_domain, 'BT-BOB', 'Bob''s record', 'CREATE', gen_random_uuid());
    PERFORM pg_temp.act_as(v_bob);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_promote(v_batch);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'a reader promoted a new record'; END IF;
    PERFORM pg_temp.act_as_backend();
    IF EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'BT-BOB') THEN RAISE EXCEPTION 'a refused record was written'; END IF;

    -- ---------------------------------------------------------------
    -- Draft 4: the second new record's code is taken. Neither is written: all of it or none.
    -- ---------------------------------------------------------------
    v_batch := pg_temp.new_draft('Draft 4', v_client, v_ada);
    INSERT INTO entity_instances.load_batch_records (batch_id, domain_code, file_code, entity_name, action, provisional_entity_id) VALUES
        (v_batch, v_domain, 'BT-FIRST', 'First', 'CREATE', gen_random_uuid()),
        (v_batch, v_domain, 'BT-LIVE', 'Clashes with a live code', 'CREATE', gen_random_uuid());
    PERFORM pg_temp.act_as(v_ada);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_promote(v_batch);
    EXCEPTION WHEN unique_violation THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'a draft with a taken code promoted'; END IF;
    PERFORM pg_temp.act_as_backend();
    IF EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code = 'BT-FIRST') THEN RAISE EXCEPTION 'part of a failed draft was written'; END IF;
    IF (SELECT status FROM entity_instances.load_batches WHERE id = v_batch) <> 'STAGED' THEN RAISE EXCEPTION 'a failed promote left the draft not staged'; END IF;

    -- ---------------------------------------------------------------
    -- Draft 1 promotes, as Ada, under row security.
    -- ---------------------------------------------------------------
    SELECT batch_id INTO v_batch FROM drafts WHERE name = 'Draft 1';
    PERFORM pg_temp.act_as(v_ada);
    SET LOCAL ROLE authenticated;
    v_result := public.bundle_promote(v_batch);
    RESET ROLE;
    PERFORM pg_temp.act_as_backend();
    IF v_result IS DISTINCT FROM '{"recordsCreated": 1, "linksAdded": 1, "valuesWritten": 2, "valuesEnded": 0}'::jsonb THEN
        RAISE EXCEPTION 'promote answered %', v_result;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE id = v_new AND entity_code = 'BT-NEW-1' AND client_id = v_client AND load_batch_id = v_batch AND created_by = v_ada) THEN
        RAISE EXCEPTION 'the new record was not created with its draft id, code, client, author and batch';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM entity_instances.entity_relationships WHERE load_batch_id = v_batch AND relationship_code = v_rel
                   AND parent_entity_id = CASE WHEN v_rel_up THEN v_new ELSE v_live END) THEN
        RAISE EXCEPTION 'the link was not written';
    END IF;
    IF pg_temp.winner(v_new, v_attribute, '2026-07-01', NOW()) IS DISTINCT FROM 'Fresh@2026-06-30' THEN RAISE EXCEPTION 'the new record''s value is %', pg_temp.winner(v_new, v_attribute, '2026-07-01', NOW()); END IF;
    IF pg_temp.winner(v_e1, v_attribute, '2026-07-01', NOW()) IS DISTINCT FROM 'Changed@2026-06-30'
       OR pg_temp.winner(v_e1, v_attribute, '2026-03-01', NOW()) IS DISTINCT FROM 'Old@2026-01-01' THEN
        RAISE EXCEPTION 'the live value was not changed from the draft''s date only';
    END IF;
    IF (SELECT count(*) FROM entity_instances.load_batch_journal WHERE batch_id = v_batch AND kind = 'VALUE_SUPERSEDE') <> 1 THEN
        RAISE EXCEPTION 'the replaced live value was not journaled';
    END IF;
    IF (SELECT status FROM entity_instances.load_batches WHERE id = v_batch) <> 'PROMOTED'
       OR (SELECT promoted_by FROM entity_instances.load_batches WHERE id = v_batch) IS DISTINCT FROM v_ada
       OR (SELECT s.status FROM entity_instances.provisional_scopes s JOIN entity_instances.load_batches b ON b.scope_id = s.id WHERE b.id = v_batch) <> 'RESOLVED' THEN
        RAISE EXCEPTION 'the draft and its scope were not closed';
    END IF;

    -- It does not promote twice.
    PERFORM pg_temp.act_as(v_ada);
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM public.bundle_promote(v_batch);
    EXCEPTION WHEN object_not_in_prerequisite_state THEN v_failed := TRUE;
    END;
    RESET ROLE;
    IF NOT v_failed THEN RAISE EXCEPTION 'a promoted draft promoted again'; END IF;

    -- write_value refuses to stamp values for a draft the caller is not promoting.
    v_failed := FALSE;
    BEGIN
        SET LOCAL ROLE authenticated;
        PERFORM set_config('golden_master.write_batch', v_batch::TEXT, TRUE);
        PERFORM golden_master.write_value(v_e1, v_attribute, v_source, '2026-09-30', '{"golden_value": "Sneaky"}');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    RESET ROLE;
    PERFORM set_config('golden_master.write_batch', '', TRUE);
    IF NOT v_failed THEN RAISE EXCEPTION 'write_value stamped a draft nobody is promoting'; END IF;

    -- ---------------------------------------------------------------
    -- Revert puts everything back. Read at a time after the revert: it retires rows at the clock, not the transaction start.
    -- ---------------------------------------------------------------
    PERFORM pg_temp.act_as_backend();
    v_result := public.load_batch_revert(v_batch, v_client, v_ada);
    v_known := clock_timestamp();
    IF (SELECT is_active FROM entity_instances.master_entities WHERE id = v_new) THEN RAISE EXCEPTION 'revert left the new record active: %', v_result; END IF;
    IF EXISTS (SELECT 1 FROM entity_instances.entity_relationships WHERE load_batch_id = v_batch) THEN RAISE EXCEPTION 'revert left the link'; END IF;
    IF pg_temp.winner(v_e1, v_attribute, '2026-07-01', v_known) IS DISTINCT FROM 'Old@2026-01-01'
       OR pg_temp.winner(v_e1, v_attribute, '2026-03-01', v_known) IS DISTINCT FROM 'Old@2026-01-01' THEN
        RAISE EXCEPTION 'revert did not put the live value back whole: % / % (%)',
            pg_temp.winner(v_e1, v_attribute, '2026-07-01', v_known), pg_temp.winner(v_e1, v_attribute, '2026-03-01', v_known), v_result;
    END IF;
    SELECT count(*) INTO v_count
    FROM golden_master.entity_attribute_values
    WHERE entity_id = v_e1 AND attribute_id = v_attribute AND system_from <= v_known AND system_to > v_known;
    IF v_count <> 1 THEN RAISE EXCEPTION 'after revert the live record has % current values, not 1', v_count; END IF;
    IF (v_result ->> 'changesLeft')::INT <> 0 THEN RAISE EXCEPTION 'revert could not put back: %', v_result; END IF;

    RAISE NOTICE 'Record bundles: %', v_result;
END;
$$;
ROLLBACK;
