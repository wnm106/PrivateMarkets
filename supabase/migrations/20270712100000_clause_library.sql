-- Clause library and drafted language (docs/DOCUMENT_ANALYSIS.md, "Strengthening an agreement").
--
--   docs.clause_library  reference clauses by criterion and tier: public filings seeded for every
--                        client (supabase/seed/clause_library.sql) and a client's own model clauses.
--                        Each keeps where its words come from. Retired, not deleted, so what was
--                        offered at a Known date can be read again.
--   docs.clause_drafts   language a model drafted to lift one criterion of one document, with what
--                        it was asked from (the change, the clauses it was shown) and whether the
--                        drafted words, read back and scored, reach the tier asked for.

CREATE TABLE IF NOT EXISTS docs.clause_library (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- NULL is a clause every client is offered.
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    type_id UUID NOT NULL REFERENCES docs.document_types(id) ON DELETE CASCADE,
    criterion_code VARCHAR(100) NOT NULL,
    tier VARCHAR(20) NOT NULL CHECK (tier IN ('STRONG', 'MARKET', 'WEAK')),
    title VARCHAR(300) NOT NULL,
    -- The clause's own words, as filed or as the firm drafts it.
    text TEXT NOT NULL,
    -- What the clause sets in the framework's fields: {"serta_blocker": "ALL_LENDERS_FULL"}.
    fields JSONB NOT NULL DEFAULT '{}',
    source_kind VARCHAR(20) NOT NULL CHECK (source_kind IN ('PUBLIC_FILING', 'MODEL_CLAUSE')),
    source_name TEXT,
    source_url TEXT,
    source_date DATE,
    section VARCHAR(200),
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    retired_at TIMESTAMPTZ,
    retired_by UUID
);

CREATE INDEX IF NOT EXISTS clause_library_criterion ON docs.clause_library (type_id, criterion_code) WHERE retired_at IS NULL;

CREATE TABLE IF NOT EXISTS docs.clause_drafts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES docs.documents(id) ON DELETE CASCADE,
    criterion_code VARCHAR(100) NOT NULL,
    target_tier VARCHAR(20) NOT NULL CHECK (target_tier IN ('STRONG', 'MARKET', 'WEAK')),
    status VARCHAR(20) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'READY', 'FAILED')),
    -- What the model was given: the criterion and tier, the field changes, the agreement's clauses, the precedents.
    request JSONB NOT NULL DEFAULT '{}',
    proposed_text TEXT,
    explanation TEXT,
    -- The drafted words read back into fields and scored: {tierReached, reaches, scoreBefore, scoreAfter, fields: [...]}.
    verification JSONB,
    model VARCHAR(100),
    message TEXT,
    requested_by UUID,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    recorded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS clause_drafts_document ON docs.clause_drafts (document_id, requested_at DESC);

ALTER TABLE docs.clause_library ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.clause_drafts ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE docs.clause_library IS 'Reference clauses by criterion and tier: public filings for every client, and a client''s own model clauses.';
COMMENT ON TABLE docs.clause_drafts IS 'Language a model drafted to lift a criterion, with what it was given and whether the words, read back, reach the tier.';

-- ---------------------------------------------------------------------------
-- The library
-- ---------------------------------------------------------------------------

