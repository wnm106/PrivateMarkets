-- One client's AML policy, held as data (docs/INVESTOR_KYC_AML.md, 3.6):
-- the policy row, the requirement rules and the populations they apply to,
-- the risk factors, and country risk. Needs 20270450110000. Safe to run again:
-- each row is written by its code and a rerun replaces this seed's values.
--
-- The policy follows the settled decisions of 2026-11-30: one approver for Low
-- and Medium cases and for PEP and adverse media hits, two for High cases and
-- every sanctions hit, false positives included.
--
-- Country risk is a starting set for the compliance team to keep current from
-- the FATF lists and the Basel AML Index each time they change; the platform
-- reads only these rows. A country with no row is Low.

DO $$
DECLARE
    v_client uuid;
    v_pop jsonb;
    r record;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    IF v_client IS NULL OR to_regclass('kyc.policies') IS NULL THEN
        RAISE NOTICE 'Skipping the KYC policy seed: client % or the kyc schema is missing', v_client;
        RETURN;
    END IF;

    -- ---------- the policy ----------
    INSERT INTO kyc.policies (client_id, default_screening_provider, ubo_threshold_pct, high_risk_ubo_threshold_pct,
                              refresh_months, review_notice_days, approvals_by_rating, approvals_by_hit_list,
                              case_days, rating_bands, due_level_by_rating, retention_years)
    VALUES (v_client, 'WORLD_CHECK', 25, 10,
            '{"LOW": 36, "MEDIUM": 24, "HIGH": 12}', 60,
            '{"LOW": 1, "MEDIUM": 1, "HIGH": 2}',
            '{"PEP": 1, "ADVERSE_MEDIA": 1, "ENFORCEMENT": 1, "STATE_OWNED": 1, "SANCTIONS": 2}',
            '{"ONBOARDING": 30, "PERIODIC_REFRESH": 30, "TRIGGER_EVENT": 14, "NEW_SUBSCRIPTION": 30, "ADMINISTRATOR_REPORT": 14}',
            '[{"rating": "LOW", "from": 0}, {"rating": "MEDIUM", "from": 4}, {"rating": "HIGH", "from": 8}]',
            '{"LOW": "STANDARD", "MEDIUM": "STANDARD", "HIGH": "ENHANCED", "PROHIBITED": "ENHANCED"}', 5)
    ON CONFLICT (client_id) DO UPDATE SET
        default_screening_provider = EXCLUDED.default_screening_provider,
        ubo_threshold_pct = EXCLUDED.ubo_threshold_pct,
        high_risk_ubo_threshold_pct = EXCLUDED.high_risk_ubo_threshold_pct,
        refresh_months = EXCLUDED.refresh_months,
        review_notice_days = EXCLUDED.review_notice_days,
        approvals_by_rating = EXCLUDED.approvals_by_rating,
        approvals_by_hit_list = EXCLUDED.approvals_by_hit_list,
        case_days = EXCLUDED.case_days,
        rating_bands = EXCLUDED.rating_bands,
        due_level_by_rating = EXCLUDED.due_level_by_rating,
        retention_years = EXCLUDED.retention_years,
        updated_at = NOW();

    -- ---------- the populations requirement rules apply to ----------
    CREATE TEMP TABLE t_pop (code text, name text, description text, conditions jsonb) ON COMMIT DROP;
    INSERT INTO t_pop VALUES
        ('KYC_US_INVESTORS', 'KYC: US investors', 'Investors domiciled in the United States.',
         '[{"attribute_code": "INVESTOR_DOMICILE", "operator": "equals", "value": "US"}]'),
        ('KYC_NON_US_INVESTORS', 'KYC: non-US investors', 'Investors domiciled outside the United States.',
         '[{"attribute_code": "INVESTOR_DOMICILE", "operator": "not_equals", "value": "US"}]'),
        ('KYC_COMPANIES', 'KYC: companies and partnerships', 'Investors that are corporations, LLCs, partnerships or funds.',
         '[{"attribute_code": "INVESTOR_LEGAL_FORM", "operator": "in", "value": "[\"CORPORATION\", \"LLC\", \"PARTNERSHIP\", \"FUND\"]"}]'),
        ('KYC_TRUSTS', 'KYC: trusts and foundations', 'Investors that are trusts or foundations.',
         '[{"attribute_code": "INVESTOR_LEGAL_FORM", "operator": "in", "value": "[\"TRUST\", \"FOUNDATION\"]"}]'),
        ('KYC_PRIVATE_WEALTH', 'KYC: private wealth', 'Family offices, whose eligibility as accredited investors or qualified purchasers needs evidence.',
         '[{"attribute_code": "INVESTOR_TYPE", "operator": "equals", "value": "FAMILY_OFFICE"}]');

    INSERT INTO public.population_filters (client_id, domain_code, filter_name, description, conditions, population_code)
    SELECT v_client, 'INVESTOR', p.name, p.description, p.conditions, p.code FROM t_pop p
    ON CONFLICT (client_id, population_code) WHERE population_code IS NOT NULL
    DO UPDATE SET filter_name = EXCLUDED.filter_name, description = EXCLUDED.description,
                  conditions = EXCLUDED.conditions, updated_at = NOW();

    -- ---------- requirement rules ----------
    -- party_roles empty on a PARTY rule means the beneficial owners (at the policy's
    -- threshold) and every controller. validity_months is how long evidence stands
    -- once received; blank means until the next refresh (an ID lapses at its expiry).
    CREATE TEMP TABLE t_rule (code text, req text, applies_to text, roles text[], kind text, pop text,
                              level text, validity int, blocks boolean, description text, n int) ON COMMIT DROP;
    INSERT INTO t_rule VALUES
        ('US_TAX_FORM',      'W9',                   'INVESTOR', '{}', NULL, 'KYC_US_INVESTORS',     'STANDARD', NULL, TRUE,  'A US investor gives a W-9.', 10),
        ('NON_US_TAX_FORM',  'W8BEN_E',              'INVESTOR', '{}', NULL, 'KYC_NON_US_INVESTORS', 'STANDARD', 36,   TRUE,  'A non-US investor gives a W-8BEN-E, valid for three calendar years.', 11),
        ('CRS',              'CRS_SELF_CERT',        'INVESTOR', '{}', NULL, 'KYC_NON_US_INVESTORS', 'STANDARD', NULL, TRUE,  'A non-US investor self-certifies its CRS classification.', 12),
        ('INCORPORATION',    'CERT_OF_INCORPORATION','INVESTOR', '{}', NULL, 'KYC_COMPANIES',        'STANDARD', NULL, TRUE,  'A company or partnership shows it exists.', 20),
        ('DIRECTORS',        'REGISTER_OF_DIRECTORS','INVESTOR', '{}', NULL, 'KYC_COMPANIES',        'STANDARD', NULL,   TRUE,  'A company''s register of directors, dated within three months when received.', 21),
        ('MEMBERS',          'REGISTER_OF_MEMBERS',  'INVESTOR', '{}', NULL, 'KYC_COMPANIES',        'STANDARD', NULL,   TRUE,  'A company''s register of members, dated within three months when received.', 22),
        ('TRUST_DEED',       'TRUST_DEED',           'INVESTOR', '{}', NULL, 'KYC_TRUSTS',           'STANDARD', NULL, TRUE,  'A trust or foundation gives its deed or charter.', 23),
        ('OWNERSHIP',        'OWNERSHIP_CHART',      'INVESTOR', '{}', NULL, NULL,                   'STANDARD', NULL,   TRUE,  'Every investor shows who owns and controls it.', 24),
        ('SIGNATORIES',      'SIGNATORY_LIST',       'INVESTOR', '{}', NULL, NULL,                   'STANDARD', NULL,   TRUE,  'Every investor names who may sign and give instructions.', 25),
        ('ELIGIBILITY',      'ACCREDITATION_LETTER', 'INVESTOR', '{}', NULL, 'KYC_PRIVATE_WEALTH',   'STANDARD', NULL,   TRUE,  'Private wealth shows it is an accredited investor or qualified purchaser.', 26),
        ('UBO_ID',           'CERTIFIED_ID',         'PARTY',    '{}', 'NATURAL_PERSON', NULL,       'STANDARD', NULL, TRUE,  'Each beneficial owner and controller gives a certified ID. It lapses when the ID expires.', 30),
        ('UBO_ADDRESS',      'PROOF_OF_ADDRESS',     'PARTY',    '{}', 'NATURAL_PERSON', NULL,       'STANDARD', NULL,   TRUE,  'Each beneficial owner and controller gives a proof of address dated within three months.', 31),
        ('SIGNATORY_ID',     'CERTIFIED_ID',         'PARTY',    '{SIGNATORY}', 'NATURAL_PERSON', NULL, 'STANDARD', NULL, FALSE, 'Each authorised signatory gives a certified ID.', 32),
        ('WEALTH',           'SOURCE_OF_WEALTH',     'INVESTOR', '{}', NULL, NULL,                   'ENHANCED', NULL, TRUE,  'Enhanced due diligence: how the investor or its owners came by their wealth.', 40),
        ('FUNDS',            'SOURCE_OF_FUNDS',      'INVESTOR', '{}', NULL, NULL,                   'ENHANCED', NULL, TRUE,  'Enhanced due diligence: where this subscription''s money comes from.', 41),
        ('SENIOR_SIGN_OFF',  'SENIOR_APPROVAL',      'INVESTOR', '{}', NULL, NULL,                   'ENHANCED', NULL, TRUE,  'Enhanced due diligence: senior management approves the relationship.', 42);

    FOR r IN SELECT * FROM t_rule LOOP
        INSERT INTO kyc.requirement_rules (client_id, rule_code, requirement_type_code, applies_to, party_roles, party_kind,
                                           population_filter_id, from_due_level, validity_months, blocks_approval, description, display_order)
        VALUES (v_client, r.code, r.req, r.applies_to, r.roles, r.kind,
                (SELECT id FROM public.population_filters WHERE client_id = v_client AND population_code = r.pop),
                r.level, r.validity, r.blocks, r.description, r.n)
        ON CONFLICT (client_id, rule_code) DO UPDATE SET
            requirement_type_code = EXCLUDED.requirement_type_code, applies_to = EXCLUDED.applies_to,
            party_roles = EXCLUDED.party_roles, party_kind = EXCLUDED.party_kind,
            population_filter_id = EXCLUDED.population_filter_id, from_due_level = EXCLUDED.from_due_level,
            validity_months = EXCLUDED.validity_months, blocks_approval = EXCLUDED.blocks_approval,
            description = EXCLUDED.description, display_order = EXCLUDED.display_order, is_active = TRUE;
    END LOOP;

    -- ---------- risk factors ----------
    INSERT INTO kyc.risk_factors (client_id, factor_code, label, reads, bands, prohibits, display_order) VALUES
        (v_client, 'INVESTOR_TYPE', 'Investor type', 'INVESTOR_TYPE',
         '[{"value": "PENSION", "points": 0}, {"value": "INSURANCE", "points": 0}, {"value": "ENDOWMENT", "points": 0},
           {"value": "GENERAL_PARTNER", "points": 0}, {"value": "FOUNDATION", "points": 1}, {"value": "FUND_OF_FUNDS", "points": 1},
           {"value": "FAMILY_OFFICE", "points": 2}, {"points": 3}]', '{}', 1),
        (v_client, 'COUNTRY', 'Country risk of domicile and every party', 'COUNTRY_RISK',
         '[{"value": "LOW", "points": 0}, {"value": "MEDIUM", "points": 2}, {"value": "HIGH", "points": 4}]', '{PROHIBITED}', 2),
        (v_client, 'PEP', 'Politically exposed person among the parties', 'PEP_AMONG_PARTIES',
         '[{"value": "YES", "points": 4}, {"points": 0}]', '{}', 3),
        (v_client, 'LAYERS', 'Ownership layers', 'OWNERSHIP_LAYERS',
         '[{"from": 3, "points": 3}, {"from": 2, "points": 1}, {"points": 0}]', '{}', 4),
        (v_client, 'BEARER', 'Bearer shares or nominees', 'BEARER_SHARES',
         '[{"value": "YES", "points": 4}, {"points": 0}]', '{}', 5),
        (v_client, 'ADVERSE_MEDIA', 'Confirmed adverse media', 'CONFIRMED_ADVERSE_MEDIA',
         '[{"value": "YES", "points": 3}, {"points": 0}]', '{}', 6),
        (v_client, 'SANCTIONS', 'Confirmed sanctions match', 'CONFIRMED_SANCTIONS',
         '[{"points": 0}]', '{YES}', 7)
    ON CONFLICT (client_id, factor_code) DO UPDATE SET
        label = EXCLUDED.label, reads = EXCLUDED.reads, bands = EXCLUDED.bands,
        prohibits = EXCLUDED.prohibits, display_order = EXCLUDED.display_order, is_active = TRUE;

    -- ---------- country risk ----------
    INSERT INTO kyc.country_risk (client_id, country_code, rating, basis, valid_from) VALUES
        (v_client, 'KP', 'PROHIBITED', 'FATF call for action', DATE '2020-01-01'),
        (v_client, 'IR', 'PROHIBITED', 'FATF call for action', DATE '2020-01-01'),
        (v_client, 'MM', 'HIGH', 'FATF call for action (enhanced due diligence)', DATE '2020-01-01'),
        (v_client, 'SY', 'HIGH', 'FATF increased monitoring', DATE '2020-01-01'),
        (v_client, 'YE', 'HIGH', 'FATF increased monitoring', DATE '2020-01-01'),
        (v_client, 'VE', 'HIGH', 'FATF increased monitoring', DATE '2020-01-01'),
        (v_client, 'HT', 'HIGH', 'FATF increased monitoring', DATE '2020-01-01'),
        (v_client, 'SS', 'HIGH', 'FATF increased monitoring', DATE '2020-01-01'),
        (v_client, 'KY', 'MEDIUM', 'Internal: offshore financial centre', DATE '2020-01-01'),
        (v_client, 'VG', 'MEDIUM', 'Internal: offshore financial centre', DATE '2020-01-01'),
        (v_client, 'BM', 'MEDIUM', 'Internal: offshore financial centre', DATE '2020-01-01'),
        (v_client, 'PA', 'MEDIUM', 'Internal: offshore financial centre', DATE '2020-01-01'),
        (v_client, 'AE', 'MEDIUM', 'Internal: Basel AML Index', DATE '2020-01-01')
    ON CONFLICT (client_id, country_code, valid_from) DO UPDATE SET rating = EXCLUDED.rating, basis = EXCLUDED.basis;
END $$;

-- The hold (docs/INVESTOR_KYC_AML.md 3.8, decision 5): while an investor is On
-- hold, a new link of these types is refused: a call or distribution allocated
-- to its commitment, a bank movement to or from it, a new commitment.
UPDATE metadata_register.relationship_types
SET refused_while_on_hold = TRUE
WHERE relationship_code IN ('ACTIVITY_COMMITMENT', 'BANK_TXN_INVESTOR', 'COMMITMENT_INVESTOR')
  AND NOT refused_while_on_hold;
