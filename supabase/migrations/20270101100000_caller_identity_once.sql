-- Decide who the caller is once per transaction, in the functions every read policy calls.
--
-- Why: 20261222110000 worked the caller out once per transaction for the value, record
-- and link policies (tenancy.caller_scope). Every other policy, and most functions,
-- still call tenancy.current_client_ids(), has_permission(), is_tenant_admin() and
-- active_impersonation_client_id() directly, once per row. Each call looks up the
-- profile, the memberships and the support sessions again: about 1 to 3 ms a call on
-- hosted. On 2026-12-08 that was most of the time of these page reads, signed in:
--   * the variant requirements every surface page reads (363 rows): 1.2 s, of which
--     1.19 s in can_write_schema_row's per-row identity calls;
--   * the Data quality dashboard over every entity type: 3.2 s, of which about 0.9 s in
--     rule_visible_to_caller's identity calls (180 rules).
--
-- What changes: tenancy.caller_identity() works out the caller's clients, whether they
-- are a tenant admin, their support session, and every (client, permission) they hold,
-- once, and keeps the answer in a transaction-local setting (tenancy.identity), stamped
-- with the same key as tenancy.caller_scope(). The four functions above read it. Their previous bodies are kept as *_live
-- functions, which caller_identity() calls, so the answer is computed exactly as before;
-- only how often changes.
--
-- Kept the same:
--   * Every function keeps its name, arguments, result, volatility (STABLE), security
--     and grants, so the policies and views that call them (bound by oid) call the new
--     bodies with no change of their own.
--   * has_permission(client, code) is true when the caller holds the permission in that
--     client with an active profile and a session the client accepts, or is a tenant
--     admin in support mode for that client: the same two branches as before, with the
--     first worked out for every client the caller belongs to at once.
--   * A write to any table the answer reads clears the setting (the caller_scope_reset
--     statement triggers from 20261222110000, which now clear both settings), so a
--     membership, role, permission, profile or support session changed earlier in the
--     same transaction is seen. A change of claims (ops.act_as in a job) changes the key.
--
-- Safety: only caller_identity, caller_scope and caller_scope_reset write a tenancy.*
-- setting (npm run guard:db). A setting under another key is ignored.
-- Proof: scripts/db-tests/caller-scope.sql checks, for seven caller states with and
-- without a grant, that each cached function equals its *_live body for every client
-- and every permission code, before and after writes in the same transaction.

-- ---------------------------------------------------------------------------
-- The previous bodies, kept as the live answer. They are copied from the database as
-- it stands, not written out here, so whatever an earlier migration made them
-- (support sessions per sign-in, jobs in their own client) is kept exactly. In the
-- copies, a call to any of the cached functions calls its live copy instead, so
-- working the answer out never reads the answer being worked out.

DO $$
DECLARE
    v_cached TEXT[] := ARRAY['is_tenant_admin', 'active_impersonation_session_id', 'active_impersonation_client_id',
                             'current_client_ids', 'has_permission'];
    v_name TEXT;
    v_other TEXT;
    v_fn REGPROCEDURE;
    v_def TEXT;
BEGIN
    FOREACH v_name IN ARRAY v_cached LOOP
        SELECT p.oid::REGPROCEDURE INTO v_fn
        FROM pg_proc p WHERE p.pronamespace = 'tenancy'::REGNAMESPACE AND p.proname = v_name;
        CONTINUE WHEN v_fn IS NULL;  -- active_impersonation_session_id exists only where support sessions are per sign-in
        v_def := pg_get_functiondef(v_fn);
        FOREACH v_other IN ARRAY v_cached LOOP
            v_def := regexp_replace(v_def, '(^|[^a-z_.])(tenancy\.)?' || v_other || '\(', '\1tenancy.' || v_other || '_live(', 'g');
        END LOOP;
        EXECUTE v_def;
        EXECUTE format('REVOKE ALL ON FUNCTION tenancy.%I(%s) FROM PUBLIC, anon, authenticated',
                       v_name || '_live', pg_get_function_identity_arguments(v_fn));
    END LOOP;

    -- The helpers the live copies call must not call a cached function, or working the
    -- answer out would ask for the answer. Fail here rather than at the first sign-in.
    FOR v_name, v_def IN
        SELECT p.proname, pg_get_functiondef(p.oid)
        FROM pg_proc p
        WHERE p.pronamespace = 'tenancy'::REGNAMESPACE
          AND p.proname IN ('job_client_id', 'session_client_id', 'session_id', 'session_has_mfa',
                            'profile_is_active', 'client_session_ok')
    LOOP
        IF v_def ~ ('(^|[^a-z_.])(tenancy\.)?(' || array_to_string(v_cached, '|') || ')\(') THEN
            RAISE EXCEPTION 'tenancy.% calls a function caller_identity() answers; it cannot be used to work the answer out', v_name;
        END IF;
    END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- The answer, worked out once per transaction.

