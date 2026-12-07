-- Accounting workflows: saved drafts and maker-checker approval (docs/INVESTMENT_ACCOUNTING.md, "Workflows").
--
-- What changes:
--   1. A booking can be DRAFT (kept, not booked), AWAITING_APPROVAL (sent to an approver) or DISCARDED
--      (a draft let go), beside BOOKING, BOOKED, FAILED and ROLLED_BACK. Each keeps the inputs it was set up
--      with, so a draft, a booking awaiting approval and a rolled back booking can be opened again.
--   2. accounting.workflow_settings: per client, whether a workflow booking needs a second person to approve
--      it (maker-checker). Off unless a client turns it on.
--   3. The functions the page calls: save a draft, ask for approval, withdraw, reject, approve (which starts
--      the booking under the approver), discard, reopen a rolled back booking as a draft, the people who can
--      approve, and the setting. accounting_workflow_begin refuses a workflow booking while approval is on.
--
-- Schema and functions only.

-- ---------------------------------------------------------------------------
-- 1. Draft and approval states.
-- ---------------------------------------------------------------------------

ALTER TABLE accounting.workflow_batches DROP CONSTRAINT IF EXISTS workflow_batches_status_check;
ALTER TABLE accounting.workflow_batches ADD CONSTRAINT workflow_batches_status_check
    CHECK (status IN ('DRAFT', 'AWAITING_APPROVAL', 'DISCARDED', 'BOOKING', 'BOOKED', 'FAILED', 'ROLLED_BACK'));

ALTER TABLE accounting.workflow_batches
    -- What was filled in on Set up ({"kind", "input"}), so the booking can be planned and opened again.
    ADD COLUMN IF NOT EXISTS input JSONB,
    -- The approver asked for; NULL means anyone in the client who may manage the books, other than the maker.
    ADD COLUMN IF NOT EXISTS approver_id UUID,
    ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by UUID,
    ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
    -- The approver's note when sending it back, or the maker's when asking.
    ADD COLUMN IF NOT EXISTS decision_note TEXT,
    ADD COLUMN IF NOT EXISTS decided_by UUID,
    ADD COLUMN IF NOT EXISTS reopened_from UUID REFERENCES accounting.workflow_batches(id),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS workflow_batches_open_idx ON accounting.workflow_batches (client_id, status)
    WHERE status IN ('DRAFT', 'AWAITING_APPROVAL');

