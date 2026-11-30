-- ============================================================================
-- Hard-delete the dummy records from the main client (BILL_MCMahON)
--
-- Removes records that carry no data story:
--   * the bench set (from the former bench_compliance.sql and bench_fund4_lp_story.sql seeds)
--     (BENCH-* funds, issuers, securities, positions, the Bench Fund 4 NAV
--     statement, and the BENCH_ compliance rules)
--   * a second copy of the bench names ("Bench Issuer N", "Bench Security N")
--   * hand-made test records (Acme Corp, Beta LLC, Gamma Inc, Delta Co,
--     Test Borrower Corp and its notes, TestSec1, FUND 1, FUND2, Fund I,
--     Fund II and their NAV statements, the ZZ-* browser-test issuers)
--   * the BlueRiver Energy first-demo issuer and its notes
--
-- Each run deletes at most :batch records, so a run stays under the hosted
-- query API's two-minute limit. Run it again until it reports 0 remaining:
--   npx supabase db query --linked -f supabase/seed/cleanup_dummy_records.sql
-- ============================================================================

CREATE TEMP TABLE cleanup_cfg AS SELECT 3000 AS batch;

CREATE TEMP TABLE dummy AS
SELECT me.id
FROM entity_instances.master_entities me
JOIN tenancy.clients cl ON cl.id = me.client_id AND cl.client_code = 'BILL_MCMahON'
WHERE me.entity_code LIKE 'BENCH-%'
   OR me.entity_code LIKE 'ZZ-STAGE-%'
   OR me.entity_code LIKE 'ZZ-GUIDED-%'
   OR (me.domain_code IN ('ISSUER', 'SECURITY') AND me.entity_name ~ '^Bench (Issuer|Security) [0-9]+$')
   OR (me.domain_code = 'ISSUER' AND me.entity_name IN ('Acme Corp', 'Beta LLC', 'Gamma Inc', 'Delta Co', 'Test Borrower Corp', 'BlueRiver Energy LLC'))
   OR (me.domain_code = 'SECURITY' AND me.entity_name IN ('TestSec1', 'Test Borrower Senior Notes 2030', 'BlueRiver Energy 7% Senior Notes 2031'))
   OR (me.domain_code = 'FUND' AND me.entity_name IN ('FUND 1', 'FUND2', 'Fund I', 'Fund II'))
   OR (me.domain_code = 'NAV_STATEMENT' AND me.entity_code IN ('FUND-001-STMT', 'FUND2-STMT'));
CREATE INDEX ON dummy (id);
ANALYZE dummy;

CREATE TEMP TABLE batch AS SELECT id FROM dummy ORDER BY id LIMIT (SELECT batch FROM cleanup_cfg);
CREATE INDEX ON batch (id);
ANALYZE batch;

-- Rows that reference a record without ON DELETE CASCADE.
DELETE FROM compliance.rule_evaluation_results WHERE anchor_entity_id IN (SELECT id FROM batch);
DELETE FROM data_quality.dq_exceptions          WHERE entity_id IN (SELECT id FROM batch);
DELETE FROM data_quality.reconciliation_lines   WHERE line_entity_id IN (SELECT id FROM batch);
DELETE FROM data_quality.reconciliation_lines   WHERE run_id IN (SELECT id FROM data_quality.reconciliation_runs WHERE anchor_entity_id IN (SELECT id FROM batch));
DELETE FROM data_quality.reconciliation_runs    WHERE anchor_entity_id IN (SELECT id FROM batch);
DELETE FROM entity_instances.intersection_members WHERE entity_id IN (SELECT id FROM batch);
DELETE FROM entity_instances.entity_merges      WHERE retired_entity_id IN (SELECT id FROM batch) OR survivor_entity_id IN (SELECT id FROM batch);
DELETE FROM entity_instances.load_batch_records WHERE entity_id IN (SELECT id FROM batch);

-- Values and links, then the records. Deleting a link queues a recalculation
-- of both ends, so the queue is cleared after the links are gone.
DELETE FROM golden_master.entity_attribute_values   WHERE entity_id IN (SELECT id FROM batch);
DELETE FROM entity_instances.source_attribute_values WHERE entity_id IN (SELECT id FROM batch);
DELETE FROM entity_instances.entity_relationships
 WHERE parent_entity_id IN (SELECT id FROM batch) OR child_entity_id IN (SELECT id FROM batch);
DELETE FROM golden_master.calc_invalidations
 WHERE entity_id IN (SELECT id FROM dummy) OR cause_entity_id IN (SELECT id FROM dummy);
DELETE FROM entity_instances.master_entities WHERE id IN (SELECT id FROM batch);

-- The BENCH_ rules, once their records are gone.
DELETE FROM compliance.rule_evaluation_results WHERE rule_id IN (SELECT id FROM compliance.rules WHERE rule_code LIKE 'BENCH\_%' ESCAPE '\')
   AND NOT EXISTS (SELECT 1 FROM dummy d WHERE d.id NOT IN (SELECT id FROM batch));
DELETE FROM compliance.rule_evaluation_runs WHERE rule_id IN (SELECT id FROM compliance.rules WHERE rule_code LIKE 'BENCH\_%' ESCAPE '\')
   AND NOT EXISTS (SELECT 1 FROM dummy d WHERE d.id NOT IN (SELECT id FROM batch));
DELETE FROM compliance.rule_versions WHERE rule_id IN (SELECT id FROM compliance.rules WHERE rule_code LIKE 'BENCH\_%' ESCAPE '\')
   AND NOT EXISTS (SELECT 1 FROM dummy d WHERE d.id NOT IN (SELECT id FROM batch));
DELETE FROM compliance.rules WHERE rule_code LIKE 'BENCH\_%' ESCAPE '\'
   AND NOT EXISTS (SELECT 1 FROM dummy d WHERE d.id NOT IN (SELECT id FROM batch));

SELECT (SELECT count(*) FROM batch) AS deleted_this_run,
       (SELECT count(*) FROM dummy) - (SELECT count(*) FROM batch) AS remaining,
       (SELECT count(*) FROM compliance.rules WHERE rule_code LIKE 'BENCH\_%' ESCAPE '\') AS bench_rules_left;
