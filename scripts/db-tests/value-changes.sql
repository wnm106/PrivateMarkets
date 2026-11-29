-- See value-changes.ts. Every check runs inside a transaction that is rolled back.
-- golden_master.apply_value_changes writes a load's value changes in order: touches in
-- one statement, as receipts, supersedes through supersede_value, a ref building on an
-- earlier change. golden_master.received_at reads a row's receipt with it.
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID;
    v_entity UUID;
    v_attribute UUID;
    v_source UUID;
    v_a UUID;
    v_b UUID;
    v_c UUID;
    v_d UUID;
    v_answers JSONB;
    v_count INT;
    v_value TEXT;
    v_to DATE;
    v_received TIMESTAMPTZ;
    v_golden UUID;
    v_golden_open UUID;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id INTO v_attribute FROM metadata_register.attribute_register
    WHERE client_id IS NULL AND data_type IN ('STRING', 'TEXT') ORDER BY attribute_code LIMIT 1;
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('VALUE_CHANGES_TEST', 'Value changes test') RETURNING id INTO v_client;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, (SELECT domain_code FROM metadata_register.attribute_register WHERE id = v_attribute), 'VC-1', 'Value changes record')
    RETURNING id INTO v_entity;

    -- Four current values of one record, as a first load left them.
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'one', DATE '2026-01-01', DATE '2026-03-31', 50, TIMESTAMPTZ '2026-01-01Z') RETURNING id INTO v_a;
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'two', DATE '2026-04-01', DATE '2026-06-30', 50, TIMESTAMPTZ '2026-01-01Z') RETURNING id INTO v_b;
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'three', DATE '2026-07-01', DATE '2026-09-30', 50, TIMESTAMPTZ '2026-01-01Z') RETURNING id INTO v_c;
    INSERT INTO golden_master.entity_attribute_values (entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value, valid_from, valid_to, precedence_rank, last_received_at)
    VALUES (v_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = v_entity), v_attribute, v_source, v_source, 'four', DATE '2026-10-01', DATE '9999-12-31', 50, TIMESTAMPTZ '2026-01-01Z') RETURNING id INTO v_d;
    SELECT golden_source_id INTO v_golden FROM golden_master.entity_attribute_values WHERE id = v_a;
    -- The open value has a golden source; a touch must not move it.
    SELECT golden_source_id INTO v_golden_open FROM golden_master.entity_attribute_values WHERE id = v_d;
    IF v_golden_open IS NULL THEN RAISE EXCEPTION 'the open value should have a golden source to keep'; END IF;

    -- 1. A touch is a receipt: the value row is not written, and received_at reads the receipt.
    v_answers := golden_master.apply_value_changes(jsonb_build_array(
        jsonb_build_object('op', 'touch', 'id', v_a, 'at', '2026-11-24T01:00:00Z'),
        jsonb_build_object('op', 'touch', 'id', v_b, 'at', '2026-11-24T01:00:00Z')
    ));
    IF v_answers <> jsonb_build_array(jsonb_build_object('id', v_a), jsonb_build_object('id', v_b)) THEN
        RAISE EXCEPTION 'touch answers are wrong: %', v_answers;
    END IF;
    SELECT count(*) INTO v_count FROM golden_master.value_receipts
    WHERE value_id IN (v_a, v_b) AND received_at = TIMESTAMPTZ '2026-11-24T01:00:00Z';
    IF v_count <> 2 THEN RAISE EXCEPTION 'touches left no receipt: % of 2', v_count; END IF;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values
    WHERE id IN (v_a, v_b) AND last_received_at = TIMESTAMPTZ '2026-01-01Z' AND system_to = v_open AND golden_source_id IS NOT DISTINCT FROM v_golden
      AND golden_master.received_at(id, last_received_at) = TIMESTAMPTZ '2026-11-24T01:00:00Z';
    IF v_count <> 2 THEN RAISE EXCEPTION 'a touch rewrote its value row, or received_at does not read the receipt: % of 2', v_count; END IF;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity;
    IF v_count <> 4 THEN RAISE EXCEPTION 'a touch wrote a row: % rows', v_count; END IF;
    -- An earlier receipt never moves a later one back.
    PERFORM golden_master.apply_value_changes(jsonb_build_array(jsonb_build_object('op', 'touch', 'id', v_a, 'at', '2026-11-20T00:00:00Z')));
    IF golden_master.received_at(v_a, NULL) <> TIMESTAMPTZ '2026-11-24T01:00:00Z' THEN RAISE EXCEPTION 'an earlier receipt moved the received date back'; END IF;
    RAISE NOTICE 'ok: a touch is a receipt, writes no value row, keeps the golden source, and never moves the date back';

    -- 2. A supersede, a period close on the row it wrote (ref 0), and a touch of that row (ref 1).
    v_answers := golden_master.apply_value_changes(jsonb_build_array(
        jsonb_build_object('op', 'supersede', 'id', v_c, 'patch', jsonb_build_object('golden_value', 'three, corrected')),
        jsonb_build_object('op', 'supersede', 'ref', 0, 'patch', jsonb_build_object('valid_to', '2026-08-31')),
        jsonb_build_object('op', 'touch', 'ref', 1, 'at', '2026-11-24T02:00:00Z')
    ));
    IF v_answers -> 0 ->> 'id' IS NULL OR v_answers -> 1 ->> 'id' IS NULL OR v_answers -> 2 ->> 'id' <> v_answers -> 1 ->> 'id' THEN
        RAISE EXCEPTION 'chain answers are wrong: %', v_answers;
    END IF;
    SELECT golden_value, valid_to, golden_master.received_at(id, last_received_at) INTO v_value, v_to, v_received
    FROM golden_master.entity_attribute_values WHERE id = (v_answers -> 1 ->> 'id')::UUID AND system_to = v_open;
    IF v_value IS DISTINCT FROM 'three, corrected' OR v_to IS DISTINCT FROM DATE '2026-08-31' OR v_received IS DISTINCT FROM TIMESTAMPTZ '2026-11-24T02:00:00Z' THEN
        RAISE EXCEPTION 'the chain ended wrong: % % %', v_value, v_to, v_received;
    END IF;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values
    WHERE id IN (v_c, (v_answers -> 0 ->> 'id')::UUID) AND system_to <> v_open;
    IF v_count <> 2 THEN RAISE EXCEPTION 'the replaced rows are not kept as past knowledge: % of 2', v_count; END IF;
    RAISE NOTICE 'ok: a change builds on the row an earlier change in the same call wrote, and history is kept';

    -- 3. Each failure is reported against its change; the rest still apply.
    v_answers := golden_master.apply_value_changes(jsonb_build_array(
        jsonb_build_object('op', 'explode', 'id', v_d),
        jsonb_build_object('op', 'touch', 'ref', 0),
        jsonb_build_object('op', 'touch', 'id', NULL),
        jsonb_build_object('op', 'touch', 'ref', 9),
        jsonb_build_object('op', 'touch', 'id', v_d, 'at', '2026-11-24T03:00:00Z')
    ));
    IF NOT (v_answers -> 0 ? 'error' AND v_answers -> 1 ? 'error' AND v_answers -> 2 ? 'error' AND v_answers -> 3 ? 'error')
       OR v_answers -> 4 ->> 'id' <> v_d::TEXT THEN
        RAISE EXCEPTION 'failures were not reported one by one: %', v_answers;
    END IF;
    IF golden_master.received_at(v_d, NULL) IS DISTINCT FROM TIMESTAMPTZ '2026-11-24T03:00:00Z' THEN
        RAISE EXCEPTION 'the good change beside the failures did not apply';
    END IF;
    IF (SELECT golden_source_id FROM golden_master.entity_attribute_values WHERE id = v_d) IS DISTINCT FROM v_golden_open THEN
        RAISE EXCEPTION 'a touch moved the golden source of the open value';
    END IF;
    RAISE NOTICE 'ok: an unknown change, a ref to a failed or later change, and a missing row each fail alone';

    -- 4. A touch the bulk statement cannot read sends every touch through one by one.
    v_answers := golden_master.apply_value_changes(jsonb_build_array(
        jsonb_build_object('op', 'touch', 'id', v_a, 'at', '2026-11-24T04:00:00Z'),
        jsonb_build_object('op', 'touch', 'id', 'not-a-uuid'),
        jsonb_build_object('op', 'touch', 'id', v_b, 'at', '2026-11-24T04:00:00Z')
    ));
    IF v_answers -> 0 ->> 'id' <> v_a::TEXT OR NOT v_answers -> 1 ? 'error' OR v_answers -> 2 ->> 'id' <> v_b::TEXT THEN
        RAISE EXCEPTION 'the fallback answers are wrong: %', v_answers;
    END IF;
    SELECT count(*) INTO v_count FROM golden_master.value_receipts
    WHERE value_id IN (v_a, v_b) AND received_at = TIMESTAMPTZ '2026-11-24T04:00:00Z';
    IF v_count <> 2 THEN RAISE EXCEPTION 'the touches beside a bad one did not apply: % of 2', v_count; END IF;
    RAISE NOTICE 'ok: one unreadable touch fails alone and the others still apply';

    -- 5. A value replaced after a receipt keeps the receipt's date on its replacement.
    v_answers := golden_master.apply_value_changes(jsonb_build_array(
        jsonb_build_object('op', 'supersede', 'id', v_d, 'patch', jsonb_build_object('golden_value', 'four, corrected'))
    ));
    SELECT last_received_at INTO v_received FROM golden_master.entity_attribute_values WHERE id = (v_answers -> 0 ->> 'id')::UUID;
    IF v_received IS DISTINCT FROM TIMESTAMPTZ '2026-11-24T03:00:00Z' THEN
        RAISE EXCEPTION 'the replacement lost the receipt: %', v_received;
    END IF;
    RAISE NOTICE 'ok: supersede_value carries the receipt onto the replacement row';

    IF golden_master.apply_value_changes('[]'::jsonb) <> '[]'::jsonb THEN RAISE EXCEPTION 'an empty list should answer []'; END IF;
END $$;
ROLLBACK;
