-- The Data quality dashboard kept for a minute per caller scope (docs/PERFORMANCE_TESTS.md, page budgets).
--
-- Why: data_quality_dashboard() checks every rule against every record each time it is
-- asked: about 46k checks and 2.5 s on hosted for every entity type (2026-12-08). The
-- page asks on open, again with the per-record lists, and every 15 s in the background,
-- in each open tab.
--
-- What changes: public.data_quality_dashboard_kept() takes the same arguments and answers
-- from data_quality.dashboard_kept when the same question was answered for the same caller
-- scope less than 60 seconds ago; otherwise it asks data_quality_dashboard() and keeps the
-- answer. A figure is at most a minute old. data_quality_dashboard() is unchanged and stays
-- exact.
--
-- The same caller scope: the answer depends on who asks only through the records, rules
-- and attributes the caller may see. The key holds tenancy.caller_identity() (clients,
-- permissions, admin and support session) and tenancy.caller_scope() (open and grant
-- clients, hidden attributes, MFA), so two people share an answer only when both are
-- identical. The caller's own id is added when records are granted one by one (any
-- entity grant exists) or for "My records".
--
-- Not kept: a past Knowledge date (the answer is fixed, but rarely asked twice) is
-- answered live, as is any call while the setting
-- data_quality.dashboard_keep_seconds is '0'.
--
-- Safety: the table has row security on and no policies, and only this definer function
-- reads or writes it. Rows older than 10 minutes are removed when a new answer is kept.

CREATE UNLOGGED TABLE IF NOT EXISTS data_quality.dashboard_kept (
    cache_key   text PRIMARY KEY,
    result      jsonb NOT NULL,
    computed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE data_quality.dashboard_kept IS
    'Answers of data_quality_dashboard() kept for 60 s per question and caller scope (data_quality_dashboard_kept). A cache: unlogged, never copied.';

ALTER TABLE data_quality.dashboard_kept ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON data_quality.dashboard_kept FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.data_quality_dashboard_kept(
    p_domain_code text DEFAULT NULL,
    p_from_date date DEFAULT NULL,
    p_to_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL,
    p_entity_id uuid DEFAULT NULL,
    p_sections text[] DEFAULT NULL,
    p_mine boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = public, data_quality, tenancy, pg_temp
AS $$
DECLARE
    v_keep_seconds integer := COALESCE(NULLIF(current_setting('data_quality.dashboard_keep_seconds', TRUE), '')::integer, 60);
    v_key text;
    v_result jsonb;
BEGIN
    IF v_keep_seconds <= 0 OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now()) THEN
        RETURN public.data_quality_dashboard(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_sections, p_mine);
    END IF;

    v_key := md5(concat_ws(E'\x1f',
        COALESCE(NULLIF(btrim(p_domain_code), ''), '*'),
        COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1)::text,
        COALESCE(p_to_date, CURRENT_DATE)::text,
        COALESCE(p_entity_id::text, '*'),
        COALESCE(array_to_string(ARRAY(SELECT s FROM unnest(p_sections) s ORDER BY s), ','), '<all>'),
        COALESCE(p_mine, FALSE)::text,
        tenancy.caller_identity()::text,
        tenancy.caller_scope()::text,
        CASE WHEN COALESCE(p_mine, FALSE) OR EXISTS (SELECT 1 FROM tenancy.entity_grants)
             THEN COALESCE(auth.uid()::text, '') ELSE '' END));

    SELECT k.result INTO v_result
    FROM data_quality.dashboard_kept k
    WHERE k.cache_key = v_key
      AND k.computed_at > clock_timestamp() - make_interval(secs => v_keep_seconds);
    IF FOUND THEN
        RETURN v_result;
    END IF;

    v_result := public.data_quality_dashboard(p_domain_code, p_from_date, p_to_date, p_knowledge_date, p_entity_id, p_sections, p_mine);

    INSERT INTO data_quality.dashboard_kept (cache_key, result, computed_at)
    VALUES (v_key, v_result, clock_timestamp())
    ON CONFLICT (cache_key) DO UPDATE SET result = EXCLUDED.result, computed_at = EXCLUDED.computed_at;
    DELETE FROM data_quality.dashboard_kept WHERE computed_at < clock_timestamp() - interval '10 minutes';

    RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean) IS
    'data_quality_dashboard() kept for 60 s per question and caller scope. A figure is at most a minute old; a past Knowledge date is answered live.';

REVOKE ALL ON FUNCTION public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean) TO authenticated, service_role;
