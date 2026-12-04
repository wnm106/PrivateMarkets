-- Support requests: a client's questions and problems, a conversation on each,
-- and the files attached to them. See docs/SUPPORT_REQUESTS.md.
--
-- Who sees a request:
--   - the person who filed it,
--   - anyone in its client holding support.manage (Client Administrator, and
--     the client's support agent account, which reads only), and
--   - platform staff (tenant admins). In support mode, staff see the client
--     they are supporting only.
-- Everything is reached through the support_* functions below, which apply
-- that rule; the tables grant nothing directly.

-- 1. The permission.
INSERT INTO tenancy.permissions (permission_code, description) VALUES
    ('support.manage', 'See and answer every support request for the client, not only your own')
ON CONFLICT (permission_code) DO NOTHING;

INSERT INTO tenancy.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM tenancy.roles r
JOIN tenancy.permissions p ON p.permission_code = 'support.manage'
WHERE r.role_code IN ('CLIENT_ADMIN', 'SUPPORT_AGENT') AND r.client_id IS NULL
ON CONFLICT DO NOTHING;

-- 2. The tables.
CREATE SEQUENCE IF NOT EXISTS ops.support_request_number;

CREATE TABLE IF NOT EXISTS ops.support_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ref TEXT NOT NULL UNIQUE DEFAULT ('SR-' || lpad(nextval('ops.support_request_number')::TEXT, 5, '0')),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
    body TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'QUESTION' CHECK (kind IN ('QUESTION', 'PROBLEM', 'DATA', 'REQUEST')),
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'ANSWERED', 'WAITING_ON_CLIENT', 'FIX_IN_PROGRESS', 'RESOLVED', 'CLOSED')),
    priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
    page_path TEXT,
    page_tab TEXT,
    as_of_date DATE,
    knowledge_date TIMESTAMPTZ,
    pr_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_requests_client ON ops.support_requests (client_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_requests_requester ON ops.support_requests (requested_by, last_message_at DESC);
COMMENT ON TABLE ops.support_requests IS
    'A support request from a member of a client: what they asked, the page and dates they were on, and where it stands. Read and written only through the support_* functions.';

CREATE TABLE IF NOT EXISTS ops.support_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES ops.support_requests(id) ON DELETE CASCADE,
    author_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    author_kind TEXT NOT NULL CHECK (author_kind IN ('PERSON', 'STAFF', 'AGENT')),
    body TEXT NOT NULL CHECK (length(btrim(body)) > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_messages_request ON ops.support_messages (request_id, created_at);
COMMENT ON TABLE ops.support_messages IS
    'The conversation on a support request. author_kind says whether a person in the client, platform staff or an agent wrote it.';

CREATE TABLE IF NOT EXISTS ops.support_attachments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL REFERENCES ops.support_requests(id) ON DELETE CASCADE,
    message_id UUID REFERENCES ops.support_messages(id) ON DELETE SET NULL,
    storage_path TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    content_type TEXT,
    size_bytes BIGINT,
    uploaded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_support_attachments_request ON ops.support_attachments (request_id, created_at);
COMMENT ON TABLE ops.support_attachments IS
    'Files on a support request, kept in the support bucket at <client id>/<request id>/<file>.';

CREATE TABLE IF NOT EXISTS ops.support_reads (
    request_id UUID NOT NULL REFERENCES ops.support_requests(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (request_id, user_id)
);
COMMENT ON TABLE ops.support_reads IS 'When each person last read each support request, for unread marks.';

ALTER TABLE ops.support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.support_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ops.support_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ops.support_requests, ops.support_messages, ops.support_attachments, ops.support_reads FROM PUBLIC, anon, authenticated;
GRANT ALL ON ops.support_requests, ops.support_messages, ops.support_attachments, ops.support_reads TO service_role;

-- 3. Who sees what.

-- Staff for a client: a tenant admin, held to the client they support while in support mode.
CREATE OR REPLACE FUNCTION ops.support_is_staff_for(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT tenancy.is_tenant_admin()
       AND COALESCE(tenancy.active_impersonation_client_id() = p_client_id, TRUE);
$$;

CREATE OR REPLACE FUNCTION ops.support_can_see(p_client_id UUID, p_requested_by UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT ops.support_is_staff_for(p_client_id)
        OR (
            p_client_id IN (SELECT tenancy.current_client_ids())
            AND (p_requested_by = auth.uid() OR tenancy.has_permission(p_client_id, 'support.manage'))
        );
$$;

-- The request, if the caller may see it. Raises otherwise, the same way whether or not it exists.
CREATE OR REPLACE FUNCTION ops.support_request_for_caller(p_id UUID)
RETURNS ops.support_requests
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests;
BEGIN
    SELECT * INTO v_row FROM ops.support_requests WHERE id = p_id;
    IF NOT FOUND OR NOT ops.support_can_see(v_row.client_id, v_row.requested_by) THEN
        RAISE EXCEPTION 'There is no such support request, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION ops.support_person_name(p_user_id UUID)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT COALESCE(NULLIF(btrim(p.display_name), ''), u.email::TEXT, 'Someone')
    FROM auth.users u LEFT JOIN tenancy.profiles p ON p.id = u.id
    WHERE u.id = p_user_id;
$$;

REVOKE ALL ON FUNCTION ops.support_is_staff_for(UUID), ops.support_can_see(UUID, UUID), ops.support_request_for_caller(UUID), ops.support_person_name(UUID)
    FROM PUBLIC, anon;


-- 4. Reading.

-- The requests the caller can see, newest activity first. Staff may narrow to one client.
CREATE OR REPLACE FUNCTION public.support_requests_list(p_client_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    WITH seen AS (
        SELECT r.*
        FROM ops.support_requests r
        WHERE (p_client_id IS NULL OR r.client_id = p_client_id)
          AND ops.support_can_see(r.client_id, r.requested_by)
        ORDER BY r.last_message_at DESC
        LIMIT 500
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', s.id,
        'ref', s.ref,
        'clientId', s.client_id,
        'clientName', c.client_name,
        'title', s.title,
        'kind', s.kind,
        'status', s.status,
        'priority', s.priority,
        'requestedBy', ops.support_person_name(s.requested_by),
        'mine', s.requested_by = auth.uid(),
        'createdAt', s.created_at,
        'lastMessageAt', s.last_message_at,
        'messageCount', (SELECT count(*) FROM ops.support_messages m WHERE m.request_id = s.id),
        'unread', EXISTS (
            SELECT 1 FROM ops.support_messages m
            WHERE m.request_id = s.id
              AND m.author_id IS DISTINCT FROM auth.uid()
              AND m.created_at > COALESCE((SELECT rd.read_at FROM ops.support_reads rd WHERE rd.request_id = s.id AND rd.user_id = auth.uid()), '-infinity')
        ),
        'prUrl', s.pr_url
    ) ORDER BY s.last_message_at DESC), '[]'::JSONB)
    FROM seen s
    JOIN tenancy.clients c ON c.id = s.client_id;
$$;

-- One request with its conversation and files.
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
        'messages', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', m.id,
                'authorKind', m.author_kind,
                'authorName', CASE m.author_kind WHEN 'AGENT' THEN 'Support agent' ELSE ops.support_person_name(m.author_id) END,
                'mine', m.author_id = auth.uid(),
                'body', m.body,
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
        ), '[]'::JSONB)
    );
END;
$$;

-- How many requests have a message the caller has not read.
CREATE OR REPLACE FUNCTION public.support_unread_count()
RETURNS INTEGER
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT count(*)::INTEGER
    FROM ops.support_requests r
    WHERE r.status NOT IN ('RESOLVED', 'CLOSED')
      AND ops.support_can_see(r.client_id, r.requested_by)
      AND EXISTS (
          SELECT 1 FROM ops.support_messages m
          WHERE m.request_id = r.id
            AND m.author_id IS DISTINCT FROM auth.uid()
            AND m.created_at > COALESCE((SELECT rd.read_at FROM ops.support_reads rd WHERE rd.request_id = r.id AND rd.user_id = auth.uid()), '-infinity')
      );
$$;

-- 5. Writing.

-- Files a request in one of the caller's clients. With no client named, the
-- caller's only client. The page, tab and dates say where they were.
CREATE OR REPLACE FUNCTION public.support_request_create(
    p_title TEXT,
    p_body TEXT,
    p_kind TEXT DEFAULT 'QUESTION',
    p_priority TEXT DEFAULT 'NORMAL',
    p_client_id UUID DEFAULT NULL,
    p_page_path TEXT DEFAULT NULL,
    p_page_tab TEXT DEFAULT NULL,
    p_as_of_date DATE DEFAULT NULL,
    p_knowledge_date TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_user UUID := auth.uid();
    v_client UUID := p_client_id;
    v_clients UUID[];
    v_row ops.support_requests;
BEGIN
    IF v_user IS NULL THEN
        RAISE EXCEPTION 'Sign in to ask for help.' USING ERRCODE = '42501';
    END IF;
    SELECT array_agg(id) INTO v_clients FROM tenancy.current_client_ids() AS id;
    IF v_client IS NULL THEN
        IF COALESCE(array_length(v_clients, 1), 0) <> 1 THEN
            RAISE EXCEPTION 'Choose the client this request is for.' USING ERRCODE = '22023';
        END IF;
        v_client := v_clients[1];
    ELSIF NOT (v_client = ANY (COALESCE(v_clients, ARRAY[]::UUID[]))) THEN
        RAISE EXCEPTION 'You can ask for help only in a client you work in.' USING ERRCODE = '42501';
    END IF;
    IF NULLIF(btrim(p_title), '') IS NULL THEN
        RAISE EXCEPTION 'Give the request a title.' USING ERRCODE = '22023';
    END IF;

    INSERT INTO ops.support_requests (client_id, requested_by, title, body, kind, priority, page_path, page_tab, as_of_date, knowledge_date)
    VALUES (
        v_client, v_user, left(btrim(p_title), 200), COALESCE(btrim(p_body), ''),
        COALESCE(NULLIF(upper(p_kind), ''), 'QUESTION'), COALESCE(NULLIF(upper(p_priority), ''), 'NORMAL'),
        NULLIF(left(btrim(p_page_path), 500), ''), NULLIF(left(btrim(p_page_tab), 100), ''), p_as_of_date, p_knowledge_date
    )
    RETURNING * INTO v_row;
    INSERT INTO ops.support_reads (request_id, user_id) VALUES (v_row.id, v_user);
    RETURN jsonb_build_object('id', v_row.id, 'ref', v_row.ref);
END;
$$;

-- Adds a message. A reply from staff marks the request answered; a reply from
-- the client reopens one that was answered, waiting or resolved.
CREATE OR REPLACE FUNCTION public.support_message_add(p_request_id UUID, p_body TEXT)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_request_id);
    v_staff BOOLEAN := ops.support_is_staff_for(v_row.client_id);
    v_kind TEXT;
    v_id UUID;
BEGIN
    IF NULLIF(btrim(p_body), '') IS NULL THEN
        RAISE EXCEPTION 'Write a message first.' USING ERRCODE = '22023';
    END IF;
    IF v_row.status = 'CLOSED' AND NOT v_staff THEN
        RAISE EXCEPTION 'This request is closed. Ask a new one.' USING ERRCODE = '22023';
    END IF;
    v_kind := CASE
        WHEN v_staff THEN 'STAFF'
        WHEN tenancy.is_support_agent() THEN 'AGENT'
        ELSE 'PERSON'
    END;
    INSERT INTO ops.support_messages (request_id, author_id, author_kind, body)
    VALUES (v_row.id, auth.uid(), v_kind, btrim(p_body))
    RETURNING id INTO v_id;
    UPDATE ops.support_requests
    SET last_message_at = NOW(),
        updated_at = NOW(),
        status = CASE
            WHEN v_kind IN ('STAFF', 'AGENT') AND status IN ('OPEN', 'IN_PROGRESS') THEN 'ANSWERED'
            WHEN v_kind = 'PERSON' AND status IN ('ANSWERED', 'WAITING_ON_CLIENT', 'RESOLVED') THEN 'OPEN'
            ELSE status
        END
    WHERE id = v_row.id;
    INSERT INTO ops.support_reads (request_id, user_id) VALUES (v_row.id, auth.uid())
    ON CONFLICT (request_id, user_id) DO UPDATE SET read_at = NOW();
    RETURN v_id;
END;
$$;

-- Changes where a request stands. Staff set anything. The person who filed it,
-- or a support manager in the client, may mark it resolved or reopen it.
CREATE OR REPLACE FUNCTION public.support_request_update(
    p_id UUID,
    p_status TEXT DEFAULT NULL,
    p_priority TEXT DEFAULT NULL,
    p_pr_url TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_id);
    v_staff BOOLEAN := ops.support_is_staff_for(v_row.client_id);
    v_status TEXT := NULLIF(upper(btrim(p_status)), '');
BEGIN
    IF NOT v_staff THEN
        IF p_priority IS NOT NULL OR p_pr_url IS NOT NULL OR (v_status IS NOT NULL AND v_status NOT IN ('RESOLVED', 'OPEN')) THEN
            RAISE EXCEPTION 'Only platform support can change that. You can mark the request resolved or reopen it.' USING ERRCODE = '42501';
        END IF;
    END IF;
    UPDATE ops.support_requests
    SET status = COALESCE(v_status, status),
        priority = COALESCE(NULLIF(upper(btrim(p_priority)), ''), priority),
        pr_url = CASE WHEN p_pr_url IS NULL THEN pr_url ELSE NULLIF(btrim(p_pr_url), '') END,
        updated_at = NOW()
    WHERE id = v_row.id;
END;
$$;

-- Records a file already uploaded to the support bucket under the request's folder.
CREATE OR REPLACE FUNCTION public.support_attachment_add(
    p_request_id UUID,
    p_storage_path TEXT,
    p_file_name TEXT,
    p_content_type TEXT DEFAULT NULL,
    p_size_bytes BIGINT DEFAULT NULL,
    p_message_id UUID DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_request_id);
    v_id UUID;
BEGIN
    IF p_storage_path IS NULL OR p_storage_path NOT LIKE (v_row.client_id::TEXT || '/' || v_row.id::TEXT || '/%') THEN
        RAISE EXCEPTION 'The file is not in this request''s folder.' USING ERRCODE = '22023';
    END IF;
    IF p_message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ops.support_messages WHERE id = p_message_id AND request_id = v_row.id) THEN
        RAISE EXCEPTION 'That message is not on this request.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO ops.support_attachments (request_id, message_id, storage_path, file_name, content_type, size_bytes, uploaded_by)
    VALUES (v_row.id, p_message_id, p_storage_path, left(COALESCE(NULLIF(btrim(p_file_name), ''), 'file'), 255), p_content_type, p_size_bytes, auth.uid())
    RETURNING id INTO v_id;
    UPDATE ops.support_requests SET updated_at = NOW() WHERE id = v_row.id;
    RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.support_mark_read(p_id UUID)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
