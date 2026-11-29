-- Data quality rules a client owns, and shared rules a client switches off.
--
-- Rules were shared by every client and only a tenant admin changed them. A
-- client whose schema has attributes of its own, or a different tolerance,
-- could not express either. Now, as for compliance rules
-- (20261122230000_rule_codes_per_client.sql):
--
--   * a rule is shared (client_id NULL) or a client's own. Codes are unique
--     among shared rules and within each client, and a client's rule may not
--     take a shared rule's code, so a code read in one client names one rule;
--   * a client can switch a shared rule off for itself
--     (data_quality.client_rule_settings), which is how it sets a looser
--     tolerance: switch the shared rule off and keep its own version;
--   * people with dq.manage in a client create and change that client's rules
--     (public.dq_rule_save); shared rules stay with tenant admins.
--
-- Which rule applies to a record is decided in one place,
-- data_quality.rule_applies_to_client: a shared rule applies to every client
-- that has not switched it off, a client's rule to that client's records only.
-- pivot_sql also stops taking MAX of each value: there is no MAX of a yes/no
-- or a JSON value, so every scan of a type with such an attribute failed.
-- Each record has one value per attribute, so the first non-blank one is it.
--
-- Every evaluator calls it: the dashboard (and so the record checks and the
-- scan), scan_rule (and so entities_failing_rule and the per-record matcher),
-- evaluate_dq_rule and load_batch_quality. Each is redefined here as it was,
-- with that one call added.
--
-- A client's rule is visible to that client's members only; shared rules to
-- everyone signed in.
--
-- Safe to run again.

ALTER TABLE data_quality.dq_rules ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE;
ALTER TABLE data_quality.dq_rules DROP CONSTRAINT IF EXISTS dq_rules_rule_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS dq_rules_client_rule_code_key
    ON data_quality.dq_rules (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), rule_code);
CREATE INDEX IF NOT EXISTS idx_dq_rules_client ON data_quality.dq_rules (client_id) WHERE client_id IS NOT NULL;
COMMENT ON COLUMN data_quality.dq_rules.client_id IS 'NULL for a rule shared by every client; else the one client whose records it checks.';

-- A client's rule cannot take a shared rule's code, nor a shared rule a client's.
CREATE OR REPLACE FUNCTION data_quality.guard_rule_code()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = data_quality, pg_temp
AS $$
BEGIN
    IF NEW.client_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM data_quality.dq_rules r WHERE r.rule_code = NEW.rule_code AND r.client_id IS NULL AND r.id <> NEW.id
    ) THEN
        RAISE EXCEPTION 'The code % belongs to a shared rule. Choose another code.', NEW.rule_code USING ERRCODE = '23505';
    END IF;
    IF NEW.client_id IS NULL AND EXISTS (
        SELECT 1 FROM data_quality.dq_rules r WHERE r.rule_code = NEW.rule_code AND r.client_id IS NOT NULL AND r.id <> NEW.id
    ) THEN
        RAISE EXCEPTION 'A client already has a rule with the code %. A shared rule needs a code no client uses.', NEW.rule_code USING ERRCODE = '23505';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION data_quality.guard_rule_code() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_rule_code ON data_quality.dq_rules;
CREATE TRIGGER guard_rule_code
    BEFORE INSERT OR UPDATE OF rule_code, client_id ON data_quality.dq_rules
    FOR EACH ROW EXECUTE FUNCTION data_quality.guard_rule_code();

CREATE TABLE IF NOT EXISTS data_quality.client_rule_settings (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    rule_id UUID NOT NULL REFERENCES data_quality.dq_rules(id) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL,
    reason TEXT,
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, rule_id)
);
ALTER TABLE data_quality.client_rule_settings ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.client_rule_settings IS
    'A shared data quality rule one client has switched off (or back on) for its own records. Reached through dq_rule_set_for_client.';

-- ---------------------------------------------------------------------------
-- The one place that decides which rule applies
-- ---------------------------------------------------------------------------

-- Whether a rule checks the records of a client. A shared rule does unless the
-- client switched it off; a client's own rule checks that client only. A record
-- with no client (shared reference data) is checked by shared rules only.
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
    );
$$;

-- Whether a rule belongs on the caller's screens: a shared rule, unless every
-- client the caller works in switched it off; or a rule of one of those clients.
CREATE OR REPLACE FUNCTION data_quality.rule_visible_to_caller(p_rule_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN NOT EXISTS (SELECT 1 FROM tenancy.current_client_ids()) THEN
            EXISTS (SELECT 1 FROM data_quality.dq_rules r WHERE r.id = p_rule_id AND r.client_id IS NULL)
        ELSE EXISTS (SELECT 1 FROM tenancy.current_client_ids() AS cid WHERE data_quality.rule_applies_to_client(p_rule_id, cid))
    END;
$$;

-- A client's rule is read by that client's members; shared rules by everyone signed in.
DROP POLICY IF EXISTS "DQ rules readable by authenticated" ON data_quality.dq_rules;
DROP POLICY IF EXISTS dq_rules_read ON data_quality.dq_rules;
CREATE POLICY dq_rules_read ON data_quality.dq_rules FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()) OR tenancy.is_tenant_admin());

DROP POLICY IF EXISTS client_rule_settings_read ON data_quality.client_rule_settings;
CREATE POLICY client_rule_settings_read ON data_quality.client_rule_settings FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()) OR tenancy.is_tenant_admin());
GRANT SELECT ON data_quality.client_rule_settings TO authenticated;

-- ---------------------------------------------------------------------------
-- Saving rules
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION data_quality.rule_view(p_rule data_quality.dq_rules, p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
    SELECT to_jsonb(p_rule) || jsonb_build_object(
        'scope', CASE WHEN p_rule.client_id IS NULL THEN 'SHARED' ELSE 'CLIENT' END,
        'attribute_code', (SELECT a.attribute_code FROM metadata_register.attribute_register a WHERE a.id = p_rule.attribute_id),
        'off_for_client', p_rule.client_id IS NULL AND p_client_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM data_quality.client_rule_settings s WHERE s.rule_id = p_rule.id AND s.client_id = p_client_id AND NOT s.is_active),
        'can_change', CASE WHEN p_rule.client_id IS NULL THEN tenancy.is_tenant_admin()
                           ELSE tenancy.is_tenant_admin() OR tenancy.has_permission(p_rule.client_id, 'dq.manage') END,
        'can_switch', p_rule.client_id IS NULL AND p_client_id IS NOT NULL
                      AND (tenancy.has_permission(p_client_id, 'dq.manage') OR tenancy.is_tenant_admin()),
        'off_reason', (SELECT s.reason FROM data_quality.client_rule_settings s WHERE s.rule_id = p_rule.id AND s.client_id = p_client_id AND NOT s.is_active)
    );
$$;

-- What the caller may create: rules for their one client (dq.manage there), shared rules (tenant admin).
CREATE OR REPLACE FUNCTION public.dq_rule_write_access()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
    WITH ids AS (SELECT DISTINCT c FROM tenancy.current_client_ids() AS c)
    SELECT jsonb_build_object(
        'client', (SELECT count(*) FROM ids) = 1 AND (SELECT bool_or(tenancy.has_permission(c, 'dq.manage') OR tenancy.is_tenant_admin()) FROM ids),
        'shared', tenancy.is_tenant_admin(),
        'clientId', CASE WHEN (SELECT count(*) FROM ids) = 1 THEN (SELECT c FROM ids) END
    );
$$;
REVOKE ALL ON FUNCTION public.dq_rule_write_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_write_access() TO authenticated;

-- The client a client-scoped write is for: the one named, which the caller must
-- work in, or the caller's only client.
CREATE OR REPLACE FUNCTION data_quality.writing_client(p_client_id UUID)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_ids UUID[];
BEGIN
    SELECT array_agg(DISTINCT c) INTO v_ids FROM tenancy.current_client_ids() AS c;
    IF p_client_id IS NOT NULL THEN
        IF NOT (p_client_id = ANY (COALESCE(v_ids, '{}'))) THEN
            RAISE EXCEPTION 'You are not working in that client' USING ERRCODE = '42501';
        END IF;
        RETURN p_client_id;
    END IF;
    IF COALESCE(cardinality(v_ids), 0) <> 1 THEN
        RAISE EXCEPTION 'Choose the client this rule is for' USING ERRCODE = '22023';
    END IF;
    RETURN v_ids[1];
END;
$$;

-- Creates a rule (p_id NULL) or changes one. p_scope is CLIENT (the caller's
-- client, or p_client_id) or SHARED. A client's rule needs dq.manage in that
-- client; a shared rule needs a tenant admin. A rule keeps its scope. Arguments
-- left NULL on a change keep their value.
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
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_scope TEXT := upper(btrim(COALESCE(p_scope, 'CLIENT')));
    v_client UUID;
    v_rule data_quality.dq_rules;
    v_attribute UUID;
    v_code TEXT := upper(btrim(COALESCE(p_rule_code, '')));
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
        VALUES (v_client, v_code, btrim(p_rule_name), NULLIF(btrim(COALESCE(p_domain_code, '')), ''), v_attribute,
                upper(COALESCE(p_rule_type, 'VALIDITY')), upper(COALESCE(p_severity, 'MEDIUM')), btrim(p_rule_expression),
                NULLIF(btrim(COALESCE(p_rule_description, '')), ''), p_threshold_value, COALESCE(p_is_active, TRUE), COALESCE(p_auto_remediate, FALSE))
        RETURNING * INTO v_rule;
    ELSE
        UPDATE data_quality.dq_rules
           SET rule_name = COALESCE(NULLIF(btrim(COALESCE(p_rule_name, '')), ''), rule_name),
               domain_code = CASE WHEN p_domain_code IS NULL THEN domain_code ELSE NULLIF(btrim(p_domain_code), '') END,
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

