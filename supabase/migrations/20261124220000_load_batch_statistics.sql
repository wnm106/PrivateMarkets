-- Statistics on staged rows are refreshed as soon as a large batch is staged.
--
-- Measured on the hosted database: a 30,000-row first load staged 226,332
-- values and 34,300 records, and the data quality check ran on them at once.
-- Autovacuum analyzed the tables four minutes later. Until then the planner
-- did not know the rows were there, chose plans for an empty batch, and every
-- call to load_batch_quality ran past the API's 8 second limit (11 to 15 s
-- before the cancel took). The same call took 0.5 to 1.1 s once the tables
-- were analyzed.
--
-- The loader runs as the service role, which may not ANALYZE these tables, so
-- this function does it for the two staging tables and nothing else. The
-- loader calls it after staging a large batch.

CREATE OR REPLACE FUNCTION entity_instances.refresh_load_batch_statistics(p_table TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = entity_instances, pg_catalog
-- A small sample of the columns the checks filter on: the planner mostly needs the new row
-- counts, which ANALYZE sets whatever the sample. A full ANALYZE of load_batch_values took 20 s,
-- past the API's limit; one table per call keeps each call short.
SET default_statistics_target = 1
AS $$
BEGIN
    CASE p_table
        WHEN 'load_batch_records' THEN ANALYZE entity_instances.load_batch_records (batch_id, id, entity_id, action);
        WHEN 'load_batch_values' THEN ANALYZE entity_instances.load_batch_values (batch_id, record_id, action, valid_from);
        ELSE RAISE EXCEPTION 'Only the staging tables are refreshed here, not %', p_table USING ERRCODE = '22023';
    END CASE;
END;
$$;

COMMENT ON FUNCTION entity_instances.refresh_load_batch_statistics(TEXT) IS
    'Refreshes planner statistics on one staging table (load_batch_records or load_batch_values), so the checks of a batch just staged are planned for the rows it holds.';

REVOKE ALL ON FUNCTION entity_instances.refresh_load_batch_statistics(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION entity_instances.refresh_load_batch_statistics(TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
