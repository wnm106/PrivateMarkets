-- Connection capabilities (tenancy.my_capabilities). Run by
-- scripts/db-tests/connection-capabilities.ts. Everything is rolled back;
-- any failed check raises. See docs/API.md, "Remote MCP endpoint", and
-- supabase/migrations/20270708100000_my_capabilities.sql.
BEGIN;
-- @setup
CREATE OR REPLACE FUNCTION pg_temp.act_as(p_user UUID) RETURNS VOID LANGUAGE plpgsql AS $f$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', p_user::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    PERFORM set_config('tenancy.identity', '', TRUE);
END;
$f$;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user UUID := gen_random_uuid();
    v_viewer UUID;
    v_admin UUID;
    v_n INT;
    v_allowed BOOLEAN;
    v_label TEXT;
    v_count INT;
BEGIN
    SELECT id INTO v_viewer FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'VIEWER';
    SELECT id INTO v_admin FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'CLIENT_ADMIN';
    IF v_viewer IS NULL OR v_admin IS NULL THEN RAISE EXCEPTION 'shared roles are missing'; END IF;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES
        (v_a, 'CC_A', 'Capability client A'), (v_b, 'CC_B', 'Capability client B');
    INSERT INTO auth.users (id, email) VALUES (v_user, 'connection-capabilities@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user, 'Capability user', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE, display_name = EXCLUDED.display_name;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_a, v_user, TRUE), (v_b, v_user, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES
        (v_a, v_user, v_viewer), (v_b, v_user, v_admin);

    PERFORM pg_temp.act_as(v_user);

    -- One row per right in the catalogue for the named client, with the reader's rights marked.
    SELECT count(*) INTO v_n FROM tenancy.my_capabilities(v_a);
    IF v_n <> (SELECT count(*) FROM tenancy.permissions) THEN
        RAISE EXCEPTION 'my_capabilities returned % rows, expected one per permission (%)', v_n, (SELECT count(*) FROM tenancy.permissions);
    END IF;
    SELECT allowed INTO v_allowed FROM tenancy.my_capabilities(v_a) WHERE permission_code = 'entity.read';
    IF v_allowed IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Viewer lacks entity.read in A'; END IF;
    SELECT allowed INTO v_allowed FROM tenancy.my_capabilities(v_a) WHERE permission_code = 'entity.write';
    IF v_allowed IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'Viewer holds entity.write in A'; END IF;
    SELECT label INTO v_label FROM tenancy.my_capabilities(v_a) WHERE permission_code = 'entity.write';
    IF v_label IS NULL THEN RAISE EXCEPTION 'my_capabilities returned no label for a right'; END IF;

    -- The same right can be held in another client; the named client's answer is not leaked into it.
    SELECT allowed INTO v_allowed FROM tenancy.my_capabilities(v_b) WHERE permission_code = 'entity.write';
    IF v_allowed IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Client Administrator lacks entity.write in B'; END IF;
    SELECT allowed INTO v_allowed FROM tenancy.my_capabilities(v_b) WHERE permission_code = 'kyc.sar';
    IF v_allowed IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'Client Administrator holds kyc.sar in B'; END IF;

    -- Without a named client the answer covers every client this session may act in.
    SELECT count(DISTINCT client_id) INTO v_count FROM tenancy.my_capabilities(NULL);
    IF v_count <> 2 THEN RAISE EXCEPTION 'my_capabilities(NULL) should name two clients, got %', v_count; END IF;

    -- A client the session may not act in answers nothing, never another client's rights.
    SELECT count(*) INTO v_n FROM tenancy.my_capabilities(gen_random_uuid());
    IF v_n <> 0 THEN RAISE EXCEPTION 'my_capabilities answered for a client the session cannot act in'; END IF;

    -- Only signed-in users may call it; anonymous callers may not.
    IF has_function_privilege('anon', 'tenancy.my_capabilities(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'anon can call my_capabilities';
    END IF;
    IF NOT has_function_privilege('authenticated', 'tenancy.my_capabilities(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'authenticated cannot call my_capabilities';
    END IF;
END $$;
ROLLBACK;
