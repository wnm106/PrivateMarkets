-- Record bundles: start, edit, list and discard a draft.
--
-- Build step 1.2 of docs/RECORD_BUNDLES.md, on 20261214160000_record_bundles.sql.
-- The batch tables stay service-role only. A person changes their draft through
-- these definer functions, which check, as bundle_draft does, that the caller
-- may use it (entity_instances.bundle_usable) and that it is still staged.
-- GraphQL calls them with the person's own session.
--
--   public.bundle_start(client, title, as of)   a new draft under a MANUAL scope
--   public.bundle_edit(draft, ops)               a list of changes, all or none
--   public.bundle_discard(draft)                 drop it; nothing was live
--   public.bundle_list()                         the caller's open drafts
--
-- What a draft may hold is checked when it is promoted, as the caller, by row
-- security (bundle_promote). These functions only shape the draft.
--
-- Safe to run again.

CREATE OR REPLACE FUNCTION public.bundle_start(p_client_id UUID, p_title TEXT, p_as_of DATE)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_scope UUID;
    v_batch UUID;
    v_title TEXT := NULLIF(btrim(COALESCE(p_title, '')), '');
BEGIN
    IF auth.uid() IS NULL
       OR NOT COALESCE(p_client_id IN (SELECT tenancy.current_client_ids()), FALSE)
       OR NOT COALESCE(tenancy.has_permission(p_client_id, 'entity.read'), FALSE) THEN
        RAISE EXCEPTION 'You cannot start a draft for that client' USING ERRCODE = '42501';
    END IF;
    IF p_as_of IS NULL THEN
        RAISE EXCEPTION 'A draft needs the date its values take effect' USING ERRCODE = '22023';
    END IF;

    INSERT INTO entity_instances.provisional_scopes (client_id, kind, created_by)
    VALUES (p_client_id, 'MANUAL', auth.uid())
    RETURNING id INTO v_scope;
    INSERT INTO entity_instances.load_batches (client_id, file_name, as_of_date, origin, staged_by, scope_id)
    VALUES (p_client_id, COALESCE(v_title, 'Untitled draft'), p_as_of, 'BUNDLE', auth.uid(), v_scope)
    RETURNING id INTO v_batch;
    RETURN v_batch;
END;
$$;
COMMENT ON FUNCTION public.bundle_start(UUID, TEXT, DATE) IS
    'Starts a bundle draft for the caller in a client they read: a staged batch of origin BUNDLE under a MANUAL scope. See docs/RECORD_BUNDLES.md.';
