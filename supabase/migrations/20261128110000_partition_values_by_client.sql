-- Golden values are stored per client.
--
-- Why: golden_master.entity_attribute_values held every client's values in one
-- heap and one set of indexes. At about 30 clients with years of history that
-- is tens of GB against about 1 GB of cache. Partitioned by client, a client's
-- reads touch only its own partition (its own, smaller indexes), one client's
-- deletes, imports and vacuum stay in its partition, and a client can be removed
-- by dropping a partition.
--
-- Layout: golden_master.entity_attribute_values is LIST (client_id), one
-- partition golden_master.eav_<client id, no dashes> per client.
-- golden_master.ensure_value_partitions(client) makes it; a trigger on
-- tenancy.clients calls it when a client is created. There is no default
-- partition: a value for a client without a partition is refused.
--
-- Current and past knowledge are not split into partitions: an as-of read can be
-- answered by a current, a closed-period or a superseded row, so a split made
-- every lookup probe three partitions (measured: +154% buffers on
-- winning_attribute_values). Revisit with a scale test once history is large.
--
-- Rows move when a record changes client (entity_instances.move_values_with_record).
-- Postgres runs a move as a delete and an insert: the BEFORE INSERT triggers fire
-- on the destination and the AFTER UPDATE triggers do not. So:
--   * zzz_mark_value_move (the last BEFORE UPDATE trigger) sees the move coming,
--     marks the row in golden_master.moving_value, and does what the AFTER
--     UPDATE triggers would have done (golden source history, recalculation);
--   * the BEFORE INSERT triggers leave a marked row as it is, and
--     zzz_clear_value_move clears the mark;
--   * value_receipts loses its foreign key (a partitioned table's primary key
--     includes the partition key), and zzz_drop_value_receipts deletes a
--     value's receipts when the value is deleted, but not when it moves.
-- The effects live in one place each: golden_master.record_golden_source_change
-- and golden_master.enqueue_value_change, called by the triggers and the mover.
--
-- Signed-in reads prune to the caller's partitions: the read policy also
-- bounds client_id by the lowest and highest client the caller may read,
-- evaluated once per statement.
--
-- The old table is kept as golden_master.entity_attribute_values_unpartitioned,
-- with its triggers off and no access for signed-in users, until a later
-- migration drops it. apps/web/scripts/unpartition-values.sql swaps back.
--
-- guard: data-migration The value rows are copied, unchanged, from the unpartitioned table into the partitioned table that replaces it.

-- ---------------------------------------------------------------------------
-- 1. Small helpers
-- ---------------------------------------------------------------------------

-- The lowest and highest client the caller may read. The read policy bounds
-- client_id by them so a statement reads only those clients' partitions.
CREATE OR REPLACE FUNCTION tenancy.current_client_low()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = tenancy, pg_temp
AS $$
    SELECT c FROM tenancy.current_client_ids() c ORDER BY c LIMIT 1
$$;
CREATE OR REPLACE FUNCTION tenancy.current_client_high()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = tenancy, pg_temp
AS $$
    SELECT c FROM tenancy.current_client_ids() c ORDER BY c DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION tenancy.current_client_low() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION tenancy.current_client_high() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenancy.current_client_low() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenancy.current_client_high() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. One implementation of each after-effect, for the triggers and the mover
-- ---------------------------------------------------------------------------

-- Golden source history for a value row that was written ('INSERT') or changed
-- ('UPDATE'). Formerly the body of golden_master.record_golden_source().
CREATE OR REPLACE FUNCTION golden_master.record_golden_source_change(p_op text, p_old anyelement, p_new anyelement)
RETURNS void
LANGUAGE plpgsql
SET search_path = golden_master, pg_temp
AS $$
DECLARE
    v_open CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
