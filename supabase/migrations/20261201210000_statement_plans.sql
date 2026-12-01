-- Budgets and forecasts as statements of their own.
--
-- A borrower's package reports its quarters and also forecasts the next ones,
-- and often sets them against budget. Until now a forecast quarter could only
-- be filed as a statement of the issuer, the same link a reported quarter has,
-- so it read as reported, and the reported quarter that arrived later landed
-- on the forecast's record.
--
-- A budget or forecast quarter is now a statement of its own:
--
--   STATEMENT_PLAN_BASIS     on the statement: BUDGET or FORECAST. A reported
--                            quarter does not carry it.
--   STATEMENT_PLAN_ISSUER    links the plan statement to its issuer. It is not
--                            STATEMENT_ISSUER, so every reader of a borrower's
--                            reported statements (the statement book, the
--                            covenant tests, the borrower review) leaves plans
--                            out without a change.
--
-- STATEMENT_ISSUER stays the required parent of a statement. A plan statement
-- meets that rule through its plan link: the rule counts any link to an issuer
-- (20261124090000_required_parents.sql).
--
-- The file import reads which link a column makes from the mapping, so a
-- package's forecast columns load as plans and its quarters as reported.

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES (
    'STATEMENT_PLAN_BASIS', 'Plan Basis', 'STRING',
    'BUDGET or FORECAST when the statement is a plan for the quarter, not the quarter as reported. A reported statement leaves it blank. Plans are linked to their issuer as a plan (STATEMENT_PLAN_ISSUER), so readers of reported statements leave them out.',
    'STATEMENT_PERIOD',
    NULL, FALSE, FALSE, 100,
    'Period', 92, TRUE, TRUE,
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
WHERE a.attribute_code = 'STATEMENT_PLAN_BASIS'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('STATEMENT_PLAN_ISSUER', 'Plan statement of issuer', 'STATEMENT_PERIOD', 'ISSUER', 'A budget or forecast for a quarter of the borrower, kept apart from its reported statements', 'MANY_TO_ONE', FALSE)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

NOTIFY pgrst, 'reload schema';
