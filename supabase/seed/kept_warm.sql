-- The warm job's schedule: every minute, for every client (a platform job).
-- Needs migration 20270630100000_kept_warm. Safe to run again.
-- What it warms is not seeded: it is what people asked for in the last 7 days
-- (kept.asks), for the pages each client keeps ready (kept.warm_on: Client Management >
-- Kept ready, else the shared default in kept_questions.sql).

INSERT INTO ops.job_schedules (client_id, schedule_code, schedule_name, job_type, payload, cron_expression, timezone, is_active, max_attempts, next_run_at, created_by)
SELECT NULL, 'KEPT_WARM', 'Keep pages ready', 'kept.warm', '{"budgetMs": 20000, "limit": 12}'::JSONB, '* * * * *', 'UTC', TRUE, 1, NOW(), NULL
WHERE NOT EXISTS (SELECT 1 FROM ops.job_schedules WHERE client_id IS NULL AND schedule_code = 'KEPT_WARM');