-- Clauses offered at a Known date: shared ones and the caller's client's own.
CREATE OR REPLACE FUNCTION public.document_clause_library(p_type_id UUID, p_criterion TEXT DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT to_jsonb(c)
    FROM docs.clause_library AS c
    WHERE c.type_id = p_type_id AND docs.can_read(c.client_id)
      AND (p_criterion IS NULL OR c.criterion_code = p_criterion)
      AND c.created_at <= COALESCE(p_knowledge, clock_timestamp())
      AND (c.retired_at IS NULL OR c.retired_at > COALESCE(p_knowledge, clock_timestamp()))
    ORDER BY c.criterion_code, CASE c.tier WHEN 'STRONG' THEN 0 WHEN 'MARKET' THEN 1 ELSE 2 END, (c.client_id IS NULL), c.source_date DESC NULLS LAST
    LIMIT 1000;
$$;

-- p_id NULL adds a clause (NULL client: shared, tenant admins only). An existing clause is changed in place.
CREATE OR REPLACE FUNCTION public.document_clause_save(
    p_id UUID, p_client_id UUID, p_type_id UUID, p_criterion TEXT, p_tier TEXT, p_title TEXT, p_text TEXT, p_fields JSONB,
    p_source_kind TEXT, p_source_name TEXT, p_source_url TEXT, p_source_date DATE, p_section TEXT, p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.clause_library;
BEGIN
    IF NULLIF(btrim(COALESCE(p_text, '')), '') IS NULL OR NULLIF(btrim(COALESCE(p_title, '')), '') IS NULL THEN
        RAISE EXCEPTION 'A clause needs a title and its words' USING ERRCODE = '22023';
    END IF;
    IF p_tier NOT IN ('STRONG', 'MARKET', 'WEAK') THEN
        RAISE EXCEPTION 'Choose Strong, Market or Weak' USING ERRCODE = '22023';
    END IF;
    IF p_id IS NULL THEN
        IF NOT docs.can_manage(p_client_id) THEN
            RAISE EXCEPTION 'You cannot change the clause library for this client' USING ERRCODE = '42501';
        END IF;
        INSERT INTO docs.clause_library (client_id, type_id, criterion_code, tier, title, text, fields, source_kind, source_name, source_url, source_date, section, notes, created_by)
        VALUES (p_client_id, p_type_id, upper(btrim(p_criterion)), p_tier, btrim(p_title), btrim(p_text), COALESCE(p_fields, '{}'::jsonb),
                COALESCE(NULLIF(p_source_kind, ''), 'MODEL_CLAUSE'), NULLIF(btrim(COALESCE(p_source_name, '')), ''), NULLIF(btrim(COALESCE(p_source_url, '')), ''),
                p_source_date, NULLIF(btrim(COALESCE(p_section, '')), ''), NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid())
        RETURNING * INTO v_row;
    ELSE
        SELECT * INTO v_row FROM docs.clause_library WHERE id = p_id;
        IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
            RAISE EXCEPTION 'Clause was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(v_row.client_id) THEN
            RAISE EXCEPTION 'You cannot change this clause' USING ERRCODE = '42501';
        END IF;
        UPDATE docs.clause_library
           SET criterion_code = upper(btrim(p_criterion)), tier = p_tier, title = btrim(p_title), text = btrim(p_text),
               fields = COALESCE(p_fields, '{}'::jsonb), source_kind = COALESCE(NULLIF(p_source_kind, ''), source_kind),
               source_name = NULLIF(btrim(COALESCE(p_source_name, '')), ''), source_url = NULLIF(btrim(COALESCE(p_source_url, '')), ''),
               source_date = p_source_date, section = NULLIF(btrim(COALESCE(p_section, '')), ''), notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
               updated_at = clock_timestamp()
         WHERE id = p_id
        RETURNING * INTO v_row;
    END IF;
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_clause_retire(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.clause_library;
BEGIN
    SELECT * INTO v_row FROM docs.clause_library WHERE id = p_id;
    IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
        RETURN FALSE;
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot change this clause' USING ERRCODE = '42501';
    END IF;
    UPDATE docs.clause_library SET retired_at = clock_timestamp(), retired_by = auth.uid() WHERE id = p_id AND retired_at IS NULL;
    RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- Drafts
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.document_clause_draft_queue(p_document_id UUID, p_criterion TEXT, p_target_tier TEXT, p_request JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_doc docs.documents;
    v_row docs.clause_drafts;
BEGIN
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND OR NOT ops.can_see(v_doc.client_id) THEN
        RAISE EXCEPTION 'Document was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_doc.client_id) THEN
        RAISE EXCEPTION 'You cannot change documents for this client' USING ERRCODE = '42501';
    END IF;
    INSERT INTO docs.clause_drafts (client_id, document_id, criterion_code, target_tier, request, requested_by)
    VALUES (v_doc.client_id, p_document_id, upper(btrim(p_criterion)), p_target_tier, COALESCE(p_request, '{}'::jsonb), auth.uid())
    RETURNING * INTO v_row;
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key, requested_by)
    VALUES (v_doc.client_id, 'document.draft', jsonb_build_object('draftId', v_row.id), 2, 'clause-draft:' || v_row.id::text, auth.uid());
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_clause_drafts(p_document_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT to_jsonb(d) - 'request' || jsonb_build_object('precedents', COALESCE(d.request -> 'precedents', '[]'::jsonb), 'changes', COALESCE(d.request -> 'changes', '[]'::jsonb))
    FROM docs.clause_drafts AS d
    WHERE d.document_id = p_document_id AND ops.can_see(d.client_id)
      AND d.requested_at <= COALESCE(p_knowledge, clock_timestamp())
    ORDER BY d.requested_at DESC
    LIMIT 100;
$$;

-- Service role only: the drafting job.
CREATE OR REPLACE FUNCTION public.document_clause_draft_context(p_draft_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT to_jsonb(d) || jsonb_build_object(
        'document', (to_jsonb(doc) - 'body') || jsonb_build_object('type_name', ty.type_name)
    )
    FROM docs.clause_drafts AS d
    JOIN docs.documents AS doc ON doc.id = d.document_id
    JOIN docs.document_types AS ty ON ty.id = doc.type_id
    WHERE d.id = p_draft_id;
$$;

CREATE OR REPLACE FUNCTION public.document_clause_draft_store(
    p_draft_id UUID, p_status TEXT, p_model TEXT, p_proposed TEXT, p_explanation TEXT, p_verification JSONB, p_message TEXT
) RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    UPDATE docs.clause_drafts
       SET status = p_status,
           model = COALESCE(p_model, model),
           proposed_text = COALESCE(p_proposed, proposed_text),
           explanation = COALESCE(p_explanation, explanation),
           verification = COALESCE(p_verification, verification),
           message = p_message,
           recorded_at = CASE WHEN p_status IN ('READY', 'FAILED') THEN clock_timestamp() ELSE recorded_at END
     WHERE id = p_draft_id AND status <> 'READY';
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA docs FROM PUBLIC;

REVOKE ALL ON FUNCTION public.document_clause_draft_context(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.document_clause_draft_store(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.document_clause_draft_context(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.document_clause_draft_store(UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.document_clause_library(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_clause_save(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_clause_retire(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_clause_draft_queue(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_clause_drafts(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.document_clause_library(UUID, TEXT, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_clause_save(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_clause_retire(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_clause_draft_queue(UUID, TEXT, TEXT, JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_clause_drafts(UUID, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
