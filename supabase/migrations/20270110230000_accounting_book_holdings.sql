-- Accounting: the holdings between the books a reader can see, for the tree of
-- funds (docs/FUND_ACCOUNTING.md, section 3; docs/NAVIGATION.md).
--
--   accounting_book_holdings   every holding in force between two entities of
--                              the reader's clients, where the reader can see
--                              both. Read-only.
--
-- The tree groups a master with its feeders and blockers from this; the
-- grouping is worked out by one interpreter (accounting/book-tree.ts). Safe to
-- run again.

CREATE OR REPLACE FUNCTION public.accounting_book_holdings()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'holderId', h.holder_book_id, 'investeeId', h.investee_book_id, 'method', h.method, 'share', h.share
    ) ORDER BY h.holder_book_id, h.investee_book_id), '[]'::JSONB)
    FROM (SELECT tenancy.current_client_ids() AS id) c
    CROSS JOIN LATERAL accounting.holdings_in_force(c.id) h
    WHERE accounting.can_read(h.holder_book_id) AND accounting.can_read(h.investee_book_id);
$$;
COMMENT ON FUNCTION public.accounting_book_holdings() IS
    'Every holding in force between two entities of the reader''s clients where the reader can see both ends: holder, investee, method and share. For grouping the tree of funds into families. Read-only.';
REVOKE ALL ON FUNCTION public.accounting_book_holdings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_book_holdings() TO authenticated;
