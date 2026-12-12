-- The global facility: what the whole facility is, for every lender, beside what our books hold.
--
-- A loan facility (a SECURITY) is held by many lenders. Our books keep only our positions in it. To
-- tell the story from the facility down to what we hold, and to show the share held outside the
-- platform, the facility carries its global figures as dated values, read as of the As Of day and as
-- known on the Knowledge date like any other value (docs/INVESTMENT_ACCOUNTING.md, section 4):
--
--   CURRENT_OUTSTANDING_AMOUNT   the facility's funded outstanding across every lender (exists; made
--                                time-varying, since a paydown, a draw or PIK changes it from a date)
--   GLOBAL_COMMITMENT_AMOUNT     the facility's total commitment across every lender: funded plus undrawn
--   FACILITY_ROLE                our role on the facility: lender, administrative agent, or both
--
-- Our share is never stored: it is our books' funded par over the global outstanding on the same day,
-- worked out in packages/graphql/src/lib/accounting/facility-global.ts.

-- ============================================================
-- 1. Controlled list
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('FACILITY_ROLE', 'Facility Role', 'SECURITY', 'The role we play on a loan facility: lender, administrative agent, or both')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('FACILITY_ROLE', 'LENDER', 'Lender', 1, '["Participant","Holder"]'),
    ('FACILITY_ROLE', 'ADMINISTRATIVE_AGENT', 'Administrative agent', 2, '["Agent","Admin agent"]'),
    ('FACILITY_ROLE', 'LENDER_AND_AGENT', 'Lender and administrative agent', 3, '["Agent and lender"]')
) AS v(list_code, code, label, ord, syn) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 2. Fields
-- ============================================================

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
)
SELECT v.code, v.name, v.dtype, v.descr, 'SECURITY',
       v.list, FALSE, FALSE, 100,
       'Global facility', v.grp, TRUE, TRUE,
       TRUE, 'VALID_TIME', v.agg
FROM (VALUES
    ('GLOBAL_COMMITMENT_AMOUNT', 'Global Commitment Amount', 'CURRENCY', 'The facility''s total commitment across every lender, funded and undrawn, from the agent''s register or notices. Dated: an upsize, a commitment reduction or an expiry changes it from its effective day.', NULL, 1, 'SUM'),
    ('FACILITY_ROLE', 'Facility Role', 'REFERENCE_LIST', 'Our role on the facility: Lender, Administrative agent, or Lender and administrative agent. Dated: a role taken on or given up changes it from that day.', 'FACILITY_ROLE', 3, 'NONE')
) AS v(code, name, dtype, descr, list, grp, agg)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_time_varying = EXCLUDED.is_time_varying,
    time_dimension = EXCLUDED.time_dimension,
    aggregation_type = EXCLUDED.aggregation_type
-- A field of the same code on another record type is someone else's: never move it.
WHERE metadata_register.attribute_register.domain_code IS NOT DISTINCT FROM EXCLUDED.domain_code;

-- The global outstanding moves with every paydown, draw and PIK: keep it by date.
UPDATE metadata_register.attribute_register
SET is_time_varying = TRUE,
    time_dimension = 'VALID_TIME',
    display_section = 'Global facility',
    display_group = 2,
    description = 'The facility''s funded outstanding across every lender, from the agent''s register or notices. Dated: a paydown, a draw or PIK capitalized changes it from its effective day. Our share of the facility is our par over it.'
WHERE attribute_code = 'CURRENT_OUTSTANDING_AMOUNT' AND domain_code = 'SECURITY';

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- ============================================================
-- 3. Templates: every security template that carries the outstanding carries the other two
-- ============================================================

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT DISTINCT taa.template_id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.template_attribute_assignments taa
JOIN metadata_register.attribute_register o ON o.id = taa.attribute_id AND o.attribute_code = 'CURRENT_OUTSTANDING_AMOUNT'
JOIN metadata_register.attribute_register a ON a.attribute_code IN ('GLOBAL_COMMITMENT_AMOUNT', 'FACILITY_ROLE') AND a.domain_code = 'SECURITY'
ON CONFLICT (template_id, attribute_id) DO NOTHING;
