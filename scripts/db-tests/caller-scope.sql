-- Who the caller is, worked out once per transaction (docs/SCALING.md 3.2,
-- supabase/migrations/20261222110000_caller_scope.sql).
-- Run by scripts/db-tests/caller-scope.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
--
-- For seven caller states, with no grant and then with a grant in one client:
--   * tenancy.caller_scope() equals the separate functions it replaces;
--   * the values, records and links a caller reads under row security are exactly
--     those the policies' previous text allows, written out here with the separate
--     functions.
-- Then: the answer is kept within a transaction, and a change of claims or a write
-- to membership, grants or permissions works it out again.
BEGIN;
SET LOCAL track_functions = 'all';

-- The policies before 20261222110000, written out with the separate functions.
-- Run as the table owner, so row security does not apply.
CREATE FUNCTION pg_temp.expected_counts(p_clients UUID[], OUT n_values BIGINT, OUT n_records BIGINT, OUT n_links BIGINT)
LANGUAGE plpgsql AS $$
BEGIN
    SELECT COUNT(*) INTO n_values
    FROM golden_master.entity_attribute_values v
    WHERE v.client_id = ANY (p_clients)
      AND v.client_id IN (SELECT tenancy.current_client_ids())
      AND (v.client_id IN (SELECT tenancy.entity_open_client_ids())
           OR (v.client_id IN (SELECT tenancy.entity_grant_client_ids()) AND tenancy.has_entity_access(v.entity_id, 'READ')))
      AND (v.attribute_id <> ALL (golden_master.hidden_attribute_ids())
           OR golden_master.restricted_value_readable(v.client_id, v.attribute_id));

    SELECT COUNT(*) INTO n_records
    FROM entity_instances.master_entities me
    WHERE me.client_id = ANY (p_clients)
      AND (
            (me.client_id IN (SELECT tenancy.current_client_ids())
             AND (me.client_id IN (SELECT tenancy.entity_open_client_ids())
                  OR (me.client_id IN (SELECT tenancy.entity_grant_client_ids()) AND tenancy.has_entity_access(me.id, 'READ'))))
         OR (me.client_id IN (SELECT c FROM tenancy.current_client_ids() c
                              WHERE tenancy.has_permission(c, 'entity.read')
                                 OR (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c))
             AND NOT tenancy.is_entity_restricted(me.id))
      )
      AND (NOT tenancy.catalog_restricted()
           OR me.domain_code::text IN (SELECT tenancy.enabled_grant_codes('domain'))
           OR me.domain_code::text IN (SELECT dt.domain_code FROM metadata_register.domain_types dt
                                       WHERE dt.client_id IS NOT NULL AND dt.client_id IN (SELECT tenancy.current_client_ids())));

    -- relationship_endpoint_ids as it was: every record has_entity_access allows
    -- when a grant exists anywhere, else the records of the clients that pass.
    WITH ends AS (
        SELECT lvl, me.id
        FROM (VALUES ('READ'), ('WRITE')) AS l(lvl)
        JOIN entity_instances.master_entities me ON TRUE
        WHERE CASE WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants) THEN tenancy.has_entity_access(me.id, lvl)
              ELSE me.client_id IN (SELECT c FROM tenancy.current_client_ids() c
                                    WHERE (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c)
                                       OR tenancy.has_permission(c, 'entity_access.manage')
                                       OR tenancy.has_permission(c, CASE WHEN lvl = 'WRITE' THEN 'entity.write' ELSE 'entity.read' END))
              END
    )
    SELECT COUNT(*) INTO n_links
    FROM entity_instances.entity_relationships r
    WHERE r.id IN (SELECT id FROM pg_temp.test_links)
      AND EXISTS (SELECT 1 FROM ends a JOIN ends b ON b.lvl = a.lvl WHERE a.id = r.parent_entity_id AND b.id = r.child_entity_id);
END $$;

CREATE FUNCTION pg_temp.check_state(p_label TEXT, p_clients UUID[]) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
    v_scope tenancy.caller_scope_row := tenancy.caller_scope();
    v_expected RECORD;
    v_values BIGINT;
    v_records BIGINT;
    v_links BIGINT;
