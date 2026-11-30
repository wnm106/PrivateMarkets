-- A save writes its values in one call, and ending a value is done by write_value.
--
-- Measured on the hosted database: committing a deal allocation that changed 15
-- amounts sent 36 write_value calls and ended 30 values, each end four requests
-- from the application (read the rows, read their receipts, insert the earlier
-- part, close the row). With 8 in flight a write took 150 to 700 ms, and the
-- save took about 15 seconds.
--
-- 1. golden_master.write_value with p_value NULL ends the source's value from
--    p_valid_from, until its next later value: the rows it covers stop being
--    current knowledge and their part before the date is written again, exactly
--    as a write does, without a new row. It returns NULL. This replaces the
--    application's own end (endGoldenValue), so a value is changed and ended by
--    one function.
-- 2. The parts of a row that write_value keeps carry the row's latest receipt
--    (golden_master.received_at), as supersede_value and the application's end
--    already did. A write no longer loses when a value was last received.
-- 3. golden_master.write_values applies a list of writes and ends in order, in
--    one call and one transaction: all of them or none. Each item is
--      {"entity_id", "attribute_id", "source_id", "valid_from",
--       "value": {...} | null, "valid_to": date | null}
--    and the answer is the new row id for each item (null for an end).
--
-- Both run as the caller, so row security decides as before.

CREATE OR REPLACE FUNCTION golden_master.write_value(
    p_entity_id UUID,
    p_attribute_id UUID,
    p_source_id UUID,
    p_valid_from DATE,
    p_value JSONB,
    p_valid_to DATE DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SET search_path = golden_master, pg_temp
AS $$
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
        entity_id, attribute_id, source_id, source_value_id,
        golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
        golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to,
        precedence_rank, confidence_score, is_manual_override, override_reason,
        metadata, period_grain, statement_basis, load_batch_id
    ) VALUES (
        p_entity_id, p_attribute_id, p_source_id, v_new.source_value_id,
        v_new.golden_value, v_new.golden_value_jsonb, v_new.golden_value_numeric, v_new.golden_value_date,
        v_new.golden_value_timestamp, v_new.golden_value_boolean,
        p_valid_from, v_to,
        COALESCE(v_rank, 100), v_new.confidence_score, COALESCE(v_new.is_manual_override, FALSE), v_new.override_reason,
        COALESCE(v_new.metadata, '{}'::jsonb), v_grain, v_basis, v_new.load_batch_id
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

COMMENT ON FUNCTION golden_master.write_value(UUID, UUID, UUID, DATE, JSONB, DATE) IS
    'Records a source''s value for a period as current knowledge, keeping every other date''s value and every earlier knowledge date''s answer. With p_value NULL it ends the source''s value from p_valid_from until its next later value, and returns NULL. The one way application code should change or end a golden value.';

CREATE OR REPLACE FUNCTION golden_master.write_values(p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = golden_master, pg_temp
AS $$
DECLARE
    v_item JSONB;
    v_position INT;
    v_ids JSONB := '[]'::jsonb;
    v_id UUID;
BEGIN
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'write_values takes an array of writes' USING ERRCODE = '22023';
    END IF;
    FOR v_item, v_position IN SELECT e.value, e.ordinality::INT FROM jsonb_array_elements(p_items) WITH ORDINALITY e LOOP
        BEGIN
            v_id := golden_master.write_value(
                (v_item->>'entity_id')::UUID,
                (v_item->>'attribute_id')::UUID,
                (v_item->>'source_id')::UUID,
                (v_item->>'valid_from')::DATE,
                CASE WHEN jsonb_typeof(v_item->'value') = 'object' THEN v_item->'value' END,
                NULLIF(v_item->>'valid_to', '')::DATE
            );
        EXCEPTION WHEN OTHERS THEN
            -- Say which write failed; the whole call rolls back.
            RAISE EXCEPTION 'Value % of %: %', v_position, jsonb_array_length(p_items), SQLERRM USING ERRCODE = SQLSTATE;
        END;
        v_ids := v_ids || to_jsonb(v_id);
    END LOOP;
    RETURN v_ids;
END;
$$;

COMMENT ON FUNCTION golden_master.write_values(JSONB) IS
    'Applies a list of golden_master.write_value calls in order, in one transaction. An item with no value ends that source''s value from its date. Answers the new row id per item, null for an end.';

REVOKE ALL ON FUNCTION golden_master.write_values(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.write_values(JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
