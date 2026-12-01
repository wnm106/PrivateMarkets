-- An agent's track record, the precedents it is given, and the autonomy it earns.
-- Run by scripts/db-tests/agent-autonomy.ts against a database built from
-- supabase/migrations. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20261129200000_agent_track_record_and_autonomy.sql.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_ada UUID := gen_random_uuid();   -- manages agents, reviews, writes: grants autonomy
    v_bob UUID := gen_random_uuid();   -- starts runs
    v_cy UUID := gen_random_uuid();    -- reviews only
    v_admin_role UUID;
    v_review_role UUID;
    v_wf UUID;
    v_ver UUID;
    v_run UUID;
    v_i INTEGER;
    v_record JSONB;
    v_tool JSONB;
    v_result JSONB;
    v_grant JSONB;
    v_proposal JSONB;
    v_review ops.workflow_reviews;
    v_failed BOOLEAN;
    v_routing JSONB := '{"separateReviewer": true, "approvals": 1}';
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'AUTONOMY_TEST', 'Autonomy test');
    INSERT INTO auth.users (id, email) VALUES (v_ada, 'ada@example.test'), (v_bob, 'bob@example.test'), (v_cy, 'cy@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES (v_ada, 'Ada', TRUE), (v_bob, 'Bob', TRUE), (v_cy, 'Cy', TRUE)
        ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id, is_active) VALUES (v_client, v_ada, TRUE), (v_client, v_bob, TRUE), (v_client, v_cy, TRUE);
    SELECT id INTO v_admin_role FROM tenancy.roles WHERE role_code = 'CLIENT_ADMIN' AND client_id IS NULL;
    INSERT INTO tenancy.roles (client_id, role_code, role_name) VALUES (v_client, 'AUT_REVIEWER', 'Reviewer') RETURNING id INTO v_review_role;
    INSERT INTO tenancy.role_permissions (role_id, permission_id) SELECT v_review_role, id FROM tenancy.permissions WHERE permission_code = 'workflow.review';
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_client, v_ada, v_admin_role), (v_client, v_cy, v_review_role);
    INSERT INTO ops.agents (client_id, agent_code, agent_name) VALUES (v_client, 'TEST_FIXER', 'Test fixer');

    INSERT INTO ops.workflows (client_id, workflow_code, workflow_name) VALUES (v_client, 'AUT_CLEANUP', 'Cleanup') RETURNING id INTO v_wf;
    INSERT INTO ops.workflow_versions (workflow_id, version, graph) VALUES (v_wf, 1, '{"nodes":[],"edges":[]}') RETURNING id INTO v_ver;

    -- 19 changes approved as proposed, one edited, one rejected with a note.
    FOR v_i IN 1..21 LOOP
        INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, started_by)
            VALUES (v_client, v_wf, v_ver, 1, 'SUCCEEDED', v_bob) RETURNING id INTO v_run;
        INSERT INTO ops.workflow_reviews (run_id, client_id, node_id, title, proposal, status, decision, decided_by, decided_at)
        VALUES (v_run, v_client, 'review', 'Review',
            jsonb_build_object('agent', jsonb_build_object('code', 'TEST_FIXER', 'name', 'Test fixer'), 'items', jsonb_build_array(jsonb_build_object(
                'id', 'c1', 'tool', 'set_attribute_value', 'action', 'UPDATE', 'confidence', 'HIGH',
                'summary', format('Set sector on record %s', v_i), 'args', jsonb_build_object('value', 'Tech'),
                'target', jsonb_build_object('kind', 'Fund', 'label', format('FUND%s', v_i), 'entityId', format('e-%s', v_i))))),
            CASE WHEN v_i = 21 THEN 'REJECTED' ELSE 'APPROVED' END,
            CASE
                WHEN v_i = 20 THEN '{"items": {"c1": {"decision": "APPROVE", "args": {"value": "Technology"}}}}'::jsonb
                WHEN v_i = 21 THEN '{"items": {"c1": {"decision": "REJECT"}}, "note": "Sector comes from the administrator, not the website"}'::jsonb
                ELSE '{"items": {"c1": {"decision": "APPROVE"}}}'::jsonb
            END,
            v_cy, NOW() - make_interval(days => 22 - v_i));
    END LOOP;

    -- Signed in as Ada.
    PERFORM set_config('request.jwt.claim.sub', v_ada::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ada, 'role', 'authenticated')::TEXT, TRUE);

    v_record := public.agent_track_record(v_client, 'test_fixer', 90);
    SELECT t INTO v_tool FROM jsonb_array_elements(v_record -> 'tools') AS t WHERE t ->> 'tool' = 'set_attribute_value';
    IF (v_tool ->> 'decided')::int <> 21 OR (v_tool ->> 'approved')::int <> 19 OR (v_tool ->> 'edited')::int <> 1 OR (v_tool ->> 'rejected')::int <> 1 THEN
        RAISE EXCEPTION 'wrong tool record %', v_tool;
    END IF;
    IF (v_tool ->> 'approvalRate')::numeric <> round(19::numeric / 21, 4) THEN RAISE EXCEPTION 'wrong rate %', v_tool ->> 'approvalRate'; END IF;
    -- 90.5% is under the default 95%, so the tool is not earned yet.
    IF (v_tool ->> 'earned')::boolean THEN RAISE EXCEPTION 'earned at 90 percent'; END IF;
    IF v_tool ->> 'earnedReason' <> '90.5% of its set_attribute_value changes were approved as proposed; the grant needs 95.0%' THEN
        RAISE EXCEPTION 'wrong earned reason %', v_tool ->> 'earnedReason';
    END IF;
    IF jsonb_array_length(v_record -> 'recentCorrections') <> 2 THEN RAISE EXCEPTION 'wrong corrections %', v_record -> 'recentCorrections'; END IF;
    IF NOT (v_record ->> 'canGrant')::boolean THEN RAISE EXCEPTION 'Ada cannot grant'; END IF;
    RAISE NOTICE 'ok: the track record counts approved, edited and rejected changes per tool';

    -- A deletion is never granted.
    v_failed := FALSE;
    BEGIN
        PERFORM public.agent_autonomy_grant(v_client, 'TEST_FIXER', ARRAY['delete_entity']);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a deletion was granted'; END IF;

    v_grant := public.agent_autonomy_grant(v_client, 'TEST_FIXER', ARRAY['set_attribute_value'], 20, 0.90, 90, 10, 'Sector fixes');
    IF v_grant ->> 'agentCode' <> 'TEST_FIXER' OR v_grant ->> 'grantedByName' <> 'Ada' OR v_grant ->> 'blocker' IS NOT NULL THEN
        RAISE EXCEPTION 'wrong grant %', v_grant;
    END IF;
    RAISE NOTICE 'ok: a grant names its maker and refuses deletions';

    -- Someone who only reviews cannot grant.
    PERFORM set_config('request.jwt.claim.sub', v_cy::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_cy, 'role', 'authenticated')::TEXT, TRUE);
    v_failed := FALSE;
    BEGIN
        PERFORM public.agent_autonomy_grant(v_client, 'TEST_FIXER', ARRAY['set_attribute_value']);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a reviewer granted autonomy'; END IF;
    RAISE NOTICE 'ok: only someone who manages agents, reviews and writes can grant';

    -- The worker.
    PERFORM set_config('request.jwt.claim.sub', '', TRUE);
    PERFORM set_config('request.jwt.claims', '{"role": "service_role"}', TRUE);

    v_result := public.workflow_worker_agent_precedents(v_client, 'TEST_FIXER', ARRAY['e-21'], 5);
    IF jsonb_array_length(v_result) <> 2 OR v_result -> 0 ->> 'entityId' <> 'e-21' OR NOT (v_result -> 0 ->> 'sameRecord')::boolean
       OR v_result -> 0 ->> 'note' <> 'Sector comes from the administrator, not the website' OR v_result -> 1 ->> 'outcome' <> 'EDITED' THEN
        RAISE EXCEPTION 'wrong precedents %', v_result;
    END IF;
    RAISE NOTICE 'ok: precedents put the run''s own records first and carry the reviewer''s note';

    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, started_by)
        VALUES (v_client, v_wf, v_ver, 1, 'RUNNING', v_bob) RETURNING id INTO v_run;

    -- One change it was not confident about: a person reviews them all, and each says why.
    v_proposal := jsonb_build_object('agent', jsonb_build_object('code', 'TEST_FIXER'), 'items', jsonb_build_array(
        jsonb_build_object('id', 'a', 'tool', 'set_attribute_value', 'action', 'UPDATE', 'confidence', 'HIGH', 'args', '{}'::jsonb),
        jsonb_build_object('id', 'b', 'tool', 'set_attribute_value', 'action', 'UPDATE', 'confidence', 'MEDIUM', 'args', '{}'::jsonb)));
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    IF v_result -> 'review' <> 'null'::jsonb OR NOT (v_result -> 'verdicts' -> 'a' ->> 'eligible')::boolean
       OR (v_result -> 'verdicts' -> 'b' ->> 'eligible')::boolean OR v_result ->> 'reason' <> 'Not every change is one the agent has earned' THEN
        RAISE EXCEPTION 'wrong mixed verdict %', v_result;
    END IF;
    IF EXISTS (SELECT 1 FROM ops.workflow_reviews WHERE run_id = v_run) THEN RAISE EXCEPTION 'a mixed proposal opened a review'; END IF;

    -- A review that needs two approvals always waits for people.
    v_proposal := jsonb_build_object('agent', jsonb_build_object('code', 'TEST_FIXER'), 'items', jsonb_build_array(
        jsonb_build_object('id', 'a', 'tool', 'set_attribute_value', 'action', 'UPDATE', 'confidence', 'HIGH', 'args', '{}'::jsonb)));
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, '{"approvals": 2}');
    IF v_result -> 'review' <> 'null'::jsonb OR v_result ->> 'reason' <> 'This review needs more than one approval' THEN RAISE EXCEPTION 'two approvals were skipped %', v_result; END IF;
    RAISE NOTICE 'ok: an unconfident change or a two-person review keeps every change with a person';

    -- Every change earned: approved in Ada's name, without waiting.
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    SELECT * INTO v_review FROM ops.workflow_reviews WHERE run_id = v_run AND node_id = 'review';
    IF NOT FOUND OR v_review.status <> 'APPROVED' OR v_review.decided_by <> v_ada OR v_review.decision -> 'items' -> 'a' ->> 'decision' <> 'APPROVE'
       OR jsonb_typeof(v_review.decision -> 'autonomy') <> 'object' THEN
        RAISE EXCEPTION 'not approved by the grant: %', v_result;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ops.workflow_events WHERE run_id = v_run AND event_type = 'review.autonomous') THEN RAISE EXCEPTION 'no review.autonomous event'; END IF;
    -- Asking again does not decide it a second time.
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    IF v_result ->> 'reason' <> 'The review already exists' THEN RAISE EXCEPTION 'decided twice %', v_result; END IF;
    RAISE NOTICE 'ok: when every change is earned the review is approved in the grantor''s name and logged';

    -- What a grant approved is not counted toward earning more.
    PERFORM set_config('request.jwt.claim.sub', v_ada::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_ada, 'role', 'authenticated')::TEXT, TRUE);
    v_record := public.agent_track_record(v_client, 'TEST_FIXER', 90);
    SELECT t INTO v_tool FROM jsonb_array_elements(v_record -> 'tools') AS t WHERE t ->> 'tool' = 'set_attribute_value';
    IF (v_tool ->> 'decided')::int <> 21 OR (v_tool ->> 'byGrant')::int <> 1 THEN RAISE EXCEPTION 'grant approvals were counted %', v_tool; END IF;
    RAISE NOTICE 'ok: autonomy is earned from people''s decisions only';

    -- The grantor started the run and the review keeps the starter apart.
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status, started_by)
        VALUES (v_client, v_wf, v_ver, 1, 'RUNNING', v_ada) RETURNING id INTO v_run;
    PERFORM set_config('request.jwt.claims', '{"role": "service_role"}', TRUE);
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    IF v_result -> 'review' <> 'null'::jsonb OR v_result ->> 'reason' NOT LIKE 'The person who granted autonomy started this run%' THEN
        RAISE EXCEPTION 'the starter approved their own run %', v_result;
    END IF;

    -- The grantor loses the right to write: the grant stops approving.
    DELETE FROM tenancy.user_roles WHERE client_id = v_client AND user_id = v_ada;
    INSERT INTO tenancy.user_roles (client_id, user_id, role_id) VALUES (v_client, v_ada, v_review_role);
    UPDATE ops.workflow_runs SET started_by = v_bob WHERE id = v_run;
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    IF v_result -> 'review' <> 'null'::jsonb OR v_result ->> 'reason' <> 'The person who granted autonomy no longer holds entity.write' THEN
        RAISE EXCEPTION 'a grantor without entity.write still approved %', v_result;
    END IF;
    RAISE NOTICE 'ok: the grantor must still be able to make the change, and not have started the run';

    -- Revoked: nothing is approved.
    PERFORM set_config('request.jwt.claim.sub', v_cy::TEXT, TRUE);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_cy, 'role', 'authenticated')::TEXT, TRUE);
    v_grant := public.agent_autonomy_revoke(v_client, 'TEST_FIXER', 'Testing');
    IF v_grant ->> 'revokedAt' IS NULL THEN RAISE EXCEPTION 'not revoked %', v_grant; END IF;
    PERFORM set_config('request.jwt.claims', '{"role": "service_role"}', TRUE);
    v_result := public.workflow_worker_review_autonomy(v_run, 'review', 'Review', '', 'Summary', v_proposal, v_routing);
    IF v_result ->> 'reason' <> 'The agent has no autonomy here' THEN RAISE EXCEPTION 'a revoked grant still approved %', v_result; END IF;
    RAISE NOTICE 'ok: any reviewer can revoke, and a revoked grant approves nothing';
END $$;
ROLLBACK;
