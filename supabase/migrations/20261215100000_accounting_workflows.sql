-- Accounting workflows (docs/INVESTMENT_ACCOUNTING.md, "Workflows"): global paydown, contract roll,
-- cross transfer, restructuring, and rolling back a transaction or a booked batch.
--
-- What changes:
--   1. Event effects CARRY_OUT and CARRY_IN: a holding moved at carrying value (a transfer to another
--      book, or a restructuring into new tranches), with no gain; face move causes TRANSFER_OUT and
--      TRANSFER_IN.
--   2. accounting_lock_day refuses while the last run left a carry in with nothing to take
--      (CARRY_MISSING) or carry ins that take more than all of a carry out (CARRY_OVER_SHARED), as the
--      engine's BLOCKING_FLAG_KINDS says.
--   3. CASHFLOW_CARRY, a link from the out cash flow (parent) to each in cash flow (child), and
--      CASHFLOW_CARRY_SHARE, the share of the out an in takes.
--   4. accounting.workflow_batches: each workflow booking, the records it wrote and the values it
--      changed, so it can be rolled back as one; and the functions the page calls through.
--
-- Schema and functions only. The event types, the clearing role and account, the posting rules and
-- the new cash flow types and payment status are in supabase/seed/accounting_standard.sql.

-- ---------------------------------------------------------------------------
-- 1. Effects and causes.
-- ---------------------------------------------------------------------------

ALTER TABLE accounting.event_types DROP CONSTRAINT IF EXISTS event_types_effect_check;
ALTER TABLE accounting.event_types ADD CONSTRAINT event_types_effect_check
    CHECK (effect IN ('BUY', 'SELL', 'PAYDOWN', 'INCOME', 'PIK', 'MANUAL', 'VALUE', 'ACCRUED', 'COMMITMENT_INCREASE', 'COMMITMENT_DECREASE',
                      'UPFRONT_FEE', 'EXIT_FEE', 'BORROWING', 'INTEREST_BOUGHT', 'INTEREST_SOLD', 'CARRY_OUT', 'CARRY_IN'));

ALTER TABLE accounting.face_moves DROP CONSTRAINT IF EXISTS face_moves_cause_check;
ALTER TABLE accounting.face_moves ADD CONSTRAINT face_moves_cause_check
    CHECK (cause IN ('OPENING', 'PURCHASE', 'SALE', 'PAYDOWN', 'PIK', 'FEE', 'TRANSFER_IN', 'TRANSFER_OUT'));

-- ---------------------------------------------------------------------------
-- 2. The day lock's blocking flags.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accounting_lock_day(
    p_book_id UUID,
    p_basis_code TEXT,
    p_through DATE,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_locked DATE;
    v_run accounting.runs;
    v_blocking INTEGER;
    v_posted INTEGER;
BEGIN
    IF v_client IS NULL OR NOT accounting.can_read(p_book_id) THEN
        RAISE EXCEPTION 'There is no such book, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.can_manage(p_book_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to this book.' USING ERRCODE = '42501';
    END IF;
    IF p_through IS NULL OR p_through > CURRENT_DATE THEN
        RAISE EXCEPTION 'A day can be locked once it has started, not before.' USING ERRCODE = '22023';
    END IF;

    -- One lock at a time per book and basis.
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));

    v_locked := accounting.locked_through(p_book_id, p_basis_code);
    IF v_locked IS NOT NULL AND p_through <= v_locked THEN
        RAISE EXCEPTION 'Already locked through %.', v_locked USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_run FROM accounting.runs
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND kind = 'LIVE'
    ORDER BY finished_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Run the books before locking a day.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM accounting.events WHERE book_id = p_book_id AND recorded_at > v_run.finished_at) THEN
        RAISE EXCEPTION 'Events have changed since the last run. Run the books, then lock.' USING ERRCODE = '22023';
    END IF;
    SELECT COUNT(*) INTO v_blocking
    FROM jsonb_array_elements(v_run.flags) f
    WHERE f ->> 'kind' IN ('NO_ACCOUNT', 'UNBALANCED', 'UNKNOWN_TYPE', 'NO_POSTING_RULE', 'NO_FX_RATE', 'CARRY_MISSING', 'CARRY_OVER_SHARED');
    IF v_blocking > 0 THEN
        RAISE EXCEPTION 'The last run left % event(s) unposted (no account, no rule, no exchange rate, not in balance, or a carry in with nothing to take). Fix them before locking.', v_blocking USING ERRCODE = '22023';
    END IF;

    UPDATE accounting.journal_entries
    SET status = 'POSTED', posted_at = NOW(), posted_by = auth.uid()
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND as_known_run IS NULL AND accounting_date <= p_through;
    GET DIAGNOSTICS v_posted = ROW_COUNT;

    INSERT INTO accounting.day_locks (client_id, book_id, basis_code, locked_through, run_id, posted_entries, note, locked_by)
    VALUES (v_client, p_book_id, p_basis_code, p_through, v_run.id, v_posted, NULLIF(btrim(COALESCE(p_note, '')), ''), auth.uid());

    RETURN jsonb_build_object('lockedThrough', p_through, 'postedEntries', v_posted, 'previous', v_locked);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. The carry link and share.
