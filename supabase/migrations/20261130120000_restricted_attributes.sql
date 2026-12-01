-- Restricted attributes, and the permissions KYC and AML work needs.
--
-- Some values must be read only by the people allowed to: a party's date of
-- birth, ID number, address or tax id, and the details of a suspicious activity
-- report (docs/INVESTOR_KYC_AML.md, sections 6 and 7). Until now any member who
-- could read a record could read every value on it.
--
-- What changes:
--
-- 1. Permissions kyc.read, kyc.manage, kyc.approve, kyc.pii.read and kyc.sar,
--    two shared roles that carry them (Compliance, and Money laundering
--    reporting officer), and kyc.read / kyc.manage on the existing roles.
--
-- 2. attribute_register.restricted_permission names the permission a person
--    needs, in the record's client, to read or write the attribute's values.
--    Null (every attribute today) means no restriction, so nothing reads
--    differently until an attribute is marked. Which attributes are restricted
--    is data, set by a migration or a seed; only a tenant admin may change it
--    on a live database.
--
-- 3. A restrictive policy on golden_master.entity_attribute_values and on
--    entity_instances.source_attribute_values. Every signed-in read goes
--    through them: PostgREST, the read projections and public views (all
--    security_invoker), golden_master.winning_attribute_values and every other
--    SECURITY INVOKER reader. A value a caller may not read is simply not
--    there for them, and they cannot write one either.
--    The policy costs one array check per row: the list of restricted
--    attributes the caller lacks is worked out once per statement, and the
--    exact per-client check runs only on rows of those attributes.
--
-- 4. The assistant never reads a restricted value, whoever it acts for. Its
--    clients send the header X-Tapestrai-Reader: assistant, and the policy
--    treats every restricted attribute as hidden for that request. A person
--    who sends the header only hides more from themselves.
--
-- 5. SECURITY DEFINER functions read past row security, so the ones that hand
--    values back mask their result with golden_master.mask_restricted: the
--    data quality dashboard and its drill-downs, the rule preview, stale
--    values, the sources explanation, the calculation tree, the batch
--    quality check and re-resolving a golden source. They still evaluate on the real values, so counts and
--    pass or fail are unchanged; only the values shown become "[restricted]".
--    A workflow started by a value change never copies a restricted value into
--    its run. npm run guard:db fails on a new definer reader that does neither
--    (scripts/guard/restricted-readers.json).
--
-- 6. public.restricted_attributes() and public.restricted_values() let a
--    screen say "Restricted" and whether a value is on file, with the last four
--    characters of a long text value, instead of showing a blank a person
--    might fill in again.
--
-- Function bodies replaced below are the ones in force on hosted on
-- 2026-11-30 (pg_get_functiondef), changed only where marked "restricted".

-- ============================================================
-- 1. Permissions and roles
-- ============================================================

INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('kyc.read', 'See investors'' KYC and AML standing, cases, parties and alerts'),
    ('kyc.manage', 'Add parties and roles, verify and waive evidence, and start a KYC case'),
    ('kyc.approve', 'Be named as an approver of KYC case decisions and screening dispositions'),
    ('kyc.pii.read', 'Read and write restricted identity details: date of birth, ID number, address, tax id'),
    ('kyc.sar', 'Read and write suspicious activity report details and escalated AML alerts')
ON CONFLICT (permission_code) DO UPDATE SET description = EXCLUDED.description;

INSERT INTO tenancy.roles (client_id, role_code, role_name, description, is_system_role) VALUES
    (NULL, 'COMPLIANCE', 'Compliance', 'Runs KYC and AML: reads and approves cases and dispositions, and reads restricted identity details', TRUE),
    (NULL, 'MLRO', 'Money laundering reporting officer', 'Compliance, plus suspicious activity reports and escalated AML alerts', TRUE)
ON CONFLICT (role_code) WHERE client_id IS NULL DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
    ('COMPLIANCE', 'kyc.read'), ('COMPLIANCE', 'kyc.manage'), ('COMPLIANCE', 'kyc.approve'), ('COMPLIANCE', 'kyc.pii.read'),
    ('MLRO', 'kyc.read'), ('MLRO', 'kyc.manage'), ('MLRO', 'kyc.approve'), ('MLRO', 'kyc.pii.read'), ('MLRO', 'kyc.sar'),
    ('CLIENT_ADMIN', 'kyc.read'), ('CLIENT_ADMIN', 'kyc.manage'),
    ('DATA_STEWARD', 'kyc.read'), ('DATA_STEWARD', 'kyc.manage'),
    ('ANALYST', 'kyc.read')
) AS g(role_code, permission_code)
JOIN tenancy.roles r ON r.role_code = g.role_code AND r.client_id IS NULL
JOIN tenancy.permissions p ON p.permission_code = g.permission_code
ON CONFLICT DO NOTHING;

-- ============================================================
-- 2. Which attributes are restricted
-- ============================================================

ALTER TABLE metadata_register.attribute_register
    ADD COLUMN IF NOT EXISTS restricted_permission VARCHAR(150)
        REFERENCES tenancy.permissions (permission_code) ON UPDATE CASCADE;
COMMENT ON COLUMN metadata_register.attribute_register.restricted_permission IS
    'The permission a person needs, in the record''s client, to read or write this attribute''s values. Null: no restriction. Set by a migration or seed; only a tenant admin may change it on a live database.';

CREATE INDEX IF NOT EXISTS attribute_register_restricted
    ON metadata_register.attribute_register (id)
    WHERE restricted_permission IS NOT NULL;

