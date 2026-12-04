-- A support agent account reads one client, and every request it makes is read-only.
-- Run by scripts/db-tests/support-agent.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261203170000_support_agent_accounts.sql.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_agent UUID := gen_random_uuid();
    v_person UUID := gen_random_uuid();
    v_admin UUID := gen_random_uuid();
    v_session UUID := gen_random_uuid();
    v_other_session UUID := gen_random_uuid();
    v_role UUID;
    v_json JSONB;
    v_failed BOOLEAN;
    v_written BOOLEAN;
    v_expires TIMESTAMPTZ;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'SA_A', 'Client A'), (v_b, 'SA_B', 'Client B');
    INSERT INTO tenancy.client_auth_requirements (client_id, mfa_required) VALUES (v_a, TRUE)
        ON CONFLICT (client_id) DO UPDATE SET mfa_required = TRUE;
    INSERT INTO auth.users (id, email) VALUES
        (v_agent, 'support-agent.sa-a@tapestrai.invalid'), (v_person, 'sa-person@example.test'), (v_admin, 'sa-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_agent, 'Support agent', TRUE), (v_person, 'A person', TRUE), (v_admin, 'An admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_admin;
    SELECT id INTO v_role FROM tenancy.roles WHERE role_code = 'SUPPORT_AGENT' AND client_id IS NULL;
    IF v_role IS NULL THEN RAISE EXCEPTION 'the Support Agent role is missing'; END IF;
    IF EXISTS (
        SELECT 1 FROM tenancy.role_permissions rp JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE rp.role_id = v_role AND p.permission_code NOT IN ('entity.read', 'support.manage')
    ) THEN RAISE EXCEPTION 'the Support Agent role holds more than reading records and support requests'; END IF;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_a, v_admin, TRUE), (v_a, v_person, TRUE), (v_b, v_person, TRUE);

    -- Setup refuses an account that is a person's or spans clients.
    v_failed := FALSE;
    BEGIN PERFORM public.support_agent_account_set(v_a, v_admin);
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a tenant admin was made a support agent account'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_agent_account_set(v_a, v_person);
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a member of two clients was made a support agent account'; END IF;
    PERFORM public.support_agent_account_set(v_a, v_agent);
    IF NOT EXISTS (
        SELECT 1 FROM tenancy.client_users cu JOIN tenancy.user_roles ur ON ur.client_id = cu.client_id AND ur.user_id = cu.user_id
        WHERE cu.client_id = v_a AND cu.user_id = v_agent AND cu.is_active AND ur.role_id = v_role
    ) THEN RAISE EXCEPTION 'setup did not add the account to the client with the Support Agent role'; END IF;
    IF NOT tenancy.is_service_account(v_agent) THEN RAISE EXCEPTION 'the agent is not counted as a service account'; END IF;
    IF tenancy.is_service_account(v_person) THEN RAISE EXCEPTION 'a person is counted as a service account'; END IF;
    v_json := public.support_agent_account_for(v_a);
    IF (v_json ->> 'userId')::UUID IS DISTINCT FROM v_agent THEN RAISE EXCEPTION 'account_for gave %', v_json; END IF;
    v_json := public.support_agent_account_for(v_b);
    IF NOT v_json ? 'problem' THEN RAISE EXCEPTION 'a client with no agent account gave %', v_json; END IF;
    RAISE NOTICE 'ok: one account per client, never a person''s';

    -- The client's second-factor rule does not apply to the account.
    v_json := tenancy.evaluate_sign_in(v_agent, 'support-agent.sa-a@tapestrai.invalid', 'magiclink', '{}'::JSONB);
    IF NOT (v_json ->> 'allowed')::BOOLEAN OR (v_json ->> 'mfa_required')::BOOLEAN THEN
        RAISE EXCEPTION 'the agent''s sign-in was refused or owes a second factor: %', v_json;
    END IF;
    v_json := tenancy.evaluate_sign_in(v_person, 'sa-person@example.test', 'password', '{}'::JSONB);
    IF NOT (v_json ->> 'mfa_required')::BOOLEAN THEN RAISE EXCEPTION 'a person in an MFA client no longer owes a second factor'; END IF;
    RAISE NOTICE 'ok: sign-in rules treat the account as a service account, and people as before';

    -- A session is started for the account's own sign-in only.
    INSERT INTO auth.sessions (id, user_id) VALUES (v_session, v_agent), (v_other_session, v_person);
    v_failed := FALSE;
    BEGIN PERFORM public.support_agent_session_start(v_a, v_other_session, 'REQ-1', 'db test');
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a session was started on a person''s sign-in'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_agent_session_start(v_a, v_session, '  ', 'db test');
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a session was started without a request'; END IF;

    -- Signed in as the account, before the platform started the session: refused.
    PERFORM set_config('request.jwt.claim.sub', v_agent::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_agent, 'role', 'authenticated', 'session_id', v_session)::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.request_guard();
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a request from a session the platform did not start was let through'; END IF;
    RAISE NOTICE 'ok: a session the platform did not start is refused';

    v_expires := public.support_agent_session_start(v_a, v_session, 'REQ-1', 'db test', 9999);
    IF v_expires > NOW() + INTERVAL '4 hours 1 minute' THEN RAISE EXCEPTION 'a session ran past four hours: %', v_expires; END IF;
    IF tenancy.session_client_id() IS DISTINCT FROM v_a THEN RAISE EXCEPTION 'the session is not pinned to the client'; END IF;
    IF NOT tenancy.client_session_ok(v_a) THEN RAISE EXCEPTION 'the agent cannot act in its client without a second factor'; END IF;
    IF tenancy.client_session_ok(v_b) THEN RAISE EXCEPTION 'the agent''s session works in another client'; END IF;
    IF NOT tenancy.has_permission(v_a, 'entity.read') THEN RAISE EXCEPTION 'the agent cannot read its client'; END IF;
    IF tenancy.has_permission(v_a, 'entity.write') THEN RAISE EXCEPTION 'the agent holds entity.write'; END IF;
    IF NOT tenancy.is_support_agent() THEN RAISE EXCEPTION 'is_support_agent is false for the agent'; END IF;

    -- With the session open, a request goes through, and nothing in it can write.
    v_written := TRUE;
    BEGIN
        PERFORM public.request_guard();
        IF current_setting('transaction_read_only') <> 'on' THEN RAISE EXCEPTION 'the agent''s request is not read-only'; END IF;
        BEGIN
            INSERT INTO tenancy.session_clients (session_id, user_id, client_id) VALUES (gen_random_uuid(), v_agent, v_a);
        EXCEPTION WHEN read_only_sql_transaction THEN v_written := FALSE; END;
        BEGIN
            PERFORM public.support_agent_account_set(v_a, v_agent);
            v_written := TRUE;
        EXCEPTION WHEN read_only_sql_transaction THEN NULL; END;
        -- Leave the block by an error, so read-only is undone with it.
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'sa-test-unwind';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'sa-test-unwind' THEN RAISE; END IF;
    END;
    IF v_written THEN RAISE EXCEPTION 'a write went through in the agent''s request'; END IF;
    IF current_setting('transaction_read_only') = 'on' THEN RAISE EXCEPTION 'test setup: read-only leaked out of the block'; END IF;
    RAISE NOTICE 'ok: an open session reads its client only, and cannot write, even through a SECURITY DEFINER function';

    -- Expired, or ended: refused.
    UPDATE tenancy.support_agent_sessions SET expires_at = NOW() - INTERVAL '1 minute' WHERE session_id = v_session;
    v_failed := FALSE;
    BEGIN PERFORM public.request_guard();
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an expired session was let through'; END IF;
    UPDATE tenancy.support_agent_sessions SET expires_at = NOW() + INTERVAL '1 hour' WHERE session_id = v_session;
    PERFORM public.support_agent_session_end(v_session);
    IF EXISTS (SELECT 1 FROM auth.sessions WHERE id = v_session) THEN RAISE EXCEPTION 'ending a session did not sign it out'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.request_guard();
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'an ended session was let through'; END IF;
    RAISE NOTICE 'ok: expired and ended sessions are refused';

    -- Storage, which the guard does not cover, refuses the account's writes.
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'RESTRICTIVE'
          AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
          AND coalesce(with_check, qual) LIKE '%is_support_agent%'
        GROUP BY schemaname HAVING count(DISTINCT cmd) = 3
    ) THEN RAISE EXCEPTION 'storage does not refuse every write by a support agent account'; END IF;
    RAISE NOTICE 'ok: storage refuses the account''s uploads, changes and deletes';

    -- Anyone else: the guard changes nothing.
    PERFORM set_config('request.jwt.claim.sub', v_person::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_person, 'role', 'authenticated')::TEXT, TRUE);
    PERFORM public.request_guard();
    IF current_setting('transaction_read_only') = 'on' THEN RAISE EXCEPTION 'a person''s request was made read-only'; END IF;
    IF tenancy.is_support_agent() THEN RAISE EXCEPTION 'is_support_agent is true for a person'; END IF;
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '', TRUE);
    PERFORM public.request_guard();
    IF current_setting('transaction_read_only') = 'on' THEN RAISE EXCEPTION 'a signed-out request was made read-only'; END IF;
    RAISE NOTICE 'ok: people and signed-out requests are unchanged';
END;
$$;
ROLLBACK;