-- ---------------------------------------------------------------------------

INSERT INTO metadata_register.relationship_types (relationship_code, relationship_name, parent_domain_code, child_domain_code, description, is_active, is_required, cardinality)
VALUES ('CASHFLOW_CARRY', 'Carried from', 'CASH_FLOW', 'CASH_FLOW',
        'A transfer in or restructuring in (the child) takes its lots from a transfer out or restructuring out (the parent), at each basis''s carrying value.',
        TRUE, FALSE, 'ONE_TO_MANY')
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name, description = EXCLUDED.description;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES ('CASHFLOW_CARRY_SHARE', 'Carry Share', 'DECIMAL',
        'On a transfer in or restructuring in: the share of the carry out it takes, from 0 to 1 (all of it when blank). The tranches of one restructuring add up to 1.',
        'CASH_FLOW', NULL, FALSE, FALSE, 100, 'Trade', 60, TRUE, TRUE, FALSE, 'NONE')
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name, description = EXCLUDED.description, data_type = EXCLUDED.data_type;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, 60
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = 'CASH_FLOW' AND t.template_code = 'STANDARD_CASHFLOW'
WHERE a.attribute_code = 'CASHFLOW_CARRY_SHARE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Workflow batches.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.workflow_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'TRANSACTION_ROLLBACK')),
    title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
    effective_date DATE NOT NULL,
    -- What the person asked for, and each leg as previewed: shown again on the Booked tab.
    params JSONB NOT NULL DEFAULT '{}'::JSONB,
    legs JSONB NOT NULL DEFAULT '[]'::JSONB,
    -- {"created": [{"id", "domain", "code", "name"}], "changed": [{"entityId", "attributeCode", "before", "after", "validFrom"}]}
    records JSONB NOT NULL DEFAULT '{"created": [], "changed": []}'::JSONB,
    book_ids UUID[] NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'BOOKING' CHECK (status IN ('BOOKING', 'BOOKED', 'FAILED', 'ROLLED_BACK')),
    error TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    booked_at TIMESTAMPTZ,
    rolled_back_by UUID,
    rolled_back_at TIMESTAMPTZ,
    rollback_reason TEXT,
    -- What the rollback changed, so it can be shown and, if ever needed, put back.
    rollback_records JSONB
);
COMMENT ON TABLE accounting.workflow_batches IS
    'Each workflow booking (global paydown, contract roll, cross transfer, restructuring) and each single transaction rolled back: what it wrote and changed, so a mistake is rolled back as one. Rolling back writes statuses from the records'' own dates; nothing is deleted, so the books as known before still show it.';
