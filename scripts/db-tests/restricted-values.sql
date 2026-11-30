-- See restricted-values.ts. Every check runs inside a transaction that is rolled back.
-- An attribute with restricted_permission is read and written only by people who
-- hold that permission in the record's client, never by the assistant, and the
-- definer readers mask it (20261130120000_restricted_attributes.sql).
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_steward UUID := gen_random_uuid();
    v_officer UUID := gen_random_uuid();
    v_domain TEXT;
    v_plain UUID;
    v_restricted UUID := gen_random_uuid();
    v_code TEXT := 'RESTRICTED_VALUES_TEST_ID';
    v_source UUID;
    v_entity UUID;
    v_count INT;
    v_hint TEXT;
    v_json JSONB;
    v_failed BOOLEAN;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id, domain_code INTO v_plain, v_domain FROM metadata_register.attribute_register
    WHERE client_id IS NULL AND data_type IN ('STRING', 'TEXT') AND restricted_permission IS NULL
      AND domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY attribute_code LIMIT 1;

    -- Set up as the backend: a client, a steward, a compliance officer, one record
    -- with a plain value and a restricted one.
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'RESTRICTED_VALUES_TEST', 'Restricted values test');
    INSERT INTO auth.users (id, email) VALUES (v_steward, 'restricted-steward@example.test'), (v_officer, 'restricted-officer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_steward, 'Restricted steward', TRUE), (v_officer, 'Restricted officer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_steward, TRUE), (v_client, v_officer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, u.id, ro.id
    FROM (VALUES (v_steward, 'DATA_STEWARD'), (v_officer, 'DATA_STEWARD'), (v_officer, 'COMPLIANCE')) AS u(id, role_code)
    JOIN tenancy.roles ro ON ro.role_code = u.role_code AND ro.client_id IS NULL;

    INSERT INTO metadata_register.attribute_register (id, attribute_code, attribute_name, data_type, domain_code, restricted_permission)
    VALUES (v_restricted, v_code, 'Restricted test ID', 'STRING', v_domain, 'kyc.pii.read');
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'RV-1', 'Restricted values record') RETURNING id INTO v_entity;
    PERFORM golden_master.write_value(v_entity, v_plain, v_source, DATE '2026-01-01', jsonb_build_object('golden_value', 'plain'));
    PERFORM golden_master.write_value(v_entity, v_restricted, v_source, DATE '2026-01-01', jsonb_build_object('golden_value', 'P1234567894471'));

    -- The steward, signed in.
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);

    v_failed := FALSE;
    BEGIN
        UPDATE metadata_register.attribute_register SET restricted_permission = NULL WHERE id = v_restricted;
    EXCEPTION WHEN insufficient_privilege THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a steward lifted an attribute''s restriction'; END IF;
    RAISE NOTICE 'ok: a steward cannot lift a restriction';

    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND attribute_id = v_plain;
    IF v_count = 0 THEN RAISE EXCEPTION 'the steward cannot read the plain value, so the test is not signed in properly'; END IF;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND attribute_id = v_restricted;
    IF v_count <> 0 THEN RAISE EXCEPTION 'the steward read % restricted value row(s)', v_count; END IF;
    SELECT count(*) INTO v_count FROM golden_master.winning_attribute_values(ARRAY[v_entity], ARRAY[v_restricted], DATE '2026-06-30', clock_timestamp(), TRUE);
    IF v_count <> 0 THEN RAISE EXCEPTION 'the winning-value reader gave the steward a restricted value'; END IF;
    RAISE NOTICE 'ok: a person without the permission does not read the value, directly or through the shared reader';

    SELECT hint INTO v_hint FROM public.restricted_values(ARRAY[v_entity], DATE '2026-06-30', NULL) WHERE attribute_code = v_code;
    IF v_hint IS DISTINCT FROM '4471' THEN RAISE EXCEPTION 'restricted_values gave the steward hint %, not 4471', v_hint; END IF;
    IF EXISTS (SELECT 1 FROM public.restricted_attributes() WHERE attribute_code = v_code AND readable) THEN
        RAISE EXCEPTION 'restricted_attributes says the steward may read the attribute';
    END IF;
    RAISE NOTICE 'ok: the steward is told the value is on file, ending 4471';

    v_failed := FALSE;
    BEGIN
        PERFORM golden_master.write_value(v_entity, v_restricted, v_source, DATE '2026-07-01', jsonb_build_object('golden_value', 'P0000000000000'));
    EXCEPTION WHEN insufficient_privilege THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the steward wrote a restricted value'; END IF;
    RAISE NOTICE 'ok: a person without the permission cannot write the value';

    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json -> 'candidates' -> 0 ->> 'value' IS DISTINCT FROM '[restricted]' THEN
        RAISE EXCEPTION 'the sources explanation showed the steward %', v_json -> 'candidates' -> 0 ->> 'value';
    END IF;
    v_json := golden_master.mask_restricted(jsonb_build_object('rows', jsonb_build_array(
        jsonb_build_object('attributeCode', v_code, 'value', 'secret', 'entities', jsonb_build_array(jsonb_build_object('currentValue', 'secret'))),
        jsonb_build_object('attributeCode', 'SOMETHING_ELSE', 'value', 'open'),
        jsonb_build_object('values', jsonb_build_object(lower(v_code), 'secret', 'other', 'open'))
    )));
    IF v_json #>> '{rows,0,value}' <> '[restricted]' OR v_json #>> '{rows,0,entities,0,currentValue}' <> '[restricted]'
       OR v_json #>> '{rows,1,value}' <> 'open'
       OR v_json #>> ARRAY['rows', '2', 'values', lower(v_code)] <> '[restricted]' OR v_json #>> '{rows,2,values,other}' <> 'open' THEN
        RAISE EXCEPTION 'mask_restricted gave the steward %', v_json;
    END IF;
    RAISE NOTICE 'ok: definer readers show the steward [restricted] and leave other values';
    EXECUTE 'RESET ROLE';

    -- The compliance officer, signed in, reads it.
    PERFORM set_config('request.jwt.claim.sub', v_officer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_officer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND attribute_id = v_restricted;
    IF v_count = 0 THEN RAISE EXCEPTION 'the compliance officer cannot read the restricted value'; END IF;
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json -> 'candidates' -> 0 ->> 'value' IS DISTINCT FROM 'P1234567894471' THEN
        RAISE EXCEPTION 'the sources explanation showed the officer %', v_json -> 'candidates' -> 0 ->> 'value';
    END IF;
    IF EXISTS (SELECT 1 FROM public.restricted_values(ARRAY[v_entity], DATE '2026-06-30', NULL)) THEN
        RAISE EXCEPTION 'restricted_values listed a value the officer may read';
    END IF;
    PERFORM golden_master.write_value(v_entity, v_restricted, v_source, DATE '2026-07-01', jsonb_build_object('golden_value', 'P9999999999999'));
    RAISE NOTICE 'ok: a person with the permission reads and writes the value';

    -- The same person through the assistant does not.
    PERFORM set_config('request.headers', '{"x-tapestrai-reader":"assistant"}', TRUE);
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND attribute_id = v_restricted;
    IF v_count <> 0 THEN RAISE EXCEPTION 'the assistant read % restricted value row(s) for the officer', v_count; END IF;
    SELECT count(*) INTO v_count FROM golden_master.entity_attribute_values WHERE entity_id = v_entity AND attribute_id = v_plain;
    IF v_count = 0 THEN RAISE EXCEPTION 'the assistant lost the plain value too'; END IF;
    SELECT hint INTO v_hint FROM public.restricted_values(ARRAY[v_entity], DATE '2026-06-30', NULL) WHERE attribute_code = v_code;
    IF v_hint IS NOT NULL THEN RAISE EXCEPTION 'the assistant was given the hint %', v_hint; END IF;
    RAISE NOTICE 'ok: the assistant never reads a restricted value, nor its last four characters';
    PERFORM set_config('request.headers', '', TRUE);
    EXECUTE 'RESET ROLE';

    -- The backend reads everything.
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    IF cardinality(golden_master.hidden_attribute_ids()) <> 0 THEN RAISE EXCEPTION 'the backend has hidden attributes'; END IF;
    RAISE NOTICE 'ok: the backend is not restricted';
END;
$$;
ROLLBACK;
