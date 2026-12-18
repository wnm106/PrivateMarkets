-- Pages that belong to one client read only the client this session is in.
--
-- A platform staff member (tenant admin) who has entered a client was still
-- seeing other clients' rows on several pages because read policies and a few
-- functions had a special `is_tenant_admin()` branch that bypassed
-- tenancy.current_client_ids(). Shared rows (client_id IS NULL) stay visible
-- everywhere; another client's rows wait until the staff member switches to that
-- client. Write policies that were FOR ALL are split so they no longer grant
-- SELECT over every client's rows.

-- ---------------------------------------------------------------------------
-- Report templates and runs (Reports page)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.can_design_report(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT CASE
        WHEN p_client_id IS NULL THEN tenancy.is_tenant_admin()
        ELSE p_client_id IN (SELECT tenancy.current_client_ids())
             AND (tenancy.is_tenant_admin() OR tenancy.has_permission(p_client_id, 'report.design'))
    END;
$$;

DROP POLICY IF EXISTS "Report templates readable" ON public.report_templates;
CREATE POLICY "Report templates readable" ON public.report_templates
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()));

DROP POLICY IF EXISTS "Report runs readable" ON public.report_runs;
CREATE POLICY "Report runs readable" ON public.report_runs
    FOR SELECT TO authenticated
    USING (
        client_id IN (SELECT tenancy.current_client_ids())
        AND (created_by = auth.uid() OR (entity_id IS NOT NULL AND tenancy.has_entity_access(entity_id, 'READ')))
    );

-- ---------------------------------------------------------------------------
-- Narrative runs, sections, and templates (narratives and dashboards)
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Narrative runs readable" ON public.narrative_runs;
CREATE POLICY "Narrative runs readable" ON public.narrative_runs
    FOR SELECT TO authenticated
    USING (
        (entity_id IS NOT NULL AND tenancy.has_entity_access(entity_id, 'READ'))
        OR (entity_id IS NULL AND created_by = auth.uid())
    );

DROP POLICY IF EXISTS "Narrative runs updatable by creator" ON public.narrative_runs;
CREATE POLICY "Narrative runs updatable by creator" ON public.narrative_runs
    FOR UPDATE TO authenticated
    USING (created_by = auth.uid() AND (entity_id IS NULL OR tenancy.has_entity_access(entity_id, 'READ')))
    WITH CHECK (created_by = auth.uid() AND (entity_id IS NULL OR tenancy.has_entity_access(entity_id, 'READ')));

DROP POLICY IF EXISTS "Narrative runs deletable by admins" ON public.narrative_runs;
CREATE POLICY "Narrative runs deletable by admins" ON public.narrative_runs
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (entity_id IS NULL OR tenancy.has_entity_access(entity_id, 'READ')));

DROP POLICY IF EXISTS "Run sections deletable by admins" ON public.narrative_run_sections;
CREATE POLICY "Run sections deletable by admins" ON public.narrative_run_sections
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND EXISTS (
        SELECT 1 FROM public.narrative_runs r WHERE r.id = narrative_run_sections.run_id
    ));

DROP POLICY IF EXISTS "Narratives readable per client" ON public.narrative_templates;
CREATE POLICY "Narratives readable per client" ON public.narrative_templates
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()));

DROP POLICY IF EXISTS "Narratives writable by tenant admins" ON public.narrative_templates;
CREATE POLICY "Narratives insertable by tenant admins" ON public.narrative_templates
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Narratives updatable by tenant admins" ON public.narrative_templates
    FOR UPDATE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())))
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Narratives deletable by tenant admins" ON public.narrative_templates
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "Dashboards readable per client" ON public.dashboard_templates;
CREATE POLICY "Dashboards readable per client" ON public.dashboard_templates
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()));

DROP POLICY IF EXISTS "Dashboards writable by tenant admins" ON public.dashboard_templates;
CREATE POLICY "Dashboards insertable by tenant admins" ON public.dashboard_templates
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Dashboards updatable by tenant admins" ON public.dashboard_templates
    FOR UPDATE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())))
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Dashboards deletable by tenant admins" ON public.dashboard_templates
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

-- ---------------------------------------------------------------------------
-- Compliance rules, versions and results (Compliance page)
-- ---------------------------------------------------------------------------

