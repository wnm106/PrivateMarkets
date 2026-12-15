-- The Data quality page gets the same time limit as the dashboard it reads.
--
-- Why: on 2026-12-15 the page on tapestr.ai showed "That date was stopped because it took
-- too long". public.data_quality_dashboard carries SET statement_timeout = '30s', because it
-- checks every active rule against every record in scope (54k checks, 180 rules, 5.8k
-- records on hosted) and takes 4 to 7 s on the hosted Micro database when it is quiet.
-- PostgREST applies a function's own statement_timeout to the call it makes (hoisted
-- setting), so a direct call runs to 30 s: pg_stat_statements on hosted shows direct calls
-- of up to 12.6 s as the authenticated role. But the page does not call it directly. It
-- calls public.data_quality_dashboard_kept (20270101140000), which had no time limit of its
-- own, so the call kept the authenticated role's 8 s. A SET inside the call does not move
-- a limit already running. Whenever the kept answer was stale (any write by the client, a
-- new day, or 10 minutes) the page worked the figures out again inside 8 s, and on a busy
-- moment that failed. Its completed calls topped out at 6.9 s; the ones past 8 s were
-- cancelled.
--
-- What changes: the wrapper, and data_quality.resolve_consensus (the only other function
-- the authenticated role can call that calls the dashboard), carry the dashboard's 30 s.
-- npm run guard:db (check 11) now refuses a function the authenticated role can call that
-- calls a function with its own statement_timeout without carrying one itself.
--
-- No data changes. Answers already kept stay valid.

ALTER FUNCTION public.data_quality_dashboard_kept(text, date, date, timestamptz, uuid, text[], boolean)
    SET statement_timeout = '30s';

ALTER FUNCTION data_quality.resolve_consensus(uuid, text, date, text, text, text)
    SET statement_timeout = '30s';

NOTIFY pgrst, 'reload schema';
