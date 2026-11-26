-- Investor surface: what an investor record, a commitment, a vehicle and a
-- capital account statement need to hold so one investor can be read across
-- every fund it is in.
--
-- Until now an investor carried one field (Investor Type), a fund said nothing
-- about what kind of vehicle it is, a commitment had no date, and a capital
-- account statement gave contributions to date but not distributions to date.
--
--   INVESTOR             domicile, tax status, assets under management, private
--                        markets target, investor since, KYC status, consultant
--   INVESTOR_COMMITMENT  commitment date
--   FUND                 vehicle role: main fund, parallel fund, feeder,
--                        co-invest vehicle, separate account, or the fund
--                        program the vehicles belong to
--   CAPITAL_ACCOUNT      distributed to date
--
-- A capital account statement (PCAP) kept as a document gets its own document
-- type, and the surface joins the Funds & investors module.
--
-- Metadata only: no records. Safe to run again.

-- ============================================================
-- 1. Controlled lists
-- ============================================================

INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description) VALUES
    ('FUND_VEHICLE_ROLE', 'Vehicle role', 'FUND', 'What kind of vehicle a fund record is within its fund program'),
    ('INVESTOR_TAX_STATUS', 'Investor tax status', 'INVESTOR', 'How the investor is taxed'),
    ('INVESTOR_KYC_STATUS', 'Investor KYC status', 'INVESTOR', 'Where the investor stands on know-your-customer checks')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, synonyms)
SELECT rl.id, v.code, v.label, v.ord, v.synonyms::jsonb
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('FUND_VEHICLE_ROLE', 'PROGRAM', 'Fund program', 1, '["Fund family","Master program"]'),
    ('FUND_VEHICLE_ROLE', 'MAIN_FUND', 'Main fund', 2, '["Main fund","Flagship","Commingled fund"]'),
    ('FUND_VEHICLE_ROLE', 'PARALLEL_FUND', 'Parallel fund', 3, '["Parallel fund","Parallel vehicle","Onshore fund"]'),
    ('FUND_VEHICLE_ROLE', 'FEEDER', 'Feeder fund', 4, '["Feeder","Offshore feeder","Blocker"]'),
    ('FUND_VEHICLE_ROLE', 'CO_INVEST', 'Co-invest vehicle', 5, '["Co-invest","Co-investment","Coinvest","Sidecar"]'),
    ('FUND_VEHICLE_ROLE', 'SMA', 'Separate account', 6, '["SMA","Separately managed account","Fund of one"]'),
    ('INVESTOR_TAX_STATUS', 'TAXABLE', 'Taxable', 1, '["US taxable"]'),
    ('INVESTOR_TAX_STATUS', 'TAX_EXEMPT', 'Tax-exempt', 2, '["US tax-exempt","Tax exempt","ERISA"]'),
    ('INVESTOR_TAX_STATUS', 'NON_US', 'Non-US', 3, '["Non US","Foreign","Offshore"]'),
    ('INVESTOR_KYC_STATUS', 'CLEARED', 'Cleared', 1, '["Complete","Approved"]'),
    ('INVESTOR_KYC_STATUS', 'IN_REVIEW', 'In review', 2, '["Pending","In progress"]'),
    ('INVESTOR_KYC_STATUS', 'REFRESH_DUE', 'Refresh due', 3, '["Expired","Renewal due"]'),
    ('INVESTOR_KYC_STATUS', 'NOT_STARTED', 'Not started', 4, '[]')
) AS v(list_code, code, label, ord, synonyms) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

-- ============================================================
-- 2. Attributes
-- ============================================================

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
       v.tv, CASE WHEN v.tv THEN 'VALID_TIME' ELSE 'NONE' END
