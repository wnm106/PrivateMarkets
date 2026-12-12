-- Short and late interest (Accounting > Workflows > Write off interest, Non-accrual): two workflows that
-- write interest off or into a reserve, release a reserve, and put a position on non-accrual from a day.
-- The engine reads them from records (cash flows of three new types, and the dated IS_NON_ACCRUAL value);
-- the batch table and drafts need the two kinds. The event types, role, account and posting rules are
-- records, in supabase/seed/accounting_standard.sql.

ALTER TABLE accounting.workflow_batches DROP CONSTRAINT IF EXISTS workflow_batches_kind_check;
ALTER TABLE accounting.workflow_batches ADD CONSTRAINT workflow_batches_kind_check
    CHECK (kind IN ('NEW_LOAN', 'GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'INTEREST_SHORTFALL', 'NON_ACCRUAL', 'TRANSACTION_ROLLBACK'));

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
    IF p_kind NOT IN ('NEW_LOAN', 'GLOBAL_PAYDOWN', 'CONTRACT_ROLL', 'CROSS_TRANSFER', 'RESTRUCTURING', 'INTEREST_SHORTFALL', 'NON_ACCRUAL') THEN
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
REVOKE ALL ON FUNCTION public.accounting_workflow_save_draft(UUID, TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_workflow_save_draft(UUID, TEXT, TEXT, DATE, UUID[], JSONB, JSONB, JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