BEGIN
    IF p_op = 'INSERT' THEN
        -- A row that moved partitions arrives as an insert; its history is already open.
        IF p_new.system_to = v_open AND NOT EXISTS (
            SELECT 1 FROM golden_master.golden_source_history h
            WHERE h.value_id = p_new.id AND h.system_to = v_open
        ) THEN
            INSERT INTO golden_master.golden_source_history (value_id, golden_source_id, resolution_rule_applied, system_from)
            VALUES (p_new.id, p_new.golden_source_id, p_new.resolution_rule_applied, p_new.system_from);
        END IF;
        RETURN;
    END IF;

    -- Only a current row's stamp is ever changed; a retired row's is final.
    IF p_old.system_to IS DISTINCT FROM v_open THEN
        RETURN;
    END IF;

    IF p_new.golden_source_id IS DISTINCT FROM p_old.golden_source_id THEN
        -- A row written before this table existed: its stamp so far is the old one.
        IF NOT EXISTS (SELECT 1 FROM golden_master.golden_source_history h WHERE h.value_id = p_old.id) THEN
            INSERT INTO golden_master.golden_source_history (value_id, golden_source_id, resolution_rule_applied, system_from)
            VALUES (p_old.id, p_old.golden_source_id, p_old.resolution_rule_applied, p_old.system_from);
        END IF;
        UPDATE golden_master.golden_source_history
           SET system_to = greatest(system_from, now())
         WHERE value_id = p_old.id AND system_to = v_open;
        IF p_new.system_to = v_open THEN
            INSERT INTO golden_master.golden_source_history (value_id, golden_source_id, resolution_rule_applied, system_from)
            VALUES (p_new.id, p_new.golden_source_id, p_new.resolution_rule_applied, greatest(p_old.system_from, now()));
        END IF;
    ELSIF p_new.system_to IS DISTINCT FROM v_open THEN
        -- Retired: its last stamp holds until then.
        UPDATE golden_master.golden_source_history
           SET system_to = greatest(system_from, p_new.system_to)
         WHERE value_id = p_old.id AND system_to = v_open;
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION golden_master.record_golden_source_change(text, anyelement, anyelement) FROM PUBLIC, anon, authenticated;

-- Queue the recalculations a written or changed value row affects. Formerly the
-- body of golden_master.enqueue_from_attribute_value().
CREATE OR REPLACE FUNCTION golden_master.enqueue_value_change(p_op text, p_old anyelement, p_new anyelement)
RETURNS void
LANGUAGE plpgsql
SET search_path = golden_master, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
    v_start DATE;
    v_end DATE;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
BEGIN
    IF current_setting('golden_master.suppress_calc_enqueue', true) = '1' THEN
        RETURN;
    END IF;

    IF p_new.system_to IS DISTINCT FROM v_open THEN
        RETURN;
    END IF;

    IF p_new.source_id IS DISTINCT FROM p_new.golden_source_id THEN
        RETURN;
    END IF;

    IF p_op = 'UPDATE'
       AND p_new.golden_value IS NOT DISTINCT FROM p_old.golden_value
       AND p_new.golden_value_numeric IS NOT DISTINCT FROM p_old.golden_value_numeric
       AND p_new.golden_value_date IS NOT DISTINCT FROM p_old.golden_value_date
       AND p_new.golden_source_id IS NOT DISTINCT FROM p_old.golden_source_id
       AND p_new.valid_from IS NOT DISTINCT FROM p_old.valid_from
       AND p_new.valid_to IS NOT DISTINCT FROM p_old.valid_to
       AND p_new.source_id IS NOT DISTINCT FROM p_old.source_id THEN
        RETURN;
    END IF;

    v_start := p_new.valid_from;
    v_end := p_new.valid_to;
    IF p_op = 'UPDATE' THEN
        v_start := LEAST(p_old.valid_from, p_new.valid_from);
        v_end := GREATEST(p_old.valid_to, p_new.valid_to);
    END IF;

    PERFORM golden_master.enqueue_for_attribute_change(p_new.entity_id, p_new.attribute_id, v_start, v_end);
END;
$$;
REVOKE ALL ON FUNCTION golden_master.enqueue_value_change(text, anyelement, anyelement) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. The value triggers, aware of rows that move between partitions
-- ---------------------------------------------------------------------------

-- golden_master.moving_value holds the id of a row moving to another client's
-- partition: set by zzz_mark_value_move, read by the destination's BEFORE INSERT
-- triggers and the source's BEFORE DELETE trigger. Postgres runs one row's
-- BEFORE UPDATE, delete and insert before the next row's.