FROM (VALUES
    ('INVESTOR_DOMICILE', 'Domicile', 'REFERENCE_LIST', 'Country the investor is domiciled in', 'INVESTOR', 'COUNTRY', 'Profile', 2, FALSE),
    ('INVESTOR_TAX_STATUS', 'Tax Status', 'REFERENCE_LIST', 'Taxable, tax-exempt or non-US. It decides which vehicle of a fund the investor comes in through.', 'INVESTOR', 'INVESTOR_TAX_STATUS', 'Profile', 3, FALSE),
    ('INVESTOR_AUM', 'Assets Under Management', 'CURRENCY', 'The investor''s total assets', 'INVESTOR', NULL, 'Size', 1, TRUE),
    ('INVESTOR_PM_TARGET_PCT', 'Private Markets Target', 'PERCENTAGE', 'Share of total assets the investor aims to hold in private markets', 'INVESTOR', NULL, 'Size', 2, TRUE),
    ('INVESTOR_SINCE', 'Investor Since', 'DATE', 'Date the relationship began', 'INVESTOR', NULL, 'Relationship', 1, FALSE),
    ('INVESTOR_KYC_STATUS', 'KYC Status', 'REFERENCE_LIST', 'Where the investor stands on know-your-customer checks', 'INVESTOR', 'INVESTOR_KYC_STATUS', 'Relationship', 2, FALSE),
    ('INVESTOR_CONSULTANT', 'Consultant', 'STRING', 'The investment consultant or advisor the investor works through', 'INVESTOR', NULL, 'Relationship', 3, FALSE),
    ('COMMITMENT_DATE', 'Commitment Date', 'DATE', 'Date the investor was admitted to the fund with this commitment', 'INVESTOR_COMMITMENT', NULL, 'Capital', 0, FALSE),
    ('FUND_VEHICLE_ROLE', 'Vehicle Role', 'REFERENCE_LIST', 'What kind of vehicle this fund record is: the fund program, its main fund, a parallel fund, a feeder, a co-invest vehicle or a separate account', 'FUND', 'FUND_VEHICLE_ROLE', 'General', 0, FALSE),
    ('CAPACCT_DISTRIBUTED_ITD', 'Distributed to Date', 'CURRENCY', 'Distributions since inception, as a positive amount', 'CAPITAL_ACCOUNT', NULL, 'Commitment', 3, TRUE)
) AS v(code, name, dtype, descr, dom, list, section, grp, tv)
ON CONFLICT (attribute_code) DO UPDATE
SET attribute_name = EXCLUDED.attribute_name,
    description = EXCLUDED.description,
    data_type = EXCLUDED.data_type,
    domain_code = EXCLUDED.domain_code,
    reference_list_code = EXCLUDED.reference_list_code,
    display_section = EXCLUDED.display_section,
    display_group = EXCLUDED.display_group,
    is_visible = TRUE;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

-- The investor, commitment and capital account fields join their standard templates.
INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order
)
SELECT t.id, a.id, FALSE, 100, COALESCE(a.display_group, 0)
FROM metadata_register.attribute_register a
JOIN metadata_register.domain_templates t
  ON t.domain_code = a.domain_code
 AND t.template_code = a.domain_code || '_STANDARD'
WHERE a.attribute_code IN (
    'INVESTOR_DOMICILE', 'INVESTOR_TAX_STATUS', 'INVESTOR_AUM', 'INVESTOR_PM_TARGET_PCT',
    'INVESTOR_SINCE', 'INVESTOR_KYC_STATUS', 'INVESTOR_CONSULTANT',
    'COMMITMENT_DATE', 'CAPACCT_DISTRIBUTED_ITD'
)
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- Vehicle Role sits wherever Fund Structure already sits on a fund template.
INSERT INTO metadata_register.template_attribute_assignments (
    template_id, attribute_id, is_required, precedence_rank, display_order, section_id
)
SELECT beside.template_id, added.id, FALSE, 100, beside.display_order, beside.section_id
FROM metadata_register.template_attribute_assignments beside
JOIN metadata_register.attribute_register structure
    ON structure.id = beside.attribute_id AND structure.attribute_code = 'FUND_STRUCTURE'
