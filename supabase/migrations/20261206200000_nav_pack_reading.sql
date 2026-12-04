-- What the NAV pack reader keeps on the NAV statement.
--
-- The NAV report load now reads every part of an administrator's pack, not only the four statements and the
-- schedule of investments (nav-pack-reader.ts, docs/NAV_PACK.md). The trial balance, the capital accounts, the
-- fee and commitments by investor and the valuation support load as their own records, on the record types
-- 20261122200000_nav_pack.sql added. A few figures belong to the period's statement instead, because they are
-- the administrator's own workings and have no record of their own:
--
--   STATEMENT_PACK_PARTS              the parts of the pack read, in the report or in the fund's other documents
--   STATEMENT_FEE_CALCULATED          the management fee the administrator's calculation works out
--   STATEMENT_FEE_ADJUSTMENT          what the calculation adds between that and the fee charged (true-up, rounding)
--   STATEMENT_FEE_ADJUSTMENT_LABEL    how the calculation names that adjustment
--   STATEMENT_FEE_DAY_COUNT           the day count the calculation names: ACT/365, ACT/360 or 30/360
--   STATEMENT_FEE_DAYS                the days the calculation charges for
--   STATEMENT_GP_CARRY                the general partner's carried interest the waterfall concludes
--   STATEMENT_SUBSEQUENT_CALL         the capital call the subsequent events note reports
--   STATEMENT_SUBSEQUENT_DISTRIBUTION the distribution the subsequent events note reports
--
-- Metadata only: nine NAV statement attributes on the statement templates. No record changes.

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, 'NAV_STATEMENT',
       v.list, v.multi, FALSE, 100,
       'Pack', v.grp, TRUE, TRUE,
       TRUE, 'VALID_TIME'
FROM (VALUES
    ('STATEMENT_PACK_PARTS', 'Pack Parts Read', 'STRING', 'The parts of the NAV pack read when the report was loaded, as NAV pack component codes separated by commas: those in the report and those found in the fund''s other documents for the period. A part the fund expects that is not listed was not found.', NULL, FALSE, 1),
    ('STATEMENT_FEE_CALCULATED', 'Management Fee Worked Out', 'CURRENCY', 'The management fee the administrator''s own calculation works out for the period, before any adjustment.', NULL, FALSE, 2),
    ('STATEMENT_FEE_ADJUSTMENT', 'Management Fee Adjustment', 'CURRENCY', 'What the administrator''s calculation adds between the fee it works out and the fee charged: a true-up, a rounding, an offset. Negative when it takes away.', NULL, FALSE, 3),
    ('STATEMENT_FEE_ADJUSTMENT_LABEL', 'Management Fee Adjustment Wording', 'STRING', 'How the administrator''s calculation names the adjustment, as printed.', NULL, FALSE, 4),
    ('STATEMENT_FEE_DAY_COUNT', 'Management Fee Day Count', 'STRING', 'The day count the administrator''s calculation names: ACT/365, ACT/360 or 30/360.', NULL, FALSE, 5),
    ('STATEMENT_FEE_DAYS', 'Management Fee Days', 'NUMBER', 'The days the administrator''s calculation charges the fee for.', NULL, FALSE, 6),
    ('STATEMENT_GP_CARRY', 'GP Carried Interest on the Waterfall', 'CURRENCY', 'The carried interest to the general partner that the administrator''s hypothetical liquidation waterfall concludes at the period end.', NULL, FALSE, 7),
    ('STATEMENT_SUBSEQUENT_CALL', 'Capital Call After the Period', 'CURRENCY', 'The capital call the subsequent events note reports after the period end.', NULL, FALSE, 8),
    ('STATEMENT_SUBSEQUENT_DISTRIBUTION', 'Distribution After the Period', 'CURRENCY', 'The distribution the subsequent events note reports after the period end.', NULL, FALSE, 9)
) AS v(code, name, dtype, descr, list, multi, grp)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    domain_code = EXCLUDED.domain_code,
    data_type = EXCLUDED.data_type,
    reference_list_code = EXCLUDED.reference_list_code,
    is_multi_valued = EXCLUDED.is_multi_valued,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code
WHERE a.domain_code = 'NAV_STATEMENT'
  AND a.attribute_code IN (
    'STATEMENT_PACK_PARTS', 'STATEMENT_FEE_CALCULATED', 'STATEMENT_FEE_ADJUSTMENT', 'STATEMENT_FEE_ADJUSTMENT_LABEL',
    'STATEMENT_FEE_DAY_COUNT', 'STATEMENT_FEE_DAYS', 'STATEMENT_GP_CARRY', 'STATEMENT_SUBSEQUENT_CALL', 'STATEMENT_SUBSEQUENT_DISTRIBUTION'
  )
ON CONFLICT (template_id, attribute_id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
