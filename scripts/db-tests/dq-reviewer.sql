-- The data quality reviewer's rule suggestions and attribute usage.
-- Run by scripts/db-tests/dq-reviewer.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261129210000_dq_reviewer.sql.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_ana UUID := gen_random_uuid();    -- dq.manage in v_client
    v_out UUID := gen_random_uuid();    -- in v_other only, no permissions
    v_admin UUID := gen_random_uuid();  -- tenant admin
    v_role UUID;
    v_s JSONB;
    v_id UUID;
    v_n INTEGER;
    v_failed BOOLEAN;
    v_usage JSONB;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'DQR_HOME', 'DQ reviewer home'), (v_other, 'DQR_OTHER', 'DQ reviewer other');
    INSERT INTO auth.users (id, email) VALUES (v_ana, 'ana@example.test'), (v_out, 'out@example.test'), (v_admin, 'admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active, is_tenant_admin) VALUES (v_ana, 'Ana', TRUE, FALSE), (v_out, 'Out', TRUE, FALSE), (v_admin, 'Admin', TRUE, TRUE)
        ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, is_active = TRUE, is_tenant_admin = EXCLUDED.is_tenant_admin;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_ana, TRUE), (v_other, v_out, TRUE), (v_client, v_admin, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_client, 'DQR_STEWARD', 'Steward') RETURNING id INTO v_role;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_role, id FROM tenancy.permissions WHERE permission_code = 'dq.manage';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_client, v_ana, v_role);

    -- Ana files a new rule; filing it again refreshes the one open suggestion.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_s := public.dq_rule_suggest('NEW_RULE', 'dqr_nav_jump', 'NAV moved more than half in a quarter on 3 funds', 'NAV jump', 'FUND', 'NAV', 'VALIDITY', 'HIGH',
        'nav < 0', 'Flags a negative NAV', '["get_temporal_history on 3 funds"]', '{"sampled": 25, "wouldFail": 2}');
    v_id := (v_s ->> 'id')::uuid;
    IF v_s ->> 'ruleCode' <> 'DQR_NAV_JUMP' OR v_s ->> 'status' <> 'OPEN' OR (v_s ->> 'canDecide')::boolean THEN RAISE EXCEPTION 'wrong suggestion %', v_s; END IF;
    v_s := public.dq_rule_suggest('NEW_RULE', 'DQR_NAV_JUMP', 'Seen again on a fourth fund', 'NAV jump', 'FUND', 'NAV', 'VALIDITY', 'HIGH', 'nav < 0');
    SELECT count(*) INTO v_n FROM data_quality.dq_rule_suggestions WHERE client_id = v_client;
    IF v_n <> 1 OR (v_s ->> 'id')::uuid <> v_id OR v_s ->> 'rationale' <> 'Seen again on a fourth fund' THEN RAISE EXCEPTION 'not refreshed: % rows, %', v_n, v_s; END IF;
    RAISE NOTICE 'ok: a suggestion is filed for the caller''s client, and filing it again refreshes it';

    -- A change to a rule that does not exist, and a new rule that already exists, are refused.
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggest('CHANGE_RULE', 'DQR_NO_SUCH_RULE', 'x'); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'changed a rule that does not exist'; END IF;
    INSERT INTO data_quality.dq_rules (rule_code, rule_name, domain_code, rule_type, rule_severity, rule_expression) VALUES ('DQR_EXISTING', 'Existing', 'FUND', 'VALIDITY', 'LOW', 'nav < 0');
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggest('NEW_RULE', 'DQR_EXISTING', 'x', 'n', 'FUND', NULL, NULL, NULL, 'nav < 0'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'filed a new rule under an existing code'; END IF;
    v_s := public.dq_rule_suggest('CHANGE_RULE', 'DQR_EXISTING', 'NAV feeds the leverage test', NULL, NULL, NULL, NULL, 'HIGH');
    IF v_s -> 'current' ->> 'severity' <> 'LOW' THEN RAISE EXCEPTION 'the rule as it is was not shown %', v_s; END IF;

    -- Ana cannot decide: rules are shared by every client.
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggestion_decide(v_id, 'ACCEPTED'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a client steward decided a shared rule'; END IF;
    RAISE NOTICE 'ok: bad suggestions are refused, and only a tenant admin decides';

    -- Someone in another client with no permission cannot file, and does not see this client's suggestions.
    PERFORM set_config('request.jwt.claim.sub', v_out::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_out, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggest('RETIRE_RULE', 'DQR_EXISTING', 'x'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'filed without permission'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.dq_rule_suggestions_list(NULL, 200)) AS e WHERE e ->> 'clientName' = 'DQ reviewer home') THEN
        RAISE EXCEPTION 'another client saw the suggestions';
    END IF;
    RAISE NOTICE 'ok: another client neither files nor sees them';

    -- The tenant admin accepts: the rule is made, and the change is applied.
    PERFORM set_config('request.jwt.claim.sub', v_admin::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    IF NOT tenancy.is_tenant_admin() THEN RAISE EXCEPTION 'setup: not a tenant admin'; END IF;
    v_s := public.dq_rule_suggestion_decide(v_id, 'ACCEPTED', 'Good catch');
    IF v_s ->> 'status' <> 'ACCEPTED' OR v_s ->> 'decidedByName' <> 'Admin' THEN RAISE EXCEPTION 'not accepted %', v_s; END IF;
    IF NOT EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE rule_code = 'DQR_NAV_JUMP' AND rule_severity = 'HIGH' AND rule_expression = 'nav < 0') THEN RAISE EXCEPTION 'the new rule was not made'; END IF;
    SELECT (e ->> 'id')::uuid INTO v_id FROM jsonb_array_elements(public.dq_rule_suggestions_list('OPEN', 200)) AS e WHERE e ->> 'ruleCode' = 'DQR_EXISTING';
    PERFORM public.dq_rule_suggestion_decide(v_id, 'ACCEPTED');
    IF NOT EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE rule_code = 'DQR_EXISTING' AND rule_severity = 'HIGH' AND rule_expression = 'nav < 0') THEN RAISE EXCEPTION 'the change was not applied'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggestion_decide(v_id, 'DECLINED'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'decided twice'; END IF;
    RAISE NOTICE 'ok: accepting makes the rule or the change, once';

    -- Accepted for the suggesting client only: the shared rule is switched off there and the client gets its own version.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_id := (public.dq_rule_suggest('CHANGE_RULE', 'DQR_EXISTING', 'This client books NAV in thousands', NULL, NULL, NULL, NULL, 'LOW', 'nav < -1000') ->> 'id')::uuid;
    PERFORM set_config('request.jwt.claim.sub', v_admin::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    v_s := public.dq_rule_suggestion_decide(v_id, 'ACCEPTED', NULL, 'CLIENT');
    IF NOT EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE rule_code = 'DQR_EXISTING_OWN' AND client_id = v_client AND rule_severity = 'LOW' AND rule_expression = 'nav < -1000') THEN
        RAISE EXCEPTION 'the client''s own version was not made';
    END IF;
    IF data_quality.rule_applies_to_client((SELECT id FROM data_quality.dq_rules WHERE rule_code = 'DQR_EXISTING' AND client_id IS NULL), v_client) THEN
        RAISE EXCEPTION 'the shared rule still checks the client';
    END IF;
    IF (SELECT rule_severity FROM data_quality.dq_rules WHERE rule_code = 'DQR_EXISTING' AND client_id IS NULL) <> 'HIGH' THEN RAISE EXCEPTION 'the shared rule changed for everyone'; END IF;
    -- A suggestion about the client's own rule is refused: that is changed in a review.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_rule_suggest('CHANGE_RULE', 'DQR_EXISTING_OWN', 'x'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a suggestion was filed about the client''s own rule'; END IF;
    RAISE NOTICE 'ok: a tenant admin can accept a change for the suggesting client only, leaving everyone else''s rule as it was';

    -- Where an attribute is used: a seeded required attribute with a rule.
    v_usage := public.dq_attribute_usage(ARRAY['nav', 'NO_SUCH_ATTRIBUTE']);
    IF jsonb_array_length(v_usage) <> 2 THEN RAISE EXCEPTION 'wrong usage %', v_usage; END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_usage) AS u WHERE u ->> 'attributeCode' = 'NAV' AND (u ->> 'known')::boolean
                   AND jsonb_array_length(u -> 'dataQualityRules') > 0 AND EXISTS (SELECT 1 FROM jsonb_array_elements(u -> 'templates') AS t WHERE (t ->> 'required')::boolean)) THEN
        RAISE EXCEPTION 'NAV usage is missing its rules or templates %', v_usage;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_usage) AS u WHERE u ->> 'attributeCode' = 'NO_SUCH_ATTRIBUTE' AND NOT (u ->> 'known')::boolean) THEN
        RAISE EXCEPTION 'an unknown attribute was not marked';
    END IF;
    RAISE NOTICE 'ok: attribute usage names the rules and templates that read an attribute';
END $$;
ROLLBACK;
