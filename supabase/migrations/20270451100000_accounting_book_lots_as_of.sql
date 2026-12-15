-- A book's lots as of its last day.
--
-- accounting.lots holds each lot as it stands after the last thing booked, so a
-- book read as of an earlier day showed a lot bought later, and a later PIK or
-- paydown inside a lot's face and cost, while the balances beside them did not.
-- accounting_book now also returns the face moves after the last day and the
-- amortization stretches that run past it. The reader
-- (packages/graphql/src/lib/accounting/lots-as-of.ts, the one place a
-- position's and a facility's lots are restated too) takes them back out.
-- Function only: no schema or records change.

CREATE OR REPLACE FUNCTION public.accounting_book(
    p_book_id UUID,
    p_basis_code TEXT,
    p_from DATE DEFAULT NULL,
    p_to DATE DEFAULT NULL,
    p_run_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_to DATE := COALESCE(p_to, CURRENT_DATE);
    v_from DATE := COALESCE(p_from, date_trunc('month', COALESCE(p_to, CURRENT_DATE))::DATE);
    v_known accounting.runs;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from > v_to THEN
        RAISE EXCEPTION 'The first day is after the last.' USING ERRCODE = '22023';
    END IF;
    v_known := accounting.known_run(p_book_id, p_basis_code, p_run_id);

    RETURN jsonb_build_object(
        'bookId', p_book_id,
        'bookName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = p_book_id),
        'basis', p_basis_code,
        'from', v_from,
        'to', v_to,
        'asKnown', CASE WHEN v_known.id IS NULL THEN NULL ELSE jsonb_build_object('runId', v_known.id, 'knowledgeAt', v_known.knowledge_at, 'finishedAt', v_known.finished_at) END,
        'setup', accounting.setup_for(v_client),
        'coverage', CASE WHEN v_known.id IS NULL THEN accounting.coverage_for(p_book_id) ELSE accounting.coverage_at(p_book_id, v_known.knowledge_at) END,
        'lockedThrough', CASE WHEN v_known.id IS NULL THEN accounting.locked_through(p_book_id, p_basis_code) ELSE v_known.locked_through END,
        'canManage', accounting.can_manage(p_book_id) AND v_known.id IS NULL,
        'locks', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lockedThrough', l.locked_through, 'postedEntries', l.posted_entries, 'note', l.note,
                                                'lockedAt', l.locked_at, 'lockedBy', l.locked_by) ORDER BY l.locked_at DESC)
            FROM (SELECT * FROM accounting.day_locks WHERE book_id = p_book_id AND basis_code = p_basis_code
                    AND (v_known.id IS NULL OR locked_at <= v_known.knowledge_at)
                  ORDER BY locked_at DESC LIMIT 60) l
        ), '[]'::JSONB),
        'lastRun', (
            SELECT jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'lockedThrough', r.locked_through, 'events', r.event_count,
                                      'entries', r.entry_count, 'adjustments', r.adjustment_count, 'flags', r.flags, 'skipped', r.skipped, 'replaced', r.replaced,
                                      'kind', r.kind, 'knowledgeAt', r.knowledge_at)
            FROM accounting.runs r
            WHERE CASE WHEN v_known.id IS NULL THEN r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE' ELSE r.id = v_known.id END
            ORDER BY r.finished_at DESC LIMIT 1
        ),
        'runs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', r.id, 'finishedAt', r.finished_at, 'events', r.event_count, 'entries', r.entry_count,
                                                'adjustments', r.adjustment_count, 'flags', jsonb_array_length(r.flags), 'replaced', r.replaced) ORDER BY r.finished_at DESC)
            FROM (SELECT * FROM accounting.runs WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE' ORDER BY finished_at DESC LIMIT 20) r
        ), '[]'::JSONB),
        'eventsSinceRun', CASE WHEN v_known.id IS NULL THEN (
            SELECT COUNT(*) FROM accounting.events ev
            WHERE ev.book_id = p_book_id
              AND ev.recorded_at > COALESCE((SELECT MAX(r.finished_at) FROM accounting.runs r WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE'), '-infinity'::TIMESTAMPTZ)
        ) ELSE 0 END,
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('account', b.account_code, 'amount', b.amount) ORDER BY b.account_code)
            FROM (
                SELECT l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) < v_from
                GROUP BY l.account_code
                HAVING SUM(l.amount) <> 0
            ) b
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(x.line ORDER BY x.accounting_date, x.entry_key, x.line_no)
            FROM (
                SELECT e.accounting_date, e.entry_key, l.line_no, jsonb_build_object(
                    'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind, 'status', e.status,
                    'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                    'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount
                ) AS line
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN v_from AND v_to AND e.accounting_date >= v_from
                  AND e.kind <> 'ACCRUAL'
                UNION ALL
                -- A day's accrual, one line per account and cause for the whole book.
                SELECT e.accounting_date, e.entry_key, MIN(l.line_no), jsonb_build_object(
                    'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind, 'status', e.status,
                    'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', MIN(l.role_code),
                    'positionId', NULL, 'lotId', NULL, 'cause', l.cause, 'amount', SUM(l.amount), 'positions', COUNT(DISTINCT l.position_id)
                )
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND accounting.in_books(e.as_known_run, v_known.id)
                  AND accounting.entry_day(e.accounting_date, e.adjusts_date) BETWEEN v_from AND v_to AND e.accounting_date >= v_from
                  AND e.kind = 'ACCRUAL'
                GROUP BY e.id, e.accounting_date, e.entry_key, e.adjusts_date, e.kind, e.status, e.event_key, e.description, l.account_code, l.cause
            ) x
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', lot_key, 'positionId', position_id, 'openedBy', opened_by, 'tradeDate', trade_date,
                                                'originalFace', original_face, 'originalCost', original_cost, 'face', face, 'cost', cost,
                                                'amortized', amortized,
                                                'amortization', CASE WHEN amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', amortization_method, 'maturity', maturity, 'yield', yield) END
                                                ) ORDER BY position_id, trade_date, lot_key)
            FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', relief_date,
                                                'face', face, 'cost', cost, 'amortization', amortization, 'proceeds', proceeds, 'gain', gain,
                                                'method', method, 'holdingDays', holding_days) ORDER BY relief_date, id)
            FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
        ), '[]'::JSONB),
        -- What changed the lots after the last day: the reader takes these back out, so the lots read as of that day.
        'laterFaceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'eventId', event_key, 'date', move_date,
                                                'face', face, 'cost', cost, 'cause', cause) ORDER BY move_date, id)
            FROM accounting.face_moves WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
              AND move_date > v_to
        ), '[]'::JSONB),
        -- The amortization stretches that run past the last day (ends_on is the day after a stretch's last).
        'laterAmortization', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('lotId', lot_key, 'positionId', position_id, 'startsOn', starts_on, 'endsOn', ends_on,
                                                'days', days, 'amount', amount) ORDER BY position_id, starts_on, lot_key)
            FROM accounting.amortization_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND accounting.in_books(as_known_run, v_known.id)
              AND ends_on > v_to + 1
        ), '[]'::JSONB)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_book(UUID, TEXT, DATE, DATE, UUID) TO authenticated, service_role;

