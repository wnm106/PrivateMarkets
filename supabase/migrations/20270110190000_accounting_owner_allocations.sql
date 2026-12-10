-- Accounting: a period's result allocated to the fund's owners, kept at the
-- close (docs/FUND_ACCOUNTING.md, section 6).
--
--   accounting.owner_allocations      one period's result on a basis, shared
--                                     among the interests: lines by interest
--                                     and class of income. Append-only; keeping
--                                     a period again is a new version, and
--                                     taking it back is a CANCELLED version.
--   accounting_keep_owner_allocation  keeps a period. The period must be locked
--                                     on the basis, follow the period kept
--                                     before it with no gap, and its lines must
--                                     add to the result the ledger holds.
--   accounting_cancel_owner_allocation takes the newest kept period back.
--   accounting_owner_allocations      the kept periods to a day, where the
--                                     stretch not yet kept starts, and the
--                                     ledger's figures for that stretch.
--
-- An allocation is the owners' record: it moves capital between no accounts,
-- so it books nothing. The shares are worked out by the allocation interpreter
-- (allocate.ts); this file keeps the records and the rules.
-- Safe to run again.

CREATE TABLE IF NOT EXISTS accounting.owner_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    book_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    basis_code TEXT NOT NULL,
    period_from DATE NOT NULL,
    period_end DATE NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    lines JSONB NOT NULL DEFAULT '[]'::JSONB,
    total NUMERIC(20,2) NOT NULL DEFAULT 0,
    detail JSONB NOT NULL DEFAULT '{}'::JSONB,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CANCELLED')),
    superseded_at TIMESTAMPTZ,
    recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (period_from <= period_end)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_accounting_owner_allocations_live ON accounting.owner_allocations (book_id, basis_code, period_end) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_accounting_owner_allocations_client ON accounting.owner_allocations (client_id);
ALTER TABLE accounting.owner_allocations ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE accounting.owner_allocations IS
    'A period''s result on a basis as it was shared among the fund''s owners at the close. lines: [{ interest, cause, amount }], positive raises the owner''s capital account; total is their sum and equals the ledger''s result for the period. Append-only: a period kept again is a new version, and one taken back is a CANCELLED version. Read through accounting_owner_allocations.';

DROP TRIGGER IF EXISTS trg_accounting_owner_allocations_append_only ON accounting.owner_allocations;
CREATE TRIGGER trg_accounting_owner_allocations_append_only
    BEFORE UPDATE OR DELETE ON accounting.owner_allocations
    FOR EACH ROW EXECUTE FUNCTION accounting.guard_admin_entries();

