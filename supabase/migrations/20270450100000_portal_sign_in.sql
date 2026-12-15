-- Portal sign-in and file fields for "Ask for information" (docs/INVESTOR_KYC_AML.md, decision 6).
--
-- A form sent outside the firm is opened by its private link alone. That is
-- fine for a NAV or a contact name, but not for a passport: a link forwarded
-- by mistake would hand the form, and the documents asked for, to whoever has
-- it. A step can now say "Sign-in required". Then the link shows only the
-- form's title and who sent it until the person proves they hold the mailbox
-- the step names: they ask for a code, the worker emails it to that address,
-- and they type it in. Only then are the instructions and fields shown, and
-- only then can files be uploaded or the form be answered.
--
--   The code is made by the worker, which stores only its SHA-256 here and
--   emails the code itself, so the code is never kept anywhere in plain text.
--   It works for 10 minutes and for 5 tries. At most one code a minute and
--   10 codes a form are sent.
--   A right code gives a session: a random token, kept by the browser for the
--   tab, whose SHA-256 is stored here. It lasts 2 hours, and every other
--   portal call checks it.
--
-- A field can also be a file ("type": "file"). Its answer is the list of
-- documents uploaded for it. A file uploaded through a form is stored like any
-- document in the client's own folder, with the field's document type
-- (default Form upload) and linked to the records the field names, and the
-- form remembers which documents were uploaded for it, so an answer can name
-- only those. Someone in the firm who answers a form (or answers for the
-- person outside) uploads the same way.

-- ============================================================
-- 1. What a form keeps
-- ============================================================

ALTER TABLE ops.workflow_forms
    ADD COLUMN IF NOT EXISTS sign_in_required BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS code_requested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS code_hash TEXT,
    ADD COLUMN IF NOT EXISTS code_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS code_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS codes_sent INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS session_hash TEXT,
    ADD COLUMN IF NOT EXISTS session_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS signed_in_at TIMESTAMPTZ;

COMMENT ON COLUMN ops.workflow_forms.sign_in_required IS 'The person outside the firm must type a code emailed to external_email before the form opens.';
COMMENT ON COLUMN ops.workflow_forms.code_hash IS 'SHA-256 of the latest sign-in code. The worker makes the code and emails it; it is never stored.';
COMMENT ON COLUMN ops.workflow_forms.session_hash IS 'SHA-256 of the portal session token given for a right code.';

