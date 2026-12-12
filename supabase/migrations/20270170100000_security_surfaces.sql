-- Security surfaces: one page per security, by asset class.
--
-- A security opens on the loan, bond, equity or fund interest surface (surfaces/security). Which one
-- is decided by the handoffs on the SECURITY_SURFACE definition made here; the handoffs themselves are
-- records (supabase/seed/security_handoff.sql), like the BDC's and the CLO's on the fund surface.
--
-- An interest in another fund needs two record types the platform did not have:
--   * FUND_INTEREST_STATEMENT  the general partner's statement of our interest for one period: the
--     capital account roll-forward (beginning NAV, contributions, distributions, fees, expenses,
--     income, gains, carried interest, ending NAV), the commitment and what is unfunded, and the
--     whole fund's NAV. Linked to the security by FIS_SECURITY.
--   * LOOK_THROUGH_HOLDING     one company or asset the fund reports holding on a statement, with the
--     fund's fair value and cost of it. Linked to its statement by LTH_STATEMENT.
-- Our share of a holding is worked out on the page (the holding's fair value times our ending NAV over
-- the fund's NAV); it is not stored.
--
-- The CASHFLOW_TYPE list gains CAPITAL_CALL, DISTRIBUTION and RETURN_OF_CAPITAL, for the calls and
-- distributions on an interest in a fund.

-- ============================================================
-- 1. Record types
-- ============================================================

INSERT INTO metadata_register.domain_types (domain_code, domain_name, description) VALUES
    ('FUND_INTEREST_STATEMENT', 'Fund Interest Statement', 'The general partner''s statement of our interest in another fund for one period: the capital account roll-forward, commitment and NAV'),
    ('LOOK_THROUGH_HOLDING', 'Look-Through Holding', 'A company or asset another fund reports holding on its statement to us, with the fund''s fair value and cost')
ON CONFLICT (domain_code) DO NOTHING;

UPDATE metadata_register.domain_types AS dt
SET group_id = g.id,
    display_order = v.display_order,
    parent_domain_code = v.parent_code,
    is_core = FALSE,
    updated_at = NOW()
FROM (VALUES
    ('FUND_INTEREST_STATEMENT', 'SECURITIES', 21, 'SECURITY'),
    ('LOOK_THROUGH_HOLDING', 'SECURITIES', 22, 'FUND_INTEREST_STATEMENT')
) AS v(domain_code, group_code, display_order, parent_code)
JOIN metadata_register.domain_groups g ON g.group_code = v.group_code
WHERE dt.domain_code = v.domain_code;

-- ============================================================
-- 2. Attributes
-- ============================================================

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    reference_list_code, is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible,
    is_time_varying, time_dimension
)
SELECT v.code, v.name, v.dtype, v.descr, v.dom,
       NULL, FALSE, FALSE, 100,
       v.section, v.grp, TRUE, TRUE,
       FALSE, 'NONE'
