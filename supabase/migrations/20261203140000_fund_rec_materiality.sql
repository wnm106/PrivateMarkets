-- A fund's materiality for the reconciliation standard.
--
-- The reconciliation standard (docs/RECONCILIATION_STANDARD.md, rec-standard.ts) sets materiality at the larger
-- of the $5,000 tie tolerance and this many basis points of reported NAV. A difference at or above it is never
-- accepted as immaterial: it is adjusted, queried with the administrator, or accepted only when a second source
-- confirms the administrator's figure, and the agent marks it for a closer look. Blank is 5.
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
    'FUND_REC_MATERIALITY_BPS', 'Reconciliation Materiality (bps of NAV)', 'NUMBER',
    'Materiality for the reconciliation standard, in basis points of reported NAV. Materiality is the larger of $5,000 and this share of NAV: a difference at or above it is never accepted as immaterial. Blank is 5.',
    'FUND', NULL, FALSE, FALSE, 100,
    'Close', 6, TRUE, TRUE,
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
WHERE a.domain_code = 'FUND' AND a.attribute_code = 'FUND_REC_MATERIALITY_BPS'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
