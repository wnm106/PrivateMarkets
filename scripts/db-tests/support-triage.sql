-- The support agent's work on requests: which requests wait for it, how a pass is bound to the
-- session started for one request, and what a decision may change.
-- Run by scripts/db-tests/support-triage.ts against a database built from supabase/migrations and
-- the seed. Everything is rolled back; any failed check raises.
-- See supabase/migrations/20270601100000_support_triage.sql and docs/SUPPORT_AGENT.md.
BEGIN;
DO $$
DECLARE
    v_a UUID := gen_random_uuid();
    v_b UUID := gen_random_uuid();
    v_agent_a UUID := gen_random_uuid();
    v_agent_b UUID := gen_random_uuid();
    v_person_a UUID := gen_random_uuid();
    v_person_b UUID := gen_random_uuid();
    v_sess_a UUID := gen_random_uuid();
    v_sess_a2 UUID := gen_random_uuid();
    v_sess_b UUID := gen_random_uuid();
    v_sess_x UUID := gen_random_uuid();
    v_req_a ops.support_requests;
    v_req_b ops.support_requests;
    v_claim JSONB;
    v_claim_b JSONB;
    v_applied JSONB;
    v_failed BOOLEAN;
    v_count INTEGER;
    v_item JSONB;
    v_decision JSONB;
    v_msg ops.support_messages;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_a, 'ST_A', 'Triage Client A'), (v_b, 'ST_B', 'Triage Client B');
    INSERT INTO auth.users (id, email) VALUES
        (v_agent_a, 'support-agent.st-a@tapestrai.invalid'), (v_agent_b, 'support-agent.st-b@tapestrai.invalid'),
        (v_person_a, 'st-person-a@example.test'), (v_person_b, 'st-person-b@example.test');
    INSERT INTO tenancy.profiles (id, display_name, is_active) VALUES
        (v_agent_a, 'Support agent A', TRUE), (v_agent_b, 'Support agent B', TRUE),
        (v_person_a, 'Person A', TRUE), (v_person_b, 'Person B', TRUE)
        ON CONFLICT (id) DO UPDATE SET is_active = TRUE;
    INSERT INTO tenancy.client_users (client_id, user_id) VALUES (v_a, v_person_a), (v_b, v_person_b);
    PERFORM public.support_agent_account_set(v_a, v_agent_a);
    PERFORM public.support_agent_account_set(v_b, v_agent_b);

    INSERT INTO ops.support_requests (client_id, requested_by, title, body)
    VALUES (v_a, v_person_a, 'Cannot save a fund', 'Saving drops my second share class.') RETURNING * INTO v_req_a;
    INSERT INTO ops.support_requests (client_id, requested_by, title, body)
    VALUES (v_b, v_person_b, 'Where is the NAV report', 'I cannot find the NAV report.') RETURNING * INTO v_req_b;

    -- 1. Both new requests wait for the agent.
    IF NOT (public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref)))
       OR NOT (public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_b.id, 'clientId', v_b, 'ref', v_req_b.ref))) THEN
        RAISE EXCEPTION 'a new request is not waiting for the agent';
    END IF;
    RAISE NOTICE 'ok: a new request waits for the agent';

    -- 2. A pass is bound to a session started for that request in that client.
    INSERT INTO auth.sessions (id, user_id) VALUES (v_sess_a, v_agent_a), (v_sess_a2, v_agent_a), (v_sess_b, v_agent_b), (v_sess_x, v_agent_a);
    PERFORM public.support_agent_session_start(v_a, v_sess_a, v_req_a.ref, 'db test');
    PERFORM public.support_agent_session_start(v_a, v_sess_a2, 'SR-OTHER', 'db test');
    PERFORM public.support_agent_session_start(v_b, v_sess_b, v_req_b.ref, 'db test');

    v_failed := FALSE;
    BEGIN PERFORM public.support_triage_claim(v_req_a.id, v_sess_b);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'client B''s session claimed client A''s request'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_triage_claim(v_req_a.id, v_sess_a2);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a session for another request claimed this one'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_triage_claim(v_req_a.id, v_sess_x);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a session the platform did not start claimed a request'; END IF;
    RAISE NOTICE 'ok: a pass needs a session started for this client and this request';

    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    IF (v_claim ->> 'clientCode') <> 'ST_A' OR (v_claim ->> 'ref') <> v_req_a.ref THEN RAISE EXCEPTION 'claim gave %', v_claim; END IF;
    IF public.support_triage_claim(v_req_a.id, v_sess_a) ? 'triageId' THEN RAISE EXCEPTION 'a second pass started on a request already being read'; END IF;
    IF public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref)) THEN
        RAISE EXCEPTION 'a request being read is still listed as waiting';
    END IF;

    -- 3. A reply lands on the request the pass is for, written as the agent, formatted, with the status moved.
    v_decision := jsonb_build_object('outcome', 'REPLIED', 'messageText', 'Open Funds and press Save.', 'messageHtml', '<p>Open <strong>Funds</strong> and press Save.</p>',
                                     'summary', 'Matched the Funds guide.', 'confidence', 'HIGH',
                                     'filesRead', jsonb_build_array(jsonb_build_object('fileName', 'shot.png', 'how', 'image', 'bytes', 1200)));
    IF (v_claim ->> 'outsideReader')::BOOLEAN IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'the outside reader is on by default: %', v_claim; END IF;
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    IF (SELECT files_read -> 0 ->> 'fileName' FROM ops.support_triage WHERE id = (v_claim ->> 'triageId')::UUID) IS DISTINCT FROM 'shot.png' THEN
        RAISE EXCEPTION 'the files the pass read were not recorded';
    END IF;
    RAISE NOTICE 'ok: a pass records the files it read, and the outside reader is off by default';
    SELECT * INTO v_msg FROM ops.support_messages WHERE id = (v_applied ->> 'messageId')::UUID;
    IF v_msg.request_id <> v_req_a.id OR v_msg.author_kind <> 'AGENT' OR v_msg.author_id <> v_agent_a OR v_msg.body_html IS NULL THEN
        RAISE EXCEPTION 'the reply is not the agent''s on request A: %', to_jsonb(v_msg);
    END IF;
    IF (SELECT count(*) FROM ops.activity_events WHERE kind = 'SUPPORT_REPLY' AND subject_id = v_req_a.id AND recipients = ARRAY[v_person_a]) <> 1 THEN
        RAISE EXCEPTION 'the person was not told of the agent''s reply';
    END IF;
    IF EXISTS (SELECT 1 FROM ops.job_runs WHERE job_type = 'notify.deliver' AND client_id = v_b) THEN RAISE EXCEPTION 'a notice was queued for the wrong client'; END IF;
    IF NOT EXISTS (SELECT 1 FROM ops.job_runs WHERE job_type = 'notify.deliver' AND client_id = v_a) THEN RAISE EXCEPTION 'the notice was not queued'; END IF;
    RAISE NOTICE 'ok: the person is emailed when the agent answers';
    IF (SELECT status FROM ops.support_requests WHERE id = v_req_a.id) <> 'ANSWERED' THEN RAISE EXCEPTION 'the request is not Answered'; END IF;
    IF EXISTS (SELECT 1 FROM ops.support_messages WHERE request_id = v_req_b.id) THEN RAISE EXCEPTION 'a reply reached client B''s request'; END IF;
    IF public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref)) THEN
        RAISE EXCEPTION 'the agent''s own reply put the request back in the queue';
    END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    EXCEPTION WHEN OTHERS THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a pass applied twice'; END IF;
    RAISE NOTICE 'ok: a reply lands on its own request as the agent, and does not requeue it';

    -- 4. A client reply queues it again; an ask waits on the client.
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'It still fails.', clock_timestamp());
    IF NOT (public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref))) THEN
        RAISE EXCEPTION 'a client reply did not queue the request';
    END IF;
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID,
        jsonb_build_object('outcome', 'ASKED', 'messageText', 'Which fund were you saving?', 'messageHtml', '<p>Which fund were you saving?</p>', 'summary', 'Ambiguous.', 'confidence', 'MEDIUM'), 'test-model');
    IF (SELECT status FROM ops.support_requests WHERE id = v_req_a.id) <> 'WAITING_ON_CLIENT' THEN RAISE EXCEPTION 'an ask did not set Waiting on client'; END IF;
    RAISE NOTICE 'ok: a client reply queues the request again, and an ask waits on the client';

    -- 5. A reply that arrives while the agent works is not answered over.
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'The Alpha fund.', clock_timestamp());
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'Also Beta.', clock_timestamp());
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    IF NOT v_applied ? 'skipped' THEN RAISE EXCEPTION 'an answer was posted over a newer client reply: %', v_applied; END IF;
    IF NOT (public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref))) THEN
        RAISE EXCEPTION 'a skipped pass dropped the request from the queue';
    END IF;
    RAISE NOTICE 'ok: a stale answer is skipped and the request stays queued';

    -- 6. Staff replying mid-pass stops the agent talking over them.
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, NULL, 'STAFF', 'Support here.', clock_timestamp());
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    IF NOT v_applied ? 'skipped' THEN RAISE EXCEPTION 'the agent answered over staff'; END IF;

    -- 7. A bug is logged for engineering with no client in the item, once per request.
    UPDATE ops.support_requests SET triaged_through = NULL WHERE id = v_req_a.id;
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    v_decision := jsonb_build_object('outcome', 'BUG_LOGGED', 'messageText', 'This looks like a bug and has been logged.', 'messageHtml', '<p>This looks like a bug and has been logged.</p>',
        'summary', 'Reproduced from the description.', 'confidence', 'HIGH',
        'workItem', jsonb_build_object('title', 'Saving a fund drops its second share class', 'brief', repeat('On the Funds page, choosing a fund with two share classes and pressing Save drops the second. ', 2)));
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    IF (v_applied ->> 'workItemRef') IS NULL OR (SELECT status FROM ops.support_requests WHERE id = v_req_a.id) <> 'FIX_IN_PROGRESS' THEN
        RAISE EXCEPTION 'a bug was not logged: %', v_applied;
    END IF;
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'Any news?', clock_timestamp());
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID, v_decision, 'test-model');
    SELECT count(*) INTO v_count FROM ops.support_work_items WHERE request_id = v_req_a.id;
    IF v_count <> 1 THEN RAISE EXCEPTION 'the same bug was queued % times', v_count; END IF;
    v_item := (public.support_work_items_queued(10)) -> 0;
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_item) k) IS DISTINCT FROM ARRAY['brief', 'id', 'kind', 'ref', 'title'] THEN
        RAISE EXCEPTION 'engineering is handed more than a ref, kind, title and brief: %', v_item;
    END IF;
    IF v_item::TEXT ~* 'ST_A|Triage Client|st-person' OR v_item::TEXT ~* (v_req_a.ref) THEN RAISE EXCEPTION 'a work item names the client or the request'; END IF;
    RAISE NOTICE 'ok: a bug is queued once, and engineering is handed no client';

    -- 8. A pull request shows on the request it came from.
    PERFORM public.support_work_item_set((v_item ->> 'id')::UUID, 'PR_OPEN', 'https://github.example/o/r/issues/1', 1, 'https://github.example/o/r/pull/2');
    IF (SELECT pr_url FROM ops.support_requests WHERE id = v_req_a.id) <> 'https://github.example/o/r/pull/2' THEN RAISE EXCEPTION 'the pull request did not reach the request'; END IF;
    IF (SELECT pr_url FROM ops.support_requests WHERE id = v_req_b.id) IS NOT NULL THEN RAISE EXCEPTION 'the pull request reached another request'; END IF;

    -- 9. Handing to the support team stops the agent until staff hand it back.
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'Another thing.', clock_timestamp());
    v_claim := public.support_triage_claim(v_req_a.id, v_sess_a);
    v_applied := public.support_triage_apply((v_claim ->> 'triageId')::UUID,
        jsonb_build_object('outcome', 'ESCALATED', 'messageText', 'I have passed this to our support team.', 'messageHtml', '<p>I have passed this to our support team.</p>', 'summary', 'Needs a person.', 'confidence', 'LOW'), 'test-model');
    IF (SELECT agent_mode FROM ops.support_requests WHERE id = v_req_a.id) <> 'HUMAN' THEN RAISE EXCEPTION 'escalating did not hand the request over'; END IF;
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, created_at) VALUES (v_req_a.id, v_person_a, 'PERSON', 'Hello?', clock_timestamp());
    IF public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_a.id, 'clientId', v_a, 'ref', v_req_a.ref)) THEN
        RAISE EXCEPTION 'the agent kept reading a request that went to the support team';
    END IF;
    RAISE NOTICE 'ok: an escalated request is left to the support team';

    -- 10. A failing pass is tried a few times, then left.
    v_claim_b := public.support_triage_claim(v_req_b.id, v_sess_b);
    PERFORM public.support_triage_fail((v_claim_b ->> 'triageId')::UUID, 'model down');
    PERFORM public.support_triage_claim(v_req_b.id, v_sess_b);
    PERFORM public.support_triage_fail((SELECT id FROM ops.support_triage WHERE request_id = v_req_b.id AND status = 'RUNNING'), 'model down');
    PERFORM public.support_triage_claim(v_req_b.id, v_sess_b);
    PERFORM public.support_triage_fail((SELECT id FROM ops.support_triage WHERE request_id = v_req_b.id AND status = 'RUNNING'), 'model down');
    IF public.support_triage_pending(100) @> jsonb_build_array(jsonb_build_object('requestId', v_req_b.id, 'clientId', v_b, 'ref', v_req_b.ref)) THEN
        RAISE EXCEPTION 'a request that failed three times is still queued';
    END IF;
    RAISE NOTICE 'ok: a failing request is retried a few times and then left';

    -- 11. The watch queues one run per waiting request, once.
    UPDATE ops.support_requests SET agent_mode = 'AUTO', triaged_through = NULL WHERE id = v_req_a.id;
    v_decision := public.job_run_support_watch();
    IF (v_decision ->> 'queued')::INTEGER < 1 THEN RAISE EXCEPTION 'the watch queued nothing: %', v_decision; END IF;
    IF (public.job_run_support_watch() ->> 'queued')::INTEGER <> 0 THEN RAISE EXCEPTION 'the watch queued a request twice'; END IF;
    IF NOT EXISTS (SELECT 1 FROM ops.job_runs WHERE job_type = 'support.triage' AND client_id = v_a AND payload ->> 'requestId' = v_req_a.id::TEXT) THEN
        RAISE EXCEPTION 'the run is not for the request''s client';
    END IF;
    RAISE NOTICE 'ok: the watch queues one run per waiting request, in its client';
END;
$$;

-- People and sign-ins cannot call any of it.
DO $$
DECLARE
    v_failed BOOLEAN;
BEGIN
    SET LOCAL ROLE authenticated;
    v_failed := FALSE;
    BEGIN PERFORM public.support_triage_apply(gen_random_uuid(), '{}'::JSONB, NULL);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a signed-in user can apply a decision'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_work_items_queued(1);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a signed-in user can read the engineering queue'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM 1 FROM ops.support_triage;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a signed-in user can read triage rows directly'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM public.support_agent_setting_set(gen_random_uuid(), TRUE);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a signed-in user can turn the outside reader on'; END IF;
    v_failed := FALSE;
    BEGIN PERFORM 1 FROM ops.support_agent_settings;
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE; END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a signed-in user can read the agent settings'; END IF;
    RESET ROLE;
    RAISE NOTICE 'ok: only the service role can run the agent''s work';
END;
$$;
ROLLBACK;
