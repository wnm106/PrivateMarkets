-- Enter a client only through your own account in it. Support mode is retired.
--
-- Before: platform staff (tenancy.is_tenant_admin) could open any client in
-- "support mode" (tenancy.start_impersonation). A support session scoped them to
-- that client and gave them every permission there (has_permission's support
-- branch), with no account in the client. PR 86 (20261229100000, applied on
-- hosted) let the Excel sign-in start the same kind of session for any client.
--
-- Now there is one way into a client, for staff and members alike: an active
-- membership of your own in it (tenancy.client_users), with the roles the client
-- gave you. Entering a client binds this sign-in to it, exactly as a sign-in that
-- chose a client (tenancy.session_clients, 20261123160000), so every read and
-- write follows client_session_ok, with your own roles and nothing more. The web
-- app treats every entry as a fresh sign-in into that client and opens its home.
--
--   * tenancy.start_impersonation refuses. Open support sessions are ended. No
--     other code writes tenancy.impersonation_sessions (no insert policy), so the
--     support branch in active_impersonation_client_id / has_permission can no
--     longer match a row. The table stays as the record of past sessions.
--   * tenancy.session_client_choices and tenancy.choose_session_client (Excel and
--     the remote MCP endpoint) offer and accept the caller's own clients only, as
--     before 20261229100000.
--   * tenancy.enter_client(client): the browser's switch. Member only; meets the
--     client's sign-in rule (second factor) or is refused; rebinds this sign-in.
--   * tenancy.enter_last_client(): once per sign-in, enter the client last
--     entered (if still a member), or the only one. Never anything else.
--   * tenancy.my_clients(): the caller's memberships, which one this sign-in is
--     in, and when each was last entered. Row security on client_users shows
--     only the client in force, so the switch reads this instead.
--   * tenancy.client_entries: every entry, for "last client" and the access log
--     (audited like client_users).

-- ---------------------------------------------------------------------------
-- 1. Support mode ends.

UPDATE tenancy.impersonation_sessions
SET ended_at = NOW()
WHERE ended_at IS NULL;

