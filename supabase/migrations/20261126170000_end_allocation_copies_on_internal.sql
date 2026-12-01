-- The allocation's saved amounts were hidden by copies of themselves.
--
-- 20261105120000_nav_rec_source_backfill copied each position's MARKET_VALUE
-- onto the INTERNAL source for NAV reconciliation. It also copied the deal
-- allocation's proposals, whose amounts the allocation engine writes. INTERNAL
-- outranks the allocation's own sources, so from then on every read of those
-- positions (the allocation grid, its read-back after a save, the compliance
-- rules) took the copied amount, and no later save could change what was shown.
--
-- A proposal's amount belongs to the allocation, not to the internal book. The
-- copies, marked {"navRecBackfill": true, "fromSource": "ALLOCATION_ENGINE"},
-- are ended through golden_master.write_value from the day each starts, so the
-- source has no value on those positions at any date. The rows stay as past
-- knowledge: a read at a knowledge date before this sees what it saw then.
-- A record, attribute and source with any other current INTERNAL row is left
-- alone, so nothing but a copy is ended.
--
-- guard: data-migration Ends INTERNAL copies of allocation proposal amounts that a 2026-11-05 backfill made, which hid every later allocation save.

DO $$
DECLARE
    v_copy RECORD;
    v_ended INT := 0;
BEGIN
    FOR v_copy IN
        WITH copies AS (
            SELECT v.entity_id, v.attribute_id, v.source_id, v.valid_from
            FROM golden_master.entity_attribute_values v
            WHERE v.system_to = '9999-12-31 23:59:59+00'
              AND v.metadata ->> 'navRecBackfill' = 'true'
              AND v.metadata ->> 'fromSource' = 'ALLOCATION_ENGINE'
        )
        SELECT DISTINCT c.entity_id, c.attribute_id, c.source_id, c.valid_from
        FROM copies c
        WHERE NOT EXISTS (
            SELECT 1
            FROM golden_master.entity_attribute_values o
            WHERE o.entity_id = c.entity_id
              AND o.attribute_id = c.attribute_id
              AND o.source_id = c.source_id
              AND o.system_to = '9999-12-31 23:59:59+00'
              AND NOT (o.metadata ->> 'navRecBackfill' = 'true' AND o.metadata ->> 'fromSource' = 'ALLOCATION_ENGINE')
        )
        ORDER BY c.entity_id, c.attribute_id, c.valid_from DESC
    LOOP
        PERFORM golden_master.write_value(v_copy.entity_id, v_copy.attribute_id, v_copy.source_id, v_copy.valid_from, NULL);
        v_ended := v_ended + 1;
    END LOOP;
    RAISE NOTICE 'Ended % copied allocation amount(s) on the INTERNAL source', v_ended;
END;
$$;