DECLARE
    v_row ops.support_requests := ops.support_request_for_caller(p_id);
BEGIN
    INSERT INTO ops.support_reads (request_id, user_id) VALUES (v_row.id, auth.uid())
    ON CONFLICT (request_id, user_id) DO UPDATE SET read_at = NOW();
END;
$$;

REVOKE ALL ON FUNCTION public.support_requests_list(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_request_get(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_unread_count() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_request_create(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_message_add(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_request_update(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_attachment_add(UUID, TEXT, TEXT, TEXT, BIGINT, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.support_mark_read(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_requests_list(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_get(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_unread_count() TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_create(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, DATE, TIMESTAMPTZ) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_message_add(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_update(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_attachment_add(UUID, TEXT, TEXT, TEXT, BIGINT, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_mark_read(UUID) TO authenticated;

-- 6. Files: support/<client id>/<request id>/<file>, readable and writable by whoever can see the request.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('support', 'support', FALSE, 20971520)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.support_can_see_file(p_name TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ops, tenancy, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM ops.support_requests r
        WHERE split_part(p_name, '/', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND r.id = split_part(p_name, '/', 2)::UUID
          AND r.client_id::TEXT = split_part(p_name, '/', 1)
          AND ops.support_can_see(r.client_id, r.requested_by)
    );
$$;
REVOKE ALL ON FUNCTION public.support_can_see_file(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_can_see_file(TEXT) TO authenticated;

DROP POLICY IF EXISTS "Support files read by who sees the request" ON storage.objects;
CREATE POLICY "Support files read by who sees the request" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'support' AND public.support_can_see_file(name));
DROP POLICY IF EXISTS "Support files added by who sees the request" ON storage.objects;
CREATE POLICY "Support files added by who sees the request" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'support' AND public.support_can_see_file(name));

NOTIFY pgrst, 'reload schema';
