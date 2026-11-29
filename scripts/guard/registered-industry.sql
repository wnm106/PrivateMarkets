-- Industry values that are not a code on the industry list.
--
-- A borrower's industry is its issuer's MOODYS_INDUSTRY_CODE, on the reference list the attribute is
-- registered against (packages/graphql/src/lib/industry.ts). Reports, surfaces and the assistant group by it,
-- so a value off the list would show a classification nobody registered. A feed refuses one; this catches a
-- migration or a seed, which write rows directly. npm run guard:db fails when it returns a row.
SELECT me.domain_code,
       me.entity_code,
       v.golden_value
FROM golden_master.entity_attribute_values v
JOIN metadata_register.attribute_register a ON a.id = v.attribute_id
JOIN entity_instances.master_entities me ON me.id = v.entity_id AND me.is_active
WHERE a.attribute_code = 'MOODYS_INDUSTRY_CODE'
  AND v.system_to > NOW()
  AND coalesce(v.golden_value, '') <> ''
  AND NOT EXISTS (
      SELECT 1
      FROM metadata_register.reference_lists l
      JOIN metadata_register.reference_list_values rv ON rv.list_id = l.id
      WHERE l.list_code = a.reference_list_code
        AND rv.value_code = v.golden_value
  )
ORDER BY me.entity_code;