DROP POLICY IF EXISTS "Compliance rules readable per client" ON compliance.rules;
CREATE POLICY "Compliance rules readable per client" ON compliance.rules
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()));

DROP POLICY IF EXISTS "Compliance rules writable by tenant admins" ON compliance.rules;
CREATE POLICY "Compliance rules insertable by tenant admins" ON compliance.rules
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Compliance rules updatable by tenant admins" ON compliance.rules
    FOR UPDATE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())))
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "Compliance rules deletable by tenant admins" ON compliance.rules
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "Compliance rule versions writable by tenant admins" ON compliance.rule_versions;
CREATE POLICY "Compliance rule versions insertable by tenant admins" ON compliance.rule_versions
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance rule versions updatable by tenant admins" ON compliance.rule_versions
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance rule versions deletable by tenant admins" ON compliance.rule_versions
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance rule conditions writable by tenant admins" ON compliance.rule_conditions;
CREATE POLICY "Compliance rule conditions insertable by tenant admins" ON compliance.rule_conditions
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance rule conditions updatable by tenant admins" ON compliance.rule_conditions
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance rule conditions deletable by tenant admins" ON compliance.rule_conditions
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance measure lines writable by tenant admins" ON compliance.rule_measure_lines;
CREATE POLICY "Compliance measure lines insertable by tenant admins" ON compliance.rule_measure_lines
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance measure lines updatable by tenant admins" ON compliance.rule_measure_lines
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance measure lines deletable by tenant admins" ON compliance.rule_measure_lines
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance thresholds readable per fund access" ON compliance.rule_thresholds;
CREATE POLICY "Compliance thresholds readable per fund access" ON compliance.rule_thresholds
    FOR SELECT TO authenticated
    USING (
        (entity_id IS NOT NULL AND entity_id IN (SELECT tenancy.readable_entity_ids()))
        OR (entity_id IS NULL AND EXISTS (
            SELECT 1 FROM compliance.rules r
            WHERE r.id = rule_thresholds.rule_id
              AND (r.client_id IS NULL OR r.client_id IN (SELECT tenancy.current_client_ids()))
        ))
    );

DROP POLICY IF EXISTS "Compliance thresholds writable by tenant admins" ON compliance.rule_thresholds;
CREATE POLICY "Compliance thresholds insertable by tenant admins" ON compliance.rule_thresholds
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance thresholds updatable by tenant admins" ON compliance.rule_thresholds
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance thresholds deletable by tenant admins" ON compliance.rule_thresholds
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance scope assignments readable per entity" ON compliance.rule_scope_assignments;
CREATE POLICY "Compliance scope assignments readable per entity" ON compliance.rule_scope_assignments
    FOR SELECT TO authenticated
    USING (tenancy.has_entity_access(entity_id, 'READ'));

DROP POLICY IF EXISTS "Compliance scope assignments writable by tenant admins" ON compliance.rule_scope_assignments;
CREATE POLICY "Compliance scope assignments insertable by tenant admins" ON compliance.rule_scope_assignments
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance scope assignments updatable by tenant admins" ON compliance.rule_scope_assignments
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance scope assignments deletable by tenant admins" ON compliance.rule_scope_assignments
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance runs readable per fund access" ON compliance.rule_evaluation_runs;
CREATE POLICY "Compliance runs readable per fund access" ON compliance.rule_evaluation_runs
    FOR SELECT TO authenticated
    USING (id IN (SELECT compliance.readable_run_ids()));

DROP POLICY IF EXISTS "Compliance runs writable by tenant admins" ON compliance.rule_evaluation_runs;
CREATE POLICY "Compliance runs insertable by tenant admins" ON compliance.rule_evaluation_runs
    FOR INSERT TO authenticated WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance runs updatable by tenant admins" ON compliance.rule_evaluation_runs
    FOR UPDATE TO authenticated USING (tenancy.is_tenant_admin()) WITH CHECK (tenancy.is_tenant_admin());