-- Lifting a restriction would show every value of the attribute to everyone who
-- can read the record, so a signed-in steward may not do it, nor add one.
CREATE OR REPLACE FUNCTION metadata_register.guard_restricted_permission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
BEGIN
    IF tenancy.is_backend_caller() OR tenancy.is_tenant_admin() THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'INSERT' AND NEW.restricted_permission IS NOT NULL
       OR TG_OP = 'UPDATE' AND NEW.restricted_permission IS DISTINCT FROM OLD.restricted_permission THEN
        RAISE EXCEPTION 'Only a tenant admin can change which permission an attribute''s values need (%).', NEW.attribute_code
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_restricted_permission ON metadata_register.attribute_register;
CREATE TRIGGER trg_guard_restricted_permission
    BEFORE INSERT OR UPDATE OF restricted_permission ON metadata_register.attribute_register
    FOR EACH ROW EXECUTE FUNCTION metadata_register.guard_restricted_permission();

-- ============================================================
-- 3. Who may read a restricted value
-- ============================================================

-- TRUE when the request comes from the assistant. Its clients send
-- X-Tapestrai-Reader: assistant (PostgREST hands request headers over as
-- request.headers, lower-cased). Sending it can only hide values, never show them.
CREATE OR REPLACE FUNCTION golden_master.read_by_assistant()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_temp
AS $$
    SELECT COALESCE(
        NULLIF(current_setting('request.headers', TRUE), '')::jsonb ->> 'x-tapestrai-reader',
        ''
    ) = 'assistant';
$$;
COMMENT ON FUNCTION golden_master.read_by_assistant() IS
    'TRUE when the request carries X-Tapestrai-Reader: assistant. The assistant never reads a restricted value.';

-- The restricted attributes the caller may not read in at least one of the
-- clients this session sees: the policy's cheap first test, worked out once per
-- statement. Empty for a backend caller and while nothing is restricted.
CREATE OR REPLACE FUNCTION golden_master.hidden_attribute_ids()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_ids uuid[];
BEGIN
    IF tenancy.is_backend_caller() THEN
        RETURN '{}'::uuid[];
    END IF;
    IF golden_master.read_by_assistant() THEN
        SELECT array_agg(ar.id) INTO v_ids
        FROM metadata_register.attribute_register ar
        WHERE ar.restricted_permission IS NOT NULL;
    ELSE
        SELECT array_agg(ar.id) INTO v_ids
        FROM metadata_register.attribute_register ar
        WHERE ar.restricted_permission IS NOT NULL
          AND EXISTS (
              SELECT 1
              FROM tenancy.current_client_ids() AS c(client_id)
              WHERE NOT tenancy.has_permission(c.client_id, ar.restricted_permission)
          );
    END IF;
    RETURN COALESCE(v_ids, '{}'::uuid[]);
END;
$$;
COMMENT ON FUNCTION golden_master.hidden_attribute_ids() IS
    'Restricted attributes the caller lacks the permission for in at least one client this session sees (all of them for the assistant). The restricted-value policy''s first test.';

