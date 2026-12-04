-- Support agent accounts: read-only access to one client, for an automated
-- support agent working a client's request. See docs/SUPPORT_AGENT.md.
--
-- Support mode cannot be used for this: a tenant admin in support mode holds
-- every permission in the client (tenancy.has_permission). An agent instead
-- signs in as the client's support agent account, which
--   - belongs to that one client and holds the Support Agent role (entity.read),
--   - is not a person, so a client's second-factor rule does not apply to it,
--     as for a workflow service account (tenancy.is_service_account),
--   - has no password: a session is started for it by server code with the
--     service key, pinned to the client and to one support request, with an
--     expiry (public.support_agent_session_start), and
--   - can only read. public.request_guard runs before every API request
--     (pgrst.db_pre_request) and makes each request from the account a
--     read-only transaction, so Postgres refuses any write, including one
--     inside a SECURITY DEFINER function. It also refuses the request when
--     the session was not started by the platform, has ended or has expired.
--
-- Storage does not pass through the hook, so restrictive policies on
-- storage.objects refuse the account's uploads, changes and deletes.

-- 1. The role.
INSERT INTO tenancy.roles (client_id, role_code, role_name, description, is_system_role) VALUES
    (NULL, 'SUPPORT_AGENT', 'Support Agent', 'For a client''s support agent account: read records only. Every request it makes is read-only.', TRUE)
ON CONFLICT (role_code) WHERE client_id IS NULL DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM tenancy.roles r
JOIN tenancy.permissions p ON p.permission_code IN ('entity.read')
WHERE r.role_code = 'SUPPORT_AGENT' AND r.client_id IS NULL
ON CONFLICT DO NOTHING;

