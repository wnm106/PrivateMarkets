-- Fund structure: how a fund is set up.
--
-- The fund surface opens Capital accounts for a closed-end fund and
-- Shareholder filings for a public BDC. Both rules read FUND_STRUCTURE, which
-- only 20261031190000 defined, as free text beside two sample funds. This
-- registers the field on its own, as a dropdown, and places it wherever Fund
-- Type already sits on a fund template.
--
-- It is kept apart from FUND_TYPE, which says what a fund invests as (private
-- credit, CLO). A private credit fund may be closed-end or a public BDC.
--
-- Metadata only: no records. Safe to run again.

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description)
VALUES ('FUND_STRUCTURE', 'Fund structure', 'FUND', 'How a fund is set up. The fund overview opens its tabs by it.')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT l.id, v.code, v.label, v.ord, v.synonyms::jsonb
FROM metadata_register.reference_lists l
JOIN (VALUES
    ('PUBLIC_BDC', 'Public BDC', 1, '["Public BDC","Listed BDC"]'),
    ('CLOSED_END', 'Closed-end', 2, '["Closed-end","Closed end"]'),
    ('OPEN_END', 'Open-end', 3, '["Open-end","Open end"]')
) AS v(code, label, ord, synonyms) ON l.list_code = 'FUND_STRUCTURE'
ON CONFLICT (list_id, value_code) DO NOTHING;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES (
    'FUND_STRUCTURE', 'Fund Structure', 'REFERENCE_LIST',
    'How the fund is set up: public BDC, closed-end or open-end. The fund overview opens Capital accounts for a closed-end fund and Shareholder filings for a public BDC.',
    'FUND', 'FUND_STRUCTURE', FALSE, FALSE, 100,
    'General', 0, TRUE, TRUE,
    FALSE, 'NONE'
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    domain_code = EXCLUDED.domain_code,
    is_visible = TRUE;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order, section_id
)
SELECT beside.template_id, added.id, FALSE, 100, beside.display_order, beside.section_id
FROM metadata_register.template_attribute_assignments beside
JOIN metadata_register.attribute_register fund_type
    ON fund_type.id = beside.attribute_id AND fund_type.attribute_code = 'FUND_TYPE'
JOIN metadata_register.attribute_register added ON added.attribute_code = 'FUND_STRUCTURE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
