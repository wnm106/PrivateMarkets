-- The support agent's own work: triage a new request or a reply, then answer it,
-- ask the person, hand it to the support team, or log a bug or an enhancement
-- for engineering. See docs/SUPPORT_AGENT.md.
--
-- The agent's account is read-only (20261203170000), so it cannot write its own
-- reply. It proposes through one decision, and fixed code applies it with the
-- service key. Every function here is for the service role only, and each one
-- derives the client and the request from the triage row bound to a session the
-- platform started, never from what the agent passed. A decision therefore lands
-- on the request the session was started for, in that request's client, or not
-- at all.
--
--   ops.support_triage        one row per pass over a request: what was decided and why (staff only)
--   ops.support_work_items    a bug or enhancement for engineering: a title and a brief, with no
--                             client in it. The engineering agent reads only these columns.
--   support_triage_pending    requests with a new request or a client reply the agent has not read
--   support_triage_claim      starts a pass for one request, bound to its session
--   support_triage_apply      writes the decision: the message, the status, the work item
--   support_triage_fail       records a pass that failed, so it is tried again a few times and then left
--   support_work_items_*      what the engineering agent is handed and what it reports back
--   support_agent_settings    per client: may Word files be sent to an outside reader (off by default)
--   job_run_support_watch     queues one support.triage run per pending request

-- 1. Columns.
ALTER TABLE ops.support_messages ADD COLUMN IF NOT EXISTS body_html TEXT;
COMMENT ON COLUMN ops.support_messages.body_html IS
    'The message as cleaned HTML, when it was written formatted (the support agent). body holds the same as plain text. The page cleans it again before drawing it.';

ALTER TABLE ops.support_requests ADD COLUMN IF NOT EXISTS triaged_through TIMESTAMPTZ;
ALTER TABLE ops.support_requests ADD COLUMN IF NOT EXISTS agent_mode TEXT NOT NULL DEFAULT 'AUTO';
ALTER TABLE ops.support_requests DROP CONSTRAINT IF EXISTS support_requests_agent_mode_check;
ALTER TABLE ops.support_requests ADD CONSTRAINT support_requests_agent_mode_check CHECK (agent_mode IN ('AUTO', 'HUMAN'));
COMMENT ON COLUMN ops.support_requests.triaged_through IS
    'The newest client activity (the request, or a client reply) the support agent has read. A request is waiting for the agent while newer activity exists.';
COMMENT ON COLUMN ops.support_requests.agent_mode IS
    'AUTO: the support agent reads new activity. HUMAN: it handed the request to the support team and steps back until staff return it to AUTO.';

-- 2. Tables.
CREATE SEQUENCE IF NOT EXISTS ops.support_work_item_number;

