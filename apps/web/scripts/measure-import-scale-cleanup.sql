-- Removes the synthetic records that scripts/measure-import-scale.ts wrote for the LOAD_TEST client.
-- Each run deletes up to 2,000 records (their values, links and aliases cascade), so it stays under
-- the query API's time limit. Run it again until it reports 0 records left; once none are left it
-- also removes the client's batches, import files and maps. Only LOAD_TEST is ever touched.
--
--   npx supabase db query --linked -f apps/web/scripts/measure-import-scale-cleanup.sql

DELETE FROM entity_instances.master_entities
WHERE id IN (
    SELECT id FROM entity_instances.master_entities
    WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST')
    LIMIT 2000
);

DELETE FROM entity_instances.load_batches
WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST')
  AND NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST'));

DELETE FROM entity_instances.import_instances
WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST')
  AND NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST'));

DELETE FROM entity_instances.feed_maps
WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST')
  AND NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST'));

SELECT count(*) AS load_test_records_left
FROM entity_instances.master_entities
WHERE client_id = (SELECT id FROM tenancy.clients WHERE client_code = 'LOAD_TEST');
