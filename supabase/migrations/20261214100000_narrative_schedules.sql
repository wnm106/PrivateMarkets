-- Narratives on a schedule.
--
-- A narrative already runs for one record and keeps every run with that record. This lets a person
-- put a narrative on a schedule for a record, from the record's Narrative tab, so a fresh report is
-- written without anyone opening the page.
--
--   * A schedule is an ops.job_schedules row of job type narrative.run, payload
--     {narrativeId, entityId, asOf}. The worker runs it (packages/worker/src/narratives.ts) through
--     lib/narrative-orchestrator.ts, the same steps the app's route takes.
--   * The worker writes the run as the client's workflow service account, after checking that the
--     person who made the schedule still belongs to the client and can read the record. The run says
--     so: origin SCHEDULE, schedule_id, and requested_by, the person it was written for.
--   * Only a workflow service account may write a SCHEDULE run or set schedule_id or requested_by,
--     so a person cannot pass a run off as someone else's.
--   * narrative_schedules / narrative_schedule_save / narrative_schedule_delete are the record's own
--     schedules. Anyone who can read the record may schedule a narrative on it (as anyone who can
--     read it may run one now); only job.manage or the schedule's maker may change or remove one.

-- ---------------------------------------------------------------------------
-- 1. Where a run came from
-- ---------------------------------------------------------------------------
ALTER TABLE public.narrative_runs DROP CONSTRAINT IF EXISTS narrative_runs_origin_check;
ALTER TABLE public.narrative_runs
    ADD CONSTRAINT narrative_runs_origin_check CHECK (origin IN ('APP', 'MCP', 'SCHEDULE'));

ALTER TABLE public.narrative_runs
    ADD COLUMN IF NOT EXISTS schedule_id UUID REFERENCES ops.job_schedules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.narrative_runs.schedule_id IS 'The schedule that wrote this run (origin SCHEDULE).';
COMMENT ON COLUMN public.narrative_runs.requested_by IS 'The person a scheduled run was written for: the schedule''s maker. created_by is the workflow service account that wrote it.';

CREATE OR REPLACE FUNCTION public.narrative_run_guard_schedule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, ops, pg_temp
AS $$
BEGIN
    IF (NEW.origin = 'SCHEDULE' OR NEW.schedule_id IS NOT NULL OR NEW.requested_by IS NOT NULL)
       AND (TG_OP = 'INSERT'
            OR NEW.origin IS DISTINCT FROM OLD.origin
            OR NEW.schedule_id IS DISTINCT FROM OLD.schedule_id
            OR NEW.requested_by IS DISTINCT FROM OLD.requested_by)
       AND NOT EXISTS (SELECT 1 FROM ops.workflow_service_accounts a WHERE a.user_id = auth.uid()) THEN
        RAISE EXCEPTION 'Only a scheduled run made by the worker can be marked as scheduled' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_narrative_run_guard_schedule ON public.narrative_runs;
CREATE TRIGGER trg_narrative_run_guard_schedule
    BEFORE INSERT OR UPDATE ON public.narrative_runs
    FOR EACH ROW EXECUTE FUNCTION public.narrative_run_guard_schedule();

-- ---------------------------------------------------------------------------
-- 2. A record's narrative schedules
-- ---------------------------------------------------------------------------

-- What a schedule says, as the Narrative tab shows it.
CREATE OR REPLACE FUNCTION ops.narrative_schedule_json(s ops.job_schedules)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', s.id,
        'clientId', s.client_id,
        'narrativeId', s.payload ->> 'narrativeId',
        'entityId', s.payload ->> 'entityId',
        'asOf', COALESCE(s.payload ->> 'asOf', 'today'),
        'cronExpression', s.cron_expression,
        'timezone', s.timezone,
        'isActive', s.is_active,
        'nextRunAt', s.next_run_at,
        'lastRunAt', s.last_run_at,
        'lastRunStatus', (SELECT r.status FROM ops.job_runs AS r WHERE r.id = s.last_run_id),
        'lastRunError', (SELECT r.error_message FROM ops.job_runs AS r WHERE r.id = s.last_run_id),
        'createdBy', s.created_by,
        'createdByLabel', (
            SELECT COALESCE(NULLIF(u.raw_user_meta_data ->> 'full_name', ''), NULLIF(u.raw_user_meta_data ->> 'name', ''), u.email)
            FROM auth.users u WHERE u.id = s.created_by
        ),
        'mine', s.created_by = auth.uid(),
        'canChange', s.created_by = auth.uid() OR ops.can_manage(s.client_id)
    );
$$;

