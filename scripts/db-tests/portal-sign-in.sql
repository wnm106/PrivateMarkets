-- Portal sign-in and file fields on "Ask for information".
-- Run by scripts/db-tests/portal-sign-in.ts against a database built from
-- supabase/migrations. Everything is rolled back; any failed check raises.
BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_wf UUID;
    v_ver UUID;
    v_run UUID;
    v_form JSONB;
    v_form_id UUID;
    v_token TEXT;
    v_open JSONB;
    v_out JSONB;
    v_session TEXT;
    v_target JSONB;
    v_doc UUID := gen_random_uuid();
    v_other UUID := gen_random_uuid();
    v_failed BOOLEAN;
    v_row ops.workflow_forms;
    v_code TEXT := '482913';
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'PORTAL_TEST', 'Portal test');
    INSERT INTO ops.workflows (client_id, workflow_code, workflow_name) VALUES (v_client, 'KYC_TEST', 'KYC test') RETURNING id INTO v_wf;
    INSERT INTO ops.workflow_versions (workflow_id, version, graph) VALUES (v_wf, 1, '{"nodes":[],"edges":[]}') RETURNING id INTO v_ver;
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status)
        VALUES (v_client, v_wf, v_ver, 1, 'WAITING') RETURNING id INTO v_run;

    -- A form sent outside with sign-in required.
    v_form := public.workflow_worker_form(v_run, 'ask', jsonb_build_object(
        'title', 'Identity documents', 'instructions', 'Upload a certified passport.',
        'external', TRUE, 'externalEmail', 'Anna@Example.test', 'signInRequired', TRUE,
        'fields', '[{"key":"passport","label":"Passport","type":"file","required":true},{"key":"name","label":"Full name","type":"text","required":true}]'::jsonb));
    v_form_id := (v_form ->> 'id')::uuid;
    v_token := v_form ->> 'token';
    IF v_token IS NULL OR (v_form ->> 'sign_in_required')::boolean IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'sign-in form not opened %', v_form; END IF;
    IF v_form ? 'code_hash' OR v_form ? 'session_hash' OR v_form ? 'token_hash' THEN RAISE EXCEPTION 'secrets returned %', v_form; END IF;

    -- A form kept inside the firm never requires sign-in, even when asked.
    v_out := public.workflow_worker_form(v_run, 'inside', '{"title":"Inside","signInRequired":true,"fields":[]}');
    IF (v_out ->> 'sign_in_required')::boolean THEN RAISE EXCEPTION 'an inside form required sign-in'; END IF;

    -- Before sign-in: only the head.
    v_open := public.workflow_portal_open(v_token, NULL);
    IF v_open ? 'fields' OR v_open ? 'instructions' THEN RAISE EXCEPTION 'fields shown before sign-in %', v_open; END IF;
    IF v_open ->> 'codeTo' <> 'a***@example.test' OR (v_open ->> 'signedIn')::boolean THEN RAISE EXCEPTION 'wrong head %', v_open; END IF;
    IF public.workflow_portal_get(v_token) ? 'fields' THEN RAISE EXCEPTION 'the old portal read shows the fields'; END IF;
    RAISE NOTICE 'ok: before sign-in the link shows only the title, sender and masked mailbox';

    -- Answering, uploading or a wrong session before sign-in is refused.
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_submit(v_token, 'SUBMITTED', '{"name":"Anna"}', NULL);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'answered without signing in'; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_form_upload_target('passport', v_token, repeat('a', 48), NULL);
    EXCEPTION WHEN insufficient_privilege THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'upload allowed without signing in'; END IF;
    RAISE NOTICE 'ok: answering and uploading need the sign-in';

    -- Asking for a code queues the worker; a second ask within a minute is refused.
    v_out := public.workflow_portal_request_code(v_token);
    IF NOT EXISTS (SELECT 1 FROM ops.job_runs WHERE job_type = 'workflow.portal_code' AND payload ->> 'formId' = v_form_id::text) THEN RAISE EXCEPTION 'no code job'; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_request_code(v_token);
    EXCEPTION WHEN program_limit_exceeded THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'two codes in a minute'; END IF;

    -- The worker stores only the hash; a second store for the same ask does nothing.
    v_out := public.workflow_worker_portal_code(v_form_id, encode(extensions.digest(v_code, 'sha256'), 'hex'));
    IF v_out ->> 'email' <> 'anna@example.test' THEN RAISE EXCEPTION 'code sent to %', v_out; END IF;
    IF public.workflow_worker_portal_code(v_form_id, encode(extensions.digest('111111', 'sha256'), 'hex')) IS NOT NULL THEN RAISE EXCEPTION 'code replaced'; END IF;
    RAISE NOTICE 'ok: a code is asked for, made once by the worker and stored as a hash';

    -- Wrong codes count; the right one gives a session.
    v_out := public.workflow_portal_verify_code(v_token, '000000');
    IF (v_out ->> 'signedIn')::boolean OR v_out ->> 'problem' NOT LIKE 'That code is wrong.%' THEN RAISE EXCEPTION 'wrong code %', v_out; END IF;
    v_out := public.workflow_portal_verify_code(v_token, ' 482 913 ');
    v_session := v_out ->> 'session';
    IF NOT (v_out ->> 'signedIn')::boolean OR v_session !~ '^[0-9a-f]{48}$' THEN RAISE EXCEPTION 'right code refused %', v_out; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_verify_code(v_token, v_code);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a code worked twice'; END IF;
    RAISE NOTICE 'ok: a right code signs in once';
