-- Every value insert names its record's client.
--
-- Why: golden_master.entity_attribute_values is about to be partitioned by
-- client (20261128110000). Postgres picks a row's partition from the values in
-- the INSERT, before any trigger runs, so a value can no longer leave client_id
-- for entity_instances.enforce_attribute_value_client to fill in.
--
-- What changes:
--   * entity_instances.record_client_id(uuid): the one place a writer reads a
--     record's client. It runs as the caller, so row security applies.
--   * The seven functions that insert values pass it. Each body is otherwise
--     the one in force on hosted on 2026-11-28 (pg_get_functiondef).
--   * enforce_attribute_value_client refuses a value whose client is not its
--     record's, instead of correcting it. On a partitioned table a BEFORE
--     trigger cannot move a row to another partition, so correcting would fail
--     anyway, with a less useful message.
--   * public.entity_attribute_values shows client_id (appended), so writers
--     that insert through the view can name it.

CREATE OR REPLACE FUNCTION entity_instances.record_client_id(p_entity_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = entity_instances, pg_temp
AS $$
    SELECT me.client_id FROM entity_instances.master_entities me WHERE me.id = p_entity_id
$$;
COMMENT ON FUNCTION entity_instances.record_client_id(uuid) IS
    'The client a record belongs to. Value writers pass it so the value is stored in its client''s partition.';
REVOKE ALL ON FUNCTION entity_instances.record_client_id(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION entity_instances.record_client_id(uuid) TO authenticated, service_role;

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

CREATE OR REPLACE FUNCTION golden_master.apply_expression_batch(p_job_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_source UUID;
    v_rank INTEGER;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
    v_ts TIMESTAMPTZ := clock_timestamp();
    v_changed INTEGER := 0;
BEGIN
    IF COALESCE(cardinality(p_job_ids), 0) = 0 THEN
        RETURN 0;
    END IF;

    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = 'DERIVED';
    IF v_source IS NULL THEN
        RAISE EXCEPTION 'DERIVED source is not registered';
    END IF;

    PERFORM set_config('golden_master.suppress_calc_enqueue', '1', true);

    CREATE TEMP TABLE IF NOT EXISTS calc_batch_write (
        entity_id UUID,
        attribute_id UUID,
        valid_from DATE,
        valid_to DATE,
        value NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE calc_batch_write;

    INSERT INTO calc_batch_write (entity_id, attribute_id, valid_from, valid_to, value)
    WITH jobs AS (
        SELECT i.entity_id, i.calc_attribute_id, i.window_start, i.window_end
        FROM golden_master.calc_invalidations i
        WHERE i.id = ANY (p_job_ids)
          AND i.window_start <= LEAST(i.window_end, CURRENT_DATE)
    ),
    fresh AS (
        SELECT s.entity_id, j.calc_attribute_id, s.valid_from, s.valid_to, s.value
        FROM jobs j
        JOIN golden_master.expression_batch_slices(p_job_ids) s ON s.entity_id = j.entity_id
        WHERE s.value IS NOT NULL
    ),
    overlap AS (
        SELECT eav.entity_id, eav.attribute_id, eav.valid_from, eav.valid_to, eav.golden_value_numeric,
               j.window_start, j.window_end
        FROM jobs j
        JOIN golden_master.entity_attribute_values eav
          ON eav.entity_id = j.entity_id
         AND eav.attribute_id = j.calc_attribute_id
         AND eav.source_id = v_source
         AND eav.system_to = v_open
         AND eav.valid_to >= j.window_start
         AND eav.valid_from <= j.window_end
    ),
    desired AS (
        SELECT entity_id, attribute_id, valid_from, (window_start - 1) AS valid_to, golden_value_numeric AS value
        FROM overlap
        WHERE valid_from < window_start AND golden_value_numeric IS NOT NULL
        UNION ALL
        SELECT entity_id, attribute_id, (window_end + 1), valid_to, golden_value_numeric
        FROM overlap
        WHERE valid_to > window_end AND golden_value_numeric IS NOT NULL
        UNION ALL
        SELECT entity_id, calc_attribute_id, valid_from, valid_to, value FROM fresh
    ),
    current_rows AS (
        SELECT entity_id, attribute_id,
               jsonb_agg(jsonb_build_array(valid_from, valid_to, golden_value_numeric) ORDER BY valid_from, valid_to) AS signature
        FROM overlap
        GROUP BY entity_id, attribute_id
    ),
    desired_rows AS (
        SELECT entity_id, attribute_id,
               jsonb_agg(jsonb_build_array(valid_from, valid_to, value) ORDER BY valid_from, valid_to) AS signature
        FROM desired
        GROUP BY entity_id, attribute_id
    ),
    changed AS (
        SELECT COALESCE(d.entity_id, c.entity_id) AS entity_id,
               COALESCE(d.attribute_id, c.attribute_id) AS attribute_id
        FROM desired_rows d
        FULL JOIN current_rows c USING (entity_id, attribute_id)
        WHERE d.signature IS DISTINCT FROM c.signature
    )
    SELECT d.entity_id, d.attribute_id, d.valid_from, d.valid_to, d.value
    FROM desired d
    JOIN changed c ON c.entity_id = d.entity_id AND c.attribute_id = d.attribute_id;

    UPDATE golden_master.entity_attribute_values eav
    SET system_to = v_ts
    FROM golden_master.calc_invalidations i
    WHERE i.id = ANY (p_job_ids)
      AND i.window_start <= LEAST(i.window_end, CURRENT_DATE)
      AND eav.entity_id = i.entity_id
      AND eav.attribute_id = i.calc_attribute_id
      AND eav.source_id = v_source
      AND eav.system_to = v_open
      AND eav.valid_to >= i.window_start
      AND eav.valid_from <= i.window_end
      AND EXISTS (
          SELECT 1 FROM calc_batch_write w
          WHERE w.entity_id = eav.entity_id AND w.attribute_id = eav.attribute_id
      );

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
        valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
    )
    SELECT w.entity_id, entity_instances.record_client_id(w.entity_id), w.attribute_id, v_source, w.value::TEXT, w.value,
           w.valid_from, w.valid_to, v_ts, v_open, v_rank, FALSE
    FROM calc_batch_write w;

    GET DIAGNOSTICS v_changed = ROW_COUNT;
    PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
    RETURN v_changed;
EXCEPTION
    WHEN OTHERS THEN
        PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
        RAISE;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.covenant_put_value(p_entity uuid, p_code text, p_value text, p_source text DEFAULT 'MANUAL'::text, p_valid_from date DEFAULT '2020-01-01'::date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_attr metadata_register.attribute_register%ROWTYPE;
    v_source uuid;
BEGIN
    SELECT * INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = p_code;
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = p_source;
    IF v_attr.id IS NULL OR v_source IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute % or source %', p_code, p_source;
    END IF;

    UPDATE golden_master.entity_attribute_values
    SET system_to = clock_timestamp()
    WHERE entity_id = p_entity
      AND attribute_id = v_attr.id
      AND source_id = v_source
      AND valid_to = DATE '9999-12-31'
      AND system_to = golden_master.open_system_to();

    IF p_value IS NULL OR btrim(p_value) = '' THEN
        RETURN;
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, precedence_rank, created_by
    ) VALUES (
        p_entity, entity_instances.record_client_id(p_entity), v_attr.id, v_source, p_value,
        CASE WHEN v_attr.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN p_value::numeric END,
        CASE WHEN v_attr.data_type = 'DATE' THEN p_value::date END,
        CASE WHEN v_attr.data_type = 'BOOLEAN' THEN p_value::boolean END,
        p_valid_from, DATE '9999-12-31', COALESCE(v_attr.default_precedence_rank, 100), auth.uid()
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.merge_entities(p_survivor_id uuid, p_retired_id uuid, p_field_choices jsonb DEFAULT '[]'::jsonb, p_match_score numeric DEFAULT NULL::numeric, p_match_reasons jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'entity_instances', 'golden_master', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_survivor entity_instances.master_entities%ROWTYPE;
    v_retired entity_instances.master_entities%ROWTYPE;
    v_rel entity_instances.entity_relationships%ROWTYPE;
    v_attr RECORD;
    v_survivor_value TEXT;
    v_take TEXT;
    v_new_parent UUID;
    v_new_child UUID;
    v_copied INTEGER := 0;
    v_moved INTEGER := 0;
    v_intersections INTEGER := 0;
    v_positions INTEGER := 0;
    v_n INTEGER := 0;
    v_sentinel_ts TIMESTAMPTZ := TIMESTAMP '9999-12-31 23:59:59';
    v_sentinel_date DATE := DATE '9999-12-31';
    v_name_choice TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to merge entities';
    END IF;
    IF p_survivor_id IS NULL OR p_retired_id IS NULL OR p_survivor_id = p_retired_id THEN
        RAISE EXCEPTION 'Choose two different entities';
    END IF;

    IF NOT tenancy.has_entity_access(p_survivor_id, 'WRITE')
        OR NOT tenancy.has_entity_access(p_retired_id, 'WRITE') THEN
        RAISE EXCEPTION 'You need write access to both entities';
    END IF;

    SELECT * INTO v_survivor FROM entity_instances.master_entities WHERE id = p_survivor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Surviving entity was not found';
    END IF;
    SELECT * INTO v_retired FROM entity_instances.master_entities WHERE id = p_retired_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Entity to retire was not found';
    END IF;

    IF v_survivor.client_id IS DISTINCT FROM v_retired.client_id THEN
        RAISE EXCEPTION 'Those entities belong to different clients';
    END IF;
    IF v_survivor.is_active IS NOT TRUE OR v_survivor.merged_into_id IS NOT NULL THEN
        RAISE EXCEPTION 'The surviving entity is not active';
    END IF;
    IF v_retired.is_active IS NOT TRUE OR v_retired.merged_into_id IS NOT NULL THEN
        RAISE EXCEPTION 'The entity being retired is already merged or inactive';
    END IF;

    v_name_choice := COALESCE((
        SELECT lower(elem->>'takeFrom')
        FROM jsonb_array_elements(COALESCE(p_field_choices, '[]'::jsonb)) elem
        WHERE lower(elem->>'attributeCode') = 'entity_name'
        LIMIT 1
    ), 'survivor');
    IF v_name_choice = 'retired' THEN
        UPDATE entity_instances.master_entities
        SET entity_name = v_retired.entity_name, updated_at = NOW(), updated_by = auth.uid()
        WHERE id = p_survivor_id;
    END IF;

    FOR v_attr IN
        SELECT DISTINCT ON (ar.attribute_code)
            ar.attribute_code,
            eav.attribute_id,
            eav.source_id,
            eav.golden_value,
            eav.golden_value_jsonb,
            eav.golden_value_numeric,
            eav.golden_value_date,
            eav.golden_value_timestamp,
            eav.golden_value_boolean,
            eav.precedence_rank,
            eav.confidence_score
        FROM golden_master.entity_attribute_values eav
        JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
        WHERE eav.entity_id = p_retired_id
            AND eav.system_to = v_sentinel_ts
            AND eav.valid_to = v_sentinel_date
            AND eav.golden_value IS NOT NULL
            AND btrim(eav.golden_value) <> ''
        ORDER BY ar.attribute_code, eav.precedence_rank ASC
    LOOP
        SELECT eav.golden_value INTO v_survivor_value
        FROM golden_master.entity_attribute_values eav
        WHERE eav.entity_id = p_survivor_id
            AND eav.attribute_id = v_attr.attribute_id
            AND eav.system_to = v_sentinel_ts
            AND eav.valid_to = v_sentinel_date
            AND eav.golden_value IS NOT NULL
            AND btrim(eav.golden_value) <> ''
        ORDER BY eav.precedence_rank ASC
        LIMIT 1;

        v_take := COALESCE((
            SELECT lower(elem->>'takeFrom')
            FROM jsonb_array_elements(COALESCE(p_field_choices, '[]'::jsonb)) elem
            WHERE lower(elem->>'attributeCode') = lower(v_attr.attribute_code)
            LIMIT 1
        ), 'survivor');

        IF v_survivor_value IS NOT NULL AND btrim(v_survivor_value) = btrim(v_attr.golden_value) THEN
            CONTINUE;
        END IF;
        IF v_survivor_value IS NOT NULL AND v_take <> 'retired' THEN
            CONTINUE;
        END IF;

        IF v_survivor_value IS NOT NULL AND v_take = 'retired' THEN
            UPDATE golden_master.entity_attribute_values
            SET system_to = NOW(), updated_by = auth.uid()
            WHERE entity_id = p_survivor_id
                AND attribute_id = v_attr.attribute_id
                AND system_to = v_sentinel_ts;
        END IF;

        INSERT INTO golden_master.entity_attribute_values (
            entity_id, client_id, attribute_id, source_id,
            golden_value, golden_value_jsonb, golden_value_numeric,
            golden_value_date, golden_value_timestamp, golden_value_boolean,
            valid_from, valid_to, precedence_rank, confidence_score,
            is_manual_override, override_reason, resolution_rule_applied, metadata, created_by
        ) VALUES (
            p_survivor_id, entity_instances.record_client_id(p_survivor_id), v_attr.attribute_id, v_attr.source_id,
            v_attr.golden_value, v_attr.golden_value_jsonb, v_attr.golden_value_numeric,
            v_attr.golden_value_date, v_attr.golden_value_timestamp, v_attr.golden_value_boolean,
            CURRENT_DATE, v_sentinel_date, COALESCE(v_attr.precedence_rank, 100), v_attr.confidence_score,
            TRUE,
            'Merged from ' || v_retired.entity_code,
            'ENTITY_MERGE',
            jsonb_build_object(
                'merged_from_entity_id', p_retired_id,
                'merged_from_entity_code', v_retired.entity_code,
                'merged_from_domain_code', v_retired.domain_code
            ),
            auth.uid()
        );
        v_copied := v_copied + 1;
    END LOOP;

    FOR v_rel IN
        SELECT *
        FROM entity_instances.entity_relationships
        WHERE system_to = v_sentinel_ts
            AND valid_to = v_sentinel_date
            AND (parent_entity_id = p_retired_id OR child_entity_id = p_retired_id)
    LOOP
        v_new_parent := CASE WHEN v_rel.parent_entity_id = p_retired_id THEN p_survivor_id ELSE v_rel.parent_entity_id END;
        v_new_child := CASE WHEN v_rel.child_entity_id = p_retired_id THEN p_survivor_id ELSE v_rel.child_entity_id END;

        UPDATE entity_instances.entity_relationships
        SET system_to = NOW()
        WHERE id = v_rel.id;

        IF v_new_parent = v_new_child THEN
            CONTINUE;
        END IF;
        IF EXISTS (
            SELECT 1
            FROM entity_instances.entity_relationships existing
            WHERE existing.parent_entity_id = v_new_parent
                AND existing.child_entity_id = v_new_child
                AND existing.relationship_code = v_rel.relationship_code
                AND existing.system_to = v_sentinel_ts
                AND existing.valid_to = v_sentinel_date
        ) THEN
            CONTINUE;
        END IF;

        BEGIN
            INSERT INTO entity_instances.entity_relationships (
                parent_entity_id, child_entity_id, relationship_type, relationship_code,
                is_primary, valid_from, valid_to, metadata
            ) VALUES (
                v_new_parent, v_new_child, v_rel.relationship_type, v_rel.relationship_code,
                COALESCE(v_rel.is_primary, FALSE), v_rel.valid_from, v_rel.valid_to,
                COALESCE(v_rel.metadata, '{}'::jsonb) || jsonb_build_object('merged_from_entity_id', p_retired_id)
            );
            v_moved := v_moved + 1;
        EXCEPTION WHEN unique_violation THEN
            NULL;
        END;
    END LOOP;

    UPDATE entity_instances.intersection_members
    SET entity_id = p_survivor_id,
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('merged_from_entity_id', p_retired_id)
    WHERE entity_id = p_retired_id
        AND system_to = v_sentinel_ts
        AND valid_to = v_sentinel_date;
    GET DIAGNOSTICS v_intersections = ROW_COUNT;

    UPDATE entity_instances.master_entities
    SET is_active = FALSE,
        merged_into_id = p_survivor_id,
        merged_at = NOW(),
        updated_at = NOW(),
        updated_by = auth.uid(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'merged_into_id', p_survivor_id,
            'merged_at', NOW()
        )
    WHERE id = p_retired_id;

    UPDATE entity_instances.master_entities
    SET updated_at = NOW(),
        updated_by = auth.uid(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'merged_from',
            COALESCE(metadata->'merged_from', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                'entity_id', p_retired_id,
                'entity_code', v_retired.entity_code,
                'entity_name', v_retired.entity_name,
                'domain_code', v_retired.domain_code
            ))
        )
    WHERE id = p_survivor_id;

    INSERT INTO entity_instances.entity_merges (
        client_id, survivor_entity_id, retired_entity_id, cross_domain,
        survivor_domain_code, retired_domain_code, match_score, match_reasons, field_choices,
        attributes_copied, relationships_moved, intersections_moved, positions_moved, created_by
    ) VALUES (
        v_survivor.client_id, p_survivor_id, p_retired_id,
        v_survivor.domain_code IS DISTINCT FROM v_retired.domain_code,
        v_survivor.domain_code, v_retired.domain_code, p_match_score,
        COALESCE(p_match_reasons, '[]'::jsonb), COALESCE(p_field_choices, '[]'::jsonb),
        v_copied, v_moved, v_intersections, v_positions, auth.uid()
    );

    RETURN jsonb_build_object(
        'survivorId', p_survivor_id,
        'retiredId', p_retired_id,
        'attributesCopied', v_copied,
        'relationshipsMoved', v_moved,
        'intersectionsMoved', v_intersections,
        'positionsMoved', v_positions
    );
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.reassert_value(p_row golden_master.entity_attribute_values)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_id UUID;
BEGIN
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, source_value_id,
        golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
        golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to,
        precedence_rank, confidence_score, is_manual_override, override_reason,
        competing_values, metadata, period_grain, statement_basis, load_batch_id,
        last_received_at
    ) VALUES (
        p_row.entity_id, entity_instances.record_client_id(p_row.entity_id), p_row.attribute_id, p_row.source_id, p_row.source_value_id,
        p_row.golden_value, p_row.golden_value_jsonb, p_row.golden_value_numeric, p_row.golden_value_date,
        p_row.golden_value_timestamp, p_row.golden_value_boolean,
        p_row.valid_from, p_row.valid_to,
        p_row.precedence_rank, p_row.confidence_score, p_row.is_manual_override, p_row.override_reason,
        p_row.competing_values,
        COALESCE(p_row.metadata, '{}'::jsonb) || jsonb_build_object('reasserted_from', p_row.id),
        p_row.period_grain, p_row.statement_basis, p_row.load_batch_id,
        p_row.last_received_at
    )
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.write_derived_slices(p_entity_id uuid, p_attribute_id uuid, p_slices jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_source UUID;
    v_rank INTEGER;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
    v_ts TIMESTAMPTZ := clock_timestamp();
    v_start DATE;
    v_end DATE;
    v_before JSONB;
    v_desired JSONB := '[]'::jsonb;
    v_old RECORD;
    v_slice JSONB;
    v_value NUMERIC;
    v_text TEXT;
BEGIN
    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = 'DERIVED';

    IF v_source IS NULL THEN
        RAISE EXCEPTION 'DERIVED source is not registered';
    END IF;

    SELECT MIN((slice->>'valid_from')::DATE), MAX((slice->>'valid_to')::DATE)
      INTO v_start, v_end
    FROM jsonb_array_elements(COALESCE(p_slices, '[]'::jsonb)) AS slice;

    IF v_start IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT COALESCE(jsonb_agg(
               CASE
                   WHEN eav.golden_value_numeric IS NULL AND eav.golden_value IS NOT NULL THEN
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'text', eav.golden_value)
                   ELSE
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'value', eav.golden_value_numeric)
               END
               ORDER BY eav.valid_from, eav.valid_to
           ), '[]'::jsonb)
      INTO v_before
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = p_entity_id
      AND eav.attribute_id = p_attribute_id
      AND eav.source_id = v_source
      AND eav.system_to = v_open
      AND eav.valid_to >= v_start
      AND eav.valid_from <= v_end;

    FOR v_old IN
        SELECT valid_from, valid_to, golden_value, golden_value_numeric
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'text', v_slice->>'text'
            ));
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'value', (v_slice->>'value')::NUMERIC
            ));
        END IF;
    END LOOP;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'valid_from', item->>'valid_to'), '[]'::jsonb)
      INTO v_desired
    FROM jsonb_array_elements(v_desired) AS item;

    IF v_before = v_desired THEN
        RETURN FALSE;
    END IF;

    FOR v_old IN
        SELECT *
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_ts
        WHERE id = v_old.id;

        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_old.valid_from, v_start - 1, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;

        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_end + 1, v_old.valid_to, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_text := v_slice->>'text';
            v_value := NULL;
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_value := (v_slice->>'value')::NUMERIC;
            v_text := v_value::TEXT;
        ELSE
            CONTINUE;
        END IF;
        INSERT INTO golden_master.entity_attribute_values (
            entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
            valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
        ) VALUES (
            p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_text, v_value,
            (v_slice->>'valid_from')::DATE, (v_slice->>'valid_to')::DATE,
            v_ts, v_open, v_rank, FALSE
        );
    END LOOP;

    -- A calculated value has one source. The preference trigger only marks open rows, so the
    -- closed periods written above are marked here. Without this, history reads back blank.
    PERFORM set_config('golden_master.resolving', '1', true);
    UPDATE golden_master.entity_attribute_values eav
    SET golden_source_id = v_source, resolved_at = now()
    WHERE eav.entity_id = p_entity_id AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
      AND eav.system_to = v_open AND eav.golden_source_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values other
          WHERE other.entity_id = p_entity_id AND other.attribute_id = p_attribute_id
            AND other.system_to = v_open AND other.source_id <> v_source
      );
    PERFORM set_config('golden_master.resolving', '0', true);

    -- A covenant has the borrower's certificate beside the calculation. While the
    -- calculation is the current golden value, its past periods are golden too,
    -- unless another source claims the golden value for part of that period.
    IF EXISTS (
        SELECT 1 FROM metadata_register.calc_definitions cd
        WHERE cd.attribute_id = p_attribute_id AND cd.calc_kind = 'DEFINITION'
    ) THEN
        PERFORM set_config('golden_master.resolving', '1', true);
        UPDATE golden_master.entity_attribute_values eav
        SET golden_source_id = v_source, resolved_at = now()
        WHERE eav.entity_id = p_entity_id AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
          AND eav.system_to = v_open AND eav.valid_to <> DATE '9999-12-31'
          AND eav.golden_source_id IS DISTINCT FROM v_source
          AND EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values latest
              WHERE latest.entity_id = p_entity_id AND latest.attribute_id = p_attribute_id
                AND latest.system_to = v_open AND latest.valid_to = DATE '9999-12-31'
                AND latest.golden_source_id = v_source
          )
          AND NOT EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values other
              WHERE other.entity_id = p_entity_id AND other.attribute_id = p_attribute_id
                AND other.system_to = v_open AND other.source_id <> v_source
                AND other.golden_source_id = other.source_id
                AND other.valid_from <= eav.valid_to AND other.valid_to >= eav.valid_from
          );
        PERFORM set_config('golden_master.resolving', '0', true);
    END IF;

    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION compliance.write_proforma_value(p_entity_id uuid, p_attribute_code text, p_value text, p_as_of_date date, p_knowledge_date timestamp with time zone, p_source_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'compliance', 'golden_master', 'metadata_register', 'entity_instances', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_data_type TEXT;
    v_numeric NUMERIC := NULL;
    v_date DATE := NULL;
    v_boolean BOOLEAN := NULL;
BEGIN
    SELECT id, data_type INTO v_attribute_id, v_data_type
    FROM metadata_register.attribute_register
    WHERE attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RETURN FALSE;
    END IF;

    IF v_data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN
        BEGIN
            v_numeric := p_value::NUMERIC;
        EXCEPTION WHEN OTHERS THEN
            v_numeric := NULL;
        END;
    ELSIF v_data_type = 'DATE' AND p_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN
        v_date := p_value::DATE;
    ELSIF v_data_type = 'BOOLEAN' THEN
        v_boolean := lower(p_value) IN ('true', 't', '1', 'yes');
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, system_from, system_to, precedence_rank, metadata
    ) VALUES (
        p_entity_id, entity_instances.record_client_id(p_entity_id), v_attribute_id, p_source_id, p_source_id, p_value,
        v_numeric, v_date, v_boolean,
        p_as_of_date, DATE '9999-12-31',
        p_knowledge_date - INTERVAL '1 second', TIMESTAMPTZ '9999-12-31 23:59:59+00',
        100, '{"proforma":true}'::JSONB
    );
    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.write_value(p_entity_id uuid, p_attribute_id uuid, p_source_id uuid, p_valid_from date, p_value jsonb, p_valid_to date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_open_d CONSTANT DATE := '9999-12-31';
    v_now TIMESTAMPTZ := now();
    v_new golden_master.entity_attribute_values;
    v_to DATE := p_valid_to;
    v_grain TEXT := NULLIF(p_value ->> 'period_grain', '');
    v_basis TEXT := NULLIF(p_value ->> 'statement_basis', '');
    v_rank INTEGER;
    v_row golden_master.entity_attribute_values;
    v_retired UUID[] := ARRAY[]::UUID[];
    v_id UUID;
BEGIN
    IF p_entity_id IS NULL OR p_attribute_id IS NULL OR p_source_id IS NULL THEN
        RAISE EXCEPTION 'A value needs a record, an attribute and a source' USING ERRCODE = '22023';
    END IF;
    IF p_valid_from IS NULL THEN
        RAISE EXCEPTION 'A value needs the date it takes effect' USING ERRCODE = '22023';
    END IF;

    -- One writer at a time per record, attribute and source, so two people
    -- saving at once cannot both leave a current row.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(p_entity_id::TEXT || '|' || p_attribute_id::TEXT || '|' || p_source_id::TEXT, 0)
    );

    IF v_to IS NULL THEN
        SELECT min(e.valid_from) - 1 INTO v_to
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from > p_valid_from;
        v_to := COALESCE(v_to, v_open_d);
    END IF;
    IF v_to < p_valid_from THEN
        RAISE EXCEPTION 'A value cannot end (%) before it starts (%)', v_to, p_valid_from USING ERRCODE = '22023';
    END IF;

    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from <= v_to
          AND e.valid_to >= p_valid_from
        ORDER BY e.valid_from
        FOR UPDATE
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_now
        WHERE id = v_row.id;
        v_retired := v_retired || v_row.id;

        -- The part of the row before the new period stays current, received when the row was.
        IF v_row.valid_from < p_valid_from THEN
            v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
            v_row.valid_to := p_valid_from - 1;
            PERFORM golden_master.reassert_value(v_row);
        END IF;
    END LOOP;

    -- The part of a retired row after the new period stays current too. Read
    -- the rows again: the loop above changed v_row for the earlier part.
    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.id = ANY (v_retired)
          AND e.valid_to > v_to
    LOOP
        v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
        v_row.valid_from := v_to + 1;
        PERFORM golden_master.reassert_value(v_row);
    END LOOP;

    -- No value: the source has none for the period. Nothing new is written.
    IF p_value IS NULL THEN
        RETURN NULL;
    END IF;

    v_new := jsonb_populate_record(NULL::golden_master.entity_attribute_values, p_value);
    v_rank := v_new.precedence_rank;
    IF v_rank IS NULL THEN
        SELECT s.precedence_rank INTO v_rank FROM entity_instances.source_registry s WHERE s.id = p_source_id;
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, source_value_id,
        golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
        golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to,
        precedence_rank, confidence_score, is_manual_override, override_reason,
        metadata, period_grain, statement_basis, load_batch_id
    ) VALUES (
        p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, p_source_id, v_new.source_value_id,
        v_new.golden_value, v_new.golden_value_jsonb, v_new.golden_value_numeric, v_new.golden_value_date,
        v_new.golden_value_timestamp, v_new.golden_value_boolean,
        p_valid_from, v_to,
        COALESCE(v_rank, 100), v_new.confidence_score, COALESCE(v_new.is_manual_override, FALSE), v_new.override_reason,
        COALESCE(v_new.metadata, '{}'::jsonb), v_grain, v_basis, v_new.load_batch_id
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$function$;

CREATE OR REPLACE VIEW public.entity_attribute_values WITH (security_invoker = on) AS
 SELECT id,
    entity_id,
    attribute_id,
    source_id,
    source_value_id,
    golden_value,
    golden_value_jsonb,
    golden_value_numeric,
    golden_value_date,
    golden_value_timestamp,
    golden_value_boolean,
    valid_from,
    valid_to,
    system_from,
    system_to,
    precedence_rank,
    confidence_score,
    is_manual_override,
    override_reason,
    competing_values,
    resolution_rule_applied,
    metadata,
    created_at,
    created_by,
    updated_by,
    golden_source_id,
    resolution_version,
    resolved_at,
    period_grain,
    statement_basis,
    last_received_at,
    golden_master.received_at(id, last_received_at) AS received_at,
    client_id
   FROM golden_master.entity_attribute_values;
