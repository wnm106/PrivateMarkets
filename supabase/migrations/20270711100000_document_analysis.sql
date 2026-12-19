-- Document analysis: a document type's framework, a client's playbook, document
-- families, and the fields read from each document (docs/DOCUMENT_ANALYSIS.md).
--
--   docs.frameworks        what a type of document is read into and how it is scored.
--                          Versioned like templates: a draft is edited, then published.
--   docs.playbooks         the house standard a type's documents are held to, and the
--                          bands and shares the score is read with. Shared row plus a
--                          client's own, laid over it (GUARDRAILS rule 6).
--   docs.families          a credit agreement with its amendments, side letters and drafts.
--   docs.family_members    a document's place in its family: role, order, effective date.
--   docs.extractions       one reading of a document into its framework's fields.
--   docs.extracted_fields  each field of a reading, with its citations.
--
-- Two timelines. A member's effective_date is when its terms took effect (the As Of
-- date picks the state of the agreement). recorded_at and superseded_at are when a
-- reading, a field and a version of the framework or playbook were known (the Known
-- date picks them). A person's correction supersedes a field; a new reading supersedes
-- the last; nothing is overwritten. Times are clock_timestamp(), not the transaction's NOW(),
-- so a correction made after a reading in one transaction is still later than it, and a read
-- with no Known date sees both.
--
-- Scores are not stored: the rubric is deterministic, so every reader works them
-- out from these rows with packages/graphql/src/lib/document-analysis.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS docs.frameworks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- NULL is the framework every client's documents of the type are read with, until a client publishes its own.
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    type_id UUID NOT NULL REFERENCES docs.document_types(id) ON DELETE CASCADE,
    code VARCHAR(100) NOT NULL,
    name VARCHAR(200) NOT NULL,
    version INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
    -- {domains, fields, pillars, criteria, hardCaps, leakage, autoAnalyze, instructions}
    definition JSONB NOT NULL DEFAULT '{}',
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    retired_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS frameworks_type_client_version
    ON docs.frameworks (type_id, COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), version);

CREATE TABLE IF NOT EXISTS docs.playbooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    type_id UUID NOT NULL REFERENCES docs.document_types(id) ON DELETE CASCADE,
    name VARCHAR(200) NOT NULL,
    version INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
    -- {targets: {criterion: tier}, settings: {tierShares, riskBands, leakageBands, materialShortfall, materialChange}}
    definition JSONB NOT NULL DEFAULT '{}',
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    retired_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS playbooks_type_client_version
    ON docs.playbooks (type_id, COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), version);

