-- The covenant rules write each statement period's target from its limit.
--
-- Run after 20261218110000_covenant_targets_from_limits. Each covenant rule's
-- version metadata gets target_from: the statement's covenant limit attribute
-- (the version's hard_limit_attribute_code) and the warning share (its
-- soft_limit_factor; blank for the minimums, which have no warning level).
-- That is the mapping supabase/seed/explicit_rule_targets.sql used once on
-- 2026-12-04; from now on a statement's targets are written whenever its
-- limits are stored (compliance.write_targets_from_record).
--
-- Then every statement period holding a limit gets its targets, which covers
-- the quarters loaded since 2026-12-04 and the quarters not yet ended (they are
-- scored once their quarter end passes). A row already there with the same
-- numbers is left alone. Safe to run again.

DO $targets$
DECLARE
    v_versions INT;
    v_record RECORD;
    v_written INT := 0;
BEGIN
    UPDATE compliance.rule_versions v
    SET metadata = COALESCE(v.metadata, '{}'::jsonb) || jsonb_build_object(
            'target_from', jsonb_strip_nulls(jsonb_build_object(
                'attribute', v.hard_limit_attribute_code,
                'warning_share', v.soft_limit_factor
            ))
        )
    FROM compliance.rules r
    WHERE r.id = v.rule_id
      AND r.rule_code IN ('COV_NET_LEVERAGE', 'COV_TOTAL_LEVERAGE', 'COV_INTEREST_COVERAGE', 'COV_FIXED_CHARGE', 'COV_LIQUIDITY')
      AND v.hard_limit_attribute_code IS NOT NULL
      AND v.system_to > now()
      AND v.metadata->'target_from' IS DISTINCT FROM jsonb_strip_nulls(jsonb_build_object(
                'attribute', v.hard_limit_attribute_code,
                'warning_share', v.soft_limit_factor
            ));
    GET DIAGNOSTICS v_versions = ROW_COUNT;

    FOR v_record IN
        SELECT DISTINCT e.entity_id
        FROM golden_master.entity_attribute_values e
        JOIN metadata_register.attribute_register a ON a.id = e.attribute_id
        WHERE a.attribute_code IN (
                SELECT DISTINCT rv.metadata #>> '{target_from,attribute}'
                FROM compliance.rule_versions rv
                WHERE rv.metadata ? 'target_from'
            )
          AND e.system_to = golden_master.open_system_to()
          AND e.golden_value_numeric IS NOT NULL
    LOOP
        v_written := v_written + compliance.write_targets_from_record(
            v_record.entity_id, NULL,
            'supabase/seed/covenant_targets_from_limits.sql, for statements loaded after targets became explicit');
    END LOOP;

    RAISE NOTICE 'covenant_targets_from_limits: % rule versions marked, % targets written or updated', v_versions, v_written;
END
$targets$;
