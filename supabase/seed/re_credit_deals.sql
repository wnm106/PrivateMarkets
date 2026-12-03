-- ============================================================================
-- Real estate credit sample deals for the pipeline.
--
-- Five deals with DEAL_STRATEGY = REAL_ESTATE_CREDIT, so the deal record shows
-- the real estate tabs (supabase/migrations/20261202160000_real_estate_credit.sql):
--
--   Meridian Industrial Portfolio  Allocation  3 warehouses, NNN tenants, DSCR inside the cash sweep trigger
--   Ashford Yards Multifamily      Diligence   2 value-add apartment communities, bridge loan
--   Harborview Medical Office      IC approved one medical office building, health-system anchor, a tenant on notice
--   Solana Point Construction      Funded      ground-up mixed use, construction budget and milestones
--   Canal Street Hotel             Funded      full-service hotel, in cash management, insurance reserve short
--
-- Each deal has tranches, its properties, four trailing-twelve-month operating
-- statements per property with their income, expense, capital and debt lines
-- (plus an underwritten or projected year, the 2026 budget and nine months to date),
-- a rent roll, its real estate covenants and its reserves.
--
-- Run: psql "$DATABASE_URL" -f supabase/seed/re_credit_deals.sql
-- Safe to run again: records are upserted by code and their values replaced.
-- ============================================================================

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities
    WHERE domain_code = 'DEAL' AND metadata ? 'pipelineSample'
    ORDER BY created_at LIMIT 1;
    IF v_client IS NULL THEN
        SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE domain_code = 'DEAL' ORDER BY created_at LIMIT 1;
    END IF;
    IF v_client IS NULL THEN
        SELECT id INTO v_client FROM tenancy.clients ORDER BY created_at LIMIT 1;
    END IF;
    SELECT id INTO v_src FROM entity_instances.source_registry
    WHERE source_code IN ('TEST', 'MANUAL', 'INTERNAL')
    ORDER BY CASE source_code WHEN 'TEST' THEN 0 WHEN 'MANUAL' THEN 1 ELSE 2 END
    LIMIT 1;
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE EXCEPTION 'Real estate sample needs a client and a source (client %, source %)', v_client, v_src;
    END IF;

    CREATE TEMP TABLE t_ent (entity_code text, domain_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text) ON COMMIT DROP;
    CREATE TEMP TABLE t_rel (parent_code text, child_code text, rel_code text) ON COMMIT DROP;

    -- ---------- deals ----------
    CREATE TEMP TABLE t_deal (
        k text, name text, stage text, dtype text, sector text, facility numeric, hold numeric,
        opened date, close date, maturity date, pricing text, base numeric, descr text, team text
    ) ON COMMIT DROP;
    INSERT INTO t_deal VALUES
        ('MERIDIAN', 'Meridian Industrial Portfolio', 'ALLOCATION', 'Acquisition', 'Industrial', 185000000, 92500000,
         '2026-09-02', '2026-12-18', '2031-12-18', 'SOFR + 275, 2.00% floor', 4.30,
         'Senior mortgage financing the acquisition of three bulk distribution warehouses in Dallas, Atlanta and the Inland Empire.', 'M. Alvarez, J. Chen'),
        ('ASHFORD', 'Ashford Yards Multifamily', 'DILIGENCE', 'Bridge', 'Multifamily', 96000000, 60000000,
         '2026-10-14', '2027-02-26', '2029-02-26', 'SOFR + 340, two 1-year extensions', 4.30,
         'Floating-rate bridge loan on two value-add apartment communities in Charlotte and Raleigh, with a renovation and interest reserve.', 'M. Alvarez, P. Osei'),
        ('HARBORVIEW', 'Harborview Medical Office', 'COMMITTEE', 'Refinancing', 'Medical office', 62000000, 62000000,
         '2026-08-20', '2027-01-15', '2032-01-15', '6.10% fixed, interest only', NULL,
         'Five-year fixed-rate refinancing of a medical office building anchored by Bayside Health System.', 'J. Chen, R. Whitfield'),
        ('SOLANA', 'Solana Point Construction', 'CLOSED', 'Construction', 'Mixed use', 115000000, 57500000,
         '2026-03-02', '2026-06-10', '2029-12-08', 'SOFR + 425, 3.50% floor', 4.30,
         'Construction loan for a 365-unit mixed-use development with 38,000 square feet of grocery-anchored retail in Tempe.', 'P. Osei, R. Whitfield'),
        ('CANAL', 'Canal Street Hotel', 'CLOSED', 'Refinancing', 'Hospitality', 48000000, 48000000,
         '2026-04-02', '2026-07-31', '2029-07-31', 'SOFR + 390', 4.30,
         'Refinancing of a 254-key full-service hotel in the New Orleans Central Business District.', 'M. Alvarez, R. Whitfield');

    INSERT INTO t_ent SELECT 'PIPE-DEAL-RE-' || k, 'DEAL', name, descr FROM t_deal;
    INSERT INTO t_val
    SELECT 'PIPE-DEAL-RE-' || d.k, a.attr, a.val
    FROM t_deal d CROSS JOIN LATERAL (VALUES
        ('DEAL_STRATEGY', 'REAL_ESTATE_CREDIT'),
        ('DEAL_STAGE', d.stage),
        ('DEAL_TYPE', d.dtype),
        ('DEAL_SECTOR', d.sector),
        ('DEAL_FACILITY_SIZE', d.facility::text),
        ('DEAL_VALUE', d.facility::text),
        ('DEAL_TARGET_HOLD', d.hold::text),
        ('DEAL_DATE', d.opened::text),
        ('DEAL_TARGET_CLOSE_DATE', d.close::text),
        ('DEAL_MATURITY_DATE', d.maturity::text),
        ('DEAL_PRICING_SUMMARY', d.pricing),
        ('DEAL_BASE_RATE', d.base::text),
        ('DEAL_DESCRIPTION', d.descr),
        ('DEAL_TEAM', d.team),
        ('DEAL_OID_PRICE', '99.5'),
        ('DEAL_HOLD_YEARS', '3'),
        ('STATUS', CASE d.stage WHEN 'CLOSED' THEN 'Closed' ELSE 'Active' END)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;

    -- ---------- tranches ----------
    CREATE TEMP TABLE t_tr (deal text, k text, name text, rank int, size numeric, hold_pct numeric, pricing text, seniority text) ON COMMIT DROP;
    INSERT INTO t_tr VALUES
        ('MERIDIAN', 'SR', 'Senior mortgage', 1, 185000000, 50, 'SOFR + 275', '1st lien senior secured'),
        ('ASHFORD', 'SR', 'Senior bridge loan', 1, 80000000, 60, 'SOFR + 300', '1st lien senior secured'),
        ('ASHFORD', 'MEZZ', 'Mezzanine loan', 2, 16000000, 75, 'SOFR + 650', 'Subordinated'),
        ('HARBORVIEW', 'SR', 'Fixed-rate mortgage', 1, 62000000, 100, '6.10% fixed', '1st lien senior secured'),
        ('SOLANA', 'SR', 'Construction loan', 1, 115000000, 50, 'SOFR + 425', '1st lien senior secured'),
        ('CANAL', 'SR', 'Senior mortgage', 1, 48000000, 100, 'SOFR + 390', '1st lien senior secured');
    INSERT INTO t_ent SELECT 'PIPE-TR-RE-' || t.deal || '-' || t.k, 'DEAL_TRANCHE', d.name || ': ' || t.name, 'Tranche of a real estate credit deal.'
    FROM t_tr t JOIN t_deal d ON d.k = t.deal;
    INSERT INTO t_val
    SELECT 'PIPE-TR-RE-' || t.deal || '-' || t.k, a.attr, a.val
    FROM t_tr t CROSS JOIN LATERAL (VALUES
        ('TRANCHE_SIZE', t.size::text),
        ('TRANCHE_RANK', t.rank::text),
        ('TRANCHE_HOLD_PCT', t.hold_pct::text),
        ('TRANCHE_HOLD_AMOUNT', round(t.size * t.hold_pct / 100)::text),
        ('TRANCHE_IS_UNFUNDED', 'false'),
        ('TRANCHE_IS_EQUITY_LINKED', 'false'),
        ('TRANCHE_PRICING', t.pricing),
        ('TRANCHE_SENIORITY', t.seniority)
    ) AS a(attr, val);
    INSERT INTO t_rel SELECT 'PIPE-TR-RE-' || deal || '-' || k, 'PIPE-DEAL-RE-' || deal, 'TRANCHE_DEAL' FROM t_tr;

    -- ---------- borrowers and the security behind each tranche ----------
    CREATE TEMP TABLE t_iss (deal text, name text) ON COMMIT DROP;
    INSERT INTO t_iss VALUES
        ('MERIDIAN', 'Meridian Logistics Owner LLC'),
        ('ASHFORD', 'Ashford Yards Owner LLC'),
        ('HARBORVIEW', 'Harborview MOB Owner LLC'),
        ('SOLANA', 'Solana Point Owner LLC'),
        ('CANAL', 'Canal Street Hotel Owner LLC');
    INSERT INTO t_ent SELECT 'PIPE-ISS-RE-' || deal, 'ISSUER', name, 'Single-purpose borrower of a real estate credit deal.' FROM t_iss;
    INSERT INTO t_ent SELECT 'PIPE-SEC-RE-' || t.deal || '-' || t.k, 'SECURITY', d.name || ': ' || t.name, 'Loan behind a real estate credit tranche.'
    FROM t_tr t JOIN t_deal d ON d.k = t.deal;
    INSERT INTO t_val
    SELECT 'PIPE-SEC-RE-' || t.deal || '-' || t.k, a.attr, a.val
    FROM t_tr t JOIN t_deal d ON d.k = t.deal
    CROSS JOIN LATERAL (VALUES
        ('CURRENCY', 'USD'),
        ('INSTRUMENT_TYPE', 'LOAN'),
        ('MATURITY_DATE', d.maturity::text),
        ('ORIGINAL_PRINCIPAL_AMOUNT', t.size::text),
        ('SPREAD_BPS', substring(t.pricing from 'SOFR \+ ([0-9]+)'))
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-TR-RE-' || deal || '-' || k, 'PIPE-SEC-RE-' || deal || '-' || k, 'TRANCHE_SECURITY' FROM t_tr;
    INSERT INTO t_rel SELECT 'PIPE-SEC-RE-' || deal || '-' || k, 'PIPE-ISS-RE-' || deal, 'SECURITY_ISSUER' FROM t_tr;
    INSERT INTO t_rel SELECT 'PIPE-DEAL-RE-' || deal, 'PIPE-ISS-RE-' || deal, 'DEAL_ISSUER' FROM t_iss;

    CREATE TEMP TABLE t_spon (deal text, k text, name text) ON COMMIT DROP;
    INSERT INTO t_spon VALUES
        ('MERIDIAN', 'CROSSDOCK', 'Crossdock Industrial Partners'),
        ('ASHFORD', 'PIEDMONT', 'Piedmont Residential Capital'),
        ('HARBORVIEW', 'PINNACLE', 'Pinnacle Healthcare Realty'),
        ('SOLANA', 'SOLANA', 'Solana Point Holdings Sponsor LP'),
        ('CANAL', 'CRESCENT', 'Crescent Hospitality Partners');
    INSERT INTO t_ent SELECT 'PIPE-SPON-RE-' || k, 'SPONSOR', name, 'Sponsor of a real estate credit deal.' FROM t_spon;
    INSERT INTO t_rel SELECT 'PIPE-DEAL-RE-' || deal, 'PIPE-SPON-RE-' || k, 'DEAL_SPONSOR' FROM t_spon;

    -- ---------- properties ----------
    CREATE TEMP TABLE t_prop (
        deal text, k text, name text, ptype text, plan text, address text, city text, st text, msa text,
        built int, sf int, units int, loan numeric, asis numeric, stab numeric, appr date, cap numeric, cost numeric,
        manager text, ph1 date, ph1_finding text, pca date, repairs numeric, flood text, ins date,
        gc text, guarantor text, outside date
    ) ON COMMIT DROP;
    INSERT INTO t_prop VALUES
        ('MERIDIAN', 'M1', 'Meridian DFW Logistics Center', 'INDUSTRIAL', 'STABILIZED', '4100 Interstate Pkwy', 'Lancaster', 'TX', 'Dallas-Fort Worth',
         2019, 1020000, NULL, 72000000, 118000000, 118000000, '2026-08-15', 5.25, 112000000,
         'Crossdock Property Services', '2026-07-22', 'None', '2026-07-22', 85000, 'X', '2027-06-30', NULL, NULL, NULL),
        ('MERIDIAN', 'M2', 'Meridian Atlanta South', 'INDUSTRIAL', 'STABILIZED', '800 Logistics Way', 'McDonough', 'GA', 'Atlanta',
         2017, 760000, NULL, 52000000, 86000000, 89000000, '2026-08-15', 5.50, 82000000,
         'Crossdock Property Services', '2026-07-24', 'None', '2026-07-24', 140000, 'X', '2027-06-30', NULL, NULL, NULL),
        ('MERIDIAN', 'M3', 'Meridian Inland Empire', 'INDUSTRIAL', 'STABILIZED', '15500 Valley Blvd', 'Fontana', 'CA', 'Riverside-San Bernardino',
         2021, 540000, NULL, 61000000, 99000000, 99000000, '2026-08-18', 4.85, 95000000,
         'Crossdock Property Services', '2026-07-29', 'Historic orchard use; de minimis pesticide residue', '2026-07-29', 40000, 'X', '2026-12-31', NULL, NULL, NULL),
        ('ASHFORD', 'A1', 'Ashford Yards at South End', 'MULTIFAMILY', 'VALUE_ADD', '2210 Camden Rd', 'Charlotte', 'NC', 'Charlotte',
         1998, 286000, 312, 54000000, 74000000, 84000000, '2026-10-30', 5.40, 78500000,
         'Greystone Residential', '2026-10-21', 'None', '2026-10-21', 610000, 'X', '2027-03-31', NULL, NULL, NULL),
        ('ASHFORD', 'A2', 'Ashford Yards Brier Creek', 'MULTIFAMILY', 'VALUE_ADD', '8100 Brier Creek Pkwy', 'Raleigh', 'NC', 'Raleigh',
         2001, 228000, 248, 42000000, 57000000, 65500000, '2026-10-30', 5.35, 61000000,
         'Greystone Residential', '2026-10-22', 'None', '2026-10-22', 455000, 'AE', '2027-03-31', NULL, NULL, NULL),
        ('HARBORVIEW', 'H1', 'Harborview Medical Pavilion', 'MEDICAL_OFFICE', 'STABILIZED', '500 Harbor Point Dr', 'Quincy', 'MA', 'Boston-Cambridge',
         2009, 186000, NULL, 62000000, 94000000, 96000000, '2025-09-30', 6.75, 90000000,
         'Pinnacle Healthcare Realty', '2026-06-12', 'Former dry cleaner on adjacent parcel; no further action', '2026-06-12', 220000, 'X', '2026-12-15', NULL, NULL, NULL),
        ('SOLANA', 'S1', 'Solana Point', 'MIXED_USE', 'CONSTRUCTION', '1250 E Rio Salado Pkwy', 'Tempe', 'AZ', 'Phoenix-Mesa',
         2028, 412000, 365, 115000000, 41000000, 202000000, '2026-05-15', 4.75, 168000000,
         'Solana Living (at completion)', '2026-02-10', 'None', '2026-02-10', 0, 'X', '2027-05-31',
         'Sundial Builders', 'Solana Point Holdings Sponsor LP', '2028-09-30'),
        ('CANAL', 'C1', 'Canal Street Hotel', 'HOSPITALITY', 'STABILIZED', '700 Canal St', 'New Orleans', 'LA', 'New Orleans',
         1910, 178000, 254, 48000000, 71000000, 71000000, '2026-06-20', 8.25, 68000000,
         'Crescent Hospitality Management', '2026-05-30', 'None', '2026-05-30', 380000, 'AE', '2026-12-31', NULL, NULL, NULL);

    INSERT INTO t_ent SELECT 'PIPE-REPROP-' || p.k, 'RE_PROPERTY', p.name, 'Property securing ' || d.name || '.'
    FROM t_prop p JOIN t_deal d ON d.k = p.deal;
    INSERT INTO t_val
    SELECT 'PIPE-REPROP-' || p.k, a.attr, a.val
    FROM t_prop p CROSS JOIN LATERAL (VALUES
        ('RE_PROPERTY_TYPE', p.ptype), ('RE_BUSINESS_PLAN', p.plan), ('RE_ADDRESS', p.address),
        ('RE_CITY', p.city), ('RE_STATE', p.st), ('RE_MSA', p.msa), ('RE_YEAR_BUILT', p.built::text),
        ('RE_RENTABLE_SF', p.sf::text), ('RE_UNITS', p.units::text), ('RE_OWNERSHIP', 'FEE_SIMPLE'),
        ('RE_LIEN_POSITION', 'First mortgage'), ('RE_ALLOCATED_LOAN', p.loan::text),
        ('RE_APPRAISED_VALUE', p.asis::text), ('RE_STABILIZED_VALUE', p.stab::text),
        ('RE_APPRAISAL_DATE', p.appr::text), ('RE_APPRAISAL_CAP_RATE', p.cap::text), ('RE_TOTAL_COST', p.cost::text),
        ('RE_PROPERTY_MANAGER', p.manager), ('RE_PHASE1_DATE', p.ph1::text), ('RE_PHASE1_FINDING', p.ph1_finding),
        ('RE_PCA_DATE', p.pca::text), ('RE_PCA_IMMEDIATE_REPAIRS', p.repairs::text), ('RE_FLOOD_ZONE', p.flood),
        ('RE_INSURANCE_EXPIRY', p.ins::text), ('RE_GENERAL_CONTRACTOR', p.gc), ('RE_COMPLETION_GUARANTOR', p.guarantor),
        ('RE_OUTSIDE_COMPLETION_DATE', p.outside::text)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-REPROP-' || k, 'PIPE-DEAL-RE-' || deal, 'RE_PROPERTY_DEAL' FROM t_prop;

    -- ---------- operating statements ----------
    -- The trailing twelve months to 30 Sep 2026, and three earlier quarter ends that trend up to it.
    CREATE TEMP TABLE t_op (
        prop text, gpr numeric, vac numeric, other numeric, opex numeric, res numeric, ds numeric, occ numeric,
        income_trend numeric, occ_trend numeric
    ) ON COMMIT DROP;
    INSERT INTO t_op VALUES
        ('M1', 6630000, 0, 1530000, 1610000, 255000, 4752000, 100, 0.010, 0),
        ('M2', 4940000, 494000, 1020000, 1180000, 190000, 3432000, 90, 0.012, 1.5),
        ('M3', 4590000, 0, 980000, 1050000, 135000, 4026000, 100, 0.008, 0),
        ('A1', 5803000, 696000, 520000, 2480000, 78000, 4158000, 88.1, 0.020, 1.2),
        ('A2', 4404000, 485000, 400000, 1920000, 62000, 3234000, 89.1, 0.018, 1.0),
        ('H1', 7812000, 469000, 520000, 2610000, 280000, 3782000, 93.7, 0.006, 0.4),
        ('C1', 22714000, 5906000, 6200000, 17350000, 921000, 3936000, 74.0, 0.015, 1.8);
    CREATE TEMP TABLE t_q (q int, period_end date) ON COMMIT DROP;
    INSERT INTO t_q VALUES (0, '2025-12-31'), (1, '2026-03-31'), (2, '2026-06-30'), (3, '2026-09-30');

    CREATE TEMP TABLE t_period (
        prop text, k text, period_end date, basis text, gpr numeric, vac numeric, other numeric, opex numeric,
        res numeric, ds numeric, occ numeric, months int DEFAULT 12
    ) ON COMMIT DROP;
    INSERT INTO t_period (prop, k, period_end, basis, gpr, vac, other, opex, res, ds, occ)
    SELECT o.prop, to_char(q.period_end, 'YYYYMMDD'), q.period_end, 'ACTUAL',
           round(o.gpr * (1 - o.income_trend * (3 - q.q)), -3),
           round(o.vac * (1 + 0.04 * (3 - q.q)), -3),
           round(o.other * (1 - o.income_trend * (3 - q.q)), -3),
           round(o.opex * (1 - 0.006 * (3 - q.q)), -3),
           o.res, o.ds,
           LEAST(100, o.occ - o.occ_trend * (3 - q.q))
    FROM t_op o CROSS JOIN t_q q;
    -- Underwritten at stabilization for the value-add deal, and the projection for the construction loan.
    INSERT INTO t_period (prop, k, period_end, basis, gpr, vac, other, opex, res, ds, occ) VALUES
        ('A1', 'UW', '2028-03-31', 'UNDERWRITTEN', 6590000, 395000, 610000, 2560000, 78000, 4158000, 94.0),
        ('A2', 'UW', '2028-03-31', 'UNDERWRITTEN', 5010000, 300000, 470000, 1990000, 62000, 3234000, 94.0),
        ('S1', 'PROJ', '2029-06-30', 'PROJECTED', 12832000, 770000, 820000, 3300000, 110000, 8625000, 94.0);
    -- Underwritten in place for the stabilized properties, as a lender sizes the loan: rent a point
    -- lower, vacancy at no less than 5% of rent, expenses 3% higher. The first full year after closing.
    INSERT INTO t_period (prop, k, period_end, basis, gpr, vac, other, opex, res, ds, occ)
    SELECT p.prop, 'UW', (date_trunc('year', d.close) + interval '1 year' - interval '1 day')::date, 'UNDERWRITTEN',
           round(p.gpr * 0.99, -3), GREATEST(p.vac, round(p.gpr * 0.05, -3)), round(p.other * 0.98, -3),
           round(p.opex * 1.03, -3), p.res, p.ds, LEAST(95, p.occ)
    FROM t_period p
    JOIN t_prop pr ON pr.k = p.prop
    JOIN t_deal d ON d.k = pr.deal
    WHERE p.k = '20260930' AND pr.plan = 'STABILIZED';
    -- The 2026 budget, and the nine months to 30 Sep 2026, for every property with actuals.
    INSERT INTO t_period (prop, k, period_end, basis, gpr, vac, other, opex, res, ds, occ, months)
    SELECT p.prop, 'BUD2026', DATE '2026-12-31', 'BUDGET',
           round(p.gpr * 1.012, -3), round(p.vac * 0.95, -3), round(p.other * 1.01, -3),
           round(p.opex * 1.015, -3), p.res, p.ds, LEAST(100, p.occ + 0.3), 12
    FROM t_period p WHERE p.k = '20260930'
    UNION ALL
    SELECT p.prop, 'YTD20260930', DATE '2026-09-30', 'ACTUAL',
           round(p.gpr * 0.75 * 1.004, -3), round(p.vac * 0.75, -3), round(p.other * 0.75 * 1.004, -3),
           round(p.opex * 0.75 * 1.002, -3), round(p.res * 0.75, -3), round(p.ds * 0.75, -3), p.occ, 9
    FROM t_period p WHERE p.k = '20260930';

    INSERT INTO t_ent
    SELECT 'PIPE-REPER-' || p.prop || '-' || p.k, 'RE_PROPERTY_PERIOD',
           pr.name || ': ' || CASE
               WHEN p.basis = 'ACTUAL' AND p.months < 12 THEN 'YTD '
               WHEN p.basis = 'ACTUAL' THEN 'T12 '
               ELSE initcap(p.basis) || ' '
           END || to_char(p.period_end, 'Mon YYYY'),
           CASE WHEN p.months < 12 THEN p.months || ' months of operations, year to date.' ELSE 'Twelve months of operations.' END
    FROM t_period p JOIN t_prop pr ON pr.k = p.prop;
    INSERT INTO t_val
    SELECT 'PIPE-REPER-' || p.prop || '-' || p.k, a.attr, a.val
    FROM t_period p CROSS JOIN LATERAL (VALUES
        ('RE_PERIOD_END', p.period_end::text), ('RE_PERIOD_BASIS', p.basis), ('RE_PERIOD_MONTHS', p.months::text),
        ('RE_GROSS_POTENTIAL_RENT', p.gpr::text),
        ('RE_OPERATING_EXPENSES', p.opex::text), ('RE_CAPITAL_RESERVES', p.res::text), ('RE_DEBT_SERVICE', p.ds::text),
        ('RE_REPORTED_OCCUPANCY', round(p.occ, 1)::text)
    ) AS a(attr, val);

    -- ---------- operating statement lines ----------
    -- Each total is split into its lines by property type. The line marked rest takes what the
    -- others leave, so the lines add up to the total exactly. Vacancy and other income are the
    -- rest of their totals; operating expenses, reserves and debt service keep their reported
    -- totals beside their lines.
    CREATE TEMP TABLE t_split (ptype text, total text, attr text, share numeric, rest boolean) ON COMMIT DROP;
    INSERT INTO t_split (ptype, total, attr, share, rest)
    SELECT t.ptype, v.total, v.attr, v.share, v.rest
    FROM (VALUES ('INDUSTRIAL'), ('MULTIFAMILY'), ('MEDICAL_OFFICE'), ('HOSPITALITY'), ('MIXED_USE')) AS t(ptype)
    CROSS JOIN LATERAL (VALUES
        ('VAC', 'RE_CONCESSIONS', CASE t.ptype WHEN 'MULTIFAMILY' THEN 0.22 WHEN 'HOSPITALITY' THEN 0 ELSE 0.15 END, FALSE),
        ('VAC', 'RE_CREDIT_LOSS', CASE t.ptype WHEN 'HOSPITALITY' THEN 0.04 ELSE 0.12 END, FALSE),
        ('VAC', 'RE_VACANCY_LOSS', NULL::numeric, TRUE),
        ('OTHER', 'RE_EXPENSE_RECOVERIES', CASE t.ptype WHEN 'INDUSTRIAL' THEN 0.92 WHEN 'MULTIFAMILY' THEN 0.45 WHEN 'MEDICAL_OFFICE' THEN 0.70 WHEN 'HOSPITALITY' THEN 0 ELSE 0.30 END, FALSE),
        ('OTHER', 'RE_PARKING_INCOME', CASE t.ptype WHEN 'INDUSTRIAL' THEN 0 WHEN 'MULTIFAMILY' THEN 0.20 WHEN 'MEDICAL_OFFICE' THEN 0.22 WHEN 'HOSPITALITY' THEN 0.18 ELSE 0.25 END, FALSE),
        ('OTHER', 'RE_OTHER_INCOME', NULL::numeric, TRUE),
        ('RES', 'RE_REPLACEMENT_RESERVES', CASE t.ptype WHEN 'INDUSTRIAL' THEN 0.40 WHEN 'MEDICAL_OFFICE' THEN 0.30 WHEN 'MIXED_USE' THEN 0.50 ELSE 1 END, FALSE),
        ('RES', 'RE_TENANT_IMPROVEMENTS', CASE t.ptype WHEN 'INDUSTRIAL' THEN 0.35 WHEN 'MEDICAL_OFFICE' THEN 0.45 WHEN 'MIXED_USE' THEN 0.30 ELSE 0 END, FALSE),
        ('RES', 'RE_LEASING_COMMISSIONS', NULL::numeric, TRUE),
        ('DS', 'RE_DEBT_INTEREST', CASE t.ptype WHEN 'HOSPITALITY' THEN 0.78 ELSE 1 END, FALSE),
        ('DS', 'RE_DEBT_PRINCIPAL', NULL::numeric, TRUE)
    ) AS v(total, attr, share, rest);
    -- Operating expenses: taxes, insurance, utilities, repairs, contract services, payroll,
    -- management, G&A, marketing and ground rent by share; other operating expenses takes the rest.
    INSERT INTO t_split (ptype, total, attr, share, rest)
    SELECT m.ptype, 'OPEX', l.attr, (m.shares)[l.ord], FALSE
    FROM (VALUES
        ('INDUSTRIAL',     ARRAY[0.40, 0.10, 0.04, 0.12, 0.08, 0.00, 0.12, 0.06, 0.02, 0.00]),
        ('MULTIFAMILY',    ARRAY[0.22, 0.07, 0.12, 0.12, 0.06, 0.20, 0.11, 0.05, 0.03, 0.00]),
        ('MEDICAL_OFFICE', ARRAY[0.30, 0.06, 0.16, 0.10, 0.12, 0.06, 0.10, 0.04, 0.02, 0.00]),
        ('HOSPITALITY',    ARRAY[0.06, 0.05, 0.08, 0.07, 0.06, 0.42, 0.08, 0.09, 0.07, 0.00]),
        ('MIXED_USE',      ARRAY[0.26, 0.07, 0.10, 0.10, 0.08, 0.14, 0.10, 0.05, 0.04, 0.00])
    ) AS m(ptype, shares)
    CROSS JOIN (VALUES
        (1, 'RE_EXP_TAXES'), (2, 'RE_EXP_INSURANCE'), (3, 'RE_EXP_UTILITIES'), (4, 'RE_EXP_REPAIRS'),
        (5, 'RE_EXP_CONTRACT'), (6, 'RE_EXP_PAYROLL'), (7, 'RE_EXP_MANAGEMENT'), (8, 'RE_EXP_ADMIN'),
        (9, 'RE_EXP_MARKETING'), (10, 'RE_EXP_GROUND_RENT')
    ) AS l(ord, attr)
    UNION ALL
    SELECT t.ptype, 'OPEX', 'RE_EXP_OTHER', NULL, TRUE
    FROM (VALUES ('INDUSTRIAL'), ('MULTIFAMILY'), ('MEDICAL_OFFICE'), ('HOSPITALITY'), ('MIXED_USE')) AS t(ptype);

    INSERT INTO t_val
    SELECT 'PIPE-REPER-' || x.prop || '-' || x.k, x.attr,
           (CASE WHEN x.rest THEN x.amount - COALESCE(sum(x.part) OVER (PARTITION BY x.prop, x.k, x.total), 0) ELSE x.part END)::text
    FROM (
        SELECT p.prop, p.k, s.total, s.attr, s.rest, a.amount,
               CASE WHEN s.rest THEN NULL ELSE round(a.amount * s.share, -3) END AS part
        FROM t_period p
        JOIN t_prop pr ON pr.k = p.prop
        JOIN t_split s ON s.ptype = pr.ptype
        CROSS JOIN LATERAL (SELECT CASE s.total WHEN 'VAC' THEN p.vac WHEN 'OTHER' THEN p.other WHEN 'OPEX' THEN p.opex WHEN 'RES' THEN p.res ELSE p.ds END AS amount) AS a
    ) AS x;

    -- One-off capital work, shown below net cash flow and not deducted from it.
    INSERT INTO t_val
    SELECT 'PIPE-REPER-' || p.prop || '-' || p.k, 'RE_CAPEX_NONRECURRING', round(c.amount * p.months / 12.0, -3)::text
    FROM t_period p
    JOIN (VALUES ('A1', 1800000), ('A2', 1400000), ('H1', 120000), ('C1', 650000), ('M2', 300000)) AS c(prop, amount) ON c.prop = p.prop
    WHERE p.basis IN ('ACTUAL', 'BUDGET');
    INSERT INTO t_rel SELECT 'PIPE-REPER-' || prop || '-' || k, 'PIPE-REPROP-' || prop, 'RE_PERIOD_PROPERTY' FROM t_period;

    -- ---------- rent roll ----------
    CREATE TEMP TABLE t_lease (
        prop text, k text, name text, suite text, status text, ltype text, sf int, units int, occ_units int,
        start_date date, expiry date, rent numeric, market numeric, esc numeric, rating text, industry text, options text
    ) ON COMMIT DROP;
    INSERT INTO t_lease VALUES
        ('M1', 'A', 'Northline Logistics', 'Bldg A', 'OCCUPIED', 'NNN', 620000, 1, 1, '2020-03-01', '2030-02-28', 3968000, 4340000, 3.0, 'BBB', 'Third-party logistics', 'Two 5-year renewals at 95% of market'),
        ('M1', 'B', 'Cobalt Home Goods', 'Bldg B', 'OCCUPIED', 'NNN', 400000, 1, 1, '2021-07-01', '2028-06-30', 2600000, 2800000, 3.5, 'NR', 'Home furnishings distribution', 'One 5-year renewal'),
        ('M2', 'A', 'Peachtree Beverage Co.', 'Bay 100', 'OCCUPIED', 'NNN', 380000, 1, 1, '2019-01-01', '2027-03-31', 2432000, 2622000, 3.0, 'BBB-', 'Beverage distribution', 'One 5-year renewal; notice due Mar 2026, not exercised'),
        ('M2', 'B', 'Ridgeline Auto Parts', 'Bay 200', 'OCCUPIED', 'NNN', 304000, 1, 1, '2022-05-01', '2032-04-30', 2006400, 2097600, 3.25, 'BB+', 'Automotive aftermarket', 'Two 5-year renewals'),
        ('M2', 'C', 'Vacant', 'Bay 300', 'VACANT', 'NNN', 76000, 1, 0, NULL, NULL, 0, 524400, NULL, NULL, NULL, NULL),
        ('M3', 'A', 'Pacific Rim Apparel', 'Bldg 1', 'OCCUPIED', 'NNN', 540000, 1, 1, '2021-09-01', '2031-08-31', 4590000, 6480000, 3.0, 'NR', 'Apparel e-commerce', 'One 5-year renewal at market'),
        ('A1', 'S0', 'Studio (classic)', 'Studio', 'OCCUPIED', 'RESIDENTIAL', 20160, 36, 31, '2026-05-31', '2027-05-31', 465000, 572400, NULL, NULL, NULL, '12-month leases'),
        ('A1', '1C', '1BR/1BA (classic)', '1BR', 'OCCUPIED', 'RESIDENTIAL', 91200, 120, 104, '2026-05-31', '2027-05-31', 1809600, 2232000, NULL, NULL, NULL, '12-month leases'),
        ('A1', '1R', '1BR/1BA (renovated)', '1BR-R', 'OCCUPIED', 'RESIDENTIAL', 36480, 48, 45, '2026-07-31', '2027-07-31', 912600, 979200, NULL, NULL, NULL, '12-month leases'),
        ('A1', '2C', '2BR/2BA (classic)', '2BR', 'OCCUPIED', 'RESIDENTIAL', 90720, 84, 74, '2026-05-31', '2027-05-31', 1580640, 1915200, NULL, NULL, NULL, '12-month leases'),
        ('A1', '2R', '2BR/2BA (renovated)', '2BR-R', 'OCCUPIED', 'RESIDENTIAL', 25920, 24, 21, '2026-08-31', '2027-08-31', 516600, 597600, NULL, NULL, NULL, '12-month leases'),
        ('A2', '1C', '1BR/1BA (classic)', '1BR', 'OCCUPIED', 'RESIDENTIAL', 76000, 100, 89, '2026-04-30', '2027-04-30', 1495200, 1800000, NULL, NULL, NULL, '12-month leases'),
        ('A2', '1R', '1BR/1BA (renovated)', '1BR-R', 'OCCUPIED', 'RESIDENTIAL', 30400, 40, 38, '2026-08-31', '2027-08-31', 747840, 792000, NULL, NULL, NULL, '12-month leases'),
        ('A2', '2C', '2BR/2BA (classic)', '2BR', 'OCCUPIED', 'RESIDENTIAL', 95040, 88, 77, '2026-04-30', '2027-04-30', 1589280, 1921920, NULL, NULL, NULL, '12-month leases'),
        ('A2', '3C', '3BR/2BA (classic)', '3BR', 'OCCUPIED', 'RESIDENTIAL', 26400, 20, 17, '2026-06-30', '2027-06-30', 418200, 516000, NULL, NULL, NULL, '12-month leases'),
        ('H1', '100', 'Bayside Health System', 'Suite 100', 'OCCUPIED', 'FULL_SERVICE', 72000, 1, 1, '2016-01-01', '2031-12-31', 3096000, 3168000, 2.5, 'A+', 'Hospital system', 'Two 10-year renewals; right of first offer on vacant space'),
        ('H1', '200', 'Quincy Orthopedic Associates', 'Suite 200', 'OCCUPIED', 'FULL_SERVICE', 28000, 1, 1, '2018-04-01', '2028-03-31', 1176000, 1232000, 3.0, 'NR', 'Orthopedics', 'One 5-year renewal'),
        ('H1', '210', 'Harbor Imaging Partners', 'Suite 210', 'OCCUPIED', 'FULL_SERVICE', 18500, 1, 1, '2019-07-01', '2029-06-30', 832500, 814000, 3.0, 'NR', 'Diagnostic imaging', 'One 5-year renewal'),
        ('H1', '120', 'South Shore Dialysis', 'Suite 120', 'OCCUPIED', 'FULL_SERVICE', 12000, 1, 1, '2021-02-01', '2033-01-31', 516000, 528000, 2.75, 'BBB', 'Dialysis', 'Two 5-year renewals; parent guaranty'),
        ('H1', '300', 'Coastal Pediatrics', 'Suite 300', 'NOTICE', 'FULL_SERVICE', 15500, 1, 1, '2017-09-01', '2027-08-31', 635500, 682000, 3.0, 'NR', 'Pediatrics', 'Notice given: vacating at expiry'),
        ('H1', '310', 'Atlantic Dental Group', 'Suite 310', 'OCCUPIED', 'FULL_SERVICE', 9000, 1, 1, '2022-11-01', '2032-10-31', 387000, 396000, 3.0, 'NR', 'Dentistry', NULL),
        ('H1', '220', 'Northeast Physical Therapy', 'Suite 220', 'OCCUPIED', 'FULL_SERVICE', 8200, 1, 1, '2020-05-01', '2027-04-30', 344400, 360800, 3.0, 'NR', 'Physical therapy', 'One 3-year renewal'),
        ('H1', '320', 'Bayview Urgent Care', 'Suite 320', 'SIGNED', 'FULL_SERVICE', 11000, 1, 0, '2027-02-01', '2037-01-31', 495000, 484000, 2.5, 'NR', 'Urgent care', 'Five months free rent; $85/sf tenant improvements'),
        ('H1', '400', 'Vacant', 'Suite 400', 'VACANT', 'FULL_SERVICE', 11800, 1, 0, NULL, NULL, 0, 519200, NULL, NULL, NULL, NULL),
        ('S1', 'R1', 'Desert Crown Grocery', 'Retail R1', 'SIGNED', 'NNN', 18000, 1, 0, '2028-10-01', '2043-09-30', 540000, 576000, 2.0, 'NR', 'Grocery', 'Four 5-year renewals; co-tenancy clause'),
        ('S1', 'R2', 'Sonoran Fitness', 'Retail R2', 'SIGNED', 'NNN', 8000, 1, 0, '2028-11-01', '2038-10-31', 296000, 304000, 3.0, 'NR', 'Fitness', 'One 5-year renewal'),
        ('S1', 'R3', 'Vacant', 'Retail R3', 'VACANT', 'NNN', 12000, 1, 0, NULL, NULL, 0, 456000, NULL, NULL, NULL, NULL);

    INSERT INTO t_ent SELECT 'PIPE-RELEASE-' || prop || '-' || k, 'RE_LEASE', name, 'Rent roll line.' FROM t_lease;
    INSERT INTO t_val
    SELECT 'PIPE-RELEASE-' || l.prop || '-' || l.k, a.attr, a.val
    FROM t_lease l CROSS JOIN LATERAL (VALUES
        ('RE_LEASE_SUITE', l.suite), ('RE_LEASE_STATUS', l.status), ('RE_LEASE_TYPE', l.ltype),
        ('RE_LEASE_SF', l.sf::text), ('RE_LEASE_UNITS', l.units::text), ('RE_LEASE_OCCUPIED_UNITS', l.occ_units::text),
        ('RE_LEASE_START', l.start_date::text), ('RE_LEASE_EXPIRY', l.expiry::text),
        ('RE_LEASE_ANNUAL_RENT', l.rent::text), ('RE_LEASE_MARKET_RENT', l.market::text),
        ('RE_LEASE_ESCALATION_PCT', l.esc::text), ('RE_LEASE_TENANT_RATING', l.rating),
        ('RE_LEASE_INDUSTRY', l.industry), ('RE_LEASE_OPTIONS', l.options)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-RELEASE-' || prop || '-' || k, 'PIPE-REPROP-' || prop, 'RE_LEASE_PROPERTY' FROM t_lease;

    -- ---------- construction milestones ----------
    CREATE TEMP TABLE t_ms (
        prop text, ord int, name text, status text, planned date, forecast date, pct numeric, budget numeric, cost numeric, drawn numeric
    ) ON COMMIT DROP;
    INSERT INTO t_ms VALUES
        ('S1', 1, 'Land and entitlements', 'COMPLETE', '2026-06-10', '2026-06-10', 100, 24000000, 24000000, 0),
        ('S1', 2, 'Design, permits and pre-construction', 'COMPLETE', '2026-08-31', '2026-09-15', 100, 9500000, 9620000, 0),
        ('S1', 3, 'Site work and foundations', 'COMPLETE', '2026-10-31', '2026-11-20', 100, 14200000, 14480000, 0),
        ('S1', 4, 'Podium and parking structure', 'IN_PROGRESS', '2027-03-31', '2027-04-30', 40, 22500000, 9000000, 4100000),
        ('S1', 5, 'Vertical framing, levels 2 to 6', 'DELAYED', '2027-09-30', '2027-11-15', 0, 38000000, 0, 0),
        ('S1', 6, 'Building envelope and roofing', 'NOT_STARTED', '2028-01-31', '2028-03-15', 0, 17400000, 0, 0),
        ('S1', 7, 'Mechanical, electrical, plumbing and interiors', 'NOT_STARTED', '2028-05-31', '2028-07-15', 0, 26800000, 0, 0),
        ('S1', 8, 'Retail shell and amenities', 'NOT_STARTED', '2028-06-30', '2028-08-15', 0, 6100000, 0, 0),
        ('S1', 9, 'Certificate of occupancy', 'NOT_STARTED', '2028-07-31', '2028-09-15', 0, 0, 0, 0),
        ('S1', 10, 'Interest reserve, fees and contingency', 'IN_PROGRESS', NULL, NULL, 6, 9500000, 560000, 560000);
    INSERT INTO t_ent SELECT 'PIPE-REMS-' || prop || '-' || lpad(ord::text, 2, '0'), 'RE_MILESTONE', name, 'Construction milestone.' FROM t_ms;
    INSERT INTO t_val
    SELECT 'PIPE-REMS-' || m.prop || '-' || lpad(m.ord::text, 2, '0'), a.attr, a.val
    FROM t_ms m CROSS JOIN LATERAL (VALUES
        ('RE_MS_ORDER', m.ord::text), ('RE_MS_STATUS', m.status), ('RE_MS_PLANNED_DATE', m.planned::text),
        ('RE_MS_FORECAST_DATE', m.forecast::text), ('RE_MS_PCT_COMPLETE', m.pct::text), ('RE_MS_BUDGET', m.budget::text),
        ('RE_MS_COST_TO_DATE', m.cost::text), ('RE_MS_DRAWN', m.drawn::text)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-REMS-' || prop || '-' || lpad(ord::text, 2, '0'), 'PIPE-REPROP-' || prop, 'RE_MILESTONE_PROPERTY' FROM t_ms;

    -- ---------- real estate covenants ----------
    CREATE TEMP TABLE t_cov (
        deal text, k text, name text, metric text, dir text, lvl numeric, trig numeric, action text, first_test date, clause text
    ) ON COMMIT DROP;
    INSERT INTO t_cov VALUES
        ('MERIDIAN', 'DSCR', 'Minimum DSCR', 'DSCR', 'MIN', 1.20, 1.25, 'Cash sweep of excess cash flow', '2027-03-31', 'Loan agreement §6.1(a)'),
        ('MERIDIAN', 'DY', 'Minimum debt yield', 'DEBT_YIELD', 'MIN', 8.0, 8.5, 'Cash sweep of excess cash flow', '2027-03-31', 'Loan agreement §6.1(b)'),
        ('MERIDIAN', 'LTV', 'Maximum LTV', 'LTV', 'MAX', 65, NULL, NULL, '2026-12-31', 'Loan agreement §6.2, on reappraisal'),
        ('ASHFORD', 'DY', 'Minimum debt yield (extension test)', 'DEBT_YIELD', 'MIN', 6.0, 6.5, 'Cash sweep; extension not available', '2027-09-30', 'Loan agreement §2.8(c)'),
        ('ASHFORD', 'OCC', 'Minimum occupancy', 'OCCUPANCY', 'MIN', 85, 88, 'Renovation draws suspended', '2027-03-31', 'Loan agreement §6.3'),
        ('ASHFORD', 'LTV', 'Maximum LTV', 'LTV', 'MAX', 75, NULL, NULL, '2027-03-31', 'Loan agreement §6.2'),
        ('HARBORVIEW', 'DSCR', 'Minimum DSCR', 'DSCR', 'MIN', 1.25, 1.30, 'Cash sweep of excess cash flow', '2027-03-31', 'Loan agreement §6.1'),
        ('HARBORVIEW', 'DY', 'Minimum debt yield', 'DEBT_YIELD', 'MIN', 8.0, NULL, NULL, '2027-03-31', 'Loan agreement §6.1'),
        ('HARBORVIEW', 'OCC', 'Minimum occupancy', 'OCCUPANCY', 'MIN', 85, 90, 'Leasing reserve sweep', '2027-03-31', 'Loan agreement §6.4'),
        ('SOLANA', 'LTC', 'Maximum loan to cost (in balance)', 'LTC', 'MAX', 70, NULL, NULL, '2026-06-30', 'Construction loan agreement §5.4'),
        ('SOLANA', 'DSCR', 'Minimum DSCR (from stabilization)', 'DSCR', 'MIN', 1.15, NULL, NULL, '2029-12-31', 'Construction loan agreement §6.1'),
        ('SOLANA', 'DY', 'Minimum debt yield (extension test)', 'DEBT_YIELD', 'MIN', 7.0, NULL, NULL, '2029-12-31', 'Construction loan agreement §2.7'),
        ('CANAL', 'DSCR', 'Minimum DSCR', 'DSCR', 'MIN', 1.15, 1.25, 'Cash trap; FF&E reserve top-up', '2026-09-30', 'Loan agreement §6.1(a)'),
        ('CANAL', 'DY', 'Minimum debt yield', 'DEBT_YIELD', 'MIN', 10.0, 11.0, 'Cash trap', '2026-09-30', 'Loan agreement §6.1(b)'),
        ('CANAL', 'LTV', 'Maximum LTV', 'LTV', 'MAX', 70, NULL, NULL, '2026-09-30', 'Loan agreement §6.2');
    INSERT INTO t_ent SELECT 'PIPE-RECOV-' || deal || '-' || k, 'RE_COVENANT', name, 'Real estate covenant.' FROM t_cov;
    INSERT INTO t_val
    SELECT 'PIPE-RECOV-' || c.deal || '-' || c.k, a.attr, a.val
    FROM t_cov c CROSS JOIN LATERAL (VALUES
        ('RE_COV_METRIC', c.metric), ('RE_COV_DIRECTION', c.dir), ('RE_COV_LEVEL', c.lvl::text),
        ('RE_COV_TRIGGER_LEVEL', c.trig::text), ('RE_COV_TRIGGER_ACTION', c.action),
        ('RE_COV_FIRST_TEST', c.first_test::text), ('RE_COV_CLAUSE', c.clause)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-RECOV-' || deal || '-' || k, 'PIPE-DEAL-RE-' || deal, 'RE_COVENANT_DEAL' FROM t_cov;

    -- ---------- reserves ----------
    CREATE TEMP TABLE t_res (deal text, k text, name text, rtype text, required numeric, balance numeric, deposit numeric, stmt date) ON COMMIT DROP;
    INSERT INTO t_res VALUES
        ('MERIDIAN', 'TAX', 'Tax reserve', 'TAX', 1450000, NULL, 241700, NULL),
        ('MERIDIAN', 'INS', 'Insurance reserve', 'INSURANCE', 420000, NULL, 70000, NULL),
        ('MERIDIAN', 'REPL', 'Replacement reserve', 'REPLACEMENT', 580000, NULL, 48300, NULL),
        ('MERIDIAN', 'TILC', 'Rollover reserve (Cobalt 2028)', 'TILC', 2500000, NULL, 104200, NULL),
        ('ASHFORD', 'CAPEX', 'Renovation reserve', 'CAPEX', 14500000, NULL, NULL, NULL),
        ('ASHFORD', 'INT', 'Interest reserve', 'INTEREST', 3800000, NULL, NULL, NULL),
        ('ASHFORD', 'TAX', 'Tax reserve', 'TAX', 980000, NULL, 81700, NULL),
        ('ASHFORD', 'INS', 'Insurance reserve', 'INSURANCE', 610000, NULL, 50800, NULL),
        ('HARBORVIEW', 'TILC', 'Leasing reserve (Suite 300)', 'TILC', 1800000, NULL, 50000, NULL),
        ('HARBORVIEW', 'TAX', 'Tax reserve', 'TAX', 760000, NULL, 63300, NULL),
        ('HARBORVIEW', 'REPL', 'Replacement reserve', 'REPLACEMENT', 150000, NULL, 3100, NULL),
        ('SOLANA', 'INT', 'Interest reserve', 'INTEREST', 9500000, 8940000, NULL, '2026-10-31'),
        ('SOLANA', 'TAX', 'Tax reserve', 'TAX', 210000, 205000, 17500, '2026-10-31'),
        ('CANAL', 'TAX', 'Tax reserve', 'TAX', 1100000, 1060000, 91700, '2026-10-31'),
        ('CANAL', 'INS', 'Insurance reserve', 'INSURANCE', 1450000, 1210000, 120800, '2026-10-31'),
        ('CANAL', 'FFE', 'FF&E reserve (4% of revenue)', 'REPLACEMENT', 2000000, 2150000, 76800, '2026-10-31'),
        ('CANAL', 'TRAP', 'Cash management account', 'CASH_TRAP', 0, 640000, NULL, '2026-10-31');
    INSERT INTO t_ent SELECT 'PIPE-RERES-' || deal || '-' || k, 'RE_RESERVE', name, 'Reserve account.' FROM t_res;
    INSERT INTO t_val
    SELECT 'PIPE-RERES-' || r.deal || '-' || r.k, a.attr, a.val
    FROM t_res r CROSS JOIN LATERAL (VALUES
        ('RE_RES_TYPE', r.rtype), ('RE_RES_REQUIRED', r.required::text), ('RE_RES_BALANCE', r.balance::text),
        ('RE_RES_MONTHLY_DEPOSIT', r.deposit::text), ('RE_RES_STATEMENT_DATE', r.stmt::text)
    ) AS a(attr, val)
    WHERE a.val IS NOT NULL;
    INSERT INTO t_rel SELECT 'PIPE-RERES-' || deal || '-' || k, 'PIPE-DEAL-RE-' || deal, 'RE_RESERVE_DEAL' FROM t_res;

    -- ---------- write ----------
    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, metadata)
    SELECT e.entity_code, e.domain_code, t.id, e.entity_name, e.description, v_client, '{"reCreditSample":true}'::jsonb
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
           DATE '2020-01-01', DATE '9999-12-31', 100, '{"reCreditSample":true}'::jsonb, me.client_id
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

    RAISE NOTICE 'Real estate sample: % records, % values, % links', (SELECT count(*) FROM t_ent), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_rel);
END $$;
