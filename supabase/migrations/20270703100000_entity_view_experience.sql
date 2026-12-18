-- Views gain their presentation: filter categories, KPI cards, cell highlight
-- rules, conditional columns (columns[].when / columns[].set, inside the JSON)
-- and row detail sections. All of it is configuration over fields the view
-- already reaches; no attribute code is named in code.

ALTER TABLE public.entity_views
    ADD COLUMN IF NOT EXISTS facets JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS kpis JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS highlights JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS detail JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.entity_views
    DROP CONSTRAINT IF EXISTS entity_views_facets_array,
    DROP CONSTRAINT IF EXISTS entity_views_kpis_array,
    DROP CONSTRAINT IF EXISTS entity_views_highlights_array,
    DROP CONSTRAINT IF EXISTS entity_views_detail_array;

ALTER TABLE public.entity_views
    ADD CONSTRAINT entity_views_facets_array CHECK (jsonb_typeof(facets) = 'array'),
    ADD CONSTRAINT entity_views_kpis_array CHECK (jsonb_typeof(kpis) = 'array'),
    ADD CONSTRAINT entity_views_highlights_array CHECK (jsonb_typeof(highlights) = 'array'),
    ADD CONSTRAINT entity_views_detail_array CHECK (jsonb_typeof(detail) = 'array');

COMMENT ON COLUMN public.entity_views.facets IS
    'Filter categories offered above the grid: [{ field, label?, style?: chips|select }].';
COMMENT ON COLUMN public.entity_views.kpis IS
    'KPI cards above the grid: [{ label, field?, aggregate, where?, weightField?, format? }].';
COMMENT ON COLUMN public.entity_views.highlights IS
    'Cell highlight rules: [{ id?, field, when: [{ field, operator, value? }], tone, badge? }].';
COMMENT ON COLUMN public.entity_views.detail IS
    'Row detail sections: [{ id?, title, kind: fields|compare|related|peers, when?, fields?, rows?, lookup?, matchField?, fromLabel?, toLabel? }].';

NOTIFY pgrst, 'reload schema';