-- 2. The accounts, one per client.
CREATE TABLE IF NOT EXISTS tenancy.support_agent_accounts (
    client_id UUID PRIMARY KEY REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE tenancy.support_agent_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tenancy.support_agent_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON tenancy.support_agent_accounts TO service_role;
COMMENT ON TABLE tenancy.support_agent_accounts IS
    'The read-only account an automated support agent signs in as for each client. One per client, and an account serves one client only. Written only by public.support_agent_account_set.';

-- 3. Its sessions: who started each, for which request, and until when.
CREATE TABLE IF NOT EXISTS tenancy.support_agent_sessions (
    session_id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    request_ref TEXT NOT NULL,
    started_by TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_support_agent_sessions_client ON tenancy.support_agent_sessions (client_id, started_at DESC);
ALTER TABLE tenancy.support_agent_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tenancy.support_agent_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON tenancy.support_agent_sessions TO service_role;
COMMENT ON TABLE tenancy.support_agent_sessions IS
    'Each sign-in of a support agent account: the client and support request it is for, what started it, and when it expires or ended. A request from the account is refused unless its session is here, open and unexpired.';

-- 4. Accounts that are not people: workflow service accounts and support agents.
CREATE OR REPLACE FUNCTION tenancy.is_service_account(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT EXISTS (SELECT 1 FROM ops.workflow_service_accounts w WHERE w.user_id = p_user_id)
        OR EXISTS (SELECT 1 FROM tenancy.support_agent_accounts a WHERE a.user_id = p_user_id);
$$;
REVOKE ALL ON FUNCTION tenancy.is_service_account(UUID) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION tenancy.is_service_account(UUID) IS
    'True for an account that is not a person (a workflow service account or a support agent account). A client''s second-factor rule does not apply to it.';

-- Whether the caller is a support agent account. For the app and the MCP endpoint.
CREATE OR REPLACE FUNCTION tenancy.is_support_agent()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT EXISTS (SELECT 1 FROM tenancy.support_agent_accounts a WHERE a.user_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION tenancy.is_support_agent() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.is_support_agent() TO authenticated, service_role;

-- 5. Sign-in rules: as 20261120100000, with the service-account test shared.
CREATE OR REPLACE FUNCTION tenancy.evaluate_sign_in(
    p_user_id UUID,
    p_email TEXT,
    p_authentication_method TEXT,
    p_claims JSONB
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_domain TEXT;
    v_client_id UUID;
    v_password BOOLEAN := TRUE;
    v_mfa_required BOOLEAN := FALSE;
    v_member_mfa BOOLEAN := FALSE;
    v_method TEXT := replace(COALESCE(p_authentication_method, ''), '"', '');
    v_provider TEXT := COALESCE(p_claims->'app_metadata'->>'provider', '');
    v_protocol TEXT;
    v_sso_id TEXT;
    v_aal TEXT := COALESCE(p_claims->>'aal', 'aal1');
    v_mfa_satisfied BOOLEAN;
    v_tenant_admin BOOLEAN := FALSE;
    v_profile_active BOOLEAN := TRUE;
    v_service_account BOOLEAN := FALSE;
    v_allowed BOOLEAN := TRUE;
    v_reason TEXT := NULL;
BEGIN
    IF p_user_id IS NOT NULL THEN
        SELECT COALESCE(is_tenant_admin, FALSE), COALESCE(is_active, TRUE)
        INTO v_tenant_admin, v_profile_active
        FROM tenancy.profiles WHERE id = p_user_id;
        v_tenant_admin := COALESCE(v_tenant_admin, FALSE);
        v_profile_active := COALESCE(v_profile_active, TRUE);

        v_service_account := tenancy.is_service_account(p_user_id);

        -- A member of a client that requires a second factor needs one, whatever
        -- their email domain. A service account (workflow or support agent) is not a person.
        v_member_mfa := NOT v_service_account AND EXISTS (
            SELECT 1
            FROM tenancy.client_users cu
            JOIN tenancy.client_auth_requirements r ON r.client_id = cu.client_id
            WHERE cu.user_id = p_user_id AND cu.is_active AND r.mfa_required
        );
    END IF;

    v_mfa_satisfied := v_aal IN ('aal2', 'aal3')
        OR v_method = 'totp'
        OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(p_claims->'amr', '[]'::JSONB)) elem
            WHERE elem->>'method' = 'totp'
        );

    IF NOT v_profile_active THEN
        RETURN jsonb_build_object(
            'allowed', FALSE,
            'reason', 'This account has been deactivated. Contact your administrator.',
            'mfa_required', FALSE,
            'mfa_satisfied', TRUE,
            'matched', FALSE
        );
    END IF;

    -- Platform staff can reach every client, so they always need a second factor.
    IF v_tenant_admin THEN
        RETURN jsonb_build_object(
            'allowed', TRUE,
            'reason', NULL,
            'mfa_required', TRUE,
            'mfa_satisfied', v_mfa_satisfied,
            'matched', FALSE
        );
    END IF;

    v_domain := lower(split_part(COALESCE(p_email, ''), '@', 2));
    IF v_domain = '' THEN
        RETURN jsonb_build_object(
            'allowed', TRUE,
            'reason', NULL,
            'mfa_required', v_member_mfa,
            'mfa_satisfied', (NOT v_member_mfa) OR v_mfa_satisfied,
            'matched', FALSE
        );
    END IF;

    SELECT client_id, password_enabled, mfa_required
    INTO v_client_id, v_password, v_mfa_required
    FROM tenancy.client_auth_requirements
    WHERE v_domain = ANY (email_domains)
    LIMIT 1;

    IF v_client_id IS NULL THEN
        SELECT p.client_id, COALESCE(r.password_enabled, TRUE), COALESCE(r.mfa_required, FALSE)
        INTO v_client_id, v_password, v_mfa_required
        FROM tenancy.client_identity_providers p
        LEFT JOIN tenancy.client_auth_requirements r ON r.client_id = p.client_id
        WHERE p.email_domain = v_domain AND p.is_enabled
        LIMIT 1;
    END IF;

    IF v_client_id IS NULL THEN
        RETURN jsonb_build_object(
            'allowed', TRUE,
            'reason', NULL,
            'mfa_required', v_member_mfa,
            'mfa_satisfied', (NOT v_member_mfa) OR v_mfa_satisfied,
            'matched', FALSE
        );
    END IF;

    v_mfa_required := (COALESCE(v_mfa_required, FALSE) AND NOT v_service_account) OR v_member_mfa;

    SELECT elem->>'provider' INTO v_sso_id
    FROM jsonb_array_elements(COALESCE(p_claims->'amr', '[]'::JSONB)) elem
    WHERE elem->>'method' = 'sso/saml' AND COALESCE(elem->>'provider', '') <> ''
    LIMIT 1;
    IF v_provider LIKE 'sso:%' THEN
        v_sso_id := COALESCE(NULLIF(v_sso_id, ''), split_part(v_provider, ':', 2));
    END IF;

    IF v_provider LIKE 'sso:%' OR v_method = 'sso/saml' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_claims->'amr', '[]'::JSONB)) elem
        WHERE elem->>'method' = 'sso/saml'
    ) THEN
        v_protocol := 'SAML';
    ELSIF v_provider = 'azure' THEN
        v_protocol := 'AZURE';
    ELSIF v_provider LIKE 'custom:%' THEN
        v_protocol := 'OIDC';
    ELSIF v_provider = 'email'
        OR v_method IN ('password', 'recovery', 'invite', 'magiclink', 'otp', 'email/signup', 'email_change')
        OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(p_claims->'amr', '[]'::JSONB)) elem
            WHERE elem->>'method' IN ('password', 'magiclink', 'otp', 'recovery', 'invite')
        ) THEN
        v_protocol := 'PASSWORD';
    ELSIF v_method IN ('oauth', 'oauth_provider/authorization_code') OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_claims->'amr', '[]'::JSONB)) elem
        WHERE elem->>'method' = 'oauth'
    ) THEN
        v_protocol := 'OAUTH';
    ELSE
        v_protocol := NULL;
    END IF;

    IF v_protocol = 'PASSWORD' AND NOT v_password THEN
        v_allowed := FALSE;
        v_reason := 'This organization requires single sign-on. Use your company identity provider.';
    ELSIF v_protocol = 'SAML' AND NOT EXISTS (
        SELECT 1 FROM tenancy.client_identity_providers
        WHERE client_id = v_client_id AND provider = 'SAML' AND is_enabled AND registration_status = 'active'
          AND (v_sso_id IS NULL OR sso_provider_id IS NULL OR sso_provider_id::TEXT = v_sso_id)
    ) THEN
        v_allowed := FALSE;
        v_reason := 'This SAML identity provider is not allowed for this organization.';
    ELSIF v_protocol = 'AZURE' AND NOT EXISTS (
        SELECT 1 FROM tenancy.client_identity_providers
        WHERE client_id = v_client_id AND provider = 'AZURE' AND is_enabled
    ) THEN
        v_allowed := FALSE;
        v_reason := 'Microsoft Entra ID is not allowed for this organization.';
    ELSIF v_protocol = 'OIDC' AND NOT EXISTS (
        SELECT 1 FROM tenancy.client_identity_providers
        WHERE client_id = v_client_id AND provider = 'OIDC' AND is_enabled AND registration_status = 'active'
          AND (v_provider = '' OR oidc_identifier IS NULL OR oidc_identifier = v_provider)
    ) THEN
        v_allowed := FALSE;
        v_reason := 'This OpenID Connect provider is not allowed for this organization.';
    ELSIF v_protocol = 'OAUTH' AND NOT EXISTS (
        SELECT 1 FROM tenancy.client_identity_providers
        WHERE client_id = v_client_id AND provider IN ('AZURE', 'OIDC') AND is_enabled
    ) THEN
        v_allowed := FALSE;
        v_reason := 'This sign-in method is not allowed for this organization.';
    END IF;

    RETURN jsonb_build_object(
        'allowed', v_allowed,
        'reason', v_reason,
        'mfa_required', v_mfa_required,
        'mfa_satisfied', (NOT v_mfa_required) OR v_mfa_satisfied,
        'matched', TRUE
    );
