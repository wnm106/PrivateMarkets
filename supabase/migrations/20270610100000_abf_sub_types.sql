-- ============================================================================
-- Asset-based finance sub types.
--
-- An Asset-Based Finance deal says which kind of asset backs it in DEAL_ABF_SUBTYPE: residential
-- or commercial mortgages, auto loans, consumer loans, equipment, and so on. The Deal pipeline
-- lists the sub types under Asset-Based Finance, so a securitization of mortgages and a warehouse
-- of auto loans sit apart.
--
-- Also adds the deal type Securitization: a deal that issues notes (and a residual) against a
-- collateral pool, such as an RMBS, a CMBS or a CRE CLO.
--
-- Metadata only. Which deals carry which sub type is data, in supabase/seed (abf_deal_subtypes.sql
-- for the older sample deals, abs_structured_sample.sql for the structured vehicles' deals).
-- ============================================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('ABF_SUBTYPE', 'Asset-Based Finance Sub Type', 'DEAL', 'The kind of asset that backs an asset-based finance deal')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('ABF_SUBTYPE', 'RESIDENTIAL_MORTGAGE', 'Residential mortgages', 1, '["RMBS","Resi","Non-QM","Residential whole loans","Residential mortgage"]'),
    ('ABF_SUBTYPE', 'COMMERCIAL_MORTGAGE', 'Commercial mortgages', 2, '["CMBS","CRE CLO","CRE","Commercial real estate loans","Commercial mortgage"]'),
    ('ABF_SUBTYPE', 'AUTO', 'Auto loans and leases', 3, '["Auto","Auto ABS","Auto loans","Auto leases"]'),
    ('ABF_SUBTYPE', 'CONSUMER', 'Consumer loans', 4, '["Personal loans","Consumer receivables","Point of sale","BNPL","Installment loans"]'),
    ('ABF_SUBTYPE', 'CREDIT_CARD', 'Credit cards', 5, '["Credit card","Card receivables"]'),
    ('ABF_SUBTYPE', 'STUDENT', 'Student loans', 6, '["Student loan","SLABS"]'),
    ('ABF_SUBTYPE', 'EQUIPMENT', 'Equipment leases and loans', 7, '["Equipment finance","Equipment leases","Equipment"]'),
    ('ABF_SUBTYPE', 'TRADE_RECEIVABLES', 'Trade receivables', 8, '["Factoring","Supply chain finance","Receivables"]'),
    ('ABF_SUBTYPE', 'TRANSPORT', 'Aircraft, rail and shipping', 9, '["Aircraft","Aviation","Rail","Railcars","Shipping","Containers"]'),
    ('ABF_SUBTYPE', 'ROYALTIES', 'Royalties and IP', 10, '["Music royalties","Pharma royalties","Intellectual property"]'),
    ('ABF_SUBTYPE', 'ENERGY', 'Solar and energy', 11, '["Solar","PACE","Residential solar"]'),
    ('ABF_SUBTYPE', 'OTHER', 'Other asset-backed', 12, '["Other"]'),
    ('DEAL_TYPE', 'SECURITIZATION', 'Securitization', 23, '["ABS","RMBS","CMBS","CRE CLO","Securitisation"]')
) AS v(list_code, code, label, ord, syn) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    is_editable, is_visible, is_time_varying, time_dimension
) VALUES (
    'DEAL_ABF_SUBTYPE', 'ABF Sub Type', 'REFERENCE_LIST',
    'For an Asset-Based Finance deal, the kind of asset that backs it: residential or commercial mortgages, auto, consumer, equipment and so on. The Deal pipeline lists Asset-Based Finance deals by it.',
    'DEAL', 'ABF_SUBTYPE', FALSE, FALSE, 100,
    TRUE, TRUE, FALSE, 'NONE'
)
ON CONFLICT DO NOTHING;

-- On the deal's own template, next to the strategy.
INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, section_id, is_required, display_order, precedence_rank)
SELECT t.id, ar.id, s.section_id, FALSE, COALESCE(s.display_order, 3), 100
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register ar ON ar.attribute_code = 'DEAL_ABF_SUBTYPE' AND ar.client_id IS NULL
LEFT JOIN LATERAL (
    SELECT a.section_id, a.display_order
    FROM metadata_register.template_attribute_assignments a
    JOIN metadata_register.attribute_register x ON x.id = a.attribute_id AND x.attribute_code = 'DEAL_STRATEGY'
    WHERE a.template_id = t.id
    LIMIT 1
) s ON TRUE
WHERE t.template_code = 'DEAL_STANDARD'
  AND NOT EXISTS (SELECT 1 FROM metadata_register.template_attribute_assignments x WHERE x.template_id = t.id AND x.attribute_id = ar.id);
