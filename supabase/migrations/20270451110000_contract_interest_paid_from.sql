-- Interest paid from the commitment (loan-funded interest), as a term of the contract.
--
-- docs/INVESTMENT_ACCOUNTING.md, "Interest paid from the commitment". An interest
-- contract can now say where its cash interest is paid from: in cash (as before,
-- and when nothing is set), or by a draw on the undrawn commitment. The engine
-- then draws each period's interest on its pay date, up to the undrawn; what the
-- commitment cannot cover stays in interest receivable, due in cash.
--
-- This registers the attribute and its list. No table or function changes.

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('CONTRACT_INTEREST_PAID_FROM', 'Interest Paid From', 'INTEREST_CONTRACT', 'Whether the contract''s cash interest is paid in cash or by a draw on the undrawn commitment')
ON CONFLICT (list_code) DO UPDATE
SET list_name = EXCLUDED.list_name,
    domain_code = EXCLUDED.domain_code,
    description = EXCLUDED.description;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.syn::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CONTRACT_INTEREST_PAID_FROM', 'CASH', 'Cash', 1, '["Paid in cash", "Current pay"]'),
    ('CONTRACT_INTEREST_PAID_FROM', 'COMMITMENT', 'Commitment', 2, '["Loan-funded", "Loan funded interest", "LFI", "Interest reserve", "Funded from the undrawn commitment", "Paid by a draw"]')
) AS v(list_code, code, label, ord, syn) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO UPDATE
SET value_label = EXCLUDED.value_label,
    display_order = EXCLUDED.display_order,
    synonyms = EXCLUDED.synonyms;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;
INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, numeric_precision
) VALUES (
    'CONTRACT_INTEREST_PAID_FROM', 'Interest Paid From', 'REFERENCE_LIST',
    'Where this contract''s cash interest is paid from. Commitment means loan-funded interest: each period''s interest is paid by a draw on the undrawn commitment on its pay date, which settles the interest due and adds principal. It never takes the loan past its commitment: what the undrawn cannot cover stays due in cash. Not set means cash. PIK is separate: it adds principal and commitment together.',
    'INTEREST_CONTRACT', 'CONTRACT_INTEREST_PAID_FROM', FALSE, FALSE, 100, 'Accrual', 425, TRUE, TRUE, FALSE, 'NONE', NULL
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;
ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
SELECT t.id, a.id, FALSE, 100, 425
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.template_code = 'INTEREST_CONTRACT_STANDARD'
WHERE a.attribute_code = 'CONTRACT_INTEREST_PAID_FROM'
ON CONFLICT (template_id, attribute_id) DO NOTHING;
