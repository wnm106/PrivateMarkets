-- Record bundles: a person's draft of related records, promoted all at once.
--
-- Build step 1.1 of docs/RECORD_BUNDLES.md. A bundle draft is a staged batch
-- (origin BUNDLE) under a provisional scope of kind MANUAL. It holds the
-- records the person is creating, the links between them and to live records,
-- and the values they set or change. Nothing is live until the draft is
-- promoted, and then all of it is written in one transaction, or none of it.
--
-- How it is written, and why:
--
--   public.bundle_promote runs as the caller, so row security decides every
--   write exactly as it does for createEntity and a value save. The batch
--   tables are service-role only, so three small definer functions stand
--   between the caller and them: entity_instances.bundle_draft (read),
--   bundle_claim (mark PROMOTING) and bundle_finish (mark PROMOTED). Each
--   checks the caller may use the draft.
--
--   New records and links are inserted stamped with the batch id. Values go
--   through golden_master.write_value, the shared value writer. While a bundle
--   is being promoted (the transaction setting golden_master.write_batch),
--   write_value also stamps the parts of the rows it replaces with the batch id
--   and journals each row it retires as VALUE_SUPERSEDE. public.load_batch_revert
--   then takes a promoted bundle back exactly, unchanged.
--
--   A value the draft changes on a live record carries what the person saw
--   (source, valid from, value). If the winning value has changed since,
--   public.bundle_conflicts lists it and bundle_promote refuses to write.
--   Both read the winner through golden_master.winning_attribute_values.
--
-- Not here, on purpose:
--   - The data quality gate and the required-parents check stay in the
--     application (promoteBlockers, assertRequiredParents), as they are for a
--     file load and for createEntity.
--   - Ending a live link. That goes through entity_instances.revise_relationship,
--     and revert has no journal entry for it yet.
--
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Shapes
-- ---------------------------------------------------------------------------

ALTER TABLE entity_instances.provisional_scopes DROP CONSTRAINT IF EXISTS provisional_scopes_kind_check;
ALTER TABLE entity_instances.provisional_scopes
    ADD CONSTRAINT provisional_scopes_kind_check CHECK (kind IN ('LOAD_BATCH', 'WORKFLOW_RUN', 'MANUAL'));
COMMENT ON COLUMN entity_instances.provisional_scopes.kind IS
    'LOAD_BATCH: one staged file. WORKFLOW_RUN: one run and its loads. MANUAL: one person''s bundle draft (docs/RECORD_BUNDLES.md).';

ALTER TABLE entity_instances.load_batches DROP CONSTRAINT IF EXISTS load_batches_origin_check;
ALTER TABLE entity_instances.load_batches
    ADD CONSTRAINT load_batches_origin_check CHECK (origin IN ('STAGED', 'DIRECT', 'BUNDLE'));
COMMENT ON COLUMN entity_instances.load_batches.origin IS
    'STAGED: a file staged for checking. DIRECT: a load that was not staged. BUNDLE: a person''s draft of related records (docs/RECORD_BUNDLES.md).';

-- A bundle creates records whose ids other rows of the draft already point at.
-- provisional_entity_id carries that id on a CREATE row too; the record is
-- created with it.
ALTER TABLE entity_instances.load_batch_records DROP CONSTRAINT IF EXISTS load_batch_records_provisional_shape;
ALTER TABLE entity_instances.load_batch_records
    ADD CONSTRAINT load_batch_records_provisional_shape CHECK (
        CASE WHEN action = 'PROVISIONAL' THEN
            provisional_entity_id IS NOT NULL
            AND assumed_action IN ('map', 'create')
            AND (assumed_action = 'map') = (assumed_entity_id IS NOT NULL)
            AND (decided_action IS NULL OR decided_action IN ('map', 'create', 'ignore'))
            AND (decided_action IS NOT DISTINCT FROM 'map') = (decided_entity_id IS NOT NULL)
        ELSE
            (provisional_entity_id IS NULL OR action = 'CREATE')
            AND assumed_action IS NULL AND assumed_entity_id IS NULL
            AND decided_action IS NULL AND decided_entity_id IS NULL
        END
    );
COMMENT ON COLUMN entity_instances.load_batch_records.provisional_entity_id IS
    'The id a held record goes by while it is provisional, kept if the decision is create. On a bundle''s CREATE row, the id the record is created with.';

