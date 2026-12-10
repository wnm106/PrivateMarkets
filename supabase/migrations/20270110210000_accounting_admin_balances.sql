-- Accounting: the administrator's balances as loaded, by its own account
-- (docs/FUND_ACCOUNTING.md, section 2).
--
--   accounting_admin_balances   each administrator account's balance to a day,
--                               from the journals loaded, optionally leaving
--                               one journal out. Read-only.
--
-- An administrator that sends only a trial balance has no journals to load.
-- The page turns the trial balance into one journal: each account's balance
-- less what is loaded for it to that day (fund-book.ts, trialBalanceJournal).
-- Loading the same day's trial balance again leaves its own journal out, so
-- the movement is worked out afresh. Safe to run again.

CREATE OR REPLACE FUNCTION public.accounting_admin_balances(p_book_id UUID, p_to DATE, p_excluding_ref TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
BEGIN
    IF accounting.client_of(p_book_id) IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'to', p_to,
        'excludingRef', p_excluding_ref,
        'laterJournals', (SELECT COUNT(*) FROM accounting.admin_entries e WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.effective_date > p_to),
        'balances', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('adminAccount', b.admin_account, 'balance', b.balance, 'lines', b.lines) ORDER BY b.admin_account)
            FROM (
                SELECT l ->> 'adminAccount' AS admin_account, SUM((l ->> 'amount')::NUMERIC) AS balance, COUNT(*) AS lines
                FROM accounting.admin_entries e CROSS JOIN LATERAL jsonb_array_elements(e.lines) l
                WHERE e.book_id = p_book_id AND e.superseded_at IS NULL AND e.effective_date <= p_to
                  AND (p_excluding_ref IS NULL OR e.entry_ref <> p_excluding_ref)
                GROUP BY 1
            ) b
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_admin_balances(UUID, DATE, TEXT) IS
    'The administrator''s balance on each of its own accounts to a day, from the journals loaded on a book, debit positive, optionally leaving out the journal with one reference; and how many loaded journals are dated after the day. A trial balance is turned into a journal of movements against these.';
REVOKE ALL ON FUNCTION public.accounting_admin_balances(UUID, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_admin_balances(UUID, DATE, TEXT) TO authenticated;
