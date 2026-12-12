-- Records a load does not name (docs/LOAD_ABSENCE.md).
--
-- Some feeds send the whole of a population: an accounting system's position
-- file lists what is held on its As Of date and leaves a position out once it is
-- sold. For those, a record missing from the file means its amounts are now zero,
-- or its link to a facility has ended. This migration holds what the loader needs
-- to act on that, and to take it back:
--
--   * feed_maps.absence_scope: what a saved map's files are complete for (a record
--     type and the parent that partitions it, such as each fund in the file), and
--     the limits past which closures wait for a person. Kept in the map's versions.
--   * load_absence_policies: what absence means for a record type. Shared rows
--     (client_id NULL) are defaults; a client's own row for the type wins.
--   * load_batch_absences: each record a batch found missing, what it would change,
--     and whether that was applied, held, kept open by a person, or reverted.
--   * load_batches.absence: the batch's guardrail findings.
--   * Journal kind LINK_REVISE and its revert: a link ended as knowledge (through
--     entity_instances.revise_relationship) comes back when the batch is reverted.
--
-- Values are ended or zeroed through golden_master.supersede_value like any other
-- load change, effective at the file's As Of and known from the load, so As Of and
-- Known questions keep their answers.

-- ============================================================
-- 1. Scope on the saved map, kept in its versions
-- ============================================================
ALTER TABLE entity_instances.feed_maps ADD COLUMN IF NOT EXISTS absence_scope JSONB;
ALTER TABLE entity_instances.feed_map_versions ADD COLUMN IF NOT EXISTS absence_scope JSONB;
COMMENT ON COLUMN entity_instances.feed_maps.absence_scope IS
    'What this map''s files are complete for: {"domains":[{"domainCode","partitionDomain"}],"maxShare","maxCount","maxRowDrop"}. NULL: a file is complete for nothing, and absence changes nothing.';

CREATE OR REPLACE FUNCTION entity_instances.feed_map_bump_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.assignment_template IS NOT DISTINCT FROM OLD.assignment_template
           AND NEW.column_mappings IS NOT DISTINCT FROM OLD.column_mappings
           AND NEW.map_name IS NOT DISTINCT FROM OLD.map_name
           AND NEW.header_signature IS NOT DISTINCT FROM OLD.header_signature
           AND NEW.absence_scope IS NOT DISTINCT FROM OLD.absence_scope THEN
            -- Nothing the map does changed: no new version, and the last change's who and why stay.
            NEW.version := GREATEST(OLD.version, 1);
            NEW.changed_by := OLD.changed_by;
            NEW.change_reason := OLD.change_reason;
            NEW.change_token := OLD.change_token;
            RETURN NEW;
        END IF;
        IF NEW.change_token IS NOT DISTINCT FROM OLD.change_token THEN
            -- The writer named nobody: a load saved the map on its own.
            NEW.changed_by := NULL;
            NEW.change_reason := NULL;
        END IF;
        NEW.version := GREATEST(OLD.version, 1) + 1;
    ELSE
        NEW.version := 1;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION entity_instances.feed_map_write_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.version = OLD.version THEN
        RETURN NULL;
    END IF;
    INSERT INTO entity_instances.feed_map_versions (
        feed_map_id, client_id, map_code, version, map_name, header_signature,
        assignment_template, column_mappings, absence_scope, changed_by, change_reason
    ) VALUES (
        NEW.id, NEW.client_id, NEW.map_code, NEW.version, NEW.map_name, NEW.header_signature,
        NEW.assignment_template, NEW.column_mappings, NEW.absence_scope, NEW.changed_by, NEW.change_reason
    )
    ON CONFLICT (feed_map_id, version) DO NOTHING;
    RETURN NULL;
END;
$$;

