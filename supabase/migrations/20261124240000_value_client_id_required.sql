-- Every value row has its client: the column is required and the read policy
-- no longer falls back to the old rule (20261124230000_value_client_id.sql).
--
-- guard: data-migration Fills client_id on value rows written before 20261124230000 from their record; a large database is filled in chunks first, so this finds little or nothing.

-- Only client_id changes. No input of the golden source preference moves, so the
-- preference triggers stand aside, as they do for resolve_current_preference.
SELECT set_config('golden_master.resolving', '1', true);

UPDATE golden_master.entity_attribute_values v
SET client_id = m.client_id
FROM entity_instances.master_entities m
WHERE m.id = v.entity_id
  AND v.client_id IS NULL;

SELECT set_config('golden_master.resolving', '', true);

ALTER TABLE golden_master.entity_attribute_values
    ALTER COLUMN client_id SET NOT NULL;

DROP POLICY IF EXISTS "Golden master readable per entity access" ON golden_master.entity_attribute_values;
CREATE POLICY "Golden master readable per entity access" ON golden_master.entity_attribute_values
    FOR SELECT TO authenticated
    USING (
        client_id IN (SELECT tenancy.current_client_ids())
        AND (
            client_id IN (SELECT tenancy.entity_open_client_ids())
            OR (client_id IN (SELECT tenancy.entity_grant_client_ids()) AND tenancy.has_entity_access(entity_id, 'READ'))
        )
    );