CREATE TABLE IF NOT EXISTS docs.families (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    -- The type the family is analyzed as: its framework reads every member.
    type_id UUID NOT NULL REFERENCES docs.document_types(id),
    title VARCHAR(500) NOT NULL,
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS families_client ON docs.families (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS docs.family_members (
    -- A document is in one family at most.
    document_id UUID PRIMARY KEY REFERENCES docs.documents(id) ON DELETE CASCADE,
    family_id UUID NOT NULL REFERENCES docs.families(id) ON DELETE CASCADE,
    role VARCHAR(40) NOT NULL CHECK (role IN (
        'ORIGINAL', 'AMENDED_AND_RESTATED', 'AMENDMENT', 'SIDE_LETTER', 'FEE_LETTER',
        'COMMITMENT_LETTER', 'INTERCREDITOR', 'TERM_SHEET', 'DRAFT', 'OTHER'
    )),
    -- "Amendment No. 3", "Draft of 4 March".
    label VARCHAR(200),
    -- Its place in the chain, for members on the same date or with none.
    seq INTEGER NOT NULL,
    effective_date DATE,
    added_by UUID,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS family_members_family ON docs.family_members (family_id, seq);

CREATE TABLE IF NOT EXISTS docs.extractions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    document_id UUID NOT NULL REFERENCES docs.documents(id) ON DELETE CASCADE,
    framework_id UUID NOT NULL REFERENCES docs.frameworks(id),
    status VARCHAR(20) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'READY', 'FAILED')),
    -- FULL reads every field; OVERLAY reads what an amendment changes.
    mode VARCHAR(20) NOT NULL DEFAULT 'FULL' CHECK (mode IN ('FULL', 'OVERLAY')),
    model VARCHAR(100),
    message TEXT,
    field_count INTEGER NOT NULL DEFAULT 0,
    requested_by UUID,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    -- When the reading became known: it is READY from here.
    recorded_at TIMESTAMPTZ,
    -- When a later reading of the document replaced it.
    superseded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS extractions_document ON docs.extractions (document_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS extractions_open ON docs.extractions (document_id) WHERE status IN ('QUEUED', 'RUNNING');

CREATE TABLE IF NOT EXISTS docs.extracted_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    extraction_id UUID NOT NULL REFERENCES docs.extractions(id) ON DELETE CASCADE,
    field_code VARCHAR(100) NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('FOUND', 'ABSENT', 'NOT_ADDRESSED', 'UNCLEAR')),
    value JSONB,
    note TEXT,
    confidence NUMERIC(5, 4),
    -- [{chunkId, charStart, charEnd, page, section, quote, verified}]
    citations JSONB NOT NULL DEFAULT '[]',
    -- The defined terms the cited clauses lean on, as chains.
    definitions TEXT[] NOT NULL DEFAULT '{}',
    source VARCHAR(20) NOT NULL DEFAULT 'MODEL' CHECK (source IN ('MODEL', 'PERSON')),
    recorded_by UUID,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    superseded_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS extracted_fields_extraction ON docs.extracted_fields (extraction_id, field_code);
CREATE UNIQUE INDEX IF NOT EXISTS extracted_fields_current
    ON docs.extracted_fields (extraction_id, field_code) WHERE superseded_at IS NULL;

ALTER TABLE docs.frameworks ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.families ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.family_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.extractions ENABLE ROW LEVEL SECURITY;
ALTER TABLE docs.extracted_fields ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE docs.frameworks IS 'What a type of document is read into and scored on. Versioned; the published version at a Known date is the one used.';
COMMENT ON TABLE docs.playbooks IS 'The house standard a type''s documents are held to. A client''s published row is laid over the shared one.';
COMMENT ON TABLE docs.extractions IS 'One reading of a document into its framework''s fields. A new reading supersedes the last; both are kept.';
COMMENT ON TABLE docs.extracted_fields IS 'A field of a reading. A person''s correction supersedes the row; both are kept.';

-- ---------------------------------------------------------------------------
-- Which version is in force
-- ---------------------------------------------------------------------------

-- The framework a client's documents of a type were read with at a Known date: the client's own, else the shared one.
CREATE OR REPLACE FUNCTION docs.framework_at(p_type_id UUID, p_client_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT f.id
    FROM docs.frameworks AS f
    WHERE f.type_id = p_type_id AND f.status IN ('PUBLISHED', 'RETIRED')
      AND (f.client_id = p_client_id OR f.client_id IS NULL)
      AND f.published_at <= COALESCE(p_knowledge, clock_timestamp())
      AND (f.retired_at IS NULL OR f.retired_at > COALESCE(p_knowledge, clock_timestamp()))
    ORDER BY (f.client_id IS NULL), f.version DESC
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION docs.playbook_row_at(p_type_id UUID, p_client_id UUID, p_knowledge TIMESTAMPTZ)
RETURNS docs.playbooks
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT p.*
    FROM docs.playbooks AS p
    WHERE p.type_id = p_type_id AND p.status IN ('PUBLISHED', 'RETIRED')
      AND p.client_id IS NOT DISTINCT FROM p_client_id
      AND p.published_at <= COALESCE(p_knowledge, clock_timestamp())
      AND (p.retired_at IS NULL OR p.retired_at > COALESCE(p_knowledge, clock_timestamp()))
    ORDER BY p.version DESC
    LIMIT 1;
$$;

-- The playbook a client's documents are held to at a Known date: the shared one, with the client's own
-- targets and settings laid over it, so a client sets only what it changes.
CREATE OR REPLACE FUNCTION docs.playbook_at(p_type_id UUID, p_client_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
DECLARE
    v_shared docs.playbooks;
    v_own docs.playbooks;
    v_top docs.playbooks;
BEGIN
    v_shared := docs.playbook_row_at(p_type_id, NULL, p_knowledge);
    IF p_client_id IS NOT NULL THEN
        v_own := docs.playbook_row_at(p_type_id, p_client_id, p_knowledge);
    END IF;
    IF v_own.id IS NOT NULL THEN
        v_top := v_own;
    ELSE
        v_top := v_shared;
    END IF;
    IF v_top.id IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN (to_jsonb(v_top) - 'definition') || jsonb_build_object(
        'shared_id', v_shared.id,
        'shared_version', v_shared.version,
        'definition', jsonb_build_object(
            'targets', COALESCE(v_shared.definition -> 'targets', '{}'::jsonb) || COALESCE(v_own.definition -> 'targets', '{}'::jsonb),
            -- A client that sets one tier's share keeps the shared shares for the rest.
            'settings', COALESCE(v_shared.definition -> 'settings', '{}'::jsonb) || COALESCE(v_own.definition -> 'settings', '{}'::jsonb)
                || jsonb_build_object('tierShares',
                       COALESCE(v_shared.definition -> 'settings' -> 'tierShares', '{}'::jsonb) || COALESCE(v_own.definition -> 'settings' -> 'tierShares', '{}'::jsonb))
        )
    );
END;
$$;

-- The current reading of a document at a Known date.
CREATE OR REPLACE FUNCTION docs.extraction_at(p_document_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS docs.extractions
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT e.*
    FROM docs.extractions AS e
    WHERE e.document_id = p_document_id AND e.status = 'READY'
      AND e.recorded_at <= COALESCE(p_knowledge, clock_timestamp())
      AND (e.superseded_at IS NULL OR e.superseded_at > COALESCE(p_knowledge, clock_timestamp()))
    ORDER BY e.recorded_at DESC
    LIMIT 1;
$$;

-- The fields of a reading as they stood at a moment.
CREATE OR REPLACE FUNCTION docs.fields_at(p_extraction_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', f.id, 'field_code', f.field_code, 'status', f.status, 'value', f.value, 'note', f.note,
        'confidence', f.confidence, 'citations', f.citations, 'definitions', f.definitions,
        'source', f.source, 'recorded_at', f.recorded_at, 'recorded_by', f.recorded_by
    ) ORDER BY f.field_code), '[]'::jsonb)
    FROM docs.extracted_fields AS f
    WHERE f.extraction_id = p_extraction_id
      AND f.recorded_at <= COALESCE(p_knowledge, clock_timestamp())
      AND (f.superseded_at IS NULL OR f.superseded_at > COALESCE(p_knowledge, clock_timestamp()));
$$;

CREATE OR REPLACE FUNCTION docs.extraction_json(p_row docs.extractions)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT CASE WHEN p_row.id IS NULL THEN NULL ELSE to_jsonb(p_row) || jsonb_build_object(
        'framework_version', (SELECT f.version FROM docs.frameworks AS f WHERE f.id = p_row.framework_id)
    ) END;
$$;

CREATE OR REPLACE FUNCTION docs.member_json(p_document_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT jsonb_build_object(
        'family_id', m.family_id, 'family_title', fa.title, 'family_type_id', fa.type_id, 'role', m.role, 'label', m.label,
        'seq', m.seq, 'effective_date', m.effective_date, 'added_at', m.added_at
    )
    FROM docs.family_members AS m
    JOIN docs.families AS fa ON fa.id = m.family_id
    WHERE m.document_id = p_document_id;
$$;

-- ---------------------------------------------------------------------------
-- Frameworks and playbooks: list, save a draft, publish
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.document_frameworks_list(p_type_id UUID DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT to_jsonb(f) || jsonb_build_object('type_code', ty.type_code, 'type_name', ty.type_name)
    FROM docs.frameworks AS f
    JOIN docs.document_types AS ty ON ty.id = f.type_id
    WHERE docs.can_read(f.client_id) AND (p_type_id IS NULL OR f.type_id = p_type_id)
    ORDER BY ty.type_name, (f.client_id IS NULL), f.version DESC;
$$;

-- p_id NULL starts a new draft for the client (NULL client: shared, tenant admins only), numbered after the latest. Only a draft is changed.
CREATE OR REPLACE FUNCTION public.document_framework_save(
    p_id UUID, p_type_id UUID, p_client_id UUID, p_name TEXT, p_definition JSONB, p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.frameworks;
    v_type docs.document_types;
BEGIN
    IF p_definition IS NULL OR jsonb_typeof(p_definition) <> 'object' THEN
        RAISE EXCEPTION 'The definition must be an object' USING ERRCODE = '22023';
    END IF;
    IF p_id IS NULL THEN
        SELECT * INTO v_type FROM docs.document_types WHERE id = p_type_id;
        IF NOT FOUND OR NOT docs.can_read(v_type.client_id) THEN
            RAISE EXCEPTION 'Document type was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(p_client_id) THEN
            RAISE EXCEPTION 'You cannot change frameworks for this client' USING ERRCODE = '42501';
        END IF;
        INSERT INTO docs.frameworks (client_id, type_id, code, name, version, definition, notes, created_by)
        VALUES (
            p_client_id, p_type_id, v_type.type_code,
            COALESCE(NULLIF(btrim(COALESCE(p_name, '')), ''), v_type.type_name),
            COALESCE((SELECT MAX(version) FROM docs.frameworks WHERE type_id = p_type_id AND client_id IS NOT DISTINCT FROM p_client_id), 0) + 1,
            p_definition, NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid()
        )
        RETURNING * INTO v_row;
    ELSE
        SELECT * INTO v_row FROM docs.frameworks WHERE id = p_id;
        IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
            RAISE EXCEPTION 'Framework was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(v_row.client_id) THEN
            RAISE EXCEPTION 'You cannot change this framework' USING ERRCODE = '42501';
        END IF;
        IF v_row.status <> 'DRAFT' THEN
            RAISE EXCEPTION 'A published framework is not changed. Start a new draft from it.' USING ERRCODE = '22023';
        END IF;
        UPDATE docs.frameworks
           SET name = COALESCE(NULLIF(btrim(COALESCE(p_name, '')), ''), name),
               definition = p_definition,
               notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
               updated_at = NOW()
         WHERE id = p_id
        RETURNING * INTO v_row;
    END IF;
    RETURN to_jsonb(v_row);
END;
$$;

-- Publishing retires the version it replaces. Readings keep the framework they were read with.
CREATE OR REPLACE FUNCTION public.document_framework_publish(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.frameworks;
BEGIN
    SELECT * INTO v_row FROM docs.frameworks WHERE id = p_id;
    IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
        RAISE EXCEPTION 'Framework was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot change this framework' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be published' USING ERRCODE = '22023';
    END IF;
    UPDATE docs.frameworks SET status = 'RETIRED', retired_at = NOW(), updated_at = NOW()
     WHERE type_id = v_row.type_id AND client_id IS NOT DISTINCT FROM v_row.client_id AND status = 'PUBLISHED';
    UPDATE docs.frameworks SET status = 'PUBLISHED', published_at = NOW(), updated_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_framework_delete(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.frameworks;
BEGIN
    SELECT * INTO v_row FROM docs.frameworks WHERE id = p_id;
    IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
        RETURN FALSE;
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot change this framework' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be deleted' USING ERRCODE = '22023';
    END IF;
    DELETE FROM docs.frameworks WHERE id = p_id;
    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.document_playbooks_list(p_type_id UUID DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT to_jsonb(p) || jsonb_build_object('type_code', ty.type_code, 'type_name', ty.type_name)
    FROM docs.playbooks AS p
    JOIN docs.document_types AS ty ON ty.id = p.type_id
    WHERE docs.can_read(p.client_id) AND (p_type_id IS NULL OR p.type_id = p_type_id)
    ORDER BY ty.type_name, (p.client_id IS NULL), p.version DESC;
$$;

CREATE OR REPLACE FUNCTION public.document_playbook_save(
    p_id UUID, p_type_id UUID, p_client_id UUID, p_name TEXT, p_definition JSONB, p_notes TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.playbooks;
    v_type docs.document_types;
BEGIN
    IF p_definition IS NULL OR jsonb_typeof(p_definition) <> 'object' THEN
        RAISE EXCEPTION 'The playbook must be an object' USING ERRCODE = '22023';
    END IF;
    IF p_id IS NULL THEN
        SELECT * INTO v_type FROM docs.document_types WHERE id = p_type_id;
        IF NOT FOUND OR NOT docs.can_read(v_type.client_id) THEN
            RAISE EXCEPTION 'Document type was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(p_client_id) THEN
            RAISE EXCEPTION 'You cannot change the playbook for this client' USING ERRCODE = '42501';
        END IF;
        INSERT INTO docs.playbooks (client_id, type_id, name, version, definition, notes, created_by)
        VALUES (
            p_client_id, p_type_id, COALESCE(NULLIF(btrim(COALESCE(p_name, '')), ''), 'House standard'),
            COALESCE((SELECT MAX(version) FROM docs.playbooks WHERE type_id = p_type_id AND client_id IS NOT DISTINCT FROM p_client_id), 0) + 1,
            p_definition, NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid()
        )
        RETURNING * INTO v_row;
    ELSE
        SELECT * INTO v_row FROM docs.playbooks WHERE id = p_id;
        IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
            RAISE EXCEPTION 'Playbook was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(v_row.client_id) THEN
            RAISE EXCEPTION 'You cannot change this playbook' USING ERRCODE = '42501';
        END IF;
        IF v_row.status <> 'DRAFT' THEN
            RAISE EXCEPTION 'A published playbook is not changed. Start a new draft from it.' USING ERRCODE = '22023';
        END IF;
        UPDATE docs.playbooks
           SET name = COALESCE(NULLIF(btrim(COALESCE(p_name, '')), ''), name),
               definition = p_definition,
               notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
               updated_at = NOW()
         WHERE id = p_id
        RETURNING * INTO v_row;
    END IF;
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_playbook_publish(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.playbooks;
BEGIN
    SELECT * INTO v_row FROM docs.playbooks WHERE id = p_id;
    IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
        RAISE EXCEPTION 'Playbook was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot change this playbook' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be published' USING ERRCODE = '22023';
    END IF;
    UPDATE docs.playbooks SET status = 'RETIRED', retired_at = NOW(), updated_at = NOW()
     WHERE type_id = v_row.type_id AND client_id IS NOT DISTINCT FROM v_row.client_id AND status = 'PUBLISHED';
    UPDATE docs.playbooks SET status = 'PUBLISHED', published_at = NOW(), updated_at = NOW()
     WHERE id = p_id
    RETURNING * INTO v_row;
    RETURN to_jsonb(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_playbook_delete(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.playbooks;
BEGIN
    SELECT * INTO v_row FROM docs.playbooks WHERE id = p_id;
    IF NOT FOUND OR NOT docs.can_read(v_row.client_id) THEN
        RETURN FALSE;
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot change this playbook' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Only a draft can be deleted' USING ERRCODE = '22023';
    END IF;
    DELETE FROM docs.playbooks WHERE id = p_id;
    RETURN TRUE;
END;
$$;

-- The framework and playbook a client's documents of a type are scored with at a Known date.
-- p_client_id NULL is the caller's own client.
CREATE OR REPLACE FUNCTION public.document_analysis_config(p_type_id UUID, p_client_id UUID DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_client UUID := p_client_id;
    v_framework docs.frameworks;
BEGIN
    IF v_client IS NULL THEN
        SELECT c INTO v_client FROM tenancy.current_client_ids() AS c LIMIT 1;
    END IF;
    IF v_client IS NOT NULL AND NOT ops.can_see(v_client) THEN
        RAISE EXCEPTION 'You cannot see this client' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_framework FROM docs.frameworks WHERE id = docs.framework_at(p_type_id, v_client, p_knowledge);
    RETURN jsonb_build_object(
        'client_id', v_client,
        'framework', CASE WHEN v_framework.id IS NULL THEN NULL ELSE to_jsonb(v_framework) END,
        'playbook', docs.playbook_at(p_type_id, v_client, p_knowledge)
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- Families
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION docs.family_json(p_row docs.families, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT to_jsonb(p_row) || jsonb_build_object(
        'type_code', (SELECT ty.type_code FROM docs.document_types AS ty WHERE ty.id = p_row.type_id),
        'members', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'document_id', d.id, 'title', d.title, 'document_date', d.document_date, 'status', d.status,
                'role', m.role, 'label', m.label, 'seq', m.seq, 'effective_date', m.effective_date, 'added_at', m.added_at,
                'extraction', docs.extraction_json(docs.extraction_at(d.id, p_knowledge)),
                'latest', (
                    SELECT jsonb_build_object('id', e.id, 'status', e.status, 'message', e.message, 'requested_at', e.requested_at)
                    FROM docs.extractions AS e WHERE e.document_id = d.id ORDER BY e.requested_at DESC LIMIT 1
                )
            ) ORDER BY m.effective_date NULLS LAST, m.seq)
            FROM docs.family_members AS m
            JOIN docs.documents AS d ON d.id = m.document_id
            WHERE m.family_id = p_row.id
              AND m.added_at <= COALESCE(p_knowledge, clock_timestamp())
        ), '[]'::jsonb)
    );
$$;

CREATE OR REPLACE FUNCTION public.document_families_list(p_type_id UUID DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT docs.family_json(f, p_knowledge)
    FROM docs.families AS f
    WHERE ops.can_see(f.client_id) AND (p_type_id IS NULL OR f.type_id = p_type_id)
      AND f.created_at <= COALESCE(p_knowledge, clock_timestamp())
    ORDER BY f.title
    LIMIT 500;
$$;

CREATE OR REPLACE FUNCTION public.document_family_get(p_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT docs.family_json(f, p_knowledge) FROM docs.families AS f WHERE f.id = p_id AND ops.can_see(f.client_id);
$$;

-- p_id NULL starts a family for the client.
CREATE OR REPLACE FUNCTION public.document_family_save(p_id UUID, p_client_id UUID, p_type_id UUID, p_title TEXT, p_notes TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.families;
    v_type docs.document_types;
BEGIN
    IF NULLIF(btrim(COALESCE(p_title, '')), '') IS NULL THEN
        RAISE EXCEPTION 'Give the family a name' USING ERRCODE = '22023';
    END IF;
    IF p_id IS NULL THEN
        IF p_client_id IS NULL OR NOT docs.can_manage(p_client_id) THEN
            RAISE EXCEPTION 'You cannot manage documents for this client' USING ERRCODE = '42501';
        END IF;
        SELECT * INTO v_type FROM docs.document_types WHERE id = p_type_id;
        IF NOT FOUND OR NOT (v_type.client_id IS NULL OR v_type.client_id = p_client_id) THEN
            RAISE EXCEPTION 'Choose a document type' USING ERRCODE = '22023';
        END IF;
        INSERT INTO docs.families (client_id, type_id, title, notes, created_by)
        VALUES (p_client_id, p_type_id, btrim(p_title), NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid())
        RETURNING * INTO v_row;
    ELSE
        SELECT * INTO v_row FROM docs.families WHERE id = p_id;
        IF NOT FOUND OR NOT ops.can_see(v_row.client_id) THEN
            RAISE EXCEPTION 'Family was not found' USING ERRCODE = 'P0002';
        END IF;
        IF NOT docs.can_manage(v_row.client_id) THEN
            RAISE EXCEPTION 'You cannot manage documents for this client' USING ERRCODE = '42501';
        END IF;
        UPDATE docs.families SET title = btrim(p_title), notes = NULLIF(btrim(COALESCE(p_notes, '')), ''), updated_at = NOW()
         WHERE id = p_id RETURNING * INTO v_row;
    END IF;
    RETURN docs.family_json(v_row);
END;
$$;

-- The documents stay; only the grouping goes.
CREATE OR REPLACE FUNCTION public.document_family_delete(p_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_row docs.families;
BEGIN
    SELECT * INTO v_row FROM docs.families WHERE id = p_id;
    IF NOT FOUND OR NOT ops.can_see(v_row.client_id) THEN
        RETURN FALSE;
    END IF;
    IF NOT docs.can_manage(v_row.client_id) THEN
        RAISE EXCEPTION 'You cannot manage documents for this client' USING ERRCODE = '42501';
    END IF;
    DELETE FROM docs.families WHERE id = p_id;
    RETURN TRUE;
END;
$$;

-- Puts a document in a family, or changes its place there. A document in another family moves.
-- p_seq NULL puts it last.
CREATE OR REPLACE FUNCTION public.document_family_member_set(
    p_family_id UUID, p_document_id UUID, p_role TEXT, p_label TEXT, p_seq INTEGER, p_effective_date DATE
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_family docs.families;
    v_doc docs.documents;
    v_role TEXT := upper(btrim(COALESCE(p_role, '')));
BEGIN
    SELECT * INTO v_family FROM docs.families WHERE id = p_family_id;
    IF NOT FOUND OR NOT ops.can_see(v_family.client_id) THEN
        RAISE EXCEPTION 'Family was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_family.client_id) THEN
        RAISE EXCEPTION 'You cannot manage documents for this client' USING ERRCODE = '42501';
    END IF;
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND OR v_doc.client_id <> v_family.client_id THEN
        RAISE EXCEPTION 'Document was not found' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO docs.family_members (document_id, family_id, role, label, seq, effective_date, added_by)
    VALUES (
        p_document_id, p_family_id, v_role, NULLIF(btrim(COALESCE(p_label, '')), ''),
        COALESCE(p_seq, (SELECT COALESCE(MAX(seq), 0) + 1 FROM docs.family_members WHERE family_id = p_family_id)),
        COALESCE(p_effective_date, v_doc.document_date), auth.uid()
    )
    ON CONFLICT (document_id) DO UPDATE
       SET family_id = EXCLUDED.family_id,
           role = EXCLUDED.role,
           label = EXCLUDED.label,
           seq = CASE WHEN p_seq IS NULL AND docs.family_members.family_id = EXCLUDED.family_id THEN docs.family_members.seq ELSE EXCLUDED.seq END,
           effective_date = EXCLUDED.effective_date,
           updated_at = NOW();
    UPDATE docs.families SET updated_at = NOW() WHERE id = p_family_id;
    RETURN docs.family_json(v_family);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_family_member_remove(p_document_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_doc docs.documents;
BEGIN
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND OR NOT ops.can_see(v_doc.client_id) THEN
        RETURN FALSE;
    END IF;
    IF NOT docs.can_manage(v_doc.client_id) THEN
        RAISE EXCEPTION 'You cannot manage documents for this client' USING ERRCODE = '42501';
    END IF;
    DELETE FROM docs.family_members WHERE document_id = p_document_id;
    RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- Readings
-- ---------------------------------------------------------------------------

-- Queues a reading of a document with the framework now in force for its type. One open reading per document.
CREATE OR REPLACE FUNCTION docs.queue_analysis(p_document_id UUID, p_requested_by UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, pg_temp
AS $$
DECLARE
    v_doc docs.documents;
    v_framework UUID;
    v_row docs.extractions;
    v_role TEXT;
BEGIN
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Document was not found' USING ERRCODE = 'P0002';
    END IF;
    -- A family is read with its own type's framework; a lone document with its own.
    v_framework := docs.framework_at(
        COALESCE((SELECT f.type_id FROM docs.family_members AS m JOIN docs.families AS f ON f.id = m.family_id WHERE m.document_id = p_document_id), v_doc.type_id),
        v_doc.client_id, NULL
    );
    IF v_framework IS NULL THEN
        RAISE EXCEPTION 'No framework is published for this type of document' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO v_row FROM docs.extractions WHERE document_id = p_document_id AND status IN ('QUEUED', 'RUNNING') LIMIT 1;
    IF FOUND THEN
        IF EXISTS (
            SELECT 1 FROM ops.job_runs
            WHERE dedupe_key = 'document-analysis:' || p_document_id::text AND status IN ('QUEUED', 'RUNNING')
        ) THEN
            RETURN docs.extraction_json(v_row);
        END IF;
        -- Its job ended without finishing it: a worker stopped mid-way. It is not waited on.
        UPDATE docs.extractions SET status = 'FAILED', message = COALESCE(message, 'The reading stopped before it finished.')
         WHERE id = v_row.id;
    END IF;
    SELECT m.role INTO v_role FROM docs.family_members AS m WHERE m.document_id = p_document_id;
    INSERT INTO docs.extractions (client_id, document_id, framework_id, mode, requested_by)
    VALUES (
        v_doc.client_id, p_document_id, v_framework,
        CASE WHEN v_role IN ('AMENDMENT', 'SIDE_LETTER', 'FEE_LETTER', 'INTERCREDITOR', 'OTHER') THEN 'OVERLAY' ELSE 'FULL' END,
        p_requested_by
    )
    RETURNING * INTO v_row;
    INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key, requested_by)
    VALUES (v_doc.client_id, 'document.analyze', jsonb_build_object('extractionId', v_row.id, 'documentId', p_document_id), 3,
            'document-analysis:' || p_document_id::text, p_requested_by)
    ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING;
    RETURN docs.extraction_json(v_row);
END;
$$;

CREATE OR REPLACE FUNCTION public.document_analysis_queue(p_document_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_doc docs.documents;
BEGIN
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND OR NOT ops.can_see(v_doc.client_id) THEN
        RAISE EXCEPTION 'Document was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_doc.client_id) THEN
        RAISE EXCEPTION 'You cannot change documents for this client' USING ERRCODE = '42501';
    END IF;
    IF v_doc.status <> 'READY' THEN
        RAISE EXCEPTION 'The document has not been read into passages yet' USING ERRCODE = '22023';
    END IF;
    RETURN docs.queue_analysis(p_document_id, auth.uid());
END;
$$;

-- After a document is read into passages: queue its analysis when its framework says to. Service role only.
CREATE OR REPLACE FUNCTION public.document_analysis_auto_queue(p_document_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, pg_temp
AS $$
DECLARE
    v_doc docs.documents;
    v_framework docs.frameworks;
BEGIN
    SELECT * INTO v_doc FROM docs.documents WHERE id = p_document_id;
    IF NOT FOUND OR v_doc.status <> 'READY' THEN
        RETURN NULL;
    END IF;
    SELECT * INTO v_framework FROM docs.frameworks WHERE id = docs.framework_at(v_doc.type_id, v_doc.client_id, NULL);
    IF v_framework.id IS NULL OR COALESCE((v_framework.definition ->> 'autoAnalyze')::boolean, FALSE) IS NOT TRUE THEN
        RETURN NULL;
    END IF;
    -- A document read again with the same words keeps its reading.
    IF EXISTS (
        SELECT 1 FROM docs.extractions AS e
        WHERE e.document_id = p_document_id AND e.framework_id = v_framework.id
          AND (e.status IN ('QUEUED', 'RUNNING') OR (e.status = 'READY' AND e.superseded_at IS NULL AND e.recorded_at >= v_doc.processed_at))
    ) THEN
        RETURN NULL;
    END IF;
    RETURN docs.queue_analysis(p_document_id, v_doc.created_by);
END;
$$;

-- What the analysis job needs: the document, the framework it is read with, its place in its family,
-- and the readings on file of the rest of the family (for an amendment, what is in force before it).
CREATE OR REPLACE FUNCTION public.document_analysis_job_context(p_extraction_id UUID)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    SELECT jsonb_build_object(
        'extraction', to_jsonb(e),
        'document', (to_jsonb(d) - 'body') || jsonb_build_object('type_code', ty.type_code, 'type_name', ty.type_name),
        'framework', to_jsonb(f),
        'member', docs.member_json(d.id),
        'family', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'document_id', od.id, 'title', od.title, 'role', om.role, 'label', om.label, 'seq', om.seq,
                'effective_date', COALESCE(om.effective_date, od.document_date),
                'fields', (SELECT docs.fields_at(x.id, NULL) FROM docs.extraction_at(od.id, NULL) AS x WHERE x.id IS NOT NULL)
            ))
            FROM docs.family_members AS om
            JOIN docs.documents AS od ON od.id = om.document_id
            WHERE om.family_id = (SELECT m.family_id FROM docs.family_members AS m WHERE m.document_id = d.id)
              AND om.document_id <> d.id
        ), '[]'::jsonb)
    )
    FROM docs.extractions AS e
    JOIN docs.documents AS d ON d.id = e.document_id
    JOIN docs.document_types AS ty ON ty.id = d.type_id
    JOIN docs.frameworks AS f ON f.id = e.framework_id
    WHERE e.id = p_extraction_id;
$$;

CREATE OR REPLACE FUNCTION public.document_analysis_set_status(p_extraction_id UUID, p_status TEXT, p_message TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
    UPDATE docs.extractions
       SET status = p_status,
           message = p_message,
           started_at = CASE WHEN p_status = 'RUNNING' THEN COALESCE(started_at, NOW()) ELSE started_at END
     WHERE id = p_extraction_id AND status <> 'READY';
$$;

-- Stores a reading's fields and makes it the document's current reading. The reading before it is
-- superseded, and a person's correction on it is carried into this one over the model's answer.
-- p_fields: [{"fieldCode","status","value","note","confidence","citations","definitions"}]
CREATE OR REPLACE FUNCTION public.document_analysis_store(p_extraction_id UUID, p_model TEXT, p_fields JSONB, p_message TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, pg_temp
AS $$
DECLARE
    v_row docs.extractions;
    v_prior docs.extractions;
    v_now TIMESTAMPTZ := clock_timestamp();
    v_count INTEGER;
BEGIN
    SELECT * INTO v_row FROM docs.extractions WHERE id = p_extraction_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reading was not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_row.status = 'READY' THEN
        RETURN docs.extraction_json(v_row);
    END IF;
    v_prior := docs.extraction_at(v_row.document_id, NULL);

    INSERT INTO docs.extracted_fields (extraction_id, field_code, status, value, note, confidence, citations, definitions, source, recorded_at)
    SELECT p_extraction_id, f."fieldCode", f.status, f.value, NULLIF(f.note, ''), f.confidence,
           COALESCE(f.citations, '[]'::jsonb),
           COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(f.definitions, '[]'::jsonb))), '{}'),
           'MODEL', v_now
    FROM jsonb_to_recordset(COALESCE(p_fields, '[]'::jsonb))
        AS f("fieldCode" TEXT, status TEXT, value JSONB, note TEXT, confidence NUMERIC, citations JSONB, definitions JSONB)
    WHERE f."fieldCode" IS NOT NULL
      AND NOT (v_prior.id IS NOT NULL AND EXISTS (
          SELECT 1 FROM docs.extracted_fields AS p
          WHERE p.extraction_id = v_prior.id AND p.field_code = f."fieldCode" AND p.source = 'PERSON' AND p.superseded_at IS NULL
      ));

    IF v_prior.id IS NOT NULL THEN
        INSERT INTO docs.extracted_fields (extraction_id, field_code, status, value, note, confidence, citations, definitions, source, recorded_by, recorded_at)
        SELECT p_extraction_id, p.field_code, p.status, p.value, p.note, p.confidence, p.citations, p.definitions, 'PERSON', p.recorded_by, v_now
        FROM docs.extracted_fields AS p
        WHERE p.extraction_id = v_prior.id AND p.source = 'PERSON' AND p.superseded_at IS NULL;
        UPDATE docs.extractions SET superseded_at = v_now WHERE id = v_prior.id;
    END IF;

    SELECT COUNT(*) INTO v_count FROM docs.extracted_fields WHERE extraction_id = p_extraction_id AND superseded_at IS NULL;
    UPDATE docs.extractions
       SET status = 'READY', model = p_model, message = NULLIF(btrim(COALESCE(p_message, '')), ''), field_count = v_count, recorded_at = v_now
     WHERE id = p_extraction_id
    RETURNING * INTO v_row;
    RETURN docs.extraction_json(v_row);
END;
$$;

-- A person's answer for one field. The row it replaces is kept, superseded.
CREATE OR REPLACE FUNCTION public.document_field_correct(p_field_id UUID, p_status TEXT, p_value JSONB, p_note TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
DECLARE
    v_field docs.extracted_fields;
    v_extraction docs.extractions;
    v_new docs.extracted_fields;
    v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
    SELECT * INTO v_field FROM docs.extracted_fields WHERE id = p_field_id;
    IF FOUND THEN
        SELECT * INTO v_extraction FROM docs.extractions WHERE id = v_field.extraction_id;
    END IF;
    IF v_extraction.id IS NULL OR NOT ops.can_see(v_extraction.client_id) THEN
        RAISE EXCEPTION 'Field was not found' USING ERRCODE = 'P0002';
    END IF;
    IF NOT docs.can_manage(v_extraction.client_id) THEN
        RAISE EXCEPTION 'You cannot change documents for this client' USING ERRCODE = '42501';
    END IF;
    IF v_field.superseded_at IS NOT NULL THEN
        RAISE EXCEPTION 'This answer has already been replaced. Load the document again.' USING ERRCODE = '22023';
    END IF;
    IF p_status NOT IN ('FOUND', 'ABSENT', 'NOT_ADDRESSED', 'UNCLEAR') THEN
        RAISE EXCEPTION 'Choose found, none in the agreement, not addressed or unclear' USING ERRCODE = '22023';
    END IF;
    UPDATE docs.extracted_fields SET superseded_at = v_now WHERE id = p_field_id;
    INSERT INTO docs.extracted_fields (extraction_id, field_code, status, value, note, confidence, citations, definitions, source, recorded_by, recorded_at)
    VALUES (
        v_field.extraction_id, v_field.field_code, p_status,
        CASE WHEN p_status = 'FOUND' THEN p_value ELSE NULL END,
        NULLIF(btrim(COALESCE(p_note, '')), ''), NULL,
        v_field.citations, v_field.definitions, 'PERSON', auth.uid(), v_now
    )
    RETURNING * INTO v_new;
    RETURN to_jsonb(v_new);
END;
$$;

-- Each document's reading at a Known date, with its fields, its place in its family, and its latest
-- reading whatever its state. Documents added after the Known date are left out.
CREATE OR REPLACE FUNCTION public.document_analysis_read(p_document_ids UUID[], p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'document_id', d.id, 'title', d.title, 'client_id', d.client_id, 'type_id', d.type_id,
        'type_code', ty.type_code, 'type_name', ty.type_name, 'document_date', d.document_date,
        'status', d.status, 'created_at', d.created_at,
        'entities', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('entity_id', de.entity_id, 'role', de.role))
            FROM docs.document_entities AS de WHERE de.document_id = d.id
        ), '[]'::jsonb),
        'member', docs.member_json(d.id),
        'extraction', docs.extraction_json(x),
        'fields', CASE WHEN x.id IS NULL THEN NULL ELSE docs.fields_at(x.id, p_knowledge) END,
        'latest', (
            SELECT jsonb_build_object('id', e.id, 'status', e.status, 'message', e.message, 'requested_at', e.requested_at, 'started_at', e.started_at)
            FROM docs.extractions AS e WHERE e.document_id = d.id ORDER BY e.requested_at DESC LIMIT 1
        )
    )
    FROM docs.documents AS d
    JOIN docs.document_types AS ty ON ty.id = d.type_id
    LEFT JOIN LATERAL docs.extraction_at(d.id, p_knowledge) AS x ON TRUE
    WHERE d.id = ANY (p_document_ids) AND ops.can_see(d.client_id)
      AND d.created_at <= COALESCE(p_knowledge, clock_timestamp());
$$;

-- Every reading of a document in the order made, each with its fields as they stood while it was current.
CREATE OR REPLACE FUNCTION public.document_analysis_runs(p_document_id UUID, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT docs.extraction_json(e) || jsonb_build_object(
        'fields', docs.fields_at(e.id, LEAST(COALESCE(e.superseded_at - INTERVAL '1 microsecond', COALESCE(p_knowledge, clock_timestamp())), COALESCE(p_knowledge, clock_timestamp())))
    )
    FROM docs.extractions AS e
    JOIN docs.documents AS d ON d.id = e.document_id
    WHERE e.document_id = p_document_id AND ops.can_see(d.client_id)
      AND e.status = 'READY' AND e.recorded_at <= COALESCE(p_knowledge, clock_timestamp())
    ORDER BY e.recorded_at
    LIMIT 50;
$$;

-- The documents with a reading on file at a Known date, for choosing what to compare.
CREATE OR REPLACE FUNCTION public.document_analysis_index(p_type_id UUID DEFAULT NULL, p_knowledge TIMESTAMPTZ DEFAULT NULL)
RETURNS SETOF JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = docs, ops, tenancy, pg_temp
AS $$
    SELECT jsonb_build_object(
        'document_id', d.id, 'title', d.title, 'type_id', d.type_id, 'type_name', ty.type_name, 'document_date', d.document_date,
        'member', docs.member_json(d.id), 'recorded_at', x.recorded_at
    )
    FROM docs.documents AS d
    JOIN docs.document_types AS ty ON ty.id = d.type_id
    CROSS JOIN LATERAL docs.extraction_at(d.id, p_knowledge) AS x
    WHERE x.id IS NOT NULL AND ops.can_see(d.client_id)
      AND (p_type_id IS NULL OR d.type_id = p_type_id)
      AND d.created_at <= COALESCE(p_knowledge, clock_timestamp())
    ORDER BY d.title
    LIMIT 500;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA docs FROM PUBLIC;

REVOKE ALL ON FUNCTION public.document_analysis_auto_queue(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.document_analysis_job_context(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.document_analysis_set_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.document_analysis_store(UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.document_analysis_auto_queue(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_job_context(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_set_status(UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_store(UUID, TEXT, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.document_frameworks_list(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_framework_save(UUID, UUID, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_framework_publish(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_framework_delete(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_playbooks_list(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_playbook_save(UUID, UUID, UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_playbook_publish(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_playbook_delete(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_analysis_config(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_families_list(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_family_get(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_family_save(UUID, UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_family_delete(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_family_member_set(UUID, UUID, TEXT, TEXT, INTEGER, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_family_member_remove(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_analysis_queue(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_field_correct(UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_analysis_read(UUID[], TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_analysis_runs(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.document_analysis_index(UUID, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.document_frameworks_list(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_framework_save(UUID, UUID, UUID, TEXT, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_framework_publish(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_framework_delete(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_playbooks_list(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_playbook_save(UUID, UUID, UUID, TEXT, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_playbook_publish(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_playbook_delete(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_config(UUID, UUID, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_families_list(UUID, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_family_get(UUID, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_family_save(UUID, UUID, UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_family_delete(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_family_member_set(UUID, UUID, TEXT, TEXT, INTEGER, DATE) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_family_member_remove(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_queue(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_field_correct(UUID, TEXT, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_read(UUID[], TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_runs(UUID, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.document_analysis_index(UUID, TIMESTAMPTZ) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