-- The exact test for one value: may the caller read this attribute's values in
-- this client? TRUE for an attribute with no restriction.
CREATE OR REPLACE FUNCTION golden_master.restricted_value_readable(p_client_id uuid, p_attribute_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN tenancy.is_backend_caller() THEN TRUE
        ELSE COALESCE((
            SELECT NOT golden_master.read_by_assistant()
                   AND tenancy.has_permission(p_client_id, ar.restricted_permission)
            FROM metadata_register.attribute_register ar
            WHERE ar.id = p_attribute_id
              AND ar.restricted_permission IS NOT NULL
        ), TRUE)
    END;
$$;
COMMENT ON FUNCTION golden_master.restricted_value_readable(uuid, uuid) IS
    'TRUE when the caller may read and write values of the attribute in the client: always for an unrestricted attribute, else when they hold its restricted_permission there and are not the assistant.';

-- The same, for a table that carries the record but not its client.
CREATE OR REPLACE FUNCTION golden_master.restricted_value_readable_for_record(p_entity_id uuid, p_attribute_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = golden_master, entity_instances, pg_temp
AS $$
    SELECT golden_master.restricted_value_readable(entity_instances.record_client_id(p_entity_id), p_attribute_id);
$$;

REVOKE ALL ON FUNCTION golden_master.hidden_attribute_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.restricted_value_readable(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.restricted_value_readable_for_record(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.read_by_assistant() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.hidden_attribute_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.restricted_value_readable(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.restricted_value_readable_for_record(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.read_by_assistant() TO authenticated, service_role;

-- ============================================================
-- 4. The policies
-- ============================================================

DROP POLICY IF EXISTS "Restricted values need their permission" ON golden_master.entity_attribute_values;
CREATE POLICY "Restricted values need their permission"
    ON golden_master.entity_attribute_values
    AS RESTRICTIVE
    FOR ALL
    TO authenticated
    USING (attribute_id <> ALL ((SELECT golden_master.hidden_attribute_ids())::uuid[])
           OR golden_master.restricted_value_readable(client_id, attribute_id))
    WITH CHECK (attribute_id <> ALL ((SELECT golden_master.hidden_attribute_ids())::uuid[])
           OR golden_master.restricted_value_readable(client_id, attribute_id));

DROP POLICY IF EXISTS "Restricted values need their permission" ON entity_instances.source_attribute_values;
CREATE POLICY "Restricted values need their permission"
    ON entity_instances.source_attribute_values
    AS RESTRICTIVE
    FOR ALL
    TO authenticated
    USING (attribute_id <> ALL ((SELECT golden_master.hidden_attribute_ids())::uuid[])
           OR golden_master.restricted_value_readable_for_record(entity_id, attribute_id))
    WITH CHECK (attribute_id <> ALL ((SELECT golden_master.hidden_attribute_ids())::uuid[])
           OR golden_master.restricted_value_readable_for_record(entity_id, attribute_id));

-- ============================================================
-- 5. Masking what definer functions hand back
-- ============================================================

-- One part of a result. Inside an object whose attributeCode is hidden, or
-- below one, or everywhere when the result is about a hidden attribute, every
-- value field reads "[restricted]". A "values" object keyed by attribute code
-- (the rule preview's columns) has its hidden keys masked.
CREATE OR REPLACE FUNCTION golden_master.mask_restricted_walk(p_part jsonb, p_hidden text[], p_masked boolean)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_temp
AS $$
DECLARE
    v_masked boolean := p_masked;
    v_out jsonb;
    v_key text;
    v_value jsonb;
BEGIN
    CASE jsonb_typeof(p_part)
    WHEN 'array' THEN
        SELECT COALESCE(jsonb_agg(golden_master.mask_restricted_walk(e, p_hidden, p_masked) ORDER BY i), '[]'::jsonb)
          INTO v_out
        FROM jsonb_array_elements(p_part) WITH ORDINALITY AS a(e, i);
        RETURN v_out;
    WHEN 'object' THEN
        IF NOT v_masked AND lower(p_part ->> 'attributeCode') = ANY (p_hidden) THEN
            v_masked := TRUE;
        END IF;
        v_out := '{}'::jsonb;
        FOR v_key, v_value IN SELECT key, value FROM jsonb_each(p_part) LOOP
            IF v_masked
               AND v_key IN ('value', 'actualValue', 'currentValue', 'previousValue', 'goldenValue', 'overrideValue', 'priorityValue', 'resolvedValue')
               AND jsonb_typeof(v_value) <> 'null' THEN
                v_value := to_jsonb('[restricted]'::text);
            ELSIF v_key = 'values' AND jsonb_typeof(v_value) = 'object' THEN
                SELECT COALESCE(jsonb_object_agg(k, CASE WHEN v_masked OR lower(k) = ANY (p_hidden) THEN to_jsonb('[restricted]'::text) ELSE v END), '{}'::jsonb)
                  INTO v_value
                FROM jsonb_each(v_value) AS x(k, v);
            ELSIF jsonb_typeof(v_value) IN ('object', 'array') THEN
                v_value := golden_master.mask_restricted_walk(v_value, p_hidden, v_masked);
            END IF;
            v_out := v_out || jsonb_build_object(v_key, v_value);
        END LOOP;
        RETURN v_out;
    ELSE
        RETURN p_part;
    END CASE;
END;
$$;

-- A definer function's result as the caller may see it. p_attribute_code names
-- the attribute the whole result is about, when it is about one. Returns the
-- result untouched, at no cost, while the caller may read every restricted
-- attribute (and while none exists).
CREATE OR REPLACE FUNCTION golden_master.mask_restricted(p_result jsonb, p_attribute_code text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, pg_temp
AS $$
DECLARE
    v_hidden text[];
BEGIN
    IF p_result IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT array_agg(lower(ar.attribute_code)) INTO v_hidden
    FROM metadata_register.attribute_register ar
    WHERE ar.id = ANY (golden_master.hidden_attribute_ids());
    IF v_hidden IS NULL THEN
        RETURN p_result;
    END IF;
    RETURN golden_master.mask_restricted_walk(p_result, v_hidden, COALESCE(lower(p_attribute_code) = ANY (v_hidden), FALSE));
END;
$$;
COMMENT ON FUNCTION golden_master.mask_restricted(jsonb, text) IS
    'A SECURITY DEFINER reader''s result with every value of an attribute the caller may not read shown as "[restricted]". Call it on what the function returns.';

REVOKE ALL ON FUNCTION golden_master.mask_restricted(jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION golden_master.mask_restricted_walk(jsonb, text[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.mask_restricted(jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION golden_master.mask_restricted_walk(jsonb, text[], boolean) TO authenticated, service_role;

-- ============================================================
-- 6. What a screen needs to say "Restricted"
-- ============================================================

-- Every restricted attribute, and whether the caller may read it.
CREATE OR REPLACE FUNCTION public.restricted_attributes()
RETURNS TABLE (attribute_code text, attribute_name text, domain_code text, permission_code text, permission_description text, readable boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = golden_master, metadata_register, tenancy, pg_temp
AS $$
    WITH hidden AS (SELECT golden_master.hidden_attribute_ids() AS ids)
    SELECT ar.attribute_code::text, ar.attribute_name::text, ar.domain_code::text,
           ar.restricted_permission::text, p.description::text,
           NOT (ar.id = ANY (hidden.ids))
    FROM metadata_register.attribute_register ar
    JOIN tenancy.permissions p ON p.permission_code = ar.restricted_permission
    CROSS JOIN hidden
    WHERE ar.restricted_permission IS NOT NULL
    ORDER BY ar.domain_code, ar.attribute_code;
$$;
COMMENT ON FUNCTION public.restricted_attributes() IS
    'Each restricted attribute with the permission it needs and whether the caller holds it.';

-- For the records given (at most 500, only those the caller may read): which
-- restricted values the caller may not read are on file, at the dates given,
-- with the last four characters of a text value of eight or more. The
-- assistant gets no hint.
CREATE OR REPLACE FUNCTION public.restricted_values(
    p_entity_ids uuid[],
    p_as_of date DEFAULT NULL,
    p_knowledge timestamptz DEFAULT NULL
)
RETURNS TABLE (entity_id uuid, attribute_code text, has_value boolean, hint text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = golden_master, entity_instances, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_hidden uuid[] := golden_master.hidden_attribute_ids();
    v_ids uuid[];
    v_hint boolean := NOT golden_master.read_by_assistant();
BEGIN
    IF cardinality(v_hidden) = 0 OR COALESCE(cardinality(p_entity_ids), 0) = 0 THEN
        RETURN;
    END IF;
    SELECT array_agg(e) INTO v_ids
    FROM unnest(p_entity_ids[1:500]) AS e
    WHERE tenancy.has_entity_access(e, 'READ');
    IF v_ids IS NULL THEN
        RETURN;
    END IF;
    RETURN QUERY
    SELECT w.entity_id,
           ar.attribute_code::text,
           TRUE,
           CASE WHEN v_hint AND ar.data_type IN ('STRING', 'TEXT') AND length(btrim(w.golden_value)) >= 8
                THEN right(btrim(w.golden_value), 4) END
    FROM golden_master.winning_attribute_values(v_ids, v_hidden, COALESCE(p_as_of, CURRENT_DATE), COALESCE(p_knowledge, clock_timestamp()), TRUE) AS w
    JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id
    WHERE NOT golden_master.restricted_value_readable(entity_instances.record_client_id(w.entity_id), w.attribute_id);
END;
$$;
COMMENT ON FUNCTION public.restricted_values(uuid[], date, timestamptz) IS
    'Which restricted values the caller may not read are on file for the records, with the last four characters of a long text value, so a screen can say "Restricted" instead of a blank.';

REVOKE ALL ON FUNCTION public.restricted_attributes() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restricted_values(uuid[], date, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restricted_attributes() TO authenticated;
GRANT EXECUTE ON FUNCTION public.restricted_values(uuid[], date, timestamptz) TO authenticated;

-- ============================================================
-- 7. Definer readers mask what they return (bodies as on hosted)
-- ============================================================

-- The sources explanation: its candidates are values of one attribute.
CREATE OR REPLACE FUNCTION golden_master.explain_golden_source(p_entity_id uuid, p_attribute_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_template_id UUID;
    v_decision RECORD;
    v_chain_version INTEGER;
    v_candidates JSONB;
BEGIN
    -- preference_decision reads every row of the record, so the caller must be able to read the record.
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'READ');
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;

    SELECT d.winner, d.tier INTO v_decision
    FROM golden_master.preference_decision(p_entity_id, v_attribute_id, NULL, NULL, NULL, FALSE) AS d;

    SELECT me.template_id INTO v_template_id FROM entity_instances.master_entities me WHERE me.id = p_entity_id;
    IF v_decision.tier = 'TEMPLATE_SEQUENCE' AND v_template_id IS NOT NULL THEN
        SELECT taa.chain_version INTO v_chain_version
        FROM metadata_register.template_attribute_assignments taa
        WHERE taa.template_id = v_template_id AND taa.attribute_id = v_attribute_id;
    END IF;

    -- The current values that competed: the winner first, then by rank.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sr.id,
               'value', eav.golden_value,
               'rank', eav.precedence_rank,
               'wins', sr.id = v_decision.winner
           ) ORDER BY (sr.id = v_decision.winner) DESC, eav.precedence_rank, sr.source_code), '[]'::jsonb)
      INTO v_candidates
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = v_attribute_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL;

    RETURN golden_master.mask_restricted(jsonb_build_object(  -- restricted
        'winningSourceId', v_decision.winner,
        'winningSource', (SELECT sr.source_code FROM entity_instances.source_registry sr WHERE sr.id = v_decision.winner),
        'tier', v_decision.tier,
        'chainVersion', COALESCE(v_chain_version, 0),
        'candidates', v_candidates
    ), p_attribute_code);  -- restricted
END;
$function$;

-- The calculation tree.
CREATE OR REPLACE FUNCTION golden_master.describe_calc_component(p_root_domain text, p_entity_id uuid, p_attribute_code character varying, p_role text, p_traversal text, p_codes text[], p_as_of date, p_depth integer, p_detail text, p_knowledge timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_name TEXT;
    v_home TEXT;
    v_home_name TEXT;
    v_domain TEXT := p_root_domain;
    v_domain_name TEXT;
    v_code TEXT;
    v_parent TEXT;
    v_child TEXT;
    v_entity_code TEXT;
    v_entity_name TEXT;
    v_entity_domain TEXT;
    v_literal JSONB;
    v_value TEXT;
    v_names JSONB := '[]'::jsonb;
    v_calculated BOOLEAN;
BEGIN
    SELECT ar.attribute_name, ar.domain_code, dt.domain_name
      INTO v_name, v_home, v_home_name
    FROM metadata_register.attribute_register ar
    LEFT JOIN metadata_register.domain_types dt ON dt.domain_code = ar.domain_code
    WHERE ar.attribute_code = p_attribute_code;

    IF p_traversal <> 'SELF' AND COALESCE(cardinality(p_codes), 0) > 0 THEN
        FOREACH v_code IN ARRAY p_codes LOOP
            SELECT parent_domain_code, child_domain_code
              INTO v_parent, v_child
            FROM metadata_register.relationship_types
            WHERE relationship_code = v_code;
            IF p_traversal = 'DOWN' AND v_parent = v_domain THEN
                v_domain := v_child;
            ELSIF p_traversal = 'UP' AND v_child = v_domain THEN
                v_domain := v_parent;
            END IF;
        END LOOP;
    END IF;

    IF p_entity_id IS NOT NULL THEN
        SELECT entity_code, entity_name, domain_code
          INTO v_entity_code, v_entity_name, v_entity_domain
        FROM entity_instances.master_entities
        WHERE id = p_entity_id;
        IF v_entity_domain IS NOT NULL THEN
            v_domain := v_entity_domain;
        END IF;
        v_literal := golden_master.golden_literal(p_entity_id, p_attribute_code, p_as_of, p_depth, p_knowledge);
        IF v_literal IS NULL OR jsonb_typeof(v_literal) = 'null' THEN
            v_value := NULL;
        ELSE
            v_value := v_literal #>> '{}';
        END IF;
        IF v_value IS NULL THEN
            SELECT COALESCE(eav.golden_value_numeric::TEXT, eav.golden_value)
              INTO v_value
            FROM golden_master.entity_attribute_values eav
            JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
            WHERE eav.entity_id = p_entity_id
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
              AND ar.attribute_code = p_attribute_code
              AND eav.valid_from <= p_as_of
              AND eav.valid_to >= p_as_of
              AND golden_master.row_known(eav.system_from, eav.system_to, p_knowledge)
              AND COALESCE(eav.golden_value, '') <> ''
            ORDER BY
                CASE WHEN eav.source_id IS NOT DISTINCT FROM golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge) THEN 0 ELSE 1 END,
                eav.precedence_rank NULLS LAST
            LIMIT 1;
        END IF;
    END IF;

    SELECT domain_name INTO v_domain_name
    FROM metadata_register.domain_types
    WHERE domain_code = v_domain;

    SELECT COALESCE(jsonb_agg(COALESCE(rt.relationship_name, ord.code) ORDER BY ord.ordinality), '[]'::jsonb)
      INTO v_names
    FROM unnest(COALESCE(p_codes, '{}'::text[])) WITH ORDINALITY AS ord(code, ordinality)
    LEFT JOIN metadata_register.relationship_types rt ON rt.relationship_code = ord.code;

    SELECT EXISTS (
        SELECT 1
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
        WHERE ar.attribute_code = p_attribute_code
    ) INTO v_calculated;

    RETURN golden_master.mask_restricted(jsonb_build_object(  -- restricted
        'attributeCode', p_attribute_code,
        'attributeName', COALESCE(v_name, p_attribute_code),
        'role', p_role,
        'traversal', p_traversal,
        'relationshipCodes', to_jsonb(COALESCE(p_codes, '{}'::text[])),
        'relationshipNames', v_names,
        'domainCode', v_domain,
        'domainName', COALESCE(v_domain_name, v_domain),
        'homeDomainCode', v_home,
        'homeDomainName', v_home_name,
        'entityId', p_entity_id,
        'entityCode', v_entity_code,
        'entityName', v_entity_name,
        'value', v_value,
        'detail', p_detail,
        'calculated', COALESCE(v_calculated, FALSE)
    ), p_attribute_code);  -- restricted
END;
$function$;

-- The data quality dashboard: rules and checks still run on the real values.
CREATE OR REPLACE FUNCTION public.data_quality_dashboard(p_domain_code text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_sections text[] DEFAULT NULL::text[], p_mine boolean DEFAULT false)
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

  -- "My records": of those, the ones the caller is accountable for. Every figure
  -- below is read from this list, so all of them narrow together.
  IF p_mine THEN
    SELECT data_quality.my_records(array_agg(me.id), array_agg(me.domain_code::text), array_agg(me.client_id))
    INTO v_scope
    FROM entity_instances.master_entities me
    WHERE me.id = ANY(v_scope);
  END IF;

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
           COALESCE(GREATEST(eav.last_received_at, vr.received_at), eav.system_from) AS received_at,
           COALESCE(eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge_date), FALSE) AS is_golden
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    LEFT JOIN golden_master.value_receipts vr ON vr.value_id = eav.id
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
  -- The latest consensus resolution per field that applies on the date and was known then.
  consensus_resolutions_in_force AS (
    SELECT DISTINCT ON (r.entity_id, r.attribute_id)
           r.id,
           r.entity_id,
           r.attribute_id,
           r.kept_value,
           r.accepted_values,
           r.note,
           r.system_from AS resolved_at
    FROM data_quality.consensus_resolutions r
    WHERE r.entity_id = ANY(v_scope)
      AND r.valid_from <= v_to
      AND r.system_from <= v_known
      AND r.system_to > v_known
    ORDER BY r.entity_id, r.attribute_id, r.valid_from DESC, r.system_from DESC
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
           ) AS agrees,
           r.id AS resolution_id,
           r.resolved_at,
           r.kept_value AS resolved_value,
           r.note AS resolution_note,
           -- A resolution accepts a disagreement while the golden value is still the one kept
           -- and the source still holds the value it held when the variance was accepted.
           -- A different value, from that source or another, or a change to the golden value,
           -- opens the field again. The same value sent again, or for a later date, does not.
           COALESCE(
             r.id IS NOT NULL
             AND data_quality.values_match(g.golden_value, r.kept_value)
             AND EXISTS (
               SELECT 1
               FROM jsonb_array_elements(r.accepted_values) av
               WHERE av->>'sourceCode' = o.source_code
                 AND data_quality.values_match(av->>'value', o.golden_value)
             ),
             false
           ) AS acknowledged
    FROM golden_active g
    JOIN open_source_values o
      ON o.entity_id = g.entity_id
     AND o.attribute_id = g.attribute_id
     AND NOT o.is_golden
    LEFT JOIN consensus_resolutions_in_force r
      ON r.entity_id = g.entity_id
     AND r.attribute_id = g.attribute_id
  ),
  consensus_checks AS (
    SELECT entity_id,
           attribute_id,
           bool_and(agrees OR acknowledged) AS passed,
           -- Passing only because a person accepted the variance.
           (bool_and(agrees OR acknowledged) AND NOT bool_and(agrees)) AS resolved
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
           c.other_value,
           c.resolution_id,
           c.resolved_at,
           c.resolved_value,
           c.resolution_note,
           (c.resolution_id IS NOT NULL AND NOT c.acknowledged) AS new_since_resolved
    FROM consensus_other c
    JOIN consensus_checks cc
      ON cc.entity_id = c.entity_id
     AND cc.attribute_id = c.attribute_id
     AND NOT cc.passed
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
    SELECT entity_id, count(*)::int AS waived
    FROM (
      SELECT ax.entity_id
      FROM accepted ax
      JOIN active_rules aru ON aru.id = ax.rule_id
      UNION ALL
      SELECT cc.entity_id FROM consensus_checks cc WHERE cc.resolved
    ) accepted_checks
    GROUP BY entity_id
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
          'value', other_value,
          'resolvedAt', resolved_at,
          'resolvedValue', resolved_value,
          'resolutionNote', resolution_note,
          'newSinceResolved', new_since_resolved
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

  RETURN golden_master.mask_restricted(v_result);  -- restricted
END;
$function$;

-- One attribute's availability.
CREATE OR REPLACE FUNCTION public.dq_availability_detail(p_attribute_code text, p_domain_code text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_to date := COALESCE(p_to_date, CURRENT_DATE);
  v_from date := COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1);
  v_swap date;
  v_result jsonb;
BEGIN
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  IF v_from > v_to THEN
    v_swap := v_from;
    v_from := v_to;
    v_to := v_swap;
  END IF;

  WITH readable AS MATERIALIZED (
    SELECT me.client_id, me.id, me.entity_code, me.entity_name, me.domain_code, me.template_id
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
      AND (v_domain IS NULL OR me.domain_code = v_domain)
      AND (p_entity_id IS NULL OR me.id = p_entity_id)
  ),
  -- "My records": only the ones the caller is accountable for.
  scoped AS MATERIALIZED (
    SELECT r.*
    FROM readable r
    WHERE NOT COALESCE(p_mine, FALSE)
       OR r.id IN (
         SELECT unnest(data_quality.my_records(array_agg(x.id), array_agg(x.domain_code::text), array_agg(x.client_id)))
         FROM readable x
       )
  ),
  required_attr AS MATERIALIZED (
    SELECT s.id AS entity_id, s.entity_code, s.entity_name, s.domain_code, ar.id AS attribute_id
    FROM scoped s
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = s.template_id
     AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar
      ON ar.id = taa.attribute_id
     AND ar.attribute_code = p_attribute_code
    WHERE s.template_id IS NOT NULL
    UNION
    SELECT s.id, s.entity_code, s.entity_name, s.domain_code, ar.id
    FROM scoped s
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = s.domain_code
     AND ar.is_required IS TRUE
     AND ar.attribute_code = p_attribute_code
    WHERE s.template_id IS NULL
  ),
  resolved AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, snapshot.as_of)
      eav.entity_id,
      eav.attribute_id,
      snapshot.as_of,
      NULLIF(btrim(eav.golden_value), '') AS golden_value
    FROM required_attr r
    JOIN golden_master.entity_attribute_values eav
      ON eav.entity_id = r.entity_id
        AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
     AND eav.attribute_id = r.attribute_id
    JOIN (
      VALUES (v_from), (v_to)
    ) AS snapshot(as_of) ON TRUE
    WHERE (
      (p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59')
      OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)
    )
      AND eav.valid_from <= snapshot.as_of
      AND eav.valid_to >= snapshot.as_of
    ORDER BY eav.entity_id, eav.attribute_id, snapshot.as_of, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  required_values AS (
    SELECT DISTINCT
           r.entity_id,
           r.entity_code,
           r.entity_name,
           r.domain_code,
           rv.golden_value,
           fr.golden_value AS previous_value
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
  )
  SELECT jsonb_build_object(
    'missingEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE golden_value IS NULL), '[]'::jsonb),
    'resolvedEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code,
        'previousValue', NULL,
        'currentValue', golden_value
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE previous_value IS NULL AND golden_value IS NOT NULL), '[]'::jsonb),
    'introducedEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code,
        'previousValue', previous_value,
        'currentValue', NULL
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE previous_value IS NOT NULL AND golden_value IS NULL), '[]'::jsonb)
  )
  INTO v_result
  FROM required_values;

  RETURN golden_master.mask_restricted(v_result, p_attribute_code);  -- restricted
END;
$function$;

-- The rule preview: the rule is evaluated on the real values; the values shown are masked.
CREATE OR REPLACE FUNCTION public.dq_rule_preview(p_domain_code text, p_expression text, p_attribute_code text DEFAULT NULL::text, p_columns text[] DEFAULT NULL::text[], p_as_of date DEFAULT NULL::date, p_outcome text DEFAULT 'FAIL'::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_as_of date := COALESCE(p_as_of, CURRENT_DATE);
  v_outcome text := upper(COALESCE(NULLIF(btrim(p_outcome), ''), 'FAIL'));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_attr text := lower(regexp_replace(COALESCE(p_attribute_code, ''), '[^A-Za-z0-9_]', '', 'g'));
  v_passes_blank boolean := false;
  v_columns text[];
  v_compiled text;
  v_sql text;
  v_result jsonb;
BEGIN
  IF v_outcome NOT IN ('FAIL', 'PASS', 'ALL') THEN
    RAISE EXCEPTION 'Outcome must be FAIL, PASS or ALL';
  END IF;
  IF NULLIF(btrim(COALESCE(p_expression, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Rule expression is empty';
  END IF;

  v_compiled := data_quality.compile_rule_expression(p_expression);

  -- A rule written "ATTRIBUTE IS NULL OR ..." passes when the attribute has no value at all.
  IF v_attr <> '' THEN
    v_passes_blank := data_quality.rule_passes_when_blank(p_expression, v_attr);
  END IF;

  SELECT COALESCE(array_agg(DISTINCT lower(c)), ARRAY[]::text[])
  INTO v_columns
  FROM unnest(COALESCE(p_columns, ARRAY[]::text[])) AS c;

  v_sql := format($q$
    WITH scoped AS MATERIALIZED (
      SELECT me.id, me.entity_code, me.entity_name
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
        AND ($1 IS NULL OR me.domain_code = $1)
    ),
    resolved AS MATERIALIZED (
      SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
        eav.entity_id,
        eav.attribute_id,
        NULLIF(btrim(eav.golden_value), '') AS golden_value
      FROM golden_master.entity_attribute_values eav
      JOIN scoped s ON s.id = eav.entity_id AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
      WHERE eav.system_to = '9999-12-31 23:59:59'
        AND eav.valid_from <= $2
        AND eav.valid_to >= $2
      ORDER BY eav.entity_id, eav.attribute_id, eav.precedence_rank ASC, eav.valid_from DESC
    ),
    value_map AS MATERIALIZED (
      SELECT rv.entity_id,
             jsonb_object_agg(lower(ar.attribute_code), rv.golden_value) AS vals
      FROM resolved rv
      JOIN metadata_register.attribute_register ar ON ar.id = rv.attribute_id
      WHERE rv.golden_value IS NOT NULL
      GROUP BY rv.entity_id
    ),
    checked AS (
      SELECT s.id, s.entity_code, s.entity_name,
             COALESCE(vm.vals, '{}'::jsonb) AS vals,
             $2::date AS as_of
      FROM scoped s
      LEFT JOIN value_map vm ON vm.entity_id = s.id
    ),
    evaluated AS MATERIALIZED (
      SELECT c.id, c.entity_code, c.entity_name, c.vals,
             CASE
               WHEN $3::boolean AND NOT jsonb_exists(c.vals, $4)
                 THEN jsonb_build_object('passed', true, 'evaluated', true, 'message', NULL, 'actualValue', NULL)
               ELSE (%s)
             END AS result
      FROM checked c
    ),
    outcome AS (
      SELECT e.*, COALESCE((e.result ->> 'passed')::boolean, false) AS passed
      FROM evaluated e
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM outcome),
      'passed', (SELECT count(*) FROM outcome WHERE passed),
      'failed', (SELECT count(*) FROM outcome WHERE NOT passed),
      'rows', COALESCE((
        SELECT jsonb_agg(r.row ORDER BY r.entity_code, r.id)
        FROM (
          SELECT o.id, o.entity_code,
                 jsonb_build_object(
                   'entityId', o.id,
                   'entityCode', o.entity_code,
                   'entityName', o.entity_name,
                   'passed', o.passed,
                   'message', o.result ->> 'message',
                   'actualValue', o.result ->> 'actualValue',
                   'values', COALESCE((
                     SELECT jsonb_object_agg(k, o.vals -> k)
                     FROM unnest($5::text[]) AS k
                     WHERE jsonb_exists(o.vals, k)
                   ), '{}'::jsonb)
                 ) AS row
          FROM outcome o
          WHERE $6 = 'ALL' OR ($6 = 'FAIL' AND NOT o.passed) OR ($6 = 'PASS' AND o.passed)
          ORDER BY o.entity_code, o.id
          LIMIT %s OFFSET %s
        ) r
      ), '[]'::jsonb)
    )
  $q$, v_compiled, v_limit, v_offset);

  EXECUTE v_sql INTO v_result USING v_domain, v_as_of, v_passes_blank, v_attr, v_columns, v_outcome;
  RETURN golden_master.mask_restricted(v_result, p_attribute_code);  -- restricted
END;
$function$;

-- Stale values.
CREATE OR REPLACE FUNCTION public.stale_attributes(p_domain_code text DEFAULT NULL::text, p_older_than_days integer DEFAULT 30, p_as_of_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_days integer := LEAST(GREATEST(COALESCE(p_older_than_days, 30), 1), 3650);
  v_as_of date := COALESCE(p_as_of_date, CURRENT_DATE);
  v_cutoff timestamptz := NOW() - make_interval(days => v_days);
  v_known timestamptz := COALESCE(p_knowledge_date, clock_timestamp());
  v_result jsonb;
BEGIN
  PERFORM set_config('statement_timeout', '45000', true);
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  PERFORM set_config('enable_nestloop', 'off', true);

  WITH readable AS MATERIALIZED (
    SELECT me.client_id, me.id, me.entity_code, me.entity_name, me.domain_code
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
      AND (v_domain IS NULL OR me.domain_code = v_domain)
      AND (p_entity_id IS NULL OR me.id = p_entity_id)
  ),
  -- "My records": only the ones the caller is accountable for.
  scoped AS MATERIALIZED (
    SELECT r.*
    FROM readable r
    WHERE NOT COALESCE(p_mine, FALSE)
       OR r.id IN (
         SELECT unnest(data_quality.my_records(array_agg(x.id), array_agg(x.domain_code::text), array_agg(x.client_id)))
         FROM readable x
       )
  ),
  winners AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
      eav.entity_id,
      eav.attribute_id,
      eav.source_id,
      NULLIF(btrim(eav.golden_value), '') AS golden_value,
      COALESCE(golden_master.received_at(eav.id, eav.last_received_at), eav.system_from) AS received_at
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
    WHERE (
      (p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59')
      OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)
    )
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
    ORDER BY eav.entity_id, eav.attribute_id,
      COALESCE(eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge_date), FALSE) DESC,
      eav.precedence_rank ASC,
      eav.valid_from DESC
  ),
  stale AS MATERIALIZED (
    SELECT
      s.id AS entity_id,
      s.entity_code,
      s.entity_name,
      s.domain_code,
      ar.attribute_code,
      ar.attribute_name,
      sr.source_code,
      sr.source_name,
      w.golden_value,
      w.received_at,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - w.received_at)) / 86400))::int AS age_days
    FROM winners w
    JOIN scoped s ON s.id = w.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id
    JOIN entity_instances.source_registry sr ON sr.id = w.source_id
    WHERE w.received_at < v_cutoff
      AND sr.source_code NOT IN ('DERIVED', 'CALCULATED')
  )
  SELECT jsonb_build_object(
    'olderThanDays', v_days,
    'asOfDate', v_as_of,
    'count', (SELECT count(*)::int FROM stale),
    'attributes', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'entityId', row.entity_id,
          'entityCode', row.entity_code,
          'entityName', row.entity_name,
          'domainCode', row.domain_code,
          'attributeCode', row.attribute_code,
          'attributeName', row.attribute_name,
          'sourceCode', row.source_code,
          'sourceName', row.source_name,
          'value', row.golden_value,
          'receivedAt', row.received_at,
          'ageDays', row.age_days
        )
        ORDER BY row.received_at ASC, row.entity_name, row.attribute_name
      )
      FROM (
        SELECT * FROM stale
        ORDER BY received_at ASC, entity_name, attribute_name
        LIMIT 200
      ) row
    ), '[]'::jsonb)
  )
  INTO v_result;

  RETURN golden_master.mask_restricted(v_result);  -- restricted
