-- Agent notices (docs/AGENT_NOTICES.md): the staging queue an agent's notice waits in between arriving
-- and becoming a workflow draft on its facility.
--
-- A notice is read (its kind and the global figures it states), matched to the facility it is about,
-- checked against the terms and the facility's global figures, and proposed as a draft of the existing
-- Contract roll, Global paydown or Restructuring workflow (accounting.workflow_batches). Nothing in this
-- table touches the books: the draft does, once it is approved and booked as any workflow is.
--
-- What changes:
--   1. LOANX_ID on a security: the identifier loan agents and pricing services use, matched first with
--      CUSIP and ISIN.
--   2. accounting.agent_notices: each notice, once per client by its file's content (a copy counts as a
--      copy, not a second notice), with what was read, what a person corrected, the facility matched
--      and how, the repeat or revision it is, and the workflow drafts made from it.
--   3. The functions the Agent notices screen calls. Reading needs membership in the client; receiving,
--      correcting, deciding and drafting need accounting.manage there.
--
-- Known: a notice is known from received_at. A read with a Knowledge date leaves out notices received
-- after it, so the queue as known then is the queue a person saw then.
--
-- Schema and functions only. The AGENT_NOTICE document type is in supabase/seed/agent_notice_document_type.sql.

-- ---------------------------------------------------------------------------
-- 1. LoanX ID.
-- ---------------------------------------------------------------------------

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES ('LOANX_ID', 'LoanX ID', 'STRING',
        'The facility''s LoanX identifier (LXID), as loan agents and pricing services name it. Agent notices are matched to a facility by CUSIP, ISIN or LoanX ID first.',
        'SECURITY', NULL, FALSE, FALSE, 100, 'Identifiers', 20, TRUE, TRUE, FALSE, 'NONE')
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name, description = EXCLUDED.description
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- Every security template that carries a CUSIP carries the LoanX ID beside it.
INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT DISTINCT taa.template_id, a.id, FALSE, 100, COALESCE(taa.display_order, 0) + 1
FROM metadata_register.template_attribute_assignments taa
JOIN metadata_register.attribute_register c ON c.id = taa.attribute_id AND c.attribute_code = 'CUSIP'
JOIN metadata_register.attribute_register a ON a.attribute_code = 'LOANX_ID'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. The queue.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS accounting.agent_notices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL,
    source TEXT NOT NULL DEFAULT 'UPLOAD' CHECK (source IN ('UPLOAD', 'PASTE', 'EMAIL')),
    file_name TEXT NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 300),
    media_type TEXT,
    size_bytes BIGINT,
    -- The file's content: the same file for the same client is one notice, however often it arrives.
    sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    copies INTEGER NOT NULL DEFAULT 1,
    last_copy_at TIMESTAMPTZ,
    -- The file as kept: a document of type AGENT_NOTICE, linked to its facility and borrower once matched.
    document_id UUID,
    storage_path TEXT,
    -- The words read, an email's subject and sender, and the reading (notice-reader.ts) with each field's place.
    body TEXT NOT NULL,
    subject TEXT,
    sender TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('RATE_SET', 'PAYDOWN', 'PREPAYMENT', 'RESTRUCTURING', 'INTEREST', 'PIK', 'FEE', 'OTHER')),
    reading JSONB NOT NULL,
    -- What a person changed, by field (and kind), laid over the reading; the reading itself is never changed.
    corrections JSONB NOT NULL DEFAULT '{}'::JSONB,
    -- The facility (a SECURITY) and how it was found: {method, score, candidates}.
    security_id UUID,
    match JSONB NOT NULL DEFAULT '{}'::JSONB,
    effective_date DATE,
    agent_reference TEXT,
    -- kind | facility | effective date | amount: the same event told twice.
    notice_key TEXT,
    status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'DRAFTED', 'FILED', 'REJECTED', 'REPEAT', 'SUPERSEDED')),
    repeat_of UUID REFERENCES accounting.agent_notices(id),
    supersedes UUID REFERENCES accounting.agent_notices(id),
    -- The workflow drafts made from it (accounting.workflow_batches), newest last.
    batch_ids UUID[] NOT NULL DEFAULT '{}',
    note TEXT,
    received_by UUID,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    UNIQUE (client_id, sha256)
);
COMMENT ON TABLE accounting.agent_notices IS
    'Agent notices waiting between arrival and a workflow draft: what each said (read and corrected), the facility it is about and how it was matched, whether it repeats or revises another, and the drafts made from it. Nothing here touches the books. Known from received_at.';
