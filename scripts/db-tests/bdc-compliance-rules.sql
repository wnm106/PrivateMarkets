-- See bdc-compliance-rules.ts. Every check runs inside a transaction that is rolled back.
-- The RIC and BDC tests are compliance rules on the fund (supabase/seed/bdc_compliance_rules.sql).
-- Each reads the BDC's latest quarter on or before the As Of date, as known at the Knowledge date
-- (the latest line filter, 20270160100000), and is scored against the fund's own target, which the
-- seed writes for every BDC from the statutory limits and the fund's asset coverage minimum.
-- The seed file runs between the setup below and the checks after it (bdc-compliance-rules.ts).

CREATE FUNCTION pg_temp.put(p_entity UUID, p_code TEXT, p_value TEXT, p_known TIMESTAMPTZ DEFAULT TIMESTAMPTZ '2020-01-01 00:00:00+00')
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
    v_attr metadata_register.attribute_register%ROWTYPE;
    v_source UUID;
BEGIN
    SELECT * INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = p_code;
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL' ORDER BY precedence_rank LIMIT 1;
    IF v_attr.id IS NULL OR v_source IS NULL THEN RAISE EXCEPTION 'unknown attribute % or no INTERNAL source', p_code; END IF;
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric, golden_value_date,
        valid_from, valid_to, precedence_rank, system_from
    ) VALUES (
        p_entity, (SELECT client_id FROM entity_instances.master_entities WHERE id = p_entity), v_attr.id, v_source, p_value,
        CASE WHEN v_attr.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') THEN p_value::NUMERIC END,
        CASE WHEN v_attr.data_type = 'DATE' THEN p_value::DATE END,
        DATE '2020-01-01', DATE '9999-12-31', 100, p_known
    );
END;
$$;

CREATE FUNCTION pg_temp.record(p_domain TEXT, p_code TEXT)
RETURNS UUID
LANGUAGE sql
AS $$
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES ((SELECT id FROM tenancy.clients ORDER BY created_at LIMIT 1), p_domain, p_code, p_code)
    RETURNING id;
$$;

-- A quarter of the test BDC, known from p_known.
CREATE FUNCTION pg_temp.quarter(p_fund UUID, p_end DATE, p_known TIMESTAMPTZ, p_qa TEXT, p_good TEXT, p_div TEXT, p_largest TEXT, p_na TEXT, p_debt TEXT, p_sba TEXT)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_q UUID := pg_temp.record('BDC_QUARTER', 'BDCT-Q-' || p_end);
BEGIN
    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from, system_from)
    VALUES (v_q, p_fund, 'BDCQ_FUND', 'BDCQ_FUND', DATE '2020-01-01', p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_PERIOD_END', p_end::TEXT, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_QUALIFYING_ASSETS_PCT', p_qa, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_RIC_GOOD_INCOME_PCT', p_good, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_RIC_DIVERSIFIED_PCT', p_div, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_RIC_LARGEST_ISSUER_PCT', p_largest, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_NET_ASSETS', p_na, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_DEBT_OUTSTANDING', p_debt, p_known);
    PERFORM pg_temp.put(v_q, 'BDCQ_SBA_DEBT', p_sba, p_known);
    RETURN v_q;
END;
$$;

DO $setup$
DECLARE
    v_fund UUID := pg_temp.record('FUND', 'BDCT-FUND');
    v_plain UUID := pg_temp.record('FUND', 'BDCT-PLAIN');
BEGIN
    PERFORM pg_temp.put(v_fund, 'FUND_STRUCTURE', 'PUBLIC_BDC');
    PERFORM pg_temp.put(v_fund, 'BDC_MIN_ASSET_COVERAGE_PCT', '150');
    PERFORM pg_temp.put(v_plain, 'FUND_STRUCTURE', 'CLOSED_END');
    -- Q2 is on file. Q3 is filed tomorrow: a Knowledge date of today still reads Q2.
    PERFORM pg_temp.quarter(v_fund, DATE '2026-06-30', TIMESTAMPTZ '2026-08-06 00:00:00+00', '82', '98', '60', '10', '1000', '1100', '100');
    PERFORM pg_temp.quarter(v_fund, DATE '2026-09-30', now() + interval '1 day', '72', '97', '53', '26', '1000', '1300', '100');
END
$setup$;
