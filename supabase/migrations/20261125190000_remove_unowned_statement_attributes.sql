-- Remove the statement attributes that belong to no entity type.
--
-- 20261106160000_statement_import_attributes registered nineteen statement lines (Cash,
-- EBITDA, Revenue, ...) with no domain_code, and placed them on the Standard Fund and
-- Standard Issuer templates. An attribute belongs to one entity type; there are no global
-- attributes. Statements now land on their own types' attributes (NAV_BS_* on NAV statements,
-- STATEMENT_* on borrower statements), and the statement template builder always registers a
-- new line on the entity type it is building for. Two of the nineteen (TOTAL_ASSETS,
-- TOTAL_LIABILITIES) were since given a type; the other seventeen never were. They hold no
-- values, and no rule, measure line, calculation, alias, identifier, match rule, precedence
-- rule or client setting refers to them. Only their template placements do.
--
-- guard: data-migration The applied migration 20261106160000 inserts these attribute rows, so a database rebuilt from migrations recreates them unless a later migration removes them; an applied migration cannot be edited.
--
-- An attribute that has gained a value or any reference since is left in place.

CREATE TEMP TABLE t_unowned ON COMMIT DROP AS
SELECT a.id, a.attribute_code
FROM metadata_register.attribute_register a
WHERE a.domain_code IS NULL
  AND a.attribute_code IN (
      'ACCRUED_EXPENSES', 'CASH', 'CASH_AND_EQUIVALENTS', 'CONTRIBUTIONS', 'COST_OF_GOODS',
      'DISTRIBUTIONS', 'EBITDA', 'GROSS_PROFIT', 'INCENTIVE_FEE', 'INTEREST_EXPENSE',
      'INVESTMENTS_AT_FAIR_VALUE', 'MANAGEMENT_FEE', 'NET_INCOME', 'OPERATING_INCOME',
      'REPORTING_CURRENCY', 'REVENUE', 'TOTAL_EQUITY'
  )
  AND NOT EXISTS (SELECT 1 FROM golden_master.entity_attribute_values v WHERE v.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM entity_instances.source_attribute_values v WHERE v.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM golden_master.intersection_attribute_values v WHERE v.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions x WHERE x.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_inputs x WHERE x.attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.attribute_aliases x WHERE x.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.client_attribute_settings x WHERE x.attribute_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.precedence_rules x WHERE x.attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.precedence_rule_conditions x WHERE x.attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register x WHERE x.weight_attribute_code = a.attribute_code OR x.controlling_attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM metadata_register.entity_identifier_definitions x WHERE a.attribute_code = ANY (x.attribute_codes))
  AND NOT EXISTS (SELECT 1 FROM metadata_register.match_rule_clauses x WHERE a.attribute_code = ANY (x.attribute_codes))
  AND NOT EXISTS (SELECT 1 FROM metadata_register.relationship_types x WHERE x.required_unless_attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM compliance.rule_conditions x WHERE x.attribute_code = a.attribute_code OR x.compare_attribute_code = a.attribute_code)
  AND NOT EXISTS (SELECT 1 FROM compliance.rule_versions x
                  WHERE a.attribute_code IN (x.numerator_attribute_code, x.denominator_attribute_code, x.group_by_attribute_code, x.hard_limit_attribute_code))
  AND NOT EXISTS (SELECT 1 FROM compliance.rule_measure_lines x
                  WHERE a.attribute_code IN (x.attribute_code, x.weight_attribute_code, x.price_attribute_code, x.pct_attribute_code));

DELETE FROM metadata_register.template_attribute_assignments x
USING t_unowned u
WHERE x.attribute_id = u.id;

DELETE FROM metadata_register.attribute_register a
USING t_unowned u
WHERE a.id = u.id;