-- ---------------------------------------------------------------------------
-- 2. The maker-checker switch.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.workflow_settings (
    client_id UUID PRIMARY KEY,
    approval_required BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by UUID,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE accounting.workflow_settings IS
    'Per client: whether a workflow booking (global paydown, contract roll, cross transfer, restructuring) needs a second person to approve it before it books. No row means off.';
ALTER TABLE accounting.workflow_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.workflow_settings FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.approval_required(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
    SELECT COALESCE((SELECT s.approval_required FROM accounting.workflow_settings s WHERE s.client_id = p_client_id), FALSE);
$$;
REVOKE ALL ON FUNCTION accounting.approval_required(UUID) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. What a booking says, and the functions.
-- ---------------------------------------------------------------------------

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
        'canManage', accounting.can_manage_all(b.book_ids),
        'input', b.input,
        'approverId', b.approver_id, 'approverName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.approver_id),
        'requestedAt', b.requested_at,
        'approvedBy', b.approved_by, 'approvedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.approved_by),
        'approvedAt', b.approved_at,
        'decisionNote', b.decision_note,
        'decidedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = b.decided_by),
        'reopenedFrom', b.reopened_from,
        'updatedAt', b.updated_at,
        'isMine', b.created_by IS NOT DISTINCT FROM auth.uid(),
        'canApprove', b.status = 'AWAITING_APPROVAL'
            AND b.created_by IS DISTINCT FROM auth.uid()
            AND (b.approver_id IS NULL OR b.approver_id = auth.uid() OR ops.is_service_role())
            AND accounting.can_manage_all(b.book_ids)
    );
$$;
REVOKE ALL ON FUNCTION accounting.batch_json(accounting.workflow_batches) FROM PUBLIC, anon, authenticated;

-- The books of a booking: one client, and the caller manages every one.
CREATE OR REPLACE FUNCTION accounting.workflow_books_client(p_book_ids UUID[])
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID;
BEGIN
    IF p_book_ids IS NULL OR COALESCE(array_length(p_book_ids, 1), 0) = 0 THEN
        RAISE EXCEPTION 'A workflow must touch at least one book.' USING ERRCODE = '22023';
    END IF;
    v_client := accounting.client_of(p_book_ids[1]);
    IF v_client IS NULL OR EXISTS (SELECT 1 FROM unnest(p_book_ids) b WHERE accounting.client_of(b) IS DISTINCT FROM v_client) THEN
        RAISE EXCEPTION 'The books must all be in one client.' USING ERRCODE = '22023';
    END IF;
    IF NOT accounting.can_manage_all(p_book_ids) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to every book this touches.' USING ERRCODE = '42501';
    END IF;
    RETURN v_client;
END;
$$;
REVOKE ALL ON FUNCTION accounting.workflow_books_client(UUID[]) FROM PUBLIC, anon, authenticated;

-- Start a booking with no approver: refused while the client has maker-checker on. A transaction rolled
-- back on its own is not a workflow booking and is not held for approval.
DROP FUNCTION IF EXISTS public.accounting_workflow_begin(TEXT, TEXT, DATE, UUID[], JSONB, JSONB);
CREATE OR REPLACE FUNCTION public.accounting_workflow_begin(
    p_kind TEXT,
    p_title TEXT,
    p_effective_date DATE,
    p_book_ids UUID[],
    p_params JSONB DEFAULT '{}'::JSONB,
    p_legs JSONB DEFAULT '[]'::JSONB,
    p_input JSONB DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.workflow_books_client(p_book_ids);
    v_id UUID;
BEGIN
    IF p_effective_date IS NULL THEN
        RAISE EXCEPTION 'Give the date the workflow takes effect.' USING ERRCODE = '22023';
    END IF;
    IF p_kind <> 'TRANSACTION_ROLLBACK' AND accounting.approval_required(v_client) THEN
        RAISE EXCEPTION 'Maker-checker is on: ask for approval, and a second person books it.' USING ERRCODE = '42501';
    END IF;
    INSERT INTO accounting.workflow_batches (client_id, kind, title, effective_date, params, legs, book_ids, created_by, input)
    VALUES (v_client, p_kind, btrim(p_title), p_effective_date, COALESCE(p_params, '{}'::JSONB), COALESCE(p_legs, '[]'::JSONB),
            ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), auth.uid(), p_input)
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- Save a draft: a new one, or the caller's own draft (or one sent back to them) again.
CREATE OR REPLACE FUNCTION public.accounting_workflow_save_draft(
    p_batch_id UUID,
    p_kind TEXT,
    p_title TEXT,
    p_effective_date DATE,
    p_book_ids UUID[],
    p_input JSONB,
    p_params JSONB DEFAULT '{}'::JSONB,
    p_legs JSONB DEFAULT '[]'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.workflow_books_client(p_book_ids);
    v_batch accounting.workflow_batches;
BEGIN
    IF p_kind NOT IN ('GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING') THEN
        RAISE EXCEPTION 'Only a workflow is kept as a draft.' USING ERRCODE = '22023';
    END IF;
    IF p_input IS NULL OR jsonb_typeof(p_input) <> 'object' THEN
        RAISE EXCEPTION 'A draft keeps what was filled in; give it.' USING ERRCODE = '22023';
    END IF;
    IF p_effective_date IS NULL THEN
        RAISE EXCEPTION 'Give the date the workflow takes effect.' USING ERRCODE = '22023';
    END IF;
    IF p_batch_id IS NULL THEN
        INSERT INTO accounting.workflow_batches (client_id, kind, title, effective_date, params, legs, book_ids, created_by, input, status)
        VALUES (v_client, p_kind, btrim(p_title), p_effective_date, COALESCE(p_params, '{}'::JSONB), COALESCE(p_legs, '[]'::JSONB),
                ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), auth.uid(), p_input, 'DRAFT')
        RETURNING * INTO v_batch;
        RETURN accounting.batch_json(v_batch);
    END IF;
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR v_batch.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'There is no such draft of yours.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be saved again. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.workflow_batches
    SET kind = p_kind, title = btrim(p_title), effective_date = p_effective_date, params = COALESCE(p_params, '{}'::JSONB),
        legs = COALESCE(p_legs, '[]'::JSONB), book_ids = ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), client_id = v_client,
        input = p_input, updated_at = NOW()
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- Ask for approval: the maker's draft goes to an approver (or to anyone who may approve).
CREATE OR REPLACE FUNCTION public.accounting_workflow_request_approval(p_batch_id UUID, p_approver_id UUID DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR v_batch.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'There is no such draft of yours.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be sent for approval. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    PERFORM accounting.workflow_books_client(v_batch.book_ids);
    IF p_approver_id IS NOT NULL THEN
        IF p_approver_id IS NOT DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'The approver must be someone other than you.' USING ERRCODE = '22023';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM tenancy.user_roles ur
            JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
            JOIN tenancy.permissions p ON p.id = rp.permission_id
            WHERE ur.user_id = p_approver_id AND ur.client_id = v_batch.client_id AND p.permission_code = 'accounting.manage'
        ) THEN
            RAISE EXCEPTION 'That person cannot approve: they need the accounting.manage permission in this client.' USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE accounting.workflow_batches
    SET status = 'AWAITING_APPROVAL', approver_id = p_approver_id, requested_at = NOW(),
        decision_note = NULLIF(btrim(COALESCE(p_note, '')), ''), decided_by = NULL, updated_at = NOW()
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- Take a booking back from approval (the maker), or send it back with a note (an approver). Either way it is
-- a draft again, the maker's to change.
CREATE OR REPLACE FUNCTION public.accounting_workflow_send_back(p_batch_id UUID, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
    v_maker BOOLEAN;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_read(v_batch.book_ids[1]) THEN
        RAISE EXCEPTION 'There is no such booking, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'AWAITING_APPROVAL' THEN
        RAISE EXCEPTION 'Only a booking awaiting approval can be sent back. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    v_maker := v_batch.created_by IS NOT DISTINCT FROM auth.uid();
    IF NOT v_maker THEN
        IF NOT ((v_batch.approver_id IS NULL OR v_batch.approver_id = auth.uid()) AND accounting.can_manage_all(v_batch.book_ids)) THEN
            RAISE EXCEPTION 'Only its maker or its approver can send it back.' USING ERRCODE = '42501';
        END IF;
        IF length(btrim(COALESCE(p_note, ''))) < 3 THEN
            RAISE EXCEPTION 'Say why it is being sent back.' USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE accounting.workflow_batches
    SET status = 'DRAFT', decision_note = NULLIF(btrim(COALESCE(p_note, '')), ''), decided_by = auth.uid(), updated_at = NOW()
    WHERE id = p_batch_id
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- Approve: a second person who manages every book starts the booking, re-planned from what is on file now.
-- The caller then writes it and finishes it with accounting_workflow_finish, as for any booking.
CREATE OR REPLACE FUNCTION public.accounting_workflow_approve_begin(
    p_batch_id UUID,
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
    v_batch accounting.workflow_batches;
    v_client UUID;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT accounting.can_read(v_batch.book_ids[1]) THEN
        RAISE EXCEPTION 'There is no such booking, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'AWAITING_APPROVAL' THEN
        RAISE EXCEPTION 'Only a booking awaiting approval can be approved. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    IF v_batch.created_by IS NOT DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'A second person approves: you made this booking.' USING ERRCODE = '42501';
    END IF;
    IF v_batch.approver_id IS NOT NULL AND v_batch.approver_id IS DISTINCT FROM auth.uid() AND NOT ops.is_service_role() THEN
        RAISE EXCEPTION 'This booking is waiting for another approver.' USING ERRCODE = '42501';
    END IF;
    v_client := accounting.workflow_books_client(p_book_ids);
    IF v_client IS DISTINCT FROM v_batch.client_id OR NOT accounting.can_manage_all(v_batch.book_ids) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission and write access to every book this touches.' USING ERRCODE = '42501';
    END IF;
    IF p_effective_date IS NULL THEN
        RAISE EXCEPTION 'Give the date the workflow takes effect.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.workflow_batches
    SET status = 'BOOKING', approved_by = auth.uid(), approved_at = NOW(), decided_by = auth.uid(),
        title = btrim(p_title), effective_date = p_effective_date, params = COALESCE(p_params, '{}'::JSONB), legs = COALESCE(p_legs, '[]'::JSONB),
        book_ids = ARRAY(SELECT DISTINCT b FROM unnest(p_book_ids) b), updated_at = NOW()
    WHERE id = p_batch_id;
    RETURN p_batch_id;
END;
$$;

-- Let a draft go: its maker only. It stays on file as DISCARDED and leaves the lists.
CREATE OR REPLACE FUNCTION public.accounting_workflow_discard(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_batch FROM accounting.workflow_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR v_batch.created_by IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'There is no such draft of yours.' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be discarded. This one is %.', lower(replace(v_batch.status, '_', ' ')) USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.workflow_batches SET status = 'DISCARDED', updated_at = NOW() WHERE id = p_batch_id RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- Reopen a rolled back booking as a new draft of the caller's, with its inputs.
CREATE OR REPLACE FUNCTION public.accounting_workflow_reopen(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_from accounting.workflow_batches;
    v_batch accounting.workflow_batches;
BEGIN
    SELECT * INTO v_from FROM accounting.workflow_batches WHERE id = p_batch_id;
    IF NOT FOUND OR NOT accounting.can_read(v_from.book_ids[1]) THEN
        RAISE EXCEPTION 'There is no such booking, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF v_from.status <> 'ROLLED_BACK' OR v_from.kind = 'TRANSACTION_ROLLBACK' THEN
        RAISE EXCEPTION 'Only a rolled back workflow booking can be reopened.' USING ERRCODE = '22023';
    END IF;
    IF v_from.input IS NULL THEN
        RAISE EXCEPTION 'This booking was made before inputs were kept, so it cannot be reopened. Set it up again.' USING ERRCODE = '22023';
    END IF;
    PERFORM accounting.workflow_books_client(v_from.book_ids);
    INSERT INTO accounting.workflow_batches (client_id, kind, title, effective_date, params, legs, book_ids, created_by, input, status, reopened_from)
    VALUES (v_from.client_id, v_from.kind, v_from.title, v_from.effective_date, v_from.params, v_from.legs, v_from.book_ids, auth.uid(), v_from.input, 'DRAFT', v_from.id)
    RETURNING * INTO v_batch;
    RETURN accounting.batch_json(v_batch);
END;
$$;

-- One booking the caller can see. A draft is its maker's alone.
CREATE OR REPLACE FUNCTION public.accounting_workflow_batch(p_batch_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT accounting.batch_json(b)
    FROM accounting.workflow_batches b
    WHERE b.id = p_batch_id
      AND b.client_id IN (SELECT tenancy.current_client_ids())
      AND (b.status NOT IN ('DRAFT', 'DISCARDED') OR b.created_by IS NOT DISTINCT FROM auth.uid())
      AND EXISTS (SELECT 1 FROM unnest(b.book_ids) x WHERE accounting.can_read(x));
$$;

-- The bookings the caller can see, newest first: drafts are their maker's alone, and discarded drafts leave.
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
          AND b.status <> 'DISCARDED'
          AND (b.status <> 'DRAFT' OR b.created_by IS NOT DISTINCT FROM auth.uid())
          AND EXISTS (SELECT 1 FROM unnest(b.book_ids) x WHERE accounting.can_read(x))
        ORDER BY b.created_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 1000)
    ) b;
$$;

-- Maker-checker in each client the caller sees, and whether they may change it.
CREATE OR REPLACE FUNCTION public.accounting_workflow_settings()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'clientId', c.id,
        'approvalRequired', accounting.approval_required(c.id),
        'canChange', tenancy.has_permission(c.id, 'accounting.manage'),
        'updatedAt', s.updated_at,
        'updatedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = s.updated_by)
    ) ORDER BY c.id), '[]'::JSONB)
    FROM (SELECT DISTINCT x AS id FROM tenancy.current_client_ids() x) c
    LEFT JOIN accounting.workflow_settings s ON s.client_id = c.id;
