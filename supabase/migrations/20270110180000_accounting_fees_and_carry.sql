-- Accounting: a fund's carry terms and its management fee and carried interest
-- accruals (docs/FUND_ACCOUNTING.md, sections 7 and 8).
--
--   accounting.carry_terms       the fund's waterfall terms: the carry rate, the
--                                preferred return and how it compounds, and the
--                                catch-up share. Append-only; the newest row
--                                for a book wins.
--   accounting_set_carry_terms
--   accounting_post_fund_accrual books a period's MANAGEMENT_FEE or CARRY
--                                accrual as one event: an expense and a payable.
--                                The amount is the period's charge (the fee) or
--                                the change in what is accrued (carry), so a
--                                fall in carry is a negative amount. Booked only
--                                where that part of the fund's books is kept
--                                here. A period booked again is a new version.
--   accounting_fees_and_carry    the terms, the accruals booked and the ledger
--                                balances they must agree to.
--
-- The amounts are worked out by the allocation and waterfall interpreters
-- (allocate.ts, waterfall.ts); this file keeps the records and the rules.
-- Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.carry_terms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    carry_rate NUMERIC(9,6) NOT NULL CHECK (carry_rate >= 0 AND carry_rate <= 1),
    preferred_rate NUMERIC(9,6) NOT NULL DEFAULT 0 CHECK (preferred_rate >= 0 AND preferred_rate <= 1),
    compounding TEXT NOT NULL DEFAULT 'COMPOUND' CHECK (compounding IN ('SIMPLE', 'COMPOUND')),
    catch_up_share NUMERIC(9,6) NOT NULL DEFAULT 1 CHECK (catch_up_share >= 0 AND catch_up_share <= 1),
    note TEXT,
    set_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    set_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_accounting_carry_terms_book ON accounting.carry_terms (book_id, set_at DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_carry_terms_client ON accounting.carry_terms (client_id);
ALTER TABLE accounting.carry_terms ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.carry_terms IS
    'A fund''s waterfall terms: the carry receiver''s share of profit, the preferred return a year and whether it compounds, and the receiver''s share of the catch-up tier (1 is a full catch-up, 0 none). Fractions. Append-only; the newest row for a book wins.';

DROP TRIGGER IF EXISTS trg_accounting_carry_terms_append_only ON accounting.carry_terms;
CREATE TRIGGER trg_accounting_carry_terms_append_only
    BEFORE UPDATE OR DELETE ON accounting.carry_terms
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

CREATE OR REPLACE FUNCTION public.accounting_set_carry_terms(p_book_id UUID, p_terms JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_carry NUMERIC := NULLIF(p_terms ->> 'carryRate', '')::NUMERIC;
    v_pref NUMERIC := COALESCE(NULLIF(p_terms ->> 'preferredRate', '')::NUMERIC, 0);
    v_catch NUMERIC := COALESCE(NULLIF(p_terms ->> 'catchUpShare', '')::NUMERIC, 1);
    v_comp TEXT := upper(COALESCE(NULLIF(p_terms ->> 'compounding', ''), 'COMPOUND'));
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_carry IS NULL OR v_carry < 0 OR v_carry > 1 OR v_pref < 0 OR v_pref > 1 OR v_catch < 0 OR v_catch > 1 OR v_comp NOT IN ('SIMPLE', 'COMPOUND') THEN
        RAISE EXCEPTION 'Give the carry rate, the preferred return and the catch-up share as fractions from 0 to 1, and SIMPLE or COMPOUND.' USING ERRCODE = '22023';
    END IF;
    IF v_catch > 0 AND v_catch <= v_carry AND v_pref > 0 THEN
        RAISE EXCEPTION 'A catch-up share at or below the carry rate never catches up. Give a higher share, or 0 for no catch-up.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.carry_terms (client_id, book_id, carry_rate, preferred_rate, compounding, catch_up_share, note, set_by)
    VALUES (v_client, p_book_id, v_carry, v_pref, v_comp, v_catch, NULLIF(btrim(COALESCE(p_terms ->> 'note', '')), ''), auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id);
END;
$$;
COMMENT ON FUNCTION public.accounting_set_carry_terms(UUID, JSONB) IS
    'Records or changes a fund''s waterfall terms: { carryRate, preferredRate, compounding (SIMPLE or COMPOUND), catchUpShare, note }, rates as fractions. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_set_carry_terms(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_set_carry_terms(UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_post_fund_accrual(p_book_id UUID, p_kind TEXT, p_from DATE, p_period_end DATE, p_amount NUMERIC, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_kind TEXT := upper(COALESCE(p_kind, ''));
    v_part TEXT;
    v_expense TEXT;
    v_payable TEXT;
    v_keeper TEXT;
    v_amount NUMERIC := round(COALESCE(p_amount, 0), 2);
    v_key TEXT;
    v_lines JSONB;
    v_detail JSONB;
    v_current accounting.events;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF v_kind = 'MANAGEMENT_FEE' THEN
        v_part := 'FEES'; v_expense := 'MANAGEMENT_FEE_EXPENSE'; v_payable := 'MANAGEMENT_FEE_PAYABLE';
    ELSIF v_kind = 'CARRY' THEN
        v_part := 'CARRY'; v_expense := 'CARRY_EXPENSE'; v_payable := 'CARRY_PAYABLE';
    ELSE
        RAISE EXCEPTION 'An accrual is MANAGEMENT_FEE or CARRY.' USING ERRCODE = '22023';
    END IF;
    IF p_period_end IS NULL OR p_from IS NULL OR p_from > p_period_end OR p_period_end > CURRENT_DATE THEN
        RAISE EXCEPTION 'Give the period: a first day and an end day, not after today.' USING ERRCODE = '22023';
    END IF;
    IF v_kind = 'MANAGEMENT_FEE' AND v_amount < 0 THEN
        RAISE EXCEPTION 'A management fee is not negative.' USING ERRCODE = '22023';
    END IF;
    SELECT k.kept_by INTO v_keeper FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = v_part;
    IF v_keeper IS DISTINCT FROM 'OURS' THEN
        RAISE EXCEPTION 'This part of the fund''s books is not kept here, so nothing is booked for it. Change it under Fund book first.' USING ERRCODE = '22023';
    END IF;
    IF accounting.role_account(v_client, p_book_id, v_expense) IS NULL OR accounting.role_account(v_client, p_book_id, v_payable) IS NULL THEN
        RAISE EXCEPTION 'No account is mapped for % or %.', v_expense, v_payable USING ERRCODE = '22023';
    END IF;

    v_key := 'accrual:' || lower(v_kind) || ':' || p_period_end::TEXT;
    v_lines := jsonb_build_array(jsonb_build_object('role', v_expense, 'amount', v_amount), jsonb_build_object('role', v_payable, 'amount', -v_amount));
    v_detail := COALESCE(p_detail, '{}'::JSONB) || jsonb_build_object('lines', v_lines, 'kind', v_kind, 'from', p_from);
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-events:' || p_book_id::TEXT, 0));
    SELECT * INTO v_current FROM accounting.events WHERE book_id = p_book_id AND event_key = v_key AND superseded_at IS NULL;
    IF FOUND AND v_current.status = 'ACTIVE' AND v_current.detail -> 'lines' = v_lines THEN
        RETURN jsonb_build_object('id', v_current.id, 'key', v_key, 'version', v_current.version, 'changed', FALSE);
    END IF;
    IF NOT FOUND AND v_amount = 0 THEN
        RAISE EXCEPTION 'There is nothing to accrue for the period.' USING ERRCODE = '22023';
    END IF;
    IF FOUND THEN
        UPDATE accounting.events SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    END IF;
    INSERT INTO accounting.events (
        client_id, book_id, position_id, event_key, version, type_code, effective_date, settle_date, amount, face,
        currency, detail, source_kind, source_id, source_label, status, payload_hash, recorded_by
    ) VALUES (
        v_client, p_book_id, NULL, v_key, COALESCE(v_current.version, 0) + 1, 'MANUAL', p_period_end, p_period_end, abs(v_amount), NULL,
        'USD', v_detail, 'FUND_ACCRUAL', v_kind,
        CASE v_kind WHEN 'CARRY' THEN 'Carried interest accrual, ' ELSE 'Management fee, ' END || p_from::TEXT || ' to ' || p_period_end::TEXT,
        CASE WHEN v_amount = 0 THEN 'CANCELLED' ELSE 'ACTIVE' END, md5(v_detail::TEXT), auth.uid()
    ) RETURNING id INTO v_id;
    PERFORM public.accounting_request_run(p_book_id, NULL);
    RETURN jsonb_build_object('id', v_id, 'key', v_key, 'version', COALESCE(v_current.version, 0) + 1, 'changed', TRUE);
END;
$$;
COMMENT ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) IS
    'Books a period''s MANAGEMENT_FEE or CARRY accrual on a fund as one event the next run posts: the expense and the payable. For carry the amount is the change in what is accrued, so it can be negative. Refused where that part of the fund''s books is not kept here. Booking a period again with the same amount writes nothing; with another it is a new version. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_post_fund_accrual(UUID, TEXT, DATE, DATE, NUMERIC, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_fees_and_carry(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN jsonb_build_object(
        'from', p_from, 'to', p_to,
        'canManage', accounting.can_manage(p_book_id),
        'feesKeptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = 'FEES'),
        'carryKeptBy', (SELECT k.kept_by FROM accounting.fund_part_keepers(p_book_id) k WHERE k.part = 'CARRY'),
        'terms', (SELECT jsonb_build_object('carryRate', t.carry_rate, 'preferredRate', t.preferred_rate, 'compounding', t.compounding, 'catchUpShare', t.catch_up_share, 'note', t.note, 'setAt', t.set_at)
                  FROM accounting.carry_terms t WHERE t.book_id = p_book_id ORDER BY t.set_at DESC LIMIT 1),
        -- Every live accrual event to the day: carry adds up to what is accrued; the fee is by period.
        'accruals', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('kind', e.source_id, 'periodEnd', e.effective_date, 'from', e.detail ->> 'from',
                                                'amount', (e.detail #>> '{lines,0,amount}')::NUMERIC, 'version', e.version, 'bookedAt', e.recorded_at) ORDER BY e.effective_date DESC, e.source_id)
            FROM accounting.events e
            WHERE e.book_id = p_book_id AND e.source_kind = 'FUND_ACCRUAL' AND e.superseded_at IS NULL AND e.status = 'ACTIVE' AND e.effective_date <= p_to
        ), '[]'::JSONB),
        'ledger', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('role', r.role, 'account', r.account,
                'balance', COALESCE((SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                    WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND je.as_known_run IS NULL AND je.accounting_date <= p_to AND jl.account_code = r.account), 0),
                'period', COALESCE((SELECT SUM(jl.amount) FROM accounting.journal_entries je JOIN accounting.journal_lines jl ON jl.entry_id = je.id
                    WHERE je.book_id = p_book_id AND je.basis_code = p_basis_code AND je.as_known_run IS NULL AND je.accounting_date <= p_to
                      AND COALESCE(je.adjusts_date, je.accounting_date) >= p_from AND jl.account_code = r.account), 0)) ORDER BY r.n)
            FROM (SELECT x.role, x.n, accounting.role_account(v_client, p_book_id, x.role) AS account
                  FROM unnest(ARRAY['MANAGEMENT_FEE_EXPENSE', 'MANAGEMENT_FEE_PAYABLE', 'CARRY_EXPENSE', 'CARRY_PAYABLE']) WITH ORDINALITY x(role, n)) r
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE) IS
    'A fund''s fees and carry to a day: who keeps those parts of its books, its waterfall terms, each management fee and carry accrual booked, and the ledger balance and period movement of the fee and carry expense and payable accounts on the basis.';
REVOKE ALL ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_fees_and_carry(UUID, TEXT, DATE, DATE) TO authenticated;