ALTER TABLE entity_instances.load_batch_values
    ADD COLUMN IF NOT EXISTS valid_to DATE,
    ADD COLUMN IF NOT EXISTS value_columns JSONB,
    ADD COLUMN IF NOT EXISTS seen_source_id UUID,
    ADD COLUMN IF NOT EXISTS seen_valid_from DATE;
COMMENT ON COLUMN entity_instances.load_batch_values.valid_to IS
    'Bundle drafts: the last date the value holds. Null: until the source''s next later value.';
COMMENT ON COLUMN entity_instances.load_batch_values.value_columns IS
    'Bundle drafts: the columns golden_master.write_value takes for the value, built by the application. Null with action UPDATE ends the source''s value from valid_from.';
COMMENT ON COLUMN entity_instances.load_batch_values.seen_source_id IS
    'Bundle drafts: the source of the winning value the person saw (with seen_valid_from and current_value). A different winner at promote is a conflict.';

ALTER TABLE entity_instances.load_batch_links
    ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------------------------------------------------------------------------
-- Who may use a draft
-- ---------------------------------------------------------------------------
--
-- A signed-in member of the draft's client who staged it, or who holds
-- load.promote there. The service role (backend callers) may use any.

CREATE OR REPLACE FUNCTION entity_instances.bundle_usable(p_batch entity_instances.load_batches)
RETURNS BOOLEAN
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
    SELECT p_batch.origin = 'BUNDLE'
       AND (
           tenancy.is_backend_caller()
           OR (
               auth.uid() IS NOT NULL
               AND COALESCE(p_batch.client_id IN (SELECT tenancy.current_client_ids()), FALSE)
               AND (p_batch.staged_by = auth.uid()
                    OR COALESCE(tenancy.has_permission(p_batch.client_id, 'load.promote'), FALSE))
           )
       );
$$;
REVOKE ALL ON FUNCTION entity_instances.bundle_usable(entity_instances.load_batches) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_usable(entity_instances.load_batches) TO service_role;

-- ---------------------------------------------------------------------------
-- Read a draft
-- ---------------------------------------------------------------------------
--
-- The whole draft as one document. A record's "id" is the live id it will
-- have: the matched record's, or the id a CREATE row is created with.

CREATE OR REPLACE FUNCTION entity_instances.bundle_draft(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_batch entity_instances.load_batches%ROWTYPE;
BEGIN
    SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id;
    IF NOT FOUND OR NOT entity_instances.bundle_usable(v_batch) THEN
        RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
    END IF;

    RETURN jsonb_build_object(
        'batch', jsonb_build_object(
            'id', v_batch.id,
            'client_id', v_batch.client_id,
            'title', v_batch.file_name,
            'as_of_date', v_batch.as_of_date,
            'status', v_batch.status,
            'staged_by', v_batch.staged_by,
            'scope_status', (SELECT s.status FROM entity_instances.provisional_scopes s WHERE s.id = v_batch.scope_id),
            'expired', COALESCE((SELECT s.expires_at <= NOW() FROM entity_instances.provisional_scopes s WHERE s.id = v_batch.scope_id), FALSE)
        ),
        'records', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'row_id', r.id,
                'id', CASE WHEN r.action = 'CREATE' THEN r.provisional_entity_id ELSE r.entity_id END,
                'action', r.action,
                'domain_code', r.domain_code,
                'entity_code', r.file_code,
                'entity_name', r.entity_name,
                'template_id', r.template_id
            ) ORDER BY r.domain_code, r.file_code)
            FROM entity_instances.load_batch_records r
            WHERE r.batch_id = p_batch_id
        ), '[]'::jsonb),
        'links', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'row_id', l.id,
                'relationship_code', l.relationship_code,
                'parent_id', l.parent_entity_id,
                'child_id', l.child_entity_id,
                'is_primary', l.is_primary,
                'valid_from', l.valid_from,
                'valid_to', l.valid_to
            ) ORDER BY l.relationship_code, l.id)
            FROM entity_instances.load_batch_links l
            WHERE l.batch_id = p_batch_id
        ), '[]'::jsonb),
        'values', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'row_id', v.id,
                'record_id', CASE WHEN r.action = 'CREATE' THEN r.provisional_entity_id ELSE r.entity_id END,
                'existing', r.action <> 'CREATE',
                'attribute_id', v.attribute_id,
                'attribute_code', v.attribute_code,
                'source_id', v.source_id,
                'valid_from', v.valid_from,
                'valid_to', v.valid_to,
                'action', v.action,
                'text', COALESCE(v.edited_value, v.proposed_value),
                'columns', v.value_columns,
                'seen_source_id', v.seen_source_id,
                'seen_valid_from', v.seen_valid_from,
                'seen_text', v.current_value
            ) ORDER BY r.domain_code, r.file_code, v.attribute_code, v.valid_from)
            FROM entity_instances.load_batch_values v
            JOIN entity_instances.load_batch_records r ON r.id = v.record_id
            WHERE v.batch_id = p_batch_id
        ), '[]'::jsonb)
    );
