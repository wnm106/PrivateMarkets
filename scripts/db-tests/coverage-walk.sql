-- Coverage through links. A parent covers its children: an issuer its
-- securities, a security and a fund each their positions. A fund's steward
-- covers the fund's positions and their cash flows, and sees the securities
-- and issuers those positions depend on as upstream. They never reach another
-- fund's positions. Links stored either way round are read the same.
-- Run by scripts/db-tests/coverage-walk.ts against a database built from
-- supabase/migrations. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261125200000_coverage_through_links.sql.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_steward_a UUID := gen_random_uuid();
    v_steward_b UUID := gen_random_uuid();
    v_master UUID := gen_random_uuid();
    v_fund_a UUID;
    v_fund_b UUID;
    v_pos_a UUID;
    v_pos_b UUID;
    v_security UUID;
    v_issuer UUID;
    v_cashflow UUID;
    v_ids UUID[];
    v_people UUID[];
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'COVERAGE_WALK', 'Coverage walk');
    INSERT INTO auth.users (id, email) VALUES
        (v_steward_a, 'steward-a@example.test'), (v_steward_b, 'steward-b@example.test'), (v_master, 'master@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_steward_a, 'Steward A', TRUE), (v_steward_b, 'Steward B', TRUE), (v_master, 'Issuer steward', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_client, v_steward_a, TRUE), (v_client, v_steward_b, TRUE), (v_client, v_master, TRUE);
    -- Each may read the client's records.
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, u.id, (
        SELECT rp.role_id FROM tenancy.role_permissions AS rp
        JOIN tenancy.permissions AS pm ON pm.id = rp.permission_id
        JOIN tenancy.roles AS ro ON ro.id = rp.role_id
        WHERE pm.permission_code = 'entity.read' AND ro.client_id IS NULL
        ORDER BY ro.role_code LIMIT 1
    )
    FROM unnest(ARRAY[v_steward_a, v_steward_b, v_master]) AS u (id);

    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'FUND', 'CW-FUND-A', 'Fund A') RETURNING id INTO v_fund_a;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'FUND', 'CW-FUND-B', 'Fund B') RETURNING id INTO v_fund_b;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'POSITION', 'CW-POS-A', 'Position in A') RETURNING id INTO v_pos_a;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'POSITION', 'CW-POS-B', 'Position in B') RETURNING id INTO v_pos_b;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'SECURITY', 'CW-SEC', 'Shared security') RETURNING id INTO v_security;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'ISSUER', 'CW-ISS', 'Issuer') RETURNING id INTO v_issuer;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'CASH_FLOW', 'CW-CF', 'Cash flow') RETURNING id INTO v_cashflow;

    -- Fund A's position is stored as its types define; Fund B's the other way round.
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    SELECT l.parent_id, l.child_id, l.code, l.code, DATE '2020-01-01'
    FROM (VALUES
        (v_pos_a, v_fund_a, 'POSITION_FUND'),
        (v_pos_a, v_security, 'POSITION_SECURITY'),
        (v_pos_a, v_cashflow, 'POSITION_CASHFLOW'),
        (v_fund_b, v_pos_b, 'POSITION_FUND'),
        (v_security, v_pos_b, 'POSITION_SECURITY'),
        (v_security, v_issuer, 'SECURITY_ISSUER')
    ) AS l (parent_id, child_id, code);

    INSERT INTO ops.responsibilities (client_id, subject_type, entity_id, include_children, activity_code, user_id) VALUES
        (v_client, 'ENTITY', v_fund_a, TRUE, 'DATA_QUALITY', v_steward_a),
        (v_client, 'ENTITY', v_fund_b, TRUE, 'DATA_QUALITY', v_steward_b);

    -- The walk, both ways.
    SELECT array_agg(l.entity_id ORDER BY l.entity_id) INTO v_ids FROM ops.responsibility_lineage(v_fund_a, 'FUND', TRUE) AS l;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_fund_a, v_pos_a, v_cashflow]) AS x) THEN
        RAISE EXCEPTION 'Fund A covers %', v_ids;
    END IF;
    SELECT array_agg(l.entity_id ORDER BY l.entity_id) INTO v_ids FROM ops.responsibility_lineage(v_fund_b, 'FUND', TRUE) AS l;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_fund_b, v_pos_b]) AS x) THEN
        RAISE EXCEPTION 'Fund B, stored the other way round, covers %', v_ids;
    END IF;
    SELECT array_agg(l.entity_id ORDER BY l.entity_id) INTO v_ids FROM ops.responsibility_lineage(v_issuer, 'ISSUER', TRUE) AS l;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_issuer, v_security, v_pos_a, v_pos_b, v_cashflow]) AS x) THEN
        RAISE EXCEPTION 'the issuer covers %', v_ids;
    END IF;
    IF EXISTS (SELECT 1 FROM ops.responsibility_lineage(v_security, 'SECURITY', TRUE) AS l WHERE l.entity_id IN (v_issuer, v_fund_a, v_fund_b)) THEN
        RAISE EXCEPTION 'a security covers its issuer or a fund';
    END IF;
    SELECT array_agg(l.entity_id ORDER BY l.entity_id) INTO v_ids FROM ops.responsibility_lineage(v_pos_a, 'POSITION', FALSE) AS l;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_pos_a, v_fund_a, v_security, v_issuer]) AS x) THEN
        RAISE EXCEPTION 'Fund A''s position is covered by %', v_ids;
    END IF;
    RAISE NOTICE 'ok: issuer covers security, security and fund cover position, whichever way links are stored';

    -- The universe, one record at a time.
    IF NOT ops.in_universe(v_steward_a, v_client, v_pos_a) THEN RAISE EXCEPTION 'Fund A''s steward does not have its position'; END IF;
    IF NOT ops.in_universe(v_steward_a, v_client, v_cashflow) THEN RAISE EXCEPTION 'Fund A''s steward does not have the position''s cash flow'; END IF;
    IF NOT ops.in_universe(v_steward_a, v_client, v_security) THEN RAISE EXCEPTION 'Fund A''s steward does not see the security upstream'; END IF;
    IF NOT ops.in_universe(v_steward_a, v_client, v_issuer) THEN RAISE EXCEPTION 'Fund A''s steward does not see the issuer upstream'; END IF;
    IF ops.in_universe(v_steward_a, v_client, v_pos_b) THEN RAISE EXCEPTION 'Fund A''s steward reaches Fund B''s position'; END IF;
    IF ops.in_universe(v_steward_a, v_client, v_fund_b) THEN RAISE EXCEPTION 'Fund A''s steward reaches Fund B'; END IF;
    RAISE NOTICE 'ok: a fund''s steward has its positions and cash flows, sees their securities and issuers upstream, and not another fund''s';

    -- Routing follows coverage only: nobody covers the security yet.
    SELECT array_agg(p.user_id) INTO v_people FROM ops.responsible_people(v_client, ARRAY[v_security]) AS p;
    IF v_people IS NOT NULL THEN RAISE EXCEPTION 'the security is routed to fund stewards %', v_people; END IF;
    SELECT array_agg(p.user_id) INTO v_people FROM ops.responsible_people(v_client, ARRAY[v_pos_b]) AS p;
    IF v_people IS DISTINCT FROM ARRAY[v_steward_b] THEN RAISE EXCEPTION 'Fund B''s position is routed to %', v_people; END IF;
    SELECT array_agg(p.user_id) INTO v_people FROM ops.responsible_people(v_client, ARRAY[v_fund_a]) AS p;
    IF v_people IS DISTINCT FROM ARRAY[v_steward_a] THEN RAISE EXCEPTION 'Fund A is routed to %', v_people; END IF;
    -- Someone named on the issuer covers its security; the nearest assignment still wins for a position.
    INSERT INTO ops.responsibilities (client_id, subject_type, entity_id, include_children, user_id) VALUES (v_client, 'ENTITY', v_issuer, TRUE, v_master);
    SELECT array_agg(p.user_id) INTO v_people FROM ops.responsible_people(v_client, ARRAY[v_security]) AS p;
    IF v_people IS DISTINCT FROM ARRAY[v_master] THEN RAISE EXCEPTION 'with the issuer assigned, the security is routed to %', v_people; END IF;
    SELECT array_agg(p.user_id) INTO v_people FROM ops.responsible_people(v_client, ARRAY[v_pos_a]) AS p;
    IF v_people IS DISTINCT FROM ARRAY[v_steward_a] THEN RAISE EXCEPTION 'Fund A''s position is routed to %', v_people; END IF;
    DELETE FROM ops.responsibilities WHERE entity_id = v_issuer;
    RAISE NOTICE 'ok: reviews go to whoever covers a record, nearest first, not to the funds downstream of it';

    -- The universe as a set, signed in as Fund A's steward.
    PERFORM set_config('request.jwt.claim.sub', v_steward_a::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward_a, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);
    SELECT array_agg(u.entity_id ORDER BY u.entity_id) INTO v_ids FROM public.universe_records() AS u
        WHERE u.relation = 'COVERED' AND u.reason = 'RESPONSIBLE' AND u.root_entity_id = v_fund_a;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_fund_a, v_pos_a, v_cashflow]) AS x) THEN
        RAISE EXCEPTION 'covered records for Fund A''s steward: %', v_ids;
    END IF;
    SELECT array_agg(u.entity_id ORDER BY u.entity_id) INTO v_ids FROM public.universe_records() AS u
        WHERE u.relation = 'UPSTREAM' AND u.root_entity_id = v_fund_a AND u.via_entity_id = v_pos_a;
    IF v_ids IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_security, v_issuer]) AS x) THEN
        RAISE EXCEPTION 'upstream records for Fund A''s steward: %', v_ids;
    END IF;
    IF EXISTS (SELECT 1 FROM public.universe_records() AS u WHERE u.entity_id IN (v_pos_b, v_fund_b)) THEN
        RAISE EXCEPTION 'universe_records for Fund A''s steward has Fund B''s records';
    END IF;
    IF EXISTS (SELECT 1 FROM public.universe_records('RECONCILIATION')) THEN
        RAISE EXCEPTION 'a data quality assignment shows up for reconciliation';
    END IF;
    IF (SELECT count(*) FROM public.universe_records('data_quality')) <> 5 THEN
        RAISE EXCEPTION 'the data quality universe is not the five records';
    END IF;
    RAISE NOTICE 'ok: universe_records lists covered and upstream records with where each was reached from, by activity';
END;
$$;
ROLLBACK;