-- ============================================================
-- 2. What absence means for a record type
-- ============================================================
CREATE TABLE IF NOT EXISTS entity_instances.load_absence_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain_code VARCHAR(50) NOT NULL,
    -- Set to zero at the file's As Of: amounts that are now known to be nothing.
    zero_attribute_codes TEXT[] NOT NULL DEFAULT '{}',
    -- Ended the day before the file's As Of, with no value after: figures no longer known.
    end_attribute_codes TEXT[] NOT NULL DEFAULT '{}',
    -- Links of these types end the day before the file's As Of (collateral released from a facility).
    end_link_codes TEXT[] NOT NULL DEFAULT '{}',
    -- A dated status written at the file's As Of, and set back to open when the record returns.
    status_attribute_code VARCHAR(100),
    status_closed_value TEXT,
    status_open_value TEXT,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status_attribute_code IS NULL) = (status_closed_value IS NULL))
);
COMMENT ON TABLE entity_instances.load_absence_policies IS
    'What a record missing from a complete load means for its type. client_id NULL is the shared default; a client''s own row for the type wins.';
CREATE UNIQUE INDEX IF NOT EXISTS load_absence_policies_type_key
    ON entity_instances.load_absence_policies (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), domain_code);

ALTER TABLE entity_instances.load_absence_policies ENABLE ROW LEVEL SECURITY;
-- Read and written through the service role with an explicit client filter, like feed_maps.
GRANT SELECT, INSERT, UPDATE, DELETE ON entity_instances.load_absence_policies TO service_role;

-- ============================================================
-- 3. What a batch found missing
-- ============================================================
ALTER TABLE entity_instances.load_batches ADD COLUMN IF NOT EXISTS absence JSONB;
COMMENT ON COLUMN entity_instances.load_batches.absence IS
    'Records in the load''s scope that the file did not name: counts per partition, guardrails that held the closures, warnings.';

CREATE TABLE IF NOT EXISTS entity_instances.load_batch_absences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id UUID NOT NULL REFERENCES entity_instances.load_batches(id) ON DELETE CASCADE,
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain_code VARCHAR(50) NOT NULL,
    entity_id UUID NOT NULL,
    entity_code TEXT,
    entity_name TEXT,
    partition_entity_id UUID,
    partition_code TEXT,
    -- What closing it changes: [{kind, attributeCode | relationshipCode, from, to, ...}]
    changes JSONB NOT NULL DEFAULT '[]',
    state VARCHAR(10) NOT NULL DEFAULT 'PLANNED'
        CHECK (state IN ('PLANNED', 'APPLIED', 'HELD', 'KEPT', 'REVERTED')),
    reason TEXT,
    decided_by UUID,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (batch_id, entity_id)
);
COMMENT ON TABLE entity_instances.load_batch_absences IS
    'Each record a load''s scope held that its file did not name, what closing it changes, and what became of it.';
CREATE INDEX IF NOT EXISTS idx_load_batch_absences_entity ON entity_instances.load_batch_absences (entity_id, created_at DESC);

ALTER TABLE entity_instances.load_batch_absences ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON entity_instances.load_batch_absences TO service_role;

-- ============================================================
-- 4. Links ended as knowledge, and their revert
-- ============================================================
ALTER TABLE entity_instances.load_batch_journal DROP CONSTRAINT IF EXISTS load_batch_journal_kind_check;
ALTER TABLE entity_instances.load_batch_journal ADD CONSTRAINT load_batch_journal_kind_check
    CHECK (kind IN ('VALUE_UPDATE', 'VALUE_CLOSE', 'VALUE_SUPERSEDE', 'LINK_CLOSE', 'LINK_REVISE', 'RECORD_RENAME'));