FROM (VALUES
    -- Fund interest statement
    ('FIS_PERIOD_END', 'Period End', 'DATE', 'Last day of the period the statement covers', 'FUND_INTEREST_STATEMENT', 'Statement', 1),
    ('FIS_RECEIVED_DATE', 'Received', 'DATE', 'When the general partner''s statement reached us', 'FUND_INTEREST_STATEMENT', 'Statement', 2),
    ('FIS_STATEMENT_TYPE', 'Statement Type', 'STRING', 'Quarterly, annual audited, or estimate', 'FUND_INTEREST_STATEMENT', 'Statement', 3),
    ('FIS_BEGINNING_NAV', 'Beginning NAV', 'CURRENCY', 'Our capital account at the start of the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 1),
    ('FIS_CONTRIBUTIONS', 'Contributions', 'CURRENCY', 'Capital we paid in during the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 2),
    ('FIS_DISTRIBUTIONS', 'Distributions', 'CURRENCY', 'What the fund paid us during the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 3),
    ('FIS_MANAGEMENT_FEES', 'Management Fees', 'CURRENCY', 'Management fees charged to our capital account for the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 4),
    ('FIS_FUND_EXPENSES', 'Fund Expenses', 'CURRENCY', 'Fund expenses charged to our capital account for the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 5),
    ('FIS_NET_INVESTMENT_INCOME', 'Investment Income', 'CURRENCY', 'Our share of the fund''s interest, dividend and other investment income for the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 6),
    ('FIS_REALIZED_GAIN', 'Realized Gain', 'CURRENCY', 'Our share of gains and losses realized in the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 7),
    ('FIS_UNREALIZED_GAIN', 'Unrealized Gain', 'CURRENCY', 'Our share of the change in unrealized gains and losses in the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 8),
    ('FIS_CARRIED_INTEREST', 'Carried Interest', 'CURRENCY', 'Carried interest allocated to the general partner from our account in the period (accrued or paid)', 'FUND_INTEREST_STATEMENT', 'Capital account', 9),
    ('FIS_ENDING_NAV', 'Ending NAV', 'CURRENCY', 'Our capital account at the end of the period', 'FUND_INTEREST_STATEMENT', 'Capital account', 10),
    ('FIS_COMMITMENT', 'Commitment', 'CURRENCY', 'Our total commitment to the fund', 'FUND_INTEREST_STATEMENT', 'Commitment', 1),
    ('FIS_UNFUNDED', 'Unfunded Commitment', 'CURRENCY', 'What the fund may still call, as the statement reports it', 'FUND_INTEREST_STATEMENT', 'Commitment', 2),
    ('FIS_CONTRIBUTED_ITD', 'Contributed to Date', 'CURRENCY', 'Capital we have paid in since inception, as the statement reports it', 'FUND_INTEREST_STATEMENT', 'Commitment', 3),
    ('FIS_DISTRIBUTED_ITD', 'Distributed to Date', 'CURRENCY', 'What the fund has paid us since inception, as the statement reports it', 'FUND_INTEREST_STATEMENT', 'Commitment', 4),
    ('FIS_FUND_NAV', 'Fund NAV', 'CURRENCY', 'The whole fund''s net asset value at period end, every partner''s', 'FUND_INTEREST_STATEMENT', 'Fund', 1),
    ('FIS_GP_NET_IRR', 'Reported Net IRR', 'PERCENTAGE', 'The net IRR the general partner reports for the fund or our interest', 'FUND_INTEREST_STATEMENT', 'Fund', 2),
    ('FIS_GP_NET_TVPI', 'Reported Net TVPI', 'DECIMAL', 'The net TVPI the general partner reports, as a multiple', 'FUND_INTEREST_STATEMENT', 'Fund', 3),
    -- Look-through holding
    ('LTH_SECTOR', 'Sector', 'STRING', 'The holding''s sector as the fund reports it', 'LOOK_THROUGH_HOLDING', 'Holding', 1),
    ('LTH_GEOGRAPHY', 'Geography', 'STRING', 'Where the holding is based, as the fund reports it', 'LOOK_THROUGH_HOLDING', 'Holding', 2),
    ('LTH_ASSET_TYPE', 'Asset Type', 'STRING', 'Equity, debt, real asset or other', 'LOOK_THROUGH_HOLDING', 'Holding', 3),
    ('LTH_STATUS', 'Status', 'STRING', 'Unrealized, partially realized or realized', 'LOOK_THROUGH_HOLDING', 'Holding', 4),
    ('LTH_INVESTMENT_DATE', 'Investment Date', 'DATE', 'When the fund first invested', 'LOOK_THROUGH_HOLDING', 'Holding', 5),
    ('LTH_FAIR_VALUE', 'Fund Fair Value', 'CURRENCY', 'The fund''s fair value of the holding at the statement''s period end', 'LOOK_THROUGH_HOLDING', 'Value', 1),
    ('LTH_COST', 'Fund Cost', 'CURRENCY', 'What the fund has invested in the holding', 'LOOK_THROUGH_HOLDING', 'Value', 2),
    ('LTH_NET_LEVERAGE', 'Net Leverage', 'DECIMAL', 'The company''s net debt over EBITDA, as the fund reports it', 'LOOK_THROUGH_HOLDING', 'Value', 3)
) AS v(code, name, dtype, descr, dom, section, grp)
ON CONFLICT DO NOTHING;

-- ============================================================
-- 3. Templates
-- ============================================================

INSERT INTO metadata_register.domain_templates (template_code, template_name, domain_code, description) VALUES
    ('FUND_INTEREST_STATEMENT_STANDARD', 'Standard Fund Interest Statement', 'FUND_INTEREST_STATEMENT', 'One general partner statement of our interest in a fund'),
    ('LOOK_THROUGH_HOLDING_STANDARD', 'Standard Look-Through Holding', 'LOOK_THROUGH_HOLDING', 'One holding a fund reports on its statement')
ON CONFLICT (template_code) DO NOTHING;

INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, a.attribute_code IN ('FIS_PERIOD_END', 'FIS_ENDING_NAV'), 100, COALESCE(a.display_group, 0)
FROM metadata_register.domain_templates t
JOIN metadata_register.attribute_register a
  ON a.domain_code = t.domain_code AND a.client_id IS NULL
WHERE t.template_code IN ('FUND_INTEREST_STATEMENT_STANDARD', 'LOOK_THROUGH_HOLDING_STANDARD')
  AND (a.attribute_code LIKE 'FIS\_%' OR a.attribute_code LIKE 'LTH\_%')
  AND NOT EXISTS (
      SELECT 1 FROM metadata_register.template_attribute_assignments x
      WHERE x.template_id = t.id AND x.attribute_id = a.id
  );

-- ============================================================
-- 4. Relationships
-- ============================================================

INSERT INTO metadata_register.relationship_types (
    relationship_code, relationship_name, parent_domain_code, child_domain_code,
    description, cardinality, is_required
) VALUES
    ('FIS_SECURITY', 'Statement of fund interest', 'FUND_INTEREST_STATEMENT', 'SECURITY', 'The interest in a fund (a security) this statement reports on', 'MANY_TO_ONE', TRUE),
    ('LTH_STATEMENT', 'Holding on statement', 'LOOK_THROUGH_HOLDING', 'FUND_INTEREST_STATEMENT', 'The statement that reports this holding', 'MANY_TO_ONE', TRUE)
ON CONFLICT (relationship_code) DO UPDATE SET
    relationship_name = EXCLUDED.relationship_name,
    parent_domain_code = EXCLUDED.parent_domain_code,
    child_domain_code = EXCLUDED.child_domain_code,
    description = EXCLUDED.description,
    cardinality = EXCLUDED.cardinality,
    is_required = EXCLUDED.is_required;

-- ============================================================
-- 5. Cash flow types for an interest in a fund
-- ============================================================

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, '[]'::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('CAPITAL_CALL', 'Capital call', 40),
    ('DISTRIBUTION', 'Distribution', 41),
    ('RETURN_OF_CAPITAL', 'Return of capital', 42)
) AS v(code, label, ord) ON TRUE
WHERE rl.list_code = 'CASHFLOW_TYPE'
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 6. The security surface definition
-- ============================================================
-- The shell a security's page reads. It has no tabs of its own: its handoffs send each security to
-- the surface for its asset class, and a security no handoff takes keeps its record page.

INSERT INTO public.surface_definitions (surface_code, surface_name, domain_code, description, is_active, is_primary)
VALUES ('SECURITY_SURFACE', 'Security', 'SECURITY',
        'A security''s page. Its handoffs open a loan, bond, equity or interest in a fund on the surface for that asset class.',
        TRUE, TRUE)
ON CONFLICT (surface_code) WHERE client_id IS NULL DO UPDATE SET
    surface_name = EXCLUDED.surface_name,
    description = EXCLUDED.description,
    is_active = TRUE,
    is_primary = TRUE,
    updated_at = NOW();
