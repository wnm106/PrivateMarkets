-- Support mode from Excel: platform staff choose any active client for one
-- sign-in, for a limited time.
--
-- Support mode on the web is one row in tenancy.impersonation_sessions for the
-- staff member, and it scopes every one of their sign-ins. A sign-in that chose
-- a client (tenancy.session_clients, used by Excel and the remote MCP endpoint)
-- now has its own support session instead:
--
--   * impersonation_sessions.session_id: NULL for the web's support mode, the
--     sign-in's session id for a support session started by choosing a client.
--   * tenancy.active_impersonation_session_id(): the support session in force for
--     this request. A sign-in that chose a client is in support mode only through
--     its own row, so the web's support mode no longer reaches Excel, and Excel's
--     never reaches the web. active_impersonation_client_id reads it, so every
--     check that already honours support mode honours this one.
--   * session_client_choices: staff (tenancy.is_tenant_admin, which needs a second
--     factor) are also offered every other active client, marked is_support.
--   * choose_session_client: staff choosing a client they are not a member of
--     start an 8-hour support session bound to the sign-in. It is audited like
--     any other (audit trigger on impersonation_sessions).
--   * start_impersonation / stop_impersonation touch the web's rows only.

ALTER TABLE tenancy.impersonation_sessions ADD COLUMN IF NOT EXISTS session_id UUID;
COMMENT ON COLUMN tenancy.impersonation_sessions.session_id IS
    'NULL for support mode on the web, which scopes every sign-in of the staff member. Otherwise the one sign-in (auth session id) this support session belongs to, started by choosing a client for it.';

-- One web support session per staff member, and one per sign-in.
DROP INDEX IF EXISTS tenancy.idx_impersonation_active_per_admin;
CREATE UNIQUE INDEX idx_impersonation_active_per_admin
    ON tenancy.impersonation_sessions (admin_user_id)
    WHERE ended_at IS NULL AND session_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_impersonation_active_per_session
    ON tenancy.impersonation_sessions (session_id)
    WHERE ended_at IS NULL AND session_id IS NOT NULL;
-- The lookup every row-security check makes: the caller's open support sessions.
CREATE INDEX IF NOT EXISTS idx_impersonation_open_by_admin
    ON tenancy.impersonation_sessions (admin_user_id)
    WHERE ended_at IS NULL;

-- The support session in force for this request.
CREATE OR REPLACE FUNCTION tenancy.active_impersonation_session_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT s.id
    FROM tenancy.impersonation_sessions s
    WHERE s.admin_user_id = auth.uid()
      AND s.ended_at IS NULL
      AND s.expires_at > NOW()
      AND tenancy.is_tenant_admin()
      AND (tenancy.job_client_id() IS NULL OR s.client_id = tenancy.job_client_id())
      AND CASE
              WHEN s.session_id IS NULL THEN tenancy.session_client_id() IS NULL
              ELSE s.session_id = tenancy.session_id()
          END
    ORDER BY s.started_at DESC
    LIMIT 1;
$$;
COMMENT ON FUNCTION tenancy.active_impersonation_session_id() IS
    'The support session in force for this request: this sign-in''s own, or, for a sign-in that chose no client, the staff member''s support mode on the web. NULL when none.';
REVOKE ALL ON FUNCTION tenancy.active_impersonation_session_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.active_impersonation_session_id() TO service_role;

CREATE OR REPLACE FUNCTION tenancy.active_impersonation_client_id()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT s.client_id
    FROM tenancy.impersonation_sessions s
    WHERE s.id = tenancy.active_impersonation_session_id();
$$;

