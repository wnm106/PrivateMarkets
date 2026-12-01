-- Who may read a record is decided per client, as for its values.
--
-- The read policy on entity_instances.master_entities began with
--   id IN (SELECT tenancy.readable_entity_ids())
-- which lists every record the caller's clients can read, on every query.
-- public.entity_master reads master_entities three times per row (the record,
-- its parents, its children), so a read of a few records listed the whole
-- client three times: about 350 ms a call on the hosted database, and the deal
-- page makes dozens of them while an allocation is edited and saved.
--
-- 20261124230000_value_client_id.sql decided value reads per client with the
-- same rule (tenancy.has_entity_access): the record's client is one of the
-- caller's, and the client is open to the caller (support mode,
-- entity_access.manage, or entity.read in a client with no record grants), or
-- the client uses grants and has_entity_access says yes for the record. That
-- replaces the list here. The second branch is kept as it was: an INSERT ...
-- RETURNING checks this policy before readable_entity_ids could list the new
-- record (20261105200000_entity_insert_returning.sql).

DROP POLICY IF EXISTS "Master entities readable per tenant/ACL" ON entity_instances.master_entities;
CREATE POLICY "Master entities readable per tenant/ACL" ON entity_instances.master_entities
  FOR SELECT TO authenticated
  USING (
    (
      client_id IN (SELECT tenancy.current_client_ids())
      AND (
        client_id IN (SELECT tenancy.entity_open_client_ids())
        OR (client_id IN (SELECT tenancy.entity_grant_client_ids()) AND tenancy.has_entity_access(id, 'READ'))
      )
    )
    OR (
      client_id IN (
        SELECT c FROM tenancy.current_client_ids() c
        WHERE tenancy.has_permission(c, 'entity.read')
           OR (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c)
      )
      AND NOT tenancy.is_entity_restricted(id)
    )
  );
