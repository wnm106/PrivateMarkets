-- Reading compliance.rule_evaluation_results signed in was slow: a plain
-- count(*) took 30s for 30,000 rows. Both policies called
-- tenancy.has_entity_access for every row (the FOR ALL policy applies to SELECT
-- as well), and that call looks up the entity's client and grants each time.
--
-- The read policy now asks once, per query, which entities the caller can
-- read (tenancy.readable_entity_ids, as compliance.readable_run_ids already
-- does) and tests each row against that set. Tenant admins keep read access
-- through a constant check. The write rules are unchanged but are split by
-- command so they no longer also run on SELECT.

DROP POLICY IF EXISTS "Compliance results readable per entity access" ON compliance.rule_evaluation_results;
DROP POLICY IF EXISTS "Compliance results writable by entity access or tenant admins" ON compliance.rule_evaluation_results;

CREATE POLICY "Compliance results readable per entity access"
    ON compliance.rule_evaluation_results
    FOR SELECT TO authenticated
    USING (
        (SELECT tenancy.is_tenant_admin())
        OR anchor_entity_id IN (SELECT tenancy.readable_entity_ids())
    );

CREATE POLICY "Compliance results insertable by entity access or tenant admins"
    ON compliance.rule_evaluation_results
    FOR INSERT TO authenticated
    WITH CHECK (tenancy.has_entity_access(anchor_entity_id, 'WRITE') OR tenancy.is_tenant_admin());

CREATE POLICY "Compliance results updatable by entity access or tenant admins"
    ON compliance.rule_evaluation_results
    FOR UPDATE TO authenticated
    USING (tenancy.has_entity_access(anchor_entity_id, 'WRITE') OR tenancy.is_tenant_admin())
    WITH CHECK (tenancy.has_entity_access(anchor_entity_id, 'WRITE') OR tenancy.is_tenant_admin());

CREATE POLICY "Compliance results deletable by entity access or tenant admins"
    ON compliance.rule_evaluation_results
    FOR DELETE TO authenticated
    USING (tenancy.has_entity_access(anchor_entity_id, 'WRITE') OR tenancy.is_tenant_admin());
