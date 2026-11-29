-- The data quality reviewer: an agent that works on the data quality screen.
--
-- It reads records in context (their history, their related records, what
-- their sources say) and proposes remediations through the usual workflow
-- review. Two things it needs did not exist:
--
--   Where an attribute is used    public.dq_attribute_usage: the compliance
--                                 rules, calculations, data quality rules,
--                                 narratives, templates and identifiers that
--                                 read an attribute. A gap in a value that a
--                                 compliance test or a report reads matters
--                                 more than one nothing reads.
--
--   Rule suggestions              Data quality rules are shared by every
--                                 client, and only a tenant admin changes them.
--                                 A client's reviewer therefore never changes a
--                                 rule. It files a suggestion
--                                 (public.dq_rule_suggest): a new rule, a change
--                                 to one (expression, severity, description), or
--                                 retiring one, with why and what it observed.
--                                 A client's reviewer approves filing it, in the
--                                 workflow review. A tenant admin then accepts
--                                 or declines it (public.dq_rule_suggestion_decide);
--                                 accepting makes the change to the rule.
--
-- Safe to run again.

CREATE TABLE IF NOT EXISTS data_quality.dq_rule_suggestions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('NEW_RULE', 'CHANGE_RULE', 'RETIRE_RULE')),
    rule_code VARCHAR(100) NOT NULL,
    rule_name TEXT,
    domain_code VARCHAR(50),
    attribute_code VARCHAR(100),
    rule_type VARCHAR(30),
    severity VARCHAR(20),
    rule_expression TEXT,
    rule_description TEXT,
    rationale TEXT NOT NULL,
    evidence JSONB NOT NULL DEFAULT '[]',
    observed JSONB NOT NULL DEFAULT '{}',
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACCEPTED', 'DECLINED')),
    suggested_by UUID,
    source_run_id UUID,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    decision_note TEXT,
    rule_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One open suggestion per client, kind and rule: a second one refreshes it.
CREATE UNIQUE INDEX IF NOT EXISTS dq_rule_suggestions_open
    ON data_quality.dq_rule_suggestions (client_id, kind, rule_code) WHERE status = 'OPEN';
ALTER TABLE data_quality.dq_rule_suggestions ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.dq_rule_suggestions IS
    'A data quality rule change a client''s reviewer asked for. Reached only through the dq_rule_suggest* functions; a tenant admin decides it. See 20261129140000_dq_reviewer.sql.';

-- ---------------------------------------------------------------------------
-- Where an attribute is used
-- ---------------------------------------------------------------------------

-- For each attribute code: what reads it. Compliance rules and narratives are
-- limited to the shared ones and those of clients the caller can see.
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

-- ---------------------------------------------------------------------------
-- Rule suggestions
-- ---------------------------------------------------------------------------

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
                    FROM data_quality.dq_rules AS d WHERE d.rule_code = p_row.rule_code),
        'canDecide', tenancy.is_tenant_admin()
    );
$$;

-- Files a suggestion for the caller's one client, or refreshes the open one for
-- the same rule. The caller holds dq.manage or entity.write there: a workflow's
-- service account does, once a reviewer approved filing it.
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
    SELECT * INTO v_rule FROM data_quality.dq_rules WHERE rule_code = v_code;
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

-- The suggestions of the clients the caller can see; a tenant admin sees every client's.
CREATE OR REPLACE FUNCTION public.dq_rule_suggestions_list(p_status TEXT DEFAULT 'OPEN', p_limit INTEGER DEFAULT 50)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(data_quality.dq_rule_suggestion_view(s) ORDER BY s.updated_at DESC), '[]'::jsonb)
    FROM (
        SELECT * FROM data_quality.dq_rule_suggestions AS s
        WHERE (auth.uid() IS NOT NULL OR ops.is_service_role())
          AND (tenancy.is_tenant_admin() OR ops.can_see(s.client_id))
          AND (p_status IS NULL OR s.status = upper(p_status))
        ORDER BY s.updated_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
    ) AS s;
$$;

-- A tenant admin accepts or declines a suggestion. Accepting makes the change.
CREATE OR REPLACE FUNCTION public.dq_rule_suggestion_decide(p_id UUID, p_outcome TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, metadata_register, tenancy, pg_temp
AS $$
DECLARE
    v_row data_quality.dq_rule_suggestions;
    v_outcome TEXT := upper(btrim(COALESCE(p_outcome, '')));
    v_attribute UUID;
    v_rule UUID;
BEGIN
    IF NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'Data quality rules are shared by every client, so only a tenant admin decides a suggestion' USING ERRCODE = '42501';
    END IF;
    IF v_outcome NOT IN ('ACCEPTED', 'DECLINED') THEN
        RAISE EXCEPTION 'A suggestion is accepted or declined' USING ERRCODE = '22023';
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
            SELECT id INTO v_attribute FROM metadata_register.attribute_register WHERE upper(attribute_code) = upper(v_row.attribute_code) LIMIT 1;
        END IF;
        IF v_row.kind = 'NEW_RULE' THEN
            INSERT INTO data_quality.dq_rules (rule_code, rule_name, domain_code, attribute_id, rule_type, rule_severity, rule_expression, rule_description)
            VALUES (v_row.rule_code, v_row.rule_name, v_row.domain_code, v_attribute, COALESCE(v_row.rule_type, 'VALIDITY'),
                    COALESCE(v_row.severity, 'MEDIUM'), v_row.rule_expression, v_row.rule_description)
            RETURNING id INTO v_rule;
        ELSIF v_row.kind = 'CHANGE_RULE' THEN
            UPDATE data_quality.dq_rules
               SET rule_name = COALESCE(v_row.rule_name, rule_name),
                   rule_severity = COALESCE(v_row.severity, rule_severity),
                   rule_type = COALESCE(v_row.rule_type, rule_type),
                   rule_expression = COALESCE(NULLIF(btrim(v_row.rule_expression), ''), rule_expression),
                   rule_description = COALESCE(v_row.rule_description, rule_description),
                   updated_at = NOW()
             WHERE rule_code = v_row.rule_code
            RETURNING id INTO v_rule;
        ELSE
            UPDATE data_quality.dq_rules SET is_active = FALSE, updated_at = NOW() WHERE rule_code = v_row.rule_code RETURNING id INTO v_rule;
        END IF;
        IF v_rule IS NULL THEN
            RAISE EXCEPTION 'The rule % is no longer there', v_row.rule_code USING ERRCODE = 'P0002';
        END IF;
    END IF;

    UPDATE data_quality.dq_rule_suggestions
       SET status = v_outcome, decided_by = auth.uid(), decided_at = NOW(), decision_note = NULLIF(btrim(COALESCE(p_note, '')), ''),
           rule_id = v_rule, updated_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN data_quality.dq_rule_suggestion_view(v_row);
END;
$$;

REVOKE ALL ON FUNCTION data_quality.dq_rule_suggestion_view(data_quality.dq_rule_suggestions) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.dq_attribute_usage(TEXT[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_rule_suggest(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_rule_suggestions_list(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_attribute_usage(TEXT[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_rule_suggest(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dq_rule_suggestions_list(TEXT, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_rule_suggestion_decide(UUID, TEXT, TEXT) TO authenticated;