CREATE TABLE IF NOT EXISTS ops.workflow_form_files (
    form_id UUID NOT NULL REFERENCES ops.workflow_forms(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    document_id UUID NOT NULL REFERENCES docs.documents(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    uploaded_by UUID,
    uploaded_by_external TEXT,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (form_id, field_key, document_id)
);
ALTER TABLE ops.workflow_form_files ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE ops.workflow_form_files IS 'Documents uploaded for a file field of a workflow form. An answer names only these.';

-- The shared document type a form upload gets when its field names none.
INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, 'FORM_UPLOAD', 'Form upload', 'A file someone uploaded when they answered a workflow form.'
WHERE NOT EXISTS (SELECT 1 FROM docs.document_types WHERE client_id IS NULL AND type_code = 'FORM_UPLOAD');

-- ============================================================
-- 2. Checking answers: a file field
-- ============================================================

-- As in 20261117070000, plus "file": a list of document ids. Which documents
-- they may be is checked against the form's uploads by ops.workflow_form_files_problem.
CREATE OR REPLACE FUNCTION ops.workflow_form_check(p_fields JSONB, p_answers JSONB)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
    v_field JSONB;
    v_key TEXT;
    v_label TEXT;
    v_value JSONB;
    v_text TEXT;
BEGIN
    IF jsonb_typeof(p_answers) IS DISTINCT FROM 'object' THEN
        RETURN 'The answers must be an object of field values.';
    END IF;
    FOR v_field IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_fields) = 'array' THEN p_fields ELSE '[]'::jsonb END) LOOP
        v_key := v_field ->> 'key';
        v_label := COALESCE(NULLIF(v_field ->> 'label', ''), v_key);
        v_value := p_answers -> v_key;
        IF COALESCE(v_field ->> 'type', 'text') = 'file' THEN
            IF v_value IS NULL OR jsonb_typeof(v_value) = 'null' OR (jsonb_typeof(v_value) = 'array' AND jsonb_array_length(v_value) = 0) THEN
                IF COALESCE((v_field ->> 'required')::boolean, FALSE) THEN
                    RETURN v_label || ': upload a file.';
                END IF;
                CONTINUE;
            END IF;
            IF jsonb_typeof(v_value) <> 'array' OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(v_value) AS f
                WHERE jsonb_typeof(f) <> 'string' OR (f #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            ) THEN
                RETURN v_label || ' must list the files uploaded for it.';
            END IF;
            IF jsonb_array_length(v_value) > 20 THEN
                RETURN v_label || ' takes at most 20 files.';
            END IF;
            CONTINUE;
        END IF;
        v_text := btrim(COALESCE(p_answers ->> v_key, ''));
        IF v_value IS NULL OR jsonb_typeof(v_value) = 'null' OR v_text = '' THEN
            IF COALESCE((v_field ->> 'required')::boolean, FALSE) THEN
                RETURN v_label || ' is required.';
            END IF;
            CONTINUE;
        END IF;
        CASE COALESCE(v_field ->> 'type', 'text')
            WHEN 'number' THEN
                IF v_text !~ '^-?[0-9]+(\.[0-9]+)?$' THEN RETURN v_label || ' must be a number.'; END IF;
            WHEN 'date' THEN
                IF v_text !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN v_label || ' must be a date, YYYY-MM-DD.'; END IF;
                BEGIN
                    PERFORM v_text::date;
                EXCEPTION WHEN others THEN
                    RETURN v_label || ' is not a real date.';
                END;
            WHEN 'yesno' THEN
                IF jsonb_typeof(v_value) <> 'boolean' AND lower(v_text) NOT IN ('true', 'false', 'yes', 'no') THEN RETURN v_label || ' must be yes or no.'; END IF;
            WHEN 'choice' THEN
                IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(v_field -> 'options', '[]'::jsonb)) AS o WHERE o = v_text) THEN
                    RETURN v_label || ' must be one of the choices.';
                END IF;
            ELSE
                IF length(v_text) > 10000 THEN RETURN v_label || ' is too long.'; END IF;
        END CASE;
    END LOOP;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION ops.workflow_form_check(JSONB, JSONB) FROM PUBLIC;

-- Why a file answer names a document that was not uploaded for that field of
-- this form, or NULL when every one was.
CREATE OR REPLACE FUNCTION ops.workflow_form_files_problem(p_form ops.workflow_forms, p_answers JSONB)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(NULLIF(field ->> 'label', ''), field ->> 'key') || ' names a file that was not uploaded for it.'
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_form.fields) = 'array' THEN p_form.fields ELSE '[]'::jsonb END) AS field
    CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(p_answers -> (field ->> 'key')) = 'array' THEN p_answers -> (field ->> 'key') ELSE '[]'::jsonb END
    ) AS chosen(id)
    WHERE field ->> 'type' = 'file'
      AND NOT EXISTS (
          SELECT 1 FROM ops.workflow_form_files AS f
          WHERE f.form_id = p_form.id AND f.field_key = field ->> 'key' AND f.document_id::text = lower(chosen.id)
      )
    LIMIT 1;
$$;
REVOKE ALL ON FUNCTION ops.workflow_form_files_problem(ops.workflow_forms, JSONB) FROM PUBLIC, anon, authenticated;

-- ============================================================
-- 3. Opening a form: the step's "Sign-in required"
-- ============================================================

