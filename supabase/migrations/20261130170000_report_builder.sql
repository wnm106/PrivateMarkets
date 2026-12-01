-- Migration: Report builder (docs/REPORT_BUILDER.md, Phase 1)
-- Description: Report templates as data, their versions, runs and each run's figure ledger,
-- and a private bucket for the files a run writes.
--
--   report_templates          one row per template: the published definition and a designer's draft
--   report_template_versions  every published definition, kept (append-only)
--   report_runs               one row per run: template version, subject, dates, checks, file
--   report_run_values         the run's figure ledger: every figure it printed and where it came from
--
-- A template with client_id NULL is shared by every client; only tenant admins change it. A client's
-- own template is changed by its members with report.design. A run is readable by whoever made it,
-- tenant admins, and anyone who can read its subject, the same as narrative runs.
-- The shipped templates are records and live in supabase/seed/report_templates.sql.

-- ============================================================
-- 1. Templates and their versions
-- ============================================================
CREATE TABLE IF NOT EXISTS public.report_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id),
    template_code TEXT NOT NULL CHECK (template_code ~ '^[A-Z][A-Z0-9_]*$'),
    template_name TEXT NOT NULL,
    description TEXT,
    domain_code TEXT NOT NULL,
    exposed_domains TEXT[] NOT NULL DEFAULT '{}',
    canvas TEXT NOT NULL DEFAULT 'document' CHECK (canvas IN ('document', 'deck', 'workbook')),
    definition JSONB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    draft JSONB,
    draft_updated_at TIMESTAMPTZ,
    draft_updated_by UUID REFERENCES auth.users(id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID DEFAULT auth.uid(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by UUID DEFAULT auth.uid()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_report_templates_code
    ON public.report_templates (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), template_code);
CREATE INDEX IF NOT EXISTS idx_report_templates_domain ON public.report_templates (domain_code);
CREATE INDEX IF NOT EXISTS idx_report_templates_exposed ON public.report_templates USING GIN (exposed_domains);

COMMENT ON TABLE public.report_templates IS 'Report templates: definitions interpreted by the report engine (packages/graphql/src/lib/report-engine). client_id NULL is shared by every client.';
COMMENT ON COLUMN public.report_templates.definition IS 'The published definition. Runs read this one.';
COMMENT ON COLUMN public.report_templates.draft IS 'A designer''s unpublished changes. The preview can show it; runs never read it.';
COMMENT ON COLUMN public.report_templates.exposed_domains IS 'Entity types, besides domain_code, whose record pages offer this report.';

CREATE TABLE IF NOT EXISTS public.report_template_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES public.report_templates(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    definition JSONB NOT NULL,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID DEFAULT auth.uid(),
    UNIQUE (template_id, version)
);

COMMENT ON TABLE public.report_template_versions IS 'Every published definition of a template. A run names the version it read, so it can be re-rendered as it was.';

-- ============================================================
-- 2. Runs and their figure ledger
-- ============================================================
CREATE TABLE IF NOT EXISTS public.report_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES public.report_templates(id) ON DELETE CASCADE,
    template_version INTEGER NOT NULL,
    engine_version TEXT NOT NULL,
    client_id UUID REFERENCES tenancy.clients(id),
    entity_id UUID NOT NULL,
    as_of_date DATE NOT NULL,
    knowledge_at TIMESTAMPTZ NOT NULL,
    parameters JSONB NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'FAILED')),
    page_count INTEGER,
    figure_count INTEGER,
    checks JSONB NOT NULL DEFAULT '[]',
    problems JSONB NOT NULL DEFAULT '[]',
    layout_events JSONB NOT NULL DEFAULT '{}',
    file_path TEXT,
    file_bytes INTEGER,
    file_sha256 TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID DEFAULT auth.uid(),
    created_by_label TEXT
);