BEGIN
    IF v_scope.client_ids IS DISTINCT FROM COALESCE(ARRAY(SELECT c FROM tenancy.current_client_ids() c ORDER BY c), '{}')
       OR v_scope.open_client_ids IS DISTINCT FROM COALESCE(ARRAY(SELECT c FROM tenancy.entity_open_client_ids() c ORDER BY c), '{}')
       OR v_scope.grant_client_ids IS DISTINCT FROM COALESCE(ARRAY(SELECT c FROM tenancy.entity_grant_client_ids() c ORDER BY c), '{}')
       OR v_scope.client_low IS DISTINCT FROM tenancy.current_client_low()
       OR v_scope.client_high IS DISTINCT FROM tenancy.current_client_high()
       OR ARRAY(SELECT x FROM unnest(v_scope.hidden_attribute_ids) x ORDER BY x)
          IS DISTINCT FROM ARRAY(SELECT x FROM unnest(golden_master.hidden_attribute_ids()) x ORDER BY x)
       OR v_scope.has_mfa IS DISTINCT FROM COALESCE(tenancy.session_has_mfa(), FALSE) THEN
        RAISE EXCEPTION '%: caller_scope() % differs from the separate functions', p_label, v_scope;
    END IF;

    -- The functions the policies call (20270101100000) answer from tenancy.identity;
    -- each must equal its live body, for every client and every permission.
    IF COALESCE(ARRAY(SELECT c FROM tenancy.current_client_ids() c ORDER BY c), '{}')
           IS DISTINCT FROM COALESCE(ARRAY(SELECT c FROM tenancy.current_client_ids_live() c ORDER BY c), '{}')
       OR tenancy.is_tenant_admin() IS DISTINCT FROM tenancy.is_tenant_admin_live()
       OR tenancy.active_impersonation_client_id() IS DISTINCT FROM tenancy.active_impersonation_client_id_live() THEN
        RAISE EXCEPTION '%: the kept identity (%) differs from the live functions', p_label, tenancy.caller_identity();
    END IF;
    IF EXISTS (
        SELECT 1
        FROM (SELECT id FROM tenancy.clients UNION ALL SELECT NULL::uuid) c(id)
        CROSS JOIN tenancy.permissions p
        WHERE tenancy.has_permission(c.id, p.permission_code) IS DISTINCT FROM tenancy.has_permission_live(c.id, p.permission_code)
    ) THEN
        RAISE EXCEPTION '%: has_permission differs from has_permission_live for %', p_label, (
            SELECT string_agg(c.id || ':' || p.permission_code, ', ')
            FROM (SELECT id FROM tenancy.clients UNION ALL SELECT NULL::uuid) c(id)
            CROSS JOIN tenancy.permissions p
            WHERE tenancy.has_permission(c.id, p.permission_code) IS DISTINCT FROM tenancy.has_permission_live(c.id, p.permission_code));
    END IF;

    v_expected := pg_temp.expected_counts(p_clients);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT COUNT(*) INTO v_values FROM golden_master.entity_attribute_values WHERE client_id = ANY (p_clients);
    SELECT COUNT(*) INTO v_records FROM entity_instances.master_entities WHERE client_id = ANY (p_clients);
    SELECT COUNT(*) INTO v_links FROM entity_instances.entity_relationships r
      WHERE r.id IN (SELECT id FROM pg_temp.test_links);
    EXECUTE 'RESET ROLE';

    IF (v_values, v_records, v_links) IS DISTINCT FROM (v_expected.n_values, v_expected.n_records, v_expected.n_links) THEN
        RAISE EXCEPTION '%: read % values, % records, % links; the previous policies allow %, %, %',
            p_label, v_values, v_records, v_links, v_expected.n_values, v_expected.n_records, v_expected.n_links;
    END IF;
    RETURN format('%s: %s values, %s records, %s links', p_label, v_values, v_records, v_links);
END $$;

CREATE FUNCTION pg_temp.sign_in(p_user UUID, p_aal TEXT DEFAULT 'aal2', p_headers JSONB DEFAULT NULL) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::TEXT END, TRUE);
    PERFORM set_config('request.headers', COALESCE(p_headers::TEXT, ''), TRUE);
END $$;

CREATE TEMP TABLE test_links (id UUID) ON COMMIT DROP;
GRANT SELECT ON test_links TO authenticated;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_clients UUID[];
    v_member UUID := gen_random_uuid();    -- reader in A
    v_two UUID := gen_random_uuid();       -- reader in A and B
    v_outsider UUID := gen_random_uuid();  -- in no client
    v_admin UUID := gen_random_uuid();     -- tenant admin, in support mode for B
    v_role_a UUID;
    v_role_b UUID;
    v_domain TEXT;
    v_plain UUID;
    v_restricted UUID := gen_random_uuid();
    v_source UUID;
    v_rel TEXT;
    v_records UUID[] := '{}';
    v_entity UUID;
    v_client UUID;
    v_pass INTEGER;
    v_calls BIGINT;
    v_scope tenancy.caller_scope_row;
