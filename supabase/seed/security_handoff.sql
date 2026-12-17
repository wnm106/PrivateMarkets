-- A security's page opens on the surface for its asset class: loan, bond, equity, an interest in
-- another fund, a class of an asset-backed vehicle (a securitization's notes or its equity), or a class
-- of a private equity portfolio company. Each is a handoff on the SECURITY_SURFACE definition (migration
-- 20270170100000_security_surfaces); the lowest priority that qualifies wins, so a security that
-- reads as both (a fund's direct co-investment with a lien, say) opens on the first.
--
-- Each rule is a list of groups joined by OR; the rows inside a group are joined by AND. A rule tests
-- the security's own values (ASSET_CLASS, INSTRUMENT_TYPE, the OCIO classification, LIEN_PRIORITY,
-- ...), its template (TEMPLATE_CODE) or a link (a statement of the interest, FIS_SECURITY). A
-- security that no handoff takes keeps its record page.
--
-- Needs migration 20270170100000_security_surfaces (and 20270540100000_abs_structured_vehicles for the
-- asset-backed rule's attributes, 20270580100000_private_equity_investments for the private equity one). Safe to run again.

INSERT INTO public.surface_handoffs (
    surface_id, handoff_code, handoff_name, description, target_surface_code,
    qualification_priority, applicability_rules
)
SELECT s.id, h.code, h.name, h.descr, h.target, h.priority, h.rules::jsonb
FROM public.surface_definitions s
CROSS JOIN (VALUES
    ('ABS', 'Asset-backed', 'A class of notes or the equity of a securitization or SPV (RMBS, CMBS, CRE CLO, a whole-loan vehicle) opens on the asset-backed surface: its collateral projected, the capital stack and waterfall, and the next payment and every payment to maturity for the class and each position. It comes first: a floating-rate note would otherwise read as a loan.',
     'security-abs', 5,
     '{"conditions": [
        {"attributeCode": "ASSET_CLASS", "operator": "equals", "value": "ABS", "group": 1},
        {"attributeCode": "INSTRUMENT_TYPE", "operator": "in", "value": ["ABS_NOTE", "RMBS", "CMBS", "CRE_CLO_NOTE", "ABS_RESIDUAL"], "group": 2},
        {"attributeCode": "ABS_CLASS_PRIORITY", "operator": "is_not_null", "group": 3},
        {"attributeCode": "ABS_IS_RESIDUAL", "operator": "equals", "value": "true", "group": 4}
     ]}'),
    ('FUND_INTEREST', 'Interest in a fund', 'An interest in another fund (a primary or secondary LP interest, or a separate account) opens on the fund interest surface: commitment and calls, the general partner''s NAV statements, look-through holdings and returns.',
     'security-fund', 10,
     '{"conditions": [
        {"attributeCode": "OCIO_ASSET_TYPE", "operator": "in", "value": ["FUND", "SEPARATE_ACCOUNT"], "group": 1},
        {"attributeCode": "ASSET_CLASS", "operator": "equals", "value": "Investment_Company", "group": 2},
        {"attributeCode": "INSTRUMENT_TYPE", "operator": "in", "value": ["FUND_INTEREST", "LP_INTEREST"], "group": 3},
        {"attributeCode": "TEMPLATE_CODE", "operator": "equals", "value": "OCIO_SECURITY_FUND", "group": 4},
        {"attributeCode": "FIS_SECURITY", "operator": "relationship_present", "group": 5}
     ]}'),
    ('PRIVATE_EQUITY', 'Private equity', 'A class of a private equity portfolio company (its preferred, common or incentive units) opens on the private equity surface: the company''s full cap table from its debt down, what each class and holder is worth through the waterfall, the planned infusions and realizations, and the equity cash flows of each of our funds and vehicles. It comes before equity: a buyout''s common would otherwise read as plain equity.',
     'security-pe', 15,
     '{"conditions": [
        {"attributeCode": "ASSET_CLASS", "operator": "equals", "value": "PRIVATE_EQUITY", "group": 1},
        {"attributeCode": "PE_CLASS_KIND", "operator": "in", "value": ["PREFERRED", "COMMON", "INCENTIVE"], "group": 2}
     ]}'),
    ('EQUITY', 'Equity', 'Common and preferred equity, warrants and direct equity co-investments open on the equity surface: shares held, price history, volatility and drawdown, ownership and returns.',
     'security-equity', 20,
     '{"conditions": [
        {"attributeCode": "INSTRUMENT_TYPE", "operator": "in", "value": ["WARRANT", "PREFERRED_EQUITY", "COMMON_EQUITY", "COMMON_STOCK", "EQUITY"], "group": 1},
        {"attributeCode": "ASSET_CLASS", "operator": "equals", "value": "Equity", "group": 2},
        {"attributeCode": "OCIO_ASSET_TYPE", "operator": "equals", "value": "DIRECT", "group": 3},
        {"attributeCode": "OCIO_ASSET_CLASS", "operator": "equals", "value": "PRIVATE_EQUITY", "group": 3, "join": "AND"}
     ]}'),
    ('BOND', 'Bond', 'Bonds and notes open on the bond surface: coupon and maturity, yield, duration, convexity and DV01, ratings and returns.',
     'security-bond', 30,
     '{"conditions": [
        {"attributeCode": "ASSET_CLASS", "operator": "in", "value": ["Bond", "High_Yield"], "group": 1},
        {"attributeCode": "TEMPLATE_CODE", "operator": "equals", "value": "SECURITY_BOND", "group": 2},
        {"attributeCode": "INSTRUMENT_TYPE", "operator": "in", "value": ["BOND", "CORPORATE_BOND", "HIGH_YIELD_BOND", "NOTE"], "group": 3}
     ]}'),
    ('LOAN', 'Loan', 'Term loans, delayed draw loans, revolvers, second lien and mezzanine loans open on the loan surface: terms, funded and unfunded positions, spread, credit risk and income.',
     'security-loan', 40,
     '{"conditions": [
        {"attributeCode": "ASSET_CLASS", "operator": "in", "value": ["Senior_Loan", "Mezzanine"], "group": 1},
        {"attributeCode": "INSTRUMENT_TYPE", "operator": "in", "value": ["LOAN", "TERM_LOAN", "DELAYED_DRAW_TERM_LOAN", "REVOLVING_CREDIT", "SECOND_LIEN_LOAN", "UNITRANCHE", "MEZZANINE", "Mezz Note"], "group": 2},
        {"attributeCode": "LIEN_PRIORITY", "operator": "is_not_null", "group": 3},
        {"attributeCode": "CLO_LOAN_TYPE", "operator": "is_not_null", "group": 4},
        {"attributeCode": "SPREAD_BPS", "operator": "is_not_null", "group": 5},
        {"attributeCode": "OCIO_ASSET_TYPE", "operator": "equals", "value": "DIRECT", "group": 6},
        {"attributeCode": "OCIO_ASSET_CLASS", "operator": "equals", "value": "PRIVATE_CREDIT", "group": 6, "join": "AND"}
     ]}')
) AS h(code, name, descr, target, priority, rules)
WHERE s.surface_code = 'SECURITY_SURFACE'
ON CONFLICT (surface_id, handoff_code) DO UPDATE SET
    handoff_name = EXCLUDED.handoff_name, description = EXCLUDED.description,
    target_surface_code = EXCLUDED.target_surface_code,
    qualification_priority = EXCLUDED.qualification_priority,
    applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();

-- A security's own address (/securities/<id>) opens its surface, for every client (the default row,
-- client_id NULL). /securities/<id>/surface asks these handoffs which surface to mount; a security
-- no handoff takes goes straight on to its record page. A client's administrators can change or
-- turn this off for their own client under Record surfaces; an existing default is left alone.
INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url)
VALUES (NULL, 'SECURITY', 'Security', '/securities/{id}/surface')
ON CONFLICT (client_id, domain_code) DO NOTHING;

-- A capital stack tranche that is one of a deal's securities (linked to it by
-- CAPSTACK_TRANCHE_SECURITY) opens on that security's surface, so it lands on the loan, bond or
-- equity surface for its asset class. A tranche with no security (the sponsor's equity, an
-- outside lender's debt) keeps its record page. An existing default is left alone.
INSERT INTO public.record_surfaces (client_id, domain_code, surface_name, surface_url)
VALUES (NULL, 'CAPITAL_STACK_TRANCHE', 'Security', '/records/{id}/linked?link=CAPSTACK_TRANCHE_SECURITY')
ON CONFLICT (client_id, domain_code) DO NOTHING;
