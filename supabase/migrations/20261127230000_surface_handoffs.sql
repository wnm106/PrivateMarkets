-- Surface handoffs: a record's page hands the record to a mounted surface.
--
-- A composed surface (FUND_SURFACE, DEAL_PIPELINE) decides from a record's facts which tabs its
-- page shows. A handoff decides, from the same facts and with the same rule shape, that the page
-- shows a mounted surface (surfaces/<code>, the registry in apps/web/lib/surface-registry.ts)
-- instead. The surface is mounted for that record, so a CLO fund opens on the CLO surface for that
-- fund while every other fund keeps the fund page.
--
-- Handoffs are their own rows, not experiences: the surface editor rewrites a surface's
-- experiences, tabs and components on every save (public.save_surface_catalog), and a handoff has
-- no tab, so it would be lost on the next save.
--
-- The host mounts the target only when the caller may open it (its manifest's client list and
-- permissions, and the client's modules). Otherwise the record's own page is shown.

CREATE TABLE IF NOT EXISTS public.surface_handoffs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    surface_id UUID NOT NULL REFERENCES public.surface_definitions(id) ON DELETE CASCADE,
    handoff_code VARCHAR(100) NOT NULL,
    handoff_name VARCHAR(200) NOT NULL,
    description TEXT,
    target_surface_code VARCHAR(100) NOT NULL
        CHECK (target_surface_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    qualification_priority INTEGER NOT NULL DEFAULT 100,
    applicability_rules JSONB NOT NULL DEFAULT '{"logic":"AND","conditions":[]}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (surface_id, handoff_code)
);

CREATE INDEX IF NOT EXISTS idx_surface_handoffs_surface
    ON public.surface_handoffs(surface_id) WHERE is_active;

COMMENT ON TABLE public.surface_handoffs IS
    'A record whose facts meet applicability_rules opens on the mounted surface target_surface_code (route /s/<code>, mounted for that record) instead of the composed surface''s page. The lowest qualification_priority that qualifies wins. A rule with no conditions never qualifies.';
COMMENT ON COLUMN public.surface_handoffs.target_surface_code IS
    'Code of a mounted surface (surfaces/<code>/src/manifest.ts). The host falls back to the record''s own page when the caller may not open it.';

ALTER TABLE public.surface_handoffs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS surface_handoffs_select ON public.surface_handoffs;
CREATE POLICY surface_handoffs_select ON public.surface_handoffs
  FOR SELECT TO authenticated
  USING (public.surface_visible(surface_id));

DROP POLICY IF EXISTS surface_handoffs_write ON public.surface_handoffs;
CREATE POLICY surface_handoffs_write ON public.surface_handoffs
  FOR ALL TO authenticated
  USING (public.surface_writable(surface_id))
  WITH CHECK (public.surface_writable(surface_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.surface_handoffs TO authenticated;
GRANT ALL ON public.surface_handoffs TO service_role;
