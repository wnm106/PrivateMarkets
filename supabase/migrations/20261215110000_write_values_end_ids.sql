-- golden_master.write_values answers one entry per item: the new row id, or JSON null for an item that
-- ends a value. It appended to_jsonb(v_id), which is SQL null for an end, and jsonb || NULL is NULL, so a
-- call with an end in it answered NULL and callers read it as nothing saved, though every write was applied.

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
        v_ids := v_ids || jsonb_build_array(v_id);
    END LOOP;
    RETURN v_ids;
END;
$$;
COMMENT ON FUNCTION golden_master.write_values(JSONB) IS
    'Applies a list of golden_master.write_value calls in order, in one transaction. An item with no value ends that source''s value from its date. Answers the new row id per item, null for an end.';

REVOKE ALL ON FUNCTION golden_master.write_values(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION golden_master.write_values(JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