CREATE INDEX IF NOT EXISTS idx_report_runs_view ON public.report_runs (template_id, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_runs_entity ON public.report_runs (entity_id, created_at DESC);

COMMENT ON TABLE public.report_runs IS 'One run of a report template for one record: the version and engine it used, the dates it read at, its checks and its file.';
COMMENT ON COLUMN public.report_runs.knowledge_at IS 'The exact knowledge instant the run read at, so it can be read again as it was.';

CREATE TABLE IF NOT EXISTS public.report_run_values (
    run_id UUID NOT NULL REFERENCES public.report_runs(id) ON DELETE CASCADE,
    binding_key TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('attr', 'derived')),
    label TEXT,
    entity_id UUID,
    attribute_code TEXT,
    value JSONB,
    display TEXT,
    formula TEXT,
    inputs TEXT[],
    PRIMARY KEY (run_id, binding_key)
);

CREATE INDEX IF NOT EXISTS idx_report_run_values_attribute ON public.report_run_values (entity_id, attribute_code) WHERE entity_id IS NOT NULL;

COMMENT ON TABLE public.report_run_values IS 'A run''s figure ledger: every figure it printed, as printed, with the record and attribute it was read from or the formula and inputs it was worked out from.';

-- A run belongs to its subject's client and records who made it.
CREATE OR REPLACE FUNCTION public.report_run_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, entity_instances, pg_temp
AS $$
BEGIN
    SELECT me.client_id INTO NEW.client_id FROM entity_instances.master_entities me WHERE me.id = NEW.entity_id;
    NEW.created_by := auth.uid();
    NEW.created_by_label := COALESCE(
        NULLIF(auth.jwt() -> 'user_metadata' ->> 'full_name', ''),
        NULLIF(auth.jwt() -> 'user_metadata' ->> 'name', ''),
        NULLIF(auth.jwt() ->> 'email', ''),
        'Unknown'
    );
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_report_run_stamp ON public.report_runs;
CREATE TRIGGER trg_report_run_stamp
    BEFORE INSERT ON public.report_runs
    FOR EACH ROW EXECUTE FUNCTION public.report_run_stamp();

-- ============================================================
-- 3. Who may design
-- ============================================================
INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('report.design', 'Change report templates: edit and publish their definitions and formulas')
ON CONFLICT (permission_code) DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM tenancy.roles r
JOIN tenancy.permissions p ON p.permission_code = 'report.design'
WHERE r.role_code = 'CLIENT_ADMIN' AND r.client_id IS NULL
ON CONFLICT DO NOTHING;

-- True when the caller may change this template: tenant admins any; a client's designers their client's own.
CREATE OR REPLACE FUNCTION public.can_design_report(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.is_tenant_admin()
        OR (p_client_id IS NOT NULL AND tenancy.has_permission(p_client_id, 'report.design'));
$$;

-- ============================================================
-- 4. Row security
-- ============================================================
ALTER TABLE public.report_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_template_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.report_run_values ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Report templates readable" ON public.report_templates;
CREATE POLICY "Report templates readable" ON public.report_templates
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT c FROM tenancy.current_client_ids() AS c) OR tenancy.is_tenant_admin());

DROP POLICY IF EXISTS "Report templates written by designers" ON public.report_templates;
CREATE POLICY "Report templates written by designers" ON public.report_templates
    FOR ALL TO authenticated
    USING (public.can_design_report(client_id))
    WITH CHECK (public.can_design_report(client_id));

DROP POLICY IF EXISTS "Report template versions readable" ON public.report_template_versions;
CREATE POLICY "Report template versions readable" ON public.report_template_versions
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.report_templates t WHERE t.id = template_id));

DROP POLICY IF EXISTS "Report template versions added by designers" ON public.report_template_versions;
CREATE POLICY "Report template versions added by designers" ON public.report_template_versions
    FOR INSERT TO authenticated
    WITH CHECK (EXISTS (SELECT 1 FROM public.report_templates t WHERE t.id = template_id AND public.can_design_report(t.client_id)));

DROP POLICY IF EXISTS "Report runs readable" ON public.report_runs;
CREATE POLICY "Report runs readable" ON public.report_runs
    FOR SELECT TO authenticated
    USING (created_by = auth.uid() OR tenancy.is_tenant_admin() OR tenancy.has_entity_access(entity_id, 'READ'));

