-- Shared shape facts, and the fund home for every fund that holds positions
-- (docs/SURFACE_SHAPE.md).
--
-- A shape fact is worked out from what a record holds (public.shape_facts) and tested by surface
-- rules like any attribute. These are the platform's own; a client adds or replaces one with a
-- row of its own (same domain and code, client_id set).
--
-- A fund that holds positions opens on the fund home (surfaces/fund-home). The CLO (priority 10)
-- and BDC (20) handoffs qualify first, so those funds keep their own pages. The handoff is
-- written on every FUND_SURFACE definition, the platform one and any client's own copy.
--
-- Needs migrations 20261127230000_surface_handoffs and 20270120100000_shape_facts.
-- Safe to run again.

-- A fund's book is its own positions and its sleeves' (FUND_PARENT down), as compliance
-- consolidates it. A position's deal is through its tranche.
WITH book AS (
    SELECT '[{"relationship_code":"FUND_PARENT","direction":"DOWN","recursive":true,"self":true},{"relationship_code":"POSITION_FUND","direction":"UP"}]'::jsonb AS positions,
           '[{"relationship_code":"FUND_PARENT","direction":"DOWN","recursive":true,"self":true},{"relationship_code":"POSITION_FUND","direction":"UP"},{"relationship_code":"POSITION_TRANCHE","direction":"DOWN"},{"relationship_code":"TRANCHE_DEAL","direction":"DOWN"}]'::jsonb AS deals
)
INSERT INTO metadata_register.shape_facts (client_id, domain_code, fact_code, fact_name, description, path, attribute_code, aggregate)
SELECT NULL, v.domain_code, v.fact_code, v.fact_name, v.description, v.path, v.attribute_code, v.aggregate
FROM book, LATERAL (VALUES
    ('FUND', 'SLEEVE_COUNT', 'Sleeves', 'Funds directly under this one (FUND_PARENT).',
     '[{"relationship_code":"FUND_PARENT","direction":"DOWN"}]'::jsonb, NULL, 'COUNT'),
    ('FUND', 'POSITION_COUNT', 'Positions held', 'Positions held by the fund or any fund under it.',
     book.positions, NULL, 'COUNT'),
    ('FUND', 'DEAL_COUNT', 'Deals held', 'Deals the fund''s positions finance, through their tranches.',
     book.deals, NULL, 'COUNT'),
    ('FUND', 'STRATEGY_COUNT', 'Strategies held', 'Distinct strategies (DEAL_STRATEGY) of the deals the fund holds. 1 means the fund page has no strategy level.',
     book.deals, 'DEAL_STRATEGY', 'COUNT_DISTINCT'),
    ('FUND', 'STRATEGIES', 'Strategies', 'The strategy codes of the deals the fund holds, comma separated.',
     book.deals, 'DEAL_STRATEGY', 'LIST'),
    ('DEAL', 'POSITION_COUNT', 'Positions held', 'Positions in any tranche of the deal.',
     '[{"relationship_code":"TRANCHE_DEAL","direction":"UP"},{"relationship_code":"POSITION_TRANCHE","direction":"UP"}]'::jsonb, NULL, 'COUNT'),
    ('DEAL', 'FUND_COUNT', 'Funds holding it', 'Funds holding a position in any tranche of the deal.',
     '[{"relationship_code":"TRANCHE_DEAL","direction":"UP"},{"relationship_code":"POSITION_TRANCHE","direction":"UP"},{"relationship_code":"POSITION_FUND","direction":"DOWN"}]'::jsonb, NULL, 'COUNT')
) AS v(domain_code, fact_code, fact_name, description, path, attribute_code, aggregate)
ON CONFLICT (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), domain_code, fact_code) DO UPDATE SET
    fact_name = EXCLUDED.fact_name, description = EXCLUDED.description, path = EXCLUDED.path,
    attribute_code = EXCLUDED.attribute_code, aggregate = EXCLUDED.aggregate, is_active = TRUE, updated_at = now();

-- Off (Dec 14): Bill wants a fund to open on the fund page with its standard tabs (NAV, Pacing,
-- Activity, Review, Returns, Liquidity, Investors, Exposure, Compliance, Narrative). The handoff is
-- kept, inactive, so the fund home can be switched back on; a rerun leaves it off.
INSERT INTO public.surface_handoffs (
    surface_id, handoff_code, handoff_name, description, target_surface_code,
    qualification_priority, applicability_rules, is_active
)
SELECT s.id, 'FUND_HOME', 'Fund home',
       'A fund that holds positions opens on the fund home: fund, strategy, deal and position in one tree. A fund with one strategy has no strategy level, and each strategy shows only its own figures.',
       'fund-home', 90,
       jsonb_build_object('logic', 'AND', 'conditions', jsonb_build_array(
           jsonb_build_object('attributeCode', 'POSITION_COUNT', 'operator', 'gt', 'value', 0))),
       FALSE
FROM public.surface_definitions s
WHERE s.surface_code = 'FUND_SURFACE'
ON CONFLICT (surface_id, handoff_code) DO UPDATE SET
    handoff_name = EXCLUDED.handoff_name, description = EXCLUDED.description,
    target_surface_code = EXCLUDED.target_surface_code,
    qualification_priority = EXCLUDED.qualification_priority,
    applicability_rules = EXCLUDED.applicability_rules, is_active = FALSE, updated_at = now();
