-- A book's client is read through the shared reader entity_instances.record_client_id,
-- not from master_entities directly (docs/PROVISIONAL_RECORDS.md, scripts/guard/direct-reads.txt).
-- Same query, so every caller of accounting.client_of returns what it did.
CREATE OR REPLACE FUNCTION accounting.client_of(p_entity_id UUID)
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = accounting, entity_instances, pg_temp
AS $$
    SELECT entity_instances.record_client_id(p_entity_id);
$$;

REVOKE ALL ON FUNCTION accounting.client_of(UUID) FROM PUBLIC, anon, authenticated;
