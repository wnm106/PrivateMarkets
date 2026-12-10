-- Agent findings, a recorded review submission, and who is accountable for a fund's close.
--
-- Three gaps the controller audit of the reconciliation hub found (docs/RECONCILIATION_STANDARD.md):
--
-- 1. What the reconciling agent raises that no check carries (a stale mark, fee terms both sides got wrong) lived only
--    in the notes, so the close read "ready to certify". A finding is now a decision record of its own, item
--    finding:<key>, with a title, the dollars at stake and the entries it covers. It blocks certification until a
--    person decides it.
--
--      DISPOSITION_TITLE    the finding in one line
--      DISPOSITION_AMOUNT   dollars of NAV at stake, as the agent states it
--      DISPOSITION_COVERS   the checks (check:<id>) and review items this one cause explains, comma separated
--
--    Two more values of the suggested decision: VERIFIED on a check that ties (the agent looked behind the tie and
--    found it sound; nothing is asked of a person) and FIX on a finding whose cause is our own load (fix the load and
--    the entries it covers clear). Neither is a decision a person records.
--
-- 2. The reviewer's sign-off was a dropdown nothing read. The review is now submitted for certification, and who
--    submitted it and when are kept on the close:
--
--      CLOSE_SUBMITTED_BY   sign-in email of whoever submitted the review
--      CLOSE_SUBMITTED_AT   when
--
-- 3. Nothing said who is accountable for a fund, so there was no "my funds". The fund now names them:
--
--      FUND_CONTROLLER        sign-in email of the person accountable for the fund's close
--      FUND_NAV_APPROVER      sign-in email of the person who certifies its NAV
--      FUND_CLOSE_TWO_PERSON  whoever submits the review cannot certify it. Off unless set.
--
-- Metadata only: two list values and eight attributes. No record changes.

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
CROSS JOIN (VALUES ('VERIFIED', 'Verified by the agent', 5), ('FIX', 'Fix our load', 6)) AS v(code, label, ord)
WHERE rl.list_code = 'REC_DECISION'
ON CONFLICT DO NOTHING;

UPDATE metadata_register.attribute_register
SET description = 'Review item this decision is on, for example fee, int or pos:<position id>; check:<check id> for a break that was explained or a tie the agent verified; finding:<key> for something the agent raised'
WHERE attribute_code = 'DISPOSITION_ITEM';

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.domain,
       NULL, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       v.varying, CASE WHEN v.varying THEN 'VALID_TIME' ELSE 'NONE' END
FROM (VALUES
    ('DISPOSITION_TITLE', 'Finding', 'STRING', 'For a finding the agent raised: what it is, in one line.', 'REC_DISPOSITION', 'Finding', 10, TRUE),
    ('DISPOSITION_AMOUNT', 'Amount at Stake', 'NUMBER', 'For a finding: dollars of NAV at stake, as the agent states it. Blank when it is not an amount.', 'REC_DISPOSITION', 'Finding', 11, TRUE),
    ('DISPOSITION_COVERS', 'Entries Covered', 'STRING', 'For a finding: the checks (check:<id>) and review items its one cause explains, comma separated.', 'REC_DISPOSITION', 'Finding', 12, TRUE),
    ('CLOSE_SUBMITTED_BY', 'Review Submitted By', 'STRING', 'Sign-in email of whoever submitted the review for certification.', 'FUND_CLOSE', 'Sign-off', 20, TRUE),
    ('CLOSE_SUBMITTED_AT', 'Review Submitted At', 'STRING', 'When the review was submitted for certification.', 'FUND_CLOSE', 'Sign-off', 21, TRUE),
    ('FUND_CONTROLLER', 'Fund Controller', 'STRING', 'Sign-in email of the person accountable for the fund''s close. Their work queue shows the fund first.', 'FUND', 'Close', 7, FALSE),
    ('FUND_NAV_APPROVER', 'NAV Approver', 'STRING', 'Sign-in email of the person who certifies the fund''s NAV.', 'FUND', 'Close', 8, FALSE),
    ('FUND_CLOSE_TWO_PERSON', 'Second Person Certifies', 'BOOLEAN', 'When set, whoever submits the review for certification cannot certify it. Off unless set.', 'FUND', 'Close', 9, FALSE)
) AS v(code, name, dtype, descr, domain, section, grp, varying)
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
WHERE a.attribute_code IN (
    'DISPOSITION_TITLE', 'DISPOSITION_AMOUNT', 'DISPOSITION_COVERS',
    'CLOSE_SUBMITTED_BY', 'CLOSE_SUBMITTED_AT',
    'FUND_CONTROLLER', 'FUND_NAV_APPROVER', 'FUND_CLOSE_TWO_PERSON'
  )
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
