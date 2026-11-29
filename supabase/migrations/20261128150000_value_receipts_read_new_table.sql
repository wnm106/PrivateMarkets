-- The value receipts read policy reads the partitioned value table.
--
-- Why: value_receipts_read checks that a receipt's value row is visible to the
-- caller. A policy holds its tables by identity, not by name, so when
-- 20261128110000 renamed the old value table to
-- golden_master.entity_attribute_values_unpartitioned and revoked signed-in
-- access to it, the policy went on reading the old table. Every signed-in read of
-- public.entity_attribute_values calls golden_master.received_at, which reads
-- value_receipts, so it failed with "permission denied for table
-- entity_attribute_values_unpartitioned". Right-click on a surface value
-- (fieldLineage) showed that as a GraphQL error.
--
-- Now the policy is made again, so it names the partitioned table. The partitioned
-- table's own read policy still decides which value rows, and so which receipts,
-- the caller sees.

DROP POLICY IF EXISTS value_receipts_read ON golden_master.value_receipts;
-- A receipt is visible where its value row is.
CREATE POLICY value_receipts_read ON golden_master.value_receipts FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM golden_master.entity_attribute_values v WHERE v.id = value_receipts.value_id));
