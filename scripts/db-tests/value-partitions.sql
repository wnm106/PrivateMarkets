-- See value-partitions.ts. Every check runs inside a transaction that is rolled back.
-- golden_master.entity_attribute_values is partitioned by client (20261128110000).
-- A value is stored in its record's client's partition; when a record changes
-- client its rows move, and these checks hold the value triggers to what they
-- did before for ends, closed periods, moves and deletes.
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_domain TEXT;
    v_entity UUID;
    v_attribute UUID;
    v_source UUID;
    v_first UUID;
    v_second UUID;
    v_row RECORD;
    v_count INT;
    v_failed BOOLEAN;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id, domain_code INTO v_attribute, v_domain FROM metadata_register.attribute_register
    WHERE client_id IS NULL AND data_type IN ('STRING', 'TEXT')
      AND domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY attribute_code LIMIT 1;

    -- Client setup makes the partitions.
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES
        (v_client, 'VALUE_PARTITIONS_TEST', 'Value partitions test'),
        (v_other, 'VALUE_PARTITIONS_OTHER', 'Value partitions other');
    SELECT count(*) INTO v_count FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'golden_master.entity_attribute_values'::regclass
      AND c.relname = 'eav_' || replace(v_client::text, '-', '');
    IF v_count <> 1 THEN RAISE EXCEPTION 'a new client has % value partitions, not 1', v_count; END IF;
    RAISE NOTICE 'ok: a new client gets its value partition';

    -- A data steward of the client, signed in.
    INSERT INTO auth.users (id, email) VALUES (v_user, 'value-partitions@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Partition steward', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_user, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, v_user, ro.id FROM tenancy.roles ro WHERE ro.role_code = 'DATA_STEWARD' AND ro.client_id IS NULL;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'VP-1', 'Value partitions record') RETURNING id INTO v_entity;

    PERFORM set_config('request.jwt.claim.sub', v_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);

    -- A signed-in write lands in the client's current partition.
    v_first := golden_master.write_value(v_entity, v_attribute, v_source, DATE '2026-01-01', jsonb_build_object('golden_value', 'one'));
    SELECT tableoid::regclass::text AS part, created_by, system_from INTO v_row FROM golden_master.entity_attribute_values WHERE id = v_first;
    IF v_row.part <> 'golden_master.eav_' || replace(v_client::text, '-', '') THEN
        RAISE EXCEPTION 'a new value is in %, not its client''s partition', v_row.part;
    END IF;
    IF v_row.created_by IS DISTINCT FROM v_user THEN RAISE EXCEPTION 'a signed-in value has created_by %', v_row.created_by; END IF;
    INSERT INTO golden_master.value_receipts (value_id, received_at) VALUES (v_first, TIMESTAMPTZ '2026-11-20Z');
    RAISE NOTICE 'ok: a signed-in value is stored in its client''s partition';

    -- A later value from a later date ends the first one as current knowledge,
    -- with what it recorded intact.
    v_second := golden_master.write_value(v_entity, v_attribute, v_source, DATE '2026-07-01', jsonb_build_object('golden_value', 'two'));
    SELECT tableoid::regclass::text AS part, created_by, system_from, system_to, golden_source_id
      INTO v_row FROM golden_master.entity_attribute_values WHERE id = v_first;
    IF v_row.created_by IS DISTINCT FROM v_user THEN RAISE EXCEPTION 'an ended value lost its created_by'; END IF;
    IF v_row.system_to >= v_open THEN RAISE EXCEPTION 'an ended value is still current knowledge'; END IF;
    IF v_row.system_from > v_row.system_to THEN RAISE EXCEPTION 'an ended value''s system_from was reset to %', v_row.system_from; END IF;
    IF EXISTS (SELECT 1 FROM golden_master.golden_source_history WHERE value_id = v_first AND system_to = v_open) THEN
        RAISE EXCEPTION 'an ended value still has an open golden source stamp';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM golden_master.value_receipts WHERE value_id = v_first) THEN
        RAISE EXCEPTION 'an ended value lost its receipt';
    END IF;
    -- Its earlier part is still known, as a closed period.
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values
    WHERE entity_id = v_entity AND golden_value = 'one' AND system_to = v_open
      AND valid_to = DATE '2026-06-30';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the first value''s kept period was not written (% rows)', v_count; END IF;
    RAISE NOTICE 'ok: ending a value keeps its history, stamp and receipt';

    -- Signed-in reads touch only the caller's clients' partitions. The DO block runs
    -- as the table owner, so row security does not apply here; the policy is checked
    -- by its text (scripts/perf/cases.ts measures the pruning signed in).
    IF NOT EXISTS (
        SELECT 1 FROM pg_policy
        WHERE polrelid = 'golden_master.entity_attribute_values'::regclass AND polcmd = 'r'
          AND pg_get_expr(polqual, polrelid) LIKE '%current_client_low%current_client_high%'
    ) THEN
        RAISE EXCEPTION 'the value read policy does not bound client_id by the caller''s clients';
    END IF;

    -- The backend closes a period in place.
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    UPDATE golden_master.entity_attribute_values SET valid_to = DATE '2026-12-31' WHERE id = v_second;
    IF NOT EXISTS (SELECT 1 FROM golden_master.golden_source_history WHERE value_id = v_second AND system_to = v_open) THEN
        RAISE EXCEPTION 'a closed period lost its open golden source stamp';
    END IF;
    SELECT count(*) INTO v_count FROM golden_master.golden_source_history WHERE value_id = v_second AND system_to = v_open;
    IF v_count <> 1 THEN RAISE EXCEPTION 'a moved value has % open golden source stamps, not 1', v_count; END IF;
    RAISE NOTICE 'ok: closing a period keeps one open stamp';

    -- A record that changes client takes its values to that client's partition.
    UPDATE entity_instances.master_entities SET client_id = v_other WHERE id = v_entity;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values
    WHERE entity_id = v_entity AND tableoid::regclass::text <> 'golden_master.eav_' || replace(v_other::text, '-', '');
    IF v_count <> 0 THEN RAISE EXCEPTION '% values stayed behind when their record changed client', v_count; END IF;
    IF NOT EXISTS (SELECT 1 FROM golden_master.value_receipts WHERE value_id = v_first) THEN
        RAISE EXCEPTION 'a value lost its receipt when its record changed client';
    END IF;
    SELECT count(*) INTO v_count FROM golden_master.golden_source_history WHERE value_id = v_second AND system_to = v_open;
    IF v_count <> 1 THEN RAISE EXCEPTION 'a value that moved client has % open golden source stamps, not 1', v_count; END IF;
    SELECT created_by INTO v_row FROM golden_master.entity_attribute_values WHERE id = v_first;
    IF v_row.created_by IS DISTINCT FROM v_user THEN RAISE EXCEPTION 'a value that moved client lost its created_by'; END IF;
    RAISE NOTICE 'ok: a record''s values follow it to another client, with their stamps, receipts and authors';

    -- Deleting a value deletes its receipts.
    DELETE FROM golden_master.entity_attribute_values WHERE id = v_first;
    IF EXISTS (SELECT 1 FROM golden_master.value_receipts WHERE value_id = v_first) THEN
        RAISE EXCEPTION 'a deleted value''s receipt was left behind';
    END IF;
    RAISE NOTICE 'ok: a deleted value takes its receipts with it';

    -- A value that does not name its client is refused.
    v_failed := FALSE;
    BEGIN
        INSERT INTO golden_master.entity_attribute_values (entity_id, attribute_id, source_id, golden_value, valid_from, precedence_rank)
        VALUES (v_entity, v_attribute, v_source, 'no client', DATE '2026-01-01', 50);
    EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a value with no client_id was stored'; END IF;
    v_failed := FALSE;
    BEGIN
        INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_value, valid_from, precedence_rank)
        VALUES (v_entity, v_client, v_attribute, v_source, 'wrong client', DATE '2026-01-01', 50);
    EXCEPTION WHEN insufficient_privilege THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a value naming another client than its record''s was stored'; END IF;
    RAISE NOTICE 'ok: a value must name its record''s client';
END $$;
ROLLBACK;
