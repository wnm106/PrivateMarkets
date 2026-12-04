-- The share of a fund's unfunded borrower commitments it holds in reserve.
--
-- The Operations hub's Cash ladder takes this share of each fund's unfunded commitments
-- (undrawn delayed draw and revolver amounts) out of net liquidity, period by period, as
-- the commitments are drawn down. A fund with unfunded commitments and no share set is
-- flagged on the ladder, not assumed.

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
VALUES (
    'FUND_UNFUNDED_RESERVE_PCT', 'Unfunded Reserve', 'PERCENTAGE',
    'Share of the fund''s unfunded borrower commitments held in reserve: cash or capacity kept back so every undrawn delayed draw and revolver can be funded. The cash ladder takes it out of net liquidity.',
    'FUND', NULL, FALSE, FALSE, 100,
    'Liquidity', 22, TRUE, TRUE,
    TRUE, 'VALID_TIME', 'NONE'
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_time_varying = EXCLUDED.is_time_varying,
    time_dimension = EXCLUDED.time_dimension,
    aggregation_type = EXCLUDED.aggregation_type
-- A field of the same code on another record type is someone else's: never move it.
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = 'FUND_STANDARD'
WHERE a.attribute_code = 'FUND_UNFUNDED_RESERVE_PCT'
ON CONFLICT (template_id, attribute_id) DO NOTHING;