CREATE TABLE IF NOT EXISTS ops.support_work_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ref TEXT NOT NULL UNIQUE DEFAULT ('WI-' || lpad(nextval('ops.support_work_item_number')::TEXT, 5, '0')),
    kind TEXT NOT NULL CHECK (kind IN ('BUG', 'ENHANCEMENT')),
    title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 8 AND 140),
    brief TEXT NOT NULL CHECK (length(btrim(brief)) BETWEEN 80 AND 8000),
    status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'ISSUE_OPEN', 'PR_OPEN', 'MERGED', 'REJECTED', 'FAILED')),
    issue_url TEXT,
    issue_number INTEGER,
    pr_url TEXT,
    last_error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    -- Where it came from. Read by staff and the support agent's own bookkeeping; never handed to engineering.
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    request_id UUID NOT NULL REFERENCES ops.support_requests(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One open item of a kind per request: a second reply about the same bug does not queue it again.
CREATE UNIQUE INDEX IF NOT EXISTS support_work_items_open_per_request
    ON ops.support_work_items (request_id, kind) WHERE status IN ('QUEUED', 'ISSUE_OPEN', 'PR_OPEN');
CREATE INDEX IF NOT EXISTS idx_support_work_items_status ON ops.support_work_items (status, created_at);
COMMENT ON TABLE ops.support_work_items IS
    'A bug or enhancement the support agent logged for engineering. title and brief are written to hold no client name, record or id; the engineering agent is given only ref, kind, title and brief. client_id and request_id are for staff and are never sent out.';

CREATE TABLE IF NOT EXISTS ops.support_triage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES ops.support_requests(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'DONE', 'FAILED')),
    session_id UUID NOT NULL,
    through TIMESTAMPTZ NOT NULL,
    outcome TEXT CHECK (outcome IN ('REPLIED', 'ASKED', 'ESCALATED', 'BUG_LOGGED', 'ENHANCEMENT_LOGGED', 'SKIPPED')),
    summary TEXT,
    confidence TEXT CHECK (confidence IN ('HIGH', 'MEDIUM', 'LOW')),
    message_id UUID REFERENCES ops.support_messages(id) ON DELETE SET NULL,
    work_item_id UUID REFERENCES ops.support_work_items(id) ON DELETE SET NULL,
    model TEXT,
    error TEXT,
    -- The files the agent looked at and how (text, picture, PDF, sheet, Word, refused), so staff can see what the model was given.
    files_read JSONB NOT NULL DEFAULT '[]'::JSONB,
    started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_support_triage_request ON ops.support_triage (request_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS support_triage_one_running ON ops.support_triage (request_id) WHERE status = 'RUNNING';
COMMENT ON TABLE ops.support_triage IS
    'Each pass of the support agent over a request: what it decided and why. For staff; the person sees only the message the agent wrote.';

-- What the agent may do for one client. Absent means every setting is off.
CREATE TABLE IF NOT EXISTS ops.support_agent_settings (
    client_id UUID PRIMARY KEY REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    -- A Word file attached to a request is read by an outside service (LlamaParse). Nothing else is ever sent there:
    -- pictures and PDFs go to the model provider, and workbooks are read inside the worker.
    outside_reader BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE ops.support_agent_settings IS
    'Per-client settings for the support agent. outside_reader: whether a Word file on a request may be sent to an outside reader. Off unless set.';
ALTER TABLE ops.support_agent_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ops.support_agent_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON ops.support_agent_settings TO service_role;

ALTER TABLE ops.support_work_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.support_triage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ops.support_work_items, ops.support_triage FROM PUBLIC, anon, authenticated;
GRANT ALL ON ops.support_work_items, ops.support_triage TO service_role;
REVOKE ALL ON SEQUENCE ops.support_work_item_number FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SEQUENCE ops.support_work_item_number TO service_role;

-- 3. Which requests are waiting for the agent.
--    New activity: the request itself, or the newest reply from the person. The agent's own
--    replies do not count, so it does not answer itself. A request handed to staff, a closed
--    one, one whose pass is running, and one whose passes keep failing are left out.
CREATE OR REPLACE FUNCTION ops.support_latest_client_activity(p_request_id UUID)
RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE
SET search_path = ops, pg_temp
AS $$
    SELECT GREATEST(
        (SELECT r.created_at FROM ops.support_requests r WHERE r.id = p_request_id),
        COALESCE((SELECT max(m.created_at) FROM ops.support_messages m WHERE m.request_id = p_request_id AND m.author_kind = 'PERSON'), '-infinity')
    );
$$;

CREATE OR REPLACE FUNCTION public.support_triage_pending(p_limit INTEGER DEFAULT 25)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('requestId', q.id, 'clientId', q.client_id, 'ref', q.ref) ORDER BY q.activity), '[]'::JSONB)
    FROM (
        SELECT r.id, r.client_id, r.ref, ops.support_latest_client_activity(r.id) AS activity
        FROM ops.support_requests r
        WHERE r.status <> 'CLOSED'
          AND r.agent_mode = 'AUTO'
          AND EXISTS (SELECT 1 FROM tenancy.support_agent_accounts a WHERE a.client_id = r.client_id)
          AND ops.support_latest_client_activity(r.id) > COALESCE(r.triaged_through, '-infinity')
          AND NOT EXISTS (SELECT 1 FROM ops.support_triage t WHERE t.request_id = r.id AND t.status = 'RUNNING' AND t.started_at > NOW() - INTERVAL '20 minutes')
          AND (SELECT count(*) FROM ops.support_triage t
               WHERE t.request_id = r.id AND t.status = 'FAILED' AND t.through = ops.support_latest_client_activity(r.id)) < 3
        ORDER BY 4
        LIMIT GREATEST(COALESCE(p_limit, 25), 1)
    ) q;