CREATE POLICY "Compliance runs deletable by tenant admins" ON compliance.rule_evaluation_runs
    FOR DELETE TO authenticated USING (tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Compliance results readable per entity access" ON compliance.rule_evaluation_results;
CREATE POLICY "Compliance results readable per entity access" ON compliance.rule_evaluation_results
    FOR SELECT TO authenticated
    USING (anchor_entity_id IN (SELECT tenancy.readable_entity_ids()));

DROP POLICY IF EXISTS "audit_log_read" ON compliance.compliance_audit_log;
CREATE POLICY "audit_log_read" ON compliance.compliance_audit_log
    FOR SELECT TO authenticated
    USING (
        order_entity_id IN (SELECT tenancy.readable_entity_ids())
        OR trade_entity_id IN (SELECT tenancy.readable_entity_ids())
    );

-- Data-quality rules and settings belong to one client.
DROP POLICY IF EXISTS "dq_rules_read" ON data_quality.dq_rules;
CREATE POLICY "dq_rules_read" ON data_quality.dq_rules
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids()));

DROP POLICY IF EXISTS "dq_rules_write_tenant_admin" ON data_quality.dq_rules;
CREATE POLICY "dq_rules_insert_tenant_admin" ON data_quality.dq_rules
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "dq_rules_update_tenant_admin" ON data_quality.dq_rules
    FOR UPDATE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())))
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));
CREATE POLICY "dq_rules_delete_tenant_admin" ON data_quality.dq_rules
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "client_rule_settings_read" ON data_quality.client_rule_settings;
CREATE POLICY "client_rule_settings_read" ON data_quality.client_rule_settings
    FOR SELECT TO authenticated
    USING (client_id IN (SELECT tenancy.current_client_ids()));

-- Saved Surface Builder blueprints belong to the client they were built for.
DROP POLICY IF EXISTS "surface_blueprints_select" ON public.surface_blueprints;
CREATE POLICY "surface_blueprints_select" ON public.surface_blueprints
    FOR SELECT TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "surface_blueprints_insert" ON public.surface_blueprints;
CREATE POLICY "surface_blueprints_insert" ON public.surface_blueprints
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "surface_blueprints_update" ON public.surface_blueprints;
CREATE POLICY "surface_blueprints_update" ON public.surface_blueprints
    FOR UPDATE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())))
    WITH CHECK (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

DROP POLICY IF EXISTS "surface_blueprints_delete" ON public.surface_blueprints;
CREATE POLICY "surface_blueprints_delete" ON public.surface_blueprints
    FOR DELETE TO authenticated
    USING (tenancy.is_tenant_admin() AND (client_id IS NULL OR client_id IN (SELECT tenancy.current_client_ids())));

-- ---------------------------------------------------------------------------
-- Functions that read around RLS
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.dq_rule_suggestions_list(p_status TEXT DEFAULT 'OPEN', p_limit INTEGER DEFAULT 50)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(data_quality.dq_rule_suggestion_view(s) ORDER BY s.updated_at DESC), '[]'::jsonb)
    FROM (
        SELECT * FROM data_quality.dq_rule_suggestions AS s
        WHERE (auth.uid() IS NOT NULL OR ops.is_service_role())
          AND ops.can_see(s.client_id)
          AND (p_status IS NULL OR s.status = upper(p_status))
        ORDER BY s.updated_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
    ) AS s;
$$;

COMMENT ON FUNCTION public.dq_rule_suggestions_list(TEXT, INTEGER) IS
    'Rule suggestions of the client this session is working in, newest first.';

CREATE OR REPLACE FUNCTION compliance.readable_run_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = compliance, tenancy, pg_temp
AS $$
    SELECT DISTINCT res.run_id
    FROM compliance.rule_evaluation_results res
    WHERE res.anchor_entity_id IN (SELECT tenancy.readable_entity_ids());
$$;