-- As in 20261117070000, plus signInRequired, which only a form sent outside the firm takes.
CREATE OR REPLACE FUNCTION public.workflow_worker_form(p_run_id UUID, p_node_id TEXT, p_spec JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, extensions, pg_temp
AS $$
DECLARE
    v_run ops.workflow_runs;
    v_form ops.workflow_forms;
    v_spec JSONB := CASE WHEN jsonb_typeof(p_spec) = 'object' THEN p_spec ELSE '{}'::jsonb END;
    v_external TEXT := NULLIF(lower(btrim(COALESCE(v_spec ->> 'externalEmail', ''))), '');
    v_token TEXT;
    v_hours NUMERIC;
    v_users UUID[];
    v_roles TEXT[];
BEGIN
    SELECT * INTO v_run FROM ops.workflow_runs WHERE id = p_run_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms WHERE run_id = p_run_id AND node_id = p_node_id;
    IF FOUND THEN
        RETURN ops.workflow_form_public(v_form) || jsonb_build_object('created', FALSE);
    END IF;

    IF COALESCE((v_spec ->> 'external')::boolean, FALSE) THEN
        IF v_external IS NULL OR v_external !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
            RAISE EXCEPTION 'The form needs an email address for the person outside the firm' USING ERRCODE = '22023';
        END IF;
        v_token := encode(extensions.gen_random_bytes(24), 'hex');
    ELSE
        v_external := NULL;
    END IF;

    SELECT COALESCE(array_agg(DISTINCT x::uuid), '{}') INTO v_users
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_spec -> 'people') = 'array' THEN v_spec -> 'people' ELSE '[]'::jsonb END) AS x
    WHERE x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND ops.workflow_user_can_review(v_run.client_id, x::uuid);
    SELECT COALESCE(array_agg(DISTINCT upper(btrim(x))), '{}') INTO v_roles
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_spec -> 'roles') = 'array' THEN v_spec -> 'roles' ELSE '[]'::jsonb END) AS x
    WHERE btrim(x) <> '';
    BEGIN
        v_hours := NULLIF(v_spec ->> 'dueInHours', '')::numeric;
    EXCEPTION WHEN others THEN
        v_hours := NULL;
    END;

    INSERT INTO ops.workflow_forms (run_id, client_id, node_id, title, instructions, fields, assigned_users, assigned_roles,
                                    external_email, token_hash, token_expires_at, due_at, sign_in_required)
    VALUES (v_run.id, v_run.client_id, p_node_id, COALESCE(NULLIF(btrim(v_spec ->> 'title'), ''), 'Information needed'),
            NULLIF(v_spec ->> 'instructions', ''), COALESCE(v_spec -> 'fields', '[]'::jsonb), v_users, v_roles,
            v_external, CASE WHEN v_token IS NULL THEN NULL ELSE encode(extensions.digest(v_token, 'sha256'), 'hex') END,
            CASE WHEN v_token IS NULL THEN NULL ELSE NOW() + INTERVAL '14 days' END,
            CASE WHEN v_hours > 0 THEN NOW() + make_interval(secs => (v_hours * 3600)::double precision) END,
            v_external IS NOT NULL AND COALESCE((v_spec ->> 'signInRequired')::boolean, FALSE))
    ON CONFLICT (run_id, node_id) DO NOTHING
    RETURNING * INTO v_form;

    PERFORM ops.workflow_log(v_run.id, p_node_id, 'form.requested', 'SYSTEM', NULL,
        CASE WHEN v_external IS NOT NULL THEN 'Waiting for ' || v_external || ' to fill in "' || v_form.title || '"'
                 || CASE WHEN v_form.sign_in_required THEN ' (they sign in with a code emailed to them)' ELSE '' END
             ELSE 'Waiting for a person to fill in "' || v_form.title || '"' END,
        jsonb_build_object('formId', v_form.id));
    RETURN ops.workflow_form_public(v_form) || jsonb_build_object('created', TRUE, 'token', v_token);
END;
$$;
REVOKE ALL ON FUNCTION public.workflow_worker_form(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

-- A form row without its secrets.
CREATE OR REPLACE FUNCTION ops.workflow_form_public(p_form ops.workflow_forms)
RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
    SELECT to_jsonb(p_form) - 'token_hash' - 'code_hash' - 'session_hash';
$$;

CREATE OR REPLACE FUNCTION ops.workflow_form_file_list(p_form_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('field', field_key, 'documentId', document_id, 'fileName', file_name, 'uploadedAt', uploaded_at)
                              ORDER BY uploaded_at, file_name), '[]'::jsonb)
    FROM ops.workflow_form_files WHERE form_id = p_form_id;
$$;
REVOKE ALL ON FUNCTION ops.workflow_form_file_list(UUID) FROM PUBLIC, anon, authenticated;

-- As in 20261117070000, without the new secrets, plus the files uploaded for it.
CREATE OR REPLACE FUNCTION ops.workflow_form_view(p_form ops.workflow_forms)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT ops.workflow_form_public(p_form) || jsonb_build_object(
        'blocker', ops.workflow_form_blocker(p_form),
        'can_answer', ops.workflow_form_blocker(p_form) IS NULL,
        'workflow_name', (SELECT w.workflow_name FROM ops.workflow_runs AS r JOIN ops.workflows AS w ON w.id = r.workflow_id WHERE r.id = p_form.run_id),
        'assignees', ops.workflow_review_assignees(p_form.client_id, p_form.assigned_users, p_form.assigned_roles),
        'submitted_by_name', (SELECT display_name FROM tenancy.profiles WHERE id = p_form.submitted_by),
        'link_active', p_form.token_hash IS NOT NULL AND p_form.token_expires_at > NOW(),
        'files', ops.workflow_form_file_list(p_form.id)
    );