$$;

-- The watch: queue one support.triage run per waiting request. A run already queued or running is not queued again.
CREATE OR REPLACE FUNCTION public.job_run_support_watch()
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row JSONB;
    v_queued INTEGER := 0;
    v_waiting INTEGER := 0;
    v_job UUID;
BEGIN
    FOR v_row IN SELECT * FROM jsonb_array_elements(public.support_triage_pending(25)) LOOP
        v_waiting := v_waiting + 1;
        v_job := NULL;
        INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
        VALUES (
            (v_row ->> 'clientId')::UUID, 'support.triage',
            jsonb_build_object('requestId', v_row ->> 'requestId'),
            2,
            'support-triage:' || (v_row ->> 'requestId')
        )
        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
        RETURNING id INTO v_job;
        IF v_job IS NOT NULL THEN v_queued := v_queued + 1; END IF;
    END LOOP;
    RETURN jsonb_build_object('waiting', v_waiting, 'queued', v_queued);
END;
$$;

-- 4. A pass, bound to a session the platform started for this request.

-- The agent's user, when the session is this client's, for this request, open and unexpired. Raises otherwise.
CREATE OR REPLACE FUNCTION ops.support_session_user(p_session_id UUID, p_client_id UUID, p_ref TEXT)
RETURNS UUID
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_user UUID;
BEGIN
    SELECT s.user_id INTO v_user
    FROM tenancy.support_agent_sessions s
    JOIN tenancy.support_agent_accounts a ON a.user_id = s.user_id AND a.client_id = s.client_id
    WHERE s.session_id = p_session_id
      AND s.client_id = p_client_id
      AND s.request_ref = p_ref
      AND s.ended_at IS NULL
      AND s.expires_at > NOW();
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'The support agent session is not open for this request.' USING ERRCODE = '42501';
    END IF;
    RETURN v_user;
END;
$$;