JOIN metadata_register.attribute_register added ON added.attribute_code = 'FUND_VEHICLE_ROLE'
ON CONFLICT (template_id, attribute_id) DO NOTHING;

-- ============================================================
-- 3. Column headings statements use
-- ============================================================

INSERT INTO metadata_register.attribute_aliases (attribute_id, alias_label, alias_code, domain_code, match_kind, confidence)
SELECT a.id, v.label, upper(regexp_replace(btrim(v.label), '[^A-Za-z0-9]+', '_', 'g')), a.domain_code, 'semantic', 0.950
FROM (VALUES
    ('CAPACCT_DISTRIBUTED_ITD', 'Distributions to Date'), ('CAPACCT_DISTRIBUTED_ITD', 'Cumulative Distributions'),
    ('CAPACCT_DISTRIBUTED_ITD', 'Distributions Since Inception'),
    ('COMMITMENT_DATE', 'Subscription Date'), ('COMMITMENT_DATE', 'Closing Date'), ('COMMITMENT_DATE', 'Admission Date'),
    ('FUND_VEHICLE_ROLE', 'Vehicle Type'), ('FUND_VEHICLE_ROLE', 'Entity Role'),
    ('INVESTOR_DOMICILE', 'Country of Domicile'), ('INVESTOR_DOMICILE', 'Jurisdiction'),
    ('INVESTOR_AUM', 'AUM'), ('INVESTOR_AUM', 'Total Assets'),
    ('INVESTOR_CONSULTANT', 'Investment Consultant'), ('INVESTOR_CONSULTANT', 'Advisor')
) AS v(code, label)
JOIN metadata_register.attribute_register a ON a.attribute_code = v.code
WHERE NOT EXISTS (
    SELECT 1 FROM metadata_register.attribute_aliases x
    WHERE x.attribute_id = a.id AND lower(x.alias_label) = lower(v.label)
);

-- ============================================================
-- 4. The statement as a document
-- ============================================================

INSERT INTO docs.document_types (client_id, type_code, type_name, description)
SELECT NULL, 'CAPITAL_ACCOUNT_STATEMENT', 'Capital account statement',
       'One investor''s capital account statement (PCAP) from a fund for one period.'
WHERE NOT EXISTS (
    SELECT 1 FROM docs.document_types WHERE client_id IS NULL AND type_code = 'CAPITAL_ACCOUNT_STATEMENT'
);

-- ============================================================
-- 5. The surface joins the Funds & investors module
-- ============================================================

-- Capital accounts were left out of the module when they were added; a client
-- with the module needs them to open a statement's record.
UPDATE tenancy.module_catalog
SET domain_codes = CASE WHEN 'CAPITAL_ACCOUNT' = ANY (domain_codes) THEN domain_codes ELSE domain_codes || ARRAY['CAPITAL_ACCOUNT'] END,
    surface_codes = CASE WHEN 'investors' = ANY (surface_codes) THEN surface_codes ELSE surface_codes || ARRAY['investors'] END,
    tool_hrefs = CASE WHEN '/s/investors' = ANY (tool_hrefs) THEN tool_hrefs ELSE tool_hrefs || ARRAY['/s/investors'] END
WHERE module_code = 'funds';

-- Clients that already have the module get what it gained.
INSERT INTO tenancy.client_module_grants (client_id, kind, code)
SELECT cm.client_id, v.kind, v.code
FROM tenancy.client_modules cm
CROSS JOIN (VALUES ('domain', 'CAPITAL_ACCOUNT'), ('surface', 'investors'), ('tool', '/s/investors')) AS v(kind, code)
WHERE cm.module_code = 'funds'
ON CONFLICT (client_id, kind, code) DO NOTHING;

NOTIFY pgrst, 'reload schema';
