-- A fund's tolerance for income from positions.
--
-- The NAV reconciliation now works out the interest and PIK income a fund's positions should have earned over
-- the period at their own par and terms, and compares it with the statement of operations (income-check.ts,
-- docs/NAV_PACK.md). A difference beyond this share of the expected figure, and above $5,000, is a review item
-- on the Marks and accruals tab. Blank is 5.
--
-- Metadata only: one fund attribute, on the fund templates as the other close settings are. No record changes.

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES (
    'FUND_INCOME_TOLERANCE_PCT', 'Income Tolerance', 'PERCENTAGE',
    'How far interest and PIK income in the statements may sit from what the positions should have earned at their own terms before it is a review item. Blank is 5.',
    'FUND', NULL, FALSE, FALSE, 100,
    'Close', 5, TRUE, TRUE,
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
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code
WHERE a.domain_code = 'FUND' AND a.attribute_code = 'FUND_INCOME_TOLERANCE_PCT'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