END;
$$;
COMMENT ON FUNCTION entity_instances.bundle_draft(UUID) IS
    'A bundle draft as one document (batch, records, links, values), for whoever may use it. See docs/RECORD_BUNDLES.md.';
REVOKE ALL ON FUNCTION entity_instances.bundle_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_draft(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Conflicts
-- ---------------------------------------------------------------------------
--
-- A value the draft sets on a live record conflicts when the winning value on
-- its date is not the one the person saw: another source, another start, or
-- another value. A record the draft creates has nothing to conflict with.

CREATE OR REPLACE FUNCTION entity_instances.bundle_conflicts_in(p_draft JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = entity_instances, golden_master, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'row_id', d.row_id,
               'record_id', d.record_id,
               'attribute_code', d.attribute_code,
               'valid_from', d.valid_from,
               'seen', jsonb_build_object('source_id', d.seen_source_id, 'valid_from', d.seen_valid_from, 'text', d.seen_text),
               'now', jsonb_build_object('source_id', w.source_id, 'valid_from', w.valid_from, 'text', w.golden_value),
               'draft', d.text
           ) ORDER BY d.attribute_code, d.valid_from), '[]'::jsonb)
    FROM jsonb_to_recordset(p_draft->'values') AS d(
        row_id UUID, record_id UUID, existing BOOLEAN, attribute_id UUID, attribute_code TEXT,
        valid_from DATE, action TEXT, text TEXT,
        seen_source_id UUID, seen_valid_from DATE, seen_text TEXT
    )
    LEFT JOIN LATERAL (
        SELECT wv.source_id, wv.valid_from, wv.golden_value
        FROM golden_master.winning_attribute_values(ARRAY[d.record_id], ARRAY[d.attribute_id], d.valid_from, NOW()) wv
        LIMIT 1
    ) w ON TRUE
    WHERE d.existing
      AND d.action <> 'UNCHANGED'
      AND (w.source_id IS DISTINCT FROM d.seen_source_id
           OR w.valid_from IS DISTINCT FROM d.seen_valid_from
           OR NULLIF(btrim(w.golden_value), '') IS DISTINCT FROM NULLIF(btrim(d.seen_text), ''));
$$;
COMMENT ON FUNCTION entity_instances.bundle_conflicts_in(JSONB) IS
    'The values of a bundle draft whose winning value changed since the person saw it. Runs as the caller.';
