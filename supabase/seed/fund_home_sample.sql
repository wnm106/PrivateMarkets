-- ============================================================================
-- Fund home sample: one multi-strategy fund and one single-strategy fund.
--
--   Halcyon Multi-Strategy Credit Fund I   corporate, asset-based and real estate credit:
--                                          the fund home shows a strategy level, each
--                                          strategy with its own figures
--   Halcyon Direct Lending Fund II         direct lending only: no strategy level, the
--                                          corporate figures straight on the fund
--
-- Twelve deals, each with the tranches the funds hold, and a position in each. Deal
-- figures (leverage, interest cover, EBITDA, advance rate, loan to value, debt service cover)
-- are the deals' own attributes. Shapes follow Bill's "Multi-strat credit home" mock.
--
-- Needs supabase/seed/shape_facts.sql for the funds to open on the fund home.
-- Run: psql "$DATABASE_URL" -f supabase/seed/fund_home_sample.sql
-- Safe to run again: records are upserted by code and their values replaced.
-- ============================================================================

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
BEGIN
    -- The client that holds the other sample funds, so the funds sit beside them.
    SELECT client_id INTO v_client FROM entity_instances.master_entities
    WHERE domain_code = 'FUND' AND entity_name = 'Halyard Senior Credit Fund II'
    ORDER BY created_at LIMIT 1;
    IF v_client IS NULL THEN
        SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE domain_code = 'FUND' ORDER BY created_at LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        SELECT id INTO v_client FROM tenancy.clients ORDER BY created_at LIMIT 1;
    END IF;
    SELECT id INTO v_src FROM entity_instances.source_registry
    WHERE source_code IN ('TEST', 'MANUAL', 'INTERNAL')
    ORDER BY CASE source_code WHEN 'TEST' THEN 0 WHEN 'MANUAL' THEN 1 ELSE 2 END
    LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE EXCEPTION 'Fund home sample needs a client and a source (client %, source %)', v_client, v_src;
    END IF;

    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text) ON COMMIT DROP;
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text) ON COMMIT DROP;

    -- ---------- funds ----------
    INSERT INTO t_ent VALUES
        ('HOME-FUND-MSC1', 'FUND', 'Halcyon Multi-Strategy Credit Fund I', 'Multi-strategy private credit: sponsor-backed corporate lending, asset-based finance and transitional real estate loans.'),
        ('HOME-FUND-DL2', 'FUND', 'Halcyon Direct Lending Fund II', 'Senior and unitranche loans to sponsor-backed middle market companies.');
    INSERT INTO t_val VALUES
        ('HOME-FUND-MSC1', 'NAV', '1110000000'), ('HOME-FUND-MSC1', 'FUND_CASH_BALANCE', '64000000'),
        ('HOME-FUND-MSC1', 'FUND_STRATEGY', 'OPPORTUNISTIC_CREDIT'), ('HOME-FUND-MSC1', 'FUND_VINTAGE', '2023'),
        ('HOME-FUND-DL2', 'NAV', '196000000'), ('HOME-FUND-DL2', 'FUND_CASH_BALANCE', '21000000'),
        ('HOME-FUND-DL2', 'FUND_STRATEGY', 'DIRECT_LENDING'), ('HOME-FUND-DL2', 'FUND_VINTAGE', '2024');

    -- ---------- deals ----------
    CREATE TEMP TABLE t_deal (k text, name text, strategy text, sector text, descr text,
        lev numeric, icr numeric, ebitda numeric, adv numeric, ltv numeric, dscr numeric) ON COMMIT DROP;
    INSERT INTO t_deal VALUES
        ('ATLAS', 'Atlas Logistics', 'DIRECT_LENDING', 'Transportation', 'Unitranche, sponsor Granite Peak Partners.', 5.4, 2.1, 142000000, NULL, NULL, NULL),
        ('BRIGHTLINE', 'Brightline Software', 'DIRECT_LENDING', 'Software', 'Unitranche and HoldCo PIK notes, sponsor Northwind Capital.', 6.8, 1.6, 64000000, NULL, NULL, NULL),
        ('CORDOVA', 'Cordova Foods', 'DIRECT_LENDING', 'Food and beverage', 'Senior term loan B and capex line, sponsor Alder Street.', 4.6, 2.6, 88000000, NULL, NULL, NULL),
        ('NORTHGATE', 'Northgate Health Services', 'DIRECT_LENDING', 'Healthcare services', 'First lien term loan and revolver, sponsor Halden Partners.', 7.1, 1.3, 51000000, NULL, NULL, NULL),
        ('PINECREST', 'Pinecrest Dental Partners', 'DIRECT_LENDING', 'Healthcare services', 'Unitranche to a dental service organization, sponsor Alder Street.', 5.1, 2.0, 38000000, NULL, NULL, NULL),
        ('PRIMEAUTO', 'Prime Auto Receivables 2025-2', 'ASSET_BASED_FINANCE', 'Auto loans', 'Prime and near-prime auto loans, public ABS.', NULL, NULL, NULL, 72, NULL, NULL),
        ('NORTHBAY', 'Northbay Consumer Warehouse', 'ASSET_BASED_FINANCE', 'Consumer loans', 'Private asset-based facility on unsecured installment loans.', NULL, NULL, NULL, 82, NULL, NULL),
        ('KEYSTONE', 'Keystone Equipment Lease 2024-1', 'ASSET_BASED_FINANCE', 'Equipment leases', 'Small-ticket equipment leases, public ABS.', NULL, NULL, NULL, 85, NULL, NULL),
        ('HARBOR', 'Harbor Point Multifamily', 'REAL_ESTATE_CREDIT', 'Multifamily', 'Transitional senior loan on 412 units in Austin, TX.', NULL, NULL, NULL, NULL, 68, 1.32),
        ('INLAND', 'Inland Logistics Park', 'REAL_ESTATE_CREDIT', 'Industrial', 'Senior A-note and mezzanine on three buildings in Ontario, CA.', NULL, NULL, NULL, NULL, 61, 1.55),
        ('COMMERCE', '400 Commerce Tower', 'REAL_ESTATE_CREDIT', 'Office', 'Senior loan on 512,000 square feet of office in Chicago, IL.', NULL, NULL, NULL, NULL, 82, 1.04),
        ('COASTLINE', 'Coastline Hospitality Portfolio', 'REAL_ESTATE_CREDIT', 'Hospitality', 'Senior loan participation on three hotels in Florida and South Carolina.', NULL, NULL, NULL, NULL, 64, 1.48);
    INSERT INTO t_ent SELECT 'HOME-DEAL-' || k, 'DEAL', name, descr FROM t_deal;
    INSERT INTO t_val
    SELECT 'HOME-DEAL-' || d.k, a.attr, a.val
    FROM t_deal d CROSS JOIN LATERAL (VALUES
        ('DEAL_STRATEGY', d.strategy), ('DEAL_SECTOR', d.sector), ('DEAL_DESCRIPTION', d.descr), ('DEAL_STAGE', 'CLOSED'),
        ('DEAL_LEVERAGE_TOTAL', d.lev::text), ('DEAL_INTEREST_COVERAGE', d.icr::text), ('DEAL_EBITDA', d.ebitda::text),
        ('DEAL_ADVANCE_RATE', d.adv::text), ('DEAL_LTV', d.ltv::text), ('DEAL_DSCR', d.dscr::text)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;

    -- ---------- tranches and the positions in them ----------
    CREATE TEMP TABLE t_pos (fund text, deal text, k text, tranche text, instrument text,
        mv numeric, cost numeric, income numeric, irr numeric, mark numeric, coupon text) ON COMMIT DROP;
    INSERT INTO t_pos VALUES
        ('MSC1', 'ATLAS', 'UT', 'Unitranche term loan', 'UNITRANCHE', 119400000, 118200000, 9800000, 11.2, 99.5, 'SOFR + 575'),
        ('MSC1', 'ATLAS', 'DDTL', 'Delayed draw term loan', 'UNITRANCHE', 29900000, 29600000, 2100000, 11.0, 99.6, 'SOFR + 575'),
        ('MSC1', 'BRIGHTLINE', 'UT', 'Unitranche term loan', 'UNITRANCHE', 93100000, 94300000, 8600000, 10.4, 98.0, 'SOFR + 625'),
        ('MSC1', 'BRIGHTLINE', 'PIK', 'HoldCo PIK notes', 'MEZZANINE', 36800000, 40000000, 4900000, 9.1, 92.0, '13.50% PIK'),
        ('MSC1', 'CORDOVA', 'TLB', 'Senior term loan B', 'SENIOR_SECURED', 70200000, 69600000, 5200000, 9.6, 100.3, 'SOFR + 475'),
        ('MSC1', 'CORDOVA', 'CAPEX', 'Capex facility', 'SENIOR_SECURED', 25000000, 25000000, 1600000, 9.4, 100.0, 'SOFR + 475'),
        ('MSC1', 'NORTHGATE', 'FL', 'First lien term loan', 'SENIOR_SECURED', 74800000, 80000000, 6900000, 7.8, 93.5, 'SOFR + 600'),
        ('MSC1', 'NORTHGATE', 'RCF', 'Revolver', 'SENIOR_SECURED', 9600000, 10000000, 700000, 7.5, 96.0, 'SOFR + 550'),
        ('MSC1', 'PRIMEAUTO', 'B', 'Class B notes', 'ASSET_BASED', 47600000, 48000000, 3100000, 7.9, 99.2, '6.85%'),
        ('MSC1', 'PRIMEAUTO', 'C', 'Class C notes', 'ASSET_BASED', 35500000, 36000000, 2700000, 8.6, 98.6, '7.60%'),
        ('MSC1', 'NORTHBAY', 'A1', 'Senior A-1 variable funding note', 'ASSET_BASED', 150000000, 150000000, 12400000, 10.8, 100.0, 'SOFR + 450'),
        ('MSC1', 'KEYSTONE', 'B', 'Class B notes', 'ASSET_BASED', 39200000, 40000000, 2600000, 7.4, 98.0, '6.40%'),
        ('MSC1', 'HARBOR', 'SR', 'Senior loan', 'SENIOR_SECURED', 84300000, 85000000, 6800000, 9.2, 99.2, 'SOFR + 375'),
        ('MSC1', 'INLAND', 'A', 'Senior A-note', 'SENIOR_SECURED', 70100000, 70000000, 4900000, 8.1, 100.1, 'SOFR + 300'),
        ('MSC1', 'INLAND', 'MEZZ', 'Mezzanine loan', 'MEZZANINE', 24400000, 25000000, 2900000, 12.5, 97.6, 'SOFR + 800'),
        ('MSC1', 'COMMERCE', 'SR', 'Senior loan', 'SENIOR_SECURED', 51000000, 60000000, 4100000, 4.2, 85.0, 'SOFR + 400'),
        ('MSC1', 'COASTLINE', 'SR', 'Senior loan participation', 'SENIOR_SECURED', 44100000, 45000000, 3500000, 9.0, 98.0, 'SOFR + 425'),
        ('DL2', 'ATLAS', 'UT', 'Unitranche term loan', 'UNITRANCHE', 59700000, 59100000, 4900000, 11.2, 99.5, 'SOFR + 575'),
        ('DL2', 'CORDOVA', 'TLB', 'Senior term loan B', 'SENIOR_SECURED', 40100000, 39800000, 3000000, 9.6, 100.3, 'SOFR + 475'),
        ('DL2', 'NORTHGATE', 'FL', 'First lien term loan', 'SENIOR_SECURED', 28100000, 30000000, 2600000, 7.8, 93.5, 'SOFR + 600'),
        ('DL2', 'PINECREST', 'UT', 'Unitranche term loan', 'UNITRANCHE', 45200000, 44800000, 3400000, 10.9, 100.4, 'SOFR + 550');

    -- One tranche record per deal and tranche, whichever funds hold it.
    INSERT INTO t_ent
    SELECT DISTINCT 'HOME-TR-' || p.deal || '-' || p.k, 'DEAL_TRANCHE', d.name || ': ' || p.tranche, 'Tranche held by a fund home sample fund.'
    FROM t_pos p JOIN t_deal d ON d.k = p.deal;
    INSERT INTO t_rel SELECT DISTINCT 'HOME-TR-' || deal || '-' || k, 'HOME-DEAL-' || deal, 'TRANCHE_DEAL' FROM t_pos;

    -- The security that carries each tranche's terms, and the borrower behind each deal.
    INSERT INTO t_ent SELECT 'HOME-ISS-' || k, 'ISSUER', name, 'Borrower of a fund home sample deal.' FROM t_deal;
    INSERT INTO t_rel SELECT 'HOME-DEAL-' || k, 'HOME-ISS-' || k, 'DEAL_ISSUER' FROM t_deal;
    INSERT INTO t_ent
    SELECT DISTINCT 'HOME-SEC-' || p.deal || '-' || p.k, 'SECURITY', d.name || ': ' || p.tranche, 'Loan or note behind a fund home sample tranche.'
    FROM t_pos p JOIN t_deal d ON d.k = p.deal;
    INSERT INTO t_val SELECT DISTINCT 'HOME-SEC-' || deal || '-' || k, 'CURRENCY', 'USD' FROM t_pos;
    INSERT INTO t_rel SELECT DISTINCT 'HOME-SEC-' || deal || '-' || k, 'HOME-ISS-' || deal, 'SECURITY_ISSUER' FROM t_pos;
    INSERT INTO t_rel SELECT DISTINCT 'HOME-TR-' || deal || '-' || k, 'HOME-SEC-' || deal || '-' || k, 'TRANCHE_SECURITY' FROM t_pos;

    INSERT INTO t_ent
    SELECT 'HOME-POS-' || p.fund || '-' || p.deal || '-' || p.k, 'POSITION', d.name || ': ' || p.tranche, 'Fund home sample position.'
    FROM t_pos p JOIN t_deal d ON d.k = p.deal;
    INSERT INTO t_val
    SELECT 'HOME-POS-' || p.fund || '-' || p.deal || '-' || p.k, a.attr, a.val
    FROM t_pos p CROSS JOIN LATERAL (VALUES
        ('MARKET_VALUE', p.mv::text), ('POSITION_COST', p.cost::text), ('POSITION_INCOME', p.income::text),
        ('POSITION_GROSS_IRR', p.irr::text), ('POSITION_MARK', p.mark::text), ('POSITION_COUPON', p.coupon),
        ('POSITION_STRATEGY', p.instrument)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'HOME-POS-' || fund || '-' || deal || '-' || k, 'HOME-FUND-' || fund, 'POSITION_FUND' FROM t_pos;
    INSERT INTO t_rel SELECT 'HOME-POS-' || fund || '-' || deal || '-' || k, 'HOME-TR-' || deal || '-' || k, 'POSITION_TRANCHE' FROM t_pos;
    INSERT INTO t_rel SELECT 'HOME-POS-' || fund || '-' || deal || '-' || k, 'HOME-SEC-' || deal || '-' || k, 'POSITION_SECURITY' FROM t_pos;

    -- ---------- write ----------
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT e.entity_code, e.domain_code, t.id, e.entity_name, e.description, v_client, '{"fundHomeSample":true}'::jsonb
    FROM t_ent e
    JOIN metadata_register.domain_templates t ON t.template_code = e.domain_code || '_STANDARD'
    ON CONFLICT (client_id, entity_code) DO UPDATE
    SET entity_name = EXCLUDED.entity_name,
        description = EXCLUDED.description,
        template_id = EXCLUDED.template_id,
        domain_code = EXCLUDED.domain_code,
        is_active = TRUE,
        metadata = EXCLUDED.metadata;

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id
      AND me.client_id = v_client
      AND me.entity_code IN (SELECT entity_code FROM t_ent);

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, precedence_rank, metadata, client_id
    )
    SELECT me.id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"fundHomeSample":true}'::jsonb, me.client_id
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    INSERT INTO entity_instances.entity_relationships (
        parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from
    )
    SELECT DISTINCT p.id, c.id, rt.relationship_name, r.rel_code, TRUE, DATE '2020-01-01'
    FROM t_rel r
    JOIN entity_instances.master_entities p ON p.entity_code = r.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = r.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = r.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships er
        WHERE er.parent_entity_id = p.id AND er.child_entity_id = c.id AND er.relationship_code = r.rel_code
    );

    RAISE NOTICE 'Fund home sample: % records, % values, % links', (SELECT count(*) FROM t_ent), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_rel);
END $$;
