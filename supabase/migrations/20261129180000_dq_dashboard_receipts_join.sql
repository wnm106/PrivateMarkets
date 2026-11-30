-- The data quality dashboard reads value receipts in one join.
--
-- It asked golden_master.received_at once for every value row in scope, and each
-- call descends the receipts index again. On 2026-11-29 the CASH_FLOW dashboard
-- read 5,810 value rows and touched 11,620 buffers for their receipts alone,
-- over half of the 22,169 it touched in all, from a table of 42 pages.
--
-- Joined, the receipts are read once. The date is the one received_at gives: the
-- later of the row's last_received_at and its receipt. Change the two together.
--
-- The definition is edited in place, so that this migration keeps whatever else
-- the function holds when it runs.

DO $patch$
DECLARE
  v_signature CONSTANT regprocedure := 'public.data_quality_dashboard(text, date, date, timestamptz, uuid, text[], boolean)';
  v_call CONSTANT text := 'golden_master.received_at(eav.id, eav.last_received_at)';
  v_join CONSTANT text := 'JOIN entity_instances.source_registry sr ON sr.id = eav.source_id';
  v_source text := pg_get_functiondef(v_signature);
BEGIN
  IF position('golden_master.value_receipts' IN v_source) > 0 THEN
    RETURN;
  END IF;
  -- Exactly one of each, or the function is not the one this edit was written for.
  IF (length(v_source) - length(replace(v_source, v_call, ''))) <> length(v_call)
     OR (length(v_source) - length(replace(v_source, v_join, ''))) <> length(v_join) THEN
    RAISE EXCEPTION 'data_quality_dashboard no longer reads receipts the way this migration expects';
  END IF;

  v_source := replace(v_source, v_call, 'GREATEST(eav.last_received_at, vr.received_at)');
  v_source := replace(v_source, v_join,
    v_join || E'\n    LEFT JOIN golden_master.value_receipts vr ON vr.value_id = eav.id');
  EXECUTE v_source;
END;
$patch$;
