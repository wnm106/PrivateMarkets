-- A statement period is known by its issuer, its period end, its period type
-- and its basis.
--
-- Until now a statement's identity lived in the financial package reader's
-- own code: it looked for the issuer's statement in the same month with the
-- same basis, and the import then matched on the record code alone. A
-- statement period had no identifier, no period type, and a reported quarter
-- carried no basis at all (only budgets and forecasts did).
--
-- This makes the key data:
--
--   STATEMENT_PERIOD_TYPE  How long a period the figures cover: Month,
--                          Quarter, Year to Date, Last Twelve Months or Year.
--   STATEMENT_BASIS        Actual, Budget or Forecast, on every statement.
--                          It was STATEMENT_PLAN_BASIS, which only a budget or
--                          forecast carried; it is renamed, and its values kept.
--   STATEMENT_KEY          The record type's identifier: the issuer it is
--                          linked to, plus the period end, the period type and
--                          the basis. Required: a new statement is not made
--                          without all four.
--
-- An identifier can now name a parent as well as fields
-- (parent_domain_codes): the record it is linked to in that record type, by
-- any link between the two types. A plan statement is linked to its issuer by
-- STATEMENT_PLAN_ISSUER and a reported one by STATEMENT_ISSUER; both count.
-- is_required says a new record must give every part of the identifier.
--
-- The links stay as they are, so the readers of reported statements (the
-- statement book, covenant tests, the borrower review) are unchanged.
--
-- The existing statements get their period type and basis from
-- supabase/seed/statement_period_keys.sql. Safe to run again.

-- ============================================================
-- 1. Identifiers can name a parent, and can be required
-- ============================================================

ALTER TABLE metadata_register.entity_identifier_definitions
    ADD COLUMN IF NOT EXISTS parent_domain_codes TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS is_required BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN metadata_register.entity_identifier_definitions.parent_domain_codes IS
    'Parents that are part of the identifier, by record type: the record this one is linked to in that type, by any link between the two. Together with attribute_codes they identify the record.';
COMMENT ON COLUMN metadata_register.entity_identifier_definitions.is_required IS
    'A new record of this type is not created unless it gives every part of this identifier.';

-- ============================================================
-- 2. Lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('STATEMENT_PERIOD_TYPE', 'Statement Period Type', 'STATEMENT_PERIOD', 'How long a period a statement covers'),
    ('STATEMENT_BASIS', 'Statement Basis', 'STATEMENT_PERIOD', 'Whether a statement is as reported, a budget or a forecast')
ON CONFLICT (list_code) DO UPDATE
SET list_name = EXCLUDED.list_name,
    domain_code = EXCLUDED.domain_code,
    description = EXCLUDED.description;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.synonyms::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('STATEMENT_PERIOD_TYPE', 'MONTH', 'Month', 1, '["Monthly"]'),
    ('STATEMENT_PERIOD_TYPE', 'QUARTER', 'Quarter', 2, '["Quarterly", "QTR"]'),
    ('STATEMENT_PERIOD_TYPE', 'YTD', 'Year to Date', 3, '["Year-to-date"]'),
    ('STATEMENT_PERIOD_TYPE', 'LTM', 'Last Twelve Months', 4, '["TTM", "Trailing Twelve Months"]'),
    ('STATEMENT_PERIOD_TYPE', 'YEAR', 'Year', 5, '["Annual", "Fiscal Year", "FY"]'),
    ('STATEMENT_BASIS', 'ACTUAL', 'Actual', 1, '["Reported", "Actuals"]'),
    ('STATEMENT_BASIS', 'BUDGET', 'Budget', 2, '["Plan"]'),
    ('STATEMENT_BASIS', 'FORECAST', 'Forecast', 3, '["Projected", "Reforecast"]')
) AS v(list_code, code, label, ord, synonyms) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

-- ============================================================
-- 3. Fields
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

-- The plan basis becomes the basis of every statement. Renamed in place, so its values stay.
UPDATE metadata_register.attribute_register
SET attribute_code = 'STATEMENT_BASIS'
WHERE attribute_code = 'STATEMENT_PLAN_BASIS'
  AND NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'STATEMENT_BASIS');

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, 'REFERENCE_LIST', v.descr, 'STATEMENT_PERIOD',
       v.list, FALSE, TRUE, 100,
       'Period', v.grp, TRUE, TRUE,
       FALSE, 'NONE'
FROM (VALUES
    ('STATEMENT_PERIOD_TYPE', 'Period type', 'STATEMENT_PERIOD_TYPE', 91,
     'How long a period the figures cover: a month, a quarter, the year to date, the last twelve months or a year. Part of the statement''s key, with its issuer, period end and basis.'),
    ('STATEMENT_BASIS', 'Basis', 'STATEMENT_BASIS', 92,
     'Actual for the statement as reported, or Budget or Forecast for a plan. Part of the statement''s key, with its issuer, period end and period type. A budget or forecast is linked to its issuer as a plan (STATEMENT_PLAN_ISSUER), so readers of reported statements leave it out.')
) AS v(code, name, list, grp, descr)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    is_required = EXCLUDED.is_required,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

UPDATE metadata_register.attribute_register
SET is_required = TRUE
WHERE attribute_code = 'STATEMENT_END';

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- Required on every statement template.
INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, TRUE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = 'STATEMENT_PERIOD'
WHERE a.attribute_code IN ('STATEMENT_END', 'STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS')
ON CONFLICT (template_id, attribute_id) DO UPDATE
SET is_required = TRUE;

-- ============================================================
-- 4. The key
-- ============================================================

INSERT INTO metadata_register.entity_identifier_definitions (
    domain_code, identifier_code, identifier_name, attribute_codes, parent_domain_codes,
    is_primary, is_required, description
) VALUES (
    'STATEMENT_PERIOD', 'STATEMENT_KEY', 'Issuer, period end, period type and basis',
    ARRAY['STATEMENT_END', 'STATEMENT_PERIOD_TYPE', 'STATEMENT_BASIS'], ARRAY['ISSUER'],
    TRUE, TRUE,
    'One statement per issuer, period end, period type and basis. A file''s statement loads onto the statement on file with the same four, whatever code the file gives it.'
)
ON CONFLICT (domain_code, identifier_code) DO UPDATE
SET identifier_name = EXCLUDED.identifier_name,
    attribute_codes = EXCLUDED.attribute_codes,
    parent_domain_codes = EXCLUDED.parent_domain_codes,
    is_primary = EXCLUDED.is_primary,
    is_required = EXCLUDED.is_required,
    description = EXCLUDED.description,
    is_active = TRUE,
    updated_at = NOW();

NOTIFY pgrst, 'reload schema';