BEGIN
    v_clients := ARRAY[v_a, v_b];
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    SELECT id, domain_code INTO v_plain, v_domain FROM metadata_register.attribute_register
    WHERE client_id IS NULL AND data_type IN ('STRING', 'TEXT') AND restricted_permission IS NULL
      AND domain_code IN (SELECT domain_code FROM metadata_register.domain_types WHERE client_id IS NULL)
    ORDER BY attribute_code LIMIT 1;
    SELECT relationship_code INTO v_rel FROM metadata_register.relationship_types ORDER BY relationship_code LIMIT 1;

    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'CS_A', 'Scope A'), (v_b, 'CS_B', 'Scope B');
    INSERT INTO auth.users (id, email) VALUES
        (v_member, 'cs-member@example.test'), (v_two, 'cs-two@example.test'),
        (v_outsider, 'cs-outsider@example.test'), (v_admin, 'cs-admin@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_member, 'Member', TRUE), (v_two, 'Two', TRUE), (v_outsider, 'Outsider', TRUE), (v_admin, 'Admin', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    UPDATE tenancy.profiles SET is_tenant_admin = TRUE WHERE id = v_admin;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_member, TRUE), (v_a, v_two, TRUE), (v_b, v_two, TRUE);
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_a, 'CS_READER', 'Reader') RETURNING id INTO v_role_a;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_b, 'CS_READER', 'Reader') RETURNING id INTO v_role_b;
    INSERT INTO tenancy.role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM tenancy.permissions p CROSS JOIN (VALUES (v_role_a), (v_role_b)) AS r(id) WHERE p.permission_code = 'entity.read';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_a, v_member, v_role_a), (v_a, v_two, v_role_a), (v_b, v_two, v_role_b);
    INSERT INTO tenancy.impersonation_sessions (admin_user_id, client_id, reason) VALUES (v_admin, v_b, 'caller scope test');

    INSERT INTO metadata_register.attribute_register (id, attribute_code, attribute_name, data_type, domain_code, restricted_permission)
    VALUES (v_restricted, 'CALLER_SCOPE_TEST_ID', 'Caller scope test ID', 'STRING', v_domain, 'kyc.pii.read');

    -- Two records in each client, a plain and a restricted value on each, and a link in each.
    FOREACH v_client IN ARRAY v_clients LOOP
        FOR i IN 1..2 LOOP
            INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
            VALUES (v_client, v_domain, format('CS-%s-%s', left(v_client::TEXT, 8), i), 'Caller scope record')
            RETURNING id INTO v_entity;
            v_records := v_records || v_entity;
            PERFORM golden_master.write_value(v_entity, v_plain, v_source, DATE '2026-01-01', jsonb_build_object('golden_value', 'plain'));
            PERFORM golden_master.write_value(v_entity, v_restricted, v_source, DATE '2026-01-01', jsonb_build_object('golden_value', 'secret'));
        END LOOP;
    END LOOP;
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    VALUES (v_records[1], v_records[2], v_rel, v_rel, DATE '2026-01-01'), (v_records[3], v_records[4], v_rel, v_rel, DATE '2026-01-01');
    INSERT INTO test_links SELECT id FROM entity_instances.entity_relationships WHERE parent_entity_id = ANY (v_records);

    FOR v_pass IN 1..2 LOOP
        IF v_pass = 2 THEN
            -- A grant in A: A's records are decided record by record from now on.
            PERFORM pg_temp.sign_in(NULL);
            INSERT INTO tenancy.entity_grants (client_id, entity_id, grantee_type, user_id) VALUES (v_a, v_records[1], 'USER', v_two);
        END IF;
        PERFORM pg_temp.sign_in(v_member);
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, a member of A', v_pass), v_clients);
        PERFORM pg_temp.sign_in(v_two);
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, a member of A and B', v_pass), v_clients);
        PERFORM pg_temp.sign_in(v_outsider);
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, in no client', v_pass), v_clients);
        PERFORM pg_temp.sign_in(v_admin);
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, an admin in support mode for B', v_pass), v_clients);
        PERFORM pg_temp.sign_in(v_admin, 'aal1');
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, an admin without MFA', v_pass), v_clients);
        PERFORM pg_temp.sign_in(v_two, 'aal2', '{"x-tapestrai-reader": "assistant"}');
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, the assistant for a member of A and B', v_pass), v_clients);
        PERFORM pg_temp.sign_in(NULL);
        RAISE NOTICE 'ok: %', pg_temp.check_state(format('pass %s, not signed in', v_pass), v_clients);
    END LOOP;

    -- STABLE, not VOLATILE: a volatile function in the read policies stops Postgres
    -- postponing a view's per-row columns past ORDER BY ... LIMIT, so a list page
    -- works them out for every record (20261225100000_caller_scope_stable.sql).
    IF (SELECT provolatile FROM pg_proc WHERE oid = 'tenancy.caller_scope()'::regprocedure) <> 's' THEN
        RAISE EXCEPTION 'tenancy.caller_scope() must be STABLE, or list pages compute every row before their LIMIT';
    END IF;
    RAISE NOTICE 'ok: caller_scope() is STABLE';

    -- Kept within the transaction: a second call does not work it out again.
    PERFORM pg_temp.sign_in(v_member);
    PERFORM tenancy.caller_scope();
    SELECT COALESCE(SUM(calls), 0) INTO v_calls FROM pg_stat_xact_user_functions WHERE schemaname = 'tenancy' AND funcname = 'current_client_ids';
    PERFORM tenancy.caller_scope();
    PERFORM tenancy.caller_scope();
    IF (SELECT COALESCE(SUM(calls), 0) FROM pg_stat_xact_user_functions WHERE schemaname = 'tenancy' AND funcname = 'current_client_ids') <> v_calls THEN
        RAISE EXCEPTION 'caller_scope() worked the caller out again with nothing changed';
    END IF;
    RAISE NOTICE 'ok: the answer is kept for the rest of the transaction';

    -- So is who the caller is: a policy that asks per row works it out once.
    SELECT COALESCE(SUM(calls), 0) INTO v_calls FROM pg_stat_xact_user_functions WHERE schemaname = 'tenancy' AND funcname = 'current_client_ids_live';
    PERFORM tenancy.has_permission(v_a, 'entity.read'), tenancy.is_tenant_admin(), tenancy.active_impersonation_client_id()
    FROM generate_series(1, 50);
    PERFORM count(*) FROM tenancy.current_client_ids();
    IF (SELECT COALESCE(SUM(calls), 0) FROM pg_stat_xact_user_functions WHERE schemaname = 'tenancy' AND funcname = 'current_client_ids_live') <> v_calls THEN
        RAISE EXCEPTION 'caller_identity() worked the caller out again with nothing changed';
    END IF;
    IF (SELECT provolatile FROM pg_proc WHERE oid = 'tenancy.caller_identity()'::regprocedure) <> 's' THEN
        RAISE EXCEPTION 'tenancy.caller_identity() must be STABLE, like caller_scope()';
    END IF;
    RAISE NOTICE 'ok: who the caller is is kept for the rest of the transaction';

    -- A write to membership works it out again, in the same transaction.
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_b, v_member, TRUE);
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_b, v_member, v_role_b);
    v_scope := tenancy.caller_scope();
    IF NOT (v_b = ANY (v_scope.client_ids)) THEN RAISE EXCEPTION 'a new membership did not reach caller_scope(): %', v_scope; END IF;
    RAISE NOTICE 'ok: %', pg_temp.check_state('a member of A who joins B', v_clients);

    -- So does a grant, and a permission taken away.
    DELETE FROM tenancy.entity_grants WHERE client_id = v_a;
    v_scope := tenancy.caller_scope();
    IF v_a = ANY (v_scope.grant_client_ids) THEN RAISE EXCEPTION 'a removed grant still counted in caller_scope(): %', v_scope; END IF;
    DELETE FROM tenancy.user_roles WHERE user_id = v_member AND client_id = v_a;
    v_scope := tenancy.caller_scope();
    IF v_a = ANY (v_scope.open_client_ids) THEN RAISE EXCEPTION 'a removed permission still counted in caller_scope(): %', v_scope; END IF;
    RAISE NOTICE 'ok: %', pg_temp.check_state('a member of A who lost the reader role', v_clients);

    -- A change of claims (as ops.act_as makes in a job) works it out again.
    PERFORM pg_temp.sign_in(v_outsider);
    v_scope := tenancy.caller_scope();
    IF cardinality(v_scope.client_ids) <> 0 THEN RAISE EXCEPTION 'new claims kept the previous caller''s clients: %', v_scope; END IF;
    RAISE NOTICE 'ok: a change of claims is a new caller';

    -- A copied or stale setting is never trusted.
    PERFORM set_config('tenancy.scope', format('%s|({%s},{%s},{},%s,%s,{},t)', md5('someone else'), v_a, v_a, v_a, v_a), TRUE);
    v_scope := tenancy.caller_scope();
    IF cardinality(v_scope.client_ids) <> 0 THEN RAISE EXCEPTION 'a setting written without its key was trusted: %', v_scope; END IF;
    PERFORM set_config('tenancy.identity', format('%s|({%s},t,%s,",%s:entity.read,")', md5('someone else'), v_a, v_a, v_a), TRUE);
    IF tenancy.has_permission(v_a, 'entity.read') OR tenancy.is_tenant_admin() THEN
        RAISE EXCEPTION 'an identity written without its key was trusted';
    END IF;
    RAISE NOTICE 'ok: a setting without the matching key is ignored';
END $$;
ROLLBACK;