CREATE INDEX IF NOT EXISTS workflow_batches_client_idx ON accounting.workflow_batches (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflow_batches_records_idx ON accounting.workflow_batches USING GIN (records jsonb_path_ops);
ALTER TABLE accounting.workflow_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.workflow_batches FROM PUBLIC, anon, authenticated;

-- A caller may book a workflow only when it may manage every book it touches.
CREATE OR REPLACE FUNCTION accounting.can_manage_all(p_book_ids UUID[])
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE(array_length(p_book_ids, 1), 0) > 0
       AND NOT EXISTS (SELECT 1 FROM unnest(p_book_ids) b WHERE NOT accounting.can_manage(b));
$$;
REVOKE ALL ON FUNCTION accounting.can_manage_all(UUID[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.batch_json(b accounting.workflow_batches)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', b.id, 'kind', b.kind, 'title', b.title, 'effectiveDate', b.effective_date, 'params', b.params, 'legs', b.legs,
        'records', b.records, 'bookIds', to_jsonb(b.book_ids), 'status', b.status, 'error', b.error,
        'createdBy', b.created_by, 'createdByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.created_by),
        'createdAt', b.created_at, 'bookedAt', b.booked_at,
        'rolledBackBy', b.rolled_back_by, 'rolledBackByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.rolled_back_by),
        'rolledBackAt', b.rolled_back_at, 'rollbackReason', b.rollback_reason, 'rollbackRecords', b.rollback_records,
        'canManage', accounting.can_manage_all(b.book_ids)
    );
$$;
REVOKE ALL ON FUNCTION accounting.batch_json(accounting.workflow_batches) FROM PUBLIC, anon, authenticated;

-- Start a booking: checked, then recorded as BOOKING before any record is written.
CREATE OR REPLACE FUNCTION public.accounting_workflow_begin(
    p_kind TEXT,
    p_title TEXT,
    p_effective_date DATE,
    p_book_ids UUID[],
    p_params JSONB DEFAULT '{}'::JSONB,
    p_legs JSONB DEFAULT '[]'::JSONB
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID;
    v_id UUID;
BEGIN
    IF p_book_ids IS NULL OR COALESCE(array_length(p_book_ids, 1), 0) = 0 THEN
        RAISE EXCEPTION 'A workflow must touch at least one book.' USING ERRCODE = '22023';
    END IF;
    SELECT accounting.client_of(p_book_ids[1]) INTO v_client;
    IF v_client IS NULL OR EXISTS (SELECT 1 FROM unnest(p_book_ids) b WHERE accounting.client_of(b) IS DISTINCT FROM v_client) THEN
        RAISE EXCEPTION 'The books must all be in one client.' USING ERRCODE = '22023';
    END IF;
    IF NOT accounting.can_manage_all(p_book_ids) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to every book this touches.' USING ERRCODE = '42501';
    END IF;
    IF p_effective_date IS NULL THEN
        RAISE EXCEPTION 'Give the date the workflow takes effect.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO accounting.workflow_batches (client_id, kind, title, effective_date, params, legs, book_ids, created_by)
    VALUES (v_client, p_kind, btrim(p_title), p_effective_date, COALESCE(p_params, '{}'::JSONB), COALESCE(p_legs, '[]'::JSONB),
            ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), auth.uid())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- Finish a booking: what it wrote, and whether it all went in.
CREATE OR REPLACE FUNCTION public.accounting_workflow_finish(p_batch_id UUID, p_records JSONB, p_error TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_manage_all(v_batch.book_ids) THEN
        RAISE EXCEPTION 'There is no such booking, or you may not change it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'BOOKING' THEN
        RAISE EXCEPTION 'This booking is already %.', lower(v_batch.status) USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.workflow_batches
    SET records = COALESCE(p_records, records),
        status = CASE WHEN NULLIF(btrim(COALESCE(p_error, '')), '') IS NULL THEN 'BOOKED' ELSE 'FAILED' END,
        error = NULLIF(btrim(COALESCE(p_error, '')), ''),
        booked_at = NOW()
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- The bookings the caller can see: in a book they can read. Newest first.
CREATE OR REPLACE FUNCTION public.accounting_workflow_batches(p_kind TEXT DEFAULT NULL, p_limit INTEGER DEFAULT 200)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(accounting.batch_json(b) ORDER BY b.created_at DESC), '[]'::JSONB)
    FROM (
        SELECT * FROM accounting.workflow_batches b
        WHERE b.client_id IN (SELECT tenancy.current_client_ids())
          AND (p_kind IS NULL OR b.kind = p_kind)
          AND EXISTS (SELECT 1 FROM unnest(b.book_ids) x WHERE accounting.can_read(x))
        ORDER BY b.created_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000)
    ) b;
$$;

-- The booking a record was written by, if any: a transaction offers to roll back its whole batch.
CREATE OR REPLACE FUNCTION public.accounting_workflow_batch_of(p_entity_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT accounting.batch_json(b)
    FROM accounting.workflow_batches b
    WHERE b.records @> jsonb_build_object('created', jsonb_build_array(jsonb_build_object('id', p_entity_id::TEXT)))
      AND b.kind <> 'TRANSACTION_ROLLBACK'
      AND b.client_id IN (SELECT tenancy.current_client_ids())
      AND EXISTS (SELECT 1 FROM unnest(b.book_ids) x WHERE accounting.can_read(x))
    ORDER BY b.created_at DESC
    LIMIT 1;
$$;

-- Roll a booked batch back: checked and given a reason here; the statuses are written by the caller
-- through the shared value writer, then recorded with accounting_workflow_rolled_back.
CREATE OR REPLACE FUNCTION public.accounting_workflow_rollback_check(p_batch_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id;
    IF NOT FOUND OR NOT accounting.can_manage_all(v_batch.book_ids) THEN
        RAISE EXCEPTION 'There is no such booking, or you may not roll it back.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status NOT IN ('BOOKED', 'FAILED') THEN
        RAISE EXCEPTION 'Only a booked batch can be rolled back. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    IF v_batch.kind = 'TRANSACTION_ROLLBACK' THEN
        RAISE EXCEPTION 'A rollback is not itself rolled back here.' USING ERRCODE = '22023';
    END IF;
    IF length(btrim(COALESCE(p_reason, ''))) < 3 THEN
        RAISE EXCEPTION 'Say why it is being rolled back.' USING ERRCODE = '22023';
    END IF;
    RETURN accounting.batch_json(v_batch);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounting_workflow_rolled_back(p_batch_id UUID, p_reason TEXT, p_changes JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    PERFORM public.accounting_workflow_rollback_check(p_batch_id, p_reason);
    UPDATE accounting.workflow_batches
    SET status = 'ROLLED_BACK', rolled_back_by = auth.uid(), rolled_back_at = NOW(),
        rollback_reason = btrim(p_reason), rollback_records = COALESCE(p_changes, '[]'::JSONB)
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

REVOKE ALL ON FUNCTION public.accounting_workflow_begin(TEXT, TEXT, DATE, UUID[], JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_finish(UUID, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_batches(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_batch_of(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_rollback_check(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_rolled_back(UUID, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_begin(TEXT, TEXT, DATE, UUID[], JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_finish(UUID, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_batches(TEXT, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_batch_of(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_rollback_check(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_rolled_back(UUID, TEXT, JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
