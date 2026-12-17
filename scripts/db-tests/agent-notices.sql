-- Agent notices: the staging queue. Run by scripts/db-tests/agent-notices.ts. Everything is rolled
-- back; any failed check raises. See supabase/migrations/20270390100000_agent_notices.sql.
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
    v_b UUID := gen_random_uuid();
    v_manager UUID := gen_random_uuid();   -- Client Administrator of A
    v_viewer UUID := gen_random_uuid();    -- a member of A with no accounting.manage
    v_other UUID := gen_random_uuid();     -- Client Administrator of B
    v_admin_role UUID;
    v_security UUID := gen_random_uuid();
    v_book UUID := gen_random_uuid();
    v_book_domain TEXT;
    v_notice JSONB;
    v_json JSONB;
    v_id UUID;
    v_rev UUID;
    v_rep UUID;
    v_batch UUID;
    v_failed BOOLEAN;
    v_sha TEXT := repeat('a', 64);
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ANQ_A', 'Agent notices A'), (v_b, 'ANQ_B', 'Agent notices B');
    INSERT INTO auth.users (id, email) VALUES (v_manager, 'anq-manager@example.test'), (v_viewer, 'anq-viewer@example.test'), (v_other, 'anq-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_manager, 'Manager', TRUE), (v_viewer, 'Viewer', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_manager, TRUE), (v_a, v_viewer, TRUE), (v_b, v_other, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_manager, v_admin_role), (v_b, v_other, v_admin_role);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) SELECT v_a, v_viewer, id FROM tenancy.roles WHERE role_code = 'VIEWER' AND client_id IS NULL;
    SELECT domain_code INTO v_book_domain FROM metadata_register.domain_types WHERE domain_code IN ('FUND', 'PORTFOLIO') ORDER BY domain_code LIMIT 1;
    INSERT INTO entity_instances.master_entities (id, entity_code, domain_code, entity_name, client_id) VALUES
        (v_security, 'ANQ_SEC_' || left(v_security::TEXT, 8), 'SECURITY', 'Notice test loan', v_a),
        (v_book, 'ANQ_BOOK_' || left(v_book::TEXT, 8), v_book_domain, 'Notice test fund', v_a);
    v_notice := jsonb_build_object('sha256', v_sha, 'fileName', 'repayment.eml', 'body', 'NOTICE OF SCHEDULED PRINCIPAL REPAYMENT', 'kind', 'PAYDOWN',
        'reading', '{"kind": "PAYDOWN"}'::JSONB, 'securityId', v_security, 'match', '{"method": "NAME", "sure": true}'::JSONB,
        'effectiveDate', '2026-12-15', 'agentReference', 'HLA-1', 'noticeKey', 'PAYDOWN|x|2026-12-15|1012000.0000');

    -- A viewer cannot receive; a manager can, and the same file again is a copy.
    PERFORM pg_temp.act_as(v_viewer);
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_receive(v_a, v_notice);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer received a notice'; END IF;

    PERFORM pg_temp.act_as(v_manager);
    v_json := public.accounting_agent_notice_receive(v_a, v_notice);
    v_id := (v_json ->> 'id')::UUID;
    IF (v_json ->> 'duplicate')::BOOLEAN OR v_json ->> 'status' <> 'RECEIVED' THEN RAISE EXCEPTION 'first receipt: %', v_json; END IF;
    IF (v_json ->> 'securityId')::UUID IS DISTINCT FROM v_security THEN RAISE EXCEPTION 'the facility was not kept'; END IF;
    v_json := public.accounting_agent_notice_receive(v_a, v_notice);
    IF NOT (v_json ->> 'duplicate')::BOOLEAN OR (v_json ->> 'id')::UUID <> v_id OR (v_json ->> 'copies')::INT <> 2 THEN RAISE EXCEPTION 'the same file twice: %', v_json; END IF;
    IF (SELECT COUNT(*) FROM accounting.agent_notices WHERE client_id = v_a) <> 1 THEN RAISE EXCEPTION 'the same file was kept twice'; END IF;

    -- A repeat of the same event is marked as one; a revision replaces the notice it names.
    v_rep := (public.accounting_agent_notice_receive(v_a, v_notice || jsonb_build_object('sha256', repeat('b', 64), 'repeatOf', v_id)) ->> 'id')::UUID;
    IF (SELECT status FROM accounting.agent_notices WHERE id = v_rep) <> 'REPEAT' THEN RAISE EXCEPTION 'a repeat was not marked'; END IF;
    v_rev := (public.accounting_agent_notice_receive(v_a, v_notice || jsonb_build_object('sha256', repeat('c', 64), 'supersedes', v_id, 'noticeKey', 'PAYDOWN|x|2026-12-15|1212000.0000')) ->> 'id')::UUID;
    IF (SELECT status FROM accounting.agent_notices WHERE id = v_id) <> 'SUPERSEDED' THEN RAISE EXCEPTION 'a revision did not replace the notice it names'; END IF;
    IF (public.accounting_agent_notice(v_id) ->> 'supersededBy')::UUID IS DISTINCT FROM v_rev THEN RAISE EXCEPTION 'the replaced notice does not name its revision'; END IF;

    -- A repeat or revision naming another client's notice is not trusted.
    PERFORM pg_temp.act_as(v_other);
    v_json := public.accounting_agent_notice_receive(v_b, v_notice || jsonb_build_object('sha256', repeat('d', 64), 'repeatOf', v_rev, 'securityId', v_security));
    IF v_json ->> 'repeatOf' IS NOT NULL OR v_json ->> 'status' <> 'RECEIVED' THEN RAISE EXCEPTION 'another client''s notice was named: %', v_json; END IF;
    IF v_json ->> 'securityId' IS NOT NULL THEN RAISE EXCEPTION 'a facility the caller cannot see was matched'; END IF;
    -- Nor may another client receive into A, or see A's queue.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_receive(v_a, v_notice || jsonb_build_object('sha256', repeat('e', 64)));
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client received into A'; END IF;
    IF jsonb_array_length(public.accounting_agent_notices()) <> 1 THEN RAISE EXCEPTION 'B sees notices that are not its own'; END IF;
    IF public.accounting_agent_notice(v_rev) IS NOT NULL THEN RAISE EXCEPTION 'B opened A''s notice'; END IF;

    -- Known: a read as known before the notices arrived leaves them out.
    PERFORM pg_temp.act_as(v_viewer);
    IF jsonb_array_length(public.accounting_agent_notices()) <> 3 THEN RAISE EXCEPTION 'a member of A does not see its three notices'; END IF;
    IF jsonb_array_length(public.accounting_agent_notices(NOW() - INTERVAL '1 day')) <> 0 THEN RAISE EXCEPTION 'a notice showed as known before it arrived'; END IF;
    IF public.accounting_agent_notice(v_rev) ? 'body' IS NOT TRUE THEN RAISE EXCEPTION 'one notice is read without its words'; END IF;
    IF public.accounting_agent_notices() -> 0 ? 'body' THEN RAISE EXCEPTION 'the list carries the notices'' words'; END IF;
    -- A viewer cannot review it.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_review(v_rev, '{"note": "x"}'::JSONB);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a viewer reviewed a notice'; END IF;

    -- Review: corrections are kept beside the reading; keys left out are kept.
    PERFORM pg_temp.act_as(v_manager);
    v_json := public.accounting_agent_notice_review(v_rev, '{"corrections": {"fields": {"amount": 1212000}}, "kind": "PREPAYMENT"}'::JSONB);
    IF v_json -> 'corrections' -> 'fields' ->> 'amount' <> '1212000' OR v_json ->> 'kind' <> 'PREPAYMENT' THEN RAISE EXCEPTION 'review: %', v_json; END IF;
    IF v_json -> 'reading' ->> 'kind' <> 'PAYDOWN' THEN RAISE EXCEPTION 'the reading was changed by a correction'; END IF;
    IF (v_json ->> 'securityId')::UUID IS DISTINCT FROM v_security THEN RAISE EXCEPTION 'review dropped the facility it did not name'; END IF;
    v_json := public.accounting_agent_notice_review(v_rev, jsonb_build_object('securityId', NULL, 'match', '{"method": "NONE"}'::JSONB));
    IF v_json ->> 'securityId' IS NOT NULL THEN RAISE EXCEPTION 'the facility was not cleared'; END IF;

    -- Filing needs a facility; rejecting needs a reason; a draft must be the client's own workflow.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_decide(v_rev, 'FILED');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a notice with no facility was filed'; END IF;
    PERFORM public.accounting_agent_notice_review(v_rev, jsonb_build_object('securityId', v_security, 'match', '{"method": "PERSON", "sure": true}'::JSONB));
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_drafted(v_rev, gen_random_uuid());
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a notice took a draft that does not exist'; END IF;
    v_batch := public.accounting_workflow_save_draft(NULL, 'GLOBAL_PAYDOWN', 'Paydown of 1,212,000.00', DATE '2026-12-15', ARRAY[v_book],
        jsonb_build_object('kind', 'GLOBAL_PAYDOWN', 'input', jsonb_build_object('securityId', v_security)), '{}'::JSONB, '[]'::JSONB) ->> 'id';
    v_json := public.accounting_agent_notice_drafted(v_rev, v_batch);
    IF v_json ->> 'status' <> 'DRAFTED' OR v_json -> 'batchIds' ->> 0 <> v_batch::TEXT THEN RAISE EXCEPTION 'drafted: %', v_json; END IF;
    v_json := public.accounting_agent_notice_drafted(v_rev, v_batch);
    IF jsonb_array_length(v_json -> 'batchIds') <> 1 THEN RAISE EXCEPTION 'the same draft was kept twice'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_decide(v_rep, 'REJECTED', '  ');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a notice was rejected without a reason'; END IF;
    v_json := public.accounting_agent_notice_decide(v_rep, 'REJECTED', 'A repeat of the Dec 10 notice.');
    IF v_json ->> 'status' <> 'REJECTED' OR v_json ->> 'decidedByName' <> 'Manager' THEN RAISE EXCEPTION 'reject: %', v_json; END IF;
    -- Reopening a notice with a draft takes it back to Drafted.
    PERFORM public.accounting_agent_notice_decide(v_rev, 'FILED');
    IF public.accounting_agent_notice_decide(v_rev, 'RECEIVED') ->> 'status' <> 'DRAFTED' THEN RAISE EXCEPTION 'a reopened notice lost its draft'; END IF;
    -- A closed notice is reopened before it is reviewed.
    v_failed := FALSE;
    BEGIN PERFORM public.accounting_agent_notice_review(v_rep, '{"note": "x"}'::JSONB);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a rejected notice was reviewed'; END IF;

    RAISE NOTICE 'Agent notices: receive, copies, repeats, revisions, Known, review, file, reject and draft all hold.';
END;
$$;
ROLLBACK;
