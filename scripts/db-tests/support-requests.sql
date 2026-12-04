-- Support requests: who sees them, replies, unread marks and files.
-- Run by scripts/db-tests/support-requests.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261203180000_support_requests.sql.
BEGIN;
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID, p_aal TEXT DEFAULT 'aal1') RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::TEXT, TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_filer UUID := gen_random_uuid();     -- files the request, in A
    v_peer UUID := gen_random_uuid();      -- another member of A
    v_admin UUID := gen_random_uuid();     -- Client Administrator of A
    v_outsider UUID := gen_random_uuid();  -- a member of B
    v_staff UUID := gen_random_uuid();     -- platform staff
    v_admin_role UUID;
    v_req UUID;
    v_json JSONB;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'SR_A', 'Client A'), (v_b, 'SR_B', 'Client B');
    INSERT INTO auth.users (id, email) VALUES
        (v_filer, 'sr-filer@example.test'), (v_peer, 'sr-peer@example.test'), (v_admin, 'sr-admin@example.test'),
        (v_outsider, 'sr-outsider@example.test'), (v_staff, 'sr-staff@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_filer, 'Filer', TRUE), (v_peer, 'Peer', TRUE), (v_admin, 'Admin', TRUE), (v_outsider, 'Outsider', TRUE), (v_staff, 'Staff', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_staff;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_a, v_filer, TRUE), (v_a, v_peer, TRUE), (v_a, v_admin, TRUE), (v_b, v_outsider, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_admin, v_admin_role);

    -- Filing.
    PERFORM pg_temp.act_as(v_filer);
    v_json := public.support_request_create('The NAV looks wrong', 'Fund X NAV is off by 2%', 'problem', 'high', NULL, '/funds/x', 'nav', DATE '2026-11-30', NULL);
    v_req := (v_json ->> 'id')::UUID;
    IF v_json ->> 'ref' NOT LIKE 'SR-%' THEN RAISE EXCEPTION 'no ref: %', v_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_request_create('x', '', 'QUESTION', 'NORMAL', v_b);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a request was filed in a client the person is not in'; END IF;
    v_json := public.support_request_get(v_req);
    IF v_json ->> 'pagePath' <> '/funds/x' OR v_json ->> 'pageTab' <> 'nav' OR v_json ->> 'status' <> 'OPEN' OR v_json ->> 'kind' <> 'PROBLEM' THEN
        RAISE EXCEPTION 'the request did not keep what was filed: %', v_json;
    END IF;
    RAISE NOTICE 'ok: a person files a request in their own client, with the page they were on';

    -- Who sees it.
    PERFORM pg_temp.act_as(v_peer);
    IF jsonb_array_length(public.support_requests_list()) <> 0 THEN RAISE EXCEPTION 'another member saw someone else''s request'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_request_get(v_req);
    EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another member read someone else''s request'; END IF;
    IF public.support_can_see_file(v_a || '/' || v_req || '/shot.png') THEN RAISE EXCEPTION 'another member can read the request''s files'; END IF;
    PERFORM pg_temp.act_as(v_outsider);
    IF jsonb_array_length(public.support_requests_list()) <> 0 THEN RAISE EXCEPTION 'a member of another client saw the request'; END IF;
    PERFORM pg_temp.act_as(v_admin);
    IF jsonb_array_length(public.support_requests_list()) <> 1 THEN RAISE EXCEPTION 'the client admin did not see the request'; END IF;
    PERFORM pg_temp.act_as(v_staff);
    IF jsonb_array_length(public.support_requests_list()) <> 0 THEN RAISE EXCEPTION 'staff without a second factor saw requests'; END IF;
    PERFORM pg_temp.act_as(v_staff, 'aal2');
    IF jsonb_array_length(public.support_requests_list(v_a)) <> 1 THEN RAISE EXCEPTION 'staff did not see the client''s request'; END IF;
    IF NOT (public.support_request_get(v_req) ->> 'isStaff')::BOOLEAN THEN RAISE EXCEPTION 'staff not marked as staff'; END IF;
    RAISE NOTICE 'ok: the filer, the client''s admins and staff see it; other members and other clients do not';

    -- Replies, status and unread. NOW() is fixed in a transaction, so the filer read it a minute ago.
    UPDATE ops.support_reads SET read_at = NOW() - INTERVAL '1 minute' WHERE request_id = v_req;
    PERFORM public.support_message_add(v_req, 'Looking at it now.');
    v_json := public.support_request_get(v_req);
    IF v_json ->> 'status' <> 'ANSWERED' OR v_json -> 'messages' -> 0 ->> 'authorKind' <> 'STAFF' THEN RAISE EXCEPTION 'a staff reply: %', v_json; END IF;
    PERFORM public.support_request_update(v_req, NULL, 'URGENT', 'https://github.com/example/repo/pull/1');
    PERFORM pg_temp.act_as(v_filer);
    IF public.support_unread_count() <> 1 THEN RAISE EXCEPTION 'the filer has no unread reply'; END IF;
    IF NOT (public.support_requests_list() -> 0 ->> 'unread')::BOOLEAN THEN RAISE EXCEPTION 'the request is not marked unread'; END IF;
    PERFORM public.support_mark_read(v_req);
    IF public.support_unread_count() <> 0 THEN RAISE EXCEPTION 'reading did not clear the unread mark'; END IF;
    PERFORM public.support_message_add(v_req, 'Still wrong after the reload.');
    v_json := public.support_request_get(v_req);
    IF v_json ->> 'status' <> 'OPEN' OR v_json -> 'messages' -> 1 ->> 'authorKind' <> 'PERSON' THEN RAISE EXCEPTION 'a client reply: %', v_json; END IF;
    IF v_json ->> 'priority' <> 'URGENT' OR v_json ->> 'prUrl' IS NULL THEN RAISE EXCEPTION 'staff changes were lost: %', v_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_request_update(v_req, NULL, 'LOW');
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'the filer changed the priority'; END IF;
    PERFORM public.support_request_update(v_req, 'resolved');
    IF public.support_request_get(v_req) ->> 'status' <> 'RESOLVED' THEN RAISE EXCEPTION 'the filer could not resolve it'; END IF;
    RAISE NOTICE 'ok: replies move the status, unread marks clear, only staff change priority and PR';

    -- Files.
    IF NOT public.support_can_see_file(v_a || '/' || v_req || '/shot.png') THEN RAISE EXCEPTION 'the filer cannot read the request''s files'; END IF;
    IF public.support_can_see_file(v_b || '/' || v_req || '/shot.png') THEN RAISE EXCEPTION 'a file outside the request''s client folder passed'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_attachment_add(v_req, v_b || '/' || v_req || '/shot.png', 'shot.png');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a file outside the request''s folder was recorded'; END IF;
    PERFORM public.support_attachment_add(v_req, v_a || '/' || v_req || '/shot.png', 'shot.png', 'image/png', 1234);
    IF jsonb_array_length(public.support_request_get(v_req) -> 'attachments') <> 1 THEN RAISE EXCEPTION 'the file was not recorded'; END IF;
    -- Storage's policies run as the signed-in person, who cannot reach the ops schema.
    IF NOT has_function_privilege('authenticated', 'public.support_can_see_file(text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'signed-in people cannot run the storage check';
    END IF;
    RAISE NOTICE 'ok: files are read and recorded only in the request''s own folder';
END;
$$;
ROLLBACK;
