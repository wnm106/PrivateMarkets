-- A report run is stamped with its record's client through the shared reader
-- (entity_instances.record_client_id), not by reading master_entities
-- (docs/PROVISIONAL_RECORDS.md). Otherwise the definition is the one in
-- 20261130170000_report_builder.sql.

CREATE OR REPLACE FUNCTION public.report_run_stamp()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, entity_instances, pg_temp
AS $$
BEGIN
    NEW.client_id := entity_instances.record_client_id(NEW.entity_id);
    NEW.created_by := auth.uid();
    NEW.created_by_label := COALESCE(
        NULLIF(auth.jwt() -> 'user_metadata' ->> 'full_name', ''),
        NULLIF(auth.jwt() -> 'user_metadata' ->> 'name', ''),
        NULLIF(auth.jwt() ->> 'email', ''),
        'Unknown'
    );
    RETURN NEW;
END;
$$;