CREATE OR REPLACE FUNCTION compliance.latest_results_as_of(
    p_rule_ids uuid[],
    p_as_of_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH visible_rule AS (
        SELECT rule.id
        FROM compliance.rules AS rule
        WHERE rule.id = ANY(p_rule_ids)
          AND (
                tenancy.is_backend_caller()
                OR rule.client_id IS NULL
                OR rule.client_id IN (SELECT tenancy.current_client_ids())
          )
    ),
    enrolled AS MATERIALIZED (
        SELECT r.id AS rule_id, a.entity_id
        FROM visible_rule AS r
        CROSS JOIN LATERAL compliance.get_anchor_entities(
            r.id, COALESCE(p_as_of_date, CURRENT_DATE), COALESCE(p_knowledge_date, now())
        ) AS a(entity_id)
    ),
    latest_run AS (
        SELECT DISTINCT ON (result.rule_id, result.anchor_entity_id)
            result.rule_id,
            result.anchor_entity_id,
            result.run_id
        FROM compliance.rule_evaluation_results AS result
        JOIN compliance.rule_evaluation_runs AS run ON run.id = result.run_id
        JOIN enrolled AS en ON en.rule_id = result.rule_id AND en.entity_id = result.anchor_entity_id
        WHERE result.rule_id = ANY(p_rule_ids)
          AND COALESCE(run.metadata->>'scenario_code', '') = ''
          AND (p_as_of_date IS NULL OR result.as_of_date <= p_as_of_date)
          AND (p_knowledge_date IS NULL OR result.knowledge_date <= p_knowledge_date)
        ORDER BY
            result.rule_id,
            result.anchor_entity_id,
            result.as_of_date DESC,
            result.knowledge_date DESC,
            run.started_at DESC,
            run.id DESC
    ),
    latest AS (
        SELECT
            result.id,
            result.run_id,
            result.rule_id,
            result.rule_version_id,
            result.anchor_entity_id,
            result.group_by_value,
            result.as_of_date,
            result.knowledge_date,
            result.source_scope,
            result.numerator_value,
            result.denominator_value,
            result.computed_value,
            result.limit_direction,
            result.soft_limit_value,
            result.hard_limit_value,
            result.status,
            result.breach_amount,
            result.contributing_count,
            result.rank_position,
            result.evaluated_at
        FROM latest_run
        JOIN compliance.rule_evaluation_results AS result
            ON result.rule_id = latest_run.rule_id
           AND result.anchor_entity_id = latest_run.anchor_entity_id
           AND result.run_id = latest_run.run_id
    )
    SELECT COALESCE(jsonb_agg(
        to_jsonb(latest) || jsonb_build_object(
            'anchor_entity_code', entity.entity_code,
            'anchor_entity_name', entity.entity_name,
            'anchor_domain_code', entity.domain_code
        )
    ), '[]'::jsonb)
    FROM latest
    LEFT JOIN entity_instances.master_entities AS entity
        ON entity.id = latest.anchor_entity_id;
$$;

CREATE OR REPLACE FUNCTION compliance.latest_fund_board_results(p_rule_ids uuid[])
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH anchors AS MATERIALIZED (
        SELECT DISTINCT result.anchor_entity_id
        FROM compliance.rule_evaluation_results AS result
        WHERE result.rule_id = ANY(p_rule_ids)
    ),
    readable AS MATERIALIZED (
        SELECT anchors.anchor_entity_id
        FROM anchors
        WHERE tenancy.is_backend_caller()
           OR tenancy.has_entity_access(anchors.anchor_entity_id, 'READ')
    ),
    latest_run AS (
        SELECT DISTINCT ON (result.rule_id, result.anchor_entity_id)
            result.rule_id,
            result.anchor_entity_id,
            result.run_id
        FROM compliance.rule_evaluation_results AS result
        JOIN compliance.rule_evaluation_runs AS run ON run.id = result.run_id
        WHERE result.rule_id = ANY(p_rule_ids)
          AND result.anchor_entity_id IN (SELECT readable.anchor_entity_id FROM readable)
          AND COALESCE(run.metadata->>'scenario_code', '') = ''
        ORDER BY
            result.rule_id,
            result.anchor_entity_id,
            result.as_of_date DESC,
            result.knowledge_date DESC,
            run.started_at DESC,
            run.id DESC
    ),
    latest AS (
        SELECT
            result.id,
            result.run_id,
            result.rule_id,
            result.rule_version_id,
            result.anchor_entity_id,
            result.group_by_value,
            result.as_of_date,
            result.knowledge_date,
            result.source_scope,
            result.numerator_value,
            result.denominator_value,
            result.computed_value,
            result.limit_direction,
            result.soft_limit_value,
            result.hard_limit_value,
            result.status,
            result.breach_amount,
            result.contributing_count,
            result.rank_position,
            result.evaluated_at
        FROM latest_run
        JOIN compliance.rule_evaluation_results AS result
            ON result.rule_id = latest_run.rule_id
           AND result.anchor_entity_id = latest_run.anchor_entity_id
           AND result.run_id = latest_run.run_id
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(latest)), '[]'::jsonb)
    FROM latest;
$$;