END;
$$;
ROLLBACK;

BEGIN;
DO $$
DECLARE
    v_client UUID := gen_random_uuid();
    v_wf UUID;
    v_ver UUID;
    v_run UUID;
    v_form JSONB;
    v_form_id UUID;
    v_token TEXT;
    v_open JSONB;
    v_out JSONB;
    v_session TEXT;
    v_target JSONB;
    v_doc UUID := gen_random_uuid();
    v_failed BOOLEAN;
    v_i INTEGER;
    v_issuer UUID;
BEGIN
    INSERT INTO tenancy.clients (id, client_code, client_name) VALUES (v_client, 'PORTAL_TEST2', 'Portal test two');
    INSERT INTO ops.workflows (client_id, workflow_code, workflow_name) VALUES (v_client, 'KYC_TEST', 'KYC test') RETURNING id INTO v_wf;
    INSERT INTO ops.workflow_versions (workflow_id, version, graph) VALUES (v_wf, 1, '{"nodes":[],"edges":[]}') RETURNING id INTO v_ver;
    INSERT INTO ops.workflow_runs (client_id, workflow_id, version_id, version, status)
        VALUES (v_client, v_wf, v_ver, 1, 'WAITING') RETURNING id INTO v_run;
    v_form := public.workflow_worker_form(v_run, 'ask', jsonb_build_object(
        'title', 'Identity documents', 'external', TRUE, 'externalEmail', 'anna@example.test', 'signInRequired', TRUE,
        'fields', '[{"key":"passport","label":"Passport","type":"file","required":true},{"key":"name","label":"Full name","type":"text","required":true}]'::jsonb));
    v_form_id := (v_form ->> 'id')::uuid;
    v_token := v_form ->> 'token';

    -- Five wrong codes spend the code.
    PERFORM public.workflow_portal_request_code(v_token);
    PERFORM public.workflow_worker_portal_code(v_form_id, encode(extensions.digest('123456', 'sha256'), 'hex'));
    FOR v_i IN 1..5 LOOP
        v_out := public.workflow_portal_verify_code(v_token, '999999');
    END LOOP;
    IF v_out ->> 'problem' NOT LIKE '%tried too often%' THEN RAISE EXCEPTION 'fifth try %', v_out; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_verify_code(v_token, '123456');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a spent code still worked'; END IF;
    RAISE NOTICE 'ok: five wrong tries spend a code';

    -- A new code (after a minute) signs in.
    UPDATE ops.workflow_forms SET code_requested_at = NOW() - INTERVAL '2 minutes' WHERE id = v_form_id;
    UPDATE ops.job_runs SET status = 'SUCCEEDED' WHERE job_type = 'workflow.portal_code';
    PERFORM public.workflow_portal_request_code(v_token);
    PERFORM public.workflow_worker_portal_code(v_form_id, encode(extensions.digest('654321', 'sha256'), 'hex'));
    v_session := public.workflow_portal_verify_code(v_token, '654321') ->> 'session';
    v_open := public.workflow_portal_open(v_token, v_session);
    IF NOT (v_open ->> 'signedIn')::boolean OR jsonb_array_length(v_open -> 'fields') <> 2 THEN RAISE EXCEPTION 'signed-in open %', v_open; END IF;
    RAISE NOTICE 'ok: signed in, the form shows its fields';

    -- Uploading: the target names the client; the attach records the document and the upload.
    v_target := public.workflow_form_upload_target('passport', v_token, v_session, NULL);
    IF (v_target ->> 'clientId')::uuid <> v_client THEN RAISE EXCEPTION 'upload target %', v_target; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_form_upload_target('name', v_token, v_session, NULL);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'upload to a text field'; END IF;
    v_out := public.workflow_form_attach('passport', v_token, v_session, NULL, NULL, v_doc, 'passport.pdf', 'application/pdf', 1000,
        repeat('ab', 32), v_client::text || '/' || v_doc::text || '/passport.pdf');
    IF (v_out ->> 'documentId')::uuid <> v_doc THEN RAISE EXCEPTION 'attach %', v_out; END IF;
    IF NOT EXISTS (SELECT 1 FROM docs.documents AS d JOIN docs.document_types AS t ON t.id = d.type_id WHERE d.id = v_doc AND d.client_id = v_client AND t.type_code = 'FORM_UPLOAD') THEN
        RAISE EXCEPTION 'document not recorded as a form upload';
    END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_form_attach('passport', v_token, v_session, NULL, NULL, gen_random_uuid(), 'x.pdf', 'application/pdf', 1, repeat('cd', 32), gen_random_uuid()::text || '/x.pdf');
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'attached a file outside the client folder'; END IF;
    RAISE NOTICE 'ok: an upload is stored as a document of the form''s client and remembered on the form';

    -- An answer may name only the files uploaded for the field.
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_answer(v_token, v_session, 'SUBMITTED', jsonb_build_object('passport', jsonb_build_array(gen_random_uuid()::text), 'name', 'Anna'), NULL);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'answer named a file not uploaded'; END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM public.workflow_portal_answer(v_token, v_session, 'SUBMITTED', '{"name":"Anna"}', NULL);
    EXCEPTION WHEN invalid_parameter_value THEN v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'a required file was left out'; END IF;
    v_out := public.workflow_portal_answer(v_token, v_session, 'SUBMITTED', jsonb_build_object('passport', jsonb_build_array(v_doc::text), 'name', 'Anna Lindqvist'), NULL);
    IF v_out ->> 'status' <> 'SUBMITTED' THEN RAISE EXCEPTION 'answer %', v_out; END IF;
    IF public.workflow_portal_open(v_token, v_session) IS NOT NULL THEN RAISE EXCEPTION 'link still works after answering'; END IF;
    IF EXISTS (SELECT 1 FROM ops.workflow_forms WHERE id = v_form_id AND (session_hash IS NOT NULL OR token_hash IS NOT NULL)) THEN RAISE EXCEPTION 'secrets kept after answering'; END IF;
    IF NOT EXISTS (SELECT 1 FROM ops.workflow_events WHERE run_id = v_run AND event_type = 'form.signed_in') THEN RAISE EXCEPTION 'sign-in not in the run history'; END IF;
    RAISE NOTICE 'ok: the answer names its uploads, and the link and sign-in end once answered';
END;
$$;
ROLLBACK;