END;
$$;

-- As 20261123160000, with a support agent account exempt from the client's
-- second-factor rule like a workflow service account. The session pin still applies.
CREATE OR REPLACE FUNCTION tenancy.client_session_ok(p_client_id UUID)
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
       )
       AND COALESCE(tenancy.session_client_id() = p_client_id, TRUE);
$$;

-- 6. Read-only, for every API request from a support agent account.
-- In public because PostgREST calls it for anonymous requests too, and anon
-- cannot reach the tenancy schema. Calling it directly changes nothing for
-- anyone but a support agent, for whom it is what happens anyway.
CREATE OR REPLACE FUNCTION public.request_guard()
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
BEGIN
    IF v_user IS NULL THEN
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM tenancy.support_agent_accounts a WHERE a.user_id = v_user) THEN
        RETURN;
    END IF;
    -- Before anything else: from here on Postgres refuses every write in this request.
    PERFORM set_config('transaction_read_only', 'on', TRUE);
    IF NOT EXISTS (
        SELECT 1
        FROM tenancy.support_agent_sessions s
        WHERE s.session_id = tenancy.session_id()
          AND s.user_id = v_user
          AND s.ended_at IS NULL
          AND s.expires_at > NOW()
    ) THEN
        RAISE EXCEPTION 'This support agent session was not started by the platform, or it has ended.' USING ERRCODE = '42501';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.request_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_guard() TO anon, authenticated, service_role;