CREATE INDEX IF NOT EXISTS agent_notices_client_idx ON accounting.agent_notices (client_id, received_at DESC);
CREATE INDEX IF NOT EXISTS agent_notices_security_idx ON accounting.agent_notices (security_id, effective_date);
CREATE INDEX IF NOT EXISTS agent_notices_key_idx ON accounting.agent_notices (client_id, notice_key) WHERE notice_key IS NOT NULL;
ALTER TABLE accounting.agent_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.agent_notices FROM PUBLIC, anon, authenticated;

SELECT kept.watch('accounting.agent_notices');

-- ---------------------------------------------------------------------------
-- 3. Functions.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION accounting.notice_can_manage(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT ops.is_service_role()
        OR (p_client_id IN (SELECT tenancy.current_client_ids()) AND COALESCE(tenancy.has_permission(p_client_id, 'accounting.manage'), FALSE));
$$;
REVOKE ALL ON FUNCTION accounting.notice_can_manage(UUID) FROM PUBLIC, anon, authenticated;

-- A notice as the screen reads it. The words are left out of a list (p_with_body false).
CREATE OR REPLACE FUNCTION accounting.notice_json(n accounting.agent_notices, p_with_body BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'id', n.id, 'clientId', n.client_id, 'source', n.source, 'fileName', n.file_name, 'mediaType', n.media_type, 'sizeBytes', n.size_bytes,
        'copies', n.copies, 'lastCopyAt', n.last_copy_at, 'documentId', n.document_id, 'storagePath', n.storage_path,
        'subject', n.subject, 'sender', n.sender, 'kind', n.kind, 'reading', n.reading, 'corrections', n.corrections,
        'securityId', n.security_id, 'match', n.match, 'effectiveDate', n.effective_date, 'agentReference', n.agent_reference,
        'noticeKey', n.notice_key, 'status', n.status, 'repeatOf', n.repeat_of, 'supersedes', n.supersedes,
        'supersededBy', (SELECT s.id FROM accounting.agent_notices s WHERE s.supersedes = n.id ORDER BY s.received_at DESC LIMIT 1),
        'batchIds', to_jsonb(n.batch_ids), 'note', n.note,
        'receivedBy', n.received_by, 'receivedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = n.received_by), 'receivedAt', n.received_at,
        'reviewedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = n.reviewed_by), 'reviewedAt', n.reviewed_at,
        'decidedByName', (SELECT p.display_name FROM tenancy.profiles p WHERE p.id = n.decided_by), 'decidedAt', n.decided_at,
        'canManage', accounting.notice_can_manage(n.client_id)
    ) || CASE WHEN p_with_body THEN jsonb_build_object('body', n.body) ELSE '{}'::JSONB END;
$$;
REVOKE ALL ON FUNCTION accounting.notice_json(accounting.agent_notices, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- Receive a notice. The same file again for the same client counts a copy and returns the notice it
-- already is, with duplicate: true. A notice that revises another marks that one SUPERSEDED.
CREATE OR REPLACE FUNCTION public.accounting_agent_notice_receive(p_client_id UUID, p_notice JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.agent_notices;
    v_sha TEXT := lower(btrim(COALESCE(p_notice ->> 'sha256', '')));
    v_repeat UUID := NULLIF(p_notice ->> 'repeatOf', '')::UUID;
    v_supersedes UUID := NULLIF(p_notice ->> 'supersedes', '')::UUID;
    v_security UUID := NULLIF(p_notice ->> 'securityId', '')::UUID;
BEGIN
    IF p_client_id IS NULL OR NOT accounting.notice_can_manage(p_client_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission in this client to receive agent notices.' USING ERRCODE = '42501';
    END IF;
    IF COALESCE(btrim(p_notice ->> 'body'), '') = '' THEN
        RAISE EXCEPTION 'The notice has no words to read.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_row FROM accounting.agent_notices WHERE client_id = p_client_id AND sha256 = v_sha;
    IF FOUND THEN
        UPDATE accounting.agent_notices SET copies = copies + 1, last_copy_at = NOW() WHERE id = v_row.id RETURNING * INTO v_row;
        RETURN accounting.notice_json(v_row) || jsonb_build_object('duplicate', TRUE);
    END IF;

    -- A repeat or a revision names a notice of the same client; anything else is dropped, not trusted.
    IF v_repeat IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.agent_notices WHERE id = v_repeat AND client_id = p_client_id) THEN v_repeat := NULL; END IF;
    IF v_supersedes IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounting.agent_notices WHERE id = v_supersedes AND client_id = p_client_id) THEN v_supersedes := NULL; END IF;
    -- A facility the caller cannot see is not matched.
    IF v_security IS NOT NULL AND NOT (ops.is_service_role() OR COALESCE(tenancy.has_entity_access(v_security, 'READ'), FALSE)) THEN v_security := NULL; END IF;

    INSERT INTO accounting.agent_notices (
        client_id, source, file_name, media_type, size_bytes, sha256, document_id, storage_path, body, subject, sender,
        kind, reading, security_id, match, effective_date, agent_reference, notice_key, status, repeat_of, supersedes, received_by
    ) VALUES (
        p_client_id, COALESCE(NULLIF(p_notice ->> 'source', ''), 'UPLOAD'), left(COALESCE(NULLIF(btrim(p_notice ->> 'fileName'), ''), 'notice'), 300),
        p_notice ->> 'mediaType', NULLIF(p_notice ->> 'sizeBytes', '')::BIGINT, v_sha, NULLIF(p_notice ->> 'documentId', '')::UUID, p_notice ->> 'storagePath',
        p_notice ->> 'body', left(p_notice ->> 'subject', 500), left(p_notice ->> 'sender', 300),
        COALESCE(NULLIF(p_notice ->> 'kind', ''), 'OTHER'), COALESCE(p_notice -> 'reading', '{}'::JSONB), v_security, COALESCE(p_notice -> 'match', '{}'::JSONB),
        NULLIF(p_notice ->> 'effectiveDate', '')::DATE, left(p_notice ->> 'agentReference', 120), left(p_notice ->> 'noticeKey', 300),
        CASE WHEN v_repeat IS NOT NULL THEN 'REPEAT' ELSE 'RECEIVED' END, v_repeat, v_supersedes, auth.uid()
    ) RETURNING * INTO v_row;

    IF v_supersedes IS NOT NULL THEN
        UPDATE accounting.agent_notices SET status = 'SUPERSEDED', decided_by = auth.uid(), decided_at = NOW(),
               note = left(concat_ws(' ', note, 'Replaced by a revised notice received ' || to_char(NOW(), 'YYYY-MM-DD') || '.'), 2000)
         WHERE id = v_supersedes AND status IN ('RECEIVED', 'DRAFTED', 'REPEAT');
    END IF;
    RETURN accounting.notice_json(v_row) || jsonb_build_object('duplicate', FALSE);
END;
$$;
COMMENT ON FUNCTION public.accounting_agent_notice_receive(UUID, JSONB) IS
    'Receives an agent notice into the queue: { sha256, fileName, mediaType, sizeBytes, source, documentId, storagePath, body, subject, sender, kind, reading, securityId, match, effectiveDate, agentReference, noticeKey, repeatOf, supersedes }. The same file again counts a copy and returns the notice with duplicate true. Needs accounting.manage.';

-- The queue: every notice of the caller's clients, as known at p_known (all when null), newest first.
CREATE OR REPLACE FUNCTION public.accounting_agent_notices(p_known TIMESTAMPTZ DEFAULT NULL, p_limit INTEGER DEFAULT 500)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(accounting.notice_json(n) ORDER BY n.received_at DESC), '[]'::JSONB)
    FROM (
        SELECT * FROM accounting.agent_notices n
        WHERE n.client_id IN (SELECT tenancy.current_client_ids())
          AND (p_known IS NULL OR n.received_at <= p_known)
        ORDER BY n.received_at DESC
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 500), 1), 2000)
    ) n;
