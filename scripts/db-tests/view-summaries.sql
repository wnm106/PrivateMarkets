-- See view-summaries.ts. Every check runs inside a transaction that is rolled back.
-- Summary views in reporting.grid (20261201130000_grid_summaries.sql): group by,
-- totals that count each record once, several orderings, the grand total, and
-- opening a summary row's records (key filters and further population sets).
-- It builds its own entity types and records, so no existing record is in a total.
BEGIN;
DO $$
DECLARE
    v_client UUID;
    v_source UUID;
    v_i1 UUID; v_i2 UUID; v_i3 UUID; v_i4 UUID;
    v_s UUID;
    v_row RECORD;
    v_lookup JSONB := '[{"alias":"r1","direction":"BOTH","domainCode":"VS_SECURITY","each":true}]';
    v_base JSONB;
    v_metrics JSONB;
    v_res JSONB;
    v_got TEXT;
    v_failed BOOLEAN;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'INTERNAL';
    INSERT INTO tenancy.clients (client_code, client_name) VALUES ('VIEW_SUMMARY_TEST', 'View summary test') RETURNING id INTO v_client;
    INSERT INTO metadata_register.domain_types (domain_code, domain_name)
    VALUES ('VS_ISSUER', 'View summary issuer'), ('VS_SECURITY', 'View summary security');
    INSERT INTO metadata_register.attribute_register (attribute_code, attribute_name, data_type, domain_code, aggregation_type, weight_attribute_code)
    VALUES ('VS_SECTOR', 'VS sector', 'STRING', 'VS_ISSUER', 'NONE', NULL),
           ('VS_EXPOSURE', 'VS exposure', 'CURRENCY', 'VS_ISSUER', 'SUM', NULL),
           ('VS_RATING', 'VS rating', 'STRING', 'VS_SECURITY', 'NONE', NULL),
           ('VS_PAR', 'VS par', 'CURRENCY', 'VS_SECURITY', 'SUM', NULL),
           ('VS_PRICE', 'VS price', 'NUMBER', 'VS_SECURITY', 'WEIGHTED_AVG', 'VS_PAR');

    -- Four issuers; the first has two securities and the last has none.
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'VS_ISSUER', 'VS-I1', 'Issuer one') RETURNING id INTO v_i1;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'VS_ISSUER', 'VS-I2', 'Issuer two') RETURNING id INTO v_i2;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'VS_ISSUER', 'VS-I3', 'Issuer three') RETURNING id INTO v_i3;
    INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
    VALUES (v_client, 'VS_ISSUER', 'VS-I4', 'Issuer four') RETURNING id INTO v_i4;

    FOR v_row IN SELECT * FROM (VALUES
        (v_i1, 'VS_SECTOR', 'Software'), (v_i1, 'VS_EXPOSURE', '100'),
        (v_i2, 'VS_SECTOR', 'Software'), (v_i2, 'VS_EXPOSURE', '50'),
        (v_i3, 'VS_SECTOR', 'Energy'), (v_i3, 'VS_EXPOSURE', '10'),
        (v_i4, 'VS_EXPOSURE', '5')) AS t(entity_id, code, value)
    LOOP
        PERFORM golden_master.write_value(v_row.entity_id,
            (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = v_row.code), v_source, DATE '2026-01-01',
            jsonb_build_object('golden_value', v_row.value,
                'golden_value_numeric', CASE WHEN v_row.value ~ '^[0-9]+$' THEN v_row.value::numeric END));
    END LOOP;

    FOR v_row IN SELECT * FROM (VALUES
        ('VS-S1', v_i1, 'B', 100, 90), ('VS-S2', v_i1, 'BB', 300, 100),
        ('VS-S3', v_i2, 'B', 100, 80), ('VS-S4', v_i3, 'CCC', 50, 70)) AS t(code, issuer, rating, par, price)
    LOOP
        INSERT INTO entity_instances.master_entities (client_id, domain_code, entity_code, entity_name)
        VALUES (v_client, 'VS_SECURITY', v_row.code, 'Security ' || v_row.code) RETURNING id INTO v_s;
        INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, valid_from)
        VALUES (v_row.issuer, v_s, 'ISSUES', 'ISSUES', DATE '2026-01-01');
        PERFORM golden_master.write_value(v_s, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'VS_RATING'),
            v_source, DATE '2026-01-01', jsonb_build_object('golden_value', v_row.rating));
        PERFORM golden_master.write_value(v_s, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'VS_PAR'),
            v_source, DATE '2026-01-01', jsonb_build_object('golden_value', v_row.par::text, 'golden_value_numeric', v_row.par));
        PERFORM golden_master.write_value(v_s, (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'VS_PRICE'),
            v_source, DATE '2026-01-01', jsonb_build_object('golden_value', v_row.price::text, 'golden_value_numeric', v_row.price));
    END LOOP;

    v_base := jsonb_build_object('start', 'DOMAIN', 'domainCode', 'VS_ISSUER', 'asOfDate', '2026-06-30',
        'knowledgeDate', clock_timestamp() + interval '1 minute', 'limit', 1000, 'lookups', v_lookup);
    v_metrics := '[{"alias":"VS_EXPOSURE|sum","field":"VS_EXPOSURE","agg":"sum"},
                   {"alias":"VS_EXPOSURE|avg","field":"VS_EXPOSURE","agg":"avg"},
                   {"alias":"r1.VS_PAR|sum","field":"r1.VS_PAR","agg":"sum"},
                   {"alias":"r1.VS_PRICE|weighted_avg","field":"r1.VS_PRICE","agg":"weighted_avg"},
                   {"alias":"r1.entity_name|count_distinct","field":"r1.entity_name","agg":"count_distinct"}]';

    -- 1. Group by a field of the record: a record with two securities is totalled once.
    v_res := reporting.grid(v_base || jsonb_build_object('groupBy', '["VS_SECTOR"]'::jsonb, 'metrics', v_metrics, 'flat', true,
        'sort', '[{"field":"VS_EXPOSURE|sum","dir":"desc"}]'::jsonb));
    SELECT string_agg(concat_ws('/', COALESCE(r->>'VS_SECTOR', '-'), r->>'_count', r->>'VS_EXPOSURE|sum',
               round((r->>'VS_EXPOSURE|avg')::numeric, 2), COALESCE(r->>'r1.VS_PAR|sum', '-'),
               COALESCE(round((r->>'r1.VS_PRICE|weighted_avg')::numeric, 2)::text, '-'), r->>'r1.entity_name|count_distinct'), '; ' ORDER BY n)
      INTO v_got FROM jsonb_array_elements(v_res->'rows') WITH ORDINALITY AS t(r, n);
    IF v_got IS DISTINCT FROM 'Software/2/150/75.00/500/94.00/3; Energy/1/10/10.00/50/70.00/1; -/1/5/5.00/-/-/0' THEN
        RAISE EXCEPTION 'grouped by sector: %', v_got;
    END IF;
    v_got := concat_ws('/', v_res->>'total', v_res->>'matched', v_res->'summary'->>'_count', v_res->'summary'->>'VS_EXPOSURE|sum',
        v_res->'summary'->>'r1.VS_PAR|sum', round((v_res->'summary'->>'r1.VS_PRICE|weighted_avg')::numeric, 3));
    IF v_got IS DISTINCT FROM '3/4/4/165/550/91.818' THEN RAISE EXCEPTION 'sector totals: %', v_got; END IF;
    IF v_res->'rows'->0->'_keys' IS DISTINCT FROM '["Software"]'::jsonb OR v_res->'rows'->2->'_keys' IS DISTINCT FROM '[null]'::jsonb THEN
        RAISE EXCEPTION 'group keys: %', v_res->'rows';
    END IF;
    RAISE NOTICE 'ok: totals by a record field count each record once, per group and overall';

    -- 2. Group by a related field: a record is in each of its groups, and once overall.
    v_res := reporting.grid(v_base || jsonb_build_object('groupBy', '["r1.VS_RATING"]'::jsonb, 'metrics', v_metrics, 'flat', true));
    SELECT string_agg(concat_ws('/', COALESCE(r->>'r1.VS_RATING', '-'), r->>'_count', r->>'VS_EXPOSURE|sum', COALESCE(r->>'r1.VS_PAR|sum', '-')), '; ' ORDER BY n)
      INTO v_got FROM jsonb_array_elements(v_res->'rows') WITH ORDINALITY AS t(r, n);
    IF v_got IS DISTINCT FROM 'B/2/150/200; BB/1/100/300; CCC/1/10/50; -/1/5/-' THEN RAISE EXCEPTION 'grouped by rating: %', v_got; END IF;
    IF v_res->'summary'->>'VS_EXPOSURE|sum' <> '165' OR v_res->'summary'->>'_count' <> '4' THEN
        RAISE EXCEPTION 'rating totals: %', v_res->'summary';
    END IF;
    RAISE NOTICE 'ok: grouping by a related field puts a record in each group and once in the total';

    -- 3. Several orderings apply in the order listed; record count can be one.
    v_res := reporting.grid(v_base || jsonb_build_object('groupBy', '["r1.VS_RATING"]'::jsonb, 'metrics', v_metrics, 'flat', true,
        'sort', '[{"field":"_count","dir":"desc"},{"field":"r1.VS_RATING","dir":"desc"}]'::jsonb));
    SELECT string_agg(COALESCE(r->>'r1.VS_RATING', '-'), ',' ORDER BY n) INTO v_got
    FROM jsonb_array_elements(v_res->'rows') WITH ORDINALITY AS t(r, n);
    IF v_got IS DISTINCT FROM 'B,CCC,BB,-' THEN RAISE EXCEPTION 'two orderings: %', v_got; END IF;
    RAISE NOTICE 'ok: several orderings apply in turn';

    -- 4. No group by: one row of totals.
    v_res := reporting.grid(v_base || jsonb_build_object('metrics', v_metrics, 'flat', true));
    IF v_res->>'total' <> '1' OR v_res->'rows'->0->>'VS_EXPOSURE|sum' <> '165' OR v_res->'rows'->0->>'_count' <> '4'
       OR v_res->'rows'->0->'_keys' <> '[]'::jsonb THEN
        RAISE EXCEPTION 'totals only: %', v_res;
    END IF;
    RAISE NOTICE 'ok: totals without a group by';

    -- 5. Opening rows: keys are alternatives, null matches blank.
    v_res := reporting.grid(v_base || jsonb_build_object('columns', '["VS_SECTOR"]'::jsonb,
        'keyFilters', '[{"fields":["VS_SECTOR"],"keys":[["Software"],[null]]}]'::jsonb));
    SELECT string_agg(r->>'entity_code', ',' ORDER BY r->>'entity_code') INTO v_got FROM jsonb_array_elements(v_res->'rows') AS t(r);
    IF v_got IS DISTINCT FROM 'VS-I1,VS-I2,VS-I4' THEN RAISE EXCEPTION 'two sector keys: %', v_got; END IF;
    RAISE NOTICE 'ok: a record matches any one of the keys, and null matches blank';

    -- 6. A related entity only the key filter reads adds no rows.
    v_res := reporting.grid(v_base || jsonb_build_object('columns', '["VS_EXPOSURE"]'::jsonb,
        'keyFilters', '[{"fields":["r1.VS_RATING"],"keys":[["B"],["BB"]]}]'::jsonb));
    IF v_res->>'total' <> '2' OR jsonb_array_length(v_res->'rows') <> 2 THEN RAISE EXCEPTION 'filter-only lookup: %', v_res; END IF;
    -- ...and one the view shows keeps only the related records that match.
    v_res := reporting.grid(v_base || jsonb_build_object('columns', '["r1.VS_PAR","r1.VS_RATING"]'::jsonb,
        'keyFilters', '[{"fields":["r1.VS_RATING"],"keys":[["B"]]}]'::jsonb));
    SELECT string_agg(concat_ws('/', r->>'entity_code', r->>'r1.VS_PAR'), ',' ORDER BY r->>'entity_code') INTO v_got
    FROM jsonb_array_elements(v_res->'rows') AS t(r);
    IF v_got IS DISTINCT FROM 'VS-I1/100,VS-I2/100' THEN RAISE EXCEPTION 'shown lookup filtered: %', v_got; END IF;
    RAISE NOTICE 'ok: a key filter narrows shown related records and adds no rows for hidden ones';

    -- 7. Filters from successive openings all apply, and totals follow them.
    v_res := reporting.grid(v_base || jsonb_build_object('groupBy', '["VS_SECTOR"]'::jsonb, 'metrics', v_metrics, 'flat', true,
        'keyFilters', '[{"fields":["r1.VS_RATING"],"keys":[["B"],["CCC"]]},{"fields":["VS_SECTOR"],"keys":[["Software"]]}]'::jsonb));
    IF v_res->>'total' <> '1' OR v_res->'summary'->>'_count' <> '2' OR v_res->'summary'->>'VS_EXPOSURE|sum' <> '150'
       OR v_res->'summary'->>'r1.VS_PAR|sum' <> '200' THEN
        RAISE EXCEPTION 'two key filters: %', v_res;
    END IF;
    RAISE NOTICE 'ok: successive key filters all apply';

    -- 8. Every population set must match.
    v_res := reporting.grid(v_base || jsonb_build_object('columns', '["VS_EXPOSURE"]'::jsonb,
        'populationConditions', '[{"attribute_code":"VS_EXPOSURE","operator":"gt","value":"8"}]'::jsonb,
        'alsoPopulations', '[[{"attribute_code":"VS_EXPOSURE","operator":"lt","value":"80"}]]'::jsonb));
    SELECT string_agg(r->>'entity_code', ',' ORDER BY r->>'entity_code') INTO v_got FROM jsonb_array_elements(v_res->'rows') AS t(r);
    IF v_got IS DISTINCT FROM 'VS-I2,VS-I3' THEN RAISE EXCEPTION 'two population sets: %', v_got; END IF;
    RAISE NOTICE 'ok: every population set must match';

    -- 9. Requests that already worked answer as before.
    v_res := reporting.grid((v_base - 'lookups') || jsonb_build_object('groupBy', '["VS_SECTOR"]'::jsonb,
        'metrics', '[{"alias":"total","field":"VS_EXPOSURE","agg":"sum"}]'::jsonb));
    IF v_res ? 'summary' OR v_res->'rows'->0 ? '_count' OR (SELECT sum((r->>'total')::numeric) FROM jsonb_array_elements(v_res->'rows') AS t(r)) <> 165 THEN
        RAISE EXCEPTION 'plain aggregate changed: %', v_res;
    END IF;
    v_failed := FALSE;
    BEGIN
        PERFORM reporting.grid(v_base || jsonb_build_object('columns', '["r1.VS_PAR"]'::jsonb, 'groupBy', '["VS_SECTOR"]'::jsonb));
    EXCEPTION WHEN raise_exception THEN
        v_failed := TRUE;
    END;
    IF NOT v_failed THEN RAISE EXCEPTION 'group-by-group expansion of related rows was allowed'; END IF;
    RAISE NOTICE 'ok: other requests answer as before';
END;
$$;
ROLLBACK;
