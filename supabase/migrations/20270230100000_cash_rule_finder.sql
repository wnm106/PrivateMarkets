-- Cash match rules that say more than amount and date, live through states, and can belong to a client.
--
-- A rule was one of six kinds that compare amount and date. A CUSTOM rule spells out the rest of the
-- rule shape in RULE_SPEC (docs/CASH_RULES.md): which accounts, flow types and positions it looks at, what
-- the bank counterparty and description must say, what else must agree (the reference, an identifier of the
-- position in the description), how many items on each side (several flows to one wire, or one flow split
-- across several wires), a percent tolerance, and a named difference it may leave (withholding tax, an
-- agent fee), booked as a reconciling adjustment when the pair is approved.
--
-- A rule now moves through states: Proposed (waits for a controller), Shadow (shows what it would pair, for a
-- close, without proposing), On, Off and Retired. A rule of the client (RULE_LEVEL CLIENT) applies to every
-- fund of the client, or the funds its spec names; a fund's own rules stay as they were.
--
--      RULE_STATE           CASH_RULE_STATE: PROPOSED, SHADOW, ON, OFF, RETIRED. Absent reads as On when enabled
--      RULE_LEVEL           FUND or CLIENT
--      RULE_SPEC            JSON: the custom rule's shape
--      RULE_FIRST_PERIOD    the first period end it applies to; earlier periods are matched as they were
--      RULE_EVIDENCE        JSON: the backtest it was approved on
--      RULE_PROPOSED_BY     who proposed it or its pending change
--      RULE_PENDING         JSON: a change waiting for approval, with who has approved it so far
--      RULE_DECISION_NOTE   why it was rejected, retired, or turned on despite its shadow close
--      MATCH_RULE_ID        on a pair: the rule record that proposed it, so an unmatch counts against that rule
--
-- Every one is a dated value, so a period read at an earlier As Of or Known sees the rules as they stood.
-- Metadata only: no records change.

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('CASH_RULE_STATE', 'Cash Match Rule State', 'CASH_MATCH_RULE', 'Where a cash match rule is in its life'),
    ('CASH_RULE_LEVEL', 'Cash Match Rule Level', 'CASH_MATCH_RULE', 'Whether the rule belongs to one fund or to the client')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CASH_RULE_KIND', 'CUSTOM', 'Rule', 8),
    ('CASH_RULE_STATE', 'PROPOSED', 'Proposed', 1),
    ('CASH_RULE_STATE', 'SHADOW', 'Shadow', 2),
    ('CASH_RULE_STATE', 'ON', 'On', 3),
    ('CASH_RULE_STATE', 'OFF', 'Off', 4),
    ('CASH_RULE_STATE', 'RETIRED', 'Retired', 5),
    ('CASH_RULE_LEVEL', 'FUND', 'Fund', 1),
    ('CASH_RULE_LEVEL', 'CLIENT', 'Client', 2)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       v.list, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       TRUE, 'VALID_TIME'
FROM (VALUES
    ('RULE_STATE', 'State', 'REFERENCE_LIST', 'Proposed waits for approval; Shadow shows what it would pair without proposing; On proposes pairs; Off and Retired do nothing', 'CASH_MATCH_RULE', 'CASH_RULE_STATE', 'Rule', 7),
    ('RULE_LEVEL', 'Level', 'REFERENCE_LIST', 'Fund: one fund''s own rule. Client: a rule for every fund of the client, or those its spec names', 'CASH_MATCH_RULE', 'CASH_RULE_LEVEL', 'Rule', 8),
    ('RULE_SPEC', 'Rule Shape', 'STRING', 'A custom rule''s shape as JSON: accounts, flow types, positions, counterparty, description words, key, shape, percent tolerance and named difference', 'CASH_MATCH_RULE', NULL, 'Rule', 9),
    ('RULE_FIRST_PERIOD', 'First Period', 'DATE', 'The first period end the rule applies to. Earlier periods are matched as they were', 'CASH_MATCH_RULE', NULL, 'Rule', 10),
    ('RULE_EVIDENCE', 'Backtest', 'STRING', 'The backtest the rule was approved on, as JSON: breaks cleared, hand pairs reproduced, wrong pairs, ambiguous, by period', 'CASH_MATCH_RULE', NULL, 'Rule', 11),
    ('RULE_PROPOSED_BY', 'Proposed By', 'STRING', 'Who proposed the rule or its pending change. They may not approve it', 'CASH_MATCH_RULE', NULL, 'Rule', 12),
    ('RULE_DECISION_NOTE', 'Decision Note', 'STRING', 'Why the rule or a change to it was rejected, retired, or turned on despite its shadow close', 'CASH_MATCH_RULE', NULL, 'Rule', 14),
    ('RULE_PENDING', 'Pending Change', 'STRING', 'A change to the rule waiting for approval, as JSON, with who has approved it so far. A change that loosens the rule needs two approvers', 'CASH_MATCH_RULE', NULL, 'Rule', 13),
    ('MATCH_RULE_ID', 'Rule Record', 'STRING', 'The match rule record that proposed this pair, when one did', 'CASH_MATCH', NULL, 'Match', 6)
) AS v(code, name, dtype, descr, dom, list, section, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    reference_list_code = EXCLUDED.reference_list_code,
    data_type = EXCLUDED.data_type,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = a.domain_code || '_STANDARD'
WHERE a.attribute_code IN (
    'RULE_STATE', 'RULE_LEVEL', 'RULE_SPEC', 'RULE_FIRST_PERIOD', 'RULE_EVIDENCE', 'RULE_PROPOSED_BY', 'RULE_PENDING', 'RULE_DECISION_NOTE', 'MATCH_RULE_ID'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
