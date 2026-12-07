-- A narrative schedule names the person who made it by their profile's display name, as the
-- worker names them on the runs it writes ("<name> (scheduled)"), and falls back to the sign-in
-- metadata and then the email only when there is no profile. 20261214100000 showed the email to
-- everyone who can read the record.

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
            SELECT COALESCE(
                NULLIF((SELECT p.display_name FROM tenancy.profiles AS p WHERE p.id = u.id), ''),
                NULLIF(u.raw_user_meta_data ->> 'full_name', ''),
                NULLIF(u.raw_user_meta_data ->> 'name', ''),
                u.email
            )
            FROM auth.users u WHERE u.id = s.created_by
        ),
        'mine', s.created_by = auth.uid(),
        'canChange', s.created_by = auth.uid() OR ops.can_manage(s.client_id)
    );
$$;

REVOKE ALL ON FUNCTION ops.narrative_schedule_json(ops.job_schedules) FROM PUBLIC, anon, authenticated;
