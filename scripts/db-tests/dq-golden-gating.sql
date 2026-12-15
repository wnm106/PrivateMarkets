-- See dq-golden-gating.ts. Every check runs inside a transaction that is rolled back.
-- A data quality rule flagged gates_golden checks each source value as the
-- golden-source waterfall reaches it: a failing value is held, the next source
-- wins, and the hold is logged and closed again as the values change
-- (20261227100000_dq_golden_gating.sql).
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
    v_rule UUID;
    v_hold UUID;
    v_winner TEXT;
    v_tier TEXT;
    v_value TEXT;
    v_json JSONB;
    v_failed BOOLEAN;
    v_count INT;
BEGIN
    -- Two ranked sources and a plain text attribute with no calculation and no
    -- sequence of its own, so the registry rank decides.
    SELECT id, source_code INTO v_first, v_first_code FROM entity_instances.source_registry
    WHERE is_active AND source_code = 'BLOOMBERG';
    SELECT id, source_code INTO v_second, v_second_code FROM entity_instances.source_registry
    WHERE is_active AND source_code = 'INTERNAL';
    SELECT id INTO v_manual FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    SELECT ar.id, ar.attribute_code, ar.domain_code INTO v_attr, v_code, v_domain
    FROM metadata_register.attribute_register ar
    WHERE ar.client_id IS NULL AND ar.data_type IN ('STRING', 'TEXT') AND ar.restricted_permission IS NULL
      AND ar.attribute_code ~ '^[A-Za-z_][A-Za-z0-9_]*$'
      AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(ar.default_precedence_chain) = 'array' THEN ar.default_precedence_chain END), 0) = 0
      AND jsonb_typeof(ar.metadata -> 'defaultPrecedenceChain') IS DISTINCT FROM 'array'
      AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions cd WHERE cd.attribute_id = ar.id)
      AND ar.domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY ar.attribute_code LIMIT 1;
    IF v_first IS NULL OR v_second IS NULL OR v_manual IS NULL OR v_attr IS NULL THEN
        RAISE EXCEPTION 'this database lacks the Bloomberg, Internal or Manual source, or a plain text attribute';
    END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'GATING_TEST', 'Gating test');
    INSERT INTO auth.users (id, email) VALUES (v_steward, 'gate-steward@example.test'), (v_viewer, 'gate-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_steward, 'Gate steward', TRUE), (v_viewer, 'Gate viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_steward, TRUE), (v_client, v_viewer, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, u.id, ro.id
    FROM (VALUES (v_steward, 'DATA_STEWARD'), (v_viewer, 'VIEWER')) AS u(id, role_code)
    JOIN tenancy.roles ro ON ro.role_code = u.role_code AND ro.client_id IS NULL;

    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'GATE-1', 'Gating record') RETURNING id INTO v_entity;
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-01-01', jsonb_build_object('golden_value', 'bad first'));
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-01-01', jsonb_build_object('golden_value', 'good second'));

    -- The client's rule: a value starting "bad" fails. Not gating yet.
    INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression)
    VALUES (v_client, 'GATE_TEST_BAD', 'No bad values', v_domain, v_attr, 'VALIDITY', 'HIGH', v_code || ' ~ ''^bad''')
    RETURNING id INTO v_rule;

    -- 1. An ordinary rule does not gate: the first source wins with its failing value.
    SELECT max(sr.source_code) INTO v_winner
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_first_code OR EXISTS (SELECT 1 FROM data_quality.golden_gate_holds WHERE entity_id = v_entity) THEN
        RAISE EXCEPTION 'ordinary rule: winner %, or a hold was logged', v_winner;
    END IF;
    RAISE NOTICE 'ok: a rule that does not gate leaves the waterfall alone';

    -- 2. A viewer cannot turn gating on.
    PERFORM set_config('request.jwt.claim.sub', v_viewer::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_viewer, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_set_gating(v_rule, TRUE);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer turned gating on'; END IF;
    RAISE NOTICE 'ok: a viewer cannot make a rule gate';

    -- 3. The steward turns gating on: every record is re-decided at once.
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_json := public.dq_rule_set_gating(v_rule, TRUE);
    EXECUTE 'RESET ROLE';

    SELECT max(sr.source_code), max(av.resolution_rule_applied) INTO v_winner, v_tier
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_second_code OR v_tier IS DISTINCT FROM 'DATA_SOURCE_SEQUENCE' THEN
        RAISE EXCEPTION 'gated: winner %, rule %', v_winner, v_tier;
    END IF;
    SELECT h.id INTO v_hold FROM data_quality.golden_gate_holds h
    WHERE h.entity_id = v_entity AND h.closed_at = v_open AND h.source_id = v_first AND h.rule_id = v_rule
      AND h.held_value = 'bad first' AND h.won_source_id = v_second AND h.won_value = 'good second' AND h.status = 'OPEN';
    IF v_hold IS NULL THEN
        RAISE EXCEPTION 'gated: no open hold for the first source: %', (SELECT jsonb_agg(to_jsonb(h)) FROM data_quality.golden_gate_holds h WHERE h.entity_id = v_entity);
    END IF;
    RAISE NOTICE 'ok: the failing first source is held, the second wins, and the hold is logged';

    -- 4. The explanation names the held value and its rule.
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json -> 'held' -> 0 ->> 'source' IS DISTINCT FROM v_first_code OR v_json -> 'held' -> 0 ->> 'ruleCode' IS DISTINCT FROM 'GATE_TEST_BAD'
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'candidates') c WHERE c ->> 'source' = v_first_code AND c ->> 'heldBy' = 'GATE_TEST_BAD') THEN
        RAISE EXCEPTION 'explain: %', v_json;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM golden_master.record_gate_holds(v_entity) WHERE source_code = v_first_code AND rule_code = 'GATE_TEST_BAD') THEN
        RAISE EXCEPTION 'record_gate_holds does not list the hold';
    END IF;
    RAISE NOTICE 'ok: the explanation and the record''s holds name the rule';

    -- 5. The summary and the list, read as the steward.
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_json := public.dq_gate_summary(v_domain, CURRENT_DATE - 7, CURRENT_DATE, NULL, NULL, FALSE);
    IF (v_json ->> 'held')::INT <> 1 OR (v_json ->> 'sources')::INT <> 1
       OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_json -> 'rules') r WHERE r ->> 'ruleCode' = 'GATE_TEST_BAD' AND (r ->> 'held')::INT = 1
                        AND r -> 'wonInstead' -> 0 ->> 'sourceCode' = v_second_code) THEN
        RAISE EXCEPTION 'summary: %', v_json;
    END IF;
    v_json := public.dq_gate_holds(v_rule, v_domain, CURRENT_DATE - 7, CURRENT_DATE, NULL, NULL, FALSE, 50, 0);
    IF (v_json ->> 'total')::INT <> 1 OR v_json -> 'holds' -> 0 ->> 'heldValue' IS DISTINCT FROM 'bad first'
       OR v_json -> 'holds' -> 0 ->> 'wonValue' IS DISTINCT FROM 'good second' THEN
        RAISE EXCEPTION 'holds list: %', v_json;
    END IF;
    -- At a Knowledge date before the hold, nothing was held.
    v_json := public.dq_gate_summary(v_domain, CURRENT_DATE - 7, CURRENT_DATE, now() - INTERVAL '1 day', NULL, FALSE);
    IF (v_json ->> 'held')::INT <> 0 THEN
        RAISE EXCEPTION 'summary before the hold: %', v_json;
    END IF;
    EXECUTE 'RESET ROLE';
    RAISE NOTICE 'ok: the summary counts the hold, names who won instead, and follows the Knowledge date';

    -- 6. The first source corrects its value: it wins again and the hold is cleared.
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-02-01', jsonb_build_object('golden_value', 'fine first'));
    SELECT max(sr.source_code) INTO v_winner
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_first_code OR (SELECT status FROM data_quality.golden_gate_holds WHERE id = v_hold) IS DISTINCT FROM 'CLEARED' THEN
        RAISE EXCEPTION 'corrected: winner %, hold %', v_winner, (SELECT status FROM data_quality.golden_gate_holds WHERE id = v_hold);
    END IF;
    RAISE NOTICE 'ok: a passing value from the first source wins and clears the hold';

    -- 7. A new failing value is held again. Keep golden closes it, and the same value is not held again.
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-03-01', jsonb_build_object('golden_value', 'bad again'));
    SELECT id INTO v_hold FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open AND held_value = 'bad again';
    IF v_hold IS NULL THEN RAISE EXCEPTION 'second failing value was not held'; END IF;
    PERFORM set_config('request.jwt.claim.sub', v_viewer::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_failed := FALSE;
    BEGIN PERFORM public.dq_gate_hold_decide(v_hold, 'KEEP', 'Viewer');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer decided a hold'; END IF;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_failed := FALSE;
    BEGIN PERFORM public.dq_gate_hold_decide(v_hold, 'KEEP', ' ');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'Keep golden was saved with no reason'; END IF;
    v_json := public.dq_gate_hold_decide(v_hold, 'RAISE', 'Asked Bloomberg');
    IF v_json ->> 'status' IS DISTINCT FROM 'RAISED' THEN RAISE EXCEPTION 'raise: %', v_json; END IF;
    v_json := public.dq_gate_hold_decide(v_hold, 'KEEP', 'Internal is right');
    EXECUTE 'RESET ROLE';
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-03-01', jsonb_build_object('golden_value', 'good second'));
    IF EXISTS (SELECT 1 FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open) THEN
        RAISE EXCEPTION 'a kept hold was opened again';
    END IF;
    RAISE NOTICE 'ok: Raise marks the hold, Keep golden closes it, and the same value is not held again';

    -- 8. Every source fails: the field is left blank and both values are held.
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-04-01', jsonb_build_object('golden_value', 'bad second'));
    SELECT count(DISTINCT av.golden_source_id), max(av.resolution_rule_applied) INTO v_count, v_tier
    FROM golden_master.entity_attribute_values av
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_count <> 0 OR v_tier IS DISTINCT FROM 'HELD_AT_GATE' THEN
        RAISE EXCEPTION 'all held: % winners, rule %', v_count, v_tier;
    END IF;
    IF (SELECT count(*) FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open AND won_source_id IS NULL) <> 1 THEN
        RAISE EXCEPTION 'all held: expected the second source''s hold with no winner: %', (SELECT jsonb_agg(to_jsonb(h)) FROM data_quality.golden_gate_holds h WHERE h.entity_id = v_entity AND h.closed_at = v_open);
    END IF;
    RAISE NOTICE 'ok: when every source fails the field is blank and the holds say so';

    -- 9. Accept a held value by saving it as a manual value: the hold closes as ACCEPTED.
    SELECT id INTO v_hold FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open AND held_value = 'bad second';
    PERFORM golden_master.write_value(v_entity, v_attr, v_manual, DATE '2026-04-01', jsonb_build_object('golden_value', 'bad second'));
    IF (SELECT status FROM data_quality.golden_gate_holds WHERE id = v_hold) IS DISTINCT FROM 'ACCEPTED' THEN
        RAISE EXCEPTION 'accepted: hold %', (SELECT to_jsonb(h) FROM data_quality.golden_gate_holds h WHERE id = v_hold);
    END IF;
    UPDATE golden_master.entity_attribute_values SET system_to = clock_timestamp()
    WHERE entity_id = v_entity AND attribute_id = v_attr AND source_id = v_manual AND system_to = v_open;
    RAISE NOTICE 'ok: saving the held value as a manual value closes the hold as accepted';

    -- 10. A pinned source whose value fails is held for review, and the order decides meanwhile.
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-05-01', jsonb_build_object('golden_value', 'fine first'));
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-05-01', jsonb_build_object('golden_value', 'bad pinned'));
    INSERT INTO golden_master.source_pins (client_id, entity_id, attribute_id, source_id, reason)
    VALUES (v_client, v_entity, v_attr, v_second, 'Test pin');
    PERFORM golden_master.resolve_current_preference(v_entity, v_attr);
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_first_code OR (v_json -> 'pin' ->> 'inForce')::BOOLEAN IS NOT FALSE
       OR v_json -> 'pin' ->> 'heldBy' IS DISTINCT FROM 'GATE_TEST_BAD'
       OR NOT EXISTS (SELECT 1 FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open AND pinned AND source_id = v_second) THEN
        RAISE EXCEPTION 'pinned and held: %', v_json;
    END IF;
    RAISE NOTICE 'ok: a pinned source''s failing value is held for review and the order decides';

    -- 11. Turning gating off re-decides: the pin wins again and the holds clear.
    UPDATE data_quality.dq_rules SET gates_golden = FALSE WHERE id = v_rule;
    v_json := golden_master.explain_golden_source(v_entity, v_code);
    IF v_json ->> 'winningSource' IS DISTINCT FROM v_second_code OR v_json ->> 'tier' IS DISTINCT FROM 'PINNED_SOURCE'
       OR EXISTS (SELECT 1 FROM data_quality.golden_gate_holds WHERE entity_id = v_entity AND closed_at = v_open) THEN
        RAISE EXCEPTION 'gating off: %', v_json;
    END IF;
    RAISE NOTICE 'ok: turning gating off re-decides the records and clears their holds';

    -- 12. A gating rule needs an attribute.
    v_failed := FALSE;
    BEGIN
        UPDATE data_quality.dq_rules SET gates_golden = TRUE, attribute_id = NULL WHERE id = v_rule;
    EXCEPTION WHEN check_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a gating rule was saved with no attribute'; END IF;
    RAISE NOTICE 'ok: a gating rule needs an attribute';

    -- 13. A numeric rule on an attribute that is not typed NUMBER (decimal, currency,
    --     percentage, whole number) can gate: turning it on re-decides the records
    --     without running the expression as raw SQL (20270460100000).
    SELECT ar.id, ar.attribute_code, ar.domain_code INTO v_attr, v_code, v_domain
    FROM metadata_register.attribute_register ar
    WHERE ar.client_id IS NULL AND ar.data_type IN ('DECIMAL', 'CURRENCY', 'PERCENTAGE', 'INTEGER') AND ar.restricted_permission IS NULL
      AND ar.attribute_code ~ '^[A-Za-z_][A-Za-z0-9_]*$'
      AND COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(ar.default_precedence_chain) = 'array' THEN ar.default_precedence_chain END), 0) = 0
      AND jsonb_typeof(ar.metadata -> 'defaultPrecedenceChain') IS DISTINCT FROM 'array'
      AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions cd WHERE cd.attribute_id = ar.id)
      AND NOT EXISTS (SELECT 1 FROM data_quality.dq_rules g WHERE g.attribute_id = ar.id AND g.gates_golden AND g.is_active)
      AND ar.domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY ar.attribute_code LIMIT 1;
    IF v_attr IS NULL THEN
        RAISE EXCEPTION 'this database lacks a plain decimal, currency, percentage or whole number attribute';
    END IF;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, v_domain, 'GATE-2', 'Gating number record') RETURNING id INTO v_entity;
    PERFORM golden_master.write_value(v_entity, v_attr, v_first, DATE '2026-01-01', jsonb_build_object('golden_value', '5000'));
    PERFORM golden_master.write_value(v_entity, v_attr, v_second, DATE '2026-01-01', jsonb_build_object('golden_value', '150'));
    INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression)
    VALUES (v_client, 'GATE_TEST_MAX', 'Not above 2000', v_domain, v_attr, 'VALIDITY', 'HIGH', v_code || ' > 2000')
    RETURNING id INTO v_rule;
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v_json := public.dq_rule_set_gating(v_rule, TRUE);
    EXECUTE 'RESET ROLE';
    SELECT max(sr.source_code) INTO v_winner
    FROM golden_master.entity_attribute_values av JOIN entity_instances.source_registry sr ON sr.id = av.golden_source_id
    WHERE av.entity_id = v_entity AND av.attribute_id = v_attr AND av.valid_to = DATE '9999-12-31' AND av.system_to = v_open;
    IF v_winner IS DISTINCT FROM v_second_code
       OR NOT EXISTS (SELECT 1 FROM data_quality.golden_gate_holds h WHERE h.entity_id = v_entity AND h.rule_id = v_rule
                        AND h.closed_at = v_open AND h.source_id = v_first AND h.held_value = '5000') THEN
        RAISE EXCEPTION 'numeric gate: winner %, holds %', v_winner,
            (SELECT jsonb_agg(to_jsonb(h)) FROM data_quality.golden_gate_holds h WHERE h.entity_id = v_entity);
    END IF;
    RAISE NOTICE 'ok: a numeric rule on a decimal attribute gates, and turning it on re-decides its records';
END;
$$;
ROLLBACK;
