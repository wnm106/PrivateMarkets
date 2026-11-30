-- A data quality rule checks a client's records only where that entity type is on for the client.
--
-- A curated client (20261120160000_client_modules) has only the entity types its
-- modules and single switches grant (tenancy.client_module_grants, rebuilt by
-- 20261201100000_client_feature_switches), plus the types it owns. Row security
-- hides the other types' records, but the data quality functions run as
-- SECURITY DEFINER and asked only who owns a rule (rule_applies_to_client). So a
-- curated client's Data Quality page listed every shared rule of every type: a
-- client with eight types on saw rules and results for some thirty more.
--
-- Now:
--   * tenancy.client_domain_on(client, type) says whether an entity type is on
--     for one client: the client uses the full catalog, the type is granted to
--     it, or the client owns the type. It is the per-client form of
--     tenancy.domain_in_scope, which answers for the whole session.
--   * data_quality.rule_applies_to_client also requires the rule's type to be on
--     for the client. Every evaluator already calls it (the dashboard and so the
--     record checks, scan_rule and so entities_failing_rule, evaluate_dq_rule,
--     load_batch_quality), and rule_visible_to_caller calls it for the rules a
--     screen lists, so all of them follow.
--   * dq_rules_for_client, the rule list, leaves out rules of types that are off
--     for the client it lists for. A rule of every type (no domain) stays.
--   * dq_rule_save lets a client make its own rule on any type that is on for
--     it, shared (global) or its own, and a shared rule name only a shared type.
--
-- Nothing is deleted. Turning a type back on brings its rules back.
-- A type a client hides in its catalog (client_domain_settings.is_hidden) is a
-- display setting and is not changed here.
--
-- Safe to run again.