CREATE OR REPLACE FUNCTION tenancy.start_impersonation(p_client_id UUID, p_reason TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'Support mode has been retired. To work in a client you need your own account in it; ask its administrator to add you.'
        USING ERRCODE = '42501';
END;
$$;
COMMENT ON FUNCTION tenancy.start_impersonation(UUID, TEXT) IS
    'Retired (20270130100000). Always refuses: a client is entered only through the caller''s own membership (tenancy.enter_client).';

-- ---------------------------------------------------------------------------
-- 2. Every entry into a client.

CREATE TABLE IF NOT EXISTS tenancy.client_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    session_id UUID NOT NULL,
    entered_via TEXT NOT NULL CHECK (entered_via IN ('switch', 'sign_in', 'excel')),
    entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_client_entries_user ON tenancy.client_entries (user_id, entered_at DESC);
ALTER TABLE tenancy.client_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tenancy.client_entries FROM PUBLIC, anon, authenticated;
GRANT ALL ON tenancy.client_entries TO service_role;
COMMENT ON TABLE tenancy.client_entries IS
    'Each time a sign-in entered a client through the person''s own membership: switched to it, entered it at sign-in, or chose it for Excel. Written only by tenancy.enter_client, enter_last_client and choose_session_client.';

DROP TRIGGER IF EXISTS zz_audit_change ON tenancy.client_entries;
CREATE TRIGGER zz_audit_change AFTER INSERT OR UPDATE OR DELETE ON tenancy.client_entries
    FOR EACH ROW EXECUTE FUNCTION tenancy.audit_change();

-- ---------------------------------------------------------------------------
-- 3. Excel and the MCP endpoint: the caller's own clients only (as 20261123160000).

DROP FUNCTION IF EXISTS tenancy.session_client_choices();
CREATE FUNCTION tenancy.session_client_choices()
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
      AND tenancy.client_session_ok(cu.client_id)
    ORDER BY c.client_name, c.client_code;
$$;
COMMENT ON FUNCTION tenancy.session_client_choices() IS
    'The caller''s own clients that this sign-in may work in. After a choice it lists that client only, with is_chosen true. Staff get no other clients: a client is entered only through one''s own membership.';
REVOKE ALL ON FUNCTION tenancy.session_client_choices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.session_client_choices() TO authenticated, service_role;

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

    -- The same answer whether the client does not exist or the caller is not in it.
    IF p_client_id IS NULL OR NOT EXISTS (
        SELECT 1
        FROM tenancy.client_users cu
        WHERE cu.user_id = v_user
          AND cu.client_id = p_client_id
          AND cu.is_active
          AND tenancy.profile_is_active()
          AND tenancy.client_session_ok(p_client_id)
    ) THEN
        RAISE EXCEPTION 'You do not have an account in this client' USING ERRCODE = '42501';
    END IF;

    INSERT INTO tenancy.session_clients (session_id, user_id, client_id)
    VALUES (v_session, v_user, p_client_id)
    ON CONFLICT (session_id) DO NOTHING;

    -- Two requests at once: the first one's choice stands.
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
COMMENT ON FUNCTION tenancy.choose_session_client(UUID) IS
    'Sets the one client this sign-in works in (Excel, the MCP endpoint). The caller must be an active member whose session meets the client''s sign-in rule. A session that has chosen cannot choose another.';
REVOKE ALL ON FUNCTION tenancy.choose_session_client(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.choose_session_client(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The browser: enter a client, as a fresh sign-in into it.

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
    -- A support agent account is pinned to its one client by the platform.
    IF tenancy.is_support_agent() THEN
        RAISE EXCEPTION 'This account works in one client only' USING ERRCODE = '42501';
    END IF;

    -- Your own account in the client: the same answer whether the client does not
    -- exist, is switched off, or you have no account in it.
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

    -- Leave the client this sign-in is in, then check the new one's sign-in rule
    -- the one way it is checked everywhere (client_session_ok). A refusal rolls
    -- the leaving back, so the sign-in stays where it was.
    DELETE FROM tenancy.session_clients WHERE session_id = v_session;
    IF NOT tenancy.client_session_ok(p_client_id) THEN
        RAISE EXCEPTION 'This client requires a second factor. Sign out, then sign in again with your authenticator code.'
            USING ERRCODE = '42501';
    END IF;

    INSERT INTO tenancy.session_clients (session_id, user_id, client_id)
    VALUES (v_session, v_user, p_client_id);
    INSERT INTO tenancy.client_entries (user_id, client_id, session_id, entered_via)
    VALUES (v_user, p_client_id, v_session, p_via);
    RETURN p_client_id;
END;
$$;
COMMENT ON FUNCTION tenancy.enter_client(UUID, TEXT) IS
    'Binds this sign-in to one of the caller''s own clients, leaving the one it was in. Refused without an active membership in an active client, or when the session does not meet the client''s sign-in rule. Recorded in tenancy.client_entries.';
REVOKE ALL ON FUNCTION tenancy.enter_client(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.enter_client(UUID, TEXT) TO authenticated, service_role;

-- Once per sign-in: the client this person last entered, if they still have an
-- account there, otherwise their only client. Nothing when the sign-in already
-- chose, when there is no such client, or when its sign-in rule is not met.
CREATE OR REPLACE FUNCTION tenancy.enter_last_client()
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_target UUID;
BEGIN
    IF v_user IS NULL OR tenancy.session_id() IS NULL OR tenancy.is_support_agent() THEN
        RETURN NULL;
    END IF;
    IF tenancy.session_client_id() IS NOT NULL THEN
        RETURN NULL;
    END IF;

    WITH mine AS (
        SELECT cu.client_id
        FROM tenancy.client_users cu
        JOIN tenancy.clients c ON c.id = cu.client_id AND c.is_active
        WHERE cu.user_id = v_user AND cu.is_active
    )
    SELECT COALESCE(
        (SELECT e.client_id
         FROM tenancy.client_entries e
         WHERE e.user_id = v_user AND e.client_id IN (SELECT client_id FROM mine)
         ORDER BY e.entered_at DESC
         LIMIT 1),
        (SELECT min(client_id::TEXT)::UUID FROM mine HAVING count(*) = 1)
    ) INTO v_target;

    IF v_target IS NULL THEN
        RETURN NULL;
    END IF;
    BEGIN
        RETURN tenancy.enter_client(v_target, 'sign_in');
    EXCEPTION WHEN insufficient_privilege THEN
        RETURN NULL;
    END;
END;
$$;
COMMENT ON FUNCTION tenancy.enter_last_client() IS
    'At sign-in: enters the client the caller last entered (if still a member) or their only client, and returns it. NULL when the sign-in already chose, there is none, or its sign-in rule is not met.';
REVOKE ALL ON FUNCTION tenancy.enter_last_client() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.enter_last_client() TO authenticated, service_role;

-- The caller's own clients, for the switch.
CREATE OR REPLACE FUNCTION tenancy.my_clients()
RETURNS TABLE (client_id UUID, client_code TEXT, client_name TEXT, is_current BOOLEAN, last_entered_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT c.id,
           c.client_code::TEXT,
           c.client_name::TEXT,
           COALESCE(c.id = tenancy.session_client_id(), FALSE),
           (SELECT max(e.entered_at) FROM tenancy.client_entries e
            WHERE e.user_id = auth.uid() AND e.client_id = c.id)
    FROM tenancy.client_users cu
    JOIN tenancy.clients c ON c.id = cu.client_id AND c.is_active
    WHERE cu.user_id = auth.uid()
      AND cu.is_active
      AND tenancy.profile_is_active()
    ORDER BY c.client_name, c.client_code;
$$;
COMMENT ON FUNCTION tenancy.my_clients() IS
    'The active clients the caller has an account in, which one this sign-in is in (is_current), and when each was last entered.';
REVOKE ALL ON FUNCTION tenancy.my_clients() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.my_clients() TO authenticated, service_role;

-- User-JWT entry points in public, as for the old support mode RPCs
-- (20261023162000): they keep auth.uid() and the session id.
CREATE OR REPLACE FUNCTION public.enter_client(p_client_id UUID)
RETURNS UUID
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.enter_client(p_client_id, 'switch');
$$;
CREATE OR REPLACE FUNCTION public.enter_last_client()
RETURNS UUID
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = tenancy, pg_temp
AS $$
    SELECT tenancy.enter_last_client();
$$;
CREATE OR REPLACE FUNCTION public.my_clients()
RETURNS TABLE (client_id UUID, client_code TEXT, client_name TEXT, is_current BOOLEAN, last_entered_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = tenancy, pg_temp
AS $$
    SELECT * FROM tenancy.my_clients();
$$;
REVOKE ALL ON FUNCTION public.enter_client(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.enter_last_client() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.my_clients() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enter_client(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.enter_last_client() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_clients() TO authenticated, service_role;
COMMENT ON FUNCTION public.enter_client(UUID) IS 'User-JWT entry point for tenancy.enter_client (the client switch).';
COMMENT ON FUNCTION public.enter_last_client() IS 'User-JWT entry point for tenancy.enter_last_client (once per sign-in).';
COMMENT ON FUNCTION public.my_clients() IS 'User-JWT entry point for tenancy.my_clients.';

NOTIFY pgrst, 'reload schema';
