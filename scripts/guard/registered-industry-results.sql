-- Industry-concentration results whose group value is not a code on the industry list.
--
-- The engine snapshots group_by_value exactly as it read the obligor's industry, so a value
-- normalised onto the list, or a code renamed, after a run leaves a stale group that surfaces
-- beside the corrected one (latest_fund_board_results keeps one row per group). A migration
-- that changes an industry code must re-map these rows in the same migration; this catches one
-- that forgets. npm run guard:db fails when it returns a row.
SELECT DISTINCT r.rule_code,
                res.group_by_value
FROM compliance.rule_evaluation_results res
JOIN compliance.rules r ON r.id = res.rule_id
JOIN compliance.rule_versions rv ON rv.id = res.rule_version_id
JOIN metadata_register.attribute_register a ON a.attribute_code = rv.group_by_attribute_code
WHERE rv.group_by_attribute_code = 'MOODYS_INDUSTRY_CODE'
  AND res.group_by_value IS NOT NULL
  AND coalesce(res.group_by_value, '') <> ''
  AND NOT EXISTS (
      SELECT 1
      FROM metadata_register.reference_lists l
      JOIN metadata_register.reference_list_values rv2 ON rv2.list_id = l.id
      WHERE l.list_code = a.reference_list_code
        AND rv2.value_code = res.group_by_value
  )
ORDER BY r.rule_code, res.group_by_value;
