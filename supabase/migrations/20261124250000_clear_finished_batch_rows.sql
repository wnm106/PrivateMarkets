-- The staged rows of a finished batch are cleared; its counts are kept on it.
--
-- Staging keeps a row for each record and value a file would write
-- (load_batch_records, load_batch_values), so they can be checked and
-- corrected before they are live. Nothing removed them afterwards: on the
-- hosted database they reached a million values, most from batches long
-- promoted or discarded. Every batch made the tables, their indexes and the
-- planner's work on them larger, for every client.
--
-- Once a batch is promoted, discarded or reverted, its staged rows are not
-- read again: revert reads load_batch_journal, which stays, and the live rows
-- are the record of what was written. The loader keeps the batch's counts in
-- load_batches.staged_summary, so the batch still says what it staged, then
-- clears its rows in chunks with entity_instances.clear_load_batch_rows.
-- A batch still staged, being promoted, failed (its rows say why), or held by
-- a provisional scope (a run's assumptions read them) is never cleared.

ALTER TABLE entity_instances.load_batches
    ADD COLUMN IF NOT EXISTS staged_summary JSONB;

COMMENT ON COLUMN entity_instances.load_batches.staged_summary IS
    'What the batch staged ({records: {created, matched}, values: {added, changed, unchanged, edited}}), kept when its staged rows are cleared.';

CREATE OR REPLACE FUNCTION entity_instances.clear_load_batch_rows(p_batch_id UUID, p_limit INTEGER DEFAULT 5000)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = entity_instances, pg_catalog
AS $$
DECLARE
    v_batch entity_instances.load_batches%ROWTYPE;
    v_cleared INTEGER;
BEGIN
    SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;
    IF v_batch.status NOT IN ('PROMOTED', 'DISCARDED', 'REVERTED') THEN
        RAISE EXCEPTION 'A % batch keeps its staged rows', lower(v_batch.status) USING ERRCODE = '22023';
    END IF;
    IF v_batch.scope_id IS NOT NULL THEN
        RAISE EXCEPTION 'A batch held by a provisional scope keeps its staged rows' USING ERRCODE = '22023';
    END IF;

    -- Values first, a chunk at a time, then the records they hang from.
    DELETE FROM entity_instances.load_batch_values
    WHERE id IN (SELECT id FROM entity_instances.load_batch_values WHERE batch_id = p_batch_id LIMIT p_limit);
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
    IF v_cleared > 0 THEN
        RETURN v_cleared;
    END IF;
    DELETE FROM entity_instances.load_batch_records
    WHERE id IN (SELECT id FROM entity_instances.load_batch_records WHERE batch_id = p_batch_id LIMIT p_limit);
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
    RETURN v_cleared;
END;
$$;

COMMENT ON FUNCTION entity_instances.clear_load_batch_rows(UUID, INTEGER) IS
    'Deletes up to p_limit staged rows of a promoted, discarded or reverted batch (values, then records) and says how many. Call until it says 0.';

REVOKE ALL ON FUNCTION entity_instances.clear_load_batch_rows(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION entity_instances.clear_load_batch_rows(UUID, INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';