CREATE OR REPLACE FUNCTION tenancy.start_impersonation(p_client_id UUID, p_reason TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_id UUID;
BEGIN
    IF NOT tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'Only tenant admins may impersonate a client' USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = p_client_id AND is_active) THEN
        RAISE EXCEPTION 'Unknown or inactive client: %', p_client_id;
    END IF;

    UPDATE tenancy.impersonation_sessions
    SET ended_at = NOW()
    WHERE admin_user_id = auth.uid() AND ended_at IS NULL AND session_id IS NULL;

    INSERT INTO tenancy.impersonation_sessions (admin_user_id, client_id, reason, expires_at)
    VALUES (auth.uid(), p_client_id, p_reason, NOW() + INTERVAL '8 hours')
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION tenancy.stop_impersonation()
RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    UPDATE tenancy.impersonation_sessions
    SET ended_at = NOW()
    WHERE admin_user_id = auth.uid() AND ended_at IS NULL AND session_id IS NULL;
$$;

-- The clients this sign-in may choose. Staff also get every other active client,
-- as a support session. support_expires_at is when a chosen support session ends.
DROP FUNCTION IF EXISTS tenancy.session_client_choices();
CREATE FUNCTION tenancy.session_client_choices()
RETURNS TABLE (client_id UUID, client_code TEXT, client_name TEXT, is_chosen BOOLEAN, is_support BOOLEAN, support_expires_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    WITH member AS (
        SELECT c.id, c.client_code, c.client_name
        FROM tenancy.client_users cu
        JOIN tenancy.clients c ON c.id = cu.client_id
        WHERE cu.user_id = auth.uid()
          AND cu.is_active
          AND tenancy.profile_is_active()
          AND tenancy.client_session_ok(cu.client_id)
    ),
    support AS (
        SELECT c.id, c.client_code, c.client_name
        FROM tenancy.clients c
        WHERE c.is_active
          AND tenancy.is_tenant_admin()
          AND COALESCE(tenancy.session_client_id() = c.id, TRUE)
          AND NOT EXISTS (
              SELECT 1 FROM tenancy.client_users cu
              WHERE cu.user_id = auth.uid() AND cu.client_id = c.id AND cu.is_active
          )
    )
    SELECT x.id,
           x.client_code::TEXT,
           x.client_name::TEXT,
           COALESCE(x.id = tenancy.session_client_id(), FALSE),
           x.is_support,
           CASE WHEN x.is_support AND x.id = tenancy.session_client_id() THEN (
               SELECT s.expires_at FROM tenancy.impersonation_sessions s
               WHERE s.session_id = tenancy.session_id() AND s.ended_at IS NULL
               ORDER BY s.started_at DESC LIMIT 1
           ) END
    FROM (
        SELECT id, client_code, client_name, FALSE AS is_support FROM member
        UNION ALL
        SELECT id, client_code, client_name, TRUE FROM support
    ) x
    ORDER BY x.is_support, x.client_name, x.client_code;
$$;
COMMENT ON FUNCTION tenancy.session_client_choices() IS
    'The clients this sign-in may work in: the caller''s own (is_support false) and, for platform staff, every other active client as a support session (is_support true). After a choice it lists that client only, with is_chosen true.';
REVOKE ALL ON FUNCTION tenancy.session_client_choices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.session_client_choices() TO authenticated, service_role;

-- Choose the client this sign-in works in. Once per session. A member chooses
-- one of their clients; staff may also choose any active client, which starts a
-- support session for this sign-in that ends after 8 hours.
CREATE OR REPLACE FUNCTION tenancy.choose_session_client(p_client_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_session UUID := tenancy.session_id();
    v_chosen UUID;
    v_member BOOLEAN;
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

    v_member := p_client_id IS NOT NULL AND EXISTS (
        SELECT 1
        FROM tenancy.client_users cu
        WHERE cu.user_id = v_user
          AND cu.client_id = p_client_id
          AND cu.is_active
          AND tenancy.profile_is_active()
          AND tenancy.client_session_ok(p_client_id)
    );

    -- The same answer whether the client does not exist or the caller may not reach it.
    IF NOT v_member AND NOT (
        p_client_id IS NOT NULL
        AND tenancy.is_tenant_admin()
        AND EXISTS (SELECT 1 FROM tenancy.clients c WHERE c.id = p_client_id AND c.is_active)
    ) THEN
        RAISE EXCEPTION 'You do not belong to this client' USING ERRCODE = '42501';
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

    IF NOT v_member THEN
        INSERT INTO tenancy.impersonation_sessions (admin_user_id, client_id, reason, expires_at, session_id)
        VALUES (v_user, p_client_id, 'Chosen at sign-in', NOW() + INTERVAL '8 hours', v_session)
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN v_chosen;
END;
$$;
COMMENT ON FUNCTION tenancy.choose_session_client(UUID) IS
    'Sets the one client this sign-in works in. A member must meet the client''s sign-in rule; platform staff may choose any active client, which starts an 8-hour support session for this sign-in. A session that has chosen cannot choose another.';
REVOKE ALL ON FUNCTION tenancy.choose_session_client(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.choose_session_client(UUID) TO authenticated, service_role;

-- Value writes in support mode record the support session in force, as before.
CREATE OR REPLACE FUNCTION golden_master.guard_value_rows()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_session UUID;
BEGIN
    -- A row moving to another partition was checked as an update already.
    IF TG_OP = 'INSERT' AND current_setting('golden_master.moving_value', TRUE) = NEW.id::text THEN
        RETURN NEW;
    END IF;

    IF tenancy.is_backend_caller()
       OR COALESCE(current_setting('golden_master.trusted_writer', TRUE), '') = 'on' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        NEW.created_by := auth.uid();
        NEW.updated_by := NULL;
        NEW.created_at := now();
        NEW.system_from := now();
        IF NEW.system_to IS DISTINCT FROM v_open_ts THEN
            RAISE EXCEPTION 'A new value is current knowledge. Past knowledge cannot be written.'
                USING ERRCODE = '42501';
        END IF;

        IF tenancy.active_impersonation_client_id() IS NOT NULL THEN
            v_session := tenancy.active_impersonation_session_id();
            NEW.metadata := COALESCE(NEW.metadata, '{}'::jsonb) || jsonb_build_object(
                'support_mode', jsonb_build_object('staff_user_id', auth.uid(), 'session_id', v_session)
            );
        END IF;
        RETURN NEW;
    END IF;

    -- UPDATE
    IF ROW(NEW.entity_id, NEW.attribute_id, NEW.source_id, NEW.source_value_id,
           NEW.golden_value, NEW.golden_value_jsonb, NEW.golden_value_numeric, NEW.golden_value_date,
           NEW.golden_value_timestamp, NEW.golden_value_boolean,
           NEW.valid_from, NEW.valid_to, NEW.system_from,
           NEW.precedence_rank, NEW.is_manual_override, NEW.override_reason,
           NEW.period_grain, NEW.statement_basis, NEW.load_batch_id,
           NEW.created_at, NEW.created_by)
       IS DISTINCT FROM
       ROW(OLD.entity_id, OLD.attribute_id, OLD.source_id, OLD.source_value_id,
           OLD.golden_value, OLD.golden_value_jsonb, OLD.golden_value_numeric, OLD.golden_value_date,
           OLD.golden_value_timestamp, OLD.golden_value_boolean,
           OLD.valid_from, OLD.valid_to, OLD.system_from,
           OLD.precedence_rank, OLD.is_manual_override, OLD.override_reason,
           OLD.period_grain, OLD.statement_basis, OLD.load_batch_id,
           OLD.created_at, OLD.created_by) THEN
        RAISE EXCEPTION 'A recorded value cannot be changed. Write a new value with golden_master.write_value.'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.system_to IS DISTINCT FROM OLD.system_to THEN
        IF OLD.system_to IS DISTINCT FROM v_open_ts THEN
            RAISE EXCEPTION 'A value that is no longer current cannot be changed' USING ERRCODE = '42501';
        END IF;
        -- Ending a row as current knowledge happens now, never earlier.
        NEW.system_to := now();
    END IF;
    NEW.updated_by := auth.uid();
    RETURN NEW;
END;
$function$;

NOTIFY pgrst, 'reload schema';