CREATE OR REPLACE FUNCTION golden_master.guard_value_rows()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_session UUID;
BEGIN
    -- A row moving to another partition was checked as an update already.
    IF TG_OP = 'INSERT' AND current_setting('golden_master.moving_value', TRUE) = NEW.id::text THEN
        RETURN NEW;
    END IF;

    IF tenancy.is_backend_caller()
       OR COALESCE(current_setting('golden_master.trusted_writer', TRUE), '') = 'on' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        NEW.created_by := auth.uid();
        NEW.updated_by := NULL;
        NEW.created_at := now();
        NEW.system_from := now();
        IF NEW.system_to IS DISTINCT FROM v_open_ts THEN
            RAISE EXCEPTION 'A new value is current knowledge. Past knowledge cannot be written.'
                USING ERRCODE = '42501';
        END IF;

        IF tenancy.active_impersonation_client_id() IS NOT NULL THEN
            SELECT s.id INTO v_session
            FROM tenancy.impersonation_sessions s
            WHERE s.admin_user_id = auth.uid() AND s.ended_at IS NULL AND s.expires_at > now()
            ORDER BY s.started_at DESC
            LIMIT 1;
            NEW.metadata := COALESCE(NEW.metadata, '{}'::jsonb) || jsonb_build_object(
                'support_mode', jsonb_build_object('staff_user_id', auth.uid(), 'session_id', v_session)
            );
        END IF;
        RETURN NEW;
    END IF;

    -- UPDATE
    IF ROW(NEW.entity_id, NEW.attribute_id, NEW.source_id, NEW.source_value_id,
           NEW.golden_value, NEW.golden_value_jsonb, NEW.golden_value_numeric, NEW.golden_value_date,
           NEW.golden_value_timestamp, NEW.golden_value_boolean,
           NEW.valid_from, NEW.valid_to, NEW.system_from,
           NEW.precedence_rank, NEW.is_manual_override, NEW.override_reason,
           NEW.period_grain, NEW.statement_basis, NEW.load_batch_id,
           NEW.created_at, NEW.created_by)
       IS DISTINCT FROM
       ROW(OLD.entity_id, OLD.attribute_id, OLD.source_id, OLD.source_value_id,
           OLD.golden_value, OLD.golden_value_jsonb, OLD.golden_value_numeric, OLD.golden_value_date,
           OLD.golden_value_timestamp, OLD.golden_value_boolean,
           OLD.valid_from, OLD.valid_to, OLD.system_from,
           OLD.precedence_rank, OLD.is_manual_override, OLD.override_reason,
           OLD.period_grain, OLD.statement_basis, OLD.load_batch_id,
           OLD.created_at, OLD.created_by) THEN
        RAISE EXCEPTION 'A recorded value cannot be changed. Write a new value with golden_master.write_value.'
            USING ERRCODE = '42501';
    END IF;

    IF NEW.system_to IS DISTINCT FROM OLD.system_to THEN
        IF OLD.system_to IS DISTINCT FROM v_open_ts THEN
            RAISE EXCEPTION 'A value that is no longer current cannot be changed' USING ERRCODE = '42501';
        END IF;
        -- Ending a row as current knowledge happens now, never earlier.
        NEW.system_to := now();
    END IF;
    NEW.updated_by := auth.uid();
    RETURN NEW;
END;
$function$;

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
    -- A row moving to another partition was checked as an update already.
    IF TG_OP = 'INSERT' AND current_setting('golden_master.moving_value', TRUE) = NEW.id::text THEN
        RETURN NEW;
    END IF;
    SELECT client_id INTO v_entity_client FROM entity_instances.master_entities WHERE id = NEW.entity_id;
    SELECT client_id INTO v_attribute_client FROM metadata_register.attribute_register WHERE id = NEW.attribute_id;
    IF v_attribute_client IS NOT NULL AND v_attribute_client IS DISTINCT FROM v_entity_client THEN
        RAISE EXCEPTION 'Attribute belongs to a different client' USING ERRCODE = '42501';
    END IF;
    -- The value is its record's client's. The writer names it (the partition is
    -- chosen from it before this trigger runs); a different client is refused.
    IF NEW.client_id IS NULL THEN
        NEW.client_id := v_entity_client;
    ELSIF NEW.client_id IS DISTINCT FROM v_entity_client THEN
        RAISE EXCEPTION 'A value belongs to its record''s client. Pass client_id from the record (entity_instances.record_client_id).'
            USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.assign_golden_preference()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