END;
$function$;

-- A batch compared with the stored values.
CREATE OR REPLACE FUNCTION public.load_batch_quality(p_batch_id uuid, p_client_id uuid, p_after uuid DEFAULT NULL::uuid, p_limit integer DEFAULT NULL::integer, p_count_unchanged boolean DEFAULT true)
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
    FROM (
      -- The records this batch changes, a chunk at a time by id: new records, and
      -- matched records with a value added, changed or corrected here. A record
      -- whose staged values are all unchanged stands the same before and after,
      -- so it can bring no new failure and clear none.
      SELECT r0.*
      FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id
        AND (p_after IS NULL OR r0.id > p_after)
        AND (r0.entity_id IS NULL OR EXISTS (
              SELECT 1 FROM entity_instances.load_batch_values v0
              WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
                AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL)))
      ORDER BY r0.id
      LIMIT p_limit
    ) r
    LEFT JOIN entity_instances.master_entities me ON me.id = r.entity_id
  ),
  live AS MATERIALIZED (
    SELECT DISTINCT ON (r.id, eav.attribute_id)
           r.id AS record_id, eav.attribute_id,
           NULLIF(btrim(eav.golden_value), '') AS value,
           eav.precedence_rank, eav.valid_from
    FROM recs r
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = r.entity_id AND eav.client_id = p_client_id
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
      AND v.record_id IN (SELECT id FROM recs)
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
    'lastRecordId', (SELECT id FROM recs ORDER BY id DESC LIMIT 1),
    -- Told once, with the first chunk, unless the caller already knows it from staging.
    'unchangedRecords', CASE WHEN p_after IS NOT NULL OR NOT p_count_unchanged THEN 0 ELSE (
      SELECT count(*) FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id AND r0.entity_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_instances.load_batch_values v0
          WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
            AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL))) END,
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

  RETURN golden_master.mask_restricted(v_result);  -- restricted
