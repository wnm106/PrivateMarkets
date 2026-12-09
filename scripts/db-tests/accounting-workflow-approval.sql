-- Accounting workflows: saved drafts and maker-checker approval. Run by
-- scripts/db-tests/accounting-workflow-approval.ts. Everything is rolled back; any failed check
-- raises. See supabase/migrations/20261231100000_accounting_workflow_drafts_approval.sql.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::TEXT, TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_maker UUID := gen_random_uuid();     -- Client Administrator of A
    v_checker UUID := gen_random_uuid();   -- another Client Administrator of A
    v_third UUID := gen_random_uuid();     -- a third one, not the approver asked for
    v_viewer UUID := gen_random_uuid();    -- a member of A with no accounting.manage
    v_admin_role UUID;
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_input JSONB := '{"kind": "GLOBAL_PAYDOWN", "input": {"securityId": "s", "date": "2026-12-01", "amount": 1000}}'::JSONB;
    v_json JSONB;
    v_id UUID;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'WFA_A', 'Workflow approval A');
    INSERT INTO auth.users (id, email) VALUES
        (v_maker, 'wfa-maker@example.test'), (v_checker, 'wfa-checker@example.test'), (v_third, 'wfa-third@example.test'), (v_viewer, 'wfa-viewer@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_maker, 'Maker', TRUE), (v_checker, 'Checker', TRUE), (v_third, 'Third', TRUE), (v_viewer, 'Viewer', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_a, v_maker, TRUE), (v_a, v_checker, TRUE), (v_a, v_third, TRUE), (v_a, v_viewer, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_maker, v_admin_role), (v_a, v_checker, v_admin_role), (v_a, v_third, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_book, 'WFA_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Workflow approval fund', v_a);

    -- Off by default: a manager books with no approver.
    PERFORM pg_temp.act_as(v_maker);
    IF (public.accounting_workflow_settings() -> 0 ->> 'approvalRequired')::BOOLEAN THEN RAISE EXCEPTION 'maker-checker is on before anyone turned it on'; END IF;
    v_id := public.accounting_workflow_begin('GLOBAL_PAYDOWN', 'Paydown', DATE '2026-12-01', ARRAY[v_book], '{}'::JSONB, '[]'::JSONB, v_input);
    IF (SELECT input FROM accounting.workflow_batches WHERE id = v_id) IS DISTINCT FROM v_input THEN RAISE EXCEPTION 'the booking did not keep its inputs'; END IF;

    -- A viewer may not turn it on; a manager may.
    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_set_workflow_approval(v_a, TRUE);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer turned maker-checker on'; END IF;
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_set_workflow_approval(v_a, TRUE);

    -- On: booking with no approver is refused; a rollback of one transaction is not held.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_begin('GLOBAL_PAYDOWN', 'Paydown', DATE '2026-12-01', ARRAY[v_book], '{}'::JSONB, '[]'::JSONB, v_input);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a workflow booked with maker-checker on'; END IF;
    PERFORM public.accounting_workflow_begin('TRANSACTION_ROLLBACK', 'Rolled back a flow', DATE '2026-12-01', ARRAY[v_book]);

    -- A draft is the maker's alone.
    v_json := public.accounting_workflow_save_draft(NULL, 'GLOBAL_PAYDOWN', 'Paydown draft', DATE '2026-12-01', ARRAY[v_book], v_input);
    v_id := (v_json ->> 'id')::UUID;
    IF v_json ->> 'status' <> 'DRAFT' OR NOT (v_json ->> 'isMine')::BOOLEAN THEN RAISE EXCEPTION 'draft: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_checker);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_workflow_batches()) b WHERE b ->> 'id' = v_id::TEXT) THEN RAISE EXCEPTION 'another person sees the maker''s draft'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_save_draft(v_id, 'GLOBAL_PAYDOWN', 'Taken over', DATE '2026-12-01', ARRAY[v_book], v_input);
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another person saved over the maker''s draft'; END IF;

    -- The maker saves it again, and may not name themselves as approver.
    PERFORM pg_temp.act_as(v_maker);
    -- A new loan is kept as a draft like any workflow (20261231110000).
    v_json := public.accounting_workflow_save_draft(NULL, 'NEW_LOAN', 'New loan draft', DATE '2026-12-01', ARRAY[v_book], '{"kind": "NEW_LOAN", "input": {"pricing": []}}'::JSONB);
    IF v_json ->> 'kind' <> 'NEW_LOAN' OR v_json ->> 'status' <> 'DRAFT' THEN RAISE EXCEPTION 'new loan draft: %', v_json; END IF;
    PERFORM public.accounting_workflow_discard((v_json ->> 'id')::UUID);
    v_json := public.accounting_workflow_save_draft(v_id, 'GLOBAL_PAYDOWN', 'Paydown draft 2', DATE '2026-12-02', ARRAY[v_book], v_input);
    IF v_json ->> 'title' <> 'Paydown draft 2' OR v_json ->> 'effectiveDate' <> '2026-12-02' THEN RAISE EXCEPTION 'saved again: %', v_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_request_approval(v_id, v_maker);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the maker named themselves approver'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_request_approval(v_id, v_viewer);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer was named approver'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_workflow_approvers()) a WHERE (a ->> 'userId')::UUID IN (v_maker, v_viewer)) THEN RAISE EXCEPTION 'approvers list the maker or a viewer'; END IF;
    v_json := public.accounting_workflow_request_approval(v_id, v_checker, 'Agent notice attached');
    IF v_json ->> 'status' <> 'AWAITING_APPROVAL' OR v_json ->> 'approverName' <> 'Checker' THEN RAISE EXCEPTION 'requested: %', v_json; END IF;

    -- The maker cannot approve their own; nor can a third person when another is named.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_approve_begin(v_id, 'Paydown', DATE '2026-12-02', ARRAY[v_book]);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the maker approved their own booking'; END IF;
    PERFORM pg_temp.act_as(v_third);
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_workflow_batches()) b WHERE b ->> 'id' = v_id::TEXT AND NOT (b ->> 'canApprove')::BOOLEAN) THEN RAISE EXCEPTION 'a third person does not see it, or may approve it'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_approve_begin(v_id, 'Paydown', DATE '2026-12-02', ARRAY[v_book]);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a third person approved a booking waiting for another'; END IF;

    -- The approver sends it back with a note; the maker asks again; the approver approves and it books.
    PERFORM pg_temp.act_as(v_checker);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_send_back(v_id, '');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'sent back with no reason'; END IF;
    v_json := public.accounting_workflow_send_back(v_id, 'Wrong amount');
    IF v_json ->> 'status' <> 'DRAFT' OR v_json ->> 'decisionNote' <> 'Wrong amount' THEN RAISE EXCEPTION 'sent back: %', v_json; END IF;
    PERFORM pg_temp.act_as(v_maker);
    PERFORM public.accounting_workflow_request_approval(v_id, NULL);
    PERFORM pg_temp.act_as(v_checker);
    IF NOT (public.accounting_workflow_batch(v_id) ->> 'canApprove')::BOOLEAN THEN RAISE EXCEPTION 'the checker may not approve an open request'; END IF;
    PERFORM public.accounting_workflow_approve_begin(v_id, 'Paydown', DATE '2026-12-02', ARRAY[v_book], '{"a": 1}'::JSONB);
    v_json := public.accounting_workflow_finish(v_id, '{"created": [], "changed": []}'::JSONB, NULL);
    IF v_json ->> 'status' <> 'BOOKED' OR v_json ->> 'approvedByName' <> 'Checker' OR v_json ->> 'createdByName' <> 'Maker' THEN RAISE EXCEPTION 'approved: %', v_json; END IF;

    -- Rolled back, it reopens as a new draft of the caller's with its inputs.
    PERFORM public.accounting_workflow_rolled_back(v_id, 'Booked twice', '[]'::JSONB);
    PERFORM pg_temp.act_as(v_maker);
    v_json := public.accounting_workflow_reopen(v_id);
    IF v_json ->> 'status' <> 'DRAFT' OR (v_json ->> 'reopenedFrom')::UUID <> v_id OR v_json -> 'input' IS DISTINCT FROM v_input THEN RAISE EXCEPTION 'reopened: %', v_json; END IF;

    -- A discarded draft leaves the list.
    PERFORM public.accounting_workflow_discard((v_json ->> 'id')::UUID);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(public.accounting_workflow_batches()) b WHERE b ->> 'id' = v_json ->> 'id') THEN RAISE EXCEPTION 'a discarded draft is still listed'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_workflow_discard(v_id);
    EXCEPTION WHEN no_data_found OR invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a booked batch was discarded'; END IF;
END $$;
ROLLBACK;