$$;


-- ============================================================
-- 4. The portal
-- ============================================================

-- The open form a link names, locked for update when asked. NULL for a link
-- that is wrong, used, or expired.
CREATE OR REPLACE FUNCTION ops.workflow_portal_form(p_token TEXT)
RETURNS ops.workflow_forms
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
    SELECT f.*
    FROM ops.workflow_forms AS f
    WHERE p_token ~ '^[0-9a-f]{48}$'
      AND f.token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
      AND f.token_expires_at > NOW()
      AND f.status = 'OPEN';
$$;
REVOKE ALL ON FUNCTION ops.workflow_portal_form(TEXT) FROM PUBLIC, anon, authenticated;

-- Whether a portal session token opens this form.
CREATE OR REPLACE FUNCTION ops.workflow_portal_signed_in(p_form ops.workflow_forms, p_session TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE
SET search_path = ops, extensions, pg_temp
AS $$
    SELECT NOT p_form.sign_in_required
        OR COALESCE(p_session ~ '^[0-9a-f]{48}$'
            AND p_form.session_hash = encode(extensions.digest(p_session, 'sha256'), 'hex')
            AND p_form.session_expires_at > NOW(), FALSE);
$$;
REVOKE ALL ON FUNCTION ops.workflow_portal_signed_in(ops.workflow_forms, TEXT) FROM PUBLIC, anon, authenticated;

-- j***@example.com: enough for the person to know which mailbox to look in.
CREATE OR REPLACE FUNCTION ops.mask_email(p_email TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN p_email IS NULL OR position('@' IN p_email) < 2 THEN NULL
                ELSE left(p_email, 1) || '***' || substr(p_email, position('@' IN p_email)) END;
$$;

-- The form by its link and, for a sign-in form, the session. Before sign-in
-- it shows only the title, who it is from, when it is due and the mailbox the
-- code goes to; the instructions and fields need the session.
CREATE OR REPLACE FUNCTION public.workflow_portal_open(p_token TEXT, p_session TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_head JSONB;
BEGIN
    v_form := ops.workflow_portal_form(p_token);
    IF v_form.id IS NULL THEN
        RETURN NULL;
    END IF;
    v_head := jsonb_build_object(
        'title', v_form.title,
        'dueAt', v_form.due_at,
        'from', (SELECT c.client_name FROM tenancy.clients AS c WHERE c.id = v_form.client_id),
        'signInRequired', v_form.sign_in_required
    );
    IF NOT ops.workflow_portal_signed_in(v_form, p_session) THEN
        RETURN v_head || jsonb_build_object(
            'signedIn', FALSE,
            'codeTo', ops.mask_email(v_form.external_email),
            'codeSent', v_form.code_hash IS NOT NULL AND v_form.code_expires_at > NOW()
        );
    END IF;
    RETURN v_head || jsonb_build_object(
        'signedIn', TRUE,
        'instructions', v_form.instructions,
        'fields', v_form.fields,
        'files', ops.workflow_form_file_list(v_form.id)
    );
END;
$$;

-- As in 20261117070000, for links sent before sign-in: a sign-in form shows only its head.
CREATE OR REPLACE FUNCTION public.workflow_portal_get(p_token TEXT)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
    SELECT public.workflow_portal_open(p_token, NULL);
$$;

-- Asks for a code. The worker makes it and emails it to the form's address;
-- this only records that one is wanted. At most one a minute, 10 a form.
CREATE OR REPLACE FUNCTION public.workflow_portal_request_code(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
BEGIN
    IF p_token IS NULL OR p_token !~ '^[0-9a-f]{48}$' THEN
        RAISE EXCEPTION 'This link is not valid' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms
     WHERE token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') AND token_expires_at > NOW() AND status = 'OPEN'
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This link has expired or the form was already answered' USING ERRCODE = 'P0002';
    END IF;
    IF NOT v_form.sign_in_required THEN
        RAISE EXCEPTION 'This form needs no code' USING ERRCODE = '22023';
    END IF;
    IF v_form.code_requested_at > NOW() - INTERVAL '60 seconds' THEN
        RAISE EXCEPTION 'A code was asked for less than a minute ago. Check your email, or ask again in a minute.' USING ERRCODE = '54000';
    END IF;
    IF v_form.codes_sent >= 10 THEN
        RAISE EXCEPTION 'Too many codes were asked for this form. Ask the person who sent it for a new link.' USING ERRCODE = '54000';
    END IF;
    UPDATE ops.workflow_forms
       SET code_requested_at = NOW(), code_hash = NULL, code_expires_at = NULL, code_attempts = 0, codes_sent = codes_sent + 1
     WHERE id = v_form.id;
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
    VALUES (v_form.client_id, 'workflow.portal_code', jsonb_build_object('formId', v_form.id), 3, 'portal-code:' || v_form.id::text)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING;
    PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.code_requested', 'SYSTEM', NULL,
        'A sign-in code was asked for, to be emailed to ' || v_form.external_email, jsonb_build_object('formId', v_form.id));
    RETURN jsonb_build_object('codeTo', ops.mask_email(v_form.external_email));
END;
$$;

-- For the worker: stores the hash of the code it made for a form that asked
-- for one, and returns where to send it. NULL when nothing is waiting (the
-- form was answered, or a code was already stored for this request).
CREATE OR REPLACE FUNCTION public.workflow_worker_portal_code(p_form_id UUID, p_code_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
BEGIN
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'The code hash is not a SHA-256' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms WHERE id = p_form_id FOR UPDATE;
    IF NOT FOUND OR v_form.status <> 'OPEN' OR NOT v_form.sign_in_required OR v_form.code_requested_at IS NULL
       OR v_form.code_hash IS NOT NULL OR v_form.code_requested_at < NOW() - INTERVAL '30 minutes' THEN
        RETURN NULL;
    END IF;
    UPDATE ops.workflow_forms
       SET code_hash = p_code_hash, code_expires_at = NOW() + INTERVAL '10 minutes', code_attempts = 0
     WHERE id = v_form.id;
    RETURN jsonb_build_object(
        'clientId', v_form.client_id,
        'email', v_form.external_email,
        'title', v_form.title,
        'from', (SELECT c.client_name FROM tenancy.clients AS c WHERE c.id = v_form.client_id)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.workflow_worker_portal_code(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- Checks a code. A right one gives a session token, returned once; five wrong
-- ones spend the code.
CREATE OR REPLACE FUNCTION public.workflow_portal_verify_code(p_token TEXT, p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_code TEXT := regexp_replace(COALESCE(p_code, ''), '\s', '', 'g');
    v_session TEXT;
BEGIN
    IF p_token IS NULL OR p_token !~ '^[0-9a-f]{48}$' THEN
        RAISE EXCEPTION 'This link is not valid' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms
     WHERE token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') AND token_expires_at > NOW() AND status = 'OPEN'
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This link has expired or the form was already answered' USING ERRCODE = 'P0002';
    END IF;
    IF v_form.code_hash IS NULL OR v_form.code_expires_at <= NOW() THEN
        RAISE EXCEPTION 'That code has expired or was used up. Ask for a new one.' USING ERRCODE = '22023';
    END IF;
    IF v_code !~ '^[0-9]{6}$' OR encode(extensions.digest(v_code, 'sha256'), 'hex') <> v_form.code_hash THEN
        UPDATE ops.workflow_forms
           SET code_attempts = code_attempts + 1,
               code_hash = CASE WHEN code_attempts + 1 >= 5 THEN NULL ELSE code_hash END,
               code_expires_at = CASE WHEN code_attempts + 1 >= 5 THEN NULL ELSE code_expires_at END
         WHERE id = v_form.id;
        IF v_form.code_attempts + 1 >= 5 THEN
            PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.code_spent', 'SYSTEM', NULL,
                'A sign-in code was typed wrongly five times and no longer works', jsonb_build_object('formId', v_form.id));
            RETURN jsonb_build_object('signedIn', FALSE, 'problem', 'That code is wrong, and it has now been tried too often. Ask for a new one.');
        END IF;
        RETURN jsonb_build_object('signedIn', FALSE, 'problem', 'That code is wrong. Check it and try again.');
    END IF;
    v_session := encode(extensions.gen_random_bytes(24), 'hex');
    UPDATE ops.workflow_forms
       SET code_hash = NULL, code_expires_at = NULL, code_attempts = 0,
           session_hash = encode(extensions.digest(v_session, 'sha256'), 'hex'), session_expires_at = NOW() + INTERVAL '2 hours',
           signed_in_at = NOW()
     WHERE id = v_form.id;
    PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.signed_in', 'SYSTEM', NULL,
        v_form.external_email || ' signed in with an emailed code', jsonb_build_object('formId', v_form.id));
    RETURN jsonb_build_object('signedIn', TRUE, 'session', v_session);
END;
$$;

-- Records an answer through the portal. A sign-in form needs its session.
CREATE OR REPLACE FUNCTION public.workflow_portal_answer(p_token TEXT, p_session TEXT, p_outcome TEXT, p_answers JSONB DEFAULT '{}', p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_problem TEXT;
    v_answers JSONB := CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END;
BEGIN
    IF p_outcome NOT IN ('SUBMITTED', 'DECLINED') THEN
        RAISE EXCEPTION 'A form is submitted or declined' USING ERRCODE = '22023';
    END IF;
    IF p_token IS NULL OR p_token !~ '^[0-9a-f]{48}$' THEN
        RAISE EXCEPTION 'This link is not valid' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms
     WHERE token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') AND token_expires_at > NOW() AND status = 'OPEN'
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This link has expired or the form was already answered' USING ERRCODE = 'P0002';
    END IF;
    IF NOT ops.workflow_portal_signed_in(v_form, p_session) THEN
        RAISE EXCEPTION 'Sign in with the code emailed to you first. A sign-in lasts two hours.' USING ERRCODE = '42501';
    END IF;
    IF p_outcome = 'SUBMITTED' THEN
        v_problem := COALESCE(ops.workflow_form_check(v_form.fields, v_answers), ops.workflow_form_files_problem(v_form, v_answers));
        IF v_problem IS NOT NULL THEN
            RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE ops.workflow_forms
       SET status = p_outcome, answers = CASE WHEN p_outcome = 'SUBMITTED' THEN v_answers END, note = NULLIF(left(btrim(COALESCE(p_note, '')), 2000), ''),
           submitted_by_external = external_email, submitted_at = NOW(), token_hash = NULL, session_hash = NULL, code_hash = NULL
     WHERE id = v_form.id
    RETURNING * INTO v_form;
    PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.answered', 'USER', NULL,
        CASE WHEN p_outcome = 'SUBMITTED' THEN 'Form filled in by ' ELSE 'Form declined by ' END || v_form.external_email,
        jsonb_build_object('formId', v_form.id, 'outcome', p_outcome, 'external', TRUE, 'signedIn', v_form.sign_in_required));
    PERFORM ops.workflow_queue_advance(v_form.run_id, v_form.client_id, NULL);
    RETURN jsonb_build_object('status', v_form.status);
END;
$$;

-- As in 20261117070000, for pages loaded before sign-in existed: the same
-- answer with no session, which a sign-in form refuses.
CREATE OR REPLACE FUNCTION public.workflow_portal_submit(p_token TEXT, p_outcome TEXT, p_answers JSONB DEFAULT '{}', p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
    SELECT public.workflow_portal_answer(p_token, NULL, p_outcome, p_answers, p_note);
$$;

-- As in 20261117070000, plus file answers, which must be uploads of this form.
CREATE OR REPLACE FUNCTION public.workflow_form_submit(p_form_id UUID, p_outcome TEXT, p_answers JSONB DEFAULT '{}', p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_blocker TEXT;
    v_problem TEXT;
    v_answers JSONB := CASE WHEN jsonb_typeof(p_answers) = 'object' THEN p_answers ELSE '{}'::jsonb END;
BEGIN
    IF p_outcome NOT IN ('SUBMITTED', 'DECLINED') THEN
        RAISE EXCEPTION 'A form is submitted or declined' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_form FROM ops.workflow_forms WHERE id = p_form_id FOR UPDATE;
    IF NOT FOUND OR NOT ops.workflow_can_see(v_form.client_id) THEN
        RAISE EXCEPTION 'Form was not found' USING ERRCODE = 'P0002';
    END IF;
    v_blocker := ops.workflow_form_blocker(v_form);
    IF v_blocker IS NOT NULL THEN
        RAISE EXCEPTION '%', v_blocker USING ERRCODE = '42501';
    END IF;
    IF p_outcome = 'SUBMITTED' THEN
        v_problem := COALESCE(ops.workflow_form_check(v_form.fields, v_answers), ops.workflow_form_files_problem(v_form, v_answers));
        IF v_problem IS NOT NULL THEN
            RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
        END IF;
    END IF;
    UPDATE ops.workflow_forms
       SET status = p_outcome, answers = CASE WHEN p_outcome = 'SUBMITTED' THEN v_answers END, note = NULLIF(btrim(COALESCE(p_note, '')), ''),
           submitted_by = auth.uid(), submitted_at = NOW(), token_hash = NULL, session_hash = NULL, code_hash = NULL
     WHERE id = p_form_id
    RETURNING * INTO v_form;
    PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.answered', 'USER', auth.uid(),
        CASE WHEN p_outcome = 'SUBMITTED' THEN 'Form filled in' ELSE 'Form declined' END,
        jsonb_build_object('formId', v_form.id, 'outcome', p_outcome));
    PERFORM ops.workflow_queue_advance(v_form.run_id, v_form.client_id, auth.uid());
    RETURN ops.workflow_form_view(v_form);
END;
$$;

-- ============================================================
-- 5. Uploading a file for a field
-- ============================================================

-- Where an upload may go, or why not. By link (p_token and, for a sign-in
-- form, p_session) for the person outside, or by form id for someone in the
-- firm who may answer it. The caller stores the file in the returned client's
-- folder and then records it with workflow_form_attach.
CREATE OR REPLACE FUNCTION public.workflow_form_upload_target(p_field TEXT, p_token TEXT DEFAULT NULL, p_session TEXT DEFAULT NULL, p_form_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_field JSONB;
BEGIN
    IF p_token IS NOT NULL THEN
        v_form := ops.workflow_portal_form(p_token);
        IF v_form.id IS NULL THEN
            RAISE EXCEPTION 'This link has expired or the form was already answered' USING ERRCODE = 'P0002';
        END IF;
        IF NOT ops.workflow_portal_signed_in(v_form, p_session) THEN
            RAISE EXCEPTION 'Sign in with the code emailed to you first. A sign-in lasts two hours.' USING ERRCODE = '42501';
        END IF;
    ELSE
        SELECT * INTO v_form FROM ops.workflow_forms WHERE id = p_form_id;
        IF NOT FOUND OR NOT ops.workflow_can_see(v_form.client_id) THEN
            RAISE EXCEPTION 'Form was not found' USING ERRCODE = 'P0002';
        END IF;
        IF ops.workflow_form_blocker(v_form) IS NOT NULL THEN
            RAISE EXCEPTION '%', ops.workflow_form_blocker(v_form) USING ERRCODE = '42501';
        END IF;
    END IF;
    SELECT value INTO v_field FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_form.fields) = 'array' THEN v_form.fields ELSE '[]'::jsonb END)
     WHERE value ->> 'key' = p_field AND value ->> 'type' = 'file';
    IF v_field IS NULL THEN
        RAISE EXCEPTION 'This form has no file field %', p_field USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM ops.workflow_form_files WHERE form_id = v_form.id) >= 60 THEN
        RAISE EXCEPTION 'This form already holds 60 files' USING ERRCODE = '54000';
    END IF;
    RETURN jsonb_build_object('formId', v_form.id, 'clientId', v_form.client_id, 'field', p_field);
END;
$$;

-- Records a file the caller stored for a field: a document in the form's
-- client, with the field's document type, linked to the records the field
-- names. Called by the web server with the service key once the file is
-- stored; it checks the link or the form again.
CREATE OR REPLACE FUNCTION public.workflow_form_attach(
    p_field TEXT,
    p_token TEXT,
    p_session TEXT,
    p_form_id UUID,
    p_user_id UUID,
    p_document_id UUID,
    p_file_name TEXT,
    p_media_type TEXT,
    p_size_bytes BIGINT,
    p_sha256 TEXT,
    p_storage_path TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, docs, extensions, pg_temp
AS $$
DECLARE
    v_form ops.workflow_forms;
    v_field JSONB;
    v_type docs.document_types;
    v_doc docs.documents;
    v_links JSONB;
BEGIN
    IF p_token IS NOT NULL THEN
        v_form := ops.workflow_portal_form(p_token);
        IF v_form.id IS NULL OR NOT ops.workflow_portal_signed_in(v_form, p_session) THEN
            RAISE EXCEPTION 'This link has expired, the form was answered, or the sign-in ended' USING ERRCODE = '42501';
        END IF;
    ELSE
        SELECT * INTO v_form FROM ops.workflow_forms WHERE id = p_form_id AND status = 'OPEN';
        IF NOT FOUND OR p_user_id IS NULL THEN
            RAISE EXCEPTION 'Form was not found' USING ERRCODE = 'P0002';
        END IF;
    END IF;
    SELECT value INTO v_field FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_form.fields) = 'array' THEN v_form.fields ELSE '[]'::jsonb END)
     WHERE value ->> 'key' = p_field AND value ->> 'type' = 'file';
    IF v_field IS NULL THEN
        RAISE EXCEPTION 'This form has no file field %', p_field USING ERRCODE = '22023';
    END IF;
    IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'The file hash is missing' USING ERRCODE = '22023';
    END IF;
    IF p_storage_path IS NULL OR split_part(p_storage_path, '/', 1) <> v_form.client_id::text THEN
        RAISE EXCEPTION 'The file is not in this client''s folder' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_type FROM docs.document_types
     WHERE type_code = COALESCE(NULLIF(v_field ->> 'documentType', ''), 'FORM_UPLOAD') AND is_active
       AND (client_id IS NULL OR client_id = v_form.client_id)
     ORDER BY client_id NULLS LAST LIMIT 1;
    IF NOT FOUND THEN
        SELECT * INTO v_type FROM docs.document_types WHERE client_id IS NULL AND type_code = 'FORM_UPLOAD';
    END IF;

    SELECT * INTO v_doc FROM docs.documents WHERE client_id = v_form.client_id AND sha256 = p_sha256;
    IF NOT FOUND THEN
        INSERT INTO docs.documents (id, client_id, type_id, title, file_name, media_type, size_bytes, sha256, storage_path, tags, created_by)
        VALUES (COALESCE(p_document_id, gen_random_uuid()), v_form.client_id, v_type.id,
                left(COALESCE(NULLIF(v_field ->> 'label', ''), p_field) || ': ' || p_file_name, 300),
                p_file_name, p_media_type, p_size_bytes, p_sha256, p_storage_path,
                docs.clean_tags(ARRAY['workflow form']), p_user_id)
        RETURNING * INTO v_doc;
        -- The records the field names (filled from the run when the form was opened).
        v_links := CASE WHEN jsonb_typeof(v_field -> 'links') = 'array' THEN v_field -> 'links' ELSE '[]'::jsonb END;
        PERFORM docs.set_entities(v_doc.id, v_form.client_id, v_links);
        PERFORM docs.queue_processing(v_doc.id, v_form.client_id);
    END IF;

    INSERT INTO ops.workflow_form_files (form_id, field_key, document_id, file_name, uploaded_by, uploaded_by_external)
    VALUES (v_form.id, p_field, v_doc.id, left(p_file_name, 300), p_user_id, CASE WHEN p_token IS NOT NULL THEN v_form.external_email END)
    ON CONFLICT (form_id, field_key, document_id) DO NOTHING;
    PERFORM ops.workflow_log(v_form.run_id, v_form.node_id, 'form.file', 'USER', p_user_id,
        'File uploaded for ' || COALESCE(NULLIF(v_field ->> 'label', ''), p_field) || ': ' || p_file_name,
        jsonb_build_object('formId', v_form.id, 'documentId', v_doc.id, 'field', p_field));
    RETURN jsonb_build_object('documentId', v_doc.id, 'fileName', p_file_name, 'stored', v_doc.storage_path = p_storage_path);
END;
$$;

REVOKE ALL ON FUNCTION public.workflow_portal_open(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_portal_request_code(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_portal_verify_code(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_portal_answer(TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_form_upload_target(TEXT, TEXT, TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.workflow_form_attach(TEXT, TEXT, TEXT, UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.workflow_portal_open(TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workflow_portal_request_code(TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workflow_portal_verify_code(TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workflow_portal_answer(TEXT, TEXT, TEXT, JSONB, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workflow_form_upload_target(TEXT, TEXT, TEXT, UUID) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.workflow_form_attach(TEXT, TEXT, TEXT, UUID, UUID, UUID, TEXT, TEXT, BIGINT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.workflow_worker_portal_code(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.workflow_worker_form(UUID, TEXT, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
