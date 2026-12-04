-- The ledger of a position, or of a facility's holders, for the tabs a book has (docs/INVESTMENT_ACCOUNTING.md,
-- "Book tabs on a position and a facility"): accounting_activity also returns what the positions' lines added
-- up to before the first day (broughtForward), so a position's or facility's trial balance opens where its
-- lines left it, and, when more than five positions are read and their daily accrual lines are left out,
-- each day's accrual added up by account and cause (accrualDays), so the trial balance and the daily P&L
-- still hold. Schema and functions only; no records.

CREATE OR REPLACE FUNCTION public.accounting_activity(
    p_basis_code TEXT,
    p_from DATE,
    p_to DATE,
    p_book_id UUID DEFAULT NULL,
    p_position_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_books UUID[];
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
        RAISE EXCEPTION 'Give a first and last day, the first not after the last.' USING ERRCODE = '22023';
    END IF;
    IF p_position_ids IS NULL OR cardinality(p_position_ids) = 0 THEN
        RAISE EXCEPTION 'Give the positions.' USING ERRCODE = '22023';
    END IF;
    IF cardinality(p_position_ids) > 200 THEN
        RAISE EXCEPTION 'At most 200 positions at a time.' USING ERRCODE = '22023';
    END IF;
    IF p_book_id IS NOT NULL AND NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;

    SELECT array_agg(DISTINCT b) INTO v_books
    FROM (
        SELECT p_book_id AS b WHERE p_book_id IS NOT NULL
        UNION
        SELECT DISTINCT l.book_id FROM accounting.lots l
        WHERE p_book_id IS NULL AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
    ) x
    WHERE accounting.can_read(b);

    RETURN jsonb_build_object(
        -- Interest received against accrued, payment by payment, from each book's latest run.
        'trueUps', COALESCE((
            SELECT jsonb_agg(t.value || jsonb_build_object('bookId', lr.book_id) ORDER BY t.value ->> 'positionId', t.value ->> 'paymentEnd')
            FROM (
                SELECT DISTINCT ON (r.book_id) r.book_id, r.true_ups
                FROM accounting.runs r
                WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code
                ORDER BY r.book_id, r.finished_at DESC
            ) lr
            CROSS JOIN LATERAL jsonb_array_elements(lr.true_ups) t
            WHERE (t.value ->> 'positionId')::UUID = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lines', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', e.book_id, 'entryId', e.id, 'accountingDate', e.accounting_date, 'adjustsDate', e.adjusts_date, 'kind', e.kind,
                'status', e.status, 'eventId', e.event_key, 'description', e.description, 'account', l.account_code, 'role', l.role_code,
                'positionId', l.position_id, 'lotId', l.lot_key, 'cause', l.cause, 'amount', l.amount,
                'currency', l.currency, 'localAmount', l.local_amount
            ) ORDER BY e.accounting_date, e.entry_key, l.line_no)
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
              AND l.position_id = ANY (p_position_ids)
              AND (e.kind <> 'ACCRUAL' OR cardinality(p_position_ids) <= 5)
        ), '[]'::JSONB),
        'segments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', s.book_id, 'lotId', s.lot_key, 'positionId', s.position_id, 'startsOn', s.starts_on, 'endsOn', s.ends_on, 'days', s.days,
                'face', s.face, 'kind', s.rate_kind, 'index', s.index_code, 'indexRate', s.index_rate, 'indexFrom', s.index_from, 'spread', s.spread,
                'floor', s.floor_rate, 'allInRate', s.all_in_rate, 'pikRate', s.pik_rate, 'dayCount', s.day_count, 'yearFraction', s.year_fraction,
                'cash', s.cash, 'pik', s.pik, 'termsFrom', s.terms_from, 'contractId', s.contract_id, 'termLabel', s.term_label, 'note', s.note,
                'payDate', s.pay_date, 'paymentEnd', s.payment_end, 'adjustment', s.adjustment
            ) ORDER BY s.position_id, s.starts_on, s.lot_key)
            FROM accounting.accrual_segments s
            WHERE s.book_id = ANY (v_books) AND s.basis_code = p_basis_code AND s.position_id = ANY (p_position_ids)
              AND s.starts_on <= p_to AND s.ends_on > p_from
        ), '[]'::JSONB),
        'faceMoves', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', f.book_id, 'lotId', f.lot_key, 'positionId', f.position_id, 'eventId', f.event_key,
                                                'date', f.move_date, 'face', f.face, 'cost', f.cost, 'cause', f.cause, 'currency', f.currency) ORDER BY f.move_date, f.id)
            FROM accounting.face_moves f
            WHERE f.book_id = ANY (v_books) AND f.basis_code = p_basis_code AND f.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'lots', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', l.book_id, 'id', l.lot_key, 'positionId', l.position_id, 'openedBy', l.opened_by,
                                                'tradeDate', l.trade_date, 'originalFace', l.original_face, 'originalCost', l.original_cost,
                                                'face', l.face, 'cost', l.cost, 'amortized', l.amortized, 'currency', l.currency,
                                                'amortization', CASE WHEN l.amortization_method IS NULL THEN NULL ELSE jsonb_build_object('method', l.amortization_method, 'maturity', l.maturity, 'yield', l.yield, 'redemption', l.redemption) END
                                                ) ORDER BY l.trade_date, l.lot_key)
            FROM accounting.lots l
            WHERE l.book_id = ANY (v_books) AND l.basis_code = p_basis_code AND l.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'reliefs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', r.book_id, 'lotId', r.lot_key, 'positionId', r.position_id, 'eventId', r.event_key,
                                                'date', r.relief_date, 'face', r.face, 'cost', r.cost, 'amortization', r.amortization,
                                                'proceeds', r.proceeds, 'gain', r.gain, 'method', r.method, 'holdingDays', r.holding_days, 'fxGain', r.fx_gain) ORDER BY r.relief_date, r.id)
            FROM accounting.lot_reliefs r
            WHERE r.book_id = ANY (v_books) AND r.basis_code = p_basis_code AND r.position_id = ANY (p_position_ids)
        ), '[]'::JSONB),
        'amortization', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', a.book_id, 'lotId', a.lot_key, 'positionId', a.position_id, 'startsOn', a.starts_on, 'endsOn', a.ends_on, 'days', a.days,
                'face', a.face, 'carryingStart', a.carrying_start, 'carryingEnd', a.carrying_end, 'amount', a.amount, 'method', a.method,
                'yield', a.yield, 'couponRate', a.coupon_rate, 'maturity', a.maturity, 'note', a.note, 'redemption', a.redemption
            ) ORDER BY a.position_id, a.starts_on, a.lot_key)
            FROM accounting.amortization_segments a
            WHERE a.book_id = ANY (v_books) AND a.basis_code = p_basis_code AND a.position_id = ANY (p_position_ids)
              AND a.starts_on <= p_to
        ), '[]'::JSONB),
        'commitments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'bookId', c.book_id, 'positionId', c.position_id, 'revolving', c.revolving, 'startsOn', c.starts_on, 'endsOn', c.ends_on,
                'days', c.days, 'commitment', c.commitment, 'funded', c.funded, 'undrawn', c.undrawn, 'feeRate', c.fee_rate,
                'dayCount', c.day_count, 'yearFraction', c.year_fraction, 'fee', c.fee, 'contractId', c.contract_id,
                'termLabel', c.term_label, 'note', c.note
            ) ORDER BY c.position_id, c.starts_on)
            FROM accounting.commitment_segments c
            WHERE c.book_id = ANY (v_books) AND c.basis_code = p_basis_code AND c.position_id = ANY (p_position_ids)
              AND c.starts_on <= p_to AND c.ends_on > p_from
        ), '[]'::JSONB),
        -- What the positions' lines added up to before the first day, by book, position and account:
        -- their trial balance brought forward.
        'broughtForward', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', b.book_id, 'positionId', b.position_id, 'account', b.account_code, 'amount', b.amount)
                             ORDER BY b.book_id, b.position_id, b.account_code)
            FROM (
                SELECT e.book_id, l.position_id, l.account_code, SUM(l.amount) AS amount
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date < p_from
                  AND l.position_id = ANY (p_position_ids)
                GROUP BY e.book_id, l.position_id, l.account_code
                HAVING SUM(l.amount) <> 0
            ) b
        ), '[]'::JSONB),
        -- With more than five positions their daily accrual lines are not listed one by one: each day's
        -- accrual entry is added up by account and cause over the positions instead.
        'accrualDays', CASE WHEN cardinality(p_position_ids) <= 5 THEN '[]'::JSONB ELSE COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', a.book_id, 'entryId', a.entry_id, 'accountingDate', a.accounting_date, 'adjustsDate', a.adjusts_date,
                                                'status', a.status, 'description', a.description, 'account', a.account_code, 'role', a.role_code,
                                                'cause', a.cause, 'amount', a.amount, 'positions', a.positions)
                             ORDER BY a.accounting_date, a.book_id, a.account_code, a.cause)
            FROM (
                SELECT e.book_id, e.id AS entry_id, e.accounting_date, e.adjusts_date, e.status, e.description, l.account_code, l.role_code, l.cause,
                       SUM(l.amount) AS amount, COUNT(DISTINCT l.position_id) AS positions
                FROM accounting.journal_entries e
                JOIN accounting.journal_lines l ON l.entry_id = e.id
                WHERE e.book_id = ANY (v_books) AND e.basis_code = p_basis_code AND e.accounting_date BETWEEN p_from AND p_to
                  AND e.kind = 'ACCRUAL' AND l.position_id = ANY (p_position_ids)
                GROUP BY e.book_id, e.id, e.accounting_date, e.adjusts_date, e.status, e.description, l.account_code, l.role_code, l.cause
            ) a
        ), '[]'::JSONB) END,
        'events', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('bookId', ev.book_id, 'id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                'effectiveDate', ev.effective_date, 'amount', ev.amount, 'face', ev.face, 'currency', ev.currency,
                                                'source', jsonb_build_object('kind', ev.source_kind, 'id', ev.source_id, 'label', ev.source_label))
                             ORDER BY ev.effective_date, ev.event_key)
            FROM accounting.events ev
            WHERE ev.book_id = ANY (v_books) AND ev.superseded_at IS NULL AND ev.status = 'ACTIVE' AND ev.position_id = ANY (p_position_ids)
              AND ev.effective_date <= p_to
        ), '[]'::JSONB)
    );
END;
$$;

NOTIFY pgrst, 'reload schema';