REVOKE ALL ON FUNCTION entity_instances.bundle_conflicts_in(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_conflicts_in(JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bundle_conflicts(p_batch_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public, entity_instances, pg_temp
AS $$
    SELECT entity_instances.bundle_conflicts_in(entity_instances.bundle_draft(p_batch_id));
$$;
COMMENT ON FUNCTION public.bundle_conflicts(UUID) IS
    'The values of a bundle draft that someone else changed since the person saw them: what they saw, what wins now, and the draft''s value.';
REVOKE ALL ON FUNCTION public.bundle_conflicts(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_conflicts(UUID) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Claim, journal and finish
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION entity_instances.bundle_claim(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_batch entity_instances.load_batches%ROWTYPE;
    v_expired BOOLEAN;
BEGIN
    SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT entity_instances.bundle_usable(v_batch) THEN
        RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'STAGED' THEN
        RAISE EXCEPTION 'This draft is % and cannot be promoted again', lower(v_batch.status) USING ERRCODE = '55000';
    END IF;
    SELECT s.status <> 'OPEN' OR s.expires_at <= NOW() INTO v_expired
    FROM entity_instances.provisional_scopes s WHERE s.id = v_batch.scope_id;
    IF COALESCE(v_expired, FALSE) THEN
        RAISE EXCEPTION 'This draft has expired' USING ERRCODE = '55000';
    END IF;

    UPDATE entity_instances.load_batches
       SET status = 'PROMOTING', promoted_by = auth.uid(), error_message = NULL
     WHERE id = p_batch_id;
    RETURN entity_instances.bundle_draft(p_batch_id);
END;
$$;
COMMENT ON FUNCTION entity_instances.bundle_claim(UUID) IS
    'Marks a staged bundle draft as being promoted by the caller and returns it. A failed promote rolls the mark back with everything else.';
REVOKE ALL ON FUNCTION entity_instances.bundle_claim(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_claim(UUID) TO authenticated, service_role;

-- True when the caller is promoting this bundle now. write_value asks before it
-- stamps or journals anything for a batch.
CREATE OR REPLACE FUNCTION entity_instances.bundle_promoting(p_batch_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM entity_instances.load_batches b
        WHERE b.id = p_batch_id
          AND b.origin = 'BUNDLE'
          AND b.status = 'PROMOTING'
          AND (b.promoted_by = auth.uid() OR tenancy.is_backend_caller())
    );
$$;
REVOKE ALL ON FUNCTION entity_instances.bundle_promoting(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_promoting(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION entity_instances.bundle_journal(
    p_batch_id UUID,
    p_kind TEXT,
    p_target UUID,
    p_before JSONB,
    p_after JSONB
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, pg_temp
AS $$
BEGIN
    IF NOT entity_instances.bundle_promoting(p_batch_id) THEN
        RAISE EXCEPTION 'This draft is not being promoted by you' USING ERRCODE = '42501';
    END IF;
    INSERT INTO entity_instances.load_batch_journal (batch_id, kind, target_id, before, after)
    VALUES (p_batch_id, p_kind, p_target, COALESCE(p_before, '{}'::jsonb), COALESCE(p_after, '{}'::jsonb));
END;
$$;
COMMENT ON FUNCTION entity_instances.bundle_journal(UUID, TEXT, UUID, JSONB, JSONB) IS
    'Notes a live row a bundle changed in place, so public.load_batch_revert can put it back. Only while the caller promotes that bundle.';
REVOKE ALL ON FUNCTION entity_instances.bundle_journal(UUID, TEXT, UUID, JSONB, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_journal(UUID, TEXT, UUID, JSONB, JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION entity_instances.bundle_finish(p_batch_id UUID, p_result JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, pg_temp
AS $$
DECLARE
    v_scope UUID;
BEGIN
    IF NOT entity_instances.bundle_promoting(p_batch_id) THEN
        RAISE EXCEPTION 'This draft is not being promoted by you' USING ERRCODE = '42501';
    END IF;
    UPDATE entity_instances.load_batches
       SET status = 'PROMOTED', promoted_at = NOW(), result = p_result
     WHERE id = p_batch_id
    RETURNING scope_id INTO v_scope;
    UPDATE entity_instances.provisional_scopes
       SET status = 'RESOLVED', resolved_by = auth.uid(), resolved_at = NOW()
     WHERE id = v_scope AND status = 'OPEN';
END;
$$;
REVOKE ALL ON FUNCTION entity_instances.bundle_finish(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.bundle_finish(UUID, JSONB) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- write_value: stamp and journal for a bundle being promoted
-- ---------------------------------------------------------------------------
--
-- Unchanged unless golden_master.write_batch names a bundle the caller is
-- promoting. Then the new row and the parts of the rows it replaces carry the
-- batch id, and each row it retires (that another batch wrote) is journaled
-- as VALUE_SUPERSEDE, so load_batch_revert retires the parts and puts the row
-- back whole.

CREATE OR REPLACE FUNCTION golden_master.write_value(p_entity_id uuid, p_attribute_id uuid, p_source_id uuid, p_valid_from date, p_value jsonb, p_valid_to date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_open_d CONSTANT DATE := '9999-12-31';
    v_now TIMESTAMPTZ := now();
    v_new golden_master.entity_attribute_values;
    v_to DATE := p_valid_to;
    v_grain TEXT := NULLIF(p_value ->> 'period_grain', '');
    v_basis TEXT := NULLIF(p_value ->> 'statement_basis', '');
    v_rank INTEGER;
    v_row golden_master.entity_attribute_values;
    v_retired UUID[] := ARRAY[]::UUID[];
    v_id UUID;
    v_batch UUID := NULLIF(current_setting('golden_master.write_batch', TRUE), '')::UUID;
BEGIN
    IF p_entity_id IS NULL OR p_attribute_id IS NULL OR p_source_id IS NULL THEN
        RAISE EXCEPTION 'A value needs a record, an attribute and a source' USING ERRCODE = '22023';
    END IF;
    IF p_valid_from IS NULL THEN
        RAISE EXCEPTION 'A value needs the date it takes effect' USING ERRCODE = '22023';
    END IF;
    IF v_batch IS NOT NULL AND NOT entity_instances.bundle_promoting(v_batch) THEN
        RAISE EXCEPTION 'Values are being written for a draft you are not promoting' USING ERRCODE = '42501';
    END IF;

    -- One writer at a time per record, attribute and source, so two people
    -- saving at once cannot both leave a current row.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(p_entity_id::TEXT || '|' || p_attribute_id::TEXT || '|' || p_source_id::TEXT, 0)
    );

    IF v_to IS NULL THEN
        SELECT min(e.valid_from) - 1 INTO v_to
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from > p_valid_from;
        v_to := COALESCE(v_to, v_open_d);
    END IF;
    IF v_to < p_valid_from THEN
        RAISE EXCEPTION 'A value cannot end (%) before it starts (%)', v_to, p_valid_from USING ERRCODE = '22023';
    END IF;

    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from <= v_to
          AND e.valid_to >= p_valid_from
        ORDER BY e.valid_from
        FOR UPDATE
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_now
        WHERE id = v_row.id AND client_id = v_row.client_id;
        v_retired := v_retired || v_row.id;

        -- A bundle's revert puts the retired row back; a row the same bundle wrote has nothing to put back.
        IF v_batch IS NOT NULL AND v_row.load_batch_id IS DISTINCT FROM v_batch THEN
            PERFORM entity_instances.bundle_journal(
                v_batch, 'VALUE_SUPERSEDE', v_row.id,
                jsonb_build_object('valid_from', v_row.valid_from, 'valid_to', v_row.valid_to, 'golden_value', v_row.golden_value),
                jsonb_build_object('by', 'write_value')
            );
        END IF;

        -- The part of the row before the new period stays current, received when the row was.
        IF v_row.valid_from < p_valid_from THEN
            v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
            v_row.valid_to := p_valid_from - 1;
            IF v_batch IS NOT NULL THEN
                v_row.load_batch_id := v_batch;
            END IF;
            PERFORM golden_master.reassert_value(v_row);
        END IF;
    END LOOP;

    -- The part of a retired row after the new period stays current too. Read
    -- the rows again: the loop above changed v_row for the earlier part.
    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.id = ANY (v_retired)
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.valid_to > v_to
    LOOP
        v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
        v_row.valid_from := v_to + 1;
        IF v_batch IS NOT NULL THEN
            v_row.load_batch_id := v_batch;
        END IF;
        PERFORM golden_master.reassert_value(v_row);
    END LOOP;

    -- No value: the source has none for the period. Nothing new is written.
    IF p_value IS NULL THEN
        RETURN NULL;
    END IF;

    v_new := jsonb_populate_record(NULL::golden_master.entity_attribute_values, p_value);
    v_rank := v_new.precedence_rank;
    IF v_rank IS NULL THEN
        SELECT s.precedence_rank INTO v_rank FROM entity_instances.source_registry s WHERE s.id = p_source_id;
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, source_value_id,
        golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
        golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to,
        precedence_rank, confidence_score, is_manual_override, override_reason,
        metadata, period_grain, statement_basis, load_batch_id
    ) VALUES (
        p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, p_source_id, v_new.source_value_id,
        v_new.golden_value, v_new.golden_value_jsonb, v_new.golden_value_numeric, v_new.golden_value_date,
        v_new.golden_value_timestamp, v_new.golden_value_boolean,
        p_valid_from, v_to,
        COALESCE(v_rank, 100), v_new.confidence_score, COALESCE(v_new.is_manual_override, FALSE), v_new.override_reason,
        COALESCE(v_new.metadata, '{}'::jsonb), v_grain, v_basis, COALESCE(v_new.load_batch_id, v_batch)
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- Promote
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bundle_promote(p_batch_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, entity_instances, golden_master, pg_temp
AS $$
DECLARE
    v_draft JSONB;
    v_client UUID;
    v_conflicts JSONB;
    v_rec RECORD;
    v_val RECORD;
    v_records INT := 0;
    v_links INT := 0;
    v_written INT := 0;
    v_ended INT := 0;
    v_result JSONB;
BEGIN
    v_draft := entity_instances.bundle_claim(p_batch_id);
    v_client := (v_draft->'batch'->>'client_id')::UUID;

    v_conflicts := entity_instances.bundle_conflicts_in(v_draft);
    IF jsonb_array_length(v_conflicts) > 0 THEN
        RAISE EXCEPTION '% of this draft''s values changed since you started it. Review them before promoting.', jsonb_array_length(v_conflicts)
            USING ERRCODE = '40001', DETAIL = v_conflicts::TEXT;
    END IF;

    PERFORM set_config('golden_master.write_batch', p_batch_id::TEXT, TRUE);

    -- Records first: links and values point at them.
    FOR v_rec IN
        SELECT * FROM jsonb_to_recordset(v_draft->'records') AS r(
            id UUID, action TEXT, domain_code TEXT, entity_code TEXT, entity_name TEXT, template_id UUID)
        WHERE r.action = 'CREATE'
    LOOP
        IF v_rec.id IS NULL OR NULLIF(btrim(COALESCE(v_rec.entity_name, '')), '') IS NULL THEN
            RAISE EXCEPTION 'A new % in this draft has no name', v_rec.domain_code USING ERRCODE = '22023';
        END IF;
        INSERT INTO entity_instances.master_entities
            (id, client_id, domain_code, entity_code, entity_name, template_id, created_by, load_batch_id)
        VALUES
            (v_rec.id, v_client, v_rec.domain_code, v_rec.entity_code, btrim(v_rec.entity_name), v_rec.template_id, auth.uid(), p_batch_id);
        v_records := v_records + 1;
    END LOOP;

    INSERT INTO entity_instances.entity_relationships
        (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, load_batch_id)
    SELECT l.parent_id, l.child_id, l.relationship_code, l.relationship_code, l.is_primary, l.valid_from, l.valid_to, p_batch_id
    FROM jsonb_to_recordset(v_draft->'links') AS l(
        relationship_code TEXT, parent_id UUID, child_id UUID, is_primary BOOLEAN, valid_from DATE, valid_to DATE);
    GET DIAGNOSTICS v_links = ROW_COUNT;

    -- Values in the draft's order, through the shared writer.
    FOR v_val IN
        SELECT * FROM jsonb_to_recordset(v_draft->'values') AS v(
            record_id UUID, attribute_id UUID, attribute_code TEXT, source_id UUID,
            valid_from DATE, valid_to DATE, action TEXT, columns JSONB)
        WHERE v.action <> 'UNCHANGED'
    LOOP
        IF v_val.source_id IS NULL THEN
            RAISE EXCEPTION 'The draft''s value for % has no source', v_val.attribute_code USING ERRCODE = '22023';
        END IF;
        PERFORM golden_master.write_value(
            v_val.record_id, v_val.attribute_id, v_val.source_id, v_val.valid_from,
            CASE WHEN jsonb_typeof(v_val.columns) = 'object' THEN v_val.columns || jsonb_build_object('load_batch_id', p_batch_id) END,
            v_val.valid_to
        );
        IF jsonb_typeof(v_val.columns) = 'object' THEN
            v_written := v_written + 1;
        ELSE
            v_ended := v_ended + 1;
        END IF;
    END LOOP;

    PERFORM set_config('golden_master.write_batch', '', TRUE);

    v_result := jsonb_build_object(
        'recordsCreated', v_records,
        'linksAdded', v_links,
        'valuesWritten', v_written,
        'valuesEnded', v_ended
    );
    PERFORM entity_instances.bundle_finish(p_batch_id, v_result);
    RETURN v_result;
END;
$$;
COMMENT ON FUNCTION public.bundle_promote(UUID) IS
    'Writes a bundle draft live, all of it or none, as the caller so row security decides each write. Refuses when a value changed since the person saw it (public.bundle_conflicts). Revert with public.load_batch_revert.';
REVOKE ALL ON FUNCTION public.bundle_promote(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_promote(UUID) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