$$;

-- One notice with its words.
CREATE OR REPLACE FUNCTION public.accounting_agent_notice(p_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
    SELECT accounting.notice_json(n, TRUE) FROM accounting.agent_notices n
    WHERE n.id = p_id AND n.client_id IN (SELECT tenancy.current_client_ids());
$$;

CREATE OR REPLACE FUNCTION accounting.notice_for_change(p_id UUID)
RETURNS accounting.agent_notices
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.agent_notices;
BEGIN
    SELECT * INTO v_row FROM accounting.agent_notices WHERE id = p_id AND client_id IN (SELECT tenancy.current_client_ids());
    IF NOT FOUND THEN
        RAISE EXCEPTION 'There is no such notice, or you cannot see it.' USING ERRCODE = 'P0002';
    END IF;
    IF NOT accounting.notice_can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You need the accounting.manage permission in this client to work on agent notices.' USING ERRCODE = '42501';
    END IF;
    RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION accounting.notice_for_change(UUID) FROM PUBLIC, anon, authenticated;

-- A person's review: the facility (with how it was found), corrections over the reading, and the
-- fields worked out from them (kind, effective date, notice key). A notice with a draft keeps its draft;
-- the draft is planned again from what is on file when it is booked.
CREATE OR REPLACE FUNCTION public.accounting_agent_notice_review(p_id UUID, p_review JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.agent_notices := accounting.notice_for_change(p_id);
    v_security UUID := v_row.security_id;
BEGIN
    IF v_row.status IN ('REJECTED', 'SUPERSEDED') THEN
        RAISE EXCEPTION 'This notice is closed (%). Reopen it first.', lower(v_row.status) USING ERRCODE = '22023';
    END IF;
    IF p_review ? 'securityId' THEN
        v_security := NULLIF(p_review ->> 'securityId', '')::UUID;
        IF v_security IS NOT NULL AND NOT (ops.is_service_role() OR COALESCE(tenancy.has_entity_access(v_security, 'READ'), FALSE)) THEN
            RAISE EXCEPTION 'There is no such facility, or you cannot see it.' USING ERRCODE = 'P0002';
        END IF;
    END IF;
    UPDATE accounting.agent_notices
       SET security_id = v_security,
           match = CASE WHEN p_review ? 'match' THEN p_review -> 'match' ELSE match END,
           corrections = CASE WHEN p_review ? 'corrections' THEN COALESCE(p_review -> 'corrections', '{}'::JSONB) ELSE corrections END,
           kind = COALESCE(NULLIF(p_review ->> 'kind', ''), kind),
           effective_date = CASE WHEN p_review ? 'effectiveDate' THEN NULLIF(p_review ->> 'effectiveDate', '')::DATE ELSE effective_date END,
           notice_key = CASE WHEN p_review ? 'noticeKey' THEN left(NULLIF(p_review ->> 'noticeKey', ''), 300) ELSE notice_key END,
           note = CASE WHEN p_review ? 'note' THEN left(NULLIF(btrim(p_review ->> 'note'), ''), 2000) ELSE note END,
           reviewed_by = auth.uid(), reviewed_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN accounting.notice_json(v_row, TRUE);
END;
$$;
COMMENT ON FUNCTION public.accounting_agent_notice_review(UUID, JSONB) IS
    'A person''s review of an agent notice: { securityId, match, corrections, kind, effectiveDate, noticeKey, note }; keys left out are kept. Needs accounting.manage.';

-- File (checked, nothing to book), reject (with a reason), or reopen a notice.
CREATE OR REPLACE FUNCTION public.accounting_agent_notice_decide(p_id UUID, p_status TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.agent_notices := accounting.notice_for_change(p_id);
    v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
    IF p_status NOT IN ('FILED', 'REJECTED', 'RECEIVED') THEN
        RAISE EXCEPTION 'A notice is filed, rejected or reopened.' USING ERRCODE = '22023';
    END IF;
    IF p_status = 'REJECTED' AND v_note IS NULL THEN
        RAISE EXCEPTION 'Say why the notice is rejected.' USING ERRCODE = '22023';
    END IF;
    IF p_status = 'FILED' AND v_row.security_id IS NULL THEN
        RAISE EXCEPTION 'Pick the facility before filing the notice.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.agent_notices
       SET status = CASE WHEN p_status = 'RECEIVED' AND cardinality(batch_ids) > 0 THEN 'DRAFTED' ELSE p_status END,
           note = COALESCE(v_note, note), decided_by = auth.uid(), decided_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN accounting.notice_json(v_row, TRUE);
END;
$$;

-- Record the workflow draft made from a notice.
CREATE OR REPLACE FUNCTION public.accounting_agent_notice_drafted(p_id UUID, p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, tenancy, pg_temp
AS $$
DECLARE
    v_row accounting.agent_notices := accounting.notice_for_change(p_id);
BEGIN
    IF NOT EXISTS (SELECT 1 FROM accounting.workflow_batches b WHERE b.id = p_batch_id AND b.client_id = v_row.client_id) THEN
        RAISE EXCEPTION 'There is no such workflow draft in this client.' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.security_id IS NULL THEN
        RAISE EXCEPTION 'Pick the facility before making a draft.' USING ERRCODE = '22023';
    END IF;
    UPDATE accounting.agent_notices
       SET batch_ids = CASE WHEN p_batch_id = ANY (batch_ids) THEN batch_ids ELSE batch_ids || p_batch_id END,
           status = 'DRAFTED', decided_by = auth.uid(), decided_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN accounting.notice_json(v_row, TRUE);
END;
$$;

REVOKE ALL ON FUNCTION public.accounting_agent_notice_receive(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_agent_notices(TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_agent_notice(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_agent_notice_review(UUID, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_agent_notice_decide(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_agent_notice_drafted(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notice_receive(UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notices(TIMESTAMPTZ, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notice(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notice_review(UUID, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notice_decide(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.accounting_agent_notice_drafted(UUID, UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
