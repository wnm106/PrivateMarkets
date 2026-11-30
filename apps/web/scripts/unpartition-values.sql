-- Swap back from the partitioned value table (20261128110000) to the unpartitioned
-- one it replaced, golden_master.entity_attribute_values_unpartitioned.
--
-- Only for a rollback, and only while the old table still exists. Every value
-- written since partitioning is copied back, so nothing is lost. Values stay
-- readable throughout; writes wait for the few seconds it takes.
--
--   node <runner> apps/web/scripts/unpartition-values.sql   (or the SQL editor)
--
-- Afterwards add a migration that records the rollback; this script does not.
BEGIN;
DO $swap$
DECLARE
    v_new CONSTANT regclass := 'golden_master.entity_attribute_values'::regclass;
    v_old regclass := to_regclass('golden_master.entity_attribute_values_unpartitioned');
    r RECORD;
    v_reassert TEXT;
BEGIN
    IF v_old IS NULL THEN
        RAISE EXCEPTION 'golden_master.entity_attribute_values_unpartitioned is gone; there is nothing to swap back to';
    END IF;
    IF (SELECT relkind FROM pg_class WHERE oid = v_new) <> 'p' THEN
        RAISE EXCEPTION 'golden_master.entity_attribute_values is not partitioned';
    END IF;

    LOCK TABLE golden_master.entity_attribute_values IN SHARE ROW EXCLUSIVE MODE;
    PERFORM set_config('search_path', 'pg_catalog', true);

    CREATE TEMP TABLE swap_views ON COMMIT DROP AS
    SELECT DISTINCT c.oid::regclass::text AS name,
           rtrim(pg_get_viewdef(c.oid), E'; \n') AS def,
           array_to_string(c.reloptions, ', ') AS options
    FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class c ON c.oid = rw.ev_class
    WHERE d.refobjid = v_new AND c.oid <> v_new AND c.relkind = 'v';
    CREATE TEMP TABLE swap_grants ON COMMIT DROP AS
    SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS grantee, a.privilege_type
    FROM pg_class c, aclexplode(c.relacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
    WHERE c.oid = v_new AND a.grantee <> c.relowner;
    CREATE TEMP TABLE swap_reassert_grants ON COMMIT DROP AS
    SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS grantee
    FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
    WHERE p.oid = to_regprocedure('golden_master.reassert_value(golden_master.entity_attribute_values)')
      AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE';
    v_reassert := pg_get_functiondef(to_regprocedure('golden_master.reassert_value(golden_master.entity_attribute_values)'));

    -- The rows as they are now, back into the old table (its triggers are off).
    -- Its CHECK constraints come off for the copy and go back from their
    -- definitions, so one that is NOT VALID (old rows break it) stays NOT VALID.
    CREATE TEMP TABLE swap_checks ON COMMIT DROP AS
    SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = v_old AND contype = 'c';
    FOR r IN SELECT * FROM swap_checks LOOP
        EXECUTE format('ALTER TABLE golden_master.entity_attribute_values_unpartitioned DROP CONSTRAINT %I', r.conname);
    END LOOP;
    TRUNCATE golden_master.entity_attribute_values_unpartitioned;
    INSERT INTO golden_master.entity_attribute_values_unpartitioned SELECT * FROM golden_master.entity_attribute_values;
    FOR r IN SELECT * FROM swap_checks LOOP
        EXECUTE format('ALTER TABLE golden_master.entity_attribute_values_unpartitioned ADD CONSTRAINT %I %s', r.conname, r.def);
    END LOOP;

    -- Names back.
    ALTER TABLE golden_master.entity_attribute_values RENAME TO entity_attribute_values_partitioned;
    ALTER INDEX golden_master.entity_attribute_values_pkey RENAME TO entity_attribute_values_partitioned_pkey;
    FOR r IN SELECT ci.relname AS name FROM pg_index i JOIN pg_class ci ON ci.oid = i.indexrelid
             WHERE i.indrelid = 'golden_master.entity_attribute_values_partitioned'::regclass AND NOT i.indisprimary LOOP
        EXECUTE format('ALTER INDEX golden_master.%I RENAME TO %I', r.name, 'part_' || left(r.name, 50));
    END LOOP;
    ALTER TABLE golden_master.entity_attribute_values_unpartitioned RENAME TO entity_attribute_values;
    FOR r IN SELECT ci.relname AS name FROM pg_index i JOIN pg_class ci ON ci.oid = i.indexrelid
             WHERE i.indrelid = v_old AND ci.relname LIKE '%\_unpart' LOOP
        EXECUTE format('ALTER INDEX golden_master.%I RENAME TO %I', r.name, left(r.name, length(r.name) - length('_unpart')));
    END LOOP;

    -- Views, grants, triggers and the receipts link on the old table again.
    FOR r IN SELECT * FROM swap_views LOOP
        EXECUTE format('CREATE OR REPLACE VIEW %s %s AS %s', r.name,
            CASE WHEN r.options IS NULL OR r.options = '' THEN '' ELSE 'WITH (' || r.options || ')' END, r.def);
    END LOOP;
    FOR r IN SELECT * FROM swap_grants LOOP
        EXECUTE format('GRANT %s ON golden_master.entity_attribute_values TO %s', r.privilege_type, r.grantee);
    END LOOP;
    REVOKE ALL ON golden_master.entity_attribute_values_partitioned FROM PUBLIC, anon, authenticated;
    ALTER TABLE golden_master.entity_attribute_values ENABLE TRIGGER USER;
    ALTER TABLE golden_master.entity_attribute_values_partitioned DISABLE TRIGGER USER;
    DELETE FROM golden_master.value_receipts vr WHERE NOT EXISTS (SELECT 1 FROM golden_master.entity_attribute_values v WHERE v.id = vr.value_id);
    ALTER TABLE golden_master.value_receipts
        ADD CONSTRAINT value_receipts_value_id_fkey FOREIGN KEY (value_id)
        REFERENCES golden_master.entity_attribute_values(id) ON DELETE CASCADE;
    -- A policy holds its tables by identity, so the receipts policy is made again
    -- to read the table that now has the name.
    DROP POLICY IF EXISTS value_receipts_read ON golden_master.value_receipts;
    CREATE POLICY value_receipts_read ON golden_master.value_receipts FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM golden_master.entity_attribute_values v WHERE v.id = value_receipts.value_id));

    DROP FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values_partitioned);
    EXECUTE v_reassert;
    REVOKE ALL ON FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values) FROM PUBLIC, anon, authenticated;
    FOR r IN SELECT * FROM swap_reassert_grants LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values) TO %s', r.grantee);
    END LOOP;

    DROP TRIGGER IF EXISTS trg_clients_value_partitions ON tenancy.clients;
    ANALYZE golden_master.entity_attribute_values;
END
$swap$;
NOTIFY pgrst, 'reload schema';
COMMIT;
