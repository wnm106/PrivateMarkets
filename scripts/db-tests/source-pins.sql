-- See source-pins.ts. Every check runs inside a transaction that is rolled back.
-- A source pinned for one record's attribute wins after an open manual value,
-- follows that source's new values, falls through while it has none, and is
-- written only by someone who may change the record
-- (20261214120000_pinned_golden_source.sql).
BEGIN;
DO $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_client UUID := gen_random_uuid();
    v_steward UUID := gen_random_uuid();
    v_viewer UUID := gen_random_uuid();
    v_domain TEXT;
    v_attr UUID;
    v_code TEXT;
    v_first UUID;
    v_second UUID;
    v_first_code TEXT;
    v_second_code TEXT;
    v_manual UUID;
    v_entity UUID;
    v_winner TEXT;
    v_tier TEXT;
    v_value TEXT;
    v_split INT;
    v_json JSONB;
    v_failed BOOLEAN;
    v_pinned_at TIMESTAMPTZ;
    v_before_pin TIMESTAMPTZ;
BEGIN
    -- Two ranked sources that send values, and a plain attribute with no calculation
    -- and no sequence of its own, so the registry rank decides without a pin.
    SELECT id, source_code INTO v_first, v_first_code FROM entity_instances.source_registry
    WHERE is_active AND source_code = 'BLOOMBERG';
    SELECT id, source_code INTO v_second, v_second_code FROM entity_instances.source_registry
    WHERE is_active AND source_code = 'INTERNAL';
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    SELECT ar.id, ar.attribute_code, ar.domain_code INTO v_attr, v_code, v_domain
    FROM metadata_register.attribute_register ar
    WHERE ar.client_id IS NULL AND ar.data_type IN ('STRING', 'TEXT') AND ar.restricted_permission IS NULL
      AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(ar.default_precedence_chain) = 'array' THEN ar.default_precedence_chain END), 0) = 0
      AND jsonb_typeof(ar.metadata -> 'defaultPrecedenceChain') IS DISTINCT FROM 'array'
      AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions cd WHERE cd.attribute_id = ar.id)
      AND ar.domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY ar.attribute_code LIMIT 1;
    IF v_first IS NULL OR v_second IS NULL OR v_manual IS NULL OR v_attr IS NULL THEN
        RAISE EXCEPTION 'this database lacks the Bloomberg, Internal or Manual source, or a plain text attribute';
    END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'SOURCE_PINS_TEST', 'Source pins test');
    INSERT INTO auth.users (id, email) VALUES (v_steward, 'pins-steward@example.test'), (v_viewer, 'pins-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_steward, 'Pins steward', TRUE), (v_viewer, 'Pins viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_steward, TRUE), (v_client, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, u.id, ro.id
    FROM (VALUES (v_steward, 'DATA_STEWARD'), (v_viewer, 'VIEWER')) AS u(id, role_code)
    JOIN tenancy.roles ro ON ro.role_code = u.role_code AND ro.client_id IS NULL;

    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'PIN-1', 'Source pins record') RETURNING id INTO v_entity;
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-01-01', jsonb_build_object('golden_value', 'from first'));
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-01-01', jsonb_build_object('golden_value', 'from second'));

    -- 1. Without a pin, the higher-ranked source wins.
    SELECT max(sr.source_code), max(av.resolution_rule_applied) INTO v_winner, v_tier
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_first_code OR v_tier IS DISTINCT FROM 'DATA_SOURCE_SEQUENCE' THEN
        RAISE EXCEPTION 'no pin: winner %, rule %', v_winner, v_tier;
    END IF;
    RAISE NOTICE 'ok: without a pin, % wins by rank', v_first_code;

    -- Sign in.
    PERFORM set_config('request.jwt.claim.sub', v_viewer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';

    -- 2. A viewer, who may read but not change the record, cannot pin.
    v_failed := FALSE;
    BEGIN
        PERFORM golden_master.pin_golden_source(v_entity, v_code, v_second_code, 'Viewer tries');
    EXCEPTION WHEN insufficient_privilege THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer pinned a source'; END IF;
    RAISE NOTICE 'ok: a viewer cannot pin';

    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';

    -- 3. A pin needs a reason, a source that sends values, and a value from it.
    v_failed := FALSE;
    BEGIN PERFORM golden_master.pin_golden_source(v_entity, v_code, v_second_code, '  ');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a pin was saved with no reason'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM golden_master.pin_golden_source(v_entity, v_code, 'MANUAL', 'Manual');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the manual source was pinned'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM golden_master.pin_golden_source(v_entity, v_code, 'WSO', 'No value');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a source with no value was pinned'; END IF;
    RAISE NOTICE 'ok: a pin needs a reason, a source that is not Manual, and a value from it';

    -- 4. The steward pins the lower-ranked source: it wins on every open row.
    v_before_pin := clock_timestamp();
    v_json := golden_master.pin_golden_source(v_entity, v_code, lower(v_second_code), 'Vendor price is stale for this name');
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_second_code OR v_json ->> 'tier' IS DISTINCT FROM 'PINNED_SOURCE'
       OR (v_json -> 'pin' ->> 'inForce')::BOOLEAN IS NOT TRUE OR v_json -> 'pin' ->> 'pinnedBy' IS DISTINCT FROM v_steward::TEXT THEN
        RAISE EXCEPTION 'pin: explanation %', v_json;
    END IF;
    SELECT max(sr.source_code), max(av.resolution_rule_applied), count(DISTINCT av.golden_source_id) INTO v_winner, v_tier, v_split
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_second_code OR v_tier IS DISTINCT FROM 'PINNED_SOURCE' OR v_split <> 1 THEN
        RAISE EXCEPTION 'pinned: winner %, rule %, % winners on open rows', v_winner, v_tier, v_split;
    END IF;
    SELECT system_from INTO v_pinned_at FROM golden_master.source_pins WHERE entity_id = v_entity AND system_to = v_open;
    RAISE NOTICE 'ok: the pinned source wins on every open row';

    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);

    -- 5. A new value from the pinned source is golden as it arrives; one from the other is not.
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-02-01', jsonb_build_object('golden_value', 'first again'));
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-02-01', jsonb_build_object('golden_value', 'second corrected'));
    SELECT av.golden_value, av.resolution_rule_applied INTO v_value, v_tier
    FROM golden_master.entity_attribute_values av
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open
      AND av.source_id = av.golden_source_id;
    IF v_value IS DISTINCT FROM 'second corrected' OR v_tier IS DISTINCT FROM 'PINNED_SOURCE' THEN
        RAISE EXCEPTION 'new values: golden %, rule %', v_value, v_tier;
    END IF;
    RAISE NOTICE 'ok: the pinned source''s corrected value is golden as it arrives';

    -- 6. An open manual value still wins over the pin; closing it gives the pin back.
    PERFORM golden_master.write_value(v_entity, v_attr, v_manual, DATE '2026-02-01', jsonb_build_object('golden_value', 'typed'));
    SELECT max(av.resolution_rule_applied) INTO v_tier
    FROM golden_master.entity_attribute_values av
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_tier IS DISTINCT FROM 'MANUAL_OVERRIDE' THEN RAISE EXCEPTION 'manual over pin: rule %', v_tier; END IF;
    UPDATE golden_master.entity_attribute_values SET system_to = clock_timestamp()
    WHERE entity_id = v_entity AND attribute_id = v_attr AND source_id = v_manual AND system_to = v_open;
    SELECT max(sr.source_code), max(av.resolution_rule_applied) INTO v_winner, v_tier
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_second_code OR v_tier IS DISTINCT FROM 'PINNED_SOURCE' THEN
        RAISE EXCEPTION 'manual closed: winner %, rule %', v_winner, v_tier;
    END IF;
    RAISE NOTICE 'ok: a manual value wins over a pin, and the pin wins again when it is closed';

    -- 7. While the pinned source has no current value the sequence decides, and the pin is not in force.
    UPDATE golden_master.entity_attribute_values SET system_to = clock_timestamp()
    WHERE entity_id = v_entity AND attribute_id = v_attr AND source_id = v_second AND system_to = v_open AND valid_to = DATE '9999-12-31';
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_first_code OR v_json ->> 'tier' IS DISTINCT FROM 'DATA_SOURCE_SEQUENCE'
       OR (v_json -> 'pin' ->> 'inForce')::BOOLEAN IS NOT FALSE THEN
        RAISE EXCEPTION 'pinned source gone: %', v_json;
    END IF;
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-03-01', jsonb_build_object('golden_value', 'second back'));
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_second_code OR v_json ->> 'tier' IS DISTINCT FROM 'PINNED_SOURCE' THEN
        RAISE EXCEPTION 'pinned source back: %', v_json;
    END IF;
    RAISE NOTICE 'ok: with no value from the pinned source the sequence decides, and the pin resumes when it sends one';

    -- 8. Unpinning closes the pin, keeps it on record, and the sequence decides again.
    v_json := golden_master.unpin_golden_source(v_entity, v_code, 'Vendor fixed');
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_first_code OR v_json ->> 'tier' IS DISTINCT FROM 'DATA_SOURCE_SEQUENCE' OR v_json ? 'pin' AND v_json -> 'pin' <> 'null'::jsonb THEN
        RAISE EXCEPTION 'unpin: %', v_json;
    END IF;
    IF (SELECT count(*) FROM golden_master.source_pins WHERE entity_id = v_entity) <> 1
       OR EXISTS (SELECT 1 FROM golden_master.source_pins WHERE entity_id = v_entity AND system_to = v_open) THEN
        RAISE EXCEPTION 'unpin did not close the pin and keep it';
    END IF;
    RAISE NOTICE 'ok: unpinning closes the pin and the sequence decides again';

    -- 9. Pins known at a Knowledge date: one at the pin's time, none before it.
    IF NOT EXISTS (SELECT 1 FROM golden_master.record_source_pins(v_entity, v_pinned_at) WHERE source_code = v_second_code)
       OR EXISTS (SELECT 1 FROM golden_master.record_source_pins(v_entity, v_before_pin))
       OR EXISTS (SELECT 1 FROM golden_master.record_source_pins(v_entity)) THEN
        RAISE EXCEPTION 'record_source_pins does not follow the Knowledge date';
    END IF;
    RAISE NOTICE 'ok: the pins read at a Knowledge date are the ones known then';
END;
$$;
ROLLBACK;
