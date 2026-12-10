-- The rows an agent's write-up rests on.
--
-- A finding or a suggestion on the reconciliation said what the agent concluded, in words. A controller auditing it had
-- to find the rows behind it by hand. The decision record now keeps them:
--
--      DISPOSITION_EVIDENCE   a JSON list of { "ref", "says" }: the row, and what it shows. ref is position:<id, code or
--                             name>, transaction:<id>, line:<statement line label>, check:<id> or item:<id>; anything
--                             else (a document page) is kept as words.
--
-- The reconciliation resolves each against the period's data, shows it under the write-up with its figures, and marks
-- the row on the tab that holds it (docs/RECONCILIATION_STANDARD.md).
--
-- Metadata only: one attribute. No record changes.

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
VALUES (
    'DISPOSITION_EVIDENCE', 'Evidence Rows', 'STRING',
    'The rows the write-up rests on, as a JSON list of { "ref", "says" }: position:<id>, transaction:<id>, line:<label>, check:<id> or item:<id>, and what each shows.',
    'REC_DISPOSITION', NULL, FALSE, FALSE, 100, 'Finding', 13, TRUE, TRUE, TRUE, 'VALID_TIME'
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
WHERE a.attribute_code = 'DISPOSITION_EVIDENCE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