DECLARE
  v_winner uuid;
  v_tier text;
  v_open boolean;
BEGIN
  -- Set while a sibling update or resolve_current_preference stamps rows itself.
  IF current_setting('golden_master.resolving', true) = '1' THEN
    RETURN NEW;
  END IF;
  -- A row moving to another partition keeps the decision made for its update.
  IF TG_OP = 'INSERT' AND current_setting('golden_master.moving_value', true) = NEW.id::text THEN
    RETURN NEW;
  END IF;

  v_open := NEW.valid_to = DATE '9999-12-31'
    AND NEW.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';

  SELECT decision.winner, decision.tier
    INTO v_winner, v_tier
  FROM golden_master.preference_decision(
    NEW.entity_id, NEW.attribute_id, NEW.id, NEW.source_id, NEW.golden_value, v_open
  ) AS decision;

  NEW.golden_source_id := v_winner;
  NEW.resolution_rule_applied := v_tier;
  NEW.resolved_at := now();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.record_golden_source()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM golden_master.record_golden_source_change('INSERT', NEW, NEW);
    ELSE
        PERFORM golden_master.record_golden_source_change('UPDATE', OLD, NEW);
    END IF;
    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.enqueue_from_attribute_value()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        PERFORM golden_master.enqueue_value_change('UPDATE', OLD, NEW);
    ELSE
        PERFORM golden_master.enqueue_value_change('INSERT', NEW, NEW);
    END IF;
    RETURN NEW;
END;
$function$;

