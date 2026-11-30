-- Collateral and borrowing base for the asset-based finance deals. Safe to run again.
--
-- Two deals in BILL_MCMahON lend against a pool of collateral, each of a different kind:
--   * Project Marlowe (HALY-DEAL-MARLOWE) lends to Marlowe Leasing against EQUIPMENT LEASES.
--     Entity type COLLATERAL_EQUIPMENT_LEASE, one record per lease, attributes EQL_*,
--     linked to the deal by EQUIPMENT_LEASE_DEAL.
--   * Project Quillon (HALY-DEAL-QUILLON) lends to Quillon Credit against CONSUMER RECEIVABLE
--     POOLS. Entity type COLLATERAL_RECEIVABLE_POOL, one record per product and origination
--     quarter (a pool cut of the loan tape), attributes RCV_*, linked by RECEIVABLE_POOL_DEAL.
-- The tapes are dated 2026-10-31, the last month end before the borrowing base certificate.
--
-- A deal says what it lends against in DEAL_COLLATERAL_TYPE. Its values are the collateral
-- entity type codes (reference list COLLATERAL_TYPE), so the deal record finds its pool by type
-- and adding a collateral type needs no code: a new type, a value here, and its rules.
-- DEAL_LOANS_OUTSTANDING is the drawn balance the borrowing base is tested against (before
-- close, the draw proposed at closing). DEAL_ADVANCE_RATE already holds each deal's advance rate.
--
-- On each collateral attribute, aggregation_type says how the pool adds up: SUM for balances
-- and counts, WEIGHTED_AVG (weighted by the pool's balance) for rates, scores and terms. The
-- deal record's Collateral tab reads only that, so it draws any collateral type the same way.
--
-- Borrowing base rules (compliance.rules EQL_* and RCV_*, family BORROWING_BASE) anchor on the
-- DEAL. Each scores every deal whose DEAL_COLLATERAL_TYPE is its collateral type (an ANCHOR
-- condition and score_all_anchors), so no enrollment rows are needed. The headline rule of each
-- type (metadata borrowing_base = ADVANCE_RATE) tests loans outstanding over net eligible
-- collateral against the deal's own DEAL_ADVANCE_RATE: eligible collateral, less ineligible
-- delinquencies and excess concentrations, is the denominator; the borrowing base is that times
-- the advance rate. The other rules are concentration and pool quality tests.
--
-- The deal record (surface DEAL_PIPELINE) gets two tabs that appear only on a deal with
-- collateral, each with a variant per collateral type: Collateral (panel collateral) and
-- Borrowing base (panel borrowingBase). Its Financials tab is off on an asset-based finance deal.

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_surface uuid;
BEGIN
    SELECT id INTO v_client FROM tenancy.clients WHERE client_code = 'BILL_MCMahON';
    SELECT id INTO v_src FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL
       OR NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE client_id = v_client AND entity_code IN ('HALY-DEAL-MARLOWE', 'HALY-DEAL-QUILLON')) THEN
        RAISE NOTICE 'Skipping the collateral seed: client %, source %, or the deals are missing', v_client, v_src;
        RETURN;
    END IF;

    -- ---------- collateral entity types ----------
    INSERT INTO metadata_register.domain_types (
        domain_code, domain_name, description, client_id, group_id, parent_domain_code, is_core, display_order,
        temporal_model, as_of_date_granularity, as_of_date_label)
    SELECT v.code, v.name, v.description, v_client, d.group_id, 'DEAL', FALSE, d.display_order + v.ord,
           'VALID_TIME', 'MONTHLY', 'Tape Date'
    FROM metadata_register.domain_types d
    CROSS JOIN (VALUES
        ('COLLATERAL_EQUIPMENT_LEASE', 'Equipment Lease', 'An equipment lease pledged to an asset-based facility: the lessee, the equipment, its discounted balance, appraisal and payment status.', 1),
        ('COLLATERAL_RECEIVABLE_POOL', 'Consumer Receivable Pool', 'A cut of a consumer loan tape pledged to a receivables facility: one product and origination quarter, with its balance, credit quality and delinquency.', 2)
    ) AS v(code, name, description, ord)
    WHERE d.domain_code = 'DEAL'
    ON CONFLICT (domain_code) DO UPDATE SET
        domain_name = EXCLUDED.domain_name, description = EXCLUDED.description, client_id = EXCLUDED.client_id,
        group_id = EXCLUDED.group_id, parent_domain_code = EXCLUDED.parent_domain_code,
        temporal_model = EXCLUDED.temporal_model, as_of_date_granularity = EXCLUDED.as_of_date_granularity,
        as_of_date_label = EXCLUDED.as_of_date_label, updated_at = now();

    -- ---------- what a deal lends against ----------
    INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description, is_active, client_id)
    VALUES ('COLLATERAL_TYPE', 'Collateral type', 'DEAL', 'The kind of collateral a deal lends against. Each value is the code of the collateral entity type.', TRUE, NULL)
    ON CONFLICT (list_code) DO UPDATE SET list_name = EXCLUDED.list_name, description = EXCLUDED.description, updated_at = now();
    INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order, is_active, level)
    SELECT l.id, v.code, v.label, v.ord, TRUE, 1
    FROM metadata_register.reference_lists l
    CROSS JOIN (VALUES ('COLLATERAL_EQUIPMENT_LEASE', 'Equipment leases', 1), ('COLLATERAL_RECEIVABLE_POOL', 'Consumer receivable pools', 2)) AS v(code, label, ord)
    WHERE l.list_code = 'COLLATERAL_TYPE'
      AND NOT EXISTS (SELECT 1 FROM metadata_register.reference_list_values x WHERE x.list_id = l.id AND x.value_code = v.code);

    -- ---------- attributes ----------
    -- client NULL: the two deal fields are platform fields. The collateral fields are the client's.
    CREATE TEMP TABLE t_attr (
        code text, name text, domain text, dtype text, description text, section text, grp int,
        list_code text, list_values jsonb, time_varying boolean, agg text, weight text, own boolean) ON COMMIT DROP;
    INSERT INTO t_attr VALUES
        ('DEAL_COLLATERAL_TYPE', 'Collateral Type', 'DEAL', 'REFERENCE_LIST', 'What the facility lends against. The deal record shows its Collateral and Borrowing base tabs for a deal with collateral.', 'Terms', 1, 'COLLATERAL_TYPE', '[]', false, 'NONE', NULL, false),
        ('DEAL_LOANS_OUTSTANDING', 'Loans Outstanding', 'DEAL', 'CURRENCY', 'Drawn balance tested against the borrowing base. Before close, the draw proposed at closing.', 'Terms', 1, NULL, '[]', true, 'SUM', NULL, false),
        -- equipment leases
        ('EQL_LESSEE', 'Lessee', 'COLLATERAL_EQUIPMENT_LEASE', 'STRING', 'The company leasing the equipment. The single-lessee concentration test groups on it.', 'Lease', 1, NULL, '[]', false, 'NONE', NULL, true),
        ('EQL_LESSEE_RATING', 'Lessee Rating', 'COLLATERAL_EQUIPMENT_LEASE', 'STRING', 'The lessee''s rating or shadow rating. CCC and unrated lessees are not eligible.', 'Lease', 2, NULL, '["Investment grade","BB","B","CCC / Unrated"]', false, 'NONE', NULL, true),
        ('EQL_REGION', 'Region', 'COLLATERAL_EQUIPMENT_LEASE', 'STRING', 'Where the equipment is located.', 'Lease', 3, NULL, '["Northeast","Southeast","Midwest","Southwest","West"]', false, 'NONE', NULL, true),
        ('EQL_EQUIPMENT_TYPE', 'Equipment Type', 'COLLATERAL_EQUIPMENT_LEASE', 'STRING', 'The class of equipment, for the equipment-type concentration test and the technology cap.', 'Equipment', 4, NULL, '["Construction","Transportation","Medical","Material handling","Agricultural","Technology","Energy"]', false, 'NONE', NULL, true),
        ('EQL_EQUIPMENT_DESCRIPTION', 'Equipment', 'COLLATERAL_EQUIPMENT_LEASE', 'STRING', 'What the equipment is.', 'Equipment', 5, NULL, '[]', false, 'NONE', NULL, true),
        ('EQL_DISCOUNTED_BALANCE', 'Discounted Lease Balance', 'COLLATERAL_EQUIPMENT_LEASE', 'CURRENCY', 'Remaining lease payments discounted at the facility rate. The borrowing base advances against it.', 'Value', 6, NULL, '[]', true, 'SUM', NULL, true),
        ('EQL_ORIGINAL_COST', 'Original Equipment Cost', 'COLLATERAL_EQUIPMENT_LEASE', 'CURRENCY', 'What the equipment cost new.', 'Value', 7, NULL, '[]', false, 'SUM', NULL, true),
        ('EQL_OLV', 'Orderly Liquidation Value', 'COLLATERAL_EQUIPMENT_LEASE', 'CURRENCY', 'Appraised orderly liquidation value of the equipment.', 'Value', 8, NULL, '[]', true, 'SUM', NULL, true),
        ('EQL_REMAINING_TERM', 'Remaining Term (months)', 'COLLATERAL_EQUIPMENT_LEASE', 'INTEGER', 'Months of lease payments left. A lease with under 6 months left is not eligible.', 'Status', 9, NULL, '[]', true, 'WEIGHTED_AVG', 'EQL_DISCOUNTED_BALANCE', true),
        ('EQL_EQUIPMENT_AGE', 'Equipment Age (years)', 'COLLATERAL_EQUIPMENT_LEASE', 'DECIMAL', 'Years since the equipment was built.', 'Status', 10, NULL, '[]', true, 'WEIGHTED_AVG', 'EQL_DISCOUNTED_BALANCE', true),
        ('EQL_DAYS_PAST_DUE', 'Days Past Due', 'COLLATERAL_EQUIPMENT_LEASE', 'INTEGER', 'Days the oldest unpaid rent is past due. Over 60 days is not eligible.', 'Status', 11, NULL, '[]', true, 'WEIGHTED_AVG', 'EQL_DISCOUNTED_BALANCE', true),
        -- consumer receivable pools
        ('RCV_PRODUCT', 'Product', 'COLLATERAL_RECEIVABLE_POOL', 'STRING', 'The loan product in the pool, for the product concentration test and the point-of-sale cap.', 'Pool', 1, NULL, '["Personal loan","Auto","Point of sale","Home improvement"]', false, 'NONE', NULL, true),
        ('RCV_VINTAGE', 'Origination Quarter', 'COLLATERAL_RECEIVABLE_POOL', 'STRING', 'The quarter the pool''s loans were originated.', 'Pool', 2, NULL, '["2024-Q3","2024-Q4","2025-Q1","2025-Q2","2025-Q3","2025-Q4","2026-Q1","2026-Q2","2026-Q3"]', false, 'NONE', NULL, true),
        ('RCV_CHANNEL', 'Origination Channel', 'COLLATERAL_RECEIVABLE_POOL', 'STRING', 'How the loans were originated.', 'Pool', 3, NULL, '["Direct","Dealer","Merchant partner","Contractor partner"]', false, 'NONE', NULL, true),
        ('RCV_PRINCIPAL_BALANCE', 'Outstanding Principal', 'COLLATERAL_RECEIVABLE_POOL', 'CURRENCY', 'Principal outstanding on the pool''s loans. The borrowing base advances against it.', 'Balance', 4, NULL, '[]', true, 'SUM', NULL, true),
        ('RCV_LOAN_COUNT', 'Loans', 'COLLATERAL_RECEIVABLE_POOL', 'INTEGER', 'Number of loans in the pool.', 'Balance', 5, NULL, '[]', true, 'SUM', NULL, true),
        ('RCV_DPD30_BALANCE', '30+ Days Past Due', 'COLLATERAL_RECEIVABLE_POOL', 'CURRENCY', 'Principal on loans 30 or more days past due. It is not eligible.', 'Balance', 6, NULL, '[]', true, 'SUM', NULL, true),
        ('RCV_DPD60_BALANCE', '60+ Days Past Due', 'COLLATERAL_RECEIVABLE_POOL', 'CURRENCY', 'Principal on loans 60 or more days past due, part of the 30+ balance.', 'Balance', 7, NULL, '[]', true, 'SUM', NULL, true),
        ('RCV_SUBPRIME_BALANCE', 'Subprime Balance', 'COLLATERAL_RECEIVABLE_POOL', 'CURRENCY', 'Principal on loans to borrowers with a FICO score under 620.', 'Balance', 8, NULL, '[]', true, 'SUM', NULL, true),
        ('RCV_WA_FICO', 'Weighted Average FICO', 'COLLATERAL_RECEIVABLE_POOL', 'INTEGER', 'FICO score at origination, weighted by principal. A pool under 620 is not eligible.', 'Credit', 9, NULL, '[]', true, 'WEIGHTED_AVG', 'RCV_PRINCIPAL_BALANCE', true),
        ('RCV_WA_APR', 'Weighted Average APR', 'COLLATERAL_RECEIVABLE_POOL', 'PERCENTAGE', 'Annual percentage rate, weighted by principal, in percent points.', 'Credit', 10, NULL, '[]', true, 'WEIGHTED_AVG', 'RCV_PRINCIPAL_BALANCE', true),
        ('RCV_WA_REMAINING_TERM', 'Weighted Average Remaining Term (months)', 'COLLATERAL_RECEIVABLE_POOL', 'INTEGER', 'Months left to maturity, weighted by principal.', 'Credit', 11, NULL, '[]', true, 'WEIGHTED_AVG', 'RCV_PRINCIPAL_BALANCE', true),
        ('RCV_LOSS_RATE', 'Annualized Net Loss Rate', 'COLLATERAL_RECEIVABLE_POOL', 'PERCENTAGE', 'Net charge-offs over the last 12 months as a share of average principal, in percent points.', 'Credit', 12, NULL, '[]', true, 'WEIGHTED_AVG', 'RCV_PRINCIPAL_BALANCE', true);
    INSERT INTO metadata_register.attribute_register (
        attribute_code, attribute_name, data_type, description, domain_code, client_id,
        display_section, display_group, is_editable, is_visible, is_required, is_multi_valued, is_derived,
        reference_list_code, list_values, is_time_varying, default_precedence_rank, aggregation_type,
        weight_attribute_code, metadata)
    SELECT code, name, dtype, description, domain, CASE WHEN own THEN v_client END,
           section, grp, TRUE, TRUE, FALSE, FALSE, FALSE,
           list_code, list_values, time_varying, 100, agg, weight, '{"collateral": true}'::jsonb
    FROM t_attr
    ON CONFLICT (attribute_code) DO UPDATE SET
        attribute_name = EXCLUDED.attribute_name, data_type = EXCLUDED.data_type, description = EXCLUDED.description,
        domain_code = EXCLUDED.domain_code, client_id = EXCLUDED.client_id, display_section = EXCLUDED.display_section,
        display_group = EXCLUDED.display_group, reference_list_code = EXCLUDED.reference_list_code,
        list_values = EXCLUDED.list_values, is_time_varying = EXCLUDED.is_time_varying,
        aggregation_type = EXCLUDED.aggregation_type, weight_attribute_code = EXCLUDED.weight_attribute_code,
        metadata = COALESCE(metadata_register.attribute_register.metadata, '{}'::jsonb) || EXCLUDED.metadata,
        updated_at = now();

    -- The deal fields sit with the advance rate on the deal's own template.
    INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, section_id, is_required, display_order, precedence_rank)
    SELECT dt.id, ar.id, adv.section_id, FALSE, COALESCE(adv.display_order, 0) + v.ord, 100
    FROM metadata_register.domain_templates dt
    JOIN metadata_register.attribute_register ar ON ar.attribute_code IN ('DEAL_COLLATERAL_TYPE', 'DEAL_LOANS_OUTSTANDING')
    JOIN (VALUES ('DEAL_COLLATERAL_TYPE', 1), ('DEAL_LOANS_OUTSTANDING', 2)) AS v(code, ord) ON v.code = ar.attribute_code
    LEFT JOIN LATERAL (
        SELECT a.section_id, a.display_order
        FROM metadata_register.template_attribute_assignments a
        JOIN metadata_register.attribute_register x ON x.id = a.attribute_id AND x.attribute_code = 'DEAL_ADVANCE_RATE'
        WHERE a.template_id = dt.id
    ) adv ON TRUE
    WHERE dt.template_code = 'DEAL_STANDARD'
    ON CONFLICT (template_id, attribute_id) DO NOTHING;

    -- ---------- templates for the collateral types ----------
    INSERT INTO metadata_register.domain_templates (template_code, domain_code, template_name, description, is_active, client_id, scope, metadata)
    VALUES
        ('COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'COLLATERAL_EQUIPMENT_LEASE', 'Equipment Lease', 'The lease, the equipment, what it is worth and whether it is paying.', TRUE, v_client, 'DOMAIN', '{"collateral": true}'::jsonb),
        ('COLLATERAL_RECEIVABLE_POOL_STANDARD', 'COLLATERAL_RECEIVABLE_POOL', 'Consumer Receivable Pool', 'The pool, its balances and delinquency, and its credit quality.', TRUE, v_client, 'DOMAIN', '{"collateral": true}'::jsonb)
    ON CONFLICT (template_code) DO UPDATE SET
        template_name = EXCLUDED.template_name, description = EXCLUDED.description, is_active = TRUE,
        client_id = EXCLUDED.client_id, metadata = EXCLUDED.metadata, updated_at = now();
    INSERT INTO metadata_register.template_sections (template_id, section_code, section_name, description, display_order)
    SELECT dt.id, upper(s.section), s.section, s.description, s.ord
    FROM metadata_register.domain_templates dt
    JOIN (VALUES
        ('COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Lease', 'Who leases the equipment and where it is.', 1),
        ('COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Equipment', 'What the equipment is.', 2),
        ('COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Value', 'Discounted balance, cost and appraisal.', 3),
        ('COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Status', 'Term left, age and payment status.', 4),
        ('COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Pool', 'Which loans the pool holds.', 1),
        ('COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Balance', 'Principal, loan count and delinquency.', 2),
        ('COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Credit', 'Credit quality and performance.', 3)
    ) AS s(template_code, section, description, ord) ON s.template_code = dt.template_code
    ON CONFLICT (template_id, section_code) DO UPDATE SET
        section_name = EXCLUDED.section_name, description = EXCLUDED.description, display_order = EXCLUDED.display_order, updated_at = now();
    INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, section_id, is_required, display_order, precedence_rank)
    SELECT dt.id, ar.id, ts.id, t.code IN ('EQL_LESSEE', 'EQL_DISCOUNTED_BALANCE', 'RCV_PRODUCT', 'RCV_PRINCIPAL_BALANCE'), t.grp, 100
    FROM t_attr t
    JOIN metadata_register.domain_templates dt ON dt.domain_code = t.domain AND dt.template_code LIKE 'COLLATERAL\_%\_STANDARD'
    JOIN metadata_register.template_sections ts ON ts.template_id = dt.id AND ts.section_code = upper(t.section)
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = t.code
    ON CONFLICT (template_id, attribute_id) DO UPDATE SET
        section_id = EXCLUDED.section_id, is_required = EXCLUDED.is_required, display_order = EXCLUDED.display_order;

    -- ---------- each collateral record belongs to one deal ----------
    INSERT INTO metadata_register.relationship_types (
        relationship_code, relationship_name, parent_domain_code, child_domain_code, description, cardinality, is_required, client_id)
    VALUES
        ('EQUIPMENT_LEASE_DEAL', 'Lease pledged to deal', 'COLLATERAL_EQUIPMENT_LEASE', 'DEAL', 'The facility the lease is pledged to.', 'MANY_TO_ONE', TRUE, v_client),
        ('RECEIVABLE_POOL_DEAL', 'Pool pledged to deal', 'COLLATERAL_RECEIVABLE_POOL', 'DEAL', 'The facility the pool is pledged to.', 'MANY_TO_ONE', TRUE, v_client)
    ON CONFLICT (relationship_code) DO UPDATE SET
        relationship_name = EXCLUDED.relationship_name, parent_domain_code = EXCLUDED.parent_domain_code,
        child_domain_code = EXCLUDED.child_domain_code, description = EXCLUDED.description,
        cardinality = EXCLUDED.cardinality, is_required = EXCLUDED.is_required, client_id = EXCLUDED.client_id;

    -- ---------- records ----------
    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    INSERT INTO t_ent VALUES
        ('HALY-EQL-MARLOWE-001', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Granite Ridge Construction: Crawler excavator fleet', 'Lease of crawler excavator fleet to Granite Ridge Construction, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-002', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Granite Ridge Construction: Tower crane', 'Lease of tower crane to Granite Ridge Construction, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-003', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Granite Ridge Construction: Wheel loader fleet', 'Lease of wheel loader fleet to Granite Ridge Construction, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-004', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Granite Ridge Construction: Articulated haul trucks', 'Lease of articulated haul trucks to Granite Ridge Construction, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-005', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Granite Ridge Construction: Crawler excavator fleet', 'Lease of crawler excavator fleet to Granite Ridge Construction, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-006', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Northfield Freight Lines: Class 8 tractor fleet', 'Lease of class 8 tractor fleet to Northfield Freight Lines, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-007', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Northfield Freight Lines: Refrigerated trailers', 'Lease of refrigerated trailers to Northfield Freight Lines, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-008', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Northfield Freight Lines: Tug and barge', 'Lease of tug and barge to Northfield Freight Lines, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-009', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Cascade Medical Partners: MRI system', 'Lease of mri system to Cascade Medical Partners, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-010', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Cascade Medical Partners: CT scanner suite', 'Lease of ct scanner suite to Cascade Medical Partners, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-011', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Cascade Medical Partners: Linear accelerator', 'Lease of linear accelerator to Cascade Medical Partners, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-012', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Harbor Point Logistics: Forklift fleet', 'Lease of forklift fleet to Harbor Point Logistics, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-013', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Harbor Point Logistics: Automated storage system', 'Lease of automated storage system to Harbor Point Logistics, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-014', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Prairie Grain Cooperative: Combine harvesters', 'Lease of combine harvesters to Prairie Grain Cooperative, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-015', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Prairie Grain Cooperative: Grain dryer and bins', 'Lease of grain dryer and bins to Prairie Grain Cooperative, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-016', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Summit Data Centers: Server and storage racks', 'Lease of server and storage racks to Summit Data Centers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-017', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Summit Data Centers: Network core refresh', 'Lease of network core refresh to Summit Data Centers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-018', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Summit Data Centers: UPS and cooling plant', 'Lease of ups and cooling plant to Summit Data Centers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-019', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Summit Data Centers: Digital press line', 'Lease of digital press line to Summit Data Centers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-020', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Blue Mesa Energy Services: Frac pump fleet', 'Lease of frac pump fleet to Blue Mesa Energy Services, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-021', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Blue Mesa Energy Services: Workover rig', 'Lease of workover rig to Blue Mesa Energy Services, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-022', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Keel & Anchor Marine: Class 8 tractor fleet', 'Lease of class 8 tractor fleet to Keel & Anchor Marine, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-023', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Keel & Anchor Marine: Refrigerated trailers', 'Lease of refrigerated trailers to Keel & Anchor Marine, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-024', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Redwood Imaging Group: MRI system', 'Lease of mri system to Redwood Imaging Group, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-025', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Redwood Imaging Group: CT scanner suite', 'Lease of ct scanner suite to Redwood Imaging Group, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-026', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Ironbridge Fabrication: Forklift fleet', 'Lease of forklift fleet to Ironbridge Fabrication, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-027', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Lakeshore Distribution: Forklift fleet', 'Lease of forklift fleet to Lakeshore Distribution, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-028', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Lakeshore Distribution: Automated storage system', 'Lease of automated storage system to Lakeshore Distribution, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-029', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Coastal Aggregates: Crawler excavator fleet', 'Lease of crawler excavator fleet to Coastal Aggregates, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-030', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Pinecrest Health System: MRI system', 'Lease of mri system to Pinecrest Health System, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-031', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Pinecrest Health System: CT scanner suite', 'Lease of ct scanner suite to Pinecrest Health System, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-032', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Tri-County Waste Haulers: Class 8 tractor fleet', 'Lease of class 8 tractor fleet to Tri-County Waste Haulers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-033', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Tri-County Waste Haulers: Refrigerated trailers', 'Lease of refrigerated trailers to Tri-County Waste Haulers, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-034', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Silverline Rail Services: Class 8 tractor fleet', 'Lease of class 8 tractor fleet to Silverline Rail Services, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-035', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Orchard Valley Farms: Combine harvesters', 'Lease of combine harvesters to Orchard Valley Farms, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-036', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Meridian Print Works: Server and storage racks', 'Lease of server and storage racks to Meridian Print Works, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-037', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Meridian Print Works: Network core refresh', 'Lease of network core refresh to Meridian Print Works, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-038', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Copperhead Drilling: Frac pump fleet', 'Lease of frac pump fleet to Copperhead Drilling, pledged to Project Marlowe.'),
        ('HALY-EQL-MARLOWE-039', 'COLLATERAL_EQUIPMENT_LEASE', 'COLLATERAL_EQUIPMENT_LEASE_STANDARD', 'Copperhead Drilling: Workover rig', 'Lease of workover rig to Copperhead Drilling, pledged to Project Marlowe.'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2024-Q3 originations', 'Personal loan receivables originated in 2024-Q3 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2024-Q4 originations', 'Personal loan receivables originated in 2024-Q4 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2025-Q1 originations', 'Personal loan receivables originated in 2025-Q1 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2025-Q2 originations', 'Personal loan receivables originated in 2025-Q2 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2025-Q3 originations', 'Personal loan receivables originated in 2025-Q3 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2025-Q4 originations', 'Personal loan receivables originated in 2025-Q4 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2026-Q1 originations', 'Personal loan receivables originated in 2026-Q1 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2026-Q2 originations', 'Personal loan receivables originated in 2026-Q2 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Personal loan pool, 2026-Q3 originations', 'Personal loan receivables originated in 2026-Q3 through direct channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2024-Q3 originations', 'Auto receivables originated in 2024-Q3 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2024-Q4 originations', 'Auto receivables originated in 2024-Q4 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2025-Q1 originations', 'Auto receivables originated in 2025-Q1 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2025-Q2 originations', 'Auto receivables originated in 2025-Q2 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2025-Q3 originations', 'Auto receivables originated in 2025-Q3 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2025-Q4 originations', 'Auto receivables originated in 2025-Q4 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2026-Q1 originations', 'Auto receivables originated in 2026-Q1 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2026-Q2 originations', 'Auto receivables originated in 2026-Q2 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Auto pool, 2026-Q3 originations', 'Auto receivables originated in 2026-Q3 through dealer channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2024-Q3 originations', 'Point of sale receivables originated in 2024-Q3 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2024-Q4 originations', 'Point of sale receivables originated in 2024-Q4 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2025-Q1 originations', 'Point of sale receivables originated in 2025-Q1 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2025-Q2 originations', 'Point of sale receivables originated in 2025-Q2 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2025-Q3 originations', 'Point of sale receivables originated in 2025-Q3 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2025-Q4 originations', 'Point of sale receivables originated in 2025-Q4 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2026-Q1 originations', 'Point of sale receivables originated in 2026-Q1 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2026-Q2 originations', 'Point of sale receivables originated in 2026-Q2 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Point of sale pool, 2026-Q3 originations', 'Point of sale receivables originated in 2026-Q3 through merchant partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2024-Q3 originations', 'Home improvement receivables originated in 2024-Q3 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2024-Q4 originations', 'Home improvement receivables originated in 2024-Q4 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2025-Q1 originations', 'Home improvement receivables originated in 2025-Q1 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2025-Q2 originations', 'Home improvement receivables originated in 2025-Q2 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2025-Q3 originations', 'Home improvement receivables originated in 2025-Q3 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2025-Q4 originations', 'Home improvement receivables originated in 2025-Q4 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2026-Q1 originations', 'Home improvement receivables originated in 2026-Q1 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2026-Q2 originations', 'Home improvement receivables originated in 2026-Q2 through contractor partner channels, pledged to Project Quillon.'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'COLLATERAL_RECEIVABLE_POOL', 'COLLATERAL_RECEIVABLE_POOL_STANDARD', 'Home improvement pool, 2026-Q3 originations', 'Home improvement receivables originated in 2026-Q3 through contractor partner channels, pledged to Project Quillon.');
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT t.entity_code, t.domain_code, dt.id, t.entity_name, t.description, v_client, TRUE, '{"collateralSample": true}'::jsonb
    FROM t_ent t LEFT JOIN metadata_register.domain_templates dt ON dt.template_code = t.template_code
    ON CONFLICT (client_id, entity_code) DO UPDATE SET entity_name = EXCLUDED.entity_name, description = EXCLUDED.description,
        template_id = COALESCE(EXCLUDED.template_id, master_entities.template_id), is_active = TRUE, updated_at = now();

    -- The tape values, as of the 2026-10-31 tape. The deals' collateral type holds from 2020.
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, valid_from date DEFAULT DATE '2026-10-31') ON COMMIT DROP;
    INSERT INTO t_val (entity_code, attribute_code, val) VALUES
        ('HALY-EQL-MARLOWE-001', 'EQL_LESSEE', 'Granite Ridge Construction'),
        ('HALY-EQL-MARLOWE-001', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-001', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-001', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-001', 'EQL_EQUIPMENT_DESCRIPTION', 'Crawler excavator fleet'),
        ('HALY-EQL-MARLOWE-001', 'EQL_DISCOUNTED_BALANCE', '5851000'),
        ('HALY-EQL-MARLOWE-001', 'EQL_ORIGINAL_COST', '8014000'),
        ('HALY-EQL-MARLOWE-001', 'EQL_OLV', '3994000'),
        ('HALY-EQL-MARLOWE-001', 'EQL_REMAINING_TERM', '54'),
        ('HALY-EQL-MARLOWE-001', 'EQL_EQUIPMENT_AGE', '2.0'),
        ('HALY-EQL-MARLOWE-001', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-002', 'EQL_LESSEE', 'Granite Ridge Construction'),
        ('HALY-EQL-MARLOWE-002', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-002', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-002', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-002', 'EQL_EQUIPMENT_DESCRIPTION', 'Tower crane'),
        ('HALY-EQL-MARLOWE-002', 'EQL_DISCOUNTED_BALANCE', '6088000'),
        ('HALY-EQL-MARLOWE-002', 'EQL_ORIGINAL_COST', '8893000'),
        ('HALY-EQL-MARLOWE-002', 'EQL_OLV', '5577000'),
        ('HALY-EQL-MARLOWE-002', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-002', 'EQL_EQUIPMENT_AGE', '2.4'),
        ('HALY-EQL-MARLOWE-002', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-003', 'EQL_LESSEE', 'Granite Ridge Construction'),
        ('HALY-EQL-MARLOWE-003', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-003', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-003', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-003', 'EQL_EQUIPMENT_DESCRIPTION', 'Wheel loader fleet'),
        ('HALY-EQL-MARLOWE-003', 'EQL_DISCOUNTED_BALANCE', '5619000'),
        ('HALY-EQL-MARLOWE-003', 'EQL_ORIGINAL_COST', '8627000'),
        ('HALY-EQL-MARLOWE-003', 'EQL_OLV', '4956000'),
        ('HALY-EQL-MARLOWE-003', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-003', 'EQL_EQUIPMENT_AGE', '11.5'),
        ('HALY-EQL-MARLOWE-003', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-004', 'EQL_LESSEE', 'Granite Ridge Construction'),
        ('HALY-EQL-MARLOWE-004', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-004', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-004', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-004', 'EQL_EQUIPMENT_DESCRIPTION', 'Articulated haul trucks'),
        ('HALY-EQL-MARLOWE-004', 'EQL_DISCOUNTED_BALANCE', '5591000'),
        ('HALY-EQL-MARLOWE-004', 'EQL_ORIGINAL_COST', '7456000'),
        ('HALY-EQL-MARLOWE-004', 'EQL_OLV', '5099000'),
        ('HALY-EQL-MARLOWE-004', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-004', 'EQL_EQUIPMENT_AGE', '3.7'),
        ('HALY-EQL-MARLOWE-004', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-005', 'EQL_LESSEE', 'Granite Ridge Construction'),
        ('HALY-EQL-MARLOWE-005', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-005', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-005', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-005', 'EQL_EQUIPMENT_DESCRIPTION', 'Crawler excavator fleet'),
        ('HALY-EQL-MARLOWE-005', 'EQL_DISCOUNTED_BALANCE', '5841000'),
        ('HALY-EQL-MARLOWE-005', 'EQL_ORIGINAL_COST', '8080000'),
        ('HALY-EQL-MARLOWE-005', 'EQL_OLV', '4063000'),
        ('HALY-EQL-MARLOWE-005', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-005', 'EQL_EQUIPMENT_AGE', '3.5'),
        ('HALY-EQL-MARLOWE-005', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-006', 'EQL_LESSEE', 'Northfield Freight Lines'),
        ('HALY-EQL-MARLOWE-006', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-006', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-006', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-006', 'EQL_EQUIPMENT_DESCRIPTION', 'Class 8 tractor fleet'),
        ('HALY-EQL-MARLOWE-006', 'EQL_DISCOUNTED_BALANCE', '5011000'),
        ('HALY-EQL-MARLOWE-006', 'EQL_ORIGINAL_COST', '7608000'),
        ('HALY-EQL-MARLOWE-006', 'EQL_OLV', '4304000'),
        ('HALY-EQL-MARLOWE-006', 'EQL_REMAINING_TERM', '30'),
        ('HALY-EQL-MARLOWE-006', 'EQL_EQUIPMENT_AGE', '1.4'),
        ('HALY-EQL-MARLOWE-006', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-007', 'EQL_LESSEE', 'Northfield Freight Lines'),
        ('HALY-EQL-MARLOWE-007', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-007', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-007', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-007', 'EQL_EQUIPMENT_DESCRIPTION', 'Refrigerated trailers'),
        ('HALY-EQL-MARLOWE-007', 'EQL_DISCOUNTED_BALANCE', '3122000'),
        ('HALY-EQL-MARLOWE-007', 'EQL_ORIGINAL_COST', '3781000'),
        ('HALY-EQL-MARLOWE-007', 'EQL_OLV', '2835000'),
        ('HALY-EQL-MARLOWE-007', 'EQL_REMAINING_TERM', '30'),
        ('HALY-EQL-MARLOWE-007', 'EQL_EQUIPMENT_AGE', '6.5'),
        ('HALY-EQL-MARLOWE-007', 'EQL_DAYS_PAST_DUE', '74'),
        ('HALY-EQL-MARLOWE-008', 'EQL_LESSEE', 'Northfield Freight Lines'),
        ('HALY-EQL-MARLOWE-008', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-008', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-008', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-008', 'EQL_EQUIPMENT_DESCRIPTION', 'Tug and barge'),
        ('HALY-EQL-MARLOWE-008', 'EQL_DISCOUNTED_BALANCE', '3344000'),
        ('HALY-EQL-MARLOWE-008', 'EQL_ORIGINAL_COST', '4736000'),
        ('HALY-EQL-MARLOWE-008', 'EQL_OLV', '2476000'),
        ('HALY-EQL-MARLOWE-008', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-008', 'EQL_EQUIPMENT_AGE', '2.1'),
        ('HALY-EQL-MARLOWE-008', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-009', 'EQL_LESSEE', 'Cascade Medical Partners'),
        ('HALY-EQL-MARLOWE-009', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-009', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-009', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-009', 'EQL_EQUIPMENT_DESCRIPTION', 'MRI system'),
        ('HALY-EQL-MARLOWE-009', 'EQL_DISCOUNTED_BALANCE', '3063000'),
        ('HALY-EQL-MARLOWE-009', 'EQL_ORIGINAL_COST', '3862000'),
        ('HALY-EQL-MARLOWE-009', 'EQL_OLV', '2303000'),
        ('HALY-EQL-MARLOWE-009', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-009', 'EQL_EQUIPMENT_AGE', '1.4'),
        ('HALY-EQL-MARLOWE-009', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-010', 'EQL_LESSEE', 'Cascade Medical Partners'),
        ('HALY-EQL-MARLOWE-010', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-010', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-010', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-010', 'EQL_EQUIPMENT_DESCRIPTION', 'CT scanner suite'),
        ('HALY-EQL-MARLOWE-010', 'EQL_DISCOUNTED_BALANCE', '4893000'),
        ('HALY-EQL-MARLOWE-010', 'EQL_ORIGINAL_COST', '7350000'),
        ('HALY-EQL-MARLOWE-010', 'EQL_OLV', '4053000'),
        ('HALY-EQL-MARLOWE-010', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-010', 'EQL_EQUIPMENT_AGE', '2.3'),
        ('HALY-EQL-MARLOWE-010', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-011', 'EQL_LESSEE', 'Cascade Medical Partners'),
        ('HALY-EQL-MARLOWE-011', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-011', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-011', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-011', 'EQL_EQUIPMENT_DESCRIPTION', 'Linear accelerator'),
        ('HALY-EQL-MARLOWE-011', 'EQL_DISCOUNTED_BALANCE', '5456000'),
        ('HALY-EQL-MARLOWE-011', 'EQL_ORIGINAL_COST', '8040000'),
        ('HALY-EQL-MARLOWE-011', 'EQL_OLV', '3386000'),
        ('HALY-EQL-MARLOWE-011', 'EQL_REMAINING_TERM', '18'),
        ('HALY-EQL-MARLOWE-011', 'EQL_EQUIPMENT_AGE', '2.5'),
        ('HALY-EQL-MARLOWE-011', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-012', 'EQL_LESSEE', 'Harbor Point Logistics'),
        ('HALY-EQL-MARLOWE-012', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-012', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-012', 'EQL_EQUIPMENT_TYPE', 'Material handling'),
        ('HALY-EQL-MARLOWE-012', 'EQL_EQUIPMENT_DESCRIPTION', 'Forklift fleet'),
        ('HALY-EQL-MARLOWE-012', 'EQL_DISCOUNTED_BALANCE', '5512000'),
        ('HALY-EQL-MARLOWE-012', 'EQL_ORIGINAL_COST', '7581000'),
        ('HALY-EQL-MARLOWE-012', 'EQL_OLV', '4523000'),
        ('HALY-EQL-MARLOWE-012', 'EQL_REMAINING_TERM', '4'),
        ('HALY-EQL-MARLOWE-012', 'EQL_EQUIPMENT_AGE', '1.9'),
        ('HALY-EQL-MARLOWE-012', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-013', 'EQL_LESSEE', 'Harbor Point Logistics'),
        ('HALY-EQL-MARLOWE-013', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-013', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-013', 'EQL_EQUIPMENT_TYPE', 'Material handling'),
        ('HALY-EQL-MARLOWE-013', 'EQL_EQUIPMENT_DESCRIPTION', 'Automated storage system'),
        ('HALY-EQL-MARLOWE-013', 'EQL_DISCOUNTED_BALANCE', '4777000'),
        ('HALY-EQL-MARLOWE-013', 'EQL_ORIGINAL_COST', '6712000'),
        ('HALY-EQL-MARLOWE-013', 'EQL_OLV', '4136000'),
        ('HALY-EQL-MARLOWE-013', 'EQL_REMAINING_TERM', '54'),
        ('HALY-EQL-MARLOWE-013', 'EQL_EQUIPMENT_AGE', '5.4'),
        ('HALY-EQL-MARLOWE-013', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-014', 'EQL_LESSEE', 'Prairie Grain Cooperative'),
        ('HALY-EQL-MARLOWE-014', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-014', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-014', 'EQL_EQUIPMENT_TYPE', 'Agricultural'),
        ('HALY-EQL-MARLOWE-014', 'EQL_EQUIPMENT_DESCRIPTION', 'Combine harvesters'),
        ('HALY-EQL-MARLOWE-014', 'EQL_DISCOUNTED_BALANCE', '3531000'),
        ('HALY-EQL-MARLOWE-014', 'EQL_ORIGINAL_COST', '4880000'),
        ('HALY-EQL-MARLOWE-014', 'EQL_OLV', '2712000'),
        ('HALY-EQL-MARLOWE-014', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-014', 'EQL_EQUIPMENT_AGE', '4.5'),
        ('HALY-EQL-MARLOWE-014', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-015', 'EQL_LESSEE', 'Prairie Grain Cooperative'),
        ('HALY-EQL-MARLOWE-015', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-015', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-015', 'EQL_EQUIPMENT_TYPE', 'Agricultural'),
        ('HALY-EQL-MARLOWE-015', 'EQL_EQUIPMENT_DESCRIPTION', 'Grain dryer and bins'),
        ('HALY-EQL-MARLOWE-015', 'EQL_DISCOUNTED_BALANCE', '6158000'),
        ('HALY-EQL-MARLOWE-015', 'EQL_ORIGINAL_COST', '7800000'),
        ('HALY-EQL-MARLOWE-015', 'EQL_OLV', '4941000'),
        ('HALY-EQL-MARLOWE-015', 'EQL_REMAINING_TERM', '36'),
        ('HALY-EQL-MARLOWE-015', 'EQL_EQUIPMENT_AGE', '1.1'),
        ('HALY-EQL-MARLOWE-015', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-016', 'EQL_LESSEE', 'Summit Data Centers'),
        ('HALY-EQL-MARLOWE-016', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-016', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-016', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-016', 'EQL_EQUIPMENT_DESCRIPTION', 'Server and storage racks'),
        ('HALY-EQL-MARLOWE-016', 'EQL_DISCOUNTED_BALANCE', '5299000'),
        ('HALY-EQL-MARLOWE-016', 'EQL_ORIGINAL_COST', '7920000'),
        ('HALY-EQL-MARLOWE-016', 'EQL_OLV', '4268000'),
        ('HALY-EQL-MARLOWE-016', 'EQL_REMAINING_TERM', '66'),
        ('HALY-EQL-MARLOWE-016', 'EQL_EQUIPMENT_AGE', '2.0'),
        ('HALY-EQL-MARLOWE-016', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-017', 'EQL_LESSEE', 'Summit Data Centers'),
        ('HALY-EQL-MARLOWE-017', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-017', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-017', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-017', 'EQL_EQUIPMENT_DESCRIPTION', 'Network core refresh'),
        ('HALY-EQL-MARLOWE-017', 'EQL_DISCOUNTED_BALANCE', '5101000'),
        ('HALY-EQL-MARLOWE-017', 'EQL_ORIGINAL_COST', '7359000'),
        ('HALY-EQL-MARLOWE-017', 'EQL_OLV', '4398000'),
        ('HALY-EQL-MARLOWE-017', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-017', 'EQL_EQUIPMENT_AGE', '4.0'),
        ('HALY-EQL-MARLOWE-017', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-018', 'EQL_LESSEE', 'Summit Data Centers'),
        ('HALY-EQL-MARLOWE-018', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-018', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-018', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-018', 'EQL_EQUIPMENT_DESCRIPTION', 'UPS and cooling plant'),
        ('HALY-EQL-MARLOWE-018', 'EQL_DISCOUNTED_BALANCE', '5414000'),
        ('HALY-EQL-MARLOWE-018', 'EQL_ORIGINAL_COST', '7820000'),
        ('HALY-EQL-MARLOWE-018', 'EQL_OLV', '4618000'),
        ('HALY-EQL-MARLOWE-018', 'EQL_REMAINING_TERM', '30'),
        ('HALY-EQL-MARLOWE-018', 'EQL_EQUIPMENT_AGE', '2.9'),
        ('HALY-EQL-MARLOWE-018', 'EQL_DAYS_PAST_DUE', '121'),
        ('HALY-EQL-MARLOWE-019', 'EQL_LESSEE', 'Summit Data Centers'),
        ('HALY-EQL-MARLOWE-019', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-019', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-019', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-019', 'EQL_EQUIPMENT_DESCRIPTION', 'Digital press line'),
        ('HALY-EQL-MARLOWE-019', 'EQL_DISCOUNTED_BALANCE', '5308000'),
        ('HALY-EQL-MARLOWE-019', 'EQL_ORIGINAL_COST', '7339000'),
        ('HALY-EQL-MARLOWE-019', 'EQL_OLV', '4654000'),
        ('HALY-EQL-MARLOWE-019', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-019', 'EQL_EQUIPMENT_AGE', '2.2'),
        ('HALY-EQL-MARLOWE-019', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-020', 'EQL_LESSEE', 'Blue Mesa Energy Services'),
        ('HALY-EQL-MARLOWE-020', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-020', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-020', 'EQL_EQUIPMENT_TYPE', 'Energy'),
        ('HALY-EQL-MARLOWE-020', 'EQL_EQUIPMENT_DESCRIPTION', 'Frac pump fleet'),
        ('HALY-EQL-MARLOWE-020', 'EQL_DISCOUNTED_BALANCE', '2253000'),
        ('HALY-EQL-MARLOWE-020', 'EQL_ORIGINAL_COST', '3086000'),
        ('HALY-EQL-MARLOWE-020', 'EQL_OLV', '1871000'),
        ('HALY-EQL-MARLOWE-020', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-020', 'EQL_EQUIPMENT_AGE', '12.2'),
        ('HALY-EQL-MARLOWE-020', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-021', 'EQL_LESSEE', 'Blue Mesa Energy Services'),
        ('HALY-EQL-MARLOWE-021', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-021', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-021', 'EQL_EQUIPMENT_TYPE', 'Energy'),
        ('HALY-EQL-MARLOWE-021', 'EQL_EQUIPMENT_DESCRIPTION', 'Workover rig'),
        ('HALY-EQL-MARLOWE-021', 'EQL_DISCOUNTED_BALANCE', '5600000'),
        ('HALY-EQL-MARLOWE-021', 'EQL_ORIGINAL_COST', '8431000'),
        ('HALY-EQL-MARLOWE-021', 'EQL_OLV', '4862000'),
        ('HALY-EQL-MARLOWE-021', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-021', 'EQL_EQUIPMENT_AGE', '4.4'),
        ('HALY-EQL-MARLOWE-021', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-022', 'EQL_LESSEE', 'Keel & Anchor Marine'),
        ('HALY-EQL-MARLOWE-022', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-022', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-022', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-022', 'EQL_EQUIPMENT_DESCRIPTION', 'Class 8 tractor fleet'),
        ('HALY-EQL-MARLOWE-022', 'EQL_DISCOUNTED_BALANCE', '5557000'),
        ('HALY-EQL-MARLOWE-022', 'EQL_ORIGINAL_COST', '8385000'),
        ('HALY-EQL-MARLOWE-022', 'EQL_OLV', '4521000'),
        ('HALY-EQL-MARLOWE-022', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-022', 'EQL_EQUIPMENT_AGE', '0.6'),
        ('HALY-EQL-MARLOWE-022', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-023', 'EQL_LESSEE', 'Keel & Anchor Marine'),
        ('HALY-EQL-MARLOWE-023', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-023', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-023', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-023', 'EQL_EQUIPMENT_DESCRIPTION', 'Refrigerated trailers'),
        ('HALY-EQL-MARLOWE-023', 'EQL_DISCOUNTED_BALANCE', '3529000'),
        ('HALY-EQL-MARLOWE-023', 'EQL_ORIGINAL_COST', '4483000'),
        ('HALY-EQL-MARLOWE-023', 'EQL_OLV', '2421000'),
        ('HALY-EQL-MARLOWE-023', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-023', 'EQL_EQUIPMENT_AGE', '4.5'),
        ('HALY-EQL-MARLOWE-023', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-024', 'EQL_LESSEE', 'Redwood Imaging Group'),
        ('HALY-EQL-MARLOWE-024', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-024', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-024', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-024', 'EQL_EQUIPMENT_DESCRIPTION', 'MRI system'),
        ('HALY-EQL-MARLOWE-024', 'EQL_DISCOUNTED_BALANCE', '4092000'),
        ('HALY-EQL-MARLOWE-024', 'EQL_ORIGINAL_COST', '6291000'),
        ('HALY-EQL-MARLOWE-024', 'EQL_OLV', '3214000'),
        ('HALY-EQL-MARLOWE-024', 'EQL_REMAINING_TERM', '3'),
        ('HALY-EQL-MARLOWE-024', 'EQL_EQUIPMENT_AGE', '3.7'),
        ('HALY-EQL-MARLOWE-024', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-025', 'EQL_LESSEE', 'Redwood Imaging Group'),
        ('HALY-EQL-MARLOWE-025', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-025', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-025', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-025', 'EQL_EQUIPMENT_DESCRIPTION', 'CT scanner suite'),
        ('HALY-EQL-MARLOWE-025', 'EQL_DISCOUNTED_BALANCE', '4136000'),
        ('HALY-EQL-MARLOWE-025', 'EQL_ORIGINAL_COST', '5653000'),
        ('HALY-EQL-MARLOWE-025', 'EQL_OLV', '2924000'),
        ('HALY-EQL-MARLOWE-025', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-025', 'EQL_EQUIPMENT_AGE', '1.5'),
        ('HALY-EQL-MARLOWE-025', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-026', 'EQL_LESSEE', 'Ironbridge Fabrication'),
        ('HALY-EQL-MARLOWE-026', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-026', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-026', 'EQL_EQUIPMENT_TYPE', 'Material handling'),
        ('HALY-EQL-MARLOWE-026', 'EQL_EQUIPMENT_DESCRIPTION', 'Forklift fleet'),
        ('HALY-EQL-MARLOWE-026', 'EQL_DISCOUNTED_BALANCE', '3093000'),
        ('HALY-EQL-MARLOWE-026', 'EQL_ORIGINAL_COST', '4039000'),
        ('HALY-EQL-MARLOWE-026', 'EQL_OLV', '2575000'),
        ('HALY-EQL-MARLOWE-026', 'EQL_REMAINING_TERM', '36'),
        ('HALY-EQL-MARLOWE-026', 'EQL_EQUIPMENT_AGE', '3.7'),
        ('HALY-EQL-MARLOWE-026', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-027', 'EQL_LESSEE', 'Lakeshore Distribution'),
        ('HALY-EQL-MARLOWE-027', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-027', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-027', 'EQL_EQUIPMENT_TYPE', 'Material handling'),
        ('HALY-EQL-MARLOWE-027', 'EQL_EQUIPMENT_DESCRIPTION', 'Forklift fleet'),
        ('HALY-EQL-MARLOWE-027', 'EQL_DISCOUNTED_BALANCE', '6082000'),
        ('HALY-EQL-MARLOWE-027', 'EQL_ORIGINAL_COST', '8170000'),
        ('HALY-EQL-MARLOWE-027', 'EQL_OLV', '4303000'),
        ('HALY-EQL-MARLOWE-027', 'EQL_REMAINING_TERM', '48'),
        ('HALY-EQL-MARLOWE-027', 'EQL_EQUIPMENT_AGE', '0.6'),
        ('HALY-EQL-MARLOWE-027', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-028', 'EQL_LESSEE', 'Lakeshore Distribution'),
        ('HALY-EQL-MARLOWE-028', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-028', 'EQL_REGION', 'Midwest'),
        ('HALY-EQL-MARLOWE-028', 'EQL_EQUIPMENT_TYPE', 'Material handling'),
        ('HALY-EQL-MARLOWE-028', 'EQL_EQUIPMENT_DESCRIPTION', 'Automated storage system'),
        ('HALY-EQL-MARLOWE-028', 'EQL_DISCOUNTED_BALANCE', '2935000'),
        ('HALY-EQL-MARLOWE-028', 'EQL_ORIGINAL_COST', '3632000'),
        ('HALY-EQL-MARLOWE-028', 'EQL_OLV', '2013000'),
        ('HALY-EQL-MARLOWE-028', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-028', 'EQL_EQUIPMENT_AGE', '0.8'),
        ('HALY-EQL-MARLOWE-028', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-029', 'EQL_LESSEE', 'Coastal Aggregates'),
        ('HALY-EQL-MARLOWE-029', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-029', 'EQL_REGION', 'Southeast'),
        ('HALY-EQL-MARLOWE-029', 'EQL_EQUIPMENT_TYPE', 'Construction'),
        ('HALY-EQL-MARLOWE-029', 'EQL_EQUIPMENT_DESCRIPTION', 'Crawler excavator fleet'),
        ('HALY-EQL-MARLOWE-029', 'EQL_DISCOUNTED_BALANCE', '3558000'),
        ('HALY-EQL-MARLOWE-029', 'EQL_ORIGINAL_COST', '5273000'),
        ('HALY-EQL-MARLOWE-029', 'EQL_OLV', '3102000'),
        ('HALY-EQL-MARLOWE-029', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-029', 'EQL_EQUIPMENT_AGE', '10.4'),
        ('HALY-EQL-MARLOWE-029', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-030', 'EQL_LESSEE', 'Pinecrest Health System'),
        ('HALY-EQL-MARLOWE-030', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-030', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-030', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-030', 'EQL_EQUIPMENT_DESCRIPTION', 'MRI system'),
        ('HALY-EQL-MARLOWE-030', 'EQL_DISCOUNTED_BALANCE', '6608000'),
        ('HALY-EQL-MARLOWE-030', 'EQL_ORIGINAL_COST', '9830000'),
        ('HALY-EQL-MARLOWE-030', 'EQL_OLV', '5329000'),
        ('HALY-EQL-MARLOWE-030', 'EQL_REMAINING_TERM', '18'),
        ('HALY-EQL-MARLOWE-030', 'EQL_EQUIPMENT_AGE', '6.6'),
        ('HALY-EQL-MARLOWE-030', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-031', 'EQL_LESSEE', 'Pinecrest Health System'),
        ('HALY-EQL-MARLOWE-031', 'EQL_LESSEE_RATING', 'Investment grade'),
        ('HALY-EQL-MARLOWE-031', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-031', 'EQL_EQUIPMENT_TYPE', 'Medical'),
        ('HALY-EQL-MARLOWE-031', 'EQL_EQUIPMENT_DESCRIPTION', 'CT scanner suite'),
        ('HALY-EQL-MARLOWE-031', 'EQL_DISCOUNTED_BALANCE', '4185000'),
        ('HALY-EQL-MARLOWE-031', 'EQL_ORIGINAL_COST', '5954000'),
        ('HALY-EQL-MARLOWE-031', 'EQL_OLV', '2962000'),
        ('HALY-EQL-MARLOWE-031', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-031', 'EQL_EQUIPMENT_AGE', '0.9'),
        ('HALY-EQL-MARLOWE-031', 'EQL_DAYS_PAST_DUE', '31'),
        ('HALY-EQL-MARLOWE-032', 'EQL_LESSEE', 'Tri-County Waste Haulers'),
        ('HALY-EQL-MARLOWE-032', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-032', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-032', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-032', 'EQL_EQUIPMENT_DESCRIPTION', 'Class 8 tractor fleet'),
        ('HALY-EQL-MARLOWE-032', 'EQL_DISCOUNTED_BALANCE', '2793000'),
        ('HALY-EQL-MARLOWE-032', 'EQL_ORIGINAL_COST', '4097000'),
        ('HALY-EQL-MARLOWE-032', 'EQL_OLV', '2058000'),
        ('HALY-EQL-MARLOWE-032', 'EQL_REMAINING_TERM', '12'),
        ('HALY-EQL-MARLOWE-032', 'EQL_EQUIPMENT_AGE', '4.7'),
        ('HALY-EQL-MARLOWE-032', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-033', 'EQL_LESSEE', 'Tri-County Waste Haulers'),
        ('HALY-EQL-MARLOWE-033', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-033', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-033', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-033', 'EQL_EQUIPMENT_DESCRIPTION', 'Refrigerated trailers'),
        ('HALY-EQL-MARLOWE-033', 'EQL_DISCOUNTED_BALANCE', '5064000'),
        ('HALY-EQL-MARLOWE-033', 'EQL_ORIGINAL_COST', '6378000'),
        ('HALY-EQL-MARLOWE-033', 'EQL_OLV', '4171000'),
        ('HALY-EQL-MARLOWE-033', 'EQL_REMAINING_TERM', '66'),
        ('HALY-EQL-MARLOWE-033', 'EQL_EQUIPMENT_AGE', '7.0'),
        ('HALY-EQL-MARLOWE-033', 'EQL_DAYS_PAST_DUE', '45'),
        ('HALY-EQL-MARLOWE-034', 'EQL_LESSEE', 'Silverline Rail Services'),
        ('HALY-EQL-MARLOWE-034', 'EQL_LESSEE_RATING', 'BB'),
        ('HALY-EQL-MARLOWE-034', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-034', 'EQL_EQUIPMENT_TYPE', 'Transportation'),
        ('HALY-EQL-MARLOWE-034', 'EQL_EQUIPMENT_DESCRIPTION', 'Class 8 tractor fleet'),
        ('HALY-EQL-MARLOWE-034', 'EQL_DISCOUNTED_BALANCE', '6539000'),
        ('HALY-EQL-MARLOWE-034', 'EQL_ORIGINAL_COST', '7866000'),
        ('HALY-EQL-MARLOWE-034', 'EQL_OLV', '5030000'),
        ('HALY-EQL-MARLOWE-034', 'EQL_REMAINING_TERM', '60'),
        ('HALY-EQL-MARLOWE-034', 'EQL_EQUIPMENT_AGE', '2.1'),
        ('HALY-EQL-MARLOWE-034', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-035', 'EQL_LESSEE', 'Orchard Valley Farms'),
        ('HALY-EQL-MARLOWE-035', 'EQL_LESSEE_RATING', 'CCC / Unrated'),
        ('HALY-EQL-MARLOWE-035', 'EQL_REGION', 'West'),
        ('HALY-EQL-MARLOWE-035', 'EQL_EQUIPMENT_TYPE', 'Agricultural'),
        ('HALY-EQL-MARLOWE-035', 'EQL_EQUIPMENT_DESCRIPTION', 'Combine harvesters'),
        ('HALY-EQL-MARLOWE-035', 'EQL_DISCOUNTED_BALANCE', '4640000'),
        ('HALY-EQL-MARLOWE-035', 'EQL_ORIGINAL_COST', '6416000'),
        ('HALY-EQL-MARLOWE-035', 'EQL_OLV', '3085000'),
        ('HALY-EQL-MARLOWE-035', 'EQL_REMAINING_TERM', '18'),
        ('HALY-EQL-MARLOWE-035', 'EQL_EQUIPMENT_AGE', '4.5'),
        ('HALY-EQL-MARLOWE-035', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-036', 'EQL_LESSEE', 'Meridian Print Works'),
        ('HALY-EQL-MARLOWE-036', 'EQL_LESSEE_RATING', 'CCC / Unrated'),
        ('HALY-EQL-MARLOWE-036', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-036', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-036', 'EQL_EQUIPMENT_DESCRIPTION', 'Server and storage racks'),
        ('HALY-EQL-MARLOWE-036', 'EQL_DISCOUNTED_BALANCE', '4979000'),
        ('HALY-EQL-MARLOWE-036', 'EQL_ORIGINAL_COST', '7699000'),
        ('HALY-EQL-MARLOWE-036', 'EQL_OLV', '3959000'),
        ('HALY-EQL-MARLOWE-036', 'EQL_REMAINING_TERM', '18'),
        ('HALY-EQL-MARLOWE-036', 'EQL_EQUIPMENT_AGE', '4.0'),
        ('HALY-EQL-MARLOWE-036', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-037', 'EQL_LESSEE', 'Meridian Print Works'),
        ('HALY-EQL-MARLOWE-037', 'EQL_LESSEE_RATING', 'CCC / Unrated'),
        ('HALY-EQL-MARLOWE-037', 'EQL_REGION', 'Northeast'),
        ('HALY-EQL-MARLOWE-037', 'EQL_EQUIPMENT_TYPE', 'Technology'),
        ('HALY-EQL-MARLOWE-037', 'EQL_EQUIPMENT_DESCRIPTION', 'Network core refresh'),
        ('HALY-EQL-MARLOWE-037', 'EQL_DISCOUNTED_BALANCE', '5577000'),
        ('HALY-EQL-MARLOWE-037', 'EQL_ORIGINAL_COST', '7818000'),
        ('HALY-EQL-MARLOWE-037', 'EQL_OLV', '3929000'),
        ('HALY-EQL-MARLOWE-037', 'EQL_REMAINING_TERM', '66'),
        ('HALY-EQL-MARLOWE-037', 'EQL_EQUIPMENT_AGE', '5.3'),
        ('HALY-EQL-MARLOWE-037', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-038', 'EQL_LESSEE', 'Copperhead Drilling'),
        ('HALY-EQL-MARLOWE-038', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-038', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-038', 'EQL_EQUIPMENT_TYPE', 'Energy'),
        ('HALY-EQL-MARLOWE-038', 'EQL_EQUIPMENT_DESCRIPTION', 'Frac pump fleet'),
        ('HALY-EQL-MARLOWE-038', 'EQL_DISCOUNTED_BALANCE', '6487000'),
        ('HALY-EQL-MARLOWE-038', 'EQL_ORIGINAL_COST', '8682000'),
        ('HALY-EQL-MARLOWE-038', 'EQL_OLV', '4364000'),
        ('HALY-EQL-MARLOWE-038', 'EQL_REMAINING_TERM', '66'),
        ('HALY-EQL-MARLOWE-038', 'EQL_EQUIPMENT_AGE', '4.7'),
        ('HALY-EQL-MARLOWE-038', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-EQL-MARLOWE-039', 'EQL_LESSEE', 'Copperhead Drilling'),
        ('HALY-EQL-MARLOWE-039', 'EQL_LESSEE_RATING', 'B'),
        ('HALY-EQL-MARLOWE-039', 'EQL_REGION', 'Southwest'),
        ('HALY-EQL-MARLOWE-039', 'EQL_EQUIPMENT_TYPE', 'Energy'),
        ('HALY-EQL-MARLOWE-039', 'EQL_EQUIPMENT_DESCRIPTION', 'Workover rig'),
        ('HALY-EQL-MARLOWE-039', 'EQL_DISCOUNTED_BALANCE', '2652000'),
        ('HALY-EQL-MARLOWE-039', 'EQL_ORIGINAL_COST', '3810000'),
        ('HALY-EQL-MARLOWE-039', 'EQL_OLV', '1694000'),
        ('HALY-EQL-MARLOWE-039', 'EQL_REMAINING_TERM', '42'),
        ('HALY-EQL-MARLOWE-039', 'EQL_EQUIPMENT_AGE', '2.5'),
        ('HALY-EQL-MARLOWE-039', 'EQL_DAYS_PAST_DUE', '0'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_VINTAGE', '2024-Q3'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_PRINCIPAL_BALANCE', '6171000'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_LOAN_COUNT', '426'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_WA_FICO', '705'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_WA_APR', '19.6'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_WA_REMAINING_TERM', '25'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_DPD30_BALANCE', '526000'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_DPD60_BALANCE', '277000'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_SUBPRIME_BALANCE', '123000'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'RCV_LOSS_RATE', '7.76'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_VINTAGE', '2024-Q4'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_PRINCIPAL_BALANCE', '7225000'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_LOAN_COUNT', '498'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_WA_FICO', '704'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_WA_APR', '18.01'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_WA_REMAINING_TERM', '24'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_DPD30_BALANCE', '546000'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_DPD60_BALANCE', '277000'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_SUBPRIME_BALANCE', '144000'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'RCV_LOSS_RATE', '6.85'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_VINTAGE', '2025-Q1'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_PRINCIPAL_BALANCE', '7261000'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_LOAN_COUNT', '501'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_WA_FICO', '692'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_WA_APR', '19.3'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_WA_REMAINING_TERM', '30'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_DPD30_BALANCE', '497000'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_DPD60_BALANCE', '281000'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_SUBPRIME_BALANCE', '145000'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'RCV_LOSS_RATE', '6.56'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_VINTAGE', '2025-Q2'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_PRINCIPAL_BALANCE', '8708000'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_LOAN_COUNT', '601'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_WA_FICO', '692'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_WA_APR', '19.29'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_WA_REMAINING_TERM', '29'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_DPD30_BALANCE', '551000'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_DPD60_BALANCE', '254000'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_SUBPRIME_BALANCE', '203000'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'RCV_LOSS_RATE', '6.87'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_VINTAGE', '2025-Q3'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_PRINCIPAL_BALANCE', '8391000'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_LOAN_COUNT', '579'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_WA_FICO', '695'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_WA_APR', '19.11'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_WA_REMAINING_TERM', '36'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_DPD30_BALANCE', '455000'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_DPD60_BALANCE', '236000'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_SUBPRIME_BALANCE', '358000'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'RCV_LOSS_RATE', '6.19'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_VINTAGE', '2025-Q4'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_PRINCIPAL_BALANCE', '10125000'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_LOAN_COUNT', '698'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_WA_FICO', '706'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_WA_APR', '17.75'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_WA_REMAINING_TERM', '38'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_DPD30_BALANCE', '434000'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_DPD60_BALANCE', '203000'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_SUBPRIME_BALANCE', '202000'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'RCV_LOSS_RATE', '7.06'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_VINTAGE', '2026-Q1'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_PRINCIPAL_BALANCE', '11313000'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_LOAN_COUNT', '780'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_WA_FICO', '705'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_WA_APR', '19.87'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_WA_REMAINING_TERM', '39'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_DPD30_BALANCE', '383000'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_DPD60_BALANCE', '196000'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_SUBPRIME_BALANCE', '226000'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'RCV_LOSS_RATE', '6.62'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_VINTAGE', '2026-Q2'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_PRINCIPAL_BALANCE', '10955000'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_LOAN_COUNT', '756'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_WA_FICO', '699'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_WA_APR', '19.34'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_WA_REMAINING_TERM', '42'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_DPD30_BALANCE', '304000'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_DPD60_BALANCE', '174000'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_SUBPRIME_BALANCE', '219000'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'RCV_LOSS_RATE', '5.48'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_PRODUCT', 'Personal loan'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_VINTAGE', '2026-Q3'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_CHANNEL', 'Direct'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_PRINCIPAL_BALANCE', '11780000'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_LOAN_COUNT', '812'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_WA_FICO', '710'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_WA_APR', '17.98'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_WA_REMAINING_TERM', '42'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_DPD30_BALANCE', '245000'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_DPD60_BALANCE', '135000'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_SUBPRIME_BALANCE', '236000'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'RCV_LOSS_RATE', '5.55'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_VINTAGE', '2024-Q3'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_PRINCIPAL_BALANCE', '4292000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_LOAN_COUNT', '173'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_WA_FICO', '695'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_WA_APR', '12.43'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_WA_REMAINING_TERM', '38'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_DPD30_BALANCE', '196000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_DPD60_BALANCE', '106000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_SUBPRIME_BALANCE', '103000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'RCV_LOSS_RATE', '5.55'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_VINTAGE', '2024-Q4'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_PRINCIPAL_BALANCE', '5422000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_LOAN_COUNT', '219'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_WA_FICO', '682'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_WA_APR', '12.02'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_WA_REMAINING_TERM', '43'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_DPD30_BALANCE', '296000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_DPD60_BALANCE', '166000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_SUBPRIME_BALANCE', '310000'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'RCV_LOSS_RATE', '5.12'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_VINTAGE', '2025-Q1'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_PRINCIPAL_BALANCE', '5815000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_LOAN_COUNT', '234'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_WA_FICO', '696'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_WA_APR', '11.87'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_WA_REMAINING_TERM', '45'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_DPD30_BALANCE', '241000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_DPD60_BALANCE', '137000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_SUBPRIME_BALANCE', '116000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'RCV_LOSS_RATE', '4.91'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_VINTAGE', '2025-Q2'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_PRINCIPAL_BALANCE', '7175000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_LOAN_COUNT', '289'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_WA_FICO', '682'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_WA_APR', '11.83'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_WA_REMAINING_TERM', '44'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_DPD30_BALANCE', '278000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_DPD60_BALANCE', '148000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_SUBPRIME_BALANCE', '561000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'RCV_LOSS_RATE', '4.74'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_VINTAGE', '2025-Q3'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_PRINCIPAL_BALANCE', '7611000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_LOAN_COUNT', '307'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_WA_FICO', '697'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_WA_APR', '12.23'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_WA_REMAINING_TERM', '46'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_DPD30_BALANCE', '238000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_DPD60_BALANCE', '116000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_SUBPRIME_BALANCE', '286000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'RCV_LOSS_RATE', '4.82'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_VINTAGE', '2025-Q4'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_PRINCIPAL_BALANCE', '7254000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_LOAN_COUNT', '292'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_WA_FICO', '697'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_WA_APR', '13.31'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_WA_REMAINING_TERM', '51'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_DPD30_BALANCE', '191000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_DPD60_BALANCE', '101000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_SUBPRIME_BALANCE', '183000'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'RCV_LOSS_RATE', '4.21'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_VINTAGE', '2026-Q1'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_PRINCIPAL_BALANCE', '7844000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_LOAN_COUNT', '316'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_WA_FICO', '698'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_WA_APR', '11.5'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_WA_REMAINING_TERM', '54'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_DPD30_BALANCE', '188000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_DPD60_BALANCE', '105000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_SUBPRIME_BALANCE', '157000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'RCV_LOSS_RATE', '3.9'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_VINTAGE', '2026-Q2'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_PRINCIPAL_BALANCE', '9425000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_LOAN_COUNT', '380'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_WA_FICO', '701'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_WA_APR', '12.55'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_WA_REMAINING_TERM', '56'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_DPD30_BALANCE', '177000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_DPD60_BALANCE', '100000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_SUBPRIME_BALANCE', '188000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'RCV_LOSS_RATE', '3.72'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_PRODUCT', 'Auto'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_VINTAGE', '2026-Q3'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_CHANNEL', 'Dealer'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_PRINCIPAL_BALANCE', '9904000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_LOAN_COUNT', '399'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_WA_FICO', '694'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_WA_APR', '11.86'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_WA_REMAINING_TERM', '61'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_DPD30_BALANCE', '137000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_DPD60_BALANCE', '64000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_SUBPRIME_BALANCE', '285000'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'RCV_LOSS_RATE', '4.15'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_VINTAGE', '2024-Q3'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_PRINCIPAL_BALANCE', '4072000'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_LOAN_COUNT', '783'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_WA_FICO', '612'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_WA_APR', '25.2'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_WA_REMAINING_TERM', '6'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_DPD30_BALANCE', '475000'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_DPD60_BALANCE', '246000'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_SUBPRIME_BALANCE', '576000'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'RCV_LOSS_RATE', '10.18'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_VINTAGE', '2024-Q4'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_PRINCIPAL_BALANCE', '4923000'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_LOAN_COUNT', '947'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_WA_FICO', '671'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_WA_APR', '25.21'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_WA_REMAINING_TERM', '6'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_DPD30_BALANCE', '569000'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_DPD60_BALANCE', '305000'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_SUBPRIME_BALANCE', '658000'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'RCV_LOSS_RATE', '11.43'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_VINTAGE', '2025-Q1'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_PRINCIPAL_BALANCE', '5323000'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_LOAN_COUNT', '1024'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_WA_FICO', '666'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_WA_APR', '24.64'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_WA_REMAINING_TERM', '8'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_DPD30_BALANCE', '537000'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_DPD60_BALANCE', '295000'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_SUBPRIME_BALANCE', '752000'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'RCV_LOSS_RATE', '9.94'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_VINTAGE', '2025-Q2'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_PRINCIPAL_BALANCE', '5810000'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_LOAN_COUNT', '1117'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_WA_FICO', '670'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_WA_APR', '23.59'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_WA_REMAINING_TERM', '11'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_DPD30_BALANCE', '520000'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_DPD60_BALANCE', '261000'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_SUBPRIME_BALANCE', '898000'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'RCV_LOSS_RATE', '9.79'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_VINTAGE', '2025-Q3'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_PRINCIPAL_BALANCE', '6161000'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_LOAN_COUNT', '1185'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_WA_FICO', '669'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_WA_APR', '24.18'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_WA_REMAINING_TERM', '13'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_DPD30_BALANCE', '426000'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_DPD60_BALANCE', '244000'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_SUBPRIME_BALANCE', '911000'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'RCV_LOSS_RATE', '9.57'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_VINTAGE', '2025-Q4'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_PRINCIPAL_BALANCE', '7274000'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_LOAN_COUNT', '1399'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_WA_FICO', '662'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_WA_APR', '24.95'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_WA_REMAINING_TERM', '16'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_DPD30_BALANCE', '462000'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_DPD60_BALANCE', '231000'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_SUBPRIME_BALANCE', '1237000'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'RCV_LOSS_RATE', '9.55'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_VINTAGE', '2026-Q1'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_PRINCIPAL_BALANCE', '7370000'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_LOAN_COUNT', '1417'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_WA_FICO', '669'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_WA_APR', '24.22'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_WA_REMAINING_TERM', '17'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_DPD30_BALANCE', '377000'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_DPD60_BALANCE', '182000'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_SUBPRIME_BALANCE', '1175000'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'RCV_LOSS_RATE', '8.44'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_VINTAGE', '2026-Q2'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_PRINCIPAL_BALANCE', '7822000'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_LOAN_COUNT', '1504'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_WA_FICO', '660'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_WA_APR', '23.46'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_WA_REMAINING_TERM', '18'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_DPD30_BALANCE', '347000'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_DPD60_BALANCE', '166000'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_SUBPRIME_BALANCE', '1514000'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'RCV_LOSS_RATE', '8.63'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_PRODUCT', 'Point of sale'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_VINTAGE', '2026-Q3'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_CHANNEL', 'Merchant partner'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_PRINCIPAL_BALANCE', '8230000'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_LOAN_COUNT', '1583'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_WA_FICO', '669'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_WA_APR', '25.52'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_WA_REMAINING_TERM', '25'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_DPD30_BALANCE', '261000'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_DPD60_BALANCE', '127000'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_SUBPRIME_BALANCE', '993000'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'RCV_LOSS_RATE', '8.13'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_VINTAGE', '2024-Q3'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_PRINCIPAL_BALANCE', '713000'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_LOAN_COUNT', '36'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_WA_FICO', '711'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_WA_APR', '13.19'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_WA_REMAINING_TERM', '74'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_DPD30_BALANCE', '33000'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_DPD60_BALANCE', '16000'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_SUBPRIME_BALANCE', '14000'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'RCV_LOSS_RATE', '3.82'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_VINTAGE', '2024-Q4'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_PRINCIPAL_BALANCE', '838000'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_LOAN_COUNT', '43'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_WA_FICO', '713'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_WA_APR', '14.04'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_WA_REMAINING_TERM', '75'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_DPD30_BALANCE', '28000'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_DPD60_BALANCE', '16000'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_SUBPRIME_BALANCE', '17000'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'RCV_LOSS_RATE', '3.96'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_VINTAGE', '2025-Q1'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_PRINCIPAL_BALANCE', '944000'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_LOAN_COUNT', '48'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_WA_FICO', '717'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_WA_APR', '13.51'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_WA_REMAINING_TERM', '78'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_DPD30_BALANCE', '36000'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_DPD60_BALANCE', '19000'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_SUBPRIME_BALANCE', '19000'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'RCV_LOSS_RATE', '3.88'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_VINTAGE', '2025-Q2'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_PRINCIPAL_BALANCE', '1096000'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_LOAN_COUNT', '56'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_WA_FICO', '711'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_WA_APR', '14.4'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_WA_REMAINING_TERM', '81'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_DPD30_BALANCE', '30000'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_DPD60_BALANCE', '15000'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_SUBPRIME_BALANCE', '22000'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'RCV_LOSS_RATE', '4.05'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_VINTAGE', '2025-Q3'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_PRINCIPAL_BALANCE', '1179000'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_LOAN_COUNT', '60'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_WA_FICO', '719'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_WA_APR', '14.52'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_WA_REMAINING_TERM', '88'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_DPD30_BALANCE', '34000'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_DPD60_BALANCE', '18000'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_SUBPRIME_BALANCE', '24000'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'RCV_LOSS_RATE', '3.6'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_VINTAGE', '2025-Q4'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_PRINCIPAL_BALANCE', '1207000'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_LOAN_COUNT', '62'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_WA_FICO', '721'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_WA_APR', '14.61'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_WA_REMAINING_TERM', '89'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_DPD30_BALANCE', '26000'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_DPD60_BALANCE', '13000'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_SUBPRIME_BALANCE', '24000'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'RCV_LOSS_RATE', '3.75'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_VINTAGE', '2026-Q1'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_PRINCIPAL_BALANCE', '1337000'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_LOAN_COUNT', '68'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_WA_FICO', '719'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_WA_APR', '13.84'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_WA_REMAINING_TERM', '90'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_DPD30_BALANCE', '25000'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_DPD60_BALANCE', '14000'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_SUBPRIME_BALANCE', '27000'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'RCV_LOSS_RATE', '3.52'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_VINTAGE', '2026-Q2'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_PRINCIPAL_BALANCE', '1468000'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_LOAN_COUNT', '75'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_WA_FICO', '727'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_WA_APR', '15.17'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_WA_REMAINING_TERM', '92'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_DPD30_BALANCE', '23000'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_DPD60_BALANCE', '11000'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_SUBPRIME_BALANCE', '29000'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'RCV_LOSS_RATE', '3.28'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_PRODUCT', 'Home improvement'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_VINTAGE', '2026-Q3'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_CHANNEL', 'Contractor partner'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_PRINCIPAL_BALANCE', '1742000'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_LOAN_COUNT', '89'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_WA_FICO', '724'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_WA_APR', '13.1'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_WA_REMAINING_TERM', '97'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_DPD30_BALANCE', '22000'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_DPD60_BALANCE', '12000'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_SUBPRIME_BALANCE', '35000'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'RCV_LOSS_RATE', '3.38');
    INSERT INTO t_val VALUES
        ('HALY-DEAL-MARLOWE', 'DEAL_COLLATERAL_TYPE', 'COLLATERAL_EQUIPMENT_LEASE', DATE '2020-01-01'),
        ('HALY-DEAL-QUILLON', 'DEAL_COLLATERAL_TYPE', 'COLLATERAL_RECEIVABLE_POOL', DATE '2020-01-01'),
        ('HALY-DEAL-MARLOWE', 'DEAL_LOANS_OUTSTANDING', '118500000', DATE '2026-10-31'),
        ('HALY-DEAL-QUILLON', 'DEAL_LOANS_OUTSTANDING', '140000000', DATE '2026-10-31');

    -- Each value is known from its valid date, as if the tape arrived that day, so a knowledge
    -- date of today finds it. Rerunning replaces what this seed wrote, and nothing else.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me, metadata_register.attribute_register ar
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.attribute_id = ar.id
      AND eav.source_id = v_src
      AND (me.entity_code LIKE 'HALY-EQL-MARLOWE-%' OR me.entity_code LIKE 'HALY-RCV-QUILLON-%'
           OR (me.entity_code IN ('HALY-DEAL-MARLOWE', 'HALY-DEAL-QUILLON') AND ar.attribute_code IN ('DEAL_COLLATERAL_TYPE', 'DEAL_LOANS_OUTSTANDING')));

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata, system_from
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.valid_from, DATE '9999-12-31', 100, '{"collateralSample": true}'::jsonb, v.valid_from::timestamptz
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text) ON COMMIT DROP;
    INSERT INTO t_rel VALUES
        ('HALY-EQL-MARLOWE-001', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-002', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-003', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-004', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-005', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-006', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-007', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-008', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-009', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-010', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-011', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-012', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-013', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-014', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-015', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-016', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-017', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-018', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-019', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-020', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-021', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-022', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-023', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-024', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-025', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-026', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-027', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-028', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-029', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-030', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-031', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-032', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-033', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-034', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-035', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-036', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-037', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-038', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-EQL-MARLOWE-039', 'HALY-DEAL-MARLOWE', 'EQUIPMENT_LEASE_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2024Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2024Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2025Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2025Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2025Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2025Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2026Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2026Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-PERS-2026Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2024Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2024Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2025Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2025Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2025Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2025Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2026Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2026Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-AUTO-2026Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2024Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2024Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2025Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2025Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2025Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2025Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2026Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2026Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-POIN-2026Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2024Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2024Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2025Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2025Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2025Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2025Q4', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2026Q1', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2026Q2', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL'),
        ('HALY-RCV-QUILLON-HOME-2026Q3', 'HALY-DEAL-QUILLON', 'RECEIVABLE_POOL_DEAL');
    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, valid_to, metadata, system_from)
    SELECT p.id, c.id, rt.relationship_name, t.rel_code, TRUE, DATE '2026-10-31', DATE '9999-12-31', '{"collateralSample": true}'::jsonb, TIMESTAMPTZ '2026-10-31 00:00:00+00'
    FROM t_rel t
    JOIN entity_instances.master_entities p ON p.entity_code = t.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = t.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = t.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships r
        WHERE r.parent_entity_id = p.id AND r.child_entity_id = c.id AND r.relationship_code = t.rel_code
    );
    UPDATE entity_instances.entity_relationships r SET system_from = TIMESTAMPTZ '2026-10-31 00:00:00+00'
    WHERE r.relationship_code IN ('EQUIPMENT_LEASE_DEAL', 'RECEIVABLE_POOL_DEAL') AND r.metadata ->> 'collateralSample' = 'true'
      AND r.system_from > TIMESTAMPTZ '2026-10-31 00:00:00+00';

    -- ---------- borrowing base rules ----------
    -- Composite rules add up amounts over the deal's collateral. Each amount is a measure line
    -- (below): a path from the deal to its pool, filters, and a sign.
    CREATE TEMP TABLE t_rule (
        rule_code text, rule_name text, category text, collateral text, description text,
        base_attr text, group_attr text, unit text, direction text, soft numeric, hard numeric,
        soft_factor numeric, rule_meta jsonb, version_meta jsonb) ON COMMIT DROP;
    INSERT INTO t_rule VALUES
        ('EQL_BORROWING_BASE', 'Equipment Borrowing Base', 'COVERAGE', 'COLLATERAL_EQUIPMENT_LEASE', 'Loans outstanding over net eligible leases, at most the deal''s advance rate. Eligible leases are no more than 60 days past due, have at least 6 months left and are not to a CCC or unrated lessee. Technology equipment over 8% and equipment 10 or more years old over 5% of eligible leases are excess and not advanced against. The borrowing base is net eligible leases times the advance rate. Watch within 5% of the rate.', 'DEAL_LOANS_OUTSTANDING', NULL, 'PERCENTAGE', 'MAX', NULL, NULL, 0.95, '{"family":"BORROWING_BASE","borrowing_base":"ADVANCE_RATE","group_label":"Borrowing base"}'::jsonb, '{}'::jsonb),
        ('EQL_ADVANCE_OVER_OLV', 'Advances over Liquidation Value', 'COVERAGE', 'COLLATERAL_EQUIPMENT_LEASE', 'Loans outstanding over the orderly liquidation value of the eligible leases'' equipment. At most 100%; watch above 95%.', 'DEAL_LOANS_OUTSTANDING', NULL, 'PERCENTAGE', 'MAX', 95, 100, NULL, '{"family":"BORROWING_BASE","group_label":"Coverage"}'::jsonb, '{}'::jsonb),
        ('EQL_SINGLE_LESSEE', 'Single Lessee Concentration', 'CONCENTRATION', 'COLLATERAL_EQUIPMENT_LEASE', 'Discounted balance of each lessee''s leases over the whole lease pool. At most 15%; watch above 12%.', 'EQL_DISCOUNTED_BALANCE', 'EQL_LESSEE', 'PERCENTAGE', 'MAX', 12, 15, NULL, '{"family":"BORROWING_BASE","group_label":"Lessee"}'::jsonb, '{"path":[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]}'::jsonb),
        ('EQL_EQUIPMENT_TYPE', 'Equipment Type Concentration', 'CONCENTRATION', 'COLLATERAL_EQUIPMENT_LEASE', 'Discounted balance of each equipment type over the whole lease pool. At most 30%; watch above 25%.', 'EQL_DISCOUNTED_BALANCE', 'EQL_EQUIPMENT_TYPE', 'PERCENTAGE', 'MAX', 25, 30, NULL, '{"family":"BORROWING_BASE","group_label":"Equipment type"}'::jsonb, '{"path":[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]}'::jsonb),
        ('EQL_DELINQUENT', 'Delinquent Leases', 'COLLATERAL_QUALITY', 'COLLATERAL_EQUIPMENT_LEASE', 'Discounted balance of leases more than 30 days past due over the whole lease pool. At most 12%; watch above 10%.', 'EQL_DISCOUNTED_BALANCE', NULL, 'PERCENTAGE', 'MAX', 10, 12, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb),
        ('EQL_LOW_RATED', 'Lessees Rated B or Below', 'CONCENTRATION', 'COLLATERAL_EQUIPMENT_LEASE', 'Discounted balance of leases to lessees rated B, CCC or unrated over the whole lease pool. At most 40%; watch above 35%.', 'EQL_DISCOUNTED_BALANCE', NULL, 'PERCENTAGE', 'MAX', 35, 40, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb),
        ('EQL_WA_REMAINING_TERM', 'Weighted Average Remaining Term', 'COLLATERAL_QUALITY', 'COLLATERAL_EQUIPMENT_LEASE', 'Months of lease payments left, weighted by discounted balance. At least 24 months; watch under 30.', 'EQL_REMAINING_TERM', NULL, 'RATIO', 'MIN', 30, 24, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality","value_format":"MONTHS"}'::jsonb, '{}'::jsonb),
        ('RCV_BORROWING_BASE', 'Receivables Borrowing Base', 'COVERAGE', 'COLLATERAL_RECEIVABLE_POOL', 'Loans outstanding over net eligible receivables, at most the deal''s advance rate. Eligible pools have a weighted average FICO of 620 or more; loans 30 or more days past due are taken out, and point-of-sale loans over 25% of eligible principal are excess. The borrowing base is net eligible receivables times the advance rate. Watch within 5% of the rate.', 'DEAL_LOANS_OUTSTANDING', NULL, 'PERCENTAGE', 'MAX', NULL, NULL, 0.95, '{"family":"BORROWING_BASE","borrowing_base":"ADVANCE_RATE","group_label":"Borrowing base"}'::jsonb, '{}'::jsonb),
        ('RCV_PRODUCT_CONCENTRATION', 'Product Concentration', 'CONCENTRATION', 'COLLATERAL_RECEIVABLE_POOL', 'Principal of each loan product over all pools. At most 40%; watch above 36%.', 'RCV_PRINCIPAL_BALANCE', 'RCV_PRODUCT', 'PERCENTAGE', 'MAX', 36, 40, NULL, '{"family":"BORROWING_BASE","group_label":"Product"}'::jsonb, '{"path":[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]}'::jsonb),
        ('RCV_DELINQUENCY_30', '30+ Day Delinquency', 'COLLATERAL_QUALITY', 'COLLATERAL_RECEIVABLE_POOL', 'Principal 30 or more days past due over all principal. At most 6%; watch above 5%.', 'RCV_DPD30_BALANCE', NULL, 'PERCENTAGE', 'MAX', 5, 6, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb),
        ('RCV_DELINQUENCY_60', '60+ Day Delinquency', 'COLLATERAL_QUALITY', 'COLLATERAL_RECEIVABLE_POOL', 'Principal 60 or more days past due over all principal. At most 3%; watch above 2.6%.', 'RCV_DPD60_BALANCE', NULL, 'PERCENTAGE', 'MAX', 2.6, 3, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb),
        ('RCV_SUBPRIME', 'Subprime Concentration', 'CONCENTRATION', 'COLLATERAL_RECEIVABLE_POOL', 'Principal to borrowers with a FICO score under 620 over all principal. At most 15%; watch above 12%.', 'RCV_SUBPRIME_BALANCE', NULL, 'PERCENTAGE', 'MAX', 12, 15, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb),
        ('RCV_WA_FICO', 'Weighted Average FICO', 'COLLATERAL_QUALITY', 'COLLATERAL_RECEIVABLE_POOL', 'FICO score at origination, weighted by principal. At least 660; watch under 670.', 'RCV_WA_FICO', NULL, 'RATIO', 'MIN', 670, 660, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality","value_format":"SCORE"}'::jsonb, '{}'::jsonb),
        ('RCV_WA_LOSS_RATE', 'Annualized Net Loss Rate', 'COLLATERAL_QUALITY', 'COLLATERAL_RECEIVABLE_POOL', 'Net loss rate weighted by principal, in percent points. At most 8%; watch above 7%.', 'RCV_LOSS_RATE', NULL, 'PERCENTAGE', 'MAX', 7, 8, NULL, '{"family":"BORROWING_BASE","group_label":"Pool quality"}'::jsonb, '{}'::jsonb);
    INSERT INTO compliance.rules (rule_code, rule_name, rule_category, anchor_domain_code, applies_to_all, is_active, description, client_id, metadata)
    SELECT rule_code, rule_name, category, 'DEAL', TRUE, TRUE, description, v_client, rule_meta
    FROM t_rule t
    WHERE NOT EXISTS (SELECT 1 FROM compliance.rules r WHERE r.rule_code = t.rule_code AND r.client_id = v_client);
    UPDATE compliance.rules r SET rule_name = t.rule_name, rule_category = t.category, description = t.description,
        anchor_domain_code = 'DEAL', applies_to_all = TRUE, metadata = t.rule_meta, is_active = TRUE, updated_at = now()
    FROM t_rule t WHERE r.rule_code = t.rule_code AND r.client_id = v_client;

    -- Version 1 of each rule. This seed owns its version 1 and rewrites it on a rerun; a rule
    -- changed in the rule editor has a later version, which is left alone.
    -- The sample rules are known from 2020, like their valid time, so a knowledge date of today
    -- (midnight) finds them.
    DELETE FROM compliance.rule_conditions c
    USING compliance.rule_versions v, compliance.rules r, t_rule t
    WHERE c.rule_version_id = v.id AND v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;
    UPDATE compliance.rule_versions v SET
        rule_name = t.rule_name, description = t.description, base_domain_code = t.collateral,
        base_rollup_path = CASE WHEN t.group_attr IS NULL THEN '[]'::jsonb ELSE t.version_meta -> 'path' END,
        group_by_attribute_code = t.group_attr, group_by_path = '[]'::jsonb,
        numerator_attribute_code = t.base_attr, numerator_aggregation = 'SUM',
        denominator_attribute_code = CASE WHEN t.group_attr IS NULL THEN NULL ELSE t.base_attr END,
        denominator_aggregation = CASE WHEN t.group_attr IS NULL THEN NULL ELSE 'SUM' END,
        denominator_source = 'BASE', denominator_scope = CASE WHEN t.group_attr IS NULL THEN 'SAME_GROUP' ELSE 'ANCHOR_TOTAL' END,
        result_unit = t.unit, limit_direction = t.direction, soft_limit_value = t.soft, hard_limit_value = t.hard,
        soft_limit_factor = t.soft_factor, metadata = (t.version_meta - 'path') || '{"score_all_anchors": true}'::jsonb,
        system_from = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM compliance.rules r, t_rule t
    WHERE v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;
    INSERT INTO compliance.rule_versions (
        rule_id, version_number, valid_from, rule_name, description, base_domain_code, base_rollup_path,
        group_by_attribute_code, group_by_path, numerator_attribute_code, numerator_aggregation,
        denominator_attribute_code, denominator_aggregation, denominator_source, denominator_scope,
        result_transform, result_unit, limit_direction, soft_limit_value, hard_limit_value, soft_limit_factor,
        default_source_scope, consolidate_descendants, is_active, metadata, change_reason, system_from)
    SELECT r.id, 1, DATE '2020-01-01', t.rule_name, t.description, t.collateral,
           CASE WHEN t.group_attr IS NULL THEN '[]'::jsonb ELSE t.version_meta -> 'path' END,
           t.group_attr, '[]'::jsonb, t.base_attr, 'SUM',
           CASE WHEN t.group_attr IS NULL THEN NULL ELSE t.base_attr END,
           CASE WHEN t.group_attr IS NULL THEN NULL ELSE 'SUM' END,
           'BASE', CASE WHEN t.group_attr IS NULL THEN 'SAME_GROUP' ELSE 'ANCHOR_TOTAL' END,
           'NONE', t.unit, t.direction, t.soft, t.hard, t.soft_factor,
           'GOLDEN', FALSE, TRUE, (t.version_meta - 'path') || '{"score_all_anchors": true}'::jsonb, 'Collateral sample seed',
           TIMESTAMPTZ '2020-01-01 00:00:00+00'
    FROM t_rule t JOIN compliance.rules r ON r.rule_code = t.rule_code AND r.client_id = v_client
    WHERE NOT EXISTS (SELECT 1 FROM compliance.rule_versions v WHERE v.rule_id = r.id);

    -- The formula of a composite rule, one measure line per amount. evaluate_rule rebuilds the
    -- composite terms from these lines, and the rule editor shows and edits them.
    CREATE TEMP TABLE t_line (
        rule_code text, side text, line_order int, label text, kind text, sign int, attribute_code text,
        path jsonb, weight_attribute_code text, pct numeric, required boolean) ON COMMIT DROP;
    INSERT INTO t_line VALUES
        ('EQL_BORROWING_BASE', 'NUMERATOR', 1, 'Loans outstanding', 'VALUE', 1, 'DEAL_LOANS_OUTSTANDING', '[]'::jsonb, NULL, NULL, True),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 1, 'Eligible leases', 'SUM', 1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'Technology equipment over 8% of eligible', 'EXCESS_OVER_PCT', -1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, 8, False),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'Equipment 10 or more years old over 5% of eligible', 'EXCESS_OVER_PCT', -1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, 5, False),
        ('EQL_BORROWING_BASE', 'LIMIT', 1, 'Advance rate', 'VALUE', 1, 'DEAL_ADVANCE_RATE', '[]'::jsonb, NULL, NULL, False),
        ('EQL_ADVANCE_OVER_OLV', 'NUMERATOR', 1, 'Loans outstanding', 'VALUE', 1, 'DEAL_LOANS_OUTSTANDING', '[]'::jsonb, NULL, NULL, True),
        ('EQL_ADVANCE_OVER_OLV', 'DENOMINATOR', 1, 'Liquidation value of eligible leases', 'SUM', 1, 'EQL_OLV', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_DELINQUENT', 'NUMERATOR', 1, 'Leases more than 30 days past due', 'SUM', 1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_DELINQUENT', 'DENOMINATOR', 1, 'Lease pool', 'SUM', 1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_LOW_RATED', 'NUMERATOR', 1, 'Leases to lessees rated B or below', 'SUM', 1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_LOW_RATED', 'DENOMINATOR', 1, 'Lease pool', 'SUM', 1, 'EQL_DISCOUNTED_BALANCE', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('EQL_WA_REMAINING_TERM', 'NUMERATOR', 1, 'Weighted average remaining term', 'WAVG', 1, 'EQL_REMAINING_TERM', '[{"relationship_code":"EQUIPMENT_LEASE_DEAL","direction":"UP","recursive":false}]'::jsonb, 'EQL_DISCOUNTED_BALANCE', NULL, False),
        ('RCV_BORROWING_BASE', 'NUMERATOR', 1, 'Loans outstanding', 'VALUE', 1, 'DEAL_LOANS_OUTSTANDING', '[]'::jsonb, NULL, NULL, True),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 1, 'Eligible pools', 'SUM', 1, 'RCV_PRINCIPAL_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 2, 'Less loans 30+ days past due', 'SUM', -1, 'RCV_DPD30_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 3, 'Point of sale over 25% of eligible', 'EXCESS_OVER_PCT', -1, 'RCV_PRINCIPAL_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, 25, False),
        ('RCV_BORROWING_BASE', 'LIMIT', 1, 'Advance rate', 'VALUE', 1, 'DEAL_ADVANCE_RATE', '[]'::jsonb, NULL, NULL, False),
        ('RCV_DELINQUENCY_30', 'NUMERATOR', 1, '30+ days past due', 'SUM', 1, 'RCV_DPD30_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_DELINQUENCY_30', 'DENOMINATOR', 1, 'Outstanding principal', 'SUM', 1, 'RCV_PRINCIPAL_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_DELINQUENCY_60', 'NUMERATOR', 1, '60+ days past due', 'SUM', 1, 'RCV_DPD60_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_DELINQUENCY_60', 'DENOMINATOR', 1, 'Outstanding principal', 'SUM', 1, 'RCV_PRINCIPAL_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_SUBPRIME', 'NUMERATOR', 1, 'Subprime principal', 'SUM', 1, 'RCV_SUBPRIME_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_SUBPRIME', 'DENOMINATOR', 1, 'Outstanding principal', 'SUM', 1, 'RCV_PRINCIPAL_BALANCE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, NULL, NULL, False),
        ('RCV_WA_FICO', 'NUMERATOR', 1, 'Weighted average FICO', 'WAVG', 1, 'RCV_WA_FICO', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, 'RCV_PRINCIPAL_BALANCE', NULL, False),
        ('RCV_WA_LOSS_RATE', 'NUMERATOR', 1, 'Weighted average net loss rate', 'WAVG', 1, 'RCV_LOSS_RATE', '[{"relationship_code":"RECEIVABLE_POOL_DEAL","direction":"UP","recursive":false}]'::jsonb, 'RCV_PRINCIPAL_BALANCE', NULL, False);
    CREATE TEMP TABLE t_line_cond (
        rule_code text, side text, line_order int, filter_role text, condition_order int,
        attribute_code text, operator text, value text) ON COMMIT DROP;
    INSERT INTO t_line_cond VALUES
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 1, 'WHERE', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 1, 'WHERE', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 1, 'WHERE', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'WHERE', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'WHERE', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'WHERE', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'WHERE', 4, 'EQL_EQUIPMENT_TYPE', 'equals', 'Technology'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'TOTAL', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'TOTAL', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 2, 'TOTAL', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 4, 'EQL_EQUIPMENT_AGE', 'gte', '10'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'TOTAL', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'TOTAL', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_BORROWING_BASE', 'DENOMINATOR', 3, 'TOTAL', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_ADVANCE_OVER_OLV', 'DENOMINATOR', 1, 'WHERE', 1, 'EQL_DAYS_PAST_DUE', 'lte', '60'),
        ('EQL_ADVANCE_OVER_OLV', 'DENOMINATOR', 1, 'WHERE', 2, 'EQL_REMAINING_TERM', 'gte', '6'),
        ('EQL_ADVANCE_OVER_OLV', 'DENOMINATOR', 1, 'WHERE', 3, 'EQL_LESSEE_RATING', 'not_equals', 'CCC / Unrated'),
        ('EQL_DELINQUENT', 'NUMERATOR', 1, 'WHERE', 1, 'EQL_DAYS_PAST_DUE', 'gt', '30'),
        ('EQL_LOW_RATED', 'NUMERATOR', 1, 'WHERE', 1, 'EQL_LESSEE_RATING', 'in', '["B", "CCC / Unrated"]'),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 1, 'WHERE', 1, 'RCV_WA_FICO', 'gte', '620'),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 2, 'WHERE', 1, 'RCV_WA_FICO', 'gte', '620'),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 1, 'RCV_WA_FICO', 'gte', '620'),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 3, 'WHERE', 2, 'RCV_PRODUCT', 'equals', 'Point of sale'),
        ('RCV_BORROWING_BASE', 'DENOMINATOR', 3, 'TOTAL', 1, 'RCV_WA_FICO', 'gte', '620');
    DELETE FROM compliance.rule_measure_lines l
    USING compliance.rule_versions v, compliance.rules r, t_rule t
    WHERE l.rule_version_id = v.id AND v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed'
      AND r.rule_code = t.rule_code AND r.client_id = v_client;
    INSERT INTO compliance.rule_measure_lines (
        rule_version_id, side, line_order, label, kind, sign, attribute_code, path, weight_attribute_code, pct, required)
    SELECT v.id, l.side, l.line_order, l.label, l.kind, l.sign, l.attribute_code, l.path, l.weight_attribute_code, l.pct, l.required
    FROM t_line l
    JOIN compliance.rules r ON r.rule_code = l.rule_code AND r.client_id = v_client
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed';
    INSERT INTO compliance.rule_conditions (
        rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator, measure_line_id, filter_role)
    SELECT v.id, 'LINE', 1, c.condition_order, c.attribute_code, c.operator, c.value, 'AND', ml.id, c.filter_role
    FROM t_line_cond c
    JOIN compliance.rules r ON r.rule_code = c.rule_code AND r.client_id = v_client
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed'
    JOIN compliance.rule_measure_lines ml ON ml.rule_version_id = v.id AND ml.side = c.side AND ml.line_order = c.line_order;

    -- Each rule scores the deals that lend against its collateral type.
    INSERT INTO compliance.rule_conditions (rule_version_id, applies_to, condition_group, condition_order, attribute_code, operator, value, logic_operator)
    SELECT v.id, 'ANCHOR', 1, 1, 'DEAL_COLLATERAL_TYPE', 'equals', t.collateral, 'AND'
    FROM t_rule t
    JOIN compliance.rules r ON r.rule_code = t.rule_code AND r.client_id = v_client
    JOIN compliance.rule_versions v ON v.rule_id = r.id AND v.version_number = 1 AND v.change_reason = 'Collateral sample seed'
    WHERE NOT EXISTS (SELECT 1 FROM compliance.rule_conditions c WHERE c.rule_version_id = v.id AND c.applies_to = 'ANCHOR');

    -- ---------- the deal record: Collateral and Borrowing base tabs ----------
    SELECT id INTO v_surface FROM public.surface_definitions WHERE surface_code = 'DEAL_PIPELINE';
    IF v_surface IS NULL THEN
        RAISE NOTICE 'No DEAL_PIPELINE surface; the collateral tabs are not registered';
        RETURN;
    END IF;

    INSERT INTO public.surface_experiences (surface_id, experience_code, experience_name, description, is_baseline, qualification_priority, display_order, applicability_rules)
    SELECT v_surface, e.code, e.name, e.description, FALSE, 10, e.ord,
           jsonb_build_object('logic', 'AND', 'conditions', jsonb_build_array(jsonb_build_object('attributeCode', 'DEAL_COLLATERAL_TYPE', 'operator', 'equals', 'value', e.collateral)))
    FROM (VALUES
        ('EQUIPMENT_LEASE_COLLATERAL', 'Equipment lease collateral', 'A facility that lends against equipment leases.', 'COLLATERAL_EQUIPMENT_LEASE', 20),
        ('RECEIVABLE_POOL_COLLATERAL', 'Consumer receivable collateral', 'A facility that lends against consumer receivable pools.', 'COLLATERAL_RECEIVABLE_POOL', 21)
    ) AS e(code, name, description, collateral, ord)
    ON CONFLICT (surface_id, experience_code) DO UPDATE SET
        experience_name = EXCLUDED.experience_name, description = EXCLUDED.description,
        applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();

    INSERT INTO public.surface_page_slots (surface_id, slot_code, slot_name, description, display_order, optionality)
    VALUES
        (v_surface, 'COLLATERAL', 'Collateral', 'Only on a deal that lends against collateral: the pool, its strata and every record in it.', 10, 'when_qualified'),
        (v_surface, 'BORROWING_BASE', 'Borrowing base', 'Only on a deal that lends against collateral: what the pool supports, the advance test and the concentration and quality tests.', 11, 'when_qualified')
    ON CONFLICT (surface_id, slot_code) DO UPDATE SET
        slot_name = EXCLUDED.slot_name, description = EXCLUDED.description,
        display_order = EXCLUDED.display_order, optionality = EXCLUDED.optionality, updated_at = now();

    CREATE TEMP TABLE t_variant (slot_code text, variant_code text, variant_name text, description text, experience_code text, panel_key text) ON COMMIT DROP;
    INSERT INTO t_variant VALUES
        ('COLLATERAL', 'EQUIPMENT_LEASES', 'Equipment lease pool', 'Leases by lessee, equipment type and status, with the lease tape.', 'EQUIPMENT_LEASE_COLLATERAL', 'collateral'),
        ('COLLATERAL', 'RECEIVABLE_POOLS', 'Consumer receivable pools', 'Pools by product and vintage, with credit quality and delinquency.', 'RECEIVABLE_POOL_COLLATERAL', 'collateral'),
        ('BORROWING_BASE', 'EQUIPMENT_LEASES', 'Equipment borrowing base', 'Eligible leases, excess concentrations and the advance test, with the lease concentration and quality tests.', 'EQUIPMENT_LEASE_COLLATERAL', 'borrowingBase'),
        ('BORROWING_BASE', 'RECEIVABLE_POOLS', 'Receivables borrowing base', 'Eligible pools, delinquency and excess concentrations, the advance test, and the pool quality tests.', 'RECEIVABLE_POOL_COLLATERAL', 'borrowingBase');
    INSERT INTO public.surface_page_variants (slot_id, variant_code, variant_name, description, qualification_priority)
    SELECT sl.id, t.variant_code, t.variant_name, t.description, 10
    FROM t_variant t JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = t.slot_code
    ON CONFLICT (slot_id, variant_code) DO UPDATE SET variant_name = EXCLUDED.variant_name, description = EXCLUDED.description, is_active = TRUE, updated_at = now();
    INSERT INTO public.surface_variant_requirements (variant_id, experience_id)
    SELECT v.id, e.id
    FROM t_variant t
    JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = t.slot_code
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.variant_code
    JOIN public.surface_experiences e ON e.surface_id = v_surface AND e.experience_code = t.experience_code
    WHERE NOT EXISTS (SELECT 1 FROM public.surface_variant_requirements x WHERE x.variant_id = v.id AND x.experience_id = e.id);
    INSERT INTO public.surface_components (surface_id, slot_id, variant_id, experience_id, component_code, component_name, description, display_order, panel_key)
    SELECT v_surface, sl.id, v.id, e.id, t.slot_code || '_' || t.variant_code, t.variant_name, t.description, 1, t.panel_key
    FROM t_variant t
    JOIN public.surface_page_slots sl ON sl.surface_id = v_surface AND sl.slot_code = t.slot_code
    JOIN public.surface_page_variants v ON v.slot_id = sl.id AND v.variant_code = t.variant_code
    JOIN public.surface_experiences e ON e.surface_id = v_surface AND e.experience_code = t.experience_code
    ON CONFLICT (surface_id, component_code) WHERE client_id IS NULL DO UPDATE SET
        slot_id = EXCLUDED.slot_id, variant_id = EXCLUDED.variant_id, experience_id = EXCLUDED.experience_id,
        component_name = EXCLUDED.component_name, description = EXCLUDED.description, panel_key = EXCLUDED.panel_key,
        is_active = TRUE, updated_at = now();

    -- An asset-based facility is underwritten on its collateral, not on the borrower's own
    -- statements, so the Financials tab is left off it. The tab's variant needs this experience
    -- and the tab is shown only when it qualifies, so an ABF deal does not render it at all.
    INSERT INTO public.surface_experiences (surface_id, experience_code, experience_name, description, is_baseline, qualification_priority, display_order, applicability_rules)
    VALUES (v_surface, 'NOT_ASSET_BASED_FINANCE', 'Not asset-based finance',
            'A deal whose strategy is not asset-based finance. Borrower financials apply to it.', FALSE, 50, 22,
            '{"logic":"AND","conditions":[{"attributeCode":"DEAL_STRATEGY","operator":"not_equals","value":"ASSET_BASED_FINANCE"}]}'::jsonb)
    ON CONFLICT (surface_id, experience_code) DO UPDATE SET
        experience_name = EXCLUDED.experience_name, description = EXCLUDED.description,
        applicability_rules = EXCLUDED.applicability_rules, is_active = TRUE, updated_at = now();
    INSERT INTO public.surface_variant_requirements (variant_id, experience_id)
    SELECT v.id, e.id
    FROM public.surface_page_slots sl
    JOIN public.surface_page_variants v ON v.slot_id = sl.id
    JOIN public.surface_experiences e ON e.surface_id = v_surface AND e.experience_code = 'NOT_ASSET_BASED_FINANCE'
    WHERE sl.surface_id = v_surface AND sl.slot_code = 'FINANCIALS'
      AND NOT EXISTS (SELECT 1 FROM public.surface_variant_requirements x WHERE x.variant_id = v.id AND x.experience_id = e.id);
    UPDATE public.surface_page_slots SET description = 'Borrower statements. Not on an asset-based finance deal, which is underwritten on its collateral.',
        optionality = 'when_qualified', updated_at = now()
    WHERE surface_id = v_surface AND slot_code = 'FINANCIALS';
END $$;
