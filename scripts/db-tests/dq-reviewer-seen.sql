-- What the data quality reviewer has been given, so a full pass sends only what is new.
-- Run by scripts/db-tests/dq-reviewer-seen.ts against a database built from
-- supabase/migrations and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270460100000_dq_reviewer_seen.sql.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_ana UUID := gen_random_uuid();    -- works in v_client
    v_bo UUID := gen_random_uuid();     -- works in v_client, did not start the run
    v_out UUID := gen_random_uuid();    -- in v_other only
    v_workflow UUID;
    v_version UUID;
    v_pass UUID := gen_random_uuid();
    v_run UUID;
    v_failed_run UUID;
    v_plain_run UUID;
    v_e1 UUID := gen_random_uuid();
    v_e2 UUID := gen_random_uuid();
    v_seen JSONB;
    v_ids UUID[];
    v_n INTEGER;
    v_failed BOOLEAN;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'DQRS_HOME', 'Reviewer memory home'), (v_other, 'DQRS_OTHER', 'Reviewer memory other');
    INSERT INTO auth.users (id, email) VALUES (v_ana, 'ana-rs@example.test'), (v_bo, 'bo-rs@example.test'), (v_out, 'out-rs@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active, is_tenant_admin) VALUES (v_ana, 'Ana', TRUE, FALSE), (v_bo, 'Bo', TRUE, FALSE), (v_out, 'Out', TRUE, FALSE)
        ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, is_active = TRUE, is_tenant_admin = FALSE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_ana, TRUE), (v_client, v_bo, TRUE), (v_other, v_out, TRUE);

    INSERT INTO ops.workflows (client_id, workflow_code, workflow_name, published_version, latest_version) VALUES (v_client, 'DQ_REVIEW', 'Data quality review', 1, 1) RETURNING id INTO v_workflow;
    INSERT INTO ops.workflow_versions (workflow_id, version, graph) VALUES (v_workflow, 1, '{"nodes":[],"edges":[]}') RETURNING id INTO v_version;
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, input, started_by)
    VALUES (v_client, v_workflow, v_version, 1, 'WAITING', jsonb_build_object('groups', '["RULE:COST:POSITION"]'::jsonb, 'pass', jsonb_build_object('id', v_pass, 'run', 2, 'of', 2)), v_ana)
    RETURNING id INTO v_run;
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, input, started_by)
    VALUES (v_client, v_workflow, v_version, 1, 'FAILED', jsonb_build_object('pass', jsonb_build_object('id', gen_random_uuid(), 'run', 1, 'of', 1)), v_ana)
    RETURNING id INTO v_failed_run;
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, input, started_by)
    VALUES (v_client, v_workflow, v_version, 1, 'SUCCEEDED', '{"groups":["RULE:COST:POSITION"]}', v_ana)
    RETURNING id INTO v_plain_run;

    -- Ana, who started the run, records what it was given; a repeated record keeps one row.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_n := public.dq_reviewer_mark_seen(v_run, jsonb_build_array(
        jsonb_build_object('groupKey', 'rule:cost:position', 'entityId', v_e1, 'valueHash', 'aa:1'),
        jsonb_build_object('groupKey', 'RULE:COST:POSITION', 'entityId', v_e1, 'valueHash', 'aa:1'),
        jsonb_build_object('groupKey', 'MISSING:CCY:POSITION', 'entityId', v_e2, 'valueHash', 'BLANK'),
        jsonb_build_object('groupKey', 'RULE:COST:POSITION', 'entityId', 'not-an-id')));
    IF v_n <> 2 THEN RAISE EXCEPTION 'expected 2 rows recorded, got %', v_n; END IF;
    SELECT count(*) INTO v_n FROM data_quality.reviewer_seen WHERE client_id = v_client AND pass_id = v_pass AND pass_run = 2 AND run_id = v_run;
    IF v_n <> 2 THEN RAISE EXCEPTION 'rows not kept with the pass and run: %', v_n; END IF;
    RAISE NOTICE 'ok: the person who started a pass run records what it was given, once per group and record';

    v_ids := public.dq_reviewer_pass_records(v_pass, 2, 'rule:cost:position');
    IF v_ids IS DISTINCT FROM ARRAY[v_e1] THEN RAISE EXCEPTION 'pass records wrong: %', v_ids; END IF;
    v_ids := public.dq_reviewer_pass_records(v_pass, 1, 'RULE:COST:POSITION');
    IF cardinality(v_ids) <> 0 THEN RAISE EXCEPTION 'another run of the pass got records: %', v_ids; END IF;
    v_seen := public.dq_reviewer_seen(v_client);
    IF jsonb_array_length(v_seen) <> 2 OR NOT v_seen @> jsonb_build_array(jsonb_build_object('groupKey', 'RULE:COST:POSITION', 'entityId', v_e1, 'valueHash', 'aa:1')) THEN
        RAISE EXCEPTION 'seen wrong: %', v_seen;
    END IF;
    RAISE NOTICE 'ok: a run reads what it was given, and the client reads what the reviewer has seen';

    -- Seeing a record again with a new value replaces the row.
    PERFORM public.dq_reviewer_mark_seen(v_run, jsonb_build_array(jsonb_build_object('groupKey', 'RULE:COST:POSITION', 'entityId', v_e1, 'valueHash', 'bb:2')));
    SELECT value_hash INTO STRICT v_seen FROM (SELECT to_jsonb(value_hash) AS value_hash FROM data_quality.reviewer_seen WHERE client_id = v_client AND entity_id = v_e1) AS x;
    IF v_seen <> '"bb:2"'::jsonb THEN RAISE EXCEPTION 'not replaced: %', v_seen; END IF;

    -- A run outside a pass, or one Ana did not start, is refused.
    v_failed := FALSE;
    BEGIN PERFORM public.dq_reviewer_mark_seen(v_plain_run, '[]'); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'recorded for a run outside a pass'; END IF;
    PERFORM set_config('request.jwt.claim.sub', v_bo::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_bo, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_reviewer_mark_seen(v_run, '[]'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'someone who did not start the run recorded for it'; END IF;
    RAISE NOTICE 'ok: only the person who started a pass run records for it';

    -- A failed run's records do not count as seen, so the next pass sends them again.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    INSERT INTO data_quality.reviewer_seen (client_id, group_key, entity_id, value_hash, pass_id, pass_run, run_id)
    VALUES (v_client, 'RULE:OTHER:POSITION', v_e2, 'cc:1', gen_random_uuid(), 1, v_failed_run);
    v_seen := public.dq_reviewer_seen(v_client);
    IF v_seen @> jsonb_build_array(jsonb_build_object('groupKey', 'RULE:OTHER:POSITION')) THEN RAISE EXCEPTION 'a failed run counted as seen: %', v_seen; END IF;
    RAISE NOTICE 'ok: a failed run''s records are not seen';

    -- Someone in another client sees nothing and records nothing.
    PERFORM set_config('request.jwt.claim.sub', v_out::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_out, 'role', 'authenticated')::TEXT, TRUE);
    IF jsonb_array_length(public.dq_reviewer_seen(v_client)) <> 0 THEN RAISE EXCEPTION 'another client read what the reviewer saw'; END IF;
    IF cardinality(public.dq_reviewer_pass_records(v_pass, 2, 'RULE:COST:POSITION')) <> 0 THEN RAISE EXCEPTION 'another client read a run''s records'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_reviewer_mark_seen(v_run, '[]'); EXCEPTION WHEN no_data_found THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client recorded for a run'; END IF;
    RAISE NOTICE 'ok: another client sees and records nothing';
END;
$$;
ROLLBACK;