-- The last BEFORE UPDATE trigger: the row is final here, so whether it moves
-- (to another client's partition) is known.
CREATE OR REPLACE FUNCTION golden_master.mark_value_move()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
BEGIN
    IF OLD.client_id IS NOT DISTINCT FROM NEW.client_id THEN
        RETURN NEW;
    END IF;
    PERFORM set_config('golden_master.moving_value', NEW.id::text, true);
    -- A move runs no AFTER UPDATE trigger, so their effects happen here.
    PERFORM golden_master.record_golden_source_change('UPDATE', OLD, NEW);
    PERFORM golden_master.enqueue_value_change('UPDATE', OLD, NEW);
    RETURN NEW;
END;
$function$;

-- The last BEFORE INSERT trigger: a moved row has arrived.
CREATE OR REPLACE FUNCTION golden_master.clear_value_move()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
BEGIN
    IF current_setting('golden_master.moving_value', true) = NEW.id::text THEN
        PERFORM set_config('golden_master.moving_value', '', true);
    END IF;
    RETURN NEW;
END;
$function$;

-- A value's receipts go with it (formerly ON DELETE CASCADE), but not when it moves.
CREATE OR REPLACE FUNCTION golden_master.drop_value_receipts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
BEGIN
    IF current_setting('golden_master.moving_value', true) = OLD.id::text THEN
        RETURN OLD;
    END IF;
    DELETE FROM golden_master.value_receipts WHERE value_id = OLD.id;
    RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION golden_master.mark_value_move() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION golden_master.clear_value_move() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION golden_master.drop_value_receipts() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. A client's partition
-- ---------------------------------------------------------------------------

-- Idempotent. Builds the client's partition apart and attaches it, so creating a
-- client takes only a SHARE UPDATE EXCLUSIVE lock on the value table: values stay
-- readable and writable for every other client meanwhile.
CREATE OR REPLACE FUNCTION golden_master.ensure_value_partitions(
    p_client_id uuid,
    p_parent text DEFAULT 'golden_master.entity_attribute_values'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = golden_master, pg_temp
AS $$
DECLARE
    v_part TEXT := 'eav_' || replace(p_client_id::text, '-', '');
    v_vacuum CONSTANT TEXT := 'autovacuum_vacuum_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02';
BEGIN
    IF p_client_id IS NULL THEN
        RAISE EXCEPTION 'A client id is required';
    END IF;
    IF to_regclass('golden_master.' || v_part) IS NOT NULL THEN
        RETURN;
    END IF;

    EXECUTE format(
        'CREATE TABLE golden_master.%I (LIKE %s INCLUDING DEFAULTS INCLUDING CONSTRAINTS) WITH (%s)',
        v_part, p_parent, v_vacuum);
    -- Proves the partition holds only this client, so attaching it scans nothing.
    EXECUTE format('ALTER TABLE golden_master.%I ADD CONSTRAINT %I CHECK (client_id = %L)', v_part, v_part || '_client', p_client_id);
    EXECUTE format('ALTER TABLE %s ATTACH PARTITION golden_master.%I FOR VALUES IN (%L)', p_parent, v_part, p_client_id);

    -- Values are read and written through the parent table and its row security.
    EXECUTE format('ALTER TABLE golden_master.%I ENABLE ROW LEVEL SECURITY', v_part);
    EXECUTE format('REVOKE ALL ON golden_master.%I FROM PUBLIC, anon, authenticated', v_part);
END;
$$;
REVOKE ALL ON FUNCTION golden_master.ensure_value_partitions(uuid, text) FROM PUBLIC, anon, authenticated;

-- Client setup: a new client gets its value partition.
CREATE OR REPLACE FUNCTION golden_master.create_client_value_partitions()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
BEGIN
    PERFORM golden_master.ensure_value_partitions(NEW.id);
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION golden_master.create_client_value_partitions() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Replace the table
-- ---------------------------------------------------------------------------
DO $rebuild$
DECLARE
    v_old CONSTANT regclass := 'golden_master.entity_attribute_values'::regclass;
    r RECORD;
    v_def TEXT;
    v_name TEXT;
    v_reassert TEXT;
    v_comment TEXT;
BEGIN
    IF (SELECT relkind FROM pg_class WHERE oid = v_old) = 'p' THEN
        RAISE NOTICE 'golden_master.entity_attribute_values is already partitioned';
        RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_index WHERE indrelid = v_old AND indisunique AND NOT indisprimary) THEN
        RAISE EXCEPTION 'A unique index other than the primary key cannot carry over to the partitioned table';
    END IF;

    -- Writes wait; reads go on until the swap.
    LOCK TABLE golden_master.entity_attribute_values IN SHARE ROW EXCLUSIVE MODE;

    -- Everything captured is deparsed with schema-qualified names.
    PERFORM set_config('search_path', 'pg_catalog', true);

    CREATE TEMP TABLE eav_views ON COMMIT DROP AS
    SELECT DISTINCT c.oid::regclass::text AS name,
           rtrim(pg_get_viewdef(c.oid), E'; \n') AS def,
           array_to_string(c.reloptions, ', ') AS options
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class c ON c.oid = rw.ev_class
    WHERE d.refobjid = v_old AND c.oid <> v_old AND c.relkind = 'v';
    IF EXISTS (
        SELECT 1 FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class c ON c.oid = rw.ev_class
        WHERE d.refobjid = v_old AND c.oid <> v_old AND c.relkind <> 'v'
    ) THEN
        RAISE EXCEPTION 'A materialized view depends on golden_master.entity_attribute_values; add it to this migration';
    END IF;

    CREATE TEMP TABLE eav_policies ON COMMIT DROP AS
    SELECT p.polname AS name, p.polcmd AS cmd, p.polpermissive AS permissive,
           CASE WHEN p.polroles = '{0}' THEN 'PUBLIC'
                ELSE (SELECT string_agg(quote_ident(rolname), ', ') FROM pg_roles WHERE oid = ANY (p.polroles)) END AS roles,
           pg_get_expr(p.polqual, p.polrelid) AS qual,
           pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
    FROM pg_policy p WHERE p.polrelid = v_old;

    CREATE TEMP TABLE eav_triggers ON COMMIT DROP AS
    SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS def
    FROM pg_trigger t WHERE t.tgrelid = v_old AND NOT t.tgisinternal;

    CREATE TEMP TABLE eav_grants ON COMMIT DROP AS
    SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS grantee, a.privilege_type
    FROM pg_class c, aclexplode(c.relacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
    WHERE c.oid = v_old AND a.grantee <> c.relowner;

    CREATE TEMP TABLE eav_reassert_grants ON COMMIT DROP AS
    SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS grantee
    FROM pg_proc p, aclexplode(p.proacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
    WHERE p.oid = to_regprocedure('golden_master.reassert_value(golden_master.entity_attribute_values)')
      AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE';
    v_reassert := pg_get_functiondef(to_regprocedure('golden_master.reassert_value(golden_master.entity_attribute_values)'));
    v_comment := obj_description(v_old, 'pg_class');

    -- The partitioned table, its key and a partition for every client.
    -- CHECK constraints are added after the rows, from their definitions, so one
    -- that is NOT VALID on the old table (old rows break it) stays NOT VALID.
    CREATE TABLE golden_master.eav_partitioned (
        LIKE golden_master.entity_attribute_values INCLUDING DEFAULTS INCLUDING STORAGE INCLUDING COMMENTS
    ) PARTITION BY LIST (client_id);
    ALTER TABLE golden_master.eav_partitioned
        ADD CONSTRAINT eav_partitioned_pkey PRIMARY KEY (id, client_id);
    PERFORM golden_master.ensure_value_partitions(c.id, 'golden_master.eav_partitioned') FROM tenancy.clients c;

    -- The rows, then the foreign keys and indexes (each checked or built once, over all rows).
    INSERT INTO golden_master.eav_partitioned SELECT * FROM golden_master.entity_attribute_values;
    FOR r IN SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = v_old AND contype IN ('c', 'f') ORDER BY contype LOOP
        EXECUTE format('ALTER TABLE golden_master.eav_partitioned ADD CONSTRAINT %I %s', r.conname, r.def);
    END LOOP;
    FOR r IN
        SELECT ci.relname AS name, pg_get_indexdef(i.indexrelid) AS def
        FROM pg_index i JOIN pg_class ci ON ci.oid = i.indexrelid
        WHERE i.indrelid = v_old AND NOT i.indisprimary
    LOOP
        v_def := replace(r.def, ' ON golden_master.entity_attribute_values USING ', ' ON golden_master.eav_partitioned USING ');
        v_def := replace(v_def, 'INDEX ' || r.name || ' ON ', 'INDEX ' || quote_ident('p_' || r.name) || ' ON ');
        EXECUTE v_def;
    END LOOP;

    -- value_receipts.value_id can no longer reference the value's id alone.
    FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'golden_master.value_receipts'::regclass AND confrelid = v_old LOOP
        EXECUTE format('ALTER TABLE golden_master.value_receipts DROP CONSTRAINT %I', r.conname);
    END LOOP;

    -- Swap the names: the old table and its indexes step aside.
    ALTER TABLE golden_master.entity_attribute_values RENAME TO entity_attribute_values_unpartitioned;
    FOR r IN SELECT ci.relname AS name FROM pg_index i JOIN pg_class ci ON ci.oid = i.indexrelid WHERE i.indrelid = v_old LOOP
        EXECUTE format('ALTER INDEX golden_master.%I RENAME TO %I', r.name, left(r.name, 50) || '_unpart');
        IF to_regclass('golden_master.' || quote_ident('p_' || r.name)) IS NOT NULL THEN
            EXECUTE format('ALTER INDEX golden_master.%I RENAME TO %I', 'p_' || r.name, r.name);
        END IF;
    END LOOP;
    ALTER INDEX golden_master.eav_partitioned_pkey RENAME TO entity_attribute_values_pkey;
    ALTER TABLE golden_master.eav_partitioned RENAME TO entity_attribute_values;

    -- Views read the new table (same columns, so each keeps its identity and grants).
    FOR r IN SELECT * FROM eav_views LOOP
        EXECUTE format('CREATE OR REPLACE VIEW %s %s AS %s', r.name,
            CASE WHEN r.options IS NULL OR r.options = '' THEN '' ELSE 'WITH (' || r.options || ')' END, r.def);
    END LOOP;

    -- Row security. The read policy also bounds client_id by the caller's clients,
    -- once per statement, so a signed-in read touches only those partitions.
    ALTER TABLE golden_master.entity_attribute_values ENABLE ROW LEVEL SECURITY;
    FOR r IN SELECT * FROM eav_policies LOOP
        EXECUTE format('CREATE POLICY %I ON golden_master.entity_attribute_values AS %s FOR %s TO %s%s%s',
            r.name,
            CASE WHEN r.permissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
            CASE r.cmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
            r.roles,
            CASE WHEN r.qual IS NULL THEN ''
                 WHEN r.cmd = 'r' THEN ' USING ((' || r.qual || ') AND client_id >= (SELECT tenancy.current_client_low()) AND client_id <= (SELECT tenancy.current_client_high()))'
                 ELSE ' USING (' || r.qual || ')' END,
            CASE WHEN r.check_expr IS NULL THEN '' ELSE ' WITH CHECK (' || r.check_expr || ')' END);
    END LOOP;

    FOR r IN SELECT * FROM eav_grants LOOP
        EXECUTE format('GRANT %s ON golden_master.entity_attribute_values TO %s', r.privilege_type, r.grantee);
    END LOOP;
    IF v_comment IS NOT NULL THEN
        EXECUTE format('COMMENT ON TABLE golden_master.entity_attribute_values IS %L', v_comment);
    END IF;

    -- The value triggers, then the ones that handle rows moving between partitions.
    FOR r IN SELECT * FROM eav_triggers LOOP
        EXECUTE r.def;
    END LOOP;
    CREATE TRIGGER zzz_mark_value_move BEFORE UPDATE ON golden_master.entity_attribute_values
        FOR EACH ROW EXECUTE FUNCTION golden_master.mark_value_move();
    CREATE TRIGGER zzz_clear_value_move BEFORE INSERT ON golden_master.entity_attribute_values
        FOR EACH ROW EXECUTE FUNCTION golden_master.clear_value_move();
    CREATE TRIGGER zzz_drop_value_receipts BEFORE DELETE ON golden_master.entity_attribute_values
        FOR EACH ROW EXECUTE FUNCTION golden_master.drop_value_receipts();

    -- reassert_value takes a value row, so it is remade for the new row type.
    DROP FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values_unpartitioned);
    EXECUTE v_reassert;
    REVOKE ALL ON FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values) FROM PUBLIC, anon, authenticated;
    FOR r IN SELECT * FROM eav_reassert_grants LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION golden_master.reassert_value(golden_master.entity_attribute_values) TO %s', r.grantee);
    END LOOP;

    -- The old table stays for one release, inert.
    ALTER TABLE golden_master.entity_attribute_values_unpartitioned DISABLE TRIGGER USER;
    REVOKE ALL ON golden_master.entity_attribute_values_unpartitioned FROM PUBLIC, anon, authenticated;
    COMMENT ON TABLE golden_master.entity_attribute_values_unpartitioned IS
        'The value table before 20261128110000 partitioned it by client. Not read or written; dropped by a later migration.';

    ANALYZE golden_master.entity_attribute_values;
END
$rebuild$;

-- ---------------------------------------------------------------------------
-- 6. Client setup
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_clients_value_partitions ON tenancy.clients;
CREATE TRIGGER trg_clients_value_partitions
    AFTER INSERT ON tenancy.clients
    FOR EACH ROW EXECUTE FUNCTION golden_master.create_client_value_partitions();

-- ---------------------------------------------------------------------------
-- 7. Readers name the client
-- ---------------------------------------------------------------------------
-- A SECURITY DEFINER caller is not narrowed by row security, so a value read by
-- record id alone would probe every client's partition. The shared value reader
-- bounds client_id by the clients of the records asked for.

-- The clients of a set of records (the set form of record_client_id(uuid)).
CREATE OR REPLACE FUNCTION entity_instances.record_client_id(p_entity_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SET search_path = entity_instances, pg_temp
AS $$
    SELECT DISTINCT me.client_id FROM entity_instances.master_entities me WHERE me.id = ANY (p_entity_ids)
$$;
COMMENT ON FUNCTION entity_instances.record_client_id(uuid[]) IS
    'The clients a set of records belong to. Value readers bound client_id by them to read only those partitions.';
REVOKE ALL ON FUNCTION entity_instances.record_client_id(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION entity_instances.record_client_id(uuid[]) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION golden_master.winning_attribute_values(p_entity_ids uuid[], p_attribute_ids uuid[], p_as_of date, p_knowledge timestamp with time zone, p_require_text boolean DEFAULT false)
 RETURNS TABLE(entity_id uuid, attribute_id uuid, source_id uuid, precedence_rank integer, golden_value text, golden_value_numeric numeric, golden_value_date date, golden_value_timestamp timestamp with time zone, valid_from date, valid_to date)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_low uuid;
  v_high uuid;
BEGIN
  -- The records' clients, once: bounding client_id by them lets the value table
  -- skip every other client's partition, also for callers row security does not narrow.
  SELECT (array_agg(c ORDER BY c))[1], (array_agg(c ORDER BY c DESC))[1]
    INTO v_low, v_high
  FROM entity_instances.record_client_id(p_entity_ids) AS c;
  IF v_low IS NULL THEN
    RETURN;
  END IF;

  -- One record, or a handful of attributes on it, keeps the per-source seek.
  -- Anything wider is cheaper as one index range on (entity, attribute, source).
  IF COALESCE(cardinality(p_entity_ids), 0) * COALESCE(cardinality(p_attribute_ids), 0) <= 4 THEN
    RETURN QUERY
    SELECT DISTINCT ON (e.entity_id, a.attribute_id)
           e.entity_id,
           a.attribute_id,
           v.source_id,
           v.precedence_rank,
           v.golden_value,
           v.golden_value_numeric,
           v.golden_value_date,
           v.golden_value_timestamp,
           v.valid_from,
           v.valid_to
    FROM unnest(COALESCE(p_entity_ids, '{}'::uuid[])) AS e(entity_id)
    CROSS JOIN unnest(COALESCE(p_attribute_ids, '{}'::uuid[])) AS a(attribute_id)
    JOIN entity_instances.source_registry sr ON true
    JOIN LATERAL (
      SELECT eav.source_id, eav.precedence_rank, eav.golden_value, eav.golden_value_numeric,
             eav.golden_value_date, eav.golden_value_timestamp, eav.valid_from, eav.valid_to
      FROM golden_master.entity_attribute_values eav
      WHERE eav.entity_id = e.entity_id
        AND eav.client_id >= v_low AND eav.client_id <= v_high
        AND eav.attribute_id = a.attribute_id
        AND eav.source_id = sr.id
        AND eav.valid_from <= p_as_of
        AND eav.valid_to >= p_as_of
        AND eav.system_from <= p_knowledge
        AND eav.system_to >= p_knowledge
      ORDER BY eav.valid_from DESC, eav.system_from DESC
      LIMIT 1
    ) v ON true
    WHERE NOT p_require_text
       OR (v.golden_value IS NOT NULL AND v.golden_value <> '')
    ORDER BY e.entity_id, a.attribute_id, v.precedence_rank;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (s.entity_id, s.attribute_id)
         s.entity_id,
         s.attribute_id,
         s.source_id,
         s.precedence_rank,
         s.golden_value,
         s.golden_value_numeric,
         s.golden_value_date,
         s.golden_value_timestamp,
         s.valid_from,
         s.valid_to
  FROM (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, eav.source_id)
           eav.entity_id, eav.attribute_id, eav.source_id, eav.precedence_rank,
           eav.golden_value, eav.golden_value_numeric, eav.golden_value_date,
           eav.golden_value_timestamp, eav.valid_from, eav.valid_to
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = ANY(COALESCE(p_entity_ids, '{}'::uuid[]))
      AND eav.client_id >= v_low AND eav.client_id <= v_high
      AND eav.attribute_id = ANY(COALESCE(p_attribute_ids, '{}'::uuid[]))
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_from <= p_knowledge
      AND eav.system_to >= p_knowledge
    ORDER BY eav.entity_id, eav.attribute_id, eav.source_id, eav.valid_from DESC, eav.system_from DESC
  ) s
  WHERE NOT p_require_text
     OR (s.golden_value IS NOT NULL AND s.golden_value <> '')
  ORDER BY s.entity_id, s.attribute_id, s.precedence_rank;
END;
$function$;

NOTIFY pgrst, 'reload schema';
