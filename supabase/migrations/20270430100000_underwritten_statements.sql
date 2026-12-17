-- Our underwritten case for a borrower, kept as statements.
--
-- A borrower's statements were Actual, Budget or Forecast. Actual is what the
-- borrower reported; Budget and Forecast are the borrower's own plans. The case
-- we underwrote the loan on (the underwriting model behind the IC memo) had
-- nowhere to live, so a deal's Financials tab could not set what happened
-- against what we expected.
--
--   STATEMENT_BASIS UNDERWRITTEN  A statement of our underwritten case for the
--                                 quarter. It is a plan: linked to its issuer by
--                                 STATEMENT_PLAN_ISSUER, so every reader of
--                                 reported statements (covenant tests, the
--                                 borrower review) leaves it out, and the
--                                 forecast reader takes only FORECAST.
--   STATEMENT_CASE_DATE           The day the case was set, such as the IC
--                                 approval. Optional; on any statement.
--
-- One case per quarter: the statement key is issuer, period end, period type and
-- basis. Re-underwriting loads new figures onto the same statements, so the
-- latest case is the one in force, and a Known date before it reads the case as
-- it stood then. Lists and fields only; no records. Safe to run again.

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, 'UNDERWRITTEN', 'Underwritten', 4, '["Underwriting", "Underwriting case", "IC case", "Lender case", "Base case"]'::jsonb
FROM metadata_register.reference_lists rl
WHERE rl.list_code = 'STATEMENT_BASIS'
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

UPDATE metadata_register.reference_lists
SET description = 'Whether a statement is as reported, the borrower''s budget or forecast, or our underwritten case'
WHERE list_code = 'STATEMENT_BASIS';

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

UPDATE metadata_register.attribute_register
SET description = 'Actual for the statement as reported, Budget or Forecast for the borrower''s plan, or Underwritten for our underwriting case. Part of the statement''s key, with its issuer, period end and period type. A budget, forecast or underwritten statement is linked to its issuer as a plan (STATEMENT_PLAN_ISSUER), so readers of reported statements leave it out.'
WHERE attribute_code = 'STATEMENT_BASIS';

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES (
    'STATEMENT_CASE_DATE', 'Case date', 'DATE',
    'The day an underwritten case was set, such as its IC approval. The deal''s Financials tab names the case by it. Re-underwriting loads a later date with the new figures.',
    'STATEMENT_PERIOD',
    NULL, FALSE, FALSE, 100,
    'Period', 93, TRUE, TRUE,
    FALSE, 'NONE'
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = 'STATEMENT_PERIOD'
WHERE a.attribute_code = 'STATEMENT_CASE_DATE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

UPDATE metadata_register.relationship_types
SET description = 'A budget, forecast or underwritten case for a quarter of the borrower, kept apart from its reported statements'
WHERE relationship_code = 'STATEMENT_PLAN_ISSUER';

NOTIFY pgrst, 'reload schema';
