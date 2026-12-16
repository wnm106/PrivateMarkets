-- What the data quality reviewer has already been given, so a full pass sends
-- only what is new. One row per record per group (RULE:<rule>:<type> or
-- MISSING:<attribute>:<type>), with a fingerprint of the failing value it saw
-- and the run it went to. Whatever came of it counts as seen: a proposal still
-- open, no proposal, or a rejected one. A record drops out of a later pass when
-- it is still in the group with the same value; it comes back when its value
-- changes. Rows of a run that failed or was cancelled do not count.
--
-- Written by the GraphQL startDqFullReview mutation when it starts each run of
-- a pass, read by it to work out the delta, and read by the reviewer's plan step
-- (get_dq_review_plan, get_dq_group_members) to narrow each group to the
-- records its run was given. See docs/WORKFLOWS.md, "The full pass".

CREATE TABLE IF NOT EXISTS data_quality.reviewer_seen (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    group_key TEXT NOT NULL,
    entity_id UUID NOT NULL,
    -- A short fingerprint of the failing value, never the value itself.
    value_hash TEXT NOT NULL,
    pass_id UUID NOT NULL,
    pass_run INTEGER NOT NULL,
    run_id UUID NOT NULL REFERENCES ops.workflow_runs(id) ON DELETE CASCADE,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, group_key, entity_id)
);
CREATE INDEX IF NOT EXISTS reviewer_seen_pass ON data_quality.reviewer_seen (pass_id, pass_run, group_key);
CREATE INDEX IF NOT EXISTS reviewer_seen_run ON data_quality.reviewer_seen (run_id);
ALTER TABLE data_quality.reviewer_seen ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE data_quality.reviewer_seen IS
    'What the data quality reviewer has been given, by group and record, with a fingerprint of the failing value. A full pass sends only records not seen with their current value. Read and written only through dq_reviewer_seen, dq_reviewer_mark_seen and dq_reviewer_pass_records.';

-- Everything the reviewer has seen in the client, from runs that did not fail.
CREATE OR REPLACE FUNCTION public.dq_reviewer_seen(p_client_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
SET statement_timeout = '20s'
AS $$
    -- One JSON list, so no row limit on the API cuts it short.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('groupKey', s.group_key, 'entityId', s.entity_id, 'valueHash', s.value_hash)), '[]'::jsonb)
    FROM data_quality.reviewer_seen AS s
    JOIN ops.workflow_runs AS r ON r.id = s.run_id
    WHERE s.client_id = p_client_id
      AND ops.workflow_can_see(p_client_id)
      AND r.status NOT IN ('FAILED', 'CANCELLED');
$$;
COMMENT ON FUNCTION public.dq_reviewer_seen(UUID) IS
    'What the data quality reviewer has been given in this client, as [{groupKey, entityId, valueHash}], with the fingerprint of the value it saw. Rows of failed or cancelled runs are left out, so their records are sent again.';

-- Records what one run of a pass was given. Only the person who started the run, on a run of this pass.
CREATE OR REPLACE FUNCTION public.dq_reviewer_mark_seen(p_run_id UUID, p_items JSONB)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
SET statement_timeout = '20s'
AS $$
DECLARE
    v_run ops.workflow_runs%ROWTYPE;
    v_pass UUID;
    v_count INTEGER;
BEGIN
    SELECT * INTO v_run FROM ops.workflow_runs WHERE id = p_run_id;
    IF NOT FOUND OR v_run.client_id IS NULL OR NOT ops.workflow_can_see(v_run.client_id) THEN
        RAISE EXCEPTION 'No such run' USING ERRCODE = 'P0002';
    END IF;
    IF v_run.started_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Only the person who started the run records what it was given' USING ERRCODE = '42501';
    END IF;
    v_pass := NULLIF(v_run.input #>> '{pass,id}', '')::uuid;
    IF v_pass IS NULL THEN
        RAISE EXCEPTION 'That run is not part of a full pass' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'Items must be a list' USING ERRCODE = '22023';
    END IF;

    INSERT INTO data_quality.reviewer_seen (client_id, group_key, entity_id, value_hash, pass_id, pass_run, run_id, seen_at)
    SELECT DISTINCT ON (upper(item ->> 'groupKey'), (item ->> 'entityId')::uuid)
           v_run.client_id, upper(item ->> 'groupKey'), (item ->> 'entityId')::uuid, left(COALESCE(item ->> 'valueHash', ''), 32),
           v_pass, COALESCE((v_run.input #>> '{pass,run}')::int, 1), v_run.id, NOW()
    FROM jsonb_array_elements(p_items) AS item
    WHERE COALESCE(item ->> 'groupKey', '') <> '' AND COALESCE(item ->> 'entityId', '') ~ '^[0-9a-fA-F-]{36}$'
    ON CONFLICT (client_id, group_key, entity_id) DO UPDATE
       SET value_hash = EXCLUDED.value_hash, pass_id = EXCLUDED.pass_id, pass_run = EXCLUDED.pass_run, run_id = EXCLUDED.run_id, seen_at = EXCLUDED.seen_at;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;
COMMENT ON FUNCTION public.dq_reviewer_mark_seen(UUID, JSONB) IS
    'Records the records one run of a full pass was given: [{groupKey, entityId, valueHash}]. Only the person who started the run, on a run of a pass.';

-- The records one run of a pass was given for a group, for its plan step to narrow the group to them.
CREATE OR REPLACE FUNCTION public.dq_reviewer_pass_records(p_pass_id UUID, p_pass_run INTEGER, p_group_key TEXT)
RETURNS UUID[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = data_quality, ops, tenancy, pg_temp
SET statement_timeout = '20s'
AS $$
    SELECT COALESCE(array_agg(s.entity_id), '{}')
    FROM data_quality.reviewer_seen AS s
    WHERE s.pass_id = p_pass_id AND s.pass_run = p_pass_run AND s.group_key = upper(p_group_key)
      AND ops.workflow_can_see(s.client_id);
$$;
COMMENT ON FUNCTION public.dq_reviewer_pass_records(UUID, INTEGER, TEXT) IS
    'The records a run of a full pass was given for one group: the ones new to the reviewer or whose value changed since it last saw them.';

-- No kept answer reads it: it only narrows what a full pass sends, and a pass writes thousands of rows.
SELECT kept.unwatched('data_quality.reviewer_seen', 'The reviewer''s memory of what a full pass sent. No kept answer reads it.');

REVOKE ALL ON TABLE data_quality.reviewer_seen FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dq_reviewer_seen(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_reviewer_mark_seen(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dq_reviewer_pass_records(UUID, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dq_reviewer_seen(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dq_reviewer_mark_seen(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dq_reviewer_pass_records(UUID, INTEGER, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
