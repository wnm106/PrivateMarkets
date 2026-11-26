-- A feed load writes the value changes it decided on in one call per chunk,
-- not one call per value.
--
-- Measured on the hosted database (apps/web/scripts/measure-import-scale.ts): a
-- 1,000-row position file loaded a second time made 7,362 calls to note that
-- an unchanged value was received again and 210 calls to supersede_value. At
-- about 58 ms a call they took 445 of the load's 482 seconds. A 30,000-row
-- file would take hours.
--
-- golden_master.apply_value_changes takes the changes in the order the loader
-- decided them:
--   {"op": "touch", "id": ..., "at": ...}      the value was received again: only
--                                              last_received_at moves, in place,
--                                              as the loader did before
--   {"op": "supersede", "id": ..., "patch": {...}}
--                                              golden_master.supersede_value, the
--                                              bi-temporal copy, unchanged
-- An item may give "ref": n in place of "id": the row item n of this call
-- wrote. A value replaced and then closed by a later period of the same load
-- chains that way. One item failing does not stop the rest: each item answers
-- {"id": <the row that is current now>} or {"error": <message>}, in order.
--
-- Touches named by id go in one UPDATE, ahead of the rest, which keeps the
-- load's order (a touch that follows a supersede of the same row comes as a
-- ref). Only last_received_at moves, so the preference triggers stand aside
-- for them through golden_master.resolving, as they do for
-- resolve_current_preference. Measured in a rolled-back transaction: 250
-- supersedes took about 2.5 s and touches 1 to 8 ms each in the database, so
-- the loader sends 250 changes a call, inside the API's 8 second limit.
--
-- It changes rows only through supersede_value and the in-place touch, so the
-- bi-temporal rules stay in one place. It runs as the caller, like
-- supersede_value, so row security applies.

CREATE OR REPLACE FUNCTION golden_master.apply_value_changes(
    p_items JSONB,
    p_load_batch_id UUID DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = golden_master, pg_temp
AS $$
DECLARE
    v_count INT;
    v_item JSONB;
    v_position INT;
    v_rows UUID[];
    v_answers JSONB[];
    v_done BOOLEAN[];
    v_target UUID;
    v_row UUID;
    v_error TEXT;
    v_resolving TEXT;
BEGIN
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'apply_value_changes takes an array of changes' USING ERRCODE = '22023';
    END IF;
    v_count := jsonb_array_length(p_items);
    IF v_count = 0 THEN
        RETURN '[]'::jsonb;
    END IF;
    v_rows := array_fill(NULL::UUID, ARRAY[v_count]);
    v_answers := array_fill(NULL::JSONB, ARRAY[v_count]);
    v_done := array_fill(FALSE, ARRAY[v_count]);

    -- Touches that name their row by id, in one statement. Only last_received_at
    -- moves, which no input of preference_decision reads, so the golden source
    -- cannot change: the preference triggers stand aside the way they do while
    -- resolve_current_preference stamps rows, and the setting is put back.
    -- Running these first keeps the load's order: a touch that follows a
    -- supersede of the same row comes as a ref and waits for it below. If the
    -- statement fails, the loop below makes each touch on its own, so an error
    -- is reported against its change.
    BEGIN
        v_resolving := current_setting('golden_master.resolving', true);
        PERFORM set_config('golden_master.resolving', '1', true);
        WITH touched AS (
            SELECT (e.value->>'id')::UUID AS id,
                   max(COALESCE((e.value->>'at')::TIMESTAMPTZ, now())) AS received_at
            FROM jsonb_array_elements(p_items) e
            WHERE e.value->>'op' = 'touch' AND NOT e.value ? 'ref' AND e.value->>'id' IS NOT NULL
            GROUP BY 1
        )
        UPDATE golden_master.entity_attribute_values v
        SET last_received_at = touched.received_at
        FROM touched
        WHERE v.id = touched.id;
        PERFORM set_config('golden_master.resolving', COALESCE(v_resolving, ''), true);
        -- One pass over the array: reading p_items->n in a loop would unpack the whole array each time.
        FOR v_item, v_position IN SELECT e.value, e.ordinality::INT - 1 FROM jsonb_array_elements(p_items) WITH ORDINALITY e LOOP
            IF v_item->>'op' = 'touch' AND NOT v_item ? 'ref' AND v_item->>'id' IS NOT NULL THEN
                v_rows[v_position + 1] := (v_item->>'id')::UUID;
                v_answers[v_position + 1] := jsonb_build_object('id', v_item->>'id');
                v_done[v_position + 1] := TRUE;
            END IF;
        END LOOP;
    EXCEPTION WHEN OTHERS THEN
        -- Rolled back with its settings; every touch goes through the loop.
        NULL;
    END;

    -- Everything else, in order.
    FOR v_item, v_position IN SELECT e.value, e.ordinality::INT - 1 FROM jsonb_array_elements(p_items) WITH ORDINALITY e LOOP
        CONTINUE WHEN v_done[v_position + 1];
        v_row := NULL;
        v_error := NULL;
        BEGIN
            IF v_item ? 'ref' THEN
                IF (v_item->>'ref')::INT >= v_position THEN
                    RAISE EXCEPTION 'Change % refers to change %, which comes after it', v_position, v_item->>'ref' USING ERRCODE = '22023';
                END IF;
                v_target := v_rows[(v_item->>'ref')::INT + 1];
                IF v_target IS NULL THEN
                    RAISE EXCEPTION 'Change % refers to change %, which wrote no row', v_position, v_item->>'ref' USING ERRCODE = '22023';
                END IF;
            ELSE
                v_target := (v_item->>'id')::UUID;
                IF v_target IS NULL THEN
                    -- The loader sends no id when the change this one builds on failed in an earlier call.
                    RAISE EXCEPTION 'Change % has no row to change, because the change it builds on failed', v_position USING ERRCODE = '22023';
                END IF;
            END IF;

            CASE v_item->>'op'
                WHEN 'touch' THEN
                    v_resolving := current_setting('golden_master.resolving', true);
                    PERFORM set_config('golden_master.resolving', '1', true);
                    UPDATE golden_master.entity_attribute_values
                    SET last_received_at = COALESCE((v_item->>'at')::TIMESTAMPTZ, now())
                    WHERE id = v_target;
                    PERFORM set_config('golden_master.resolving', COALESCE(v_resolving, ''), true);
                    v_row := v_target;
                WHEN 'supersede' THEN
                    v_row := golden_master.supersede_value(v_target, v_item->'patch', p_load_batch_id);
                ELSE
                    RAISE EXCEPTION 'Unknown change "%"', v_item->>'op' USING ERRCODE = '22023';
            END CASE;
        EXCEPTION WHEN OTHERS THEN
            -- The failed change rolls back with its settings.
            v_error := SQLERRM;
            v_row := NULL;
        END;
        v_rows[v_position + 1] := v_row;
        v_answers[v_position + 1] := CASE WHEN v_error IS NULL THEN jsonb_build_object('id', v_row) ELSE jsonb_build_object('error', v_error) END;
    END LOOP;

    RETURN to_jsonb(v_answers);
END;
$$;

COMMENT ON FUNCTION golden_master.apply_value_changes(JSONB, UUID) IS
    'Applies a feed load''s value changes in order: touch (received again) and supersede (through supersede_value). An item can refer to the row an earlier item wrote. Answers each item with the current row id or its error.';

REVOKE ALL ON FUNCTION golden_master.apply_value_changes(JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.apply_value_changes(JSONB, UUID) TO authenticated, service_role;

-- The loader calls apply_value_changes through PostgREST.
NOTIFY pgrst, 'reload schema';
