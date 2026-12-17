-- The data profile: queueing one, storing its findings, deciding them and reading them.
-- Run by scripts/db-tests/dq-profile.ts against a database built from supabase/migrations
-- and the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270570100000_dq_data_profile.sql and docs/DATA_PATTERNS.md.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_ana UUID := gen_random_uuid();    -- data steward in v_client
    v_bo UUID := gen_random_uuid();     -- in v_client, no role
    v_out UUID := gen_random_uuid();    -- in v_other only
    v_role UUID;
    v_job UUID;
    v_out_json JSONB;
    v_finding_a JSONB := jsonb_build_object('key', 'goes_with:security:spread_bps:is_fixed_rate:true', 'kind', 'GOES_WITH', 'domainCode', 'SECURITY',
        'attributeCode', 'SPREAD_BPS', 'otherAttributeCode', 'IS_FIXED_RATE', 'label', 'Spread on fixed-rate securities', 'summary', 's',
        'expression', 'IS_FIXED_RATE IN (''true'') AND SPREAD_BPS IS NOT NULL', 'records', 8, 'population', 26, 'strength', 72.5,
        'members', '[{"id":"x","code":"A","name":"A","value":"450"}]'::jsonb, 'fingerprint', 'f1');
    v_finding_b JSONB := jsonb_build_object('key', 'OUTLIER:POSITION:MARK', 'kind', 'OUTLIER', 'domainCode', 'POSITION', 'attributeCode', 'MARK',
        'label', 'Mark far outside', 'summary', 's', 'records', 1, 'population', 40, 'strength', 50, 'fingerprint', 'f2');
    v_failed BOOLEAN;
    v_status TEXT;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'DQPF_HOME', 'Profile home'), (v_other, 'DQPF_OTHER', 'Profile other');
    INSERT INTO auth.users (id, email) VALUES (v_ana, 'ana-pf@example.test'), (v_bo, 'bo-pf@example.test'), (v_out, 'out-pf@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active, is_tenant_admin) VALUES (v_ana, 'Ana', TRUE, FALSE), (v_bo, 'Bo', TRUE, FALSE), (v_out, 'Out', TRUE, FALSE)
        ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, is_active = TRUE, is_tenant_admin = FALSE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_ana, TRUE), (v_client, v_bo, TRUE), (v_other, v_out, TRUE);
    SELECT id INTO STRICT v_role FROM tenancy.roles WHERE role_code = 'DATA_STEWARD' AND client_id IS NULL;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_client, v_ana, v_role);

    -- Ana asks for a profile; a second ask while it waits returns the same job.
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_out_json := public.dq_profile_request('2026-12-17', '2026-12-17T23:59:59Z');
    IF v_out_json ->> 'status' <> 'QUEUED' THEN RAISE EXCEPTION 'first request not queued: %', v_out_json; END IF;
    v_job := (v_out_json ->> 'jobRunId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM ops.job_runs WHERE id = v_job AND client_id = v_client AND job_type = 'dq.profile' AND payload ->> 'asOf' = '2026-12-17') THEN
        RAISE EXCEPTION 'job not queued for the client with its dates';
    END IF;
    v_out_json := public.dq_profile_request('2026-12-17', NULL);
    IF v_out_json ->> 'status' <> 'ALREADY_RUNNING' OR (v_out_json ->> 'jobRunId')::uuid <> v_job THEN RAISE EXCEPTION 'second request not folded in: %', v_out_json; END IF;
    RAISE NOTICE 'ok: one profile at a time per client, queued with the dates asked for';

    -- Only the running profile job stores a profile.
    v_failed := FALSE;
    BEGIN PERFORM public.dq_profile_save(NULL, jsonb_build_object('jobRunId', v_job, 'asOf', '2026-12-17'), jsonb_build_array(v_finding_a));
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'stored by a job that is not running'; END IF;
    UPDATE ops.job_runs SET status = 'RUNNING', started_at = NOW() WHERE id = v_job;
    v_out_json := public.dq_profile_save(NULL, jsonb_build_object('jobRunId', v_job, 'asOf', '2026-12-17', 'knowledge', '2026-12-17T23:59:59Z', 'records', 66,
        'coverage', '[{"domainCode":"SECURITY","records":26,"attributes":10,"measured":3,"unmeasured":7,"findings":1,"unmeasuredAttributes":[]}]'::jsonb), jsonb_build_array(v_finding_a, v_finding_b));
    IF (v_out_json ->> 'open')::int <> 2 THEN RAISE EXCEPTION 'expected 2 open findings, got %', v_out_json; END IF;
    v_out_json := public.dq_profile_findings();
    IF jsonb_array_length(v_out_json -> 'findings') <> 2 OR v_out_json -> 'findings' -> 0 ->> 'key' <> 'GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE'
       OR v_out_json -> 'run' ->> 'asOf' <> '2026-12-17' OR v_out_json -> 'job' ->> 'id' <> v_job::text THEN
        RAISE EXCEPTION 'findings read wrong: %', v_out_json;
    END IF;
    RAISE NOTICE 'ok: the running job stores the profile; findings read strongest first with the run and the job';

    -- Bo, without data quality management, cannot decide; Ana must say why.
    PERFORM set_config('request.jwt.claim.sub', v_bo::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_bo, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_profile_set_status('GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE', 'NORMAL', 'fine'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'decided without dq.manage'; END IF;
    PERFORM set_config('request.jwt.claim.sub', v_ana::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ana, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN PERFORM public.dq_profile_set_status('GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE', 'NORMAL', ' '); EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'marked normal without a reason'; END IF;
    v_out_json := public.dq_profile_set_status('goes_with:security:spread_bps:is_fixed_rate:true', 'NORMAL', 'Our fixed-rate notes are quoted as a spread over swaps');
    IF v_out_json ->> 'status' <> 'NORMAL' THEN RAISE EXCEPTION 'not marked normal: %', v_out_json; END IF;
    IF jsonb_array_length(public.dq_profile_findings('OPEN') -> 'findings') <> 1 OR jsonb_array_length(public.dq_profile_findings('NORMAL') -> 'findings') <> 1 THEN
        RAISE EXCEPTION 'open and normal lists wrong';
    END IF;
    RAISE NOTICE 'ok: only dq.manage decides, normal needs a reason, and the lists follow the status';

    -- The next profile: the normal finding found again at the same size stays normal; one not found is gone.
    v_out_json := public.dq_profile_save(NULL, jsonb_build_object('jobRunId', v_job, 'asOf', '2026-12-18'), jsonb_build_array(v_finding_a));
    SELECT status INTO v_status FROM data_quality.profile_findings WHERE client_id = v_client AND finding_key = 'GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE';
    IF v_status <> 'NORMAL' THEN RAISE EXCEPTION 'normal finding reopened at the same size: %', v_status; END IF;
    SELECT status INTO v_status FROM data_quality.profile_findings WHERE client_id = v_client AND finding_key = 'OUTLIER:POSITION:MARK';
    IF v_status <> 'GONE' THEN RAISE EXCEPTION 'finding not made again is %', v_status; END IF;
    -- Grown, it comes back open.
    PERFORM public.dq_profile_save(NULL, jsonb_build_object('jobRunId', v_job, 'asOf', '2026-12-19'), jsonb_build_array(v_finding_a || '{"records": 9}'::jsonb, v_finding_b));
    SELECT status INTO v_status FROM data_quality.profile_findings WHERE client_id = v_client AND finding_key = 'GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE';
    IF v_status <> 'OPEN' THEN RAISE EXCEPTION 'grown normal finding stayed %', v_status; END IF;
    SELECT status INTO v_status FROM data_quality.profile_findings WHERE client_id = v_client AND finding_key = 'OUTLIER:POSITION:MARK';
    IF v_status <> 'OPEN' THEN RAISE EXCEPTION 'gone finding found again is %', v_status; END IF;
    RAISE NOTICE 'ok: normal stays normal until it grows; a finding not made again is gone, and comes back open';

    -- Norms: shared and the client's own, never another client's.
    INSERT INTO data_quality.profile_norms (client_id, norm_code, norm_name, domain_code, expression, rationale)
    VALUES (NULL, 'DQPF_SHARED', 'Shared', 'SECURITY', 'SPREAD_BPS < 0', 'r'), (v_client, 'DQPF_OWN', 'Own', 'SECURITY', 'SPREAD_BPS > 5000', 'r'), (v_other, 'DQPF_THEIRS', 'Theirs', 'SECURITY', 'SPREAD_BPS > 1', 'r');
    v_out_json := public.dq_profile_norms();
    IF NOT (v_out_json @> '[{"code":"DQPF_SHARED"}]' AND v_out_json @> '[{"code":"DQPF_OWN","scope":"CLIENT"}]') OR v_out_json @> '[{"code":"DQPF_THEIRS"}]' THEN
        RAISE EXCEPTION 'norms wrong: %', v_out_json;
    END IF;

    -- Another client sees none of it, and cannot decide it.
    PERFORM set_config('request.jwt.claim.sub', v_out::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_out, 'role', 'authenticated')::TEXT, TRUE);
    v_out_json := public.dq_profile_findings('ALL');
    IF jsonb_array_length(v_out_json -> 'findings') <> 0 OR jsonb_typeof(v_out_json -> 'run') <> 'null' THEN RAISE EXCEPTION 'another client read the profile: %', v_out_json; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_profile_findings('ALL', v_client); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client named this client and read it'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.dq_profile_save(NULL, jsonb_build_object('jobRunId', v_job), '[]'); EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'another client stored a profile with this client''s job'; END IF;
    RAISE NOTICE 'ok: norms are shared and own only, and another client neither reads nor writes the profile';
END;
$$;
ROLLBACK;
