-- Accountable records: the nearest assignment wins, backups only when nobody
-- else is there, assignments for another activity do not count, and the data
-- quality reads narrow to the caller's records with p_mine. Also one person's
-- assignments, by name or through a role.
-- Run by scripts/db-tests/my-records.ts against a database built from
-- supabase/migrations. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261126130000_my_records_and_person_filter.sql.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_steward UUID := gen_random_uuid();
    v_typer UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_role_id UUID;
    v_role_code TEXT;
    v_fund UUID;
    v_position UUID;
    v_loose UUID;
    v_security UUID;
    v_ids UUID[];
    v_domains TEXT[];
    v_mine UUID[];
    v_report JSONB;
    v_count INTEGER;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'MY_RECORDS', 'My records');
    INSERT INTO auth.users (id, email) VALUES
        (v_steward, 'my-steward@example.test'), (v_typer, 'my-typer@example.test'), (v_other, 'my-other@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_steward, 'Steward', TRUE), (v_typer, 'Type steward', TRUE), (v_other, 'Other', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES
        (v_client, v_steward, TRUE), (v_client, v_typer, TRUE), (v_client, v_other, TRUE);
    SELECT ro.id, ro.role_code INTO v_role_id, v_role_code
    FROM tenancy.role_permissions AS rp
    JOIN tenancy.permissions AS pm ON pm.id = rp.permission_id
    JOIN tenancy.roles AS ro ON ro.id = rp.role_id
    WHERE pm.permission_code = 'entity.read' AND ro.client_id IS NULL
    ORDER BY ro.role_code LIMIT 1;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id)
    SELECT v_client, u.id, v_role_id FROM unnest(ARRAY[v_steward, v_typer]) AS u (id);

    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'FUND', 'MR-FUND', 'Fund') RETURNING id INTO v_fund;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'POSITION', 'MR-POS', 'Position in the fund') RETURNING id INTO v_position;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'POSITION', 'MR-LOOSE', 'Position in no fund') RETURNING id INTO v_loose;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name) VALUES (v_client, 'SECURITY', 'MR-SEC', 'Security') RETURNING id INTO v_security;
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
    VALUES (v_position, v_fund, 'POSITION_FUND', 'POSITION_FUND', DATE '2020-01-01');

    v_ids := ARRAY[v_fund, v_position, v_loose, v_security];
    v_domains := ARRAY['FUND', 'POSITION', 'POSITION', 'SECURITY'];

    -- The steward has the fund; the type steward has every position; the other
    -- person backs up the fund and does its reconciliation.
    INSERT INTO ops.responsibilities (client_id, subject_type, entity_id, activity_code, user_id, is_backup) VALUES
        (v_client, 'ENTITY', v_fund, 'DATA_QUALITY', v_steward, FALSE),
        (v_client, 'ENTITY', v_fund, NULL, v_other, TRUE),
        (v_client, 'ENTITY', v_security, 'RECONCILIATION', v_steward, FALSE);
    INSERT INTO ops.responsibilities (client_id, subject_type, domain_code, user_id) VALUES (v_client, 'DOMAIN', 'POSITION', v_typer);

    SELECT array_agg(x ORDER BY x) INTO v_mine FROM ops.accountable_records(v_client, v_steward, v_ids, v_domains, 'DATA_QUALITY') AS x;
    IF v_mine IS DISTINCT FROM (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[v_fund, v_position]) AS x) THEN
        RAISE EXCEPTION 'the steward is accountable for %', v_mine;
    END IF;
    SELECT array_agg(x ORDER BY x) INTO v_mine FROM ops.accountable_records(v_client, v_typer, v_ids, v_domains, 'DATA_QUALITY') AS x;
    IF v_mine IS DISTINCT FROM ARRAY[v_loose] THEN
        RAISE EXCEPTION 'a nearer assignment did not take the position from the type steward: %', v_mine;
    END IF;
    IF EXISTS (SELECT 1 FROM ops.accountable_records(v_client, v_other, v_ids, v_domains, 'DATA_QUALITY')) THEN
        RAISE EXCEPTION 'a backup is accountable while somebody else is there';
    END IF;
    IF NOT v_security = ANY (ARRAY(SELECT ops.accountable_records(v_client, v_steward, v_ids, v_domains, 'RECONCILIATION'))) THEN
        RAISE EXCEPTION 'the reconciliation assignment is not read for reconciliation';
    END IF;
    RAISE NOTICE 'ok: nearest assignment wins, backups wait, and another activity does not count';

    -- Signed in as the steward.
    PERFORM set_config('request.jwt.claim.sub', v_steward::TEXT, TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_steward, 'role', 'authenticated', 'aal', 'aal2')::TEXT, TRUE);

    v_report := public.data_quality_dashboard(NULL, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY['entities']::text[]);
    IF (v_report -> 'summary' ->> 'entityCount')::int <> 4 THEN
        RAISE EXCEPTION 'all records: %', v_report -> 'summary' ->> 'entityCount';
    END IF;
    v_report := public.data_quality_dashboard(NULL, CURRENT_DATE, CURRENT_DATE, NULL, NULL, ARRAY['entities']::text[], TRUE);
    IF (v_report -> 'summary' ->> 'entityCount')::int <> 2 THEN
        RAISE EXCEPTION 'my records: %', v_report -> 'summary' ->> 'entityCount';
    END IF;
    v_report := public.data_quality_dashboard('SECURITY', CURRENT_DATE, CURRENT_DATE, NULL, NULL, NULL, TRUE);
    IF (v_report -> 'summary' ->> 'entityCount')::int <> 0 THEN
        RAISE EXCEPTION 'my securities for data quality: %', v_report -> 'summary' ->> 'entityCount';
    END IF;
    PERFORM public.stale_attributes(NULL, 30, CURRENT_DATE, NULL, NULL, TRUE);
    PERFORM public.dq_availability_detail('NO_SUCH_ATTRIBUTE', NULL, CURRENT_DATE, CURRENT_DATE, NULL, NULL, TRUE);
    RAISE NOTICE 'ok: the data quality reads narrow to the caller''s records';

    SELECT count(*) INTO v_count FROM public.responsibilities_list(NULL, NULL, FALSE, v_steward);
    IF v_count <> 2 THEN RAISE EXCEPTION 'the steward holds % assignments', v_count; END IF;
    INSERT INTO ops.responsibilities (client_id, subject_type, domain_code, role_code) VALUES (v_client, 'DOMAIN', 'FUND', v_role_code);
    SELECT count(*) INTO v_count FROM public.responsibilities_list(NULL, NULL, FALSE, v_steward);
    IF v_count <> 3 THEN RAISE EXCEPTION 'with a role assignment the steward holds %', v_count; END IF;
    SELECT count(*) INTO v_count FROM public.responsibilities_list(NULL, NULL, FALSE, v_other);
    IF v_count <> 1 THEN RAISE EXCEPTION 'a person without the role holds %', v_count; END IF;
    RAISE NOTICE 'ok: one person''s assignments, by name and through a role';
END;
$$;
ROLLBACK;