CREATE OR REPLACE FUNCTION public.load_batch_revert(p_batch_id uuid, p_client_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'entity_instances', 'golden_master', 'pg_catalog'
AS $$
DECLARE
  v_batch entity_instances.load_batches%ROWTYPE;
  -- With the zone: without it the literal is read in the session's time zone and matches no row.
  v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
  v_now TIMESTAMPTZ := clock_timestamp();
  v_entry RECORD;
  v_old golden_master.entity_attribute_values;
  v_rows INTEGER;
  v_values_retired INTEGER := 0;
  v_values_kept INTEGER := 0;
  v_restored INTEGER := 0;
  v_not_restored INTEGER := 0;
  v_links_removed INTEGER := 0;
  v_records_deactivated INTEGER := 0;
  v_records_kept INTEGER := 0;
  v_result JSONB;
BEGIN
    -- Restoring an earlier state rewrites value rows as they were, which the
    -- row guard allows only for trusted writers. The mark lasts until this
    -- call's transaction ends. (A function-level SET of a custom setting needs
    -- a superuser, which Supabase migrations do not run as.)
    PERFORM set_config('golden_master.trusted_writer', 'on', TRUE);
    -- A signed-in caller may revert only their own client's batches, needs the
    -- permission to promote loads, and is recorded as themselves.
    IF NOT tenancy.is_backend_caller() THEN
        IF NOT COALESCE(p_client_id IN (SELECT tenancy.current_client_ids()), FALSE)
           OR NOT COALESCE(tenancy.has_permission(p_client_id, 'load.promote'), FALSE) THEN
            RAISE EXCEPTION 'Batch not found';
        END IF;
        p_user_id := auth.uid();
    END IF;
  SELECT * INTO v_batch
  FROM entity_instances.load_batches
  WHERE id = p_batch_id AND client_id = p_client_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found';
  END IF;
  IF v_batch.status NOT IN ('PROMOTED', 'FAILED') THEN
    RAISE EXCEPTION 'Only a promoted batch can be reverted. This one is %.', lower(v_batch.status);
  END IF;

  -- Values a later load rewrote in place are no longer this batch's to retire.
  SELECT count(*) INTO v_values_kept
  FROM golden_master.entity_attribute_values eav
  WHERE eav.load_batch_id = p_batch_id
    AND eav.system_to = v_open
    AND EXISTS (
      SELECT 1 FROM entity_instances.load_batch_journal j
      WHERE j.target_id = eav.id AND j.batch_id <> p_batch_id AND j.kind = 'VALUE_UPDATE'
    );

  UPDATE golden_master.entity_attribute_values eav
     SET system_to = v_now
   WHERE eav.load_batch_id = p_batch_id
     AND eav.system_to = v_open
     AND NOT EXISTS (
       SELECT 1 FROM entity_instances.load_batch_journal j
       WHERE j.target_id = eav.id AND j.batch_id <> p_batch_id AND j.kind = 'VALUE_UPDATE'
     );
  GET DIAGNOSTICS v_values_retired = ROW_COUNT;

  -- Put back what was changed in place, newest change first.
  FOR v_entry IN
    SELECT * FROM entity_instances.load_batch_journal WHERE batch_id = p_batch_id ORDER BY id DESC
  LOOP
    v_rows := 0;
    IF v_entry.kind = 'VALUE_CLOSE' THEN
      UPDATE golden_master.entity_attribute_values
         SET valid_to = (v_entry.before->>'valid_to')::date
       WHERE id = v_entry.target_id
         AND system_to = v_open
         AND valid_to = (v_entry.after->>'valid_to')::date;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_entry.kind = 'VALUE_UPDATE' THEN
      UPDATE golden_master.entity_attribute_values
         SET golden_value = v_entry.before->>'golden_value',
             golden_value_numeric = (v_entry.before->>'golden_value_numeric')::numeric,
             golden_value_date = (v_entry.before->>'golden_value_date')::date
       WHERE id = v_entry.target_id
         AND system_to = v_open
         AND golden_value IS NOT DISTINCT FROM (v_entry.after->>'golden_value');
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_entry.kind = 'VALUE_SUPERSEDE' THEN
      -- The load retired the row and wrote a replacement. The replacement carries
      -- this batch's id, so it was retired above. The row it replaced comes back
      -- as current knowledge, unless it was itself written by this batch (an
      -- intermediate step, put back by an older entry) or something written
      -- since now holds that period for that source.
      UPDATE golden_master.entity_attribute_values
         SET system_to = v_now
       WHERE id = (v_entry.after->>'replacement_id')::uuid
         AND system_to = v_open;
      SELECT * INTO v_old FROM golden_master.entity_attribute_values WHERE id = v_entry.target_id;
      IF FOUND AND v_old.load_batch_id IS DISTINCT FROM p_batch_id AND NOT EXISTS (
        SELECT 1 FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = v_old.entity_id
          AND e.attribute_id = v_old.attribute_id
          AND e.source_id = v_old.source_id
          AND e.period_grain IS NOT DISTINCT FROM v_old.period_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_old.statement_basis
          AND e.system_to = v_open
          AND e.valid_from <= v_old.valid_to
          AND e.valid_to >= v_old.valid_from
      ) THEN
        PERFORM golden_master.reassert_value(v_old);
        v_rows := 1;
      ELSIF FOUND AND v_old.load_batch_id = p_batch_id THEN
        -- An intermediate row: nothing to put back, and no change left behind.
        v_rows := -1;
      END IF;
    ELSIF v_entry.kind = 'LINK_CLOSE' THEN
      UPDATE entity_instances.entity_relationships
         SET valid_to = (v_entry.before->>'valid_to')::date
       WHERE id = v_entry.target_id
         AND valid_to = (v_entry.after->>'valid_to')::date;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    ELSIF v_entry.kind = 'LINK_REVISE' THEN
      -- A link the batch ended as knowledge (entity_instances.revise_relationship): the revised
      -- copy is retired and the link as it stood is written again as current knowledge, unless
      -- something written since has ended or replaced the revised copy.
      UPDATE entity_instances.entity_relationships
         SET system_to = v_now
       WHERE id = (v_entry.after->>'id')::uuid
         AND system_to = v_open;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows > 0 THEN
        INSERT INTO entity_instances.entity_relationships
        SELECT (jsonb_populate_record(r, jsonb_build_object(
                  'id', gen_random_uuid(),
                  'system_from', v_now,
                  'system_to', v_open,
                  'metadata', COALESCE(r.metadata, '{}'::jsonb) || jsonb_build_object('restored_from', r.id, 'restored_by_batch', p_batch_id)
               ))).*
          FROM entity_instances.entity_relationships r
         WHERE r.id = v_entry.target_id;
      END IF;
    ELSIF v_entry.kind = 'RECORD_RENAME' THEN
      UPDATE entity_instances.master_entities
         SET entity_name = v_entry.before->>'entity_name', updated_at = v_now
       WHERE id = v_entry.target_id
         AND entity_name = (v_entry.after->>'entity_name');
      GET DIAGNOSTICS v_rows = ROW_COUNT;
    END IF;
    IF v_rows > 0 THEN
      v_restored := v_restored + 1;
    ELSIF v_rows = 0 THEN
      v_not_restored := v_not_restored + 1;
    END IF;
  END LOOP;

  DELETE FROM entity_instances.entity_relationships WHERE load_batch_id = p_batch_id;
  GET DIAGNOSTICS v_links_removed = ROW_COUNT;

  UPDATE entity_instances.master_entities me
     SET is_active = FALSE, updated_at = v_now
   WHERE me.load_batch_id = p_batch_id
     AND me.is_active IS TRUE
     AND NOT EXISTS (
       SELECT 1 FROM golden_master.entity_attribute_values eav
       WHERE eav.entity_id = me.id AND eav.system_to = v_open
     )
     AND NOT EXISTS (
       SELECT 1 FROM entity_instances.entity_relationships er
       WHERE (er.parent_entity_id = me.id OR er.child_entity_id = me.id) AND er.system_to = v_open
     );
  GET DIAGNOSTICS v_records_deactivated = ROW_COUNT;

  SELECT count(*) INTO v_records_kept
  FROM entity_instances.master_entities me
  WHERE me.load_batch_id = p_batch_id AND me.is_active IS TRUE;

  v_result := jsonb_build_object(
    'valuesRetired', v_values_retired,
    'valuesLeft', v_values_kept,
    'changesRestored', v_restored,
    'changesLeft', v_not_restored,
    'linksRemoved', v_links_removed,
    'recordsDeactivated', v_records_deactivated,
    'recordsLeft', v_records_kept
  );

  UPDATE entity_instances.load_batch_absences
     SET state = 'REVERTED'
   WHERE batch_id = p_batch_id AND state = 'APPLIED';

  UPDATE entity_instances.load_batches
     SET status = 'REVERTED', reverted_by = p_user_id, reverted_at = v_now, revert_result = v_result
   WHERE id = p_batch_id;

  RETURN v_result;
END;
$$;

SELECT kept.watch('entity_instances.load_absence_policies');
SELECT kept.watch('entity_instances.load_batch_absences');

NOTIFY pgrst, 'reload schema';
