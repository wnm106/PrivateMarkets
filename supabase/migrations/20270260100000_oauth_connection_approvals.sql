-- A connection an outside assistant makes through the Supabase OAuth server
-- (a claude.ai connector) signs in as the person who approved it. The token it
-- gets belongs to a new session that records only that it came from the OAuth
-- server: no password, no authenticator code (aal1, amr
-- "oauth_provider/authorization_code"). Read on its own, a client's sign-in
-- rules can say nothing true about it: a person who must give a second factor
-- is always refused, and a client that allows only single sign-on cannot tell
-- how the person really signed in.
--
-- What did happen is that the person approved the connection on the app's
-- approval page (/oauth/consent) from a session of their own. That session
-- signed in by some method and maybe with a second factor. The approval page
-- records it here before it approves, and the connection's sign-in decision is
-- made on how that session signed in. A connection with no such record is
-- refused, so the person connects again.
--
-- The record is read from the approving session's own token (auth.jwt()) by
-- the database, never from what the page sends.

CREATE TABLE tenancy.oauth_connection_approvals (
    authorization_id TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    oauth_client_id UUID NOT NULL,
    approving_session_id UUID,
    aal TEXT NOT NULL,
    amr JSONB NOT NULL DEFAULT '[]'::JSONB,
    provider TEXT NOT NULL DEFAULT '',
    approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE tenancy.oauth_connection_approvals IS
    'How the person signed in when they approved an outside assistant''s connection on /oauth/consent. tenancy.current_sign_in_decision judges the connection''s session by it.';

CREATE INDEX idx_oauth_connection_approvals_user_client
    ON tenancy.oauth_connection_approvals (user_id, oauth_client_id, approved_at DESC);

ALTER TABLE tenancy.oauth_connection_approvals ENABLE ROW LEVEL SECURITY;
-- No policies: written and read only by the two functions below.
REVOKE ALL ON TABLE tenancy.oauth_connection_approvals FROM PUBLIC, anon, authenticated;

/**
 * Records how the caller's own session signed in, for an authorization request
 * of theirs that is still open. Called by the approval page just before it
 * approves. A session that is itself an OAuth connection cannot approve
 * another one.
 */
CREATE OR REPLACE FUNCTION tenancy.record_oauth_approval(p_authorization_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_claims JSONB := COALESCE(auth.jwt(), '{}'::JSONB);
    v_client UUID;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to approve a connection.' USING ERRCODE = '28000';
    END IF;

    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_claims->'amr', '[]'::JSONB)) elem
        WHERE elem->>'method' LIKE 'oauth_provider/%'
    ) THEN
        RAISE EXCEPTION 'A connected app cannot approve another connection.' USING ERRCODE = '42501';
    END IF;

    SELECT a.client_id INTO v_client
    FROM auth.oauth_authorizations a
    WHERE a.authorization_id = p_authorization_id
      AND a.user_id = auth.uid()
      AND a.expires_at > NOW();

    IF v_client IS NULL THEN
        RAISE EXCEPTION 'This connection request is not valid or has expired.' USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO tenancy.oauth_connection_approvals
        (authorization_id, user_id, oauth_client_id, approving_session_id, aal, amr, provider, approved_at)
    VALUES (
        p_authorization_id,
        auth.uid(),
        v_client,
        NULLIF(v_claims->>'session_id', '')::UUID,
        COALESCE(v_claims->>'aal', 'aal1'),
        COALESCE(v_claims->'amr', '[]'::JSONB),
        COALESCE(v_claims->'app_metadata'->>'provider', ''),
        NOW()
    )
    ON CONFLICT (authorization_id) DO UPDATE SET
        approving_session_id = EXCLUDED.approving_session_id,
        aal = EXCLUDED.aal,
        amr = EXCLUDED.amr,
        provider = EXCLUDED.provider,
        approved_at = EXCLUDED.approved_at
    WHERE tenancy.oauth_connection_approvals.user_id = auth.uid();
END;
$function$;

REVOKE ALL ON FUNCTION tenancy.record_oauth_approval(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenancy.record_oauth_approval(TEXT) TO authenticated;

/**
 * The sign-in decision for the caller's session. An OAuth connection is judged
 * on how the person signed in when they approved it (above); everything else
 * goes to tenancy.evaluate_sign_in unchanged.
 */
CREATE OR REPLACE FUNCTION tenancy.current_sign_in_decision()
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_claims JSONB := COALESCE(auth.jwt(), '{}'::JSONB);
    v_session auth.sessions%ROWTYPE;
    v_approval tenancy.oauth_connection_approvals%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN jsonb_build_object('allowed', FALSE, 'reason', 'Not signed in', 'mfa_required', FALSE, 'mfa_satisfied', FALSE, 'matched', FALSE);
    END IF;

    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(v_claims->'amr', '[]'::JSONB)) elem
        WHERE elem->>'method' LIKE 'oauth_provider/%'
    ) THEN
        SELECT s.* INTO v_session
        FROM auth.sessions s
        WHERE s.id = NULLIF(v_claims->>'session_id', '')::UUID
          AND s.user_id = auth.uid();

        -- The approval that opened this session: the person's latest for this app,
        -- recorded before the session began, within the ten minutes an
        -- authorization code lives (plus room for clock skew).
        IF v_session.oauth_client_id IS NOT NULL THEN
            SELECT a.* INTO v_approval
            FROM tenancy.oauth_connection_approvals a
            WHERE a.user_id = auth.uid()
              AND a.oauth_client_id = v_session.oauth_client_id
              AND a.approved_at <= v_session.created_at + INTERVAL '1 minute'
              AND a.approved_at >= v_session.created_at - INTERVAL '15 minutes'
            ORDER BY a.approved_at DESC
            LIMIT 1;
        END IF;

        IF v_approval.authorization_id IS NULL THEN
            RETURN jsonb_build_object(
                'allowed', FALSE,
                'reason', 'This connection was approved before tapestr.ai recorded how you signed in. Remove the connector and connect again.',
                'mfa_required', FALSE,
                'mfa_satisfied', FALSE,
                'matched', FALSE
            );
        END IF;

        v_claims := v_claims
            || jsonb_build_object('aal', v_approval.aal, 'amr', v_approval.amr)
            || jsonb_build_object('app_metadata',
                   COALESCE(v_claims->'app_metadata', '{}'::JSONB) || jsonb_build_object('provider', v_approval.provider));
    END IF;

    RETURN tenancy.evaluate_sign_in(auth.uid(), COALESCE(v_claims->>'email', ''), '', v_claims);
END;
$function$;

GRANT EXECUTE ON FUNCTION tenancy.current_sign_in_decision() TO authenticated;
