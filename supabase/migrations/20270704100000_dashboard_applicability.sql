-- Record-scoped dashboards choose themselves from the subject's facts.
--
-- A dashboard belongs to a family (for example POSITION_DETAIL). Within a
-- family, dashboards with applicability rules qualify for a record when its
-- attributes and relationships meet the rules using the same evaluator as
-- surface composition. The lowest qualification_priority among qualified
-- dashboards wins; a dashboard with no conditions is the family fallback.
--
-- Parameters may name an attributeCode so a dashboard can start from a value
-- on the record being viewed, in addition to its declared default.

ALTER TABLE public.dashboard_templates
    ADD COLUMN IF NOT EXISTS family_code VARCHAR(100),
    ADD COLUMN IF NOT EXISTS applicability_rules JSONB NOT NULL DEFAULT '{"logic":"AND","conditions":[]}'::jsonb,
    ADD COLUMN IF NOT EXISTS qualification_priority INTEGER NOT NULL DEFAULT 100;

CREATE INDEX IF NOT EXISTS idx_dashboard_templates_family
    ON public.dashboard_templates (domain_code, family_code, qualification_priority);

COMMENT ON COLUMN public.dashboard_templates.family_code IS
    'A group of dashboards that compete for the same place, such as POSITION_DETAIL. Null for a standalone dashboard.';
COMMENT ON COLUMN public.dashboard_templates.applicability_rules IS
    'JSON rules: { logic: AND|OR, conditions: [{ attributeCode, operator, value, group?, join? }] }. Empty conditions qualify for every record as the family fallback.';
COMMENT ON COLUMN public.dashboard_templates.qualification_priority IS
    'Lowest priority among qualified dashboards in a family wins. Ties prefer a client-owned dashboard, then dashboard_code.';

NOTIFY pgrst, 'reload schema';
