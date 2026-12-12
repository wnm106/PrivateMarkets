-- Accounting: the prior-period adjustment schedule of a book.
--
-- A change that reaches a locked day is booked in the first open day as a
-- prior-day adjustment naming the day it corrects (adjusts_date). Each one was
-- visible only as a line in the journal. Nothing said, for a month that was
-- closed, what has been booked against it since, or what the month reads now.
--
-- accounting_prior_period_adjustments reads the live books' adjustment entries
-- and adds them up by the month they correct and the month they were booked in,
-- split by whether they were recorded after that month's close was certified
-- (20270110100000_accounting_period_close.sql). "After the close" is what moved
-- the month since it was reported: as closed plus that is the month as known now.
--
-- Read only. Safe to run again.

CREATE OR REPLACE FUNCTION public.accounting_prior_period_adjustments(p_book_id UUID, p_basis_code TEXT, p_entries INTEGER DEFAULT 200)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, golden_master, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_entries, 200), 1), 1000);
    v_result JSONB;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;

    WITH entries AS (
        SELECT e.id, e.accounting_date, e.adjusts_date, e.description, e.status, e.created_at, e.event_key,
               (date_trunc('month', e.adjusts_date) + INTERVAL '1 month - 1 day')::DATE AS corrects_month,
               (date_trunc('month', e.accounting_date) + INTERVAL '1 month - 1 day')::DATE AS booked_month,
               COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl,
               COALESCE(SUM(l.amount) FILTER (WHERE a.account_type IN ('ASSET', 'LIABILITY')), 0) AS net_assets
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines l ON l.entry_id = e.id
        LEFT JOIN LATERAL (
            SELECT account_type FROM accounting.accounts x
            WHERE x.code = l.account_code AND (x.client_id = v_client OR x.client_id IS NULL)
            ORDER BY x.client_id NULLS LAST LIMIT 1
        ) a ON TRUE
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.as_known_run IS NULL AND e.adjusts_date IS NOT NULL
        GROUP BY e.id
    ),
    marked AS (
        SELECT n.*, c.knowledge_at AS closed_at, (c.knowledge_at IS NOT NULL AND n.created_at > c.knowledge_at) AS after_close
        FROM entries n
        LEFT JOIN LATERAL (
            SELECT g.knowledge_at FROM golden_master.certifications g
            WHERE g.process_code = accounting.close_process(p_basis_code) AND g.subject_entity_id = p_book_id
              AND g.period_end = n.corrects_month AND g.revoked_at IS NULL
            ORDER BY g.version DESC LIMIT 1
        ) c ON TRUE
    )
    SELECT jsonb_build_object(
        'schedule', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('correctsMonth', s.corrects_month, 'bookedMonth', s.booked_month, 'afterClose', s.after_close,
                                                'entries', s.entries, 'pnl', s.pnl, 'netAssets', s.net_assets) ORDER BY s.corrects_month DESC, s.booked_month DESC, s.after_close)
            FROM (
                SELECT corrects_month, booked_month, after_close, COUNT(*) AS entries, SUM(pnl) AS pnl, SUM(net_assets) AS net_assets
                FROM marked GROUP BY corrects_month, booked_month, after_close
            ) s
        ), '[]'::jsonb),
        'entries', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('entryId', t.id, 'bookedOn', t.accounting_date, 'corrects', t.adjusts_date, 'description', t.description,
                                                'status', t.status, 'recordedAt', t.created_at, 'afterClose', t.after_close, 'pnl', t.pnl, 'netAssets', t.net_assets)
                             ORDER BY t.accounting_date DESC, t.adjusts_date DESC, t.id)
            FROM (SELECT * FROM marked ORDER BY accounting_date DESC, adjusts_date DESC, id LIMIT v_limit) t
        ), '[]'::jsonb),
        'entryCount', (SELECT COUNT(*) FROM marked)
    ) INTO v_result;
    RETURN v_result;
END;
$$;
COMMENT ON FUNCTION public.accounting_prior_period_adjustments(UUID, TEXT, INTEGER) IS
    'A book''s prior-day adjustments on a basis, from the live books: added up by the month they correct and the month they were booked in, split by whether they were recorded after that month''s close, with the latest entries.';
REVOKE ALL ON FUNCTION public.accounting_prior_period_adjustments(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_prior_period_adjustments(UUID, TEXT, INTEGER) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