COMMENT ON FUNCTION public.request_guard() IS
    'Runs before every API request (pgrst.db_pre_request). Makes a support agent account''s request read-only, and refuses it unless its session is open. Does nothing for anyone else.';

ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.request_guard';

-- Storage does not pass through the request guard, and some of its policies let
-- any member of a client write (report files). These refuse every storage write
-- by a support agent account, whatever the other policies allow.
DROP POLICY IF EXISTS "Support agents do not upload" ON storage.objects;
CREATE POLICY "Support agents do not upload" ON storage.objects
    AS RESTRICTIVE FOR INSERT TO authenticated
    WITH CHECK (NOT tenancy.is_support_agent());
DROP POLICY IF EXISTS "Support agents do not change files" ON storage.objects;
CREATE POLICY "Support agents do not change files" ON storage.objects
    AS RESTRICTIVE FOR UPDATE TO authenticated
    USING (NOT tenancy.is_support_agent());
DROP POLICY IF EXISTS "Support agents do not delete files" ON storage.objects;
CREATE POLICY "Support agents do not delete files" ON storage.objects
    AS RESTRICTIVE FOR DELETE TO authenticated
    USING (NOT tenancy.is_support_agent());

-- 7. Setup and sessions, for server code with the service key.

-- Makes a user the client's support agent account: adds it to the client with
-- the Support Agent role, and names it. The account must not be a person's:
-- no tenant admin, no workflow service account, a member of this client only,
-- holding the Support Agent role and nothing else.
CREATE OR REPLACE FUNCTION public.support_agent_account_set(p_client_id UUID, p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_role UUID;
BEGIN
    SELECT id INTO v_role FROM tenancy.roles WHERE role_code = 'SUPPORT_AGENT' AND client_id IS NULL;
    IF EXISTS (SELECT 1 FROM tenancy.profiles WHERE id = p_user_id AND is_tenant_admin) THEN
        RAISE EXCEPTION 'A tenant admin cannot be a support agent account.';
    END IF;
    IF EXISTS (SELECT 1 FROM ops.workflow_service_accounts WHERE user_id = p_user_id) THEN
        RAISE EXCEPTION 'A workflow service account cannot also be a support agent account.';
    END IF;
    IF EXISTS (SELECT 1 FROM tenancy.client_users WHERE user_id = p_user_id AND client_id <> p_client_id) THEN
        RAISE EXCEPTION 'A support agent account belongs to one client only.';
    END IF;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active)
    VALUES (p_client_id, p_user_id, TRUE)
    ON CONFLICT (client_id, user_id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    VALUES (p_client_id, p_user_id, v_role)
    ON CONFLICT (client_id, user_id, role_id) DO NOTHING;
    IF EXISTS (
        SELECT 1 FROM tenancy.user_roles ur JOIN tenancy.roles r ON r.id = ur.role_id
        WHERE ur.user_id = p_user_id AND r.role_code <> 'SUPPORT_AGENT'
    ) THEN
        RAISE EXCEPTION 'A support agent account holds the Support Agent role only.';
    END IF;
    INSERT INTO tenancy.support_agent_accounts (client_id, user_id)
    VALUES (p_client_id, p_user_id)
    ON CONFLICT (client_id) DO UPDATE SET user_id = EXCLUDED.user_id, created_at = NOW();
END;
$$;

-- The account for a client: {"userId": ...}, or {"problem": ...}.
CREATE OR REPLACE FUNCTION public.support_agent_account_for(p_client_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID;
BEGIN
    SELECT a.user_id INTO v_user FROM tenancy.support_agent_accounts a WHERE a.client_id = p_client_id;
    IF v_user IS NULL THEN
        RETURN jsonb_build_object('problem', 'This client has no support agent account. See docs/SUPPORT_AGENT.md.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = p_client_id AND is_active) THEN
        RETURN jsonb_build_object('problem', 'This client is not active.');
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM tenancy.client_users cu JOIN tenancy.profiles p ON p.id = cu.user_id
        WHERE cu.user_id = v_user AND cu.client_id = p_client_id AND cu.is_active AND p.is_active
    ) THEN
        RETURN jsonb_build_object('problem', 'The support agent account is no longer an active member of this client.');
    END IF;
    RETURN jsonb_build_object('userId', v_user);
END;
$$;

-- Records a sign-in of the account as a support agent session: pins it to the
-- client (tenancy.session_clients, read by client_session_ok) and sets when it
-- ends. At most four hours.
CREATE OR REPLACE FUNCTION public.support_agent_session_start(
    p_client_id UUID,
    p_session_id UUID,
    p_request_ref TEXT,
    p_started_by TEXT,
    p_minutes INTEGER DEFAULT 60
) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_account JSONB := public.support_agent_account_for(p_client_id);
    v_user UUID;
    v_expires TIMESTAMPTZ;
BEGIN
    IF v_account ? 'problem' THEN
        RAISE EXCEPTION '%', v_account ->> 'problem';
    END IF;
    v_user := (v_account ->> 'userId')::UUID;
    IF NULLIF(btrim(p_request_ref), '') IS NULL OR NULLIF(btrim(p_started_by), '') IS NULL THEN
        RAISE EXCEPTION 'A support agent session names the request it is for and what started it.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = p_session_id AND s.user_id = v_user) THEN
        RAISE EXCEPTION 'That sign-in is not the support agent account''s.';
    END IF;
    v_expires := NOW() + make_interval(mins => LEAST(GREATEST(COALESCE(p_minutes, 60), 1), 240));

    INSERT INTO tenancy.session_clients (session_id, user_id, client_id)
    VALUES (p_session_id, v_user, p_client_id)
    ON CONFLICT (session_id) DO NOTHING;
    IF NOT EXISTS (SELECT 1 FROM tenancy.session_clients WHERE session_id = p_session_id AND client_id = p_client_id) THEN
        RAISE EXCEPTION 'That sign-in is already for another client.';
    END IF;

    INSERT INTO tenancy.support_agent_sessions (session_id, user_id, client_id, request_ref, started_by, expires_at)
    VALUES (p_session_id, v_user, p_client_id, btrim(p_request_ref), btrim(p_started_by), v_expires);
    RETURN v_expires;
END;
$$;

-- Ends a session now, and signs it out.
CREATE OR REPLACE FUNCTION public.support_agent_session_end(p_session_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    UPDATE tenancy.support_agent_sessions SET ended_at = NOW()
    WHERE session_id = p_session_id AND ended_at IS NULL;
    DELETE FROM auth.sessions s
    WHERE s.id = p_session_id
      AND EXISTS (SELECT 1 FROM tenancy.support_agent_accounts a WHERE a.user_id = s.user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.support_agent_account_set(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_agent_account_for(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_agent_session_start(UUID, UUID, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_agent_session_end(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_agent_account_set(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.support_agent_account_for(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.support_agent_session_start(UUID, UUID, TEXT, TEXT, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.support_agent_session_end(UUID) TO service_role;

NOTIFY pgrst, 'reload config';
NOTIFY pgrst, 'reload schema';