CREATE OR REPLACE FUNCTION public.accounting_keep_owner_allocation(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_period_end DATE, p_lines JSONB, p_detail JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
    v_lines JSONB;
    v_total NUMERIC;
    v_result NUMERIC;
    v_unknown TEXT;
    v_before accounting.owner_allocations;
    v_current accounting.owner_allocations;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_from IS NULL OR p_period_end IS NULL OR p_from > p_period_end THEN
        RAISE EXCEPTION 'Give the period: a first day and an end day.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RAISE EXCEPTION 'An allocation needs lines: [{ interest, cause, amount }].' USING ERRCODE = '22023';
    END IF;
    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_locked IS NULL OR v_locked < p_period_end THEN
        RAISE EXCEPTION 'The book is locked through % on %. Lock it through % first: an allocation is kept on figures that can no longer move.', COALESCE(v_locked::TEXT, 'no day'), p_basis_code, p_period_end USING ERRCODE = '22023';
    END IF;

    SELECT jsonb_agg(jsonb_build_object('interest', upper(btrim(l ->> 'interest')), 'cause', btrim(l ->> 'cause'), 'amount', round((l ->> 'amount')::NUMERIC, 2)) ORDER BY n)
    INTO v_lines
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, n)
    WHERE round(COALESCE((l ->> 'amount')::NUMERIC, 0), 2) <> 0;
    IF v_lines IS NULL THEN
        RAISE EXCEPTION 'Every line of the allocation is zero.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) l WHERE COALESCE(l ->> 'cause', '') = '') THEN
        RAISE EXCEPTION 'Every line names its class of income.' USING ERRCODE = '22023';
    END IF;
    SELECT l ->> 'interest' INTO v_unknown FROM jsonb_array_elements(v_lines) l
    WHERE NOT EXISTS (SELECT 1 FROM accounting.interests_now(p_book_id) i WHERE i.code = l ->> 'interest') LIMIT 1;
    IF v_unknown IS NOT NULL THEN
        RAISE EXCEPTION 'The fund has no interest %.', v_unknown USING ERRCODE = '22023';
    END IF;

    -- The shares must add to what the ledger holds for the period.
    SELECT COALESCE(SUM((l ->> 'amount')::NUMERIC), 0) INTO v_total FROM jsonb_array_elements(v_lines) l;
    SELECT COALESCE(SUM((r ->> 'amount')::NUMERIC), 0) INTO v_result
    FROM jsonb_array_elements(accounting.investee_figures(v_client, p_book_id, p_basis_code, p_from, p_period_end) -> 'result') r;
    IF round(v_total, 2) <> round(v_result, 2) THEN
        RAISE EXCEPTION 'The allocation adds to % and the ledger''s result for the period is %. Every cent of the result goes to an owner.', round(v_total, 2), round(v_result, 2) USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-owner-allocations:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    -- Periods are kept in order with no gap, and only the newest can be kept again.
    IF EXISTS (SELECT 1 FROM accounting.owner_allocations a WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.superseded_at IS NULL AND a.status = 'ACTIVE' AND a.period_end > p_period_end) THEN
        RAISE EXCEPTION 'A later period is already kept. Take the later periods back first: their shares rest on this one.' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_before FROM accounting.owner_allocations a
    WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.superseded_at IS NULL AND a.status = 'ACTIVE' AND a.period_end < p_period_end
    ORDER BY a.period_end DESC LIMIT 1;
    IF FOUND AND v_before.period_end + 1 <> p_from THEN
        RAISE EXCEPTION 'The last period kept ends on %, so the next starts on %.', v_before.period_end, v_before.period_end + 1 USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_current FROM accounting.owner_allocations a
    WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.period_end = p_period_end AND a.superseded_at IS NULL;
    IF FOUND AND v_current.status = 'ACTIVE' AND v_current.period_from = p_from AND v_current.lines = v_lines THEN
        RETURN jsonb_build_object('id', v_current.id, 'version', v_current.version, 'changed', FALSE);
    END IF;
    IF FOUND THEN
        UPDATE accounting.owner_allocations SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    END IF;
    INSERT INTO accounting.owner_allocations (client_id, book_id, basis_code, period_from, period_end, version, lines, total, detail, recorded_by)
    VALUES (v_client, p_book_id, p_basis_code, p_from, p_period_end, COALESCE(v_current.version, 0) + 1, v_lines, round(v_total, 2),
            COALESCE(p_detail, '{}'::JSONB) || jsonb_build_object('lockedThrough', v_locked, 'recordedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = auth.uid())), auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'version', COALESCE(v_current.version, 0) + 1, 'changed', TRUE);
END;
$$;
COMMENT ON FUNCTION public.accounting_keep_owner_allocation(UUID, TEXT, DATE, DATE, JSONB, JSONB) IS
    'Keeps a period''s result as shared among the fund''s owners. lines: [{ interest, cause, amount }], positive raises the owner''s capital account. The book must be locked through the period''s end on the basis, the period must start the day after the last one kept, and the lines must add to the ledger''s result for the period. Books nothing. Keeping the newest period again with the same lines writes nothing; with other lines it is a new version. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_keep_owner_allocation(UUID, TEXT, DATE, DATE, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_keep_owner_allocation(UUID, TEXT, DATE, DATE, JSONB, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_cancel_owner_allocation(p_book_id UUID, p_basis_code TEXT, p_period_end DATE, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_current accounting.owner_allocations;
    v_id UUID;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Say why the allocation is taken back.' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting-owner-allocations:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    SELECT * INTO v_current FROM accounting.owner_allocations a
    WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.period_end = p_period_end AND a.superseded_at IS NULL AND a.status = 'ACTIVE';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No allocation is kept for the period ending %.', p_period_end USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.owner_allocations a WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.superseded_at IS NULL AND a.status = 'ACTIVE' AND a.period_end > p_period_end) THEN
        RAISE EXCEPTION 'A later period is kept. Take the newest period back first.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.owner_allocations SET superseded_at = clock_timestamp() WHERE id = v_current.id;
    INSERT INTO accounting.owner_allocations (client_id, book_id, basis_code, period_from, period_end, version, lines, total, detail, status, recorded_by)
    VALUES (v_client, p_book_id, p_basis_code, v_current.period_from, p_period_end, v_current.version + 1, v_current.lines, v_current.total,
            v_current.detail || jsonb_build_object('cancelReason', btrim(p_reason)), 'CANCELLED', auth.uid())
    RETURNING id INTO v_id;
    RETURN jsonb_build_object('id', v_id, 'version', v_current.version + 1);
END;
$$;
COMMENT ON FUNCTION public.accounting_cancel_owner_allocation(UUID, TEXT, DATE, TEXT) IS
    'Takes back the newest kept allocation of a fund on a basis, with a reason. The record stays as a CANCELLED version. Refused while a later period is kept. Needs accounting.manage.';
REVOKE ALL ON FUNCTION public.accounting_cancel_owner_allocation(UUID, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_cancel_owner_allocation(UUID, TEXT, DATE, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.accounting_owner_allocations(p_book_id UUID, p_basis_code TEXT, p_from DATE, p_to DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_last DATE;
    v_open DATE;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    SELECT MAX(a.period_end) INTO v_last FROM accounting.owner_allocations a
    WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.superseded_at IS NULL AND a.status = 'ACTIVE' AND a.period_end <= p_to;
    v_open := GREATEST(p_from, COALESCE(v_last + 1, p_from));
    RETURN jsonb_build_object(
        'lockedThrough', accounting.locked_through(p_book_id, p_basis_code),
        'keptThrough', v_last,
        'openFrom', v_open,
        -- The ledger's figures for the stretch of the period no allocation is kept for yet.
        'openFigures', CASE WHEN v_open <= p_to THEN accounting.investee_figures(v_client, p_book_id, p_basis_code, v_open, p_to) END,
        'kept', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('from', a.period_from, 'periodEnd', a.period_end, 'version', a.version, 'total', a.total, 'lines', a.lines,
                                                'keptAt', a.recorded_at, 'by', a.detail ->> 'recordedByName') ORDER BY a.period_end)
            FROM accounting.owner_allocations a
            WHERE a.book_id = p_book_id AND a.basis_code = p_basis_code AND a.superseded_at IS NULL AND a.status = 'ACTIVE' AND a.period_end <= p_to
        ), '[]'::JSONB)
    );
END;
$$;
COMMENT ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE) IS
    'A fund''s kept allocations on a basis to a day: each period kept with its lines by interest and class of income, the day they are kept through, the first day of the period not yet kept (openFrom) and the ledger''s net assets and result by account from that day to the end day.';
REVOKE ALL ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_owner_allocations(UUID, TEXT, DATE, DATE) TO authenticated;
