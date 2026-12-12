-- A signed-in session works in one client, or in none.
--
-- Before: a sign-in that had chosen no client (tenancy.session_clients) worked in
-- every client the person belongs to at once. The web app showed a "No client
-- chosen" notice with "Keep both"; Excel connected a person with one client
-- without recording a choice.
--
-- Now a session that carries a session id (every person's sign-in: the browser,
-- Excel, the MCP endpoint) acts in a client only once it has entered it
-- (tenancy.enter_client, or choose_session_client for Excel and MCP). Until then
-- tenancy.client_session_ok is false for every client, so current_client_ids is
-- empty, has_permission is false and row security returns nothing. The web app
-- sends the person to choose a client right after sign-in (apps/web/lib/client-gate.ts),
-- or enters their only one.
--
-- Unchanged:
--   * Sessions with no session id: the worker's job sessions (ops.act_as) and
--     server code. They are pinned to a client in other ways (app.job_client_id).
--   * A workflow service account: it belongs to one client and the worker opens
--     its sessions without a choice (packages/worker/src/workflow/tools.ts).
--   * A support agent account: its session is pinned when the platform starts it.
--
-- The rule moves into one place:
--   * tenancy.client_sign_in_ok(client): the client is active and the session
--     meets its second-factor rule. The first half of client_session_ok, as it was.
--   * tenancy.client_session_ok(client): that, and this session is in that client.
-- enter_client, session_client_choices and choose_session_client read
-- client_sign_in_ok, since before a choice no client passes client_session_ok.
--
-- tenancy.enter_last_client (20270130100000) is dropped: a person with several
-- clients now chooses at every sign-in, and one with a single client enters it
-- through the same gate.

