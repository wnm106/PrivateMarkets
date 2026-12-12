-- See load-absence.ts. Every check runs inside a transaction that is rolled back.
-- Closing a record a complete load left out (docs/LOAD_ABSENCE.md) writes through the
-- same calls the loader makes (absence-store.ts writeAbsences): apply_value_changes to
-- end a value, a new zero row tagged with the batch, revise_relationship to end a link,
-- each journaled. As Of and Known questions keep their answers, and revert takes it back.
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID;
    v_fund UUID;
    v_position UUID;
    v_quantity UUID;
    v_source UUID;
    v_value UUID;
    v_link UUID;
    v_revised UUID;
    v_batch UUID;
    v_answers JSONB;
    v_before TIMESTAMPTZ;
    v_text TEXT;
    v_count INT;
    v_map UUID;
    v_version INT;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id INTO v_quantity FROM metadata_register.attribute_register WHERE attribute_code = 'QUANTITY' AND client_id IS NULL;
    IF v_quantity IS NULL THEN RAISE EXCEPTION 'QUANTITY attribute missing'; END IF;
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('LOAD_ABSENCE_TEST', 'Load absence test') RETURNING id INTO v_client;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'FUND', 'LA-FUND', 'Absence fund') RETURNING id INTO v_fund;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'POSITION', 'LA-POS-SOLD', 'Sold position') RETURNING id INTO v_position;
    -- Known since yesterday. Everything this transaction writes is known from now(), its start.
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, system_from)
    VALUES (v_position, v_fund, 'POSITION_FUND', 'POSITION_FUND', TRUE, DATE '2026-01-01', now() - INTERVAL '1 day') RETURNING id INTO v_link;
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, golden_value_numeric, valid_from, valid_to, precedence_rank, system_from)
    VALUES (v_position, v_client, v_quantity, v_source, v_source, '100', 100, DATE '2026-10-31', DATE '9999-12-31', 50, now() - INTERVAL '1 day') RETURNING id INTO v_value;

    INSERT INTO entity_instances.load_batches (client_id, file_name, map_code, as_of_date, origin, status)
    VALUES (v_client, 'holdings-2026-11-30.csv', 'LA_MAP', DATE '2026-11-30', 'DIRECT', 'PROMOTED') RETURNING id INTO v_batch;
    v_before := now() - INTERVAL '1 second';

    -- The November file leaves the position out: quantity ends the day before and is zero from the As Of.
    v_answers := golden_master.apply_value_changes(jsonb_build_array(jsonb_build_object('op', 'supersede', 'id', v_value, 'patch', jsonb_build_object('valid_to', '2026-11-29'))), v_batch);
    INSERT INTO entity_instances.load_batch_journal (batch_id, kind, target_id, before, after)
    VALUES (v_batch, 'VALUE_SUPERSEDE', v_value, jsonb_build_object('valid_to', '9999-12-31'), jsonb_build_object('valid_to', '2026-11-29', 'replacement_id', v_answers -> 0 ->> 'id'));
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, golden_value_numeric, valid_from, valid_to, precedence_rank, load_batch_id, metadata)
    VALUES (v_position, v_client, v_quantity, v_source, v_source, '0', 0, DATE '2026-11-30', DATE '9999-12-31', 50, v_batch, '{"absent_from_load": true}');
    SELECT id INTO v_revised FROM entity_instances.revise_relationship(v_link, NULL, NULL, DATE '2026-11-29', NULL);
    INSERT INTO entity_instances.load_batch_journal (batch_id, kind, target_id, before, after)
    VALUES (v_batch, 'LINK_REVISE', v_link, jsonb_build_object('id', v_link), jsonb_build_object('id', v_revised, 'valid_to', '2026-11-29'));
    INSERT INTO entity_instances.load_batch_absences (batch_id, client_id, domain_code, entity_id, entity_code, state)
    VALUES (v_batch, v_client, 'POSITION', v_position, 'LA-POS-SOLD', 'APPLIED');

    -- 1. As Of: held 100 in mid November, zero at the month end.
    SELECT string_agg(golden_value || ' ' || valid_from || '..' || valid_to, '; ' ORDER BY valid_from) INTO v_text
    FROM golden_master.entity_attribute_values WHERE entity_id = v_position AND system_to = v_open;
    IF v_text IS DISTINCT FROM '100 2026-10-31..2026-11-29; 0 2026-11-30..9999-12-31' THEN
        RAISE EXCEPTION 'after closing, the periods are wrong: %', v_text;
    END IF;
    RAISE NOTICE 'ok: the position holds 100 until the day before the As Of and zero from it';

    -- 2. Known: asked as known before the load, the month end still shows 100.
    SELECT golden_value INTO v_text FROM golden_master.entity_attribute_values
    WHERE entity_id = v_position AND attribute_id = v_quantity
      AND system_from <= v_before AND system_to > v_before
      AND valid_from <= DATE '2026-11-30' AND valid_to >= DATE '2026-11-30';
    IF v_text IS DISTINCT FROM '100' THEN RAISE EXCEPTION 'as known before the load, the month end shows %', v_text; END IF;
    SELECT count(*) INTO v_count FROM entity_instances.entity_relationships
    WHERE id = v_link AND system_from <= v_before AND system_to > v_before AND valid_to = DATE '9999-12-31';
    IF v_count <> 1 THEN RAISE EXCEPTION 'as known before the load, the link was not open'; END IF;
    SELECT count(*) INTO v_count FROM entity_instances.entity_relationships
    WHERE child_entity_id = v_fund AND parent_entity_id = v_position AND system_to = v_open AND valid_to = DATE '2026-11-29';
    IF v_count <> 1 THEN RAISE EXCEPTION 'the link was not ended the day before the As Of as current knowledge'; END IF;
    RAISE NOTICE 'ok: as known before the load the position and its link are open; now they end the day before the As Of';

    -- 3. Revert: the zero row retires, the 100 comes back open, and the link is open again as current knowledge.
    PERFORM public.load_batch_revert(v_batch, v_client, NULL);
    SELECT string_agg(golden_value || ' ' || valid_from || '..' || valid_to, '; ' ORDER BY valid_from) INTO v_text
    FROM golden_master.entity_attribute_values WHERE entity_id = v_position AND system_to = v_open;
    IF v_text IS DISTINCT FROM '100 2026-10-31..9999-12-31' THEN
        RAISE EXCEPTION 'after revert, the periods are wrong: %', v_text;
    END IF;
    SELECT count(*) INTO v_count FROM entity_instances.entity_relationships
    WHERE child_entity_id = v_fund AND parent_entity_id = v_position AND system_to = v_open;
    IF v_count <> 1 THEN RAISE EXCEPTION 'after revert, % current links (want 1)', v_count; END IF;
    SELECT count(*) INTO v_count FROM entity_instances.entity_relationships
    WHERE child_entity_id = v_fund AND parent_entity_id = v_position AND system_to = v_open AND valid_to = DATE '9999-12-31';
    IF v_count <> 1 THEN RAISE EXCEPTION 'after revert, the link is not open'; END IF;
    IF (SELECT state FROM entity_instances.load_batch_absences WHERE batch_id = v_batch) <> 'REVERTED' THEN
        RAISE EXCEPTION 'the closure is not marked reverted';
    END IF;
    RAISE NOTICE 'ok: revert puts the value and the link back as current knowledge and marks the closure reverted';

    -- 4. A map's scope is part of its versions.
    INSERT INTO entity_instances.feed_maps (client_id, map_code, map_name, source_id, header_signature, assignment_template, column_mappings)
    VALUES (v_client, 'LA_MAP', 'Holdings', v_source, 'la-sig', '[]', '{}') RETURNING id, version INTO v_map, v_version;
    UPDATE entity_instances.feed_maps SET absence_scope = '{"domains":[{"domainCode":"POSITION","partitionDomain":"FUND"}]}' WHERE id = v_map;
    IF (SELECT version FROM entity_instances.feed_maps WHERE id = v_map) <> v_version + 1 THEN
        RAISE EXCEPTION 'setting the scope did not make a new version';
    END IF;
    IF (SELECT absence_scope -> 'domains' -> 0 ->> 'partitionDomain' FROM entity_instances.feed_map_versions WHERE feed_map_id = v_map AND version = v_version + 1) IS DISTINCT FROM 'FUND' THEN
        RAISE EXCEPTION 'the version does not keep the scope';
    END IF;
    RAISE NOTICE 'ok: a map''s scope is versioned with it';

    -- 5. One policy per type per client, and a client's own beside the shared one.
    INSERT INTO entity_instances.load_absence_policies (client_id, domain_code, zero_attribute_codes) VALUES (NULL, 'LA_TYPE', ARRAY['QUANTITY']);
    INSERT INTO entity_instances.load_absence_policies (client_id, domain_code, zero_attribute_codes) VALUES (v_client, 'LA_TYPE', ARRAY['MARKET_VALUE']);
    BEGIN
        INSERT INTO entity_instances.load_absence_policies (client_id, domain_code) VALUES (NULL, 'LA_TYPE');
        RAISE EXCEPTION 'a second shared policy for one type was allowed';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    RAISE NOTICE 'ok: one policy per type per client';
END;
$$;
ROLLBACK;
