-- Shape facts (supabase/migrations/20270120100000_shape_facts.sql, docs/SURFACE_SHAPE.md).
-- Run by scripts/db-tests/shape-facts.ts against a database built from supabase/migrations and
-- the seed. Everything is rolled back; any failed check raises.
--
-- Checks: a fund's facts count its own and its sleeves' positions, the deals behind them and
-- their distinct strategies; a caller in another client gets nothing; a second ask reads the
-- kept answer; a new value changes the answer at once; a client's own definition replaces the
-- shared one for that client only; a past Knowledge date is answered live.
BEGIN;

CREATE FUNCTION pg_temp.sign_in(p_user UUID) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_user::TEXT, ''), TRUE);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN '' ELSE jsonb_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal2')::TEXT END, TRUE);
END $$;

CREATE FUNCTION pg_temp.facts(p_user UUID, p_entity UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL) RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE v JSONB;
BEGIN
    PERFORM pg_temp.sign_in(p_user);
    EXECUTE 'SET LOCAL ROLE authenticated';
    v := public.shape_facts(p_entity, 'FUND', CURRENT_DATE, p_knowledge);
    EXECUTE 'RESET ROLE';
    RETURN v;
END $$;

CREATE FUNCTION pg_temp.ent(p_client UUID, p_domain TEXT, p_code TEXT) RETURNS UUID
LANGUAGE sql AS $$
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (p_client, p_domain, p_code, p_code) RETURNING id
$$;

CREATE FUNCTION pg_temp.link(p_parent UUID, p_child UUID, p_code TEXT) RETURNS VOID
LANGUAGE sql AS $$
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from)
    SELECT p_parent, p_child, rt.relationship_name, p_code, TRUE, DATE '2020-01-01'
    FROM metadata_register.relationship_types rt WHERE rt.relationship_code = p_code
$$;

CREATE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value TEXT) RETURNS VOID
LANGUAGE sql AS $$
    INSERT INTO golden_master.entity_attribute_values (entity_id, attribute_id, source_id, golden_value, valid_from, valid_to, precedence_rank, client_id)
    SELECT p_entity, ar.id, (SELECT id FROM entity_instances.source_registry ORDER BY source_code LIMIT 1), p_value,
           DATE '2020-01-01', DATE '9999-12-31', 100, me.client_id
    FROM metadata_register.attribute_register ar, entity_instances.master_entities me
    WHERE ar.attribute_code = p_code AND me.id = p_entity
$$;

DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_user_a UUID := gen_random_uuid();
    v_user_b UUID := gen_random_uuid();
    v_role UUID;
    v_fund UUID; v_sleeve UUID;
    v_d1 UUID; v_d2 UUID; v_d3 UUID;
    v_t UUID; v_p UUID;
    v_facts JSONB;
    v_deals JSONB := '[{"relationship_code":"FUND_PARENT","direction":"DOWN","recursive":true,"self":true},{"relationship_code":"POSITION_FUND","direction":"UP"},{"relationship_code":"POSITION_TRANCHE","direction":"DOWN"},{"relationship_code":"TRANCHE_DEAL","direction":"DOWN"}]';
    v_positions JSONB := '[{"relationship_code":"FUND_PARENT","direction":"DOWN","recursive":true,"self":true},{"relationship_code":"POSITION_FUND","direction":"UP"}]';
    i INT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'SF_A', 'Shape A'), (v_b, 'SF_B', 'Shape B');
    INSERT INTO auth.users (id, email) VALUES (v_user_a, 'sf-a@example.test'), (v_user_b, 'sf-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_user_a, 'A', TRUE), (v_user_b, 'B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_a, v_user_a, TRUE), (v_b, v_user_b, TRUE);
    FOR i IN 1..2 LOOP
        INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (CASE i WHEN 1 THEN v_a ELSE v_b END, 'SF_READER', 'Reader') RETURNING id INTO v_role;
        INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_role, p.id FROM tenancy.permissions p WHERE p.permission_code = 'entity.read';
        INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (CASE i WHEN 1 THEN v_a ELSE v_b END, CASE i WHEN 1 THEN v_user_a ELSE v_user_b END, v_role);
    END LOOP;

    -- The shared definitions, as supabase/seed/shape_facts.sql writes them.
    DELETE FROM metadata_register.shape_facts WHERE client_id IS NULL AND domain_code = 'FUND';
    INSERT INTO metadata_register.shape_facts (domain_code, fact_code, fact_name, path, attribute_code, aggregate) VALUES
        ('FUND', 'POSITION_COUNT', 'Positions', v_positions, NULL, 'COUNT'),
        ('FUND', 'DEAL_COUNT', 'Deals', v_deals, NULL, 'COUNT'),
        ('FUND', 'STRATEGY_COUNT', 'Strategies', v_deals, 'DEAL_STRATEGY', 'COUNT_DISTINCT'),
        ('FUND', 'STRATEGIES', 'Strategies', v_deals, 'DEAL_STRATEGY', 'LIST'),
        ('FUND', 'SLEEVE_COUNT', 'Sleeves', '[{"relationship_code":"FUND_PARENT","direction":"DOWN"}]', NULL, 'COUNT');

    -- A fund with one sleeve. Two direct lending deals and one held only by the sleeve.
    v_fund := pg_temp.ent(v_a, 'FUND', 'SF-FUND');
    v_sleeve := pg_temp.ent(v_a, 'FUND', 'SF-SLEEVE');
    PERFORM pg_temp.link(v_fund, v_sleeve, 'FUND_PARENT');
    v_d1 := pg_temp.ent(v_a, 'DEAL', 'SF-D1'); PERFORM pg_temp.put(v_d1, 'DEAL_STRATEGY', 'DIRECT_LENDING');
    v_d2 := pg_temp.ent(v_a, 'DEAL', 'SF-D2'); PERFORM pg_temp.put(v_d2, 'DEAL_STRATEGY', 'DIRECT_LENDING');
    v_d3 := pg_temp.ent(v_a, 'DEAL', 'SF-D3');
    FOR i IN 1..3 LOOP
        v_t := pg_temp.ent(v_a, 'DEAL_TRANCHE', 'SF-T' || i);
        PERFORM pg_temp.link(v_t, CASE i WHEN 1 THEN v_d1 WHEN 2 THEN v_d2 ELSE v_d3 END, 'TRANCHE_DEAL');
        v_p := pg_temp.ent(v_a, 'POSITION', 'SF-P' || i);
        PERFORM pg_temp.link(v_p, CASE WHEN i = 3 THEN v_sleeve ELSE v_fund END, 'POSITION_FUND');
        PERFORM pg_temp.link(v_p, v_t, 'POSITION_TRANCHE');
    END LOOP;

    -- 1. Counts through the sleeve; the deal with no strategy is not a strategy.
    v_facts := pg_temp.facts(v_user_a, v_fund);
    IF (v_facts ->> 'POSITION_COUNT')::int <> 3 THEN RAISE EXCEPTION 'POSITION_COUNT %, expected 3 (own and sleeve)', v_facts; END IF;
    IF (v_facts ->> 'DEAL_COUNT')::int <> 3 THEN RAISE EXCEPTION 'DEAL_COUNT %, expected 3', v_facts; END IF;
    IF (v_facts ->> 'STRATEGY_COUNT')::int <> 1 THEN RAISE EXCEPTION 'STRATEGY_COUNT %, expected 1', v_facts; END IF;
    IF v_facts ->> 'STRATEGIES' <> 'DIRECT_LENDING' THEN RAISE EXCEPTION 'STRATEGIES %', v_facts; END IF;
    IF (v_facts ->> 'SLEEVE_COUNT')::int <> 1 THEN RAISE EXCEPTION 'SLEEVE_COUNT %', v_facts; END IF;
    RAISE NOTICE 'ok: a fund counts its own and its sleeves'' positions, deals and strategies';

    -- 2. Another client sees nothing of it.
    IF pg_temp.facts(v_user_b, v_fund) <> '{}'::jsonb THEN RAISE EXCEPTION 'a caller in another client got facts'; END IF;
    RAISE NOTICE 'ok: a caller who cannot read the fund gets no facts';

    -- 3. The second ask is kept; a new value changes the answer at once.
    UPDATE kept.answers SET result = result || '{"KEPT_MARK": true}'::jsonb WHERE cache_key LIKE 'shape_facts:%';
    IF NOT (pg_temp.facts(v_user_a, v_fund) ? 'KEPT_MARK') THEN RAISE EXCEPTION 'the second ask was worked out again'; END IF;
    PERFORM pg_temp.put(v_d3, 'DEAL_STRATEGY', 'REAL_ESTATE_CREDIT');
    v_facts := pg_temp.facts(v_user_a, v_fund);
    IF v_facts ? 'KEPT_MARK' THEN RAISE EXCEPTION 'a new value did not refresh the kept answer'; END IF;
    IF (v_facts ->> 'STRATEGY_COUNT')::int <> 2 THEN RAISE EXCEPTION 'STRATEGY_COUNT % after a new strategy, expected 2', v_facts; END IF;
    IF v_facts ->> 'STRATEGIES' <> 'DIRECT_LENDING,REAL_ESTATE_CREDIT' THEN RAISE EXCEPTION 'STRATEGIES % after a new strategy', v_facts; END IF;
    RAISE NOTICE 'ok: kept until a value it read changes';

    -- 4. A client's own definition replaces the shared one, for that client only.
    INSERT INTO metadata_register.shape_facts (client_id, domain_code, fact_code, fact_name, path, aggregate)
    VALUES (v_a, 'FUND', 'POSITION_COUNT', 'Own positions only', '[{"relationship_code":"POSITION_FUND","direction":"UP"}]', 'COUNT');
    v_facts := pg_temp.facts(v_user_a, v_fund);
    IF (v_facts ->> 'POSITION_COUNT')::int <> 2 THEN RAISE EXCEPTION 'POSITION_COUNT % with the client''s own definition, expected 2', v_facts; END IF;
    RAISE NOTICE 'ok: a client''s own definition replaces the shared one';

    -- 5. A past Knowledge date is answered live: nothing was known then.
    v_facts := pg_temp.facts(v_user_a, v_fund, now() - interval '1 day');
    IF (v_facts ->> 'POSITION_COUNT')::int <> 0 THEN RAISE EXCEPTION 'POSITION_COUNT % as known yesterday, expected 0', v_facts; END IF;
    RAISE NOTICE 'ok: a past Knowledge date reads what was known then';
END $$;

ROLLBACK;