END;
$function$;

-- Re-resolving a golden source returns the value of the new winner, masked for a caller who may not read it.
CREATE OR REPLACE FUNCTION golden_master.reresolve_golden_sources(p_entity_ids uuid[], p_attribute_code text)
 RETURNS TABLE(entity_id uuid, golden_value_id uuid, winning_source text, golden_value text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_entity UUID;
    v_backend BOOLEAN := tenancy.is_backend_caller();
BEGIN
    SELECT ar.id INTO v_attribute_id FROM metadata_register.attribute_register ar WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Attribute not found: %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;
    IF cardinality(p_entity_ids) > 1000 THEN
        RAISE EXCEPTION 'Re-resolve at most 1000 records a call' USING ERRCODE = '22023';
    END IF;

    FOR v_entity IN SELECT DISTINCT e FROM unnest(COALESCE(p_entity_ids, '{}'::UUID[])) AS e LOOP
        IF NOT v_backend AND NOT COALESCE(tenancy.has_entity_access(v_entity, 'WRITE'), FALSE) THEN
            CONTINUE;
        END IF;
        PERFORM golden_master.resolve_current_preference(v_entity, v_attribute_id);
        RETURN QUERY
        SELECT v_entity, eav.id, sr.source_code::TEXT,
               CASE WHEN golden_master.restricted_value_readable(eav.client_id, eav.attribute_id) THEN eav.golden_value::TEXT ELSE '[restricted]' END  -- restricted
        FROM golden_master.entity_attribute_values eav
        LEFT JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
        WHERE eav.entity_id = v_entity
          AND eav.client_id = (SELECT entity_instances.record_client_id(v_entity))
          AND eav.attribute_id = v_attribute_id
          AND eav.valid_to = DATE '9999-12-31'
          AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
          AND eav.source_id = eav.golden_source_id
        ORDER BY eav.valid_from DESC
        LIMIT 1;
    END LOOP;
END;
$function$;

-- A workflow started by a value change: its run is read by everyone who can see the run, so a restricted value is never copied into it.
CREATE OR REPLACE FUNCTION ops.workflow_trigger_value_changes(p_trigger ops.workflow_triggers)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'ops', 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
    WITH attrs AS (
        SELECT ar.id, ar.attribute_code, ar.restricted_permission IS NOT NULL AS restricted  -- restricted
        FROM metadata_register.attribute_register AS ar
        WHERE upper(ar.attribute_code) = ANY (ops.workflow_trigger_list(p_trigger.match -> 'attributeCodes'))
    ),
    scanned AS (
        SELECT v.id, v.created_at, v.entity_id, v.golden_value, a.attribute_code, a.restricted,  -- restricted
               m.entity_code, m.domain_code
        FROM golden_master.entity_attribute_values AS v
        JOIN attrs AS a ON a.id = v.attribute_id
        JOIN entity_instances.master_entities AS m ON m.id = v.entity_id
        WHERE m.client_id = p_trigger.client_id
          AND v.client_id = p_trigger.client_id
          AND v.system_to = golden_master.open_system_to()
          AND v.created_at IS NOT NULL
          AND (v.created_at, v.id) > (p_trigger.cursor_at, COALESCE(p_trigger.cursor_id, '00000000-0000-0000-0000-000000000000'::uuid))
          AND (cardinality(ops.workflow_trigger_list(p_trigger.match -> 'domainCodes')) = 0
               OR upper(m.domain_code) = ANY (ops.workflow_trigger_list(p_trigger.match -> 'domainCodes')))
        ORDER BY v.created_at, v.id
        LIMIT 2000
    ),
    numbered AS (SELECT s.*, row_number() OVER (ORDER BY s.created_at, s.id) AS rn FROM scanned AS s)
    SELECT jsonb_build_object(
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'entityId', n.entity_id, 'entityCode', n.entity_code, 'attributeCode', n.attribute_code,
                     'value', CASE WHEN n.restricted THEN '[restricted]' ELSE left(n.golden_value, 200) END) ORDER BY n.rn)
                   FROM numbered AS n WHERE n.rn <= 50), '[]'::jsonb),
        'entityIds', COALESCE((SELECT to_jsonb((array_agg(DISTINCT n.entity_id))[1:500]) FROM numbered AS n), '[]'::jsonb),
        'count', (SELECT count(*) FROM scanned),
        'lastAt', (SELECT max(s.created_at) FROM scanned AS s),
        'lastId', (SELECT s.id FROM scanned AS s ORDER BY s.created_at DESC, s.id DESC LIMIT 1)
    );
$function$;

NOTIFY pgrst, 'reload schema';