-- Which client and ref a request belongs to, so a session can be started for exactly that request.
CREATE OR REPLACE FUNCTION public.support_triage_target(p_request_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT jsonb_build_object('ref', r.ref, 'clientId', r.client_id) FROM ops.support_requests r WHERE r.id = p_request_id;
$$;

CREATE OR REPLACE FUNCTION public.support_triage_claim(p_request_id UUID, p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_request ops.support_requests;
    v_through TIMESTAMPTZ;
    v_id UUID;
BEGIN
    SELECT * INTO v_request FROM ops.support_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'There is no such support request.' USING ERRCODE = 'P0002'; END IF;
    PERFORM ops.support_session_user(p_session_id, v_request.client_id, v_request.ref);

    IF v_request.status = 'CLOSED' OR v_request.agent_mode <> 'AUTO' THEN
        RETURN jsonb_build_object('skipped', 'The request is closed or with the support team.');
    END IF;
    v_through := ops.support_latest_client_activity(v_request.id);
    IF v_through <= COALESCE(v_request.triaged_through, '-infinity') THEN
        RETURN jsonb_build_object('skipped', 'Nothing new to read.');
    END IF;
    -- A pass that died leaves its row running; after the lease it is failed so a new one may start.
    UPDATE ops.support_triage SET status = 'FAILED', error = 'Lease expired.', finished_at = NOW()
    WHERE request_id = v_request.id AND status = 'RUNNING' AND started_at <= NOW() - INTERVAL '20 minutes';
    IF EXISTS (SELECT 1 FROM ops.support_triage WHERE request_id = v_request.id AND status = 'RUNNING') THEN
        RETURN jsonb_build_object('skipped', 'Another pass is running.');
    END IF;

    INSERT INTO ops.support_triage (request_id, client_id, session_id, through)
    VALUES (v_request.id, v_request.client_id, p_session_id, v_through)
    RETURNING id INTO v_id;

    RETURN jsonb_build_object(
        'triageId', v_id,
        'requestId', v_request.id,
        'ref', v_request.ref,
        'clientId', v_request.client_id,
        'clientCode', (SELECT client_code FROM tenancy.clients WHERE id = v_request.client_id),
        'clientName', (SELECT client_name FROM tenancy.clients WHERE id = v_request.client_id),
        'outsideReader', COALESCE((SELECT s.outside_reader FROM ops.support_agent_settings s WHERE s.client_id = v_request.client_id), FALSE),
        'through', v_through
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.support_triage_apply(p_triage_id UUID, p_decision JSONB, p_model TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_triage ops.support_triage;
    v_request ops.support_requests;
    v_user UUID;
    v_outcome TEXT := upper(COALESCE(p_decision ->> 'outcome', ''));
    v_text TEXT := btrim(COALESCE(p_decision ->> 'messageText', ''));
    v_html TEXT := NULLIF(btrim(COALESCE(p_decision ->> 'messageHtml', '')), '');
    v_summary TEXT := left(btrim(COALESCE(p_decision ->> 'summary', '')), 4000);
    v_confidence TEXT := upper(COALESCE(NULLIF(p_decision ->> 'confidence', ''), 'MEDIUM'));
    v_item JSONB := p_decision -> 'workItem';
    v_item_id UUID;
    v_item_ref TEXT;
    v_message UUID;
    v_status TEXT;
    v_skip TEXT;
    v_files JSONB := CASE WHEN jsonb_typeof(p_decision -> 'filesRead') = 'array' THEN p_decision -> 'filesRead' ELSE '[]'::JSONB END;
BEGIN
    IF jsonb_array_length(v_files) > 50 THEN v_files := '[]'::JSONB; END IF;
    SELECT * INTO v_triage FROM ops.support_triage WHERE id = p_triage_id FOR UPDATE;
    IF NOT FOUND OR v_triage.status <> 'RUNNING' THEN
        RAISE EXCEPTION 'There is no running pass with that id.' USING ERRCODE = 'P0002';
    END IF;
    SELECT * INTO v_request FROM ops.support_requests WHERE id = v_triage.request_id FOR UPDATE;
    -- Client and request come from the pass, and the session must still be open for exactly them.
    v_user := ops.support_session_user(v_triage.session_id, v_request.client_id, v_request.ref);

    IF v_outcome NOT IN ('REPLIED', 'ASKED', 'ESCALATED', 'BUG_LOGGED', 'ENHANCEMENT_LOGGED') THEN
        RAISE EXCEPTION 'Unknown outcome %.', v_outcome USING ERRCODE = '22023';
    END IF;
    IF v_text = '' THEN RAISE EXCEPTION 'The decision has no message.' USING ERRCODE = '22023'; END IF;
    IF v_confidence NOT IN ('HIGH', 'MEDIUM', 'LOW') THEN v_confidence := 'MEDIUM'; END IF;
    IF v_outcome IN ('BUG_LOGGED', 'ENHANCEMENT_LOGGED') AND (v_item IS NULL OR jsonb_typeof(v_item) <> 'object') THEN
        RAISE EXCEPTION 'A logged bug or enhancement needs its work item.' USING ERRCODE = '22023';
    END IF;

    -- Do not talk over a person, or answer something the person has since added to.
    IF v_request.status = 'CLOSED' THEN
        v_skip := 'The request was closed while the agent worked.';
    ELSIF v_request.agent_mode <> 'AUTO' THEN
        v_skip := 'The request went to the support team while the agent worked.';
    ELSIF EXISTS (SELECT 1 FROM ops.support_messages m WHERE m.request_id = v_request.id AND m.author_kind = 'STAFF' AND m.created_at > v_triage.started_at) THEN
        v_skip := 'Support staff replied while the agent worked.';
    ELSIF ops.support_latest_client_activity(v_request.id) > v_triage.through THEN
        v_skip := 'The person added to the request while the agent worked; it is read again.';
    END IF;
    IF v_skip IS NOT NULL THEN
        UPDATE ops.support_triage
        SET status = 'DONE', outcome = 'SKIPPED', summary = v_skip, model = p_model, files_read = v_files, finished_at = NOW()
        WHERE id = v_triage.id;
        -- A reply that arrived mid-pass stays waiting (triaged_through is left behind it). The other reasons put the request in a person's hands.
        IF ops.support_latest_client_activity(v_request.id) <= v_triage.through THEN
            UPDATE ops.support_requests SET triaged_through = v_triage.through WHERE id = v_request.id;
        END IF;
        RETURN jsonb_build_object('skipped', v_skip);
    END IF;

    IF v_outcome IN ('BUG_LOGGED', 'ENHANCEMENT_LOGGED') THEN
        INSERT INTO ops.support_work_items (kind, title, brief, client_id, request_id)
        VALUES (
            CASE v_outcome WHEN 'BUG_LOGGED' THEN 'BUG' ELSE 'ENHANCEMENT' END,
            btrim(v_item ->> 'title'), btrim(v_item ->> 'brief'), v_request.client_id, v_request.id
        )
        ON CONFLICT (request_id, kind) WHERE status IN ('QUEUED', 'ISSUE_OPEN', 'PR_OPEN') DO NOTHING
        RETURNING id, ref INTO v_item_id, v_item_ref;
        IF v_item_id IS NULL THEN
            SELECT id, ref INTO v_item_id, v_item_ref FROM ops.support_work_items
            WHERE request_id = v_request.id AND kind = CASE v_outcome WHEN 'BUG_LOGGED' THEN 'BUG' ELSE 'ENHANCEMENT' END
              AND status IN ('QUEUED', 'ISSUE_OPEN', 'PR_OPEN');
        END IF;
    END IF;

    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body, body_html)
    VALUES (v_request.id, v_user, 'AGENT', v_text, v_html)
    RETURNING id INTO v_message;

    v_status := CASE v_outcome
        WHEN 'REPLIED' THEN 'ANSWERED'
        WHEN 'ASKED' THEN 'WAITING_ON_CLIENT'
        WHEN 'ESCALATED' THEN 'IN_PROGRESS'
        ELSE 'FIX_IN_PROGRESS'
    END;
    UPDATE ops.support_requests
    SET status = v_status,
        agent_mode = CASE WHEN v_outcome = 'ESCALATED' THEN 'HUMAN' ELSE agent_mode END,
        triaged_through = v_triage.through,
        last_message_at = NOW(),
        updated_at = NOW()
    WHERE id = v_request.id;

    UPDATE ops.support_triage
    SET status = 'DONE', outcome = v_outcome, summary = v_summary, confidence = v_confidence,
        message_id = v_message, work_item_id = v_item_id, model = p_model, files_read = v_files, finished_at = NOW()
    WHERE id = v_triage.id;

    RETURN jsonb_build_object('messageId', v_message, 'status', v_status, 'workItemRef', v_item_ref);
END;
$$;

CREATE OR REPLACE FUNCTION public.support_triage_fail(p_triage_id UUID, p_error TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    UPDATE ops.support_triage
    SET status = 'FAILED', error = left(COALESCE(p_error, 'Failed.'), 2000), finished_at = NOW()
    WHERE id = p_triage_id AND status = 'RUNNING';
$$;

-- 5. Work items: what engineering is handed, and what it reports back.

-- Only ref, kind, title and brief. No client, no request.
CREATE OR REPLACE FUNCTION public.support_work_items_queued(p_limit INTEGER DEFAULT 10)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'ref', w.ref, 'kind', w.kind, 'title', w.title, 'brief', w.brief) ORDER BY w.created_at), '[]'::JSONB)
    FROM (
        SELECT * FROM ops.support_work_items WHERE status = 'QUEUED' AND attempts < 5
        ORDER BY created_at LIMIT GREATEST(COALESCE(p_limit, 10), 1)
    ) w;
$$;

CREATE OR REPLACE FUNCTION public.support_work_items_open()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'ref', w.ref, 'status', w.status, 'issueNumber', w.issue_number, 'prUrl', w.pr_url) ORDER BY w.created_at), '[]'::JSONB)
    FROM ops.support_work_items w WHERE w.status IN ('ISSUE_OPEN', 'PR_OPEN');
