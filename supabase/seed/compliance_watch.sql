-- The compliance watch's schedule: every minute, for every client (a platform job).
-- Needs migration 20261219130000_compliance_dirty_scopes. Safe to run again.
-- What the watch reads is not seeded: it comes from each rule's own definition
-- (compliance.rule_read_paths), so a new rule or a changed one is picked up on the next look.

INSERT INTO ops.job_schedules (client_id, schedule_code, schedule_name, job_type, payload, cron_expression, timezone, is_active, max_attempts, next_run_at, created_by)
SELECT NULL, 'COMPLIANCE_WATCH', 'Compliance watch', 'compliance.watch', '{}'::JSONB, '* * * * *', 'UTC', TRUE, 1, NOW(), NULL
WHERE NOT EXISTS (SELECT 1 FROM ops.job_schedules WHERE client_id IS NULL AND schedule_code = 'COMPLIANCE_WATCH');
