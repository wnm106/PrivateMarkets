-- Data quality rules a client owns, and shared rules a client switches off.
-- Run by scripts/db-tests/client-dq-rules.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261129220000_client_dq_rules.sql.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_ua UUID := gen_random_uuid();
    v_ub UUID := gen_random_uuid();
    v_role_a UUID;
    v_role_b UUID;
    v_fa UUID := gen_random_uuid();
    v_fb UUID := gen_random_uuid();
    v_shared UUID;
    v_rule_a UUID;
    v_rule_b UUID;
    v_failed BOOLEAN;
    v_ids UUID[];
    v_dash JSONB;
    v_codes TEXT[];
    v_n INTEGER;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CDQ_A', 'Client A'), (v_b, 'CDQ_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES (v_ua, 'ua@example.test'), (v_ub, 'ub@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_ua, 'Ua', TRUE), (v_ub, 'Ub', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_ua, TRUE), (v_b, v_ub, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'CDQ_STEWARD', 'Steward') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'CDQ_STEWARD', 'Steward') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r, p.id FROM unnest(ARRAY[v_role_a, v_role_b]) AS r, tenancy.permissions p WHERE p.permission_code IN ('dq.manage', 'entity.read');
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_ua, v_role_a), (v_b, v_ub, v_role_b);
    INSERT INTO entity_instances.master_entities (id, entity_code, entity_name, domain_code, client_id, is_active)
        VALUES (v_fa, 'CDQ_FUND_A', 'Fund of A', 'FUND', v_a, TRUE), (v_fb, 'CDQ_FUND_B', 'Fund of B', 'FUND', v_b, TRUE);
    INSERT INTO data_quality.dq_rules (rule_code, rule_name, domain_code, rule_type, rule_severity, rule_expression)
        VALUES ('CDQ_SHARED_NAV', 'Shared NAV check', 'FUND', 'COMPLETENESS', 'LOW', 'nav IS NULL') RETURNING id INTO v_shared;

    -- Ua makes a rule for client A.
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_rule_a := (public.dq_rule_save(NULL, 'CLIENT', NULL, 'cdq_own_nav', 'Our NAV check', 'FUND', 'NAV', 'COMPLETENESS', 'HIGH', 'nav IS NULL') ->> 'id')::uuid;
    IF (SELECT client_id FROM data_quality.dq_rules WHERE id = v_rule_a) IS DISTINCT FROM v_a THEN RAISE EXCEPTION 'the rule is not client A''s'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(NULL, 'SHARED', NULL, 'CDQ_TRY_SHARED', 'x', 'FUND', NULL, NULL, NULL, 'nav IS NULL'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client steward made a shared rule'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_SHARED_NAV', 'x', 'FUND', NULL, NULL, NULL, 'nav IS NULL'); EXCEPTION WHEN unique_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client rule took a shared rule''s code'; END IF;
    RAISE NOTICE 'ok: a steward makes rules for their own client only, under codes no shared rule uses';

    -- Ub uses the same code in client B, and cannot touch A's rule.
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    v_rule_b := (public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_OWN_NAV', 'Their NAV check', 'FUND', NULL, 'COMPLETENESS', 'LOW', 'nav IS NULL') ->> 'id')::uuid;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(v_rule_a, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'LOW'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B changed client A''s rule'; END IF;
    SET LOCAL ROLE authenticated;
    SELECT array_agg(id) INTO v_ids FROM data_quality.dq_rules WHERE rule_code = 'CDQ_OWN_NAV';
    RESET ROLE;
    IF v_ids IS DISTINCT FROM ARRAY[v_rule_b] THEN RAISE EXCEPTION 'client B read rules %', v_ids; END IF;
    RAISE NOTICE 'ok: two clients can use one code, and each sees and changes its own rule only';

    -- Which rule checks which records.
    IF NOT data_quality.rule_applies_to_client(v_rule_a, v_a) OR data_quality.rule_applies_to_client(v_rule_a, v_b)
       OR NOT data_quality.rule_applies_to_client(v_shared, v_a) OR NOT data_quality.rule_applies_to_client(v_shared, v_b)
       OR data_quality.rule_applies_to_client(v_rule_a, NULL) OR NOT data_quality.rule_applies_to_client(v_shared, NULL) THEN
        RAISE EXCEPTION 'wrong applicability';
    END IF;
    SELECT array_agg(s.entity_id ORDER BY s.entity_id) INTO v_ids FROM data_quality.scan_rule(v_rule_a, NULL, TRUE) AS s WHERE s.failed AND s.entity_id IN (v_fa, v_fb);
    IF v_ids IS DISTINCT FROM ARRAY[v_fa] THEN RAISE EXCEPTION 'client A''s rule scanned %', v_ids; END IF;
    IF (SELECT passed FROM data_quality.evaluate_dq_rule(v_rule_a, v_fb)) IS NOT TRUE THEN RAISE EXCEPTION 'client A''s rule failed client B''s record'; END IF;
    IF (SELECT passed FROM data_quality.evaluate_dq_rule(v_rule_a, v_fa)) IS NOT FALSE THEN RAISE EXCEPTION 'client A''s rule passed its own record'; END IF;
    SELECT count(*) INTO v_n FROM data_quality.entities_failing_rule(v_shared) AS e WHERE e.entity_id IN (v_fa, v_fb);
    IF v_n <> 2 THEN RAISE EXCEPTION 'the shared rule failed % of the two records', v_n; END IF;
    RAISE NOTICE 'ok: a client''s rule checks that client''s records only; a shared rule checks everyone''s';

    -- Client A switches the shared rule off, with a reason.
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_set_for_client(v_shared, FALSE, ''); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'switched off without a reason'; END IF;
    PERFORM public.dq_rule_set_for_client(v_shared, FALSE, 'Our own NAV check replaces it');
    IF data_quality.rule_applies_to_client(v_shared, v_a) OR NOT data_quality.rule_applies_to_client(v_shared, v_b) THEN RAISE EXCEPTION 'the switch did not hold for A only'; END IF;
    SELECT count(*) INTO v_n FROM data_quality.entities_failing_rule(v_shared) AS e WHERE e.entity_id IN (v_fa, v_fb);
    IF v_n <> 1 THEN RAISE EXCEPTION 'the switched-off shared rule still failed % records', v_n; END IF;
    RAISE NOTICE 'ok: a client switches a shared rule off for its own records, and only its own';

    -- The dashboard for client A: its own rule, not B's, not the shared rule it switched off.
    v_dash := public.data_quality_dashboard('FUND', CURRENT_DATE - 1, CURRENT_DATE, NULL, v_fa, ARRAY['quality']);
    SELECT array_agg(q ->> 'ruleCode' ORDER BY q ->> 'ruleCode') INTO v_codes FROM jsonb_array_elements(v_dash -> 'quality') AS q WHERE q ->> 'ruleCode' LIKE 'CDQ_%';
    IF v_codes IS DISTINCT FROM ARRAY['CDQ_OWN_NAV'] THEN RAISE EXCEPTION 'client A''s dashboard listed %', v_codes; END IF;
    IF (SELECT (q ->> 'id') FROM jsonb_array_elements(v_dash -> 'quality') AS q WHERE q ->> 'ruleCode' = 'CDQ_OWN_NAV') IS DISTINCT FROM v_rule_a::text
       AND (SELECT (q ->> 'ruleId') FROM jsonb_array_elements(v_dash -> 'quality') AS q WHERE q ->> 'ruleCode' = 'CDQ_OWN_NAV') IS DISTINCT FROM v_rule_a::text THEN
        RAISE EXCEPTION 'client A''s dashboard showed the wrong CDQ_OWN_NAV';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.dq_rules_for_client('FUND')) AS r WHERE (r ->> 'id')::uuid = v_shared AND (r ->> 'off_for_client')::boolean) THEN
        RAISE EXCEPTION 'the rule list does not show the shared rule as off for A';
    END IF;
    RAISE NOTICE 'ok: the dashboard and the rule list show each client the rules that check its records';

    -- Client B becomes curated with no entity types on: no FUND rule checks its records,
    -- shared or its own, and its screens list none. See 20261201120000_dq_rules_follow_entity_types.sql.
    UPDATE tenancy.clients SET curated_modules = TRUE WHERE id = v_b;
    IF tenancy.client_domain_on(v_b, 'FUND') OR NOT tenancy.client_domain_on(v_a, 'FUND') OR NOT tenancy.client_domain_on(NULL, 'FUND') THEN
        RAISE EXCEPTION 'wrong entity type switch';
    END IF;
    IF data_quality.rule_applies_to_client(v_shared, v_b) OR data_quality.rule_applies_to_client(v_rule_b, v_b)
       OR NOT data_quality.rule_applies_to_client(v_rule_a, v_a) THEN
        RAISE EXCEPTION 'a FUND rule applies to a client with FUND off, or not to one with it on';
    END IF;
    SELECT count(*) INTO v_n FROM data_quality.entities_failing_rule(v_shared) AS e WHERE e.entity_id IN (v_fa, v_fb);
    IF v_n <> 0 THEN RAISE EXCEPTION 'the shared rule failed % records of clients that switched it or its type off', v_n; END IF;
    IF (SELECT passed FROM data_quality.evaluate_dq_rule(v_rule_b, v_fb)) IS NOT TRUE THEN RAISE EXCEPTION 'client B''s rule failed a record of a type that is off'; END IF;
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    IF data_quality.rule_visible_to_caller(v_shared) OR data_quality.rule_visible_to_caller(v_rule_b) THEN
        RAISE EXCEPTION 'client B''s screens list FUND rules';
    END IF;
    SELECT count(*) INTO v_n FROM jsonb_array_elements(public.dq_rules_for_client(NULL)) AS r WHERE r ->> 'domain_code' = 'FUND';
    IF v_n <> 0 THEN RAISE EXCEPTION 'client B''s rule list has % FUND rules', v_n; END IF;

    -- Switching FUND on brings them back.
    INSERT INTO tenancy.client_module_grants (client_id, kind, code) VALUES (v_b, 'domain', 'FUND');
    IF NOT data_quality.rule_applies_to_client(v_shared, v_b) OR NOT data_quality.rule_visible_to_caller(v_rule_b) THEN
        RAISE EXCEPTION 'turning FUND on did not bring its rules back';
    END IF;
    SELECT count(*) INTO v_n FROM jsonb_array_elements(public.dq_rules_for_client(NULL)) AS r WHERE (r ->> 'id')::uuid IN (v_shared, v_rule_b);
    IF v_n <> 2 THEN RAISE EXCEPTION 'client B''s rule list has % of its two FUND rules', v_n; END IF;
    RAISE NOTICE 'ok: a rule checks and lists a client''s records only where its entity type is on for that client';

    -- Which entity type a client's rule may name: a shared type that is on for it, or its own.
    INSERT INTO metadata_register.domain_types (domain_code, domain_name, client_id) VALUES ('CDQ_LEDGER', 'Ledger of A', v_a);
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    IF (public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_LEDGER_CHECK', 'Ledger check', 'cdq_ledger', NULL, NULL, NULL, 'amount IS NULL') ->> 'domain_code') <> 'CDQ_LEDGER' THEN
        RAISE EXCEPTION 'client A''s rule on its own type was not saved under the type''s code';
    END IF;
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_FOREIGN', 'x', 'CDQ_LEDGER', NULL, NULL, NULL, 'amount IS NULL');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := SQLERRM LIKE 'Unknown entity type%'; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B made a rule on client A''s own type'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_OFF_TYPE', 'x', 'SECURITY', NULL, NULL, NULL, 'price IS NULL');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := SQLERRM LIKE '%is off for this client%'; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B made a rule on a shared type it has off'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_save(v_rule_b, NULL, NULL, NULL, NULL, 'SECURITY');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B moved its rule onto a type it has off'; END IF;
    IF (public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_FUND_EXTRA', 'Extra fund check', 'FUND', NULL, NULL, NULL, 'nav IS NULL') ->> 'scope') <> 'CLIENT' THEN
        RAISE EXCEPTION 'client B could not make its own rule on a shared type it has on';
    END IF;
    DELETE FROM tenancy.client_module_grants WHERE client_id = v_b AND kind = 'domain' AND code = 'FUND';
    IF (public.dq_rule_save(v_rule_b, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'HIGH') ->> 'rule_severity') <> 'HIGH' THEN
        RAISE EXCEPTION 'a rule whose type was turned off could not be edited';
    END IF;
    RAISE NOTICE 'ok: a client''s rule names a shared type that is on for it, or its own type; never another client''s';

    -- Make my own copy of a shared rule. See 20261223100000_dq_rule_fork.sql.
    INSERT INTO tenancy.client_module_grants (client_id, kind, code) VALUES (v_b, 'domain', 'FUND');
    INSERT INTO data_quality.dq_rules (rule_code, rule_name, domain_code, rule_type, rule_severity, rule_expression)
        VALUES ('CDQ_SHARED_PRICE', 'Shared price check', 'FUND', 'VALIDITY', 'HIGH', 'nav < 0') RETURNING id INTO v_shared;
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    IF NOT (SELECT (r ->> 'can_fork')::boolean FROM jsonb_array_elements(public.dq_rules_for_client('FUND')) AS r WHERE (r ->> 'id')::uuid = v_shared) THEN
        RAISE EXCEPTION 'a steward of A may not copy the shared rule';
    END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_fork(v_shared, ' '); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'copied a shared rule without a reason'; END IF;
    v_dash := public.dq_rule_fork(v_shared, 'Ours allows a zero NAV');
    v_rule_a := (v_dash ->> 'id')::uuid;
    IF v_dash ->> 'rule_code' <> 'CDQ_SHARED_PRICE_OWN' OR v_dash ->> 'scope' <> 'CLIENT' OR v_dash ->> 'forked_from_code' <> 'CDQ_SHARED_PRICE'
       OR v_dash ->> 'rule_expression' <> 'nav < 0' OR (v_dash ->> 'shared_changed_since_fork')::boolean THEN
        RAISE EXCEPTION 'the copy is wrong: %', v_dash;
    END IF;
    IF data_quality.rule_applies_to_client(v_shared, v_a) OR NOT data_quality.rule_applies_to_client(v_shared, v_b)
       OR NOT data_quality.rule_applies_to_client(v_rule_a, v_a) OR data_quality.rule_applies_to_client(v_rule_a, v_b) THEN
        RAISE EXCEPTION 'the copy did not replace the shared rule for A only';
    END IF;
    IF (SELECT reason FROM data_quality.client_rule_settings WHERE client_id = v_a AND rule_id = v_shared) <> 'Ours allows a zero NAV' THEN
        RAISE EXCEPTION 'the shared rule was not switched off for A with the reason';
    END IF;
    SELECT r INTO v_dash FROM jsonb_array_elements(public.dq_rules_for_client('FUND')) AS r WHERE (r ->> 'id')::uuid = v_shared;
    IF v_dash ->> 'own_copy_code' <> 'CDQ_SHARED_PRICE_OWN' OR (v_dash ->> 'can_fork')::boolean THEN
        RAISE EXCEPTION 'the shared rule does not name A''s copy: %', v_dash;
    END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_fork(v_shared, 'again'); EXCEPTION WHEN unique_violation THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A made a second copy of one shared rule'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_fork(v_rule_a, 'a copy of a copy'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'A copied its own rule'; END IF;
    -- The shared rule changes after the copy: the copy says so and keeps its expression.
    UPDATE data_quality.dq_rules SET rule_expression = 'nav <= 0', updated_at = NOW() + INTERVAL '1 minute' WHERE id = v_shared;
    SELECT r INTO v_dash FROM jsonb_array_elements(public.dq_rules_for_client('FUND')) AS r WHERE (r ->> 'id')::uuid = v_rule_a;
    IF NOT (v_dash ->> 'shared_changed_since_fork')::boolean OR v_dash ->> 'rule_expression' <> 'nav < 0' THEN
        RAISE EXCEPTION 'the copy does not say the shared rule changed, or followed it: %', v_dash;
    END IF;
    RAISE NOTICE 'ok: a client copies a shared rule once, the shared rule is off for that client only, and the copy says when the shared rule changed';

    -- Client B already has a rule under the copy's code: its copy takes the next one.
    PERFORM set_config('request.jwt.claim.sub', v_ub::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ub, 'role', 'authenticated')::TEXT, TRUE);
    PERFORM public.dq_rule_save(NULL, 'CLIENT', NULL, 'CDQ_SHARED_PRICE_OWN', 'B''s price check', 'FUND', NULL, NULL, NULL, 'nav < -1');
    IF public.dq_rule_fork(v_shared, 'B needs its own') ->> 'rule_code' <> 'CDQ_SHARED_PRICE_OWN_2' THEN
        RAISE EXCEPTION 'client B''s copy did not take the next free code';
    END IF;
    -- Someone in A without dq.manage cannot copy.
    DELETE FROM tenancy.user_roles WHERE user_id = v_ua;
    PERFORM set_config('request.jwt.claim.sub', v_ua::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ua, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_fork(v_shared, 'no right'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a member without dq.manage made a copy'; END IF;
    RAISE NOTICE 'ok: a copy takes the next free code, and needs dq.manage';
END $$;
ROLLBACK;