$$;

CREATE OR REPLACE FUNCTION public.support_work_item_set(
    p_id UUID,
    p_status TEXT,
    p_issue_url TEXT DEFAULT NULL,
    p_issue_number INTEGER DEFAULT NULL,
    p_pr_url TEXT DEFAULT NULL,
    p_error TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, pg_temp
AS $$
DECLARE
    v_item ops.support_work_items;
    v_status TEXT := upper(btrim(p_status));
BEGIN
    SELECT * INTO v_item FROM ops.support_work_items WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'There is no such work item.' USING ERRCODE = 'P0002'; END IF;
    IF v_status NOT IN ('QUEUED', 'ISSUE_OPEN', 'PR_OPEN', 'MERGED', 'REJECTED', 'FAILED') THEN
        RAISE EXCEPTION 'Unknown work item status %.', v_status USING ERRCODE = '22023';
    END IF;
    UPDATE ops.support_work_items
    SET status = v_status,
        issue_url = COALESCE(NULLIF(btrim(p_issue_url), ''), issue_url),
        issue_number = COALESCE(p_issue_number, issue_number),
        pr_url = COALESCE(NULLIF(btrim(p_pr_url), ''), pr_url),
        last_error = NULLIF(left(COALESCE(p_error, ''), 2000), ''),
        attempts = CASE WHEN p_error IS NOT NULL AND btrim(p_error) <> '' THEN attempts + 1 ELSE attempts END,
        updated_at = NOW()
    WHERE id = v_item.id;
    -- The pull request shows on the request it came from, the way staff link one.
    IF NULLIF(btrim(p_pr_url), '') IS NOT NULL THEN
        UPDATE ops.support_requests SET pr_url = btrim(p_pr_url), updated_at = NOW() WHERE id = v_item.request_id;
    END IF;
END;
$$;

-- 6. The request as people and staff read it: formatted bodies, and what the agent decided (staff only).
CREATE OR REPLACE FUNCTION public.support_request_get(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_id);
    v_staff BOOLEAN := ops.support_is_staff_for(v_row.client_id);
BEGIN
    RETURN jsonb_build_object(
        'id', v_row.id,
        'ref', v_row.ref,
        'clientId', v_row.client_id,
        'clientName', (SELECT client_name FROM tenancy.clients WHERE id = v_row.client_id),
        'title', v_row.title,
        'body', v_row.body,
        'kind', v_row.kind,
        'status', v_row.status,
        'priority', v_row.priority,
        'requestedBy', ops.support_person_name(v_row.requested_by),
        'mine', v_row.requested_by = auth.uid(),
        'pagePath', v_row.page_path,
        'pageTab', v_row.page_tab,
        'asOfDate', v_row.as_of_date,
        'knowledgeDate', v_row.knowledge_date,
        'prUrl', v_row.pr_url,
        'createdAt', v_row.created_at,
        'lastMessageAt', v_row.last_message_at,
        'isStaff', v_staff,
        'canReply', v_staff OR v_row.requested_by = auth.uid() OR tenancy.has_permission(v_row.client_id, 'support.manage'),
        'agentMode', v_row.agent_mode,
        'messages', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', m.id,
                'authorKind', m.author_kind,
                'authorName', CASE m.author_kind WHEN 'AGENT' THEN 'Support agent' ELSE ops.support_person_name(m.author_id) END,
                'mine', m.author_id = auth.uid(),
                'body', m.body,
                'bodyHtml', m.body_html,
                'createdAt', m.created_at
            ) ORDER BY m.created_at)
            FROM ops.support_messages m WHERE m.request_id = v_row.id
        ), '[]'::JSONB),
        'attachments', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', a.id,
                'messageId', a.message_id,
                'storagePath', a.storage_path,
                'fileName', a.file_name,
                'contentType', a.content_type,
                'sizeBytes', a.size_bytes,
                'uploadedBy', ops.support_person_name(a.uploaded_by),
                'createdAt', a.created_at
            ) ORDER BY a.created_at)
            FROM ops.support_attachments a WHERE a.request_id = v_row.id
        ), '[]'::JSONB),
        -- What the agent decided and why, for staff only. The person never receives this.
        'triage', CASE WHEN v_staff THEN COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', t.id,
                'outcome', t.outcome,
                'status', t.status,
                'summary', COALESCE(t.summary, t.error),
                'confidence', t.confidence,
                'workItemRef', w.ref,
                'workItemKind', w.kind,
                'workItemStatus', w.status,
                'issueUrl', w.issue_url,
                'filesRead', t.files_read,
                'startedAt', t.started_at
            ) ORDER BY t.started_at DESC)
            FROM ops.support_triage t LEFT JOIN ops.support_work_items w ON w.id = t.work_item_id
            WHERE t.request_id = v_row.id
        ), '[]'::JSONB) ELSE '[]'::JSONB END
    );