REVOKE ALL ON FUNCTION public.bundle_start(UUID, TEXT, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_start(UUID, TEXT, DATE) TO authenticated;

-- ---------------------------------------------------------------------------
-- Edit
-- ---------------------------------------------------------------------------
--
-- p_ops is an array of changes, applied in order, all or none:
--
--   {"op": "title", "title", "as_of_date"}
--   {"op": "put_record", "id", "action": "CREATE"|"MATCH", "domain_code", "entity_code", "entity_name", "template_id"}
--        CREATE: "id" is the id the record will be created with. MATCH: "id" is the live record.
--        A record already in the draft with that id is updated.
--   {"op": "remove_record", "id"}            its values go, and every link in the draft that touches it
--   {"op": "put_value", "record_id", "attribute_id", "attribute_code", "source_id", "valid_from", "valid_to",
--        "text", "columns", "seen_source_id", "seen_valid_from", "seen_text"}
--        One value per record and attribute: a second replaces the first. "columns" null ends the
--        source's value from valid_from. valid_from defaults to the draft's date.
--   {"op": "remove_value", "record_id", "attribute_id"}
--   {"op": "put_link", "relationship_code", "parent_id", "child_id", "is_primary", "valid_from", "valid_to"}
--        One end must be a record in the draft. The same link again replaces it.
--   {"op": "remove_link", "relationship_code", "parent_id", "child_id"}
--
-- Answers the draft as entity_instances.bundle_draft does.

CREATE OR REPLACE FUNCTION public.bundle_edit(p_batch_id UUID, p_ops JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_batch entity_instances.load_batches%ROWTYPE;
    v_op JSONB;
    v_kind TEXT;
    v_id UUID;
    v_row UUID;
    v_action TEXT;
    v_existing_action TEXT;
    v_from DATE;
    v_parent UUID;
    v_child UUID;
    v_rel TEXT;
BEGIN
    SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT entity_instances.bundle_usable(v_batch) THEN
        RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'STAGED' THEN
        RAISE EXCEPTION 'This draft is % and can no longer be changed', lower(v_batch.status) USING ERRCODE = '55000';
    END IF;
    IF jsonb_typeof(p_ops) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'bundle_edit takes an array of changes' USING ERRCODE = '22023';
    END IF;

    FOR v_op IN SELECT e.value FROM jsonb_array_elements(p_ops) e LOOP
        v_kind := v_op->>'op';

        IF v_kind = 'title' THEN
            UPDATE entity_instances.load_batches
               SET file_name = COALESCE(NULLIF(btrim(v_op->>'title'), ''), file_name),
                   as_of_date = COALESCE((v_op->>'as_of_date')::DATE, as_of_date)
             WHERE id = p_batch_id
            RETURNING * INTO v_batch;

        ELSIF v_kind = 'put_record' THEN
            v_id := (v_op->>'id')::UUID;
            v_action := upper(COALESCE(v_op->>'action', ''));
            IF v_id IS NULL OR v_action NOT IN ('CREATE', 'MATCH') THEN
                RAISE EXCEPTION 'A record in a draft needs an id and CREATE or MATCH' USING ERRCODE = '22023';
            END IF;
            IF NULLIF(btrim(COALESCE(v_op->>'domain_code', '')), '') IS NULL
               OR NULLIF(btrim(COALESCE(v_op->>'entity_code', '')), '') IS NULL
               OR NULLIF(btrim(COALESCE(v_op->>'entity_name', '')), '') IS NULL THEN
                RAISE EXCEPTION 'A record in a draft needs an entity type, a code and a name' USING ERRCODE = '22023';
            END IF;
            SELECT r.id, r.action INTO v_row, v_existing_action
            FROM entity_instances.load_batch_records r
            WHERE r.batch_id = p_batch_id AND (r.provisional_entity_id = v_id OR r.entity_id = v_id);
            IF v_row IS NOT NULL AND v_existing_action <> v_action THEN
                RAISE EXCEPTION 'That record is already in the draft as %', lower(v_existing_action) USING ERRCODE = '22023';
            END IF;
            IF v_row IS NULL THEN
                INSERT INTO entity_instances.load_batch_records
                    (batch_id, domain_code, file_code, entity_name, action, entity_id, provisional_entity_id, template_id)
                VALUES (
                    p_batch_id, upper(btrim(v_op->>'domain_code')), btrim(v_op->>'entity_code'), btrim(v_op->>'entity_name'), v_action,
                    CASE WHEN v_action = 'MATCH' THEN v_id END,
                    CASE WHEN v_action = 'CREATE' THEN v_id END,
                    (v_op->>'template_id')::UUID
                );
            ELSE
                UPDATE entity_instances.load_batch_records
                   SET domain_code = upper(btrim(v_op->>'domain_code')),
                       file_code = btrim(v_op->>'entity_code'),
                       entity_name = btrim(v_op->>'entity_name'),
                       template_id = COALESCE((v_op->>'template_id')::UUID, template_id)
                 WHERE id = v_row;
            END IF;

        ELSIF v_kind = 'remove_record' THEN
            v_id := (v_op->>'id')::UUID;
            DELETE FROM entity_instances.load_batch_links
             WHERE batch_id = p_batch_id AND v_id IN (parent_entity_id, child_entity_id);
            DELETE FROM entity_instances.load_batch_records
             WHERE batch_id = p_batch_id AND (provisional_entity_id = v_id OR entity_id = v_id);

        ELSIF v_kind = 'put_value' THEN
            v_id := (v_op->>'record_id')::UUID;
            SELECT r.id, r.action INTO v_row, v_existing_action
            FROM entity_instances.load_batch_records r
            WHERE r.batch_id = p_batch_id AND (r.provisional_entity_id = v_id OR r.entity_id = v_id);
            IF v_row IS NULL THEN
                RAISE EXCEPTION 'Add the record to the draft before setting its values' USING ERRCODE = '22023';
            END IF;
            IF (v_op->>'attribute_id') IS NULL OR NULLIF(btrim(COALESCE(v_op->>'attribute_code', '')), '') IS NULL THEN
                RAISE EXCEPTION 'A value in a draft needs its attribute' USING ERRCODE = '22023';
            END IF;
            v_from := COALESCE((v_op->>'valid_from')::DATE, v_batch.as_of_date);
            DELETE FROM entity_instances.load_batch_values
             WHERE batch_id = p_batch_id AND record_id = v_row AND attribute_id = (v_op->>'attribute_id')::UUID;
            INSERT INTO entity_instances.load_batch_values
                (batch_id, record_id, attribute_id, attribute_code, source_id, valid_from, valid_to, action,
                 proposed_value, value_columns, seen_source_id, seen_valid_from, current_value)
            VALUES (
                p_batch_id, v_row, (v_op->>'attribute_id')::UUID, btrim(v_op->>'attribute_code'), (v_op->>'source_id')::UUID,
                v_from, (v_op->>'valid_to')::DATE,
                CASE
                    WHEN v_existing_action = 'CREATE' THEN 'INSERT'
                    WHEN (v_op->>'seen_source_id') IS NULL AND (v_op->>'seen_text') IS NULL THEN 'INSERT'
                    ELSE 'UPDATE'
                END,
                v_op->>'text',
                CASE WHEN jsonb_typeof(v_op->'columns') = 'object' THEN v_op->'columns' END,
                (v_op->>'seen_source_id')::UUID, (v_op->>'seen_valid_from')::DATE, v_op->>'seen_text'
            );

        ELSIF v_kind = 'remove_value' THEN
            v_id := (v_op->>'record_id')::UUID;
            DELETE FROM entity_instances.load_batch_values v
             USING entity_instances.load_batch_records r
             WHERE v.batch_id = p_batch_id AND r.id = v.record_id
               AND (r.provisional_entity_id = v_id OR r.entity_id = v_id)
               AND v.attribute_id = (v_op->>'attribute_id')::UUID;

        ELSIF v_kind = 'put_link' THEN
            v_rel := upper(NULLIF(btrim(COALESCE(v_op->>'relationship_code', '')), ''));
            v_parent := (v_op->>'parent_id')::UUID;
            v_child := (v_op->>'child_id')::UUID;
            IF v_rel IS NULL OR v_parent IS NULL OR v_child IS NULL OR v_parent = v_child THEN
                RAISE EXCEPTION 'A link needs a relationship and two different records' USING ERRCODE = '22023';
            END IF;
            -- The record the link belongs to in the draft: a new record before a live one.
            SELECT r.id INTO v_row
            FROM entity_instances.load_batch_records r
            WHERE r.batch_id = p_batch_id
              AND (r.provisional_entity_id IN (v_parent, v_child) OR r.entity_id IN (v_parent, v_child))
            ORDER BY (r.action = 'CREATE') DESC
            LIMIT 1;
            IF v_row IS NULL THEN
                RAISE EXCEPTION 'Add one of the linked records to the draft first' USING ERRCODE = '22023';
            END IF;
            DELETE FROM entity_instances.load_batch_links
             WHERE batch_id = p_batch_id AND relationship_code = v_rel AND parent_entity_id = v_parent AND child_entity_id = v_child;
            INSERT INTO entity_instances.load_batch_links
                (batch_id, record_id, relationship_code, parent_entity_id, child_entity_id, is_primary, valid_from, valid_to)
            VALUES (
                p_batch_id, v_row, v_rel, v_parent, v_child, COALESCE((v_op->>'is_primary')::BOOLEAN, FALSE),
                COALESCE((v_op->>'valid_from')::DATE, v_batch.as_of_date), COALESCE((v_op->>'valid_to')::DATE, '9999-12-31')
            );

        ELSIF v_kind = 'remove_link' THEN
            DELETE FROM entity_instances.load_batch_links
             WHERE batch_id = p_batch_id
               AND relationship_code = upper(btrim(v_op->>'relationship_code'))
               AND parent_entity_id = (v_op->>'parent_id')::UUID
               AND child_entity_id = (v_op->>'child_id')::UUID;

        ELSE
            RAISE EXCEPTION 'Unknown draft change "%"', v_kind USING ERRCODE = '22023';
        END IF;
    END LOOP;

    RETURN entity_instances.bundle_draft(p_batch_id);
END;
$$;
COMMENT ON FUNCTION public.bundle_edit(UUID, JSONB) IS
    'Applies a list of changes to a staged bundle draft, all or none, for whoever may use it, and answers the draft. See the migration for the changes it takes.';
REVOKE ALL ON FUNCTION public.bundle_edit(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_edit(UUID, JSONB) TO authenticated;

-- ---------------------------------------------------------------------------
-- Discard and list
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bundle_discard(p_batch_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
DECLARE
    v_batch entity_instances.load_batches%ROWTYPE;
BEGIN
    SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR NOT entity_instances.bundle_usable(v_batch) THEN
        RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_batch.status <> 'STAGED' THEN
        RAISE EXCEPTION 'This draft is % and cannot be discarded', lower(v_batch.status) USING ERRCODE = '55000';
    END IF;
    UPDATE entity_instances.load_batches SET status = 'DISCARDED' WHERE id = p_batch_id;
    UPDATE entity_instances.provisional_scopes
       SET status = 'DISCARDED', resolved_by = auth.uid(), resolved_at = NOW()
     WHERE id = v_batch.scope_id AND status = 'OPEN';
END;
$$;
COMMENT ON FUNCTION public.bundle_discard(UUID) IS
    'Drops a staged bundle draft. Nothing of it was live.';
REVOKE ALL ON FUNCTION public.bundle_discard(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_discard(UUID) TO authenticated;

-- The caller's own drafts in the clients they work in, newest first: open ones,
-- or every status when p_all.
CREATE OR REPLACE FUNCTION public.bundle_list(p_all BOOLEAN DEFAULT FALSE)
RETURNS JSONB
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = entity_instances, tenancy, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', b.id,
               'client_id', b.client_id,
               'title', b.file_name,
               'as_of_date', b.as_of_date,
               'status', b.status,
               'staged_at', b.staged_at,
               'promoted_at', b.promoted_at,
               'records', (SELECT count(*) FROM entity_instances.load_batch_records r WHERE r.batch_id = b.id),
               'new_records', (SELECT count(*) FROM entity_instances.load_batch_records r WHERE r.batch_id = b.id AND r.action = 'CREATE'),
               'values', (SELECT count(*) FROM entity_instances.load_batch_values v WHERE v.batch_id = b.id)
           ) ORDER BY b.staged_at DESC), '[]'::jsonb)
    FROM entity_instances.load_batches b
    WHERE b.origin = 'BUNDLE'
      AND b.staged_by = auth.uid()
      AND b.client_id IN (SELECT tenancy.current_client_ids())
      AND (p_all OR b.status = 'STAGED');
$$;
COMMENT ON FUNCTION public.bundle_list(BOOLEAN) IS
    'The caller''s own bundle drafts in the clients they work in, newest first.';
REVOKE ALL ON FUNCTION public.bundle_list(BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bundle_list(BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';