DROP POLICY IF EXISTS "Report runs made by readers" ON public.report_runs;
CREATE POLICY "Report runs made by readers" ON public.report_runs
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.has_entity_access(entity_id, 'READ'));

-- The creator records the file once it is stored, and nothing else (see the column grant below).
DROP POLICY IF EXISTS "Report runs file recorded by creator" ON public.report_runs;
CREATE POLICY "Report runs file recorded by creator" ON public.report_runs
    FOR UPDATE TO authenticated
    USING (created_by = auth.uid())
    WITH CHECK (created_by = auth.uid());

DROP POLICY IF EXISTS "Report run values readable" ON public.report_run_values;
CREATE POLICY "Report run values readable" ON public.report_run_values
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.report_runs r WHERE r.id = run_id));

DROP POLICY IF EXISTS "Report run values written with their run" ON public.report_run_values;
CREATE POLICY "Report run values written with their run" ON public.report_run_values
    FOR INSERT TO authenticated
    WITH CHECK (EXISTS (SELECT 1 FROM public.report_runs r WHERE r.id = run_id AND r.created_by = auth.uid()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.report_templates TO authenticated;
GRANT SELECT, INSERT ON public.report_template_versions TO authenticated;
GRANT SELECT, INSERT ON public.report_runs TO authenticated;
GRANT UPDATE (status, file_path, file_bytes, file_sha256, error_message) ON public.report_runs TO authenticated;
GRANT SELECT, INSERT ON public.report_run_values TO authenticated;

-- ============================================================
-- 5. Publishing a definition
-- ============================================================
-- Publishing keeps the version it replaces, bumps the version and clears the draft, in one step.
CREATE OR REPLACE FUNCTION public.publish_report_template(p_template_id UUID, p_definition JSONB, p_note TEXT DEFAULT NULL)
RETURNS public.report_templates
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
    t public.report_templates;
BEGIN
    SELECT * INTO t FROM public.report_templates WHERE id = p_template_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No report template % is visible to you', p_template_id USING ERRCODE = 'P0002';
    END IF;
    IF NOT public.can_design_report(t.client_id) THEN
        RAISE EXCEPTION 'Only report designers can publish a template' USING ERRCODE = '42501';
    END IF;
    UPDATE public.report_templates
       SET definition = p_definition,
           template_name = COALESCE(p_definition ->> 'name', template_name),
           description = COALESCE(p_definition ->> 'description', description),
           domain_code = COALESCE(p_definition ->> 'domainCode', domain_code),
           exposed_domains = COALESCE(ARRAY(SELECT jsonb_array_elements_text(p_definition -> 'exposedDomains')), exposed_domains),
           version = version + 1,
           draft = NULL,
           draft_updated_at = NULL,
           draft_updated_by = NULL,
           updated_at = now(),
           updated_by = auth.uid()
     WHERE id = p_template_id
    RETURNING * INTO t;
    INSERT INTO public.report_template_versions (template_id, version, definition, note)
    VALUES (t.id, t.version, p_definition, p_note);
    RETURN t;
END;
$$;

GRANT EXECUTE ON FUNCTION public.publish_report_template(UUID, JSONB, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_design_report(UUID) TO authenticated;

-- ============================================================
-- 6. Files
-- ============================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('reports', 'reports', FALSE, 52428800)
ON CONFLICT (id) DO NOTHING;

-- Files live under the subject's client: reports/<client id>/<run id>.pdf.
DROP POLICY IF EXISTS "Report files readable by client members" ON storage.objects;
CREATE POLICY "Report files readable by client members" ON storage.objects
    FOR SELECT TO authenticated
    USING (
        bucket_id = 'reports'
        AND (storage.foldername(name))[1] IN (SELECT c::text FROM tenancy.current_client_ids() AS c)
    );

DROP POLICY IF EXISTS "Report files written by client members" ON storage.objects;
CREATE POLICY "Report files written by client members" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
        bucket_id = 'reports'
        AND (storage.foldername(name))[1] IN (SELECT c::text FROM tenancy.current_client_ids() AS c)
    );
