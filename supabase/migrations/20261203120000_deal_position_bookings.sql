-- A deal's allocation booked into its funds' positions.
--
-- The deal page saves its allocation as proposal positions: hypothetical, one
-- per fund and tranche, tagged with the deal's code (POSITION_SCENARIO_CODE).
-- When the deal reaches Closing or Funded, each proposal's amount is booked
-- into its fund's real position in the tranche's security: the position is
-- created when the fund holds none, and the amount is added to it when it does.
-- When the deal steps back to Allocation or earlier, or is cancelled, the
-- booked amounts are taken back out. packages/graphql/src/lib/deal-bookings.ts
-- does both, whichever way the stage was changed.
--
-- What the proposal has put into the position is kept on the proposal, so a
-- re-save books only the difference and a step back takes out exactly what was
-- put in:
--   POSITION_BOOKED_AMOUNT   the amount booked from this proposal, from the date
--                            it was booked; 0 once taken back out
--   POSITION_BOOKED_INTO     proposal -> the real position it was booked into
--
-- A booked proposal's scenario code becomes '<deal code>#BOOKED'. A tagged code
-- counts only in a run of that exact scenario (compliance.without_allocation_locks
-- and compliance.include_in_scenario), and no run uses it, so the proposal stops
-- counting in every book: its amount is in the real position now. Nothing in
-- the evaluator changes.

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension, aggregation_type
) VALUES (
    'POSITION_BOOKED_AMOUNT', 'Booked Amount', 'CURRENCY',
    'On a deal''s allocation proposal: the amount it has booked into its fund''s position, from the date the deal reached Closing. 0 once the deal stepped back and the amount was taken back out.',
    'POSITION', NULL, FALSE, FALSE, 100,
    'Allocation', 40, FALSE, TRUE,
    FALSE, 'NONE', 'NONE'
)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_editable = EXCLUDED.is_editable;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, 40
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code AND t.template_code = 'POSITION_STANDARD'
WHERE a.attribute_code = 'POSITION_BOOKED_AMOUNT'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required, coverage_from_side
) VALUES (
    'POSITION_BOOKED_INTO', 'Booked into position', 'POSITION', 'POSITION',
    'A deal''s allocation proposal and the fund''s real position its amount was booked into',
    'MANY_TO_ONE', FALSE, NULL
)
ON CONFLICT (relationship_code) DO UPDATE
SET relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

COMMENT ON FUNCTION compliance.without_allocation_locks(UUID[], DATE, TIMESTAMPTZ, VARCHAR, VARCHAR) IS
    'Positions a scenario keeps. Portfolio locks are left out, and a tagged proposal counts only in its own scenario. A proposal booked into its fund''s position is tagged <deal>#BOOKED, which no run uses, so it counts nowhere. Two attribute reads for the whole set.';
