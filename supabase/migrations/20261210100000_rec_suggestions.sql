-- Suggestions and explained breaks on a fund close.
--
-- The NAV workflow no longer stops for a person to decide the breaks before it finishes. It loads the NAV, writes
-- the notes, and its agent writes up each open item and each break as a suggestion; the person clears them on the
-- reconciliation page (docs/NAV_REPORTS.md). A suggestion is kept on the same decision record a person's decision is,
-- in its own attributes, so it never counts as a decision:
--
--   DISPOSITION_SUGGESTED              the decision suggested: accept, adjust, query admin, or explained
--   DISPOSITION_SUGGESTED_NOTE         the note it would be recorded with (for a query, the question to the admin)
--   DISPOSITION_SUGGESTED_WHY          the write-up: the cause, the evidence and what settles it
--   DISPOSITION_SUGGESTED_CONFIDENCE   HIGH, MEDIUM or LOW, as the agent states it
--   DISPOSITION_SUGGESTED_BY           who suggested it: the agent and the run
--
-- A break (a check that does not tie) can now be cleared by explaining it: decision EXPLAIN, on a decision record
-- whose item is check:<check id>. DISPOSITION_EFFECT keeps the difference it was explained at, so a break whose
-- difference changes opens again.
--
-- Metadata only: one list value and five decision attributes. No record changes.

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, 'EXPLAIN', 'Explained', 4, '[]'::jsonb
FROM metadata_register.reference_lists rl
WHERE rl.list_code = 'REC_DECISION'
ON CONFLICT DO NOTHING;

UPDATE metadata_register.reference_lists
SET description = 'Accept the admin figure, propose an adjustment, query the admin, or explain a break'
WHERE list_code = 'REC_DECISION';

UPDATE metadata_register.attribute_register
SET description = 'Review item this decision is on, for example fee, int or pos:<position id>, or check:<check id> for a break that was explained'
WHERE attribute_code = 'DISPOSITION_ITEM';

UPDATE metadata_register.attribute_register
SET description = 'NAV effect of the item when the decision was made; for an explained break, the difference it was explained at'
WHERE attribute_code = 'DISPOSITION_EFFECT';

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, 'REC_DISPOSITION',
       v.list, FALSE, FALSE, 100,
       'Suggestion', v.grp, TRUE, TRUE,
       TRUE, 'VALID_TIME'
FROM (VALUES
    ('DISPOSITION_SUGGESTED', 'Suggested Decision', 'REFERENCE_LIST', 'The decision an agent suggests for a person to make. Not a decision until a person records one.', 'REC_DECISION', 5),
    ('DISPOSITION_SUGGESTED_NOTE', 'Suggested Note', 'STRING', 'The note the suggested decision would be recorded with. For a query, the question to put to the administrator.', NULL, 6),
    ('DISPOSITION_SUGGESTED_WHY', 'Write-up', 'STRING', 'Why: the cause of the difference, the evidence on file, and what settles it.', NULL, 7),
    ('DISPOSITION_SUGGESTED_CONFIDENCE', 'Suggestion Confidence', 'STRING', 'HIGH when a second source confirms the suggestion, MEDIUM or LOW otherwise.', NULL, 8),
    ('DISPOSITION_SUGGESTED_BY', 'Suggested By', 'STRING', 'Who made the suggestion: the agent and the workflow run.', NULL, 9)
) AS v(code, name, dtype, descr, list, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code
WHERE a.domain_code = 'REC_DISPOSITION'
  AND a.attribute_code IN (
    'DISPOSITION_SUGGESTED', 'DISPOSITION_SUGGESTED_NOTE', 'DISPOSITION_SUGGESTED_WHY',
    'DISPOSITION_SUGGESTED_CONFIDENCE', 'DISPOSITION_SUGGESTED_BY'
  )
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
