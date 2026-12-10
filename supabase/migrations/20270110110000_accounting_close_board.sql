-- Accounting: the close board. accounting_books also says where each book's
-- month-end close stands (20270110100000_accounting_period_close.sql): the
-- month it is closed through, the month in review and who submitted it, and
-- a reopened month. The All funds page lists every fund by how far behind
-- its close is. The rest of the function is unchanged from
-- 20261213110000_accounting_as_known_runs.sql.
--
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.accounting_books()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
    WITH current AS (
        SELECT DISTINCT ON (book_id, basis_code) *
        FROM accounting.coverage
        WHERE position_id IS NULL
          AND client_id IN (SELECT tenancy.current_client_ids())
        ORDER BY book_id, basis_code, set_at DESC
    ),
    visible AS (
        SELECT c.* FROM current c WHERE accounting.can_read(c.book_id)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'bookId', v.book_id,
        'bookCode', e.entity_code,
        'bookName', e.entity_name,
        'clientId', v.client_id,
        'basis', v.basis_code,
        'mode', v.mode,
        'startsOn', v.starts_on,
        'lockedThrough', accounting.locked_through(v.book_id, v.basis_code),
        'positionOverrides', (SELECT COUNT(DISTINCT p.position_id) FROM accounting.coverage p WHERE p.book_id = v.book_id AND p.basis_code = v.basis_code AND p.position_id IS NOT NULL),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                      'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags))
            FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code AND r.kind = 'LIVE'
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'eventsSinceRun', (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = v.book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = v.book_id AND r.basis_code = v.basis_code AND r.kind = 'LIVE'), '-infinity'::TIMESTAMPTZ)
        ),
        -- The month-end close: the latest month whose last step is CLOSED, and the month in review if there is one.
        'closedThrough', (
            SELECT MAX(s.period_end) FROM (
                SELECT DISTINCT ON (c.period_end) c.period_end, c.action
                FROM accounting.period_closes c WHERE c.book_id = v.book_id AND c.basis_code = v.basis_code
                ORDER BY c.period_end, c.at DESC
            ) s WHERE s.action = 'CLOSED'
        ),
        'inReview', (
            SELECT jsonb_build_object('periodEnd', s.period_end, 'byName', s.actor_name, 'at', s.at) FROM (
                SELECT DISTINCT ON (c.period_end) c.period_end, c.action, c.actor_name, c.at
                FROM accounting.period_closes c WHERE c.book_id = v.book_id AND c.basis_code = v.basis_code
                ORDER BY c.period_end, c.at DESC
            ) s WHERE s.action = 'SUBMITTED' ORDER BY s.period_end LIMIT 1
        ),
        'reopened', (
            SELECT MIN(s.period_end) FROM (
                SELECT DISTINCT ON (c.period_end) c.period_end, c.action
                FROM accounting.period_closes c WHERE c.book_id = v.book_id AND c.basis_code = v.basis_code
                ORDER BY c.period_end, c.at DESC
            ) s WHERE s.action = 'REOPENED'
        ),
        'canManage', accounting.can_manage(v.book_id)
    ) ORDER BY e.entity_name, v.basis_code), '[]'::JSONB)
    FROM visible v
    JOIN entity_instances.master_entities e ON e.id = v.book_id;
$$;

NOTIFY pgrst, 'reload schema';
