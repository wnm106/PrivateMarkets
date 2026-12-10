-- Accounting: the order a fund's family of entities closes in
-- (docs/FUND_ACCOUNTING.md, section 3).
--
--   accounting_close_order   every entity joined to a book by holdings, up or
--                            down any number of levels, with the day each is
--                            locked through on the basis, and each holding with
--                            whether the period's pickup is booked. Read-only.
--
-- An entity held closes before its holder: the holder's pickup carries the
-- investee's locked figures. The order is worked out from this by one
-- interpreter (fund-accounting/close-order.ts). Names are read by the caller
-- through the shared record readers. Safe to run again.

CREATE OR REPLACE FUNCTION public.accounting_close_order(p_book_id UUID, p_basis_code TEXT, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_family UUID[];
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    WITH RECURSIVE edges AS (
        SELECT h.holder_book_id AS a, h.investee_book_id AS b FROM accounting.holdings_in_force(v_client) h
    ), family(id) AS (
        SELECT p_book_id
        UNION
        SELECT CASE WHEN e.a = f.id THEN e.b ELSE e.a END FROM family f JOIN edges e ON e.a = f.id OR e.b = f.id
    )
    SELECT array_agg(id) INTO v_family FROM family;
    RETURN jsonb_build_object(
        'to', p_to,
        'bookId', p_book_id,
        'entities', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', f.id,
                'canSee', accounting.can_read(f.id),
                'keptHere', EXISTS (SELECT 1 FROM accounting.coverage c WHERE c.book_id = f.id AND c.basis_code = p_basis_code AND c.position_id IS NULL),
                'lockedThrough', CASE WHEN accounting.can_read(f.id) THEN accounting.locked_through(f.id, p_basis_code) END
            ) ORDER BY f.id)
            FROM unnest(v_family) f(id)
        ), '[]'::JSONB),
        'holdings', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'holderId', h.holder_book_id, 'investeeId', h.investee_book_id, 'method', h.method, 'share', h.share,
                'pickedUp', EXISTS (
                    SELECT 1 FROM accounting.events e
                    WHERE e.book_id = h.holder_book_id AND e.source_kind = 'PICKUP' AND e.source_id = h.investee_book_id::TEXT
                      AND e.superseded_at IS NULL AND e.status = 'ACTIVE' AND e.effective_date = p_to)
            ) ORDER BY h.holder_book_id, h.investee_book_id)
            FROM accounting.holdings_in_force(v_client) h
            WHERE h.holder_book_id = ANY (v_family)
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_close_order(UUID, TEXT, DATE) IS
    'Every entity joined to a book by holdings in force, any number of levels up or down, for closing a period ending on a day: each entity with whether the reader can see it, whether its books are kept here on the basis and the day it is locked through; and each holding between them with its method, share and whether the holder has booked the pickup for that period end.';
REVOKE ALL ON FUNCTION public.accounting_close_order(UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_close_order(UUID, TEXT, DATE) TO authenticated;