END;
$$;

-- Staff hand a request back to the agent, or take it from the agent.
CREATE OR REPLACE FUNCTION public.support_request_agent_mode(p_id UUID, p_mode TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_id);
    v_mode TEXT := upper(btrim(COALESCE(p_mode, '')));
BEGIN
    IF NOT ops.support_is_staff_for(v_row.client_id) THEN
        RAISE EXCEPTION 'Only platform support can change who is handling a request.' USING ERRCODE = '42501';
    END IF;
    IF v_mode NOT IN ('AUTO', 'HUMAN') THEN RAISE EXCEPTION 'The mode is AUTO or HUMAN.' USING ERRCODE = '22023'; END IF;
    -- Returning it to the agent: it reads only what the person adds from now on.
    UPDATE ops.support_requests
    SET agent_mode = v_mode,
        triaged_through = CASE WHEN v_mode = 'AUTO' THEN ops.support_latest_client_activity(v_row.id) ELSE triaged_through END,
        updated_at = NOW()
    WHERE id = v_row.id;
END;
$$;

-- Turns the outside reader on or off for one client. For the people who run the platform (the service role),
-- as support agent accounts are set up: scripts/support-agent.mts reader.
CREATE OR REPLACE FUNCTION public.support_agent_setting_set(p_client_id UUID, p_outside_reader BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = p_client_id) THEN
        RAISE EXCEPTION 'There is no such client.' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO ops.support_agent_settings (client_id, outside_reader) VALUES (p_client_id, COALESCE(p_outside_reader, FALSE))
    ON CONFLICT (client_id) DO UPDATE SET outside_reader = EXCLUDED.outside_reader, updated_at = NOW();