$$;

CREATE OR REPLACE FUNCTION public.accounting_set_workflow_approval(p_client_id UUID, p_required BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
BEGIN
    IF p_client_id IS NULL OR p_client_id NOT IN (SELECT tenancy.current_client_ids()) OR NOT tenancy.has_permission(p_client_id, 'accounting.manage') THEN
        RAISE EXCEPTION 'You need the accounting.manage permission in this client.' USING ERRCODE = '42501';
    END IF;
    INSERT INTO accounting.workflow_settings (client_id, approval_required, updated_by, updated_at)
    VALUES (p_client_id, COALESCE(p_required, FALSE), auth.uid(), NOW())
    ON CONFLICT (client_id) DO UPDATE
    SET approval_required = EXCLUDED.approval_required, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    RETURN jsonb_build_object('clientId', p_client_id, 'approvalRequired', COALESCE(p_required, FALSE));
END;
$$;

-- The people who can approve a booking in each client the caller sees: they hold accounting.manage there.
-- The caller is left out: a maker does not approve their own booking.
CREATE OR REPLACE FUNCTION public.accounting_workflow_approvers()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('userId', a.user_id, 'name', COALESCE(pr.display_name, 'Someone'), 'clientId', a.client_id)
                              ORDER BY pr.display_name, a.user_id), '[]'::JSONB)
    FROM (
        SELECT DISTINCT ur.user_id, ur.client_id
        FROM tenancy.user_roles ur
        JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
        JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE p.permission_code = 'accounting.manage'
          AND ur.client_id IN (SELECT tenancy.current_client_ids())
          AND ur.user_id IS DISTINCT FROM auth.uid()
    ) a
    LEFT JOIN tenancy.profiles pr ON pr.id = a.user_id;
$$;

REVOKE ALL ON FUNCTION public.accounting_workflow_begin(TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_save_draft(UUID, TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_request_approval(UUID, UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_send_back(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_approve_begin(UUID, TEXT, DATE, UUID[], JSONB, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_discard(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_reopen(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_batch(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_settings() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_set_workflow_approval(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_workflow_approvers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_begin(TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_save_draft(UUID, TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_request_approval(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_send_back(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_approve_begin(UUID, TEXT, DATE, UUID[], JSONB, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_discard(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_reopen(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_batch(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_settings() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_set_workflow_approval(UUID, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_approvers() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