CREATE OR REPLACE FUNCTION tenancy.client_domain_on(p_client_id UUID, p_domain_code TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, metadata_register, pg_temp
AS $$
    SELECT p_client_id IS NULL
        OR p_domain_code IS NULL
        OR NOT EXISTS (SELECT 1 FROM tenancy.clients AS c WHERE c.id = p_client_id AND c.curated_modules)
        OR EXISTS (
            SELECT 1 FROM tenancy.client_module_grants AS g
            WHERE g.client_id = p_client_id AND g.kind = 'domain' AND g.code = p_domain_code
        )
        OR EXISTS (
            SELECT 1 FROM metadata_register.domain_types AS dt
            WHERE dt.domain_code = p_domain_code AND dt.client_id = p_client_id
        );
$$;
COMMENT ON FUNCTION tenancy.client_domain_on(UUID, TEXT) IS
    'TRUE when an entity type is on for one client: it uses the full catalog, the type is granted to it, or it owns the type. TRUE for no client or no type.';
REVOKE ALL ON FUNCTION tenancy.client_domain_on(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.client_domain_on(UUID, TEXT) TO authenticated, service_role;

-- Whether a rule checks the records of a client. A shared rule does unless the
-- client switched it off; a client's own rule checks that client only; and either
-- only where the rule's entity type is on for the client. A record with no client
-- (shared reference data) is checked by shared rules only.
CREATE OR REPLACE FUNCTION data_quality.rule_applies_to_client(p_rule_id UUID, p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM data_quality.dq_rules AS r
        WHERE r.id = p_rule_id
          AND (
              (r.client_id IS NOT NULL AND r.client_id = p_client_id)
              OR (r.client_id IS NULL AND NOT EXISTS (
                  SELECT 1 FROM data_quality.client_rule_settings AS s
                  WHERE s.rule_id = r.id AND s.client_id = p_client_id AND NOT s.is_active
              ))
          )
          AND tenancy.client_domain_on(p_client_id, r.domain_code)
    );
$$;

-- The rules one client works with: shared rules and its own, for the entity types
-- that are on for it.
CREATE OR REPLACE FUNCTION public.dq_rules_for_client(p_domain_code TEXT DEFAULT NULL, p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_ids UUID[];
    v_client UUID := p_client_id;
BEGIN
    SELECT array_agg(DISTINCT c) INTO v_ids FROM tenancy.current_client_ids() AS c;
    IF v_client IS NOT NULL AND NOT (v_client = ANY (COALESCE(v_ids, '{}')) OR tenancy.is_tenant_admin()) THEN
        RAISE EXCEPTION 'You are not working in that client' USING ERRCODE = '42501';
    END IF;
    IF v_client IS NULL AND cardinality(COALESCE(v_ids, '{}')) = 1 THEN
        v_client := v_ids[1];
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(data_quality.rule_view(r, v_client) ORDER BY r.client_id NULLS FIRST, r.rule_code)
        FROM data_quality.dq_rules AS r
        WHERE (r.client_id IS NULL OR r.client_id = v_client)
          AND (p_domain_code IS NULL OR r.domain_code IS NULL OR r.domain_code = upper(p_domain_code))
          AND tenancy.client_domain_on(v_client, r.domain_code)
    ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.dq_rules_for_client(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rules_for_client(TEXT, UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Which entity type a rule may check
-- ---------------------------------------------------------------------------
--
-- A client makes its own rules on any entity type that is on for it: the shared
-- (global) types it uses, and the types it owns. A shared rule checks every
-- client, so it may name only a shared type. Before, the type was not checked:
-- a client could save a rule on another client's type, or on a type it has off,
-- and the rule checked nothing.
--
-- The check runs when the type is set, on a new rule or when an edit changes it,
-- so a rule whose type is later turned off can still be edited or switched off.
-- dq_rule_save is redefined as 20261129220000 left it, with that check added, and
-- the type stored in capitals as the catalog writes it.
CREATE OR REPLACE FUNCTION public.dq_rule_save(
    p_id UUID,
    p_scope TEXT,
    p_client_id UUID DEFAULT NULL,
    p_rule_code TEXT DEFAULT NULL,
    p_rule_name TEXT DEFAULT NULL,
    p_domain_code TEXT DEFAULT NULL,
    p_attribute_code TEXT DEFAULT NULL,
    p_rule_type TEXT DEFAULT NULL,
    p_severity TEXT DEFAULT NULL,
    p_rule_expression TEXT DEFAULT NULL,
    p_rule_description TEXT DEFAULT NULL,
    p_threshold_value NUMERIC DEFAULT NULL,
    p_is_active BOOLEAN DEFAULT NULL,
    p_auto_remediate BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_scope TEXT := upper(btrim(COALESCE(p_scope, 'CLIENT')));
    v_client UUID;
    v_rule data_quality.dq_rules;
    v_attribute UUID;
    v_code TEXT := upper(btrim(COALESCE(p_rule_code, '')));
    v_domain TEXT := upper(NULLIF(btrim(COALESCE(p_domain_code, '')), ''));
    v_domain_owner UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to change a rule' USING ERRCODE = '42501';
    END IF;
    IF p_id IS NOT NULL THEN
        SELECT * INTO v_rule FROM data_quality.dq_rules WHERE id = p_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Rule was not found' USING ERRCODE = 'P0002';
        END IF;
        v_scope := CASE WHEN v_rule.client_id IS NULL THEN 'SHARED' ELSE 'CLIENT' END;
        v_client := v_rule.client_id;
    ELSIF v_scope = 'CLIENT' THEN
        v_client := data_quality.writing_client(p_client_id);
    ELSIF v_scope <> 'SHARED' THEN
        RAISE EXCEPTION 'A rule is CLIENT or SHARED' USING ERRCODE = '22023';
    END IF;

    IF v_scope = 'SHARED' AND NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'A shared rule checks every client''s records, so only a tenant admin changes one. Make a rule for your client instead.' USING ERRCODE = '42501';
    END IF;
    IF v_scope = 'CLIENT' AND NOT (tenancy.has_permission(v_client, 'dq.manage') OR tenancy.is_tenant_admin()) THEN
        RAISE EXCEPTION 'Changing this client''s data quality rules needs dq.manage' USING ERRCODE = '42501';
    END IF;

    -- The entity type, when this save sets or changes it.
    IF v_domain IS NOT NULL AND (p_id IS NULL OR v_domain IS DISTINCT FROM v_rule.domain_code) THEN
        SELECT dt.client_id INTO v_domain_owner FROM metadata_register.domain_types AS dt WHERE dt.domain_code = v_domain;
        IF NOT FOUND OR (v_scope = 'CLIENT' AND v_domain_owner IS NOT NULL AND v_domain_owner <> v_client) THEN
            RAISE EXCEPTION 'Unknown entity type %', v_domain USING ERRCODE = '22023';
        END IF;
        IF v_scope = 'SHARED' AND v_domain_owner IS NOT NULL THEN
            RAISE EXCEPTION '% is one client''s own entity type, so a shared rule cannot check it. Make a rule for that client instead.', v_domain USING ERRCODE = '22023';
        END IF;
        IF v_scope = 'CLIENT' AND NOT tenancy.client_domain_on(v_client, v_domain) THEN
            RAISE EXCEPTION '% is off for this client, so a rule on it would check nothing. Turn it on first (Admin > Clients, Users & Roles > Features & Entities).', v_domain USING ERRCODE = '22023';
        END IF;
    END IF;

    IF p_attribute_code IS NOT NULL AND btrim(p_attribute_code) <> '' THEN
        SELECT id INTO v_attribute FROM metadata_register.attribute_register
        WHERE upper(attribute_code) = upper(btrim(p_attribute_code))
          AND (client_id IS NULL OR client_id = v_client)
        ORDER BY client_id NULLS LAST LIMIT 1;
        IF v_attribute IS NULL THEN
            RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = '22023';
        END IF;
    END IF;

    IF p_id IS NULL THEN
        IF v_code !~ '^[A-Z][A-Z0-9_]{1,99}$' THEN
            RAISE EXCEPTION 'A rule code starts with a letter and uses letters, digits and underscores' USING ERRCODE = '22023';
        END IF;
        IF btrim(COALESCE(p_rule_name, '')) = '' OR btrim(COALESCE(p_rule_expression, '')) = '' THEN
            RAISE EXCEPTION 'A rule needs a name and an expression' USING ERRCODE = '22023';
        END IF;
        INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression,
                                           rule_description, threshold_value, is_active, auto_remediate)
        VALUES (v_client, v_code, btrim(p_rule_name), v_domain, v_attribute,
                upper(COALESCE(p_rule_type, 'VALIDITY')), upper(COALESCE(p_severity, 'MEDIUM')), btrim(p_rule_expression),
                NULLIF(btrim(COALESCE(p_rule_description, '')), ''), p_threshold_value, COALESCE(p_is_active, TRUE), COALESCE(p_auto_remediate, FALSE))
        RETURNING * INTO v_rule;
    ELSE
        UPDATE data_quality.dq_rules
           SET rule_name = COALESCE(NULLIF(btrim(COALESCE(p_rule_name, '')), ''), rule_name),
               domain_code = CASE WHEN p_domain_code IS NULL THEN domain_code ELSE v_domain END,
               attribute_id = CASE WHEN p_attribute_code IS NULL THEN attribute_id ELSE v_attribute END,
               rule_type = COALESCE(upper(p_rule_type), rule_type),
               rule_severity = COALESCE(upper(p_severity), rule_severity),
               rule_expression = COALESCE(NULLIF(btrim(COALESCE(p_rule_expression, '')), ''), rule_expression),
               rule_description = CASE WHEN p_rule_description IS NULL THEN rule_description ELSE NULLIF(btrim(p_rule_description), '') END,
               threshold_value = COALESCE(p_threshold_value, threshold_value),
               is_active = COALESCE(p_is_active, is_active),
               auto_remediate = COALESCE(p_auto_remediate, auto_remediate),
               updated_at = NOW()
         WHERE id = p_id
        RETURNING * INTO v_rule;
    END IF;
    RETURN data_quality.rule_view(v_rule, v_client);
END;
$$;
REVOKE ALL ON FUNCTION public.dq_rule_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, BOOLEAN) TO authenticated;