-- Switches a shared rule off (or back on) for one client's records.
CREATE OR REPLACE FUNCTION public.dq_rule_set_for_client(p_rule_id UUID, p_active BOOLEAN, p_reason TEXT DEFAULT NULL, p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := data_quality.writing_client(p_client_id);
    v_rule data_quality.dq_rules;
BEGIN
    IF NOT (tenancy.has_permission(v_client, 'dq.manage') OR tenancy.is_tenant_admin()) THEN
        RAISE EXCEPTION 'Switching a rule off for this client needs dq.manage' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_rule FROM data_quality.dq_rules WHERE id = p_rule_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rule was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_rule.client_id IS NOT NULL THEN
        RAISE EXCEPTION 'This is the client''s own rule: switch it off on the rule itself' USING ERRCODE = '22023';
    END IF;
    IF NOT p_active AND btrim(COALESCE(p_reason, '')) = '' THEN
        RAISE EXCEPTION 'Say why the rule does not suit this client' USING ERRCODE = '22023';
    END IF;
    INSERT INTO data_quality.client_rule_settings (client_id, rule_id, is_active, reason, updated_by, updated_at)
    VALUES (v_client, p_rule_id, p_active, NULLIF(btrim(COALESCE(p_reason, '')), ''), auth.uid(), NOW())
    ON CONFLICT (client_id, rule_id) DO UPDATE
        SET is_active = EXCLUDED.is_active, reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    RETURN data_quality.rule_view(v_rule, v_client);
END;
$$;

-- For the caller's one client: the rules in force, each with its scope and whether it is switched off there.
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
    ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION data_quality.rule_applies_to_client(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION data_quality.rule_visible_to_caller(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION data_quality.rule_view(data_quality.dq_rules, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION data_quality.writing_client(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION data_quality.rule_applies_to_client(UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION data_quality.rule_visible_to_caller(UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.dq_rule_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_rule_set_for_client(UUID, BOOLEAN, TEXT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_rules_for_client(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_save(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, BOOLEAN, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dq_rule_set_for_client(UUID, BOOLEAN, TEXT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dq_rules_for_client(TEXT, UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The evaluators, as they were, each asking rule_applies_to_client
-- ---------------------------------------------------------------------------

-- pivot_sql
CREATE OR REPLACE FUNCTION data_quality.pivot_sql(p_domain_code character varying, p_entity_id uuid, p_extra_attribute_id uuid, p_active_only boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'data_quality', 'pg_catalog'
AS $function$
DECLARE
    r RECORD;
    v_cols TEXT[] := ARRAY[]::TEXT[];
    v_attrs TEXT[] := ARRAY[]::TEXT[];
    v_seen TEXT[] := ARRAY[]::TEXT[];
    v_col_name TEXT;
    v_value_expr TEXT;
    v_domain_filter TEXT;
    v_entity_filter TEXT;
    v_active_filter TEXT;
    v_extra_filter TEXT;
    v_display TEXT;
BEGIN
    v_domain_filter := CASE
        WHEN p_domain_code IS NULL THEN 'TRUE'
        ELSE format('me.domain_code = %L', p_domain_code)
    END;
    v_entity_filter := CASE
        WHEN p_entity_id IS NULL THEN 'TRUE'
        ELSE format('me.id = %L::uuid', p_entity_id)
    END;
    v_active_filter := CASE
        WHEN p_active_only THEN 'COALESCE(me.is_active, TRUE)'
        ELSE 'TRUE'
    END;
    v_extra_filter := CASE
        WHEN p_extra_attribute_id IS NULL THEN 'FALSE'
        ELSE format('pa.attribute_id = %L::uuid', p_extra_attribute_id)
    END;

    FOR r IN
        SELECT ar.id, ar.attribute_code, ar.data_type
        FROM metadata_register.attribute_register AS ar
        WHERE p_domain_code IS NULL
            OR ar.id = p_extra_attribute_id
            OR ar.domain_code IS NULL
            OR ar.domain_code = p_domain_code
            OR EXISTS (
                SELECT 1
                FROM golden_master.entity_attribute_values AS eav
                JOIN entity_instances.master_entities AS me ON me.id = eav.entity_id
                WHERE eav.attribute_id = ar.id
                    AND eav.valid_to = DATE '9999-12-31'
                    AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59'
                    AND (p_domain_code IS NULL OR me.domain_code = p_domain_code)
                    AND (p_entity_id IS NULL OR me.id = p_entity_id)
                    AND (NOT p_active_only OR COALESCE(me.is_active, TRUE))
                    AND (
                        NULLIF(btrim(eav.golden_value), '') IS NOT NULL
                        OR eav.golden_value_numeric IS NOT NULL
                        OR eav.golden_value_date IS NOT NULL
                        OR eav.golden_value_timestamp IS NOT NULL
                        OR eav.golden_value_boolean IS NOT NULL
                        OR eav.golden_value_jsonb IS NOT NULL
                    )
            )
        ORDER BY lower(ar.attribute_code), ar.attribute_code
    LOOP
        v_col_name := lower(r.attribute_code);
        IF v_col_name = ANY (v_seen) THEN
            CONTINUE;
        END IF;
        v_seen := v_seen || v_col_name;

        v_value_expr := CASE r.data_type
            WHEN 'NUMBER' THEN 'COALESCE(w.golden_value_numeric, data_quality.try_numeric(w.golden_value))'
            WHEN 'DATE' THEN 'COALESCE(w.golden_value_date, data_quality.try_date(w.golden_value))'
            WHEN 'TIMESTAMP' THEN 'COALESCE(w.golden_value_timestamp, data_quality.try_timestamptz(w.golden_value))'
            WHEN 'BOOLEAN' THEN 'COALESCE(w.golden_value_boolean, data_quality.try_boolean(w.golden_value))'
            WHEN 'JSON' THEN 'COALESCE(w.golden_value_jsonb, data_quality.try_jsonb(w.golden_value))'
            ELSE 'w.golden_value'
        END;

        v_cols := v_cols || format(
            '(array_agg(%s) FILTER (WHERE pa.attribute_id = %L::uuid AND %s IS NOT NULL))[1] AS %I',
            v_value_expr, r.id, v_value_expr, v_col_name
        );
        v_attrs := v_attrs || format('(%L::uuid, %L, %L)', r.id, r.attribute_code, r.data_type);
    END LOOP;

    IF cardinality(v_cols) = 0 THEN
        RETURN format(
            'SELECT me.id AS entity_id, me.client_id AS dq_client_id, NULL::text AS _no_attributes, ''''::text AS actual_value
             FROM entity_instances.master_entities AS me
             WHERE %s AND %s AND %s',
            v_domain_filter, v_entity_filter, v_active_filter
        );
    END IF;

    v_display := $display$
        CASE pa.data_type
            WHEN 'NUMBER' THEN COALESCE(w.golden_value_numeric, data_quality.try_numeric(w.golden_value))::text
            WHEN 'DATE' THEN COALESCE(w.golden_value_date, data_quality.try_date(w.golden_value))::text
            WHEN 'TIMESTAMP' THEN COALESCE(w.golden_value_timestamp, data_quality.try_timestamptz(w.golden_value))::text
            WHEN 'BOOLEAN' THEN COALESCE(w.golden_value_boolean, data_quality.try_boolean(w.golden_value))::text
            WHEN 'JSON' THEN COALESCE(w.golden_value_jsonb, data_quality.try_jsonb(w.golden_value))::text
            ELSE w.golden_value
        END
    $display$;

    RETURN format(
        'SELECT me.id AS entity_id, me.client_id AS dq_client_id, %s,
                COALESCE(left(string_agg(
                    CASE
                        WHEN %s IS NOT NULL OR %s THEN format(''%%s=%%s'', lower(pa.attribute_code), COALESCE(%s, ''NULL''))
                    END,
                    '', '' ORDER BY lower(pa.attribute_code)
                ), 1000), '''') AS actual_value
         FROM entity_instances.master_entities AS me
         CROSS JOIN (VALUES %s) AS pa(attribute_id, attribute_code, data_type)
         LEFT JOIN (
             SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
                 eav.entity_id, eav.attribute_id,
                 eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
                 eav.golden_value_timestamp, eav.golden_value_boolean, eav.golden_value_jsonb
             FROM golden_master.entity_attribute_values AS eav
             JOIN entity_instances.master_entities AS me ON me.id = eav.entity_id
             WHERE eav.valid_to = DATE ''9999-12-31''
               AND eav.system_to = TIMESTAMPTZ ''9999-12-31 23:59:59''
               AND %s AND %s AND %s
             ORDER BY eav.entity_id, eav.attribute_id,
                 (
                     NULLIF(btrim(eav.golden_value), '''') IS NULL
                     AND eav.golden_value_numeric IS NULL
                     AND eav.golden_value_date IS NULL
                     AND eav.golden_value_timestamp IS NULL
                     AND eav.golden_value_boolean IS NULL
                     AND eav.golden_value_jsonb IS NULL
                 ),
                 eav.precedence_rank
         ) AS w ON w.entity_id = me.id AND w.attribute_id = pa.attribute_id
         WHERE %s AND %s AND %s
         GROUP BY me.id',
        array_to_string(v_cols, ', '),
        v_display, v_extra_filter, v_display,
        array_to_string(v_attrs, ', '),
        v_domain_filter, v_entity_filter, v_active_filter,
        v_domain_filter, v_entity_filter, v_active_filter
    );
END;
$function$;

-- scan_rule
CREATE OR REPLACE FUNCTION data_quality.scan_rule(p_rule_id uuid, p_entity_id uuid DEFAULT NULL::uuid, p_active_only boolean DEFAULT false)
 RETURNS TABLE(entity_id uuid, failed boolean, actual_value text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'data_quality', 'pg_catalog'
AS $function$
DECLARE
    v_rule data_quality.dq_rules;
    v_pivot TEXT;
    v_sql TEXT;
    v_sqlerrm TEXT;
BEGIN
    SELECT * INTO v_rule
    FROM data_quality.dq_rules
    WHERE id = p_rule_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rule not found: %', p_rule_id;
    END IF;

    IF v_rule.rule_expression IS NULL OR btrim(v_rule.rule_expression) = '' THEN
        RAISE EXCEPTION 'DQ failure predicate is empty';
    END IF;

    v_pivot := data_quality.pivot_sql(v_rule.domain_code, p_entity_id, v_rule.attribute_id, p_active_only);
    -- Concatenate so a LIKE pattern's % is not a format() placeholder.
    v_sql := 'SELECT entity_id, COALESCE((' || v_rule.rule_expression || '), FALSE) AS failed, actual_value FROM ('
        || v_pivot || ') AS dq_record WHERE data_quality.rule_applies_to_client(' || quote_literal(p_rule_id) || '::uuid, dq_record.dq_client_id)';

    BEGIN
        RETURN QUERY EXECUTE v_sql;
    EXCEPTION
        WHEN undefined_column THEN
            GET STACKED DIAGNOSTICS v_sqlerrm = MESSAGE_TEXT;
            RAISE EXCEPTION 'DQ rule % failure predicate references a column that is not an attribute of this population: %',
                v_rule.rule_code, v_sqlerrm;
    END;
END;
$function$;

-- evaluate_dq_rule
CREATE OR REPLACE FUNCTION data_quality.evaluate_dq_rule(p_rule_id uuid, p_entity_id uuid)
 RETURNS TABLE(passed boolean, exception_message text, expected_value text, actual_value text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'data_quality', 'pg_catalog'
AS $function$
DECLARE
    v_rule data_quality.dq_rules;
    v_entity_domain VARCHAR(50);
    v_entity_client UUID;
    v_failed BOOLEAN;
    v_actual TEXT;
BEGIN
    SELECT * INTO v_rule
    FROM data_quality.dq_rules
    WHERE id = p_rule_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Rule not found: %', p_rule_id;
    END IF;

    SELECT me.domain_code, me.client_id INTO v_entity_domain, v_entity_client
    FROM entity_instances.master_entities AS me
    WHERE me.id = p_entity_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Entity not found: %', p_entity_id;
    END IF;

    IF v_rule.domain_code IS NOT NULL AND v_rule.domain_code IS DISTINCT FROM v_entity_domain THEN
        RETURN QUERY
        SELECT TRUE, 'Rule does not apply to entity domain'::TEXT, NULL::TEXT, NULL::TEXT;
        RETURN;
    END IF;

    IF NOT data_quality.rule_applies_to_client(p_rule_id, v_entity_client) THEN
        RETURN QUERY
        SELECT TRUE, 'Rule does not apply to this record''s client'::TEXT, NULL::TEXT, NULL::TEXT;
        RETURN;
    END IF;

    SELECT s.failed, s.actual_value
    INTO v_failed, v_actual
    FROM data_quality.scan_rule(p_rule_id, p_entity_id, FALSE) AS s;

    v_failed := COALESCE(v_failed, FALSE);

    RETURN QUERY
    SELECT
        NOT v_failed,
        CASE
            WHEN v_failed THEN format('Rule failed: %s', COALESCE(v_rule.rule_description, v_rule.rule_expression))
            ELSE 'Rule passed'
        END,
        'Failure predicate is false'::TEXT,
        v_actual;
END;
$function$;

-- data_quality_dashboard
CREATE OR REPLACE FUNCTION public.data_quality_dashboard(p_domain_code text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_sections text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_to date := COALESCE(p_to_date, CURRENT_DATE);
  v_from date := COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1);
  v_known timestamptz := COALESCE(p_knowledge_date, clock_timestamp());
  v_swap date;
  v_result jsonb;
  v_lists boolean := p_sections IS NULL OR 'availabilityEntities' = ANY(p_sections);
  v_entities boolean := p_sections IS NULL OR 'entities' = ANY(p_sections);
  v_scope uuid[];
BEGIN
  PERFORM set_config('statement_timeout', '45000', true);
  PERFORM set_config('enable_nestloop', 'off', true);
  PERFORM set_config('work_mem', '64MB', true);
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  IF v_from > v_to THEN
    v_swap := v_from;
    v_from := v_to;
    v_to := v_swap;
  END IF;

  -- The records in scope, found first. The value reads below filter on this list, so a
  -- scope of a few records reads those records' values by index and not the whole table.
  SELECT COALESCE(array_agg(me.id), '{}'::uuid[])
  INTO v_scope
  FROM entity_instances.master_entities me
  WHERE me.is_active IS TRUE
    AND me.client_id IN (
      SELECT cid
      FROM tenancy.current_client_ids() AS cid
      WHERE tenancy.has_permission(cid, 'entity.read')
    )
    AND CASE
      WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
        THEN tenancy.has_entity_access(me.id, 'READ')
      ELSE TRUE
    END
    AND (v_domain IS NULL OR me.domain_code = v_domain) AND (p_entity_id IS NULL OR me.id = p_entity_id);

  WITH scoped AS MATERIALIZED (
    SELECT me.id, me.entity_code, me.entity_name, me.domain_code, me.template_id, me.client_id
    FROM entity_instances.master_entities me
    WHERE me.id = ANY(v_scope)
  ),
  resolved AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, snapshot.as_of)
      eav.entity_id,
      eav.attribute_id,
      snapshot.as_of,
      NULLIF(btrim(eav.golden_value), '') AS golden_value
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id
    JOIN (
      VALUES (v_from), (v_to)
    ) AS snapshot(as_of) ON TRUE
    WHERE eav.entity_id = ANY(v_scope)
      AND (((p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59') OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)))
      AND eav.valid_from <= snapshot.as_of
      AND eav.valid_to >= snapshot.as_of
    ORDER BY eav.entity_id, eav.attribute_id, snapshot.as_of, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  required_attr AS (
    SELECT s.id AS entity_id, s.entity_code, s.entity_name, s.domain_code,
           ar.id AS attribute_id, ar.attribute_code, ar.attribute_name
    FROM scoped s
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = s.template_id
     AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar ON ar.id = taa.attribute_id
    WHERE s.template_id IS NOT NULL
    UNION
    SELECT s.id, s.entity_code, s.entity_name, s.domain_code,
           ar.id, ar.attribute_code, ar.attribute_name
    FROM scoped s
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = s.domain_code
     AND ar.is_required IS TRUE
    WHERE s.template_id IS NULL
  ),
  missing AS (
    SELECT r.*
    FROM required_attr r
    LEFT JOIN resolved rv
      ON rv.entity_id = r.entity_id
     AND rv.attribute_id = r.attribute_id
     AND rv.as_of = v_to
     AND rv.golden_value IS NOT NULL
    WHERE rv.entity_id IS NULL
  ),
  value_map AS MATERIALIZED (
    SELECT rv.entity_id,
           jsonb_object_agg(lower(ar.attribute_code), rv.golden_value) AS values
    FROM resolved rv
    JOIN metadata_register.attribute_register ar ON ar.id = rv.attribute_id
    WHERE rv.as_of = v_to
      AND rv.golden_value IS NOT NULL
    GROUP BY rv.entity_id
  ),
  active_rules AS (
    SELECT r.id, r.rule_code, r.rule_name, r.domain_code, r.rule_type, r.rule_severity,
           r.rule_expression, r.rule_description, ar.attribute_code, ar.attribute_name,
           data_quality.apply_compiled_rule(r.id, '{}'::jsonb, v_to) AS probe,
           (ar.attribute_code IS NOT NULL AND data_quality.rule_passes_when_blank(r.rule_expression, ar.attribute_code)) AS passes_when_blank
    FROM data_quality.dq_rules r
    LEFT JOIN metadata_register.attribute_register ar ON ar.id = r.attribute_id
    WHERE r.is_active IS TRUE
      AND (v_domain IS NULL OR r.domain_code IS NULL OR r.domain_code = v_domain)
      AND data_quality.rule_visible_to_caller(r.id)
  ),
  -- Which rule applies to which client's records: decided once per rule and client.
  rule_clients AS MATERIALIZED (
    SELECT aru.id AS rule_id, c.client_id
    FROM active_rules aru
    CROSS JOIN (SELECT DISTINCT client_id FROM scoped) c
    WHERE data_quality.rule_applies_to_client(aru.id, c.client_id)
  ),
  accepted AS (
    SELECT DISTINCT ON (ex.rule_id, ex.entity_id)
           ex.rule_id, ex.entity_id, ex.status, ex.resolution_notes
    FROM data_quality.dq_exceptions ex
    WHERE ex.status IN ('WAIVED', 'FALSE_POSITIVE')
      AND ex.valid_from <= v_to
      AND ex.valid_to >= v_to
      AND ex.entity_id IN (SELECT id FROM scoped)
    ORDER BY ex.rule_id, ex.entity_id, ex.updated_at DESC NULLS LAST, ex.detected_at DESC
  ),
  rule_scope AS MATERIALIZED (
    SELECT aru.id AS rule_id, aru.attribute_code, aru.passes_when_blank, s.id AS entity_id
    FROM active_rules aru
    JOIN scoped s ON s.domain_code = aru.domain_code
    JOIN rule_clients rcl ON rcl.rule_id = aru.id AND rcl.client_id = s.client_id
    WHERE COALESCE((aru.probe->>'evaluated')::boolean, false)
    UNION ALL
    SELECT aru.id, aru.attribute_code, aru.passes_when_blank, s.id
    FROM active_rules aru
    CROSS JOIN scoped s
    JOIN rule_clients rcl ON rcl.rule_id = aru.id AND rcl.client_id = s.client_id
    WHERE aru.domain_code IS NULL
      AND COALESCE((aru.probe->>'evaluated')::boolean, false)
  ),
  rule_checks AS MATERIALIZED (
    SELECT c.rule_id,
           c.entity_id,
           COALESCE((c.result->>'passed')::boolean, false) AS passed,
           c.result->>'message' AS message,
           c.result->>'actualValue' AS actual_value
    FROM (
      SELECT rs.rule_id,
             rs.entity_id,
             CASE
               WHEN rs.attribute_code IS NOT NULL
                AND NOT jsonb_exists(COALESCE(vm.values, '{}'::jsonb), lower(rs.attribute_code))
                AND rs.passes_when_blank
               THEN jsonb_build_object('passed', true, 'evaluated', true, 'message', NULL, 'actualValue', NULL)
               ELSE data_quality.apply_compiled_rule(rs.rule_id, COALESCE(vm.values, '{}'::jsonb), v_to)
             END AS result
      FROM rule_scope rs
      LEFT JOIN value_map vm ON vm.entity_id = rs.entity_id
      WHERE NOT EXISTS (
        SELECT 1 FROM accepted ax
        WHERE ax.rule_id = rs.rule_id AND ax.entity_id = rs.entity_id
      )
      OFFSET 0  -- keeps the rule from being evaluated once per column read from it
    ) c
  ),
  rule_counts AS (
    SELECT rule_id,
           count(*)::int AS entity_count,
           count(*) FILTER (WHERE NOT passed)::int AS failing_count,
           count(*) FILTER (WHERE passed)::int AS passing_count
    FROM rule_checks
    GROUP BY rule_id
  ),
  failing_checks AS MATERIALIZED (
    SELECT rc.rule_id, rc.entity_id, rc.message, rc.actual_value,
           s.entity_code, s.entity_name, s.domain_code
    FROM rule_checks rc
    JOIN scoped s ON s.id = rc.entity_id
    WHERE NOT rc.passed
  ),
  prior_value_map AS MATERIALIZED (
    SELECT rv.entity_id,
           jsonb_object_agg(lower(ar.attribute_code), rv.golden_value) AS values
    FROM resolved rv
    JOIN metadata_register.attribute_register ar ON ar.id = rv.attribute_id
    WHERE v_from <> v_to
      AND rv.as_of = v_from
      AND rv.golden_value IS NOT NULL
    GROUP BY rv.entity_id
  ),
  changed_entities AS (
    SELECT COALESCE(cur.entity_id, prev.entity_id) AS entity_id
    FROM value_map cur
    FULL JOIN prior_value_map prev ON prev.entity_id = cur.entity_id
    WHERE cur.values IS DISTINCT FROM prev.values
  ),
  prior_checks AS (
    SELECT c.rule_id,
           c.entity_id,
           COALESCE((c.result->>'passed')::boolean, false) AS passed,
           c.result->>'actualValue' AS actual_value
    FROM (
      SELECT rs.rule_id,
             rs.entity_id,
             CASE
               WHEN rs.attribute_code IS NOT NULL
                AND NOT jsonb_exists(COALESCE(vm.values, '{}'::jsonb), lower(rs.attribute_code))
                AND rs.passes_when_blank
               THEN jsonb_build_object('passed', true, 'evaluated', true, 'message', NULL, 'actualValue', NULL)
               ELSE data_quality.apply_compiled_rule(rs.rule_id, COALESCE(vm.values, '{}'::jsonb), v_from)
             END AS result
      FROM rule_scope rs
      JOIN changed_entities ce ON ce.entity_id = rs.entity_id
      LEFT JOIN prior_value_map vm ON vm.entity_id = rs.entity_id
      WHERE v_from <> v_to
      OFFSET 0
    ) c
  ),
  rule_shift AS MATERIALIZED (
    SELECT rc.rule_id,
           rc.entity_id,
           s.entity_code,
           s.entity_name,
           s.domain_code,
           pc.passed AS prior_passed,
           rc.passed AS current_passed,
           pc.actual_value AS previous_value,
           rc.actual_value AS current_value
    FROM rule_checks rc
    JOIN prior_checks pc ON pc.rule_id = rc.rule_id AND pc.entity_id = rc.entity_id
    JOIN scoped s ON s.id = rc.entity_id
    WHERE pc.passed <> rc.passed  -- only a changed outcome is ever reported
  ),
  paired AS (
    SELECT entity_id,
           attribute_id,
           max(golden_value) FILTER (WHERE as_of = v_from) AS previous_value,
           max(golden_value) FILTER (WHERE as_of = v_to) AS current_value
    FROM resolved
    GROUP BY entity_id, attribute_id
    HAVING max(golden_value) FILTER (WHERE as_of = v_from)
       IS DISTINCT FROM
       max(golden_value) FILTER (WHERE as_of = v_to)
  ),
  changes AS (
    SELECT p.entity_id,
           s.entity_code,
           s.entity_name,
           s.domain_code,
           ar.attribute_code,
           ar.attribute_name,
           ar.domain_code AS attribute_domain_code,
           p.previous_value,
           p.current_value
    FROM paired p
    JOIN scoped s ON s.id = p.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = p.attribute_id
  ),
  required_values AS (
    SELECT r.entity_id,
           r.entity_code,
           r.entity_name,
           r.domain_code,
           r.attribute_id,
           rv.golden_value,
           fr.golden_value AS previous_value,
           fr.golden_value IS NOT NULL AS present_from,
           rv.golden_value IS NOT NULL AS present_to
    FROM required_attr r
    LEFT JOIN resolved rv
      ON rv.entity_id = r.entity_id
     AND rv.attribute_id = r.attribute_id
     AND rv.as_of = v_to
     AND rv.golden_value IS NOT NULL
    LEFT JOIN resolved fr
      ON fr.entity_id = r.entity_id
     AND fr.attribute_id = r.attribute_id
     AND fr.as_of = v_from
     AND fr.golden_value IS NOT NULL
  ),
  availability_rows AS (
    SELECT ar.attribute_code AS "attributeCode",
           ar.attribute_name AS "attributeName",
           req.domain_code AS "domainCode",
           count(DISTINCT req.entity_id)::int AS "requiredCount",
           count(DISTINCT req.entity_id) FILTER (WHERE req.golden_value IS NULL)::int AS "missingCount",
           round(
             100.0 * count(DISTINCT req.entity_id) FILTER (WHERE req.golden_value IS NOT NULL)
             / NULLIF(count(DISTINCT req.entity_id), 0),
             1
           ) AS "availabilityPercent",
           count(DISTINCT req.entity_id) FILTER (WHERE NOT req.present_from AND req.present_to)::int AS "resolvedCount",
           count(DISTINCT req.entity_id) FILTER (WHERE req.present_from AND NOT req.present_to)::int AS "introducedCount",
           COALESCE(
             jsonb_agg(
               DISTINCT jsonb_build_object(
                 'id', req.entity_id,
                 'entityCode', req.entity_code,
                 'entityName', req.entity_name,
                 'domainCode', req.domain_code
               )
             ) FILTER (WHERE v_lists AND req.golden_value IS NULL),
             '[]'::jsonb
           ) AS "missingEntities",
           COALESCE(
             jsonb_agg(
               DISTINCT jsonb_build_object(
                 'id', req.entity_id,
                 'entityCode', req.entity_code,
                 'entityName', req.entity_name,
                 'domainCode', req.domain_code,
                 'previousValue', NULL,
                 'currentValue', req.golden_value
               )
             ) FILTER (WHERE v_lists AND NOT req.present_from AND req.present_to),
             '[]'::jsonb
           ) AS "resolvedEntities",
           COALESCE(
             jsonb_agg(
               DISTINCT jsonb_build_object(
                 'id', req.entity_id,
                 'entityCode', req.entity_code,
                 'entityName', req.entity_name,
                 'domainCode', req.domain_code,
                 'previousValue', req.previous_value,
                 'currentValue', NULL
               )
             ) FILTER (WHERE v_lists AND req.present_from AND NOT req.present_to),
             '[]'::jsonb
           ) AS "introducedEntities"
    FROM required_values req
    JOIN metadata_register.attribute_register ar ON ar.id = req.attribute_id
    GROUP BY ar.attribute_code, ar.attribute_name, req.domain_code
  ),
  quality_rows AS (
    SELECT aru.id AS "ruleId",
           aru.rule_code AS "ruleCode",
           aru.rule_name AS "ruleName",
           aru.rule_type AS "ruleType",
           aru.rule_severity AS "severity",
           aru.domain_code AS "domainCode",
           aru.rule_expression AS "ruleExpression",
           aru.rule_description AS "ruleDescription",
           aru.attribute_code AS "attributeCode",
           aru.attribute_name AS "attributeName",
           (SELECT count(*)::int FROM accepted ax WHERE ax.rule_id = aru.id) AS "acceptedCount",
           COALESCE((
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', me.id,
                 'entityCode', me.entity_code,
                 'entityName', me.entity_name,
                 'domainCode', me.domain_code,
                 'status', ax.status,
                 'notes', ax.resolution_notes
               )
               ORDER BY me.entity_name
             )
             FROM accepted ax
             JOIN entity_instances.master_entities me ON me.id = ax.entity_id
             WHERE ax.rule_id = aru.id
           ), '[]'::jsonb) AS "acceptedEntities",
           COALESCE((aru.probe->>'evaluated')::boolean, false) AS "evaluated",
           CASE
             WHEN COALESCE((aru.probe->>'evaluated')::boolean, false) THEN NULL
             ELSE aru.probe->>'message'
           END AS "evaluationMessage",
           COALESCE(cnt.entity_count, 0) AS "entityCount",
           COALESCE(cnt.failing_count, 0) AS "failingCount",
           COALESCE(cnt.passing_count, 0) AS "passingCount",
           COALESCE((
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', fc.entity_id,
                 'entityCode', fc.entity_code,
                 'entityName', fc.entity_name,
                 'domainCode', fc.domain_code,
                 'attributeCode', aru.attribute_code,
                 'attributeName', aru.attribute_name,
                 'message', fc.message,
                 'actualValue', fc.actual_value
               )
               ORDER BY fc.entity_name
             )
             FROM failing_checks fc
             WHERE fc.rule_id = aru.id
           ), '[]'::jsonb) AS "failingEntities",
           COALESCE((SELECT count(*)::int FROM rule_shift rs WHERE rs.rule_id = aru.id AND NOT rs.prior_passed AND rs.current_passed), 0) AS "resolvedCount",
           COALESCE((SELECT count(*)::int FROM rule_shift rs WHERE rs.rule_id = aru.id AND rs.prior_passed AND NOT rs.current_passed), 0) AS "introducedCount",
           COALESCE((
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', rs.entity_id,
                 'entityCode', rs.entity_code,
                 'entityName', rs.entity_name,
                 'domainCode', rs.domain_code,
                 'previousValue', rs.previous_value,
                 'currentValue', rs.current_value
               )
               ORDER BY rs.entity_name
             )
             FROM rule_shift rs
             WHERE rs.rule_id = aru.id AND NOT rs.prior_passed AND rs.current_passed
           ), '[]'::jsonb) AS "resolvedEntities",
           COALESCE((
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', rs.entity_id,
                 'entityCode', rs.entity_code,
                 'entityName', rs.entity_name,
                 'domainCode', rs.domain_code,
                 'previousValue', rs.previous_value,
                 'currentValue', rs.current_value
               )
               ORDER BY rs.entity_name
             )
             FROM rule_shift rs
             WHERE rs.rule_id = aru.id AND rs.prior_passed AND NOT rs.current_passed
           ), '[]'::jsonb) AS "introducedEntities"
    FROM active_rules aru
    LEFT JOIN rule_counts cnt ON cnt.rule_id = aru.id
  ),
  trajectory_rows AS (
    SELECT c.attribute_code AS "attributeCode",
           c.attribute_name AS "attributeName",
           c.attribute_domain_code AS "domainCode",
           count(*)::int AS "changeCount",
           jsonb_agg(
             jsonb_build_object(
               'id', c.entity_id,
               'entityCode', c.entity_code,
               'entityName', c.entity_name,
               'domainCode', c.domain_code,
               'previousValue', c.previous_value,
               'currentValue', c.current_value
             )
             ORDER BY c.entity_name
           ) AS "changes"
    FROM changes c
    GROUP BY c.attribute_code, c.attribute_name, c.attribute_domain_code
  ),
  open_source_values AS (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, eav.source_id)
           eav.entity_id,
           eav.attribute_id,
           NULLIF(btrim(eav.golden_value), '') AS golden_value,
           eav.golden_value_numeric,
           eav.precedence_rank,
           eav.is_manual_override,
           eav.override_reason,
           sr.source_code,
           sr.source_name,
           COALESCE(eav.last_received_at, eav.system_from) AS received_at,
           COALESCE(eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge_date), FALSE) AS is_golden
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = ANY(v_scope)
      AND (((p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59') OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)))
      AND eav.valid_from <= v_to
      AND eav.valid_to >= v_to
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
    ORDER BY eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  manual_current AS (
    SELECT DISTINCT ON (entity_id, attribute_id)
           entity_id, attribute_id, golden_value, golden_value_numeric, override_reason
    FROM open_source_values
    WHERE is_manual_override IS TRUE OR source_code = 'MANUAL'
    ORDER BY entity_id, attribute_id, precedence_rank ASC, golden_value
  ),
  priority_current AS (
    SELECT DISTINCT ON (entity_id, attribute_id)
           entity_id, attribute_id, golden_value, golden_value_numeric, source_code, source_name
    FROM open_source_values
    WHERE COALESCE(is_manual_override, false) IS NOT TRUE
      AND source_code IS DISTINCT FROM 'MANUAL'
    ORDER BY entity_id, attribute_id, precedence_rank ASC, golden_value
  ),
  override_matches AS (
    SELECT s.id AS entity_id,
           s.entity_code,
           s.entity_name,
           s.domain_code,
           ar.attribute_code,
           ar.attribute_name,
           m.golden_value AS override_value,
           m.override_reason,
           p.source_code AS priority_source_code,
           p.source_name AS priority_source_name,
           p.golden_value AS priority_value,
           (
             p.entity_id IS NOT NULL
             AND (
               data_quality.values_match(m.golden_value, p.golden_value)
               OR (
                 m.golden_value_numeric IS NOT NULL
                 AND p.golden_value_numeric IS NOT NULL
                 AND m.golden_value_numeric = p.golden_value_numeric
               )
             )
           ) AS ready
    FROM manual_current m
    LEFT JOIN priority_current p
      ON p.entity_id = m.entity_id
     AND p.attribute_id = m.attribute_id
    JOIN scoped s ON s.id = m.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = m.attribute_id
  ),
  entity_missing AS (
    SELECT entity_id,
           count(*)::int AS missing_count,
           jsonb_agg(
             jsonb_build_object(
               'attributeCode', attribute_code,
               'attributeName', attribute_name
             )
             ORDER BY attribute_name
           ) FILTER (WHERE v_entities) AS missing_attributes
    FROM missing
    GROUP BY entity_id
  ),
  entity_required AS (
    SELECT entity_id, count(*)::int AS required_count
    FROM required_attr
    GROUP BY entity_id
  ),
  entity_rules AS (
    SELECT cnt.entity_id,
           cnt.rule_count,
           cnt.failing_count,
           COALESCE(f.failing_rules, '[]'::jsonb) AS failing_rules
    FROM (
      SELECT entity_id,
             count(*)::int AS rule_count,
             count(*) FILTER (WHERE NOT passed)::int AS failing_count
      FROM rule_checks
      GROUP BY entity_id
    ) cnt
    LEFT JOIN (
      SELECT fc.entity_id,
             jsonb_agg(
               jsonb_build_object(
                 'ruleId', aru.id,
                 'ruleCode', aru.rule_code,
                 'ruleName', aru.rule_name,
                 'severity', aru.rule_severity,
                 'attributeCode', aru.attribute_code,
                 'attributeName', aru.attribute_name,
                 'message', fc.message,
                 'actualValue', fc.actual_value
               )
               ORDER BY aru.rule_name
             ) AS failing_rules
      FROM failing_checks fc
      JOIN active_rules aru ON aru.id = fc.rule_id
      WHERE v_entities
      GROUP BY fc.entity_id
    ) f ON f.entity_id = cnt.entity_id
  ),
  entity_accepted AS (
    SELECT ax.entity_id,
           COALESCE(
             jsonb_agg(
               jsonb_build_object(
                 'ruleId', aru.id,
                 'ruleCode', aru.rule_code,
                 'ruleName', aru.rule_name,
                 'severity', aru.rule_severity,
                 'attributeCode', aru.attribute_code,
                 'attributeName', aru.attribute_name,
                 'status', ax.status,
                 'notes', ax.resolution_notes
               )
               ORDER BY aru.rule_name
             ),
             '[]'::jsonb
           ) AS accepted_rules
    FROM accepted ax
    JOIN active_rules aru ON aru.id = ax.rule_id
    GROUP BY ax.entity_id
  ),
  entity_availability_movement AS (
    SELECT entity_id,
           count(*) FILTER (WHERE NOT present_from AND present_to)::int AS resolved_count,
           count(*) FILTER (WHERE present_from AND NOT present_to)::int AS introduced_count
    FROM required_values
    GROUP BY entity_id
  ),
  entity_quality_movement AS (
    SELECT entity_id,
           count(*) FILTER (WHERE NOT prior_passed AND current_passed)::int AS resolved_count,
           count(*) FILTER (WHERE prior_passed AND NOT current_passed)::int AS introduced_count
    FROM rule_shift
    GROUP BY entity_id
  ),
  entity_override_matches AS (
    SELECT entity_id,
           count(*) FILTER (WHERE ready)::int AS match_count,
           count(*)::int AS override_count
    FROM override_matches
    GROUP BY entity_id
  ),
  entity_changes AS (
    SELECT entity_id,
           count(*)::int AS change_count,
           jsonb_agg(
             jsonb_build_object(
               'attributeCode', attribute_code,
               'attributeName', attribute_name,
               'previousValue', previous_value,
               'currentValue', current_value
             )
             ORDER BY attribute_name
           ) FILTER (WHERE v_entities) AS changes
    FROM changes
    GROUP BY entity_id
  ),
  prevailing AS (
    SELECT DISTINCT ON (entity_id, attribute_id)
           entity_id,
           attribute_id,
           source_code,
           golden_value,
           golden_value_numeric,
           received_at
    FROM open_source_values
    ORDER BY entity_id, attribute_id, is_golden DESC, precedence_rank ASC, golden_value
  ),
  fresh_checks AS (
    SELECT p.entity_id,
           (p.received_at::date >= (v_to - 30)) AS passed
    FROM prevailing p
    WHERE p.source_code IS DISTINCT FROM 'DERIVED'
      AND p.source_code IS DISTINCT FROM 'CALCULATED'
  ),
  golden_active AS (
    SELECT DISTINCT ON (entity_id, attribute_id)
           entity_id,
           attribute_id,
           source_code,
           source_name,
           golden_value,
           golden_value_numeric
    FROM open_source_values
    WHERE is_golden
    ORDER BY entity_id, attribute_id, precedence_rank ASC, golden_value
  ),
  consensus_other AS (
    SELECT g.entity_id,
           g.attribute_id,
           g.source_code AS golden_source_code,
           g.source_name AS golden_source_name,
           g.golden_value,
           g.golden_value_numeric,
           o.source_code,
           o.source_name,
           o.golden_value AS other_value,
           COALESCE(
             data_quality.values_match(o.golden_value, g.golden_value)
             OR (
               o.golden_value_numeric IS NOT NULL
               AND g.golden_value_numeric IS NOT NULL
               AND o.golden_value_numeric = g.golden_value_numeric
             ),
             false
           ) AS agrees
    FROM golden_active g
    JOIN open_source_values o
      ON o.entity_id = g.entity_id
     AND o.attribute_id = g.attribute_id
     AND NOT o.is_golden
  ),
  consensus_checks AS (
    SELECT entity_id,
           attribute_id,
           bool_and(agrees) AS passed
    FROM consensus_other
    GROUP BY entity_id, attribute_id
  ),
  consensus_conflict_rows AS (
    SELECT s.id AS entity_id,
           s.entity_code,
           s.entity_name,
           s.domain_code,
           ar.attribute_code,
           ar.attribute_name,
           c.golden_source_code,
           c.golden_source_name,
           c.golden_value,
           c.source_code,
           c.source_name,
           c.other_value
    FROM consensus_other c
    JOIN scoped s ON s.id = c.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = c.attribute_id
    WHERE NOT c.agrees
  ),
  score_by_entity AS (
    SELECT entity_id,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'availability' AND passed), 0)::int AS availability_passing,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'availability'), 0)::int AS availability_applicable,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'quality' AND passed), 0)::int AS quality_passing,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'quality'), 0)::int AS quality_applicable,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'freshness' AND passed), 0)::int AS freshness_passing,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'freshness'), 0)::int AS freshness_applicable,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'consensus' AND passed), 0)::int AS consensus_passing,
           COALESCE(sum(weight) FILTER (WHERE dimension = 'consensus'), 0)::int AS consensus_applicable
    FROM (
      SELECT entity_id, 'availability'::text AS dimension, 1::numeric AS weight, present_to AS passed
      FROM required_values
      UNION ALL
      SELECT rc.entity_id,
             'quality',
             CASE upper(COALESCE(aru.rule_severity, ''))
               WHEN 'CRITICAL' THEN 8
               WHEN 'HIGH' THEN 4
               WHEN 'MEDIUM' THEN 2
               ELSE 1
             END,
             rc.passed
      FROM rule_checks rc
      JOIN active_rules aru ON aru.id = rc.rule_id
      UNION ALL
      SELECT entity_id, 'freshness', 1, passed FROM fresh_checks
      UNION ALL
      SELECT entity_id, 'consensus', 1, passed FROM consensus_checks
    ) facts
    GROUP BY entity_id
  ),
  waived_by_entity AS (
    SELECT ax.entity_id, count(*)::int AS waived
    FROM accepted ax
    JOIN active_rules aru ON aru.id = ax.rule_id
    GROUP BY ax.entity_id
  ),
  type_score_rows AS (
    SELECT s.domain_code,
           count(*)::int AS entity_count,
           COALESCE(sum(sc.availability_passing), 0)::int AS availability_passing,
           COALESCE(sum(sc.availability_applicable), 0)::int AS availability_applicable,
           COALESCE(sum(sc.quality_passing), 0)::int AS quality_passing,
           COALESCE(sum(sc.quality_applicable), 0)::int AS quality_applicable,
           COALESCE(sum(sc.freshness_passing), 0)::int AS freshness_passing,
           COALESCE(sum(sc.freshness_applicable), 0)::int AS freshness_applicable,
           COALESCE(sum(sc.consensus_passing), 0)::int AS consensus_passing,
           COALESCE(sum(sc.consensus_applicable), 0)::int AS consensus_applicable,
           COALESCE(sum(wv.waived), 0)::int AS waived_checks
    FROM scoped s
    LEFT JOIN score_by_entity sc ON sc.entity_id = s.id
    LEFT JOIN waived_by_entity wv ON wv.entity_id = s.id
    GROUP BY s.domain_code
  ),
  entity_rows AS (
    SELECT s.id AS "id",
           s.entity_code AS "entityCode",
           s.entity_name AS "entityName",
           s.domain_code AS "domainCode",
           COALESCE(er.required_count, 0) AS "requiredCount",
           COALESCE(em.missing_count, 0) AS "missingCount",
           CASE
             WHEN COALESCE(er.required_count, 0) = 0 THEN NULL
             ELSE round(100.0 * (er.required_count - COALESCE(em.missing_count, 0)) / er.required_count, 1)
           END AS "availabilityPercent",
           COALESCE(em.missing_attributes, '[]'::jsonb) AS "missingAttributes",
           COALESCE(ru.rule_count, 0) AS "ruleCount",
           COALESCE(ru.failing_count, 0) AS "failingRuleCount",
           CASE
             WHEN COALESCE(ru.rule_count, 0) = 0 THEN NULL
             ELSE round(100.0 * (ru.rule_count - COALESCE(ru.failing_count, 0)) / ru.rule_count, 1)
           END AS "qualityPercent",
           COALESCE(ru.failing_rules, '[]'::jsonb) AS "failingRules",
           COALESCE(ea.accepted_rules, '[]'::jsonb) AS "acceptedRules",
           COALESCE(ec.change_count, 0) AS "changeCount",
           COALESCE(ec.changes, '[]'::jsonb) AS "changes",
           COALESCE(am.resolved_count, 0) AS "availabilityResolvedCount",
           COALESCE(am.introduced_count, 0) AS "availabilityIntroducedCount",
           COALESCE(qm.resolved_count, 0) AS "qualityResolvedCount",
           COALESCE(qm.introduced_count, 0) AS "qualityIntroducedCount",
           COALESCE(om.match_count, 0) AS "overrideMatchCount",
           COALESCE(om.override_count, 0) AS "overrideCount",
           COALESCE(sc.availability_passing, 0) AS "availabilityPassing",
           COALESCE(sc.availability_applicable, 0) AS "availabilityApplicable",
           COALESCE(sc.quality_passing, 0) AS "qualityPassing",
           COALESCE(sc.quality_applicable, 0) AS "qualityApplicable",
           COALESCE(sc.freshness_passing, 0) AS "freshnessPassing",
           COALESCE(sc.freshness_applicable, 0) AS "freshnessApplicable",
           COALESCE(sc.consensus_passing, 0) AS "consensusPassing",
           COALESCE(sc.consensus_applicable, 0) AS "consensusApplicable",
           COALESCE(wv.waived, 0) AS "waivedChecks"
    FROM scoped s
    LEFT JOIN entity_required er ON er.entity_id = s.id
    LEFT JOIN entity_missing em ON em.entity_id = s.id
    LEFT JOIN entity_rules ru ON ru.entity_id = s.id
    LEFT JOIN entity_accepted ea ON ea.entity_id = s.id
    LEFT JOIN entity_changes ec ON ec.entity_id = s.id
    LEFT JOIN entity_availability_movement am ON am.entity_id = s.id
    LEFT JOIN entity_quality_movement qm ON qm.entity_id = s.id
    LEFT JOIN entity_override_matches om ON om.entity_id = s.id
    LEFT JOIN score_by_entity sc ON sc.entity_id = s.id
    LEFT JOIN waived_by_entity wv ON wv.entity_id = s.id
  ),
  summary AS (
    SELECT
      (SELECT count(*)::int FROM scoped) AS entity_count,
      (SELECT count(*)::int FROM required_attr) AS required_slots,
      (SELECT count(*)::int FROM missing) AS missing_slots,
      (SELECT count(DISTINCT entity_id)::int FROM missing) AS entities_missing,
      (SELECT count(*)::int FROM active_rules WHERE COALESCE((probe->>'evaluated')::boolean, false)) AS rules_evaluated,
      (SELECT COALESCE(sum(passing_count), 0)::int FROM rule_counts) AS passing_checks,
      (SELECT COALESCE(sum(failing_count), 0)::int FROM rule_counts) AS failing_checks,
      (SELECT count(DISTINCT entity_id)::int FROM failing_checks) AS entities_failing,
      (SELECT count(DISTINCT attribute_code)::int FROM changes) AS changed_attributes,
      (SELECT count(DISTINCT entity_id)::int FROM changes) AS changed_entities,
      (SELECT count(*)::int FROM changes) AS attribute_changes,
      (SELECT count(*)::int FROM entity_rows
        WHERE "missingCount" = 0 AND "failingRuleCount" = 0 AND "changeCount" = 0 AND "overrideMatchCount" = 0) AS clear_entities,
      (SELECT count(*)::int FROM required_values WHERE NOT present_from AND present_to) AS availability_resolved,
      (SELECT count(*)::int FROM required_values WHERE present_from AND NOT present_to) AS availability_introduced,
      (SELECT count(*)::int FROM rule_shift WHERE NOT prior_passed AND current_passed) AS quality_resolved,
      (SELECT count(*)::int FROM rule_shift WHERE prior_passed AND NOT current_passed) AS quality_introduced,
      (SELECT count(*)::int FROM override_matches WHERE ready) AS override_match_count
  )
  SELECT jsonb_build_object(
    'fromDate', to_char(v_from, 'YYYY-MM-DD'),
    'toDate', to_char(v_to, 'YYYY-MM-DD'),
    'domains', COALESCE((
      SELECT jsonb_agg(domain_code ORDER BY domain_code)
      FROM (
        SELECT DISTINCT domain_code
        FROM entity_instances.master_entities
        WHERE is_active IS TRUE
          AND domain_code IS NOT NULL
          AND client_id IN (
            SELECT cid
            FROM tenancy.current_client_ids() AS cid
            WHERE tenancy.has_permission(cid, 'entity.read')
          )
      ) d
    ), '[]'::jsonb),
    'consensusConflicts', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', entity_id,
          'entityCode', entity_code,
          'entityName', entity_name,
          'domainCode', domain_code,
          'attributeCode', attribute_code,
          'attributeName', attribute_name,
          'goldenSourceCode', golden_source_code,
          'goldenSourceName', golden_source_name,
          'goldenValue', golden_value,
          'sourceCode', source_code,
          'sourceName', source_name,
          'value', other_value
        )
        ORDER BY entity_name, attribute_name, source_name
      )
      FROM consensus_conflict_rows
    ), '[]'::jsonb),
    'scores', (
      SELECT jsonb_build_object(
        'availabilityPassing', COALESCE(sum(availability_passing), 0),
        'availabilityApplicable', COALESCE(sum(availability_applicable), 0),
        'qualityPassing', COALESCE(sum(quality_passing), 0),
        'qualityApplicable', COALESCE(sum(quality_applicable), 0),
        'freshnessPassing', COALESCE(sum(freshness_passing), 0),
        'freshnessApplicable', COALESCE(sum(freshness_applicable), 0),
        'consensusPassing', COALESCE(sum(consensus_passing), 0),
        'consensusApplicable', COALESCE(sum(consensus_applicable), 0),
        'waivedChecks', COALESCE(sum(waived_checks), 0)
      )
      FROM type_score_rows
    ),
    'entityTypeScores', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'domainCode', domain_code,
          'entityCount', entity_count,
          'availabilityPassing', availability_passing,
          'availabilityApplicable', availability_applicable,
          'qualityPassing', quality_passing,
          'qualityApplicable', quality_applicable,
          'freshnessPassing', freshness_passing,
          'freshnessApplicable', freshness_applicable,
          'consensusPassing', consensus_passing,
          'consensusApplicable', consensus_applicable,
          'waivedChecks', waived_checks
        )
        ORDER BY domain_code
      )
      FROM type_score_rows
    ), '[]'::jsonb),
    'summary', (
      SELECT jsonb_build_object(
        'entityCount', entity_count,
        'requiredSlots', required_slots,
        'populatedSlots', required_slots - missing_slots,
        'missingSlots', missing_slots,
        'entitiesMissingRequired', entities_missing,
        'availabilityPercent', CASE
          WHEN required_slots = 0 THEN NULL
          ELSE round(100.0 * (required_slots - missing_slots) / required_slots, 1)
        END,
        'rulesEvaluated', rules_evaluated,
        'passingChecks', passing_checks,
        'failingChecks', failing_checks,
        'entitiesFailingRules', entities_failing,
        'qualityPercent', CASE
          WHEN passing_checks + failing_checks = 0 THEN NULL
          WHEN failing_checks = 0 THEN 100.0
          ELSE least(99.9, round(100.0 * passing_checks / (passing_checks + failing_checks), 1))
        END,
        'changedAttributeCount', changed_attributes,
        'changedEntityCount', changed_entities,
        'attributeChangeCount', attribute_changes,
        'clearEntityCount', clear_entities,
        'availabilityResolvedCount', availability_resolved,
        'availabilityIntroducedCount', availability_introduced,
        'qualityResolvedCount', quality_resolved,
        'qualityIntroducedCount', quality_introduced,
        'overrideMatchCount', override_match_count
      )
      FROM summary
    ),
    'availability', COALESCE((
      SELECT jsonb_agg(to_jsonb(a) ORDER BY a."missingCount" DESC, a."attributeName")
      FROM availability_rows a
    ), '[]'::jsonb),
    'quality', COALESCE((
      SELECT jsonb_agg(to_jsonb(q) ORDER BY q."failingCount" DESC, q."ruleName")
      FROM quality_rows q
    ), '[]'::jsonb),
    'trajectory', COALESCE((
      SELECT jsonb_agg(to_jsonb(t) ORDER BY t."changeCount" DESC, t."attributeName")
      FROM trajectory_rows t
    ), '[]'::jsonb),
    'overrideMatches', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', o.entity_id,
          'entityCode', o.entity_code,
          'entityName', o.entity_name,
          'domainCode', o.domain_code,
          'attributeCode', o.attribute_code,
          'attributeName', o.attribute_name,
          'overrideValue', o.override_value,
          'overrideReason', o.override_reason,
          'prioritySourceCode', o.priority_source_code,
          'prioritySourceName', o.priority_source_name,
          'priorityValue', o.priority_value,
          'ready', o.ready
        )
        ORDER BY o.ready DESC, o.entity_name, o.attribute_name
      )
      FROM override_matches o
    ), '[]'::jsonb),
    'entities', CASE WHEN v_entities THEN COALESCE((
      SELECT jsonb_agg(to_jsonb(e) ORDER BY (e."missingCount" + e."failingRuleCount" + e."changeCount" + e."overrideMatchCount") DESC, e."entityName")
      FROM entity_rows e
      WHERE e."missingCount" > 0 OR e."failingRuleCount" > 0 OR e."changeCount" > 0 OR e."overrideMatchCount" > 0
         OR e."availabilityResolvedCount" > 0 OR e."availabilityIntroducedCount" > 0
         OR e."qualityResolvedCount" > 0 OR e."qualityIntroducedCount" > 0 OR e."overrideCount" > 0
    ), '[]'::jsonb) ELSE '[]'::jsonb END
  )
  INTO v_result;

  RETURN v_result;
END;
$function$;

-- load_batch_quality
CREATE OR REPLACE FUNCTION public.load_batch_quality(p_batch_id uuid, p_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_batch entity_instances.load_batches%ROWTYPE;
  v_as_of DATE;
  v_result JSONB;
BEGIN
    -- A signed-in caller may check only their own client's batches.
    IF NOT tenancy.is_backend_caller()
       AND NOT COALESCE(p_client_id IN (SELECT tenancy.current_client_ids()), FALSE) THEN
        RAISE EXCEPTION 'Batch not found';
    END IF;
  SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id AND client_id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found';
  END IF;
  SELECT GREATEST(v_batch.as_of_date, COALESCE(max(valid_from), v_batch.as_of_date))
    INTO v_as_of
  FROM entity_instances.load_batch_values WHERE batch_id = p_batch_id;

  WITH recs AS MATERIALIZED (
    SELECT r.id, r.domain_code, r.file_code, r.action, r.entity_id,
           COALESCE(me.entity_name, r.entity_name, r.file_code) AS entity_name,
           COALESCE(me.template_id, r.template_id) AS template_id
    FROM entity_instances.load_batch_records r
    LEFT JOIN entity_instances.master_entities me ON me.id = r.entity_id
    WHERE r.batch_id = p_batch_id
  ),
  live AS MATERIALIZED (
    SELECT DISTINCT ON (r.id, eav.attribute_id)
           r.id AS record_id, eav.attribute_id,
           NULLIF(btrim(eav.golden_value), '') AS value,
           eav.precedence_rank, eav.valid_from
    FROM recs r
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = r.entity_id
    WHERE eav.system_to = '9999-12-31 23:59:59'
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
    ORDER BY r.id, eav.attribute_id, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  staged AS MATERIALIZED (
    SELECT DISTINCT ON (v.record_id, v.attribute_id)
           v.id AS value_id, v.record_id, v.attribute_id,
           NULLIF(btrim(COALESCE(v.edited_value, v.proposed_value)), '') AS value,
           v.precedence_rank, v.valid_from,
           (v.origin_row IS NOT NULL AND v.origin_column IS NOT NULL) AS editable
    FROM entity_instances.load_batch_values v
    WHERE v.batch_id = p_batch_id
      AND v.valid_from <= v_as_of
    ORDER BY v.record_id, v.attribute_id, v.valid_from DESC
  ),
  merged AS MATERIALIZED (
    SELECT DISTINCT ON (u.record_id, u.attribute_id)
           u.record_id, u.attribute_id, u.value, u.from_batch
    FROM (
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, TRUE AS from_batch FROM staged
      UNION ALL
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, FALSE FROM live
    ) u
    ORDER BY u.record_id, u.attribute_id, u.precedence_rank ASC, u.valid_from DESC, u.from_batch DESC
  ),
  after_map AS MATERIALIZED (
    SELECT m.record_id, jsonb_object_agg(lower(ar.attribute_code), m.value) AS vals
    FROM merged m
    JOIN metadata_register.attribute_register ar ON ar.id = m.attribute_id
    WHERE m.value IS NOT NULL
    GROUP BY m.record_id
  ),
  before_map AS MATERIALIZED (
    SELECT l.record_id, jsonb_object_agg(lower(ar.attribute_code), l.value) AS vals
    FROM live l
    JOIN metadata_register.attribute_register ar ON ar.id = l.attribute_id
    WHERE l.value IS NOT NULL
    GROUP BY l.record_id
  ),
  outranked AS (
    SELECT s.value_id, s.record_id, s.attribute_id, s.value AS proposed, m.value AS winning
    FROM staged s
    JOIN merged m ON m.record_id = s.record_id AND m.attribute_id = s.attribute_id
    WHERE m.from_batch IS FALSE
      AND s.value IS DISTINCT FROM m.value
  ),
  active_rules AS (
    SELECT r.id, r.rule_code, r.rule_name, r.domain_code, r.rule_severity,
           ar.id AS attribute_id, ar.attribute_code, ar.attribute_name,
           (ar.attribute_code IS NOT NULL AND data_quality.rule_passes_when_blank(r.rule_expression, ar.attribute_code)) AS passes_when_blank,
           data_quality.apply_compiled_rule(r.id, '{}'::jsonb, v_as_of) AS probe
    FROM data_quality.dq_rules r
    LEFT JOIN metadata_register.attribute_register ar ON ar.id = r.attribute_id
    WHERE r.is_active IS TRUE
      AND (r.domain_code IS NULL OR r.domain_code IN (SELECT domain_code FROM recs))
      AND data_quality.rule_applies_to_client(r.id, p_client_id)
  ),
  scope AS MATERIALIZED (
    SELECT aru.*, r.id AS record_id, r.entity_id
    FROM active_rules aru
    JOIN recs r ON aru.domain_code IS NULL OR aru.domain_code = r.domain_code
    WHERE COALESCE((aru.probe->>'evaluated')::boolean, false)
  ),
  accepted AS (
    SELECT DISTINCT ex.rule_id, ex.entity_id
    FROM data_quality.dq_exceptions ex
    WHERE ex.status IN ('WAIVED', 'FALSE_POSITIVE')
      AND ex.valid_from <= v_as_of
      AND ex.valid_to >= v_as_of
      AND ex.entity_id IN (SELECT entity_id FROM recs WHERE entity_id IS NOT NULL)
  ),
  checks AS MATERIALIZED (
    SELECT c.record_id, c.entity_id, c.id AS rule_id, c.rule_code, c.rule_name, c.rule_severity,
           c.attribute_id, c.attribute_code, c.attribute_name,
           COALESCE((c.after_result->>'passed')::boolean, false) AS after_passed,
           c.after_result->>'message' AS message,
           c.after_result->>'actualValue' AS actual_value,
           CASE WHEN c.before_result IS NULL THEN NULL
                ELSE COALESCE((c.before_result->>'passed')::boolean, false) END AS before_passed
    FROM (
      SELECT s.*,
             CASE
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(am.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(am.vals, '{}'::jsonb), v_as_of)
             END AS after_result,
             CASE
               WHEN s.entity_id IS NULL THEN NULL
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(bm.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(bm.vals, '{}'::jsonb), v_as_of)
             END AS before_result
      FROM scope s
      LEFT JOIN after_map am ON am.record_id = s.record_id
      LEFT JOIN before_map bm ON bm.record_id = s.record_id
      WHERE NOT EXISTS (
        SELECT 1 FROM accepted ax WHERE ax.rule_id = s.id AND ax.entity_id = s.entity_id
      )
      OFFSET 0
    ) c
  ),
  failures AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN c.before_passed IS FALSE THEN 'EXISTING' ELSE 'NEW' END AS state,
           st.value_id, COALESCE(st.editable, false) AS editable, st.value AS staged_value
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    LEFT JOIN staged st ON st.record_id = c.record_id AND st.attribute_id = c.attribute_id
    WHERE NOT c.after_passed
  ),
  cleared AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    WHERE c.after_passed AND c.before_passed IS FALSE
  ),
  required_attr AS (
    SELECT r.id AS record_id, ar.id AS attribute_id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = r.template_id AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar ON ar.id = taa.attribute_id
    WHERE r.template_id IS NOT NULL
    UNION
    SELECT r.id, ar.id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = r.domain_code AND ar.is_required IS TRUE
    WHERE r.template_id IS NULL
  ),
  missing AS (
    SELECT ra.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN r.entity_id IS NULL THEN 'NEW' ELSE 'EXISTING' END AS state
    FROM required_attr ra
    JOIN recs r ON r.id = ra.record_id
    LEFT JOIN merged m
      ON m.record_id = ra.record_id AND m.attribute_id = ra.attribute_id AND m.value IS NOT NULL
    WHERE m.record_id IS NULL
  )
  SELECT jsonb_build_object(
    'batchId', p_batch_id,
    'asOf', v_as_of,
    'recordCount', (SELECT count(*) FROM recs),
    'ruleCount', (SELECT count(*) FROM active_rules WHERE COALESCE((probe->>'evaluated')::boolean, false)),
    'summary', jsonb_build_object(
      'newFailures', (SELECT count(*) FROM failures WHERE state = 'NEW'),
      'existingFailures', (SELECT count(*) FROM failures WHERE state = 'EXISTING'),
      'cleared', (SELECT count(*) FROM cleared),
      'missingRequired', (SELECT count(*) FROM missing),
      'blocking', (SELECT count(*) FROM failures WHERE state = 'NEW' AND rule_severity = 'CRITICAL'),
      'outranked', (SELECT count(*) FROM outranked)
    ),
    'failures', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', f.record_id, 'entityId', f.entity_id, 'domainCode', f.domain_code,
        'fileCode', f.file_code, 'entityName', f.entity_name, 'recordAction', f.action,
        'ruleCode', f.rule_code, 'ruleName', f.rule_name, 'severity', f.rule_severity,
        'attributeCode', f.attribute_code, 'attributeName', f.attribute_name,
        'message', f.message, 'actualValue', f.actual_value, 'state', f.state,
        'valueId', f.value_id, 'editable', f.editable, 'stagedValue', f.staged_value
      ) ORDER BY (f.state = 'NEW') DESC,
                 array_position(ARRAY['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']::text[], f.rule_severity::text),
                 f.entity_name, f.rule_code)
      FROM (SELECT * FROM failures ORDER BY (state = 'NEW') DESC, entity_name LIMIT 500) f
    ), '[]'::jsonb),
    'cleared', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', c.record_id, 'domainCode', c.domain_code, 'fileCode', c.file_code,
        'entityName', c.entity_name, 'ruleCode', c.rule_code, 'ruleName', c.rule_name,
        'attributeCode', c.attribute_code
      ) ORDER BY c.entity_name, c.rule_code)
      FROM (SELECT * FROM cleared ORDER BY entity_name LIMIT 200) c
    ), '[]'::jsonb),
    'missing', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', m.record_id, 'domainCode', m.domain_code, 'fileCode', m.file_code,
        'entityName', m.entity_name, 'recordAction', m.action,
        'attributeCode', m.attribute_code, 'attributeName', m.attribute_name, 'state', m.state
      ) ORDER BY m.entity_name, m.attribute_code)
      FROM (SELECT * FROM missing ORDER BY entity_name LIMIT 500) m
    ), '[]'::jsonb),
    'outranked', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'valueId', o.value_id, 'recordId', o.record_id, 'fileCode', r.file_code,
        'entityName', r.entity_name, 'attributeCode', ar.attribute_code,
        'attributeName', ar.attribute_name, 'proposed', o.proposed, 'winning', o.winning
      ) ORDER BY r.entity_name, ar.attribute_code)
      FROM (SELECT * FROM outranked LIMIT 200) o
      JOIN recs r ON r.id = o.record_id
      JOIN metadata_register.attribute_register ar ON ar.id = o.attribute_id
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;


-- ---------------------------------------------------------------------------
-- Rule suggestions are about shared rules
-- ---------------------------------------------------------------------------
--
-- A client changes its own rules in a review (save_dq_rule), so a suggestion
-- is about a shared rule only. A tenant admin may accept one for the whole
-- platform, or for the suggesting client only: a new rule becomes that
-- client's own; a change becomes the client's own copy of the rule, with the
-- shared one switched off for that client; retiring switches the shared rule
-- off for that client.

CREATE OR REPLACE FUNCTION public.dq_attribute_usage(p_attribute_codes TEXT[])
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = metadata_register, compliance, data_quality, public, ops, tenancy, pg_temp
AS $$
    WITH wanted AS (
        SELECT DISTINCT upper(btrim(c)) AS code FROM unnest(COALESCE(p_attribute_codes, '{}')) AS c
        WHERE btrim(c) <> '' LIMIT 40
    ),
    attr AS (
        SELECT w.code, a.id, a.attribute_name, a.is_required, a.is_derived
        FROM wanted AS w
        LEFT JOIN metadata_register.attribute_register AS a ON upper(a.attribute_code) = w.code
    ),
    visible_rules AS (
        SELECT r.id, r.rule_code, r.rule_name, r.is_active, rv.id AS version_id, rv.numerator_attribute_code, rv.denominator_attribute_code,
               rv.group_by_attribute_code, rv.hard_limit_attribute_code
        FROM compliance.rules AS r
        JOIN compliance.rule_versions AS rv ON rv.rule_id = r.id AND rv.system_to IS NULL AND (rv.valid_to IS NULL OR rv.valid_to > CURRENT_DATE)
        WHERE (auth.uid() IS NOT NULL OR ops.is_service_role()) AND (r.client_id IS NULL OR ops.can_see(r.client_id))
    ),
    compliance_use AS (
        SELECT x.code, x.rule_code, x.rule_name, x.is_active, string_agg(DISTINCT x.role, ', ' ORDER BY x.role) AS roles
        FROM (
            SELECT a.code, v.rule_code, v.rule_name, v.is_active, 'measures it' AS role
            FROM attr AS a JOIN visible_rules AS v ON a.code IN (upper(v.numerator_attribute_code), upper(v.denominator_attribute_code), upper(v.hard_limit_attribute_code))
            UNION ALL
            SELECT a.code, v.rule_code, v.rule_name, v.is_active, 'groups by it'
            FROM attr AS a JOIN visible_rules AS v ON a.code = upper(v.group_by_attribute_code)
            UNION ALL
            SELECT a.code, v.rule_code, v.rule_name, v.is_active, 'filters on it'
            FROM attr AS a JOIN visible_rules AS v ON TRUE
            JOIN compliance.rule_conditions AS rc ON rc.rule_version_id = v.version_id AND a.code IN (upper(rc.attribute_code), upper(rc.compare_attribute_code))
            UNION ALL
            SELECT a.code, v.rule_code, v.rule_name, v.is_active, 'adds it up'
            FROM attr AS a JOIN visible_rules AS v ON TRUE
            JOIN compliance.rule_measure_lines AS ml ON ml.rule_version_id = v.version_id
             AND a.code IN (upper(ml.attribute_code), upper(ml.weight_attribute_code), upper(ml.price_attribute_code), upper(ml.pct_attribute_code))
        ) AS x
        GROUP BY x.code, x.rule_code, x.rule_name, x.is_active
    ),
    calc_use AS (
        SELECT a.code, out_attr.attribute_code AS calc_code, out_attr.attribute_name AS calc_name
        FROM attr AS a
        JOIN metadata_register.calc_inputs AS ci ON upper(ci.attribute_code) = a.code
        JOIN metadata_register.calc_definitions AS cd ON cd.id = ci.calc_definition_id
        JOIN metadata_register.attribute_register AS out_attr ON out_attr.id = cd.attribute_id
        GROUP BY a.code, out_attr.attribute_code, out_attr.attribute_name
    ),
    dq_use AS (
        SELECT a.code, d.rule_code, d.rule_name, d.rule_severity, d.is_active
        FROM attr AS a
        JOIN data_quality.dq_rules AS d
          ON d.attribute_id = a.id OR d.rule_expression ~* ('(^|[^a-z0-9_])' || lower(a.code) || '($|[^a-z0-9_])')
        WHERE d.client_id IS NULL OR ops.can_see(d.client_id)
    ),
    narrative_use AS (
        SELECT a.code, n.narrative_code, n.narrative_name
        FROM attr AS a
        JOIN public.narrative_templates AS n
          ON n.is_active AND (n.client_id IS NULL OR ops.can_see(n.client_id))
         AND (COALESCE(n.data_queries::text, '') || ' ' || COALESCE(n.sections::text, '')) ~* ('(^|[^a-z0-9_])' || lower(a.code) || '($|[^a-z0-9_])')
    ),
    template_use AS (
        SELECT a.code, t.template_code, t.template_name, ta.is_required
        FROM attr AS a
        JOIN metadata_register.template_attribute_assignments AS ta ON ta.attribute_id = a.id
        JOIN metadata_register.domain_templates AS t ON t.id = ta.template_id AND t.is_active
          AND (t.client_id IS NULL OR ops.can_see(t.client_id))
    ),
    identifier_use AS (
        SELECT a.code, i.identifier_code, i.identifier_name, i.is_primary
        FROM attr AS a
        JOIN metadata_register.entity_identifier_definitions AS i ON i.is_active AND a.code = ANY (SELECT upper(x) FROM unnest(i.attribute_codes) AS x)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'attributeCode', a.code,
        'attributeName', a.attribute_name,
        'known', a.id IS NOT NULL,
        'derived', COALESCE(a.is_derived, FALSE),
        'compliance', COALESCE((SELECT jsonb_agg(jsonb_build_object('ruleCode', c.rule_code, 'ruleName', c.rule_name, 'active', c.is_active, 'how', c.roles) ORDER BY c.rule_code) FROM compliance_use AS c WHERE c.code = a.code), '[]'::jsonb),
        'calculations', COALESCE((SELECT jsonb_agg(jsonb_build_object('attributeCode', c.calc_code, 'attributeName', c.calc_name) ORDER BY c.calc_code) FROM calc_use AS c WHERE c.code = a.code), '[]'::jsonb),
        'dataQualityRules', COALESCE((SELECT jsonb_agg(jsonb_build_object('ruleCode', d.rule_code, 'ruleName', d.rule_name, 'severity', d.rule_severity, 'active', d.is_active) ORDER BY d.rule_code) FROM dq_use AS d WHERE d.code = a.code), '[]'::jsonb),
        'narratives', COALESCE((SELECT jsonb_agg(jsonb_build_object('narrativeCode', n.narrative_code, 'narrativeName', n.narrative_name) ORDER BY n.narrative_code) FROM narrative_use AS n WHERE n.code = a.code), '[]'::jsonb),
        'templates', COALESCE((SELECT jsonb_agg(jsonb_build_object('templateCode', t.template_code, 'templateName', t.template_name, 'required', t.is_required) ORDER BY t.template_code) FROM template_use AS t WHERE t.code = a.code), '[]'::jsonb),
        'identifiers', COALESCE((SELECT jsonb_agg(jsonb_build_object('identifierCode', i.identifier_code, 'identifierName', i.identifier_name, 'primary', i.is_primary) ORDER BY i.identifier_code) FROM identifier_use AS i WHERE i.code = a.code), '[]'::jsonb),
        'usedBy', (SELECT count(*) FROM compliance_use AS c WHERE c.code = a.code)
                + (SELECT count(*) FROM calc_use AS c WHERE c.code = a.code)
                + (SELECT count(*) FROM narrative_use AS n WHERE n.code = a.code)
                + (SELECT count(*) FROM identifier_use AS i WHERE i.code = a.code)
    ) ORDER BY a.code), '[]'::jsonb)
    FROM attr AS a;
$$;


CREATE OR REPLACE FUNCTION data_quality.dq_rule_suggestion_view(p_row data_quality.dq_rule_suggestions)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', p_row.id,
        'clientId', p_row.client_id,
        'clientName', (SELECT c.client_name FROM tenancy.clients AS c WHERE c.id = p_row.client_id),
        'kind', p_row.kind,
        'ruleCode', p_row.rule_code,
        'ruleName', p_row.rule_name,
        'domainCode', p_row.domain_code,
        'attributeCode', p_row.attribute_code,
        'ruleType', p_row.rule_type,
        'severity', p_row.severity,
        'ruleExpression', p_row.rule_expression,
        'ruleDescription', p_row.rule_description,
        'rationale', p_row.rationale,
        'evidence', p_row.evidence,
        'observed', p_row.observed,
        'status', p_row.status,
        'sourceRunId', p_row.source_run_id,
        'decidedByName', (SELECT pr.display_name FROM tenancy.profiles AS pr WHERE pr.id = p_row.decided_by),
        'decidedAt', p_row.decided_at,
        'decisionNote', p_row.decision_note,
        'createdAt', p_row.created_at,
        'updatedAt', p_row.updated_at,
        -- What the rule is today, so the change can be read against it.
        'current', (SELECT jsonb_build_object('ruleName', d.rule_name, 'severity', d.rule_severity, 'ruleExpression', d.rule_expression,
                                              'ruleDescription', d.rule_description, 'active', d.is_active)
                    FROM data_quality.dq_rules AS d WHERE d.rule_code = p_row.rule_code AND d.client_id IS NULL),
        'canDecide', tenancy.is_tenant_admin()
    );
$$;


CREATE OR REPLACE FUNCTION public.dq_rule_suggest(
    p_kind TEXT,
    p_rule_code TEXT,
    p_rationale TEXT,
    p_rule_name TEXT DEFAULT NULL,
    p_domain_code TEXT DEFAULT NULL,
    p_attribute_code TEXT DEFAULT NULL,
    p_rule_type TEXT DEFAULT NULL,
    p_severity TEXT DEFAULT NULL,
    p_rule_expression TEXT DEFAULT NULL,
    p_rule_description TEXT DEFAULT NULL,
    p_evidence JSONB DEFAULT '[]',
    p_observed JSONB DEFAULT '{}',
    p_source_run_id UUID DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_clients UUID[];
    v_client UUID;
    v_kind TEXT := upper(btrim(COALESCE(p_kind, '')));
    v_code TEXT := upper(btrim(COALESCE(p_rule_code, '')));
    v_rule data_quality.dq_rules;
    v_row data_quality.dq_rule_suggestions;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to suggest a rule change' USING ERRCODE = '42501';
    END IF;
    SELECT array_agg(DISTINCT c) INTO v_clients FROM tenancy.current_client_ids() AS c;
    IF COALESCE(cardinality(v_clients), 0) <> 1 THEN
        RAISE EXCEPTION 'A suggestion is filed for one client; choose the client first' USING ERRCODE = '22023';
    END IF;
    v_client := v_clients[1];
    IF NOT (tenancy.has_permission(v_client, 'dq.manage') OR tenancy.has_permission(v_client, 'entity.write')) THEN
        RAISE EXCEPTION 'Suggesting a rule change needs dq.manage or entity.write' USING ERRCODE = '42501';
    END IF;
    IF v_kind NOT IN ('NEW_RULE', 'CHANGE_RULE', 'RETIRE_RULE') THEN
        RAISE EXCEPTION 'kind is NEW_RULE, CHANGE_RULE or RETIRE_RULE' USING ERRCODE = '22023';
    END IF;
    IF v_code !~ '^[A-Z][A-Z0-9_]{1,99}$' THEN
        RAISE EXCEPTION 'A rule code starts with a letter and uses letters, digits and underscores' USING ERRCODE = '22023';
    END IF;
    IF btrim(COALESCE(p_rationale, '')) = '' THEN
        RAISE EXCEPTION 'Say why the rule should change' USING ERRCODE = '22023';
    END IF;
    -- A suggestion is about a shared rule. The client's own rules are changed in a review, not suggested.
    IF EXISTS (SELECT 1 FROM data_quality.dq_rules WHERE rule_code = v_code AND client_id = v_client) THEN
        RAISE EXCEPTION '% is this client''s own rule: propose the change to it with save_dq_rule instead', v_code USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_rule FROM data_quality.dq_rules WHERE rule_code = v_code AND client_id IS NULL;
    IF v_kind = 'NEW_RULE' THEN
        IF FOUND THEN
            RAISE EXCEPTION 'There is already a rule %; suggest a change to it instead', v_code USING ERRCODE = '22023';
        END IF;
        IF btrim(COALESCE(p_rule_expression, '')) = '' OR btrim(COALESCE(p_domain_code, '')) = '' OR btrim(COALESCE(p_rule_name, '')) = '' THEN
            RAISE EXCEPTION 'A new rule needs a name, an entity type and an expression' USING ERRCODE = '22023';
        END IF;
    ELSIF NOT FOUND THEN
        RAISE EXCEPTION 'There is no rule %', v_code USING ERRCODE = 'P0002';
    END IF;
    IF p_severity IS NOT NULL AND upper(p_severity) NOT IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW') THEN
        RAISE EXCEPTION 'severity is CRITICAL, HIGH, MEDIUM or LOW' USING ERRCODE = '22023';
    END IF;
    IF p_rule_type IS NOT NULL AND upper(p_rule_type) NOT IN ('COMPLETENESS', 'VALIDITY', 'CONSISTENCY', 'TIMELINESS', 'UNIQUENESS') THEN
        RAISE EXCEPTION 'ruleType is COMPLETENESS, VALIDITY, CONSISTENCY, TIMELINESS or UNIQUENESS' USING ERRCODE = '22023';
    END IF;

    UPDATE data_quality.dq_rule_suggestions
       SET rule_name = p_rule_name, domain_code = p_domain_code, attribute_code = p_attribute_code, rule_type = upper(p_rule_type),
           severity = upper(p_severity), rule_expression = p_rule_expression, rule_description = p_rule_description,
           rationale = btrim(p_rationale), evidence = COALESCE(p_evidence, '[]'::jsonb), observed = COALESCE(p_observed, '{}'::jsonb),
           suggested_by = auth.uid(), source_run_id = COALESCE(p_source_run_id, source_run_id), updated_at = NOW()
     WHERE client_id = v_client AND kind = v_kind AND rule_code = v_code AND status = 'OPEN'
    RETURNING * INTO v_row;
    IF NOT FOUND THEN
        INSERT INTO data_quality.dq_rule_suggestions (client_id, kind, rule_code, rule_name, domain_code, attribute_code, rule_type, severity,
                                                      rule_expression, rule_description, rationale, evidence, observed, suggested_by, source_run_id)
        VALUES (v_client, v_kind, v_code, p_rule_name, p_domain_code, p_attribute_code, upper(p_rule_type), upper(p_severity),
                p_rule_expression, p_rule_description, btrim(p_rationale), COALESCE(p_evidence, '[]'::jsonb), COALESCE(p_observed, '{}'::jsonb),
                auth.uid(), p_source_run_id)
        RETURNING * INTO v_row;
    END IF;
    RETURN data_quality.dq_rule_suggestion_view(v_row);
END;
$$;


DROP FUNCTION IF EXISTS public.dq_rule_suggestion_decide(UUID, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.dq_rule_suggestion_decide(p_id UUID, p_outcome TEXT, p_note TEXT DEFAULT NULL, p_for TEXT DEFAULT 'SHARED')
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_row data_quality.dq_rule_suggestions;
    v_outcome TEXT := upper(btrim(COALESCE(p_outcome, '')));
    v_for TEXT := upper(btrim(COALESCE(p_for, 'SHARED')));
    v_shared data_quality.dq_rules;
    v_attribute UUID;
    v_rule UUID;
    v_code TEXT;
BEGIN
    IF NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'A suggestion is about a shared rule, so only a tenant admin decides it' USING ERRCODE = '42501';
    END IF;
    IF v_outcome NOT IN ('ACCEPTED', 'DECLINED') THEN
        RAISE EXCEPTION 'A suggestion is accepted or declined' USING ERRCODE = '22023';
    END IF;
    IF v_for NOT IN ('SHARED', 'CLIENT') THEN
        RAISE EXCEPTION 'Accept a suggestion for SHARED (every client) or CLIENT (the client that made it)' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_row FROM data_quality.dq_rule_suggestions WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Suggestion was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.status <> 'OPEN' THEN
        RAISE EXCEPTION 'This suggestion has already been decided' USING ERRCODE = '22023';
    END IF;

    IF v_outcome = 'ACCEPTED' THEN
        IF v_row.attribute_code IS NOT NULL THEN
            SELECT id INTO v_attribute FROM metadata_register.attribute_register
            WHERE upper(attribute_code) = upper(v_row.attribute_code) AND (client_id IS NULL OR client_id = v_row.client_id)
            ORDER BY client_id NULLS LAST LIMIT 1;
        END IF;
        SELECT * INTO v_shared FROM data_quality.dq_rules WHERE rule_code = v_row.rule_code AND client_id IS NULL;
        IF v_row.kind <> 'NEW_RULE' AND v_shared.id IS NULL THEN
            RAISE EXCEPTION 'The rule % is no longer there', v_row.rule_code USING ERRCODE = 'P0002';
        END IF;

        IF v_row.kind = 'NEW_RULE' THEN
            INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression, rule_description)
            VALUES (CASE WHEN v_for = 'CLIENT' THEN v_row.client_id END, v_row.rule_code, v_row.rule_name, v_row.domain_code, v_attribute,
                    COALESCE(v_row.rule_type, 'VALIDITY'), COALESCE(v_row.severity, 'MEDIUM'), v_row.rule_expression, v_row.rule_description)
            RETURNING id INTO v_rule;
        ELSIF v_for = 'SHARED' AND v_row.kind = 'CHANGE_RULE' THEN
            UPDATE data_quality.dq_rules
               SET rule_name = COALESCE(v_row.rule_name, rule_name),
                   rule_severity = COALESCE(v_row.severity, rule_severity),
                   rule_type = COALESCE(v_row.rule_type, rule_type),
                   rule_expression = COALESCE(NULLIF(btrim(v_row.rule_expression), ''), rule_expression),
                   rule_description = COALESCE(v_row.rule_description, rule_description),
                   updated_at = NOW()
             WHERE id = v_shared.id
            RETURNING id INTO v_rule;
        ELSIF v_for = 'SHARED' THEN
            UPDATE data_quality.dq_rules SET is_active = FALSE, updated_at = NOW() WHERE id = v_shared.id RETURNING id INTO v_rule;
        ELSE
            -- For the suggesting client only: the shared rule stops checking its records...
            INSERT INTO data_quality.client_rule_settings (client_id, rule_id, is_active, reason, updated_by, updated_at)
            VALUES (v_row.client_id, v_shared.id, FALSE, COALESCE(NULLIF(btrim(COALESCE(p_note, '')), ''), v_row.rationale), auth.uid(), NOW())
            ON CONFLICT (client_id, rule_id) DO UPDATE SET is_active = FALSE, reason = EXCLUDED.reason, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
            v_rule := v_shared.id;
            -- ...and a change becomes the client's own version of it.
            IF v_row.kind = 'CHANGE_RULE' THEN
                v_code := left(v_shared.rule_code, 94) || '_OWN';
                INSERT INTO data_quality.dq_rules (client_id, rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression, rule_description,
                                                   threshold_value, is_active, auto_remediate)
                VALUES (v_row.client_id, v_code, COALESCE(v_row.rule_name, v_shared.rule_name), v_shared.domain_code, v_shared.attribute_id,
                        COALESCE(v_row.rule_type, v_shared.rule_type), COALESCE(v_row.severity, v_shared.rule_severity),
                        COALESCE(NULLIF(btrim(v_row.rule_expression), ''), v_shared.rule_expression), COALESCE(v_row.rule_description, v_shared.rule_description),
                        v_shared.threshold_value, TRUE, v_shared.auto_remediate)
                ON CONFLICT DO NOTHING
                RETURNING id INTO v_rule;
                IF v_rule IS NULL THEN
                    RAISE EXCEPTION 'The client already has a rule %; change that one instead', v_code USING ERRCODE = '23505';
                END IF;
            END IF;
        END IF;
    END IF;

    UPDATE data_quality.dq_rule_suggestions
       SET status = v_outcome, decided_by = auth.uid(), decided_at = NOW(),
           decision_note = NULLIF(btrim(COALESCE(p_note, '') || CASE WHEN v_outcome = 'ACCEPTED' AND v_for = 'CLIENT' THEN ' (for this client only)' ELSE '' END), ''),
           rule_id = v_rule, updated_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN data_quality.dq_rule_suggestion_view(v_row);
END;
$$;
REVOKE ALL ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT, TEXT) TO authenticated;
