-- Records views can remember their row grouping, such as ["fund.entity_name"],
-- while still listing the underlying records so a row can open its detail.
-- Detail sections can also reference a dashboard family resolved from the row's facts;
-- that lives in the existing detail JSON (kind = "dashboard").

ALTER TABLE public.entity_views
    ADD COLUMN IF NOT EXISTS row_group JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.entity_views
    DROP CONSTRAINT IF EXISTS entity_views_row_group_array;
ALTER TABLE public.entity_views
    ADD CONSTRAINT entity_views_row_group_array CHECK (jsonb_typeof(row_group) = 'array');

COMMENT ON COLUMN public.entity_views.row_group IS
    'Records view row grouping in order: column grid fields such as ["fund.entity_name"].';

NOTIFY pgrst, 'reload schema';
