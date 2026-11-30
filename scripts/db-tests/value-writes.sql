-- See value-writes.ts. Every check runs inside a transaction that is rolled back.
-- golden_master.write_value with no value ends a source's value from a date, keeping
-- its earlier part (with its receipt) and any later value. golden_master.write_values
-- applies a list of writes and ends in order, all of them or none.
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID;
    v_entity UUID;
    v_attribute UUID;
    v_source UUID;
    v_first UUID;
    v_answers JSONB;
    v_id UUID;
    v_count INT;
    v_failed BOOLEAN;
    v_periods TEXT;
    v_received TIMESTAMPTZ;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id INTO v_attribute FROM metadata_register.attribute_register
    WHERE client_id IS NULL AND data_type IN ('STRING', 'TEXT') ORDER BY attribute_code LIMIT 1;
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('VALUE_WRITES_TEST', 'Value writes test') RETURNING id INTO v_client;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, (SELECT domain_code FROM metadata_register.attribute_register WHERE id = v_attribute), 'VW-1', 'Value writes record')
    RETURNING id INTO v_entity;

    -- One value from January on, and a later one from next year, received again since it was written.
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'one', DATE '2026-01-01', DATE '2026-12-31', 50, TIMESTAMPTZ '2026-01-01Z') RETURNING id INTO v_first;
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'next year', DATE '2027-01-01', DATE '9999-12-31', 50, TIMESTAMPTZ '2026-01-01Z');
    INSERT INTO golden_master.value_receipts (value_id, received_at) VALUES (v_first, TIMESTAMPTZ '2026-11-20Z');

    -- 1. No value ends the source's value from the date: the earlier part stays, with its receipt, and next year's value is kept.
    v_id := golden_master.write_value(v_entity, v_attribute, v_source, DATE '2026-06-01', NULL);
    IF v_id IS NOT NULL THEN RAISE EXCEPTION 'an end returned a row: %', v_id; END IF;
    SELECT string_agg(golden_value || ' ' || valid_from || '..' || valid_to, '; ' ORDER BY valid_from) INTO v_periods
    FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND system_to = v_open;
    IF v_periods IS DISTINCT FROM 'one 2026-01-01..2026-05-31; next year 2027-01-01..9999-12-31' THEN
        RAISE EXCEPTION 'after the end the current periods are wrong: %', v_periods;
    END IF;
    IF (SELECT system_to FROM golden_master.entity_attribute_values WHERE id = v_first) = v_open THEN
        RAISE EXCEPTION 'the ended row is still current knowledge';
    END IF;
    SELECT last_received_at INTO v_received FROM golden_master.entity_attribute_values
    WHERE entity_id = v_entity AND system_to = v_open AND golden_value = 'one';
    IF v_received IS DISTINCT FROM TIMESTAMPTZ '2026-11-20Z' THEN
        RAISE EXCEPTION 'the kept part lost its receipt: %', v_received;
    END IF;
    RAISE NOTICE 'ok: no value ends the source from the date, keeps the earlier part with its receipt, and keeps a later value';

    -- 2. An end with nothing on the date changes nothing.
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity;
    PERFORM golden_master.write_value(v_entity, v_attribute, v_source, DATE '2026-07-01', NULL);
    IF (SELECT count(*) FROM golden_master.entity_attribute_values WHERE entity_id = v_entity) <> v_count THEN
        RAISE EXCEPTION 'an end with nothing to end wrote a row';
    END IF;
    RAISE NOTICE 'ok: an end with nothing on the date writes nothing';

    -- 3. A list is applied in order: a write, then an end inside it.
    v_answers := golden_master.write_values(jsonb_build_array(
        jsonb_build_object('entity_id', v_entity, 'attribute_id', v_attribute, 'source_id', v_source, 'valid_from', '2026-07-01', 'value', jsonb_build_object('golden_value', 'two', 'precedence_rank', 50)),
        jsonb_build_object('entity_id', v_entity, 'attribute_id', v_attribute, 'source_id', v_source, 'valid_from', '2026-08-01', 'value', NULL)
    ));
    IF jsonb_array_length(v_answers) <> 2 OR v_answers -> 0 = 'null'::jsonb OR v_answers -> 1 <> 'null'::jsonb THEN
        RAISE EXCEPTION 'write_values answers are wrong: %', v_answers;
    END IF;
    SELECT string_agg(golden_value || ' ' || valid_from || '..' || valid_to, '; ' ORDER BY valid_from) INTO v_periods
    FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND system_to = v_open;
    IF v_periods IS DISTINCT FROM 'one 2026-01-01..2026-05-31; two 2026-07-01..2026-07-31; next year 2027-01-01..9999-12-31' THEN
        RAISE EXCEPTION 'after the list the current periods are wrong: %', v_periods;
    END IF;
    RAISE NOTICE 'ok: write_values applies writes and ends in order';

    -- 4. A list is all or nothing: a bad item undoes the writes before it, and the error names it.
    v_failed := FALSE;
    BEGIN
        PERFORM golden_master.write_values(jsonb_build_array(
            jsonb_build_object('entity_id', v_entity, 'attribute_id', v_attribute, 'source_id', v_source, 'valid_from', '2026-10-01', 'value', jsonb_build_object('golden_value', 'three')),
            jsonb_build_object('entity_id', v_entity, 'attribute_id', v_attribute, 'source_id', v_source, 'valid_from', '2026-10-01', 'valid_to', '2026-09-01', 'value', jsonb_build_object('golden_value', 'bad'))
        ));
    EXCEPTION WHEN OTHERS THEN
        v_failed := TRUE;
        IF SQLERRM NOT LIKE 'Value 2 of 2:%' THEN RAISE EXCEPTION 'the error does not name the failed value: %', SQLERRM; END IF;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a list with a bad value was accepted'; END IF;
    IF EXISTS (SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND golden_value = 'three') THEN
        RAISE EXCEPTION 'a failed list kept the writes before the bad value';
    END IF;
    RAISE NOTICE 'ok: write_values is all or nothing and names the value that failed';
END;
$$;
ROLLBACK;