CREATE TYPE tenancy.caller_identity_row AS (
    client_ids               UUID[],
    is_admin                 BOOLEAN,
    impersonation_client_id  UUID,
    -- ',<client>:<permission>,<client>:<permission>,' for every permission the caller
    -- holds in a client with an active profile and a session that client accepts.
    permissions              TEXT
);

COMMENT ON TYPE tenancy.caller_identity_row IS
    'Who the caller is, worked out once per transaction by tenancy.caller_identity().';

CREATE OR REPLACE FUNCTION tenancy.caller_identity()
RETURNS tenancy.caller_identity_row
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
DECLARE
    -- The same key as tenancy.caller_scope(): everything the answer depends on in the request.
    v_key TEXT := md5(concat_ws(E'\x1f',
        current_setting('request.jwt.claims', TRUE),
        current_setting('request.jwt.claim.sub', TRUE),
        current_setting('app.job_client_id', TRUE),
        current_setting('request.headers', TRUE)));
    v_kept TEXT := current_setting('tenancy.identity', TRUE);
    v_who tenancy.caller_identity_row;
BEGIN
    IF left(v_kept, 33) = v_key || '|' THEN
        RETURN substr(v_kept, 34)::tenancy.caller_identity_row;
    END IF;

    v_who.client_ids := COALESCE(ARRAY(SELECT c FROM tenancy.current_client_ids_live() AS c ORDER BY c), '{}');
    v_who.is_admin := tenancy.is_tenant_admin_live();
    v_who.impersonation_client_id := tenancy.active_impersonation_client_id_live();
    -- has_permission_live's first branch, for every client at once.
    SELECT ',' || COALESCE(string_agg(DISTINCT x.client_id::TEXT || ':' || x.permission_code, ','), '') || ','
    INTO v_who.permissions
    FROM (
        SELECT ur.client_id, p.permission_code
        FROM tenancy.user_roles ur
        JOIN tenancy.client_users cu
          ON cu.client_id = ur.client_id AND cu.user_id = ur.user_id AND cu.is_active
        JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
        JOIN tenancy.permissions p ON p.id = rp.permission_id
        WHERE ur.user_id = auth.uid()
          AND tenancy.profile_is_active()
          AND tenancy.client_session_ok(ur.client_id)
    ) x;

    PERFORM set_config('tenancy.identity', v_key || '|' || v_who::TEXT, TRUE);
    RETURN v_who;
END;
$$;

COMMENT ON FUNCTION tenancy.caller_identity() IS
    'The caller''s clients, admin flag, support session and permissions, worked out once per transaction and kept in tenancy.identity. Read by current_client_ids, has_permission, is_tenant_admin and active_impersonation_client_id.';

REVOKE ALL ON FUNCTION tenancy.caller_identity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.caller_identity() TO service_role;

-- ---------------------------------------------------------------------------
-- The functions the policies call read the kept answer.

CREATE OR REPLACE FUNCTION tenancy.is_tenant_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT (tenancy.caller_identity()).is_admin;
$$;

CREATE OR REPLACE FUNCTION tenancy.active_impersonation_client_id()
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT (tenancy.caller_identity()).impersonation_client_id;
$$;

CREATE OR REPLACE FUNCTION tenancy.current_client_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT unnest((tenancy.caller_identity()).client_ids);
$$;

CREATE OR REPLACE FUNCTION tenancy.has_permission(p_client_id uuid, p_permission_code text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
    SELECT COALESCE(strpos(i.permissions, ',' || p_client_id::TEXT || ':' || p_permission_code || ',') > 0, FALSE)
        OR (i.is_admin AND p_client_id = i.impersonation_client_id)
    FROM tenancy.caller_identity() AS i;
$$;

-- A write to anything the answer reads makes the next call work both answers out again.
CREATE OR REPLACE FUNCTION tenancy.caller_scope_reset()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = tenancy, pg_temp
AS $$
BEGIN
    PERFORM set_config('tenancy.scope', '', TRUE);
    PERFORM set_config('tenancy.identity', '', TRUE);
    RETURN NULL;
END;
$$;