END;
$$;

-- 7. Grants. The agent's work is done by the service role; staff and people reach only the two reads above.
REVOKE ALL ON FUNCTION ops.support_latest_client_activity(UUID), ops.support_session_user(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_triage_pending(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.job_run_support_watch() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_triage_target(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_triage_claim(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_triage_apply(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_triage_fail(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_agent_setting_set(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_agent_setting_set(UUID, BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION public.support_work_items_queued(INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_work_items_open() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.support_work_item_set(UUID, TEXT, TEXT, INTEGER, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_triage_pending(INTEGER), public.job_run_support_watch(), public.support_triage_target(UUID), public.support_triage_claim(UUID, UUID),
    public.support_triage_apply(UUID, JSONB, TEXT), public.support_triage_fail(UUID, TEXT), public.support_work_items_queued(INTEGER),
    public.support_work_items_open(), public.support_work_item_set(UUID, TEXT, TEXT, INTEGER, TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.support_request_agent_mode(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_request_agent_mode(UUID, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.support_request_get(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_request_get(UUID) TO authenticated;

-- 8. Platform schedules: look for waiting requests every minute; hand queued work items on and follow their pull requests every five.
INSERT INTO ops.job_schedules (
    client_id, schedule_code, schedule_name, job_type, payload, cron_expression,
    timezone, is_active, max_attempts, next_run_at, created_by
)
SELECT NULL, 'SUPPORT_WATCH', 'Support requests waiting for the agent', 'support.watch', '{}'::jsonb, '* * * * *', 'UTC', TRUE, 3, NOW(), NULL
WHERE NOT EXISTS (SELECT 1 FROM ops.job_schedules WHERE client_id IS NULL AND schedule_code = 'SUPPORT_WATCH');

INSERT INTO ops.job_schedules (
    client_id, schedule_code, schedule_name, job_type, payload, cron_expression,
    timezone, is_active, max_attempts, next_run_at, created_by
)
SELECT NULL, 'SUPPORT_ENGINEER', 'Support bugs and enhancements for engineering', 'support.engineer', '{}'::jsonb, '*/5 * * * *', 'UTC', TRUE, 3, NOW(), NULL
WHERE NOT EXISTS (SELECT 1 FROM ops.job_schedules WHERE client_id IS NULL AND schedule_code = 'SUPPORT_ENGINEER');

NOTIFY pgrst, 'reload schema';