CREATE OR REPLACE FUNCTION tenancy.client_sign_in_ok(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT EXISTS (SELECT 1 FROM tenancy.clients c WHERE c.id = p_client_id AND c.is_active)
       AND (
            NOT COALESCE(
                (SELECT r.mfa_required FROM tenancy.client_auth_requirements r WHERE r.client_id = p_client_id),
                FALSE
            )
            OR COALESCE(tenancy.session_has_mfa(), FALSE)
            OR EXISTS (
                SELECT 1 FROM ops.workflow_service_accounts w
                WHERE w.client_id = p_client_id AND w.user_id = auth.uid()
            )
            OR EXISTS (
                SELECT 1 FROM tenancy.support_agent_accounts a
                WHERE a.client_id = p_client_id AND a.user_id = auth.uid()
            )
       );
$$;
COMMENT ON FUNCTION tenancy.client_sign_in_ok(UUID) IS
    'TRUE when the client is active and this session meets its multi-factor rule (or is the client''s workflow service account or support agent). Whether the session may enter the client; client_session_ok adds that it has.';
REVOKE ALL ON FUNCTION tenancy.client_sign_in_ok(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.client_sign_in_ok(UUID) TO service_role;

CREATE OR REPLACE FUNCTION tenancy.client_session_ok(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.client_sign_in_ok(p_client_id)
       AND CASE
               -- A session that entered a client acts there and nowhere else.
               WHEN tenancy.session_client_id() IS NOT NULL THEN tenancy.session_client_id() = p_client_id
               -- Server code and job sessions carry no session id.
               WHEN tenancy.session_id() IS NULL THEN TRUE
               -- A workflow service account's sessions are opened by the worker, for its one client.
               ELSE EXISTS (
                   SELECT 1 FROM ops.workflow_service_accounts w
                   WHERE w.client_id = p_client_id AND w.user_id = auth.uid()
               )
           END;
$$;
COMMENT ON FUNCTION tenancy.client_session_ok(UUID) IS
    'TRUE when this session may act in the client: client_sign_in_ok, and the session entered that client. A person''s sign-in that entered no client acts in none. Sessions with no session id (server code, jobs) and a workflow service account''s are not narrowed. Read by current_client_ids and has_permission.';

-- The browser's switch: the new client's rule is checked with client_sign_in_ok.
CREATE OR REPLACE FUNCTION tenancy.enter_client(p_client_id UUID, p_via TEXT DEFAULT 'switch')
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_session UUID := tenancy.session_id();
BEGIN
    IF v_user IS NULL OR v_session IS NULL THEN
        RAISE EXCEPTION 'A client is entered by a signed-in person, for their own sign-in' USING ERRCODE = '42501';
    END IF;
    IF p_via NOT IN ('switch', 'sign_in') THEN
        RAISE EXCEPTION 'Unknown way of entering a client: %', p_via;
    END IF;
    IF tenancy.is_support_agent() THEN
        RAISE EXCEPTION 'This account works in one client only' USING ERRCODE = '42501';
    END IF;

    IF p_client_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM tenancy.client_users cu
        JOIN tenancy.clients c ON c.id = cu.client_id AND c.is_active
        WHERE cu.user_id = v_user
          AND cu.client_id = p_client_id
          AND cu.is_active
    ) OR NOT tenancy.profile_is_active() THEN
        RAISE EXCEPTION 'You do not have an account in this client. Ask its administrator to add you.' USING ERRCODE = '42501';
    END IF;

    IF NOT tenancy.client_sign_in_ok(p_client_id) THEN
        RAISE EXCEPTION 'This client requires a second factor. Sign out, then sign in again with your authenticator code.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO tenancy.session_clients (session_id, user_id, client_id)
    VALUES (v_session, v_user, p_client_id)
    ON CONFLICT (session_id) DO UPDATE SET client_id = EXCLUDED.client_id, user_id = EXCLUDED.user_id, chosen_at = NOW();
    INSERT INTO tenancy.client_entries (user_id, client_id, session_id, entered_via)
    VALUES (v_user, p_client_id, v_session, p_via);
    RETURN p_client_id;
END;
$$;

-- Excel and the MCP endpoint: offered before a choice, and only the chosen one after.
CREATE OR REPLACE FUNCTION tenancy.session_client_choices()
RETURNS TABLE (client_id UUID, client_code TEXT, client_name TEXT, is_chosen BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT c.id,
           c.client_code::TEXT,
           c.client_name::TEXT,
           COALESCE(c.id = tenancy.session_client_id(), FALSE)
    FROM tenancy.client_users cu
    JOIN tenancy.clients c ON c.id = cu.client_id
    WHERE cu.user_id = auth.uid()
      AND cu.is_active
      AND tenancy.profile_is_active()
      AND tenancy.client_sign_in_ok(cu.client_id)
      AND COALESCE(tenancy.session_client_id() = cu.client_id, TRUE)
    ORDER BY c.client_name, c.client_code;
$$;

CREATE OR REPLACE FUNCTION tenancy.choose_session_client(p_client_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_session UUID := tenancy.session_id();
    v_chosen UUID;
BEGIN
    IF v_user IS NULL OR v_session IS NULL THEN
        RAISE EXCEPTION 'A client is chosen by a signed-in person, for their own sign-in' USING ERRCODE = '42501';
    END IF;

    SELECT sc.client_id INTO v_chosen
    FROM tenancy.session_clients sc
    WHERE sc.session_id = v_session;
    IF FOUND THEN
        IF v_chosen = p_client_id THEN
            RETURN v_chosen;
        END IF;
        RAISE EXCEPTION 'This sign-in is already for another client. Sign in again to change it.' USING ERRCODE = '42501';
    END IF;

    IF p_client_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM tenancy.client_users cu
        WHERE cu.user_id = v_user
          AND cu.client_id = p_client_id
          AND cu.is_active
          AND tenancy.profile_is_active()
          AND tenancy.client_sign_in_ok(p_client_id)
    ) THEN
        RAISE EXCEPTION 'You do not have an account in this client' USING ERRCODE = '42501';
    END IF;

    INSERT INTO tenancy.session_clients (session_id, user_id, client_id)
    VALUES (v_session, v_user, p_client_id)
    ON CONFLICT (session_id) DO NOTHING;

    SELECT sc.client_id INTO v_chosen
    FROM tenancy.session_clients sc
    WHERE sc.session_id = v_session;
    IF v_chosen IS DISTINCT FROM p_client_id THEN
        RAISE EXCEPTION 'This sign-in is already for another client. Sign in again to change it.' USING ERRCODE = '42501';
    END IF;

    INSERT INTO tenancy.client_entries (user_id, client_id, session_id, entered_via)
    VALUES (v_user, v_chosen, v_session, 'excel');
    RETURN v_chosen;
END;
$$;

-- guard: contract PR 106 (enter_last_client was added and dropped in it; no released code calls it)
DROP FUNCTION IF EXISTS public.enter_last_client();
-- guard: contract PR 106 (enter_last_client was added and dropped in it; no released code calls it)
DROP FUNCTION IF EXISTS tenancy.enter_last_client();

NOTIFY pgrst, 'reload schema';
