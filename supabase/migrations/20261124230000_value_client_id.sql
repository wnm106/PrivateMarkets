-- A value row carries its client, and who may read it is decided per client.
--
-- The read policy on golden_master.entity_attribute_values was
--   entity_id IN (SELECT tenancy.readable_entity_ids())
-- which builds, on every query, the list of every record the caller's client
-- can read: one pass over all of the client's records while no client uses
-- record grants, and has_entity_access on every record of every client as soon
-- as one does. A query for one record's values paid for the whole client, and
-- one client's growth slowed every client's reads.
--
-- The rule is unchanged; it is decided per client and the per-record check
-- runs only where a client uses grants (tenancy.has_entity_access is the rule):
--   the record's client is one of the caller's (tenancy.current_client_ids), and
--   the client is open to the caller (tenancy.entity_open_client_ids: support
--   mode, entity_access.manage, or entity.read in a client with no grants), or
--   the client uses grants and has_entity_access says yes for the record.
-- The fast path the old reader took while no client had grants left out
-- entity_access.manage; has_entity_access, and this, let it read, as its
-- comment says it should.
--
-- client_id is filled from the record by entity_instances.enforce_attribute_value_client,
-- the trigger that already checks a value's attribute against its record's
-- client, on every insert and update; a record moved to another client moves its
-- values with it. Rows written before this have none yet: they are filled in
-- chunks, and until then they are read by the old rule. A later migration
-- (20261124240000_value_client_id_required.sql) fills what is left, makes the
-- column required and drops that fallback.

ALTER TABLE golden_master.entity_attribute_values
    ADD COLUMN IF NOT EXISTS client_id UUID REFERENCES tenancy.clients(id);

COMMENT ON COLUMN golden_master.entity_attribute_values.client_id IS
    'The client of the record this value belongs to, kept by entity_instances.enforce_attribute_value_client. Read access is decided by it.';

CREATE OR REPLACE FUNCTION entity_instances.enforce_attribute_value_client()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
DECLARE
    v_entity_client UUID;
    v_attribute_client UUID;
BEGIN
    SELECT client_id INTO v_entity_client FROM entity_instances.master_entities WHERE id = NEW.entity_id;
    SELECT client_id INTO v_attribute_client FROM metadata_register.attribute_register WHERE id = NEW.attribute_id;
    IF v_attribute_client IS NOT NULL AND v_attribute_client IS DISTINCT FROM v_entity_client THEN
        RAISE EXCEPTION 'Attribute belongs to a different client' USING ERRCODE = '42501';
    END IF;
    -- The value is its record's client's, whatever the writer said.
    NEW.client_id := v_entity_client;
    RETURN NEW;
END;
$function$;

-- A record moved to another client takes its values with it.
CREATE OR REPLACE FUNCTION entity_instances.move_values_with_record()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'entity_instances', 'golden_master', 'pg_temp'
AS $function$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
        UPDATE golden_master.entity_attribute_values SET client_id = NEW.client_id WHERE entity_id = NEW.id;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS master_entities_move_values ON entity_instances.master_entities;
CREATE TRIGGER master_entities_move_values
    AFTER UPDATE OF client_id ON entity_instances.master_entities
    FOR EACH ROW EXECUTE FUNCTION entity_instances.move_values_with_record();

-- The caller's clients whose records it may read without a per-record check.
CREATE OR REPLACE FUNCTION tenancy.entity_open_client_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'tenancy', 'pg_temp'
AS $function$
    SELECT c
    FROM tenancy.current_client_ids() c
    WHERE (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() = c)
       OR tenancy.has_permission(c, 'entity_access.manage')
       OR (tenancy.has_permission(c, 'entity.read')
           AND NOT EXISTS (SELECT 1 FROM tenancy.entity_grants g WHERE g.client_id = c));
$function$;

COMMENT ON FUNCTION tenancy.entity_open_client_ids() IS
    'The caller''s clients whose records it may read without asking has_entity_access record by record: support mode, entity_access.manage, or entity.read in a client that uses no record grants.';

-- The caller's clients where some records are open only by grant: has_entity_access decides each.
CREATE OR REPLACE FUNCTION tenancy.entity_grant_client_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'tenancy', 'pg_temp'
AS $function$
    SELECT c
    FROM tenancy.current_client_ids() c
    WHERE EXISTS (SELECT 1 FROM tenancy.entity_grants g WHERE g.client_id = c);
$function$;

COMMENT ON FUNCTION tenancy.entity_grant_client_ids() IS
    'The caller''s clients that use record grants, where tenancy.has_entity_access decides each record.';

REVOKE ALL ON FUNCTION tenancy.entity_open_client_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION tenancy.entity_grant_client_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tenancy.entity_open_client_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenancy.entity_grant_client_ids() TO authenticated, service_role;

DROP POLICY IF EXISTS "Golden master readable per entity access" ON golden_master.entity_attribute_values;
CREATE POLICY "Golden master readable per entity access" ON golden_master.entity_attribute_values
    FOR SELECT TO authenticated
    USING (
        (
            client_id IN (SELECT tenancy.current_client_ids())
            AND (
                client_id IN (SELECT tenancy.entity_open_client_ids())
                OR (client_id IN (SELECT tenancy.entity_grant_client_ids()) AND tenancy.has_entity_access(entity_id, 'READ'))
            )
        )
        -- Until every row has its client (20261124240000), a row without one is read by the old rule.
        OR (client_id IS NULL AND entity_id IN (SELECT tenancy.readable_entity_ids()))
    );