-- Every narrative schedule on one record the caller can read, in the clients the caller works in.
CREATE OR REPLACE FUNCTION public.narrative_schedules(p_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, public, pg_temp
AS $$
BEGIN
    IF p_entity_id IS NULL OR NOT tenancy.has_entity_access(p_entity_id, 'READ') THEN
        RETURN '[]'::jsonb;
    END IF;
    RETURN COALESCE((
        SELECT jsonb_agg(ops.narrative_schedule_json(s) ORDER BY s.created_at)
        FROM ops.job_schedules s
        WHERE s.job_type = 'narrative.run'
          AND s.payload ->> 'entityId' = p_entity_id::text
          AND s.client_id IN (SELECT tenancy.current_client_ids())
    ), '[]'::jsonb);
END;
$$;

-- Adds or changes a schedule for one narrative on one record. next_run_at is worked out from the
-- cron by the caller (the GraphQL resolver), as job_schedule_save takes it.
CREATE OR REPLACE FUNCTION public.narrative_schedule_save(
    p_id UUID,
    p_client_id UUID,
    p_narrative_id UUID,
    p_entity_id UUID,
    p_cron_expression TEXT,
    p_timezone TEXT,
    p_as_of TEXT,
    p_is_active BOOLEAN,
    p_next_run_at TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, public, pg_temp
AS $$
DECLARE
    v_row ops.job_schedules;
    v_name TEXT;
    v_entity TEXT;
    v_payload JSONB;
BEGIN
    IF p_narrative_id IS NULL OR p_entity_id IS NULL OR NULLIF(btrim(COALESCE(p_cron_expression, '')), '') IS NULL THEN
        RAISE EXCEPTION 'A narrative, a record and a schedule are required' USING ERRCODE = '22023';
    END IF;
    IF COALESCE(p_as_of, 'today') NOT IN ('today', 'month_end', 'quarter_end') THEN
        RAISE EXCEPTION 'The As Of date must be today, month_end or quarter_end' USING ERRCODE = '22023';
    END IF;
    IF NOT tenancy.has_entity_access(p_entity_id, 'READ') THEN
        RAISE EXCEPTION 'You cannot see this record' USING ERRCODE = '42501';
    END IF;
    SELECT narrative_name INTO v_name FROM public.narrative_templates WHERE id = p_narrative_id AND is_active;
    IF v_name IS NULL THEN
        RAISE EXCEPTION 'That narrative was not found or is switched off' USING ERRCODE = 'P0002';
    END IF;
    SELECT entity_name INTO v_entity FROM entity_instances.master_entities WHERE id = p_entity_id;
    v_payload := jsonb_build_object('narrativeId', p_narrative_id, 'entityId', p_entity_id, 'asOf', COALESCE(p_as_of, 'today'));

    IF p_id IS NULL THEN
        IF p_client_id IS NULL OR p_client_id NOT IN (SELECT tenancy.current_client_ids()) THEN
            RAISE EXCEPTION 'Open the client you are working in first' USING ERRCODE = '42501';
        END IF;
        INSERT INTO ops.job_schedules (
            client_id, schedule_code, schedule_name, job_type, payload, cron_expression,
            timezone, is_active, max_attempts, next_run_at, created_by
        ) VALUES (
            p_client_id,
            'NARRATIVE-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
            left(v_name || ': ' || COALESCE(v_entity, 'record'), 200),
            'narrative.run', v_payload, btrim(p_cron_expression),
            COALESCE(NULLIF(btrim(COALESCE(p_timezone, '')), ''), 'UTC'),
            COALESCE(p_is_active, TRUE), 2, p_next_run_at, auth.uid()
        )
        RETURNING * INTO v_row;
    ELSE
        SELECT * INTO v_row FROM ops.job_schedules WHERE id = p_id AND job_type = 'narrative.run';
        IF NOT FOUND OR v_row.client_id NOT IN (SELECT tenancy.current_client_ids()) THEN
            RAISE EXCEPTION 'Schedule was not found' USING ERRCODE = 'P0002';
        END IF;
        IF v_row.created_by IS DISTINCT FROM auth.uid() AND NOT ops.can_manage(v_row.client_id) THEN
            RAISE EXCEPTION 'Only the person who made this schedule, or someone who manages jobs, can change it' USING ERRCODE = '42501';
        END IF;
        UPDATE ops.job_schedules
           SET schedule_name = left(v_name || ': ' || COALESCE(v_entity, 'record'), 200),
               payload = v_payload,
               cron_expression = btrim(p_cron_expression),
               timezone = COALESCE(NULLIF(btrim(COALESCE(p_timezone, '')), ''), 'UTC'),
               is_active = COALESCE(p_is_active, TRUE),
               next_run_at = p_next_run_at,
               updated_at = NOW()
         WHERE id = p_id
        RETURNING * INTO v_row;
    END IF;
    RETURN ops.narrative_schedule_json(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.narrative_schedule_delete(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, public, pg_temp
AS $$
DECLARE
    v_row ops.job_schedules;
BEGIN
    SELECT * INTO v_row FROM ops.job_schedules WHERE id = p_id AND job_type = 'narrative.run';
    IF NOT FOUND OR v_row.client_id NOT IN (SELECT tenancy.current_client_ids()) THEN
        RETURN FALSE;
    END IF;
    IF v_row.created_by IS DISTINCT FROM auth.uid() AND NOT ops.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'Only the person who made this schedule, or someone who manages jobs, can remove it' USING ERRCODE = '42501';
    END IF;
    DELETE FROM ops.job_schedules WHERE id = p_id;
    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION ops.narrative_schedule_json(ops.job_schedules) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.narrative_run_guard_schedule() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.narrative_schedules(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.narrative_schedule_save(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.narrative_schedule_delete(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.narrative_schedules(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.narrative_schedule_save(UUID, UUID, UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.narrative_schedule_delete(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
