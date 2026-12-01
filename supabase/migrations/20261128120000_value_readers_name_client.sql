-- Value readers name the client, so they read only that client's partition.
--
-- Why: since 20261128110000 golden_master.entity_attribute_values is
-- partitioned by client_id. A read by record id alone probes every client's
-- partition (4 today, about 30 later). Signed-in reads are narrowed by the read
-- policy, but SECURITY DEFINER functions and the backend are not.
--
-- What changes: each function below adds a client_id condition beside its record
-- condition, and nothing else. A record's values are its client's, so the rows
-- returned are the same:
--   * one record:  client_id = (SELECT entity_instances.record_client_id(<record>)),
--                  looked up once per statement;
--   * a record per outer row: client_id = entity_instances.record_client_id(<record>),
--                  which Postgres prunes per row;
--   * a set of records: client_id between the lowest and highest of their clients;
--   * a scan of the caller's clients: client_id between tenancy.current_client_low()
--                  and tenancy.current_client_high(), as the read policy does;
--   * a client already in hand (a batch's, a trigger's, a merge survivor's): that one.
-- Calculations follow links from one record; links never cross clients
-- (entity_instances.enforce_relationship_client), so the root's client bounds them.
--
-- Left as they are: the SECURITY INVOKER one-record helpers a signed-in page calls
-- many times per request (golden_master.attribute_text, golden_date,
-- golden_literal, golden_numeric, shown_date): the read policy already narrows
-- them to the caller's partition, and an extra lookup per call cost more than it
-- saved (period_returns +29% buffers). Also reads by value id (golden_master.split_valid_time,
-- golden_master.supersede_value, public.load_batch_revert), which probe one
-- primary-key entry per partition, and readers that build their query
-- (data_quality.pivot_sql, reporting.value_query) or scan by client already
-- (public.data_quality_dashboard).
--
-- Each body is otherwise the one in force on hosted on 2026-11-28 (pg_get_functiondef).

CREATE OR REPLACE FUNCTION entity_instances.guard_entity_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'entity_instances', 'golden_master', 'tenancy', 'pg_temp'
AS $function$
BEGIN
    IF tenancy.is_backend_caller() THEN
        RETURN OLD;
    END IF;
    IF EXISTS (SELECT 1 FROM golden_master.entity_attribute_values WHERE entity_id = OLD.id AND client_id = OLD.client_id)
       OR EXISTS (
            SELECT 1 FROM entity_instances.entity_relationships
            WHERE parent_entity_id = OLD.id OR child_entity_id = OLD.id
       ) THEN
        RAISE EXCEPTION 'This record has history, so it is deactivated rather than deleted. Set is_active to false.'
            USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.aggregate_batch_slices(p_job_ids uuid[])
 RETURNS TABLE(entity_id uuid, valid_from date, valid_to date, value numeric)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE
    v_fn TEXT;
    v_grain TEXT;
    v_traversal TEXT;
    v_codes TEXT[];
    v_measure VARCHAR(100);
    v_weight VARCHAR(100);
BEGIN
    SELECT cd.aggregate_fn, cd.output_grain, ci.traversal, ci.relationship_codes, ci.attribute_code
      INTO v_fn, v_grain, v_traversal, v_codes, v_measure
    FROM golden_master.calc_invalidations i
    JOIN metadata_register.calc_definitions cd ON cd.attribute_id = i.calc_attribute_id
    JOIN metadata_register.calc_inputs ci ON ci.calc_definition_id = cd.id AND ci.input_role = 'MEASURE'
    WHERE i.id = ANY (p_job_ids)
    LIMIT 1;

    SELECT attribute_code INTO v_weight
    FROM metadata_register.calc_inputs ci
    JOIN metadata_register.calc_definitions cd ON cd.id = ci.calc_definition_id
    JOIN golden_master.calc_invalidations i ON i.calc_attribute_id = cd.attribute_id
    WHERE i.id = ANY (p_job_ids) AND ci.input_role = 'WEIGHT'
    LIMIT 1;

    RETURN QUERY
    WITH RECURSIVE dates AS (
        SELECT * FROM golden_master.period_batch_dates(p_job_ids, v_grain)
    ),
    codes AS (
        SELECT hop.code, hop.ordinal::INTEGER AS ord
        FROM unnest(COALESCE(v_codes, ARRAY[]::TEXT[])) WITH ORDINALITY AS hop(code, ordinal)
    ),
    walk AS (
        SELECT d.entity_id AS root_id, d.valid_from AS as_of, d.valid_to, d.entity_id AS current_id, 0 AS depth
        FROM dates d
        UNION ALL
        SELECT w.root_id, w.as_of, w.valid_to,
               CASE WHEN v_traversal = 'DOWN' THEN er.child_entity_id ELSE er.parent_entity_id END,
               w.depth + 1
        FROM walk w
        JOIN codes c ON c.ord = w.depth + 1
        JOIN entity_instances.entity_relationships er
          ON er.relationship_code = c.code
         AND er.system_to = golden_master.open_system_to()
         AND er.valid_from <= w.as_of AND er.valid_to >= w.as_of
         AND ((v_traversal = 'DOWN' AND er.parent_entity_id = w.current_id) OR (v_traversal <> 'DOWN' AND er.child_entity_id = w.current_id))
        WHERE w.depth < 8
    ),
    members AS (
        SELECT root_id, as_of, valid_to, current_id FROM walk
        WHERE depth = CASE WHEN v_traversal = 'SELF' OR COALESCE(cardinality(v_codes), 0) = 0 THEN 0 ELSE COALESCE(cardinality(v_codes), 0) END
    ),
    measured AS (
        SELECT m.root_id, m.as_of, m.valid_to,
               (SELECT COALESCE(eav.golden_value_numeric, CASE WHEN eav.golden_value ~ '^-?[0-9]+([.][0-9]+)?$' THEN eav.golden_value::NUMERIC END)
                FROM golden_master.entity_attribute_values eav
                JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
                WHERE eav.entity_id = m.current_id AND eav.client_id = entity_instances.record_client_id(m.current_id) AND ar.attribute_code = v_measure
                  AND eav.source_id = eav.golden_source_id AND eav.valid_from <= m.as_of AND eav.valid_to >= m.as_of
                  AND eav.system_to = golden_master.open_system_to() LIMIT 1) AS amount,
               (SELECT COALESCE(eav.golden_value_numeric, CASE WHEN eav.golden_value ~ '^-?[0-9]+([.][0-9]+)?$' THEN eav.golden_value::NUMERIC END)
                FROM golden_master.entity_attribute_values eav
                JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
                WHERE v_weight IS NOT NULL AND eav.entity_id = m.current_id AND eav.client_id = entity_instances.record_client_id(m.current_id) AND ar.attribute_code = v_weight
                  AND eav.source_id = eav.golden_source_id AND eav.valid_from <= m.as_of AND eav.valid_to >= m.as_of
                  AND eav.system_to = golden_master.open_system_to() LIMIT 1) AS weight
        FROM members m
    )
    SELECT g.root_id, g.as_of, g.valid_to,
           CASE WHEN COUNT(g.amount) = 0 THEN NULL
                WHEN v_fn = 'MIN' THEN MIN(g.amount)
                WHEN v_fn = 'MAX' THEN MAX(g.amount)
                WHEN v_fn = 'WAVG' THEN SUM(g.amount * g.weight) / NULLIF(SUM(g.weight), 0)
                ELSE SUM(g.amount) END
    FROM measured g
    GROUP BY g.root_id, g.as_of, g.valid_to;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.calc_output_dates(p_calc_id uuid, p_entity_id uuid, p_window_start date, p_window_end date)
 RETURNS TABLE(as_of date, valid_to date)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
    v_def metadata_register.calc_definitions%ROWTYPE;
    v_grain TEXT;
    v_grain_trunc TEXT;
    v_cap DATE;
    v_step INTERVAL;
    v_anchor TIMESTAMP;
    v_path TEXT[];
    v_statements UUID[];
    v_linked_then UUID[];
    v_dates DATE[];
    v_read UUID[];
    v_own_end DATE;
    v_fourth_end DATE;
    v_first_end DATE;
    v_since DATE;
BEGIN
    SELECT * INTO v_def FROM metadata_register.calc_definitions WHERE id = p_calc_id;
    v_grain := v_def.output_grain;
    v_cap := LEAST(p_window_end, CURRENT_DATE);
    IF p_window_start > v_cap THEN
        RETURN;
    END IF;

    -- DEFINITION: the value stored for a date is the value the test gives on it,
    -- so a new period starts wherever that can change.
    IF v_def.calc_kind = 'DEFINITION' THEN
        v_path := CASE WHEN v_def.domain_code = 'STATEMENT_PERIOD'
                       THEN ARRAY['STATEMENT_ISSUER', '~STATEMENT_ISSUER']
                       ELSE ARRAY['COVENANT_DEAL', 'DEAL_ISSUER', '~STATEMENT_ISSUER'] END;
        v_statements := golden_master.related_ids(p_entity_id, 'DOWN', v_path, v_cap);

        IF v_def.domain_code = 'STATEMENT_PERIOD' THEN
            v_own_end := golden_master.golden_date(p_entity_id, 'STATEMENT_END'::VARCHAR, v_cap);
            -- The fourth latest quarter on file at the end: an older one is never read.
            SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_own_end)
              INTO v_fourth_end
            FROM unnest(v_statements) AS s(id)
            WHERE golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_own_end) <= v_own_end
            ORDER BY 1 DESC
            OFFSET 3 LIMIT 1;
            SELECT array_agg(s.id)
              INTO v_read
            FROM unnest(v_statements) AS s(id)
            CROSS JOIN LATERAL (SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap) AS ends) e
            WHERE e.ends <= v_own_end
              AND (v_fourth_end IS NULL OR e.ends >= v_fourth_end);
        ELSE
            v_read := v_statements;
            SELECT MIN(golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap))
              INTO v_first_end
            FROM unnest(v_statements) AS s(id);
        END IF;

        SELECT array_agg(DISTINCT b.changes_on ORDER BY b.changes_on)
          INTO v_dates
        FROM (
            SELECT p_window_start AS changes_on
            UNION ALL
            -- Before the first statement there is nothing to test.
            SELECT q.ends
            FROM generate_series(date_trunc('quarter', p_window_start::TIMESTAMP), v_cap::TIMESTAMP, INTERVAL '3 months') AS gs
            CROSS JOIN LATERAL (SELECT (date_trunc('quarter', gs) + INTERVAL '3 months' - INTERVAL '1 day')::DATE AS ends) q
            WHERE q.ends >= v_first_end
            UNION ALL
            SELECT golden_master.golden_date(s.id, 'STATEMENT_END'::VARCHAR, v_cap)
            FROM unnest(v_statements) AS s(id)
            WHERE v_def.domain_code <> 'STATEMENT_PERIOD'
            UNION ALL
            SELECT d.changes_on
            FROM golden_master.entity_attribute_values eav
            JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.domain_code = 'STATEMENT_PERIOD'
            CROSS JOIN LATERAL (VALUES (eav.valid_from), (eav.valid_to + 1)) AS d(changes_on)
            WHERE eav.entity_id = ANY (v_read)
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
              AND eav.system_to = golden_master.open_system_to()
              AND NOT EXISTS (
                  SELECT 1 FROM metadata_register.calc_definitions own
                  WHERE own.attribute_id = ar.id AND own.calc_kind = 'DEFINITION'
              )
        ) b
        WHERE b.changes_on >= p_window_start
          AND b.changes_on <= v_cap
          -- A statement is read no earlier than its own end, so earlier dates give one answer.
          AND (b.changes_on = p_window_start OR v_own_end IS NULL OR b.changes_on > v_own_end);

        v_since := GREATEST(v_dates[cardinality(v_dates)], v_own_end);
        v_linked_then := golden_master.related_ids(p_entity_id, 'DOWN', v_path, v_since);
        IF v_cap > v_dates[cardinality(v_dates)]
           AND NOT (v_statements @> v_linked_then AND v_statements <@ v_linked_then) THEN
            v_dates := v_dates || v_cap;
        END IF;

        RETURN QUERY
        SELECT d.changes_on,
               COALESCE(
                   (LEAD(d.changes_on) OVER (ORDER BY d.changes_on) - 1),
                   CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
               )
        FROM unnest(v_dates) AS d(changes_on);
        RETURN;
    END IF;

    IF v_grain = 'ON_INPUT_CHANGE' THEN
        RETURN QUERY
        WITH boundaries AS (
            SELECT p_window_start AS boundary
            UNION
            SELECT eav.valid_from
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN golden_master.entity_attribute_values eav
              ON eav.attribute_id = ar.id
             AND eav.source_id = eav.golden_source_id
             AND eav.system_to = golden_master.open_system_to()
            WHERE ci.calc_definition_id = p_calc_id
              AND ci.traversal = 'SELF'
              AND eav.entity_id = p_entity_id
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
            UNION
            SELECT eav.valid_from
            FROM metadata_register.calc_inputs ci
            JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
            JOIN LATERAL unnest(golden_master.related_ids(p_entity_id, ci.traversal, ci.relationship_codes, v_cap)) AS related(entity_id) ON TRUE
            JOIN golden_master.entity_attribute_values eav
              ON eav.entity_id = related.entity_id
                AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
             AND eav.attribute_id = ar.id
             AND eav.source_id = eav.golden_source_id
             AND eav.system_to = golden_master.open_system_to()
            WHERE ci.calc_definition_id = p_calc_id
              AND ci.traversal <> 'SELF'
              AND eav.valid_from > p_window_start
              AND eav.valid_from <= v_cap
        ),
        ordered AS (
            SELECT DISTINCT boundary
            FROM boundaries
            WHERE boundary >= p_window_start AND boundary <= v_cap
            ORDER BY boundary
        )
        SELECT boundary,
               COALESCE(
                   (LEAD(boundary) OVER (ORDER BY boundary) - 1),
                   CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
               )
        FROM ordered;
        RETURN;
    END IF;

    v_step := CASE v_grain
        WHEN 'MONTH_END' THEN INTERVAL '1 month'
        WHEN 'YEAR_END' THEN INTERVAL '1 year'
        ELSE INTERVAL '3 months'
    END;
    v_grain_trunc := CASE v_grain
        WHEN 'MONTH_END' THEN 'month'
        WHEN 'YEAR_END' THEN 'year'
        ELSE 'quarter'
    END;
    v_anchor := date_trunc(v_grain_trunc, p_window_start::TIMESTAMP);

    RETURN QUERY
    WITH ends AS (
        SELECT (date_trunc(v_grain_trunc, gs) + v_step - INTERVAL '1 day')::DATE AS boundary
        FROM generate_series(
            v_anchor,
            date_trunc(v_grain_trunc, v_cap::TIMESTAMP),
            v_step
        ) AS gs
    )
    SELECT boundary,
           COALESCE(
               (LEAD(boundary) OVER (ORDER BY boundary) - 1),
               CASE WHEN p_window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE p_window_end END
           )
    FROM ends
    WHERE boundary >= p_window_start
      AND boundary <= v_cap;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.covenant_summary(p_covenant uuid, p_as_of date, p_history integer, p_quarter date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_entity entity_instances.master_entities%ROWTYPE;
    v_asked date := COALESCE(p_quarter, p_as_of);
    v_test date;
    v_own jsonb;
    v_house uuid;
    v_house_result jsonb;
    v_history jsonb := '[]'::jsonb;
    v_point jsonb;
    v_reported jsonb;
    v_stored numeric;
    v_recalculated numeric;
    v_deal RECORD;
    v_quarter date;
    v_k integer;
BEGIN
    SELECT * INTO v_entity FROM entity_instances.master_entities WHERE id = p_covenant AND domain_code = 'DEAL_COVENANT';
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_own := golden_master.covenant_evaluate(p_covenant, p_covenant, v_asked, 0, p_as_of);
    v_test := (v_own->>'definitionDate')::date;
    v_house := golden_master.covenant_house(p_covenant, p_as_of);
    IF v_house IS NOT NULL AND v_house <> p_covenant THEN
        v_house_result := golden_master.covenant_evaluate(v_house, p_covenant, v_asked, 0, p_as_of);
    END IF;

    SELECT eav.golden_value_numeric INTO v_stored
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'COVENANT_CURRENT'
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id AND sr.source_code = 'DERIVED'
    WHERE eav.entity_id = p_covenant
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_covenant))
      AND eav.valid_from <= p_as_of
      AND eav.valid_to >= p_as_of
      AND eav.system_to = golden_master.open_system_to()
    ORDER BY eav.valid_from DESC
    LIMIT 1;

    -- Recalculate stores from 2024 up to today, and the last stored period runs on.
    IF p_as_of < DATE '2024-01-01' THEN
        v_recalculated := v_stored;
    ELSIF p_quarter IS NULL AND p_as_of <= CURRENT_DATE THEN
        v_recalculated := (v_own->>'value')::numeric;
    ELSE
        v_recalculated := (golden_master.covenant_evaluate(p_covenant, p_covenant, LEAST(p_as_of, CURRENT_DATE), 0)->>'value')::numeric;
    END IF;

    SELECT d.id, d.entity_name INTO v_deal
    FROM unnest(golden_master.related_ids(p_covenant, 'DOWN', ARRAY['COVENANT_DEAL'], p_as_of)) AS r(id)
    JOIN entity_instances.master_entities d ON d.id = r.id
    LIMIT 1;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'sourceCode', sr.source_code,
               'sourceName', sr.source_name,
               'value', eav.golden_value_numeric,
               'validFrom', eav.valid_from
           ) ORDER BY sr.precedence_rank, sr.source_code), '[]'::jsonb)
      INTO v_reported
    FROM golden_master.entity_attribute_values eav
    JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id AND ar.attribute_code = 'COVENANT_CURRENT'
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_covenant
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_covenant))
      AND sr.source_code NOT IN ('DERIVED', 'CALCULATED')
      AND eav.valid_from <= v_asked
      AND eav.valid_to >= v_asked
      AND eav.system_to = golden_master.open_system_to();

    FOR v_k IN 0..GREATEST(COALESCE(p_history, 0), 0) - 1 LOOP
        v_quarter := (date_trunc('quarter', v_asked + 1) - make_interval(months => 3 * v_k) - INTERVAL '1 day')::date;
        v_point := golden_master.covenant_evaluate(p_covenant, p_covenant, v_quarter, 0, p_as_of);
        v_history := jsonb_build_array(jsonb_build_object(
            'testDate', v_quarter,
            'value', v_point->'value',
            'house', CASE WHEN v_house IS NOT NULL AND v_house <> p_covenant
                          THEN golden_master.covenant_evaluate(v_house, p_covenant, v_quarter, 0, p_as_of)->'value' END,
            'level', golden_master.covenant_number(p_covenant, 'COVENANT_LEVEL', (v_point->>'definitionDate')::date),
            'tested', COALESCE(golden_master.golden_date(p_covenant, 'COVENANT_FIRST_TEST'::varchar, v_quarter) <= v_quarter, TRUE)
        )) || v_history;
    END LOOP;

    RETURN v_own || jsonb_build_object(
        'covenantId', v_entity.id,
        'code', v_entity.entity_code,
        'name', v_entity.entity_name,
        'dealId', v_deal.id,
        'dealName', v_deal.entity_name,
        'metric', golden_master.covenant_text(p_covenant, 'COVENANT_METRIC', p_as_of),
        'direction', golden_master.covenant_text(p_covenant, 'COVENANT_DIRECTION', p_as_of),
        'unit', golden_master.covenant_text(p_covenant, 'COVENANT_UNIT', p_as_of),
        'level', golden_master.covenant_number(p_covenant, 'COVENANT_LEVEL', v_test),
        'firstTest', golden_master.golden_date(p_covenant, 'COVENANT_FIRST_TEST'::varchar, v_test),
        'isLibrary', lower(COALESCE(golden_master.covenant_text(p_covenant, 'COVENANT_IS_LIBRARY', p_as_of), 'false')) = 'true',
        'isHouse', lower(COALESCE(golden_master.covenant_text(p_covenant, 'COVENANT_IS_HOUSE', p_as_of), 'false')) = 'true',
        'stored', v_stored,
        'recalculated', v_recalculated,
        'houseId', v_house,
        'houseName', (SELECT entity_name FROM entity_instances.master_entities WHERE id = v_house),
        'house', v_house_result->'value',
        'reported', v_reported,
        'history', v_history
    );
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.describe_calc_component(p_root_domain text, p_entity_id uuid, p_attribute_code character varying, p_role text, p_traversal text, p_codes text[], p_as_of date, p_depth integer, p_detail text, p_knowledge timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_name TEXT;
    v_home TEXT;
    v_home_name TEXT;
    v_domain TEXT := p_root_domain;
    v_domain_name TEXT;
    v_code TEXT;
    v_parent TEXT;
    v_child TEXT;
    v_entity_code TEXT;
    v_entity_name TEXT;
    v_entity_domain TEXT;
    v_literal JSONB;
    v_value TEXT;
    v_names JSONB := '[]'::jsonb;
    v_calculated BOOLEAN;
BEGIN
    SELECT ar.attribute_name, ar.domain_code, dt.domain_name
      INTO v_name, v_home, v_home_name
    FROM metadata_register.attribute_register ar
    LEFT JOIN metadata_register.domain_types dt ON dt.domain_code = ar.domain_code
    WHERE ar.attribute_code = p_attribute_code;

    IF p_traversal <> 'SELF' AND COALESCE(cardinality(p_codes), 0) > 0 THEN
        FOREACH v_code IN ARRAY p_codes LOOP
            SELECT parent_domain_code, child_domain_code
              INTO v_parent, v_child
            FROM metadata_register.relationship_types
            WHERE relationship_code = v_code;
            IF p_traversal = 'DOWN' AND v_parent = v_domain THEN
                v_domain := v_child;
            ELSIF p_traversal = 'UP' AND v_child = v_domain THEN
                v_domain := v_parent;
            END IF;
        END LOOP;
    END IF;

    IF p_entity_id IS NOT NULL THEN
        SELECT entity_code, entity_name, domain_code
          INTO v_entity_code, v_entity_name, v_entity_domain
        FROM entity_instances.master_entities
        WHERE id = p_entity_id;
        IF v_entity_domain IS NOT NULL THEN
            v_domain := v_entity_domain;
        END IF;
        v_literal := golden_master.golden_literal(p_entity_id, p_attribute_code, p_as_of, p_depth, p_knowledge);
        IF v_literal IS NULL OR jsonb_typeof(v_literal) = 'null' THEN
            v_value := NULL;
        ELSE
            v_value := v_literal #>> '{}';
        END IF;
        IF v_value IS NULL THEN
            SELECT COALESCE(eav.golden_value_numeric::TEXT, eav.golden_value)
              INTO v_value
            FROM golden_master.entity_attribute_values eav
            JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
            WHERE eav.entity_id = p_entity_id
              AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
              AND ar.attribute_code = p_attribute_code
              AND eav.valid_from <= p_as_of
              AND eav.valid_to >= p_as_of
              AND golden_master.row_known(eav.system_from, eav.system_to, p_knowledge)
              AND COALESCE(eav.golden_value, '') <> ''
            ORDER BY
                CASE WHEN eav.source_id IS NOT DISTINCT FROM golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge) THEN 0 ELSE 1 END,
                eav.precedence_rank NULLS LAST
            LIMIT 1;
        END IF;
    END IF;

    SELECT domain_name INTO v_domain_name
    FROM metadata_register.domain_types
    WHERE domain_code = v_domain;

    SELECT COALESCE(jsonb_agg(COALESCE(rt.relationship_name, ord.code) ORDER BY ord.ordinality), '[]'::jsonb)
      INTO v_names
    FROM unnest(COALESCE(p_codes, '{}'::text[])) WITH ORDINALITY AS ord(code, ordinality)
    LEFT JOIN metadata_register.relationship_types rt ON rt.relationship_code = ord.code;

    SELECT EXISTS (
        SELECT 1
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register ar ON ar.id = cd.attribute_id
        WHERE ar.attribute_code = p_attribute_code
    ) INTO v_calculated;

    RETURN jsonb_build_object(
        'attributeCode', p_attribute_code,
        'attributeName', COALESCE(v_name, p_attribute_code),
        'role', p_role,
        'traversal', p_traversal,
        'relationshipCodes', to_jsonb(COALESCE(p_codes, '{}'::text[])),
        'relationshipNames', v_names,
        'domainCode', v_domain,
        'domainName', COALESCE(v_domain_name, v_domain),
        'homeDomainCode', v_home,
        'homeDomainName', v_home_name,
        'entityId', p_entity_id,
        'entityCode', v_entity_code,
        'entityName', v_entity_name,
        'value', v_value,
        'detail', p_detail,
        'calculated', COALESCE(v_calculated, FALSE)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.explain_golden_source(p_entity_id uuid, p_attribute_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_template_id UUID;
    v_decision RECORD;
    v_chain_version INTEGER;
    v_candidates JSONB;
BEGIN
    -- preference_decision reads every row of the record, so the caller must be able to read the record.
    IF NOT tenancy.is_backend_caller() THEN
        PERFORM tenancy.assert_entity_access(p_entity_id, 'READ');
    END IF;

    SELECT ar.id INTO v_attribute_id
    FROM metadata_register.attribute_register ar
    WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;

    SELECT d.winner, d.tier INTO v_decision
    FROM golden_master.preference_decision(p_entity_id, v_attribute_id, NULL, NULL, NULL, FALSE) AS d;

    SELECT me.template_id INTO v_template_id FROM entity_instances.master_entities me WHERE me.id = p_entity_id;
    IF v_decision.tier = 'TEMPLATE_SEQUENCE' AND v_template_id IS NOT NULL THEN
        SELECT taa.chain_version INTO v_chain_version
        FROM metadata_register.template_attribute_assignments taa
        WHERE taa.template_id = v_template_id AND taa.attribute_id = v_attribute_id;
    END IF;

    -- The current values that competed: the winner first, then by rank.
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'source', sr.source_code,
               'sourceId', sr.id,
               'value', eav.golden_value,
               'rank', eav.precedence_rank,
               'wins', sr.id = v_decision.winner
           ) ORDER BY (sr.id = v_decision.winner) DESC, eav.precedence_rank, sr.source_code), '[]'::jsonb)
      INTO v_candidates
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = v_attribute_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL;

    RETURN jsonb_build_object(
        'winningSourceId', v_decision.winner,
        'winningSource', (SELECT sr.source_code FROM entity_instances.source_registry sr WHERE sr.id = v_decision.winner),
        'tier', v_decision.tier,
        'chainVersion', COALESCE(v_chain_version, 0),
        'candidates', v_candidates
    );
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.expression_only_batch_slices(p_job_ids uuid[])
 RETURNS TABLE(entity_id uuid, valid_from date, valid_to date, value numeric)
 LANGUAGE sql
 STABLE
AS $function$
    WITH jobs AS (
        SELECT i.id, i.entity_id, i.window_start, i.window_end, i.calc_attribute_id,
               LEAST(i.window_end, CURRENT_DATE) AS cap
        FROM golden_master.calc_invalidations i
        WHERE i.id = ANY (p_job_ids)
          AND i.window_start <= LEAST(i.window_end, CURRENT_DATE)
    ),
    definition AS (
        SELECT DISTINCT cd.id AS calc_id, cd.expression
        FROM jobs j
        JOIN metadata_register.calc_definitions cd ON cd.attribute_id = j.calc_attribute_id
    ),
    operands AS (
        SELECT ci.attribute_code, ci.traversal, ci.relationship_codes, ar.id AS attribute_id
        FROM definition d
        JOIN metadata_register.calc_inputs ci ON ci.calc_definition_id = d.calc_id AND ci.input_role = 'OPERAND'
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
    ),
    self_bounds AS (
        SELECT j.entity_id, eav.valid_from AS boundary
        FROM jobs j
        JOIN operands o ON o.traversal = 'SELF'
        JOIN golden_master.entity_attribute_values eav
          ON eav.entity_id = j.entity_id
            AND eav.client_id = entity_instances.record_client_id(j.entity_id)
         AND eav.attribute_id = o.attribute_id
         AND eav.source_id = eav.golden_source_id
         AND eav.system_to = golden_master.open_system_to()
         AND eav.valid_from > j.window_start
         AND eav.valid_from <= j.cap
    ),
    related_bounds AS (
        SELECT j.entity_id, eav.valid_from AS boundary
        FROM jobs j
        JOIN operands o ON o.traversal <> 'SELF'
        JOIN entity_instances.entity_relationships er
          ON er.relationship_code = o.relationship_codes[1]
         AND er.system_to = golden_master.open_system_to()
         AND er.valid_to >= j.window_start
         AND er.valid_from <= j.cap
         AND (
              (o.traversal = 'UP' AND er.child_entity_id = j.entity_id)
           OR (o.traversal = 'DOWN' AND er.parent_entity_id = j.entity_id)
         )
        JOIN golden_master.entity_attribute_values eav
          ON eav.entity_id = CASE WHEN o.traversal = 'UP' THEN er.parent_entity_id ELSE er.child_entity_id END
            AND eav.client_id = entity_instances.record_client_id(j.entity_id)
         AND eav.attribute_id = o.attribute_id
         AND eav.source_id = eav.golden_source_id
         AND eav.system_to = golden_master.open_system_to()
         AND eav.valid_from > j.window_start
         AND eav.valid_from <= j.cap
    ),
    bounds AS (
        SELECT entity_id, window_start AS boundary, window_end FROM jobs
        UNION
        SELECT b.entity_id, b.boundary, j.window_end
        FROM self_bounds b
        JOIN jobs j ON j.entity_id = b.entity_id
        UNION
        SELECT b.entity_id, b.boundary, j.window_end
        FROM related_bounds b
        JOIN jobs j ON j.entity_id = b.entity_id
    ),
    ordered AS (
        SELECT DISTINCT entity_id, boundary, window_end
        FROM bounds
        WHERE boundary <= LEAST(window_end, CURRENT_DATE)
    ),
    slices AS (
        SELECT entity_id, boundary AS valid_from, window_end,
               COALESCE(
                   (LEAD(boundary) OVER (PARTITION BY entity_id ORDER BY boundary) - 1),
                   CASE WHEN window_end >= DATE '9999-12-31' THEN DATE '9999-12-31' ELSE window_end END
               ) AS valid_to
        FROM ordered
    ),
    valued AS (
        SELECT s.entity_id, s.valid_from, s.valid_to, o.attribute_code,
               (
                   SELECT COALESCE(
                       eav.golden_value_numeric,
                       CASE
                           WHEN eav.golden_value ~ '^-?[0-9]+(\.[0-9]+)?$' THEN eav.golden_value::NUMERIC
                           ELSE NULL
                       END
                   )
                   FROM golden_master.entity_attribute_values eav
                   WHERE eav.entity_id = input.input_entity_id
                     AND eav.client_id = entity_instances.record_client_id(input.input_entity_id)
                     AND eav.attribute_id = o.attribute_id
                     AND eav.source_id = eav.golden_source_id
                     AND eav.valid_from <= s.valid_from
                     AND eav.valid_to >= s.valid_from
                     AND eav.system_to = golden_master.open_system_to()
                   LIMIT 1
               ) AS input_value
        FROM slices s
        JOIN operands o ON TRUE
        LEFT JOIN LATERAL (
            SELECT CASE
                WHEN o.traversal = 'SELF' THEN s.entity_id
                ELSE (
                    SELECT CASE WHEN o.traversal = 'UP' THEN er.parent_entity_id ELSE er.child_entity_id END
                    FROM entity_instances.entity_relationships er
                    WHERE er.relationship_code = o.relationship_codes[1]
                      AND er.system_to = golden_master.open_system_to()
                      AND er.valid_from <= s.valid_from
                      AND er.valid_to >= s.valid_from
                      AND (
                           (o.traversal = 'UP' AND er.child_entity_id = s.entity_id)
                        OR (o.traversal = 'DOWN' AND er.parent_entity_id = s.entity_id)
                      )
                    ORDER BY er.is_primary DESC, er.valid_from DESC
                    LIMIT 1
                )
            END AS input_entity_id
        ) input ON TRUE
    )
    SELECT v.entity_id, v.valid_from, v.valid_to,
           metadata_register.eval_numeric_expr(
               (SELECT expression FROM definition),
               COALESCE(jsonb_object_agg(v.attribute_code, to_jsonb(v.input_value)) FILTER (WHERE v.input_value IS NOT NULL), '{}'::jsonb)
           )
    FROM valued v
    GROUP BY v.entity_id, v.valid_from, v.valid_to;
$function$;

CREATE OR REPLACE FUNCTION golden_master.persisted_attribute_values(p_entity_ids uuid[], p_attribute_ids uuid[], p_as_of date, p_knowledge timestamp with time zone)
 RETURNS TABLE(entity_id uuid, attribute_id uuid, source_id uuid, precedence_rank integer, golden_value text, golden_value_numeric numeric, golden_value_date date, golden_value_timestamp timestamp with time zone, valid_from date, valid_to date)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
         eav.entity_id,
         eav.attribute_id,
         eav.source_id,
         eav.precedence_rank,
         eav.golden_value,
         eav.golden_value_numeric,
         eav.golden_value_date,
         eav.golden_value_timestamp,
         eav.valid_from,
         eav.valid_to
  FROM golden_master.entity_attribute_values eav
  WHERE eav.entity_id = ANY(p_entity_ids)
    AND eav.client_id >= (SELECT c FROM entity_instances.record_client_id(p_entity_ids) c ORDER BY c LIMIT 1) AND eav.client_id <= (SELECT c FROM entity_instances.record_client_id(p_entity_ids) c ORDER BY c DESC LIMIT 1)
    AND eav.attribute_id = ANY(p_attribute_ids)
    AND eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge)
    AND eav.valid_from <= p_as_of
    AND eav.valid_to >= p_as_of
    AND eav.system_from <= p_knowledge
    AND eav.system_to >= p_knowledge
    AND eav.golden_value IS NOT NULL
    AND eav.golden_value <> ''
  ORDER BY eav.entity_id, eav.attribute_id, eav.valid_from DESC, eav.system_from DESC;
$function$;

CREATE OR REPLACE FUNCTION golden_master.preference_decision(p_entity_id uuid, p_attribute_id uuid, p_exclude_id uuid, p_extra_source_id uuid, p_extra_value text, p_extra_open boolean, OUT winner uuid, OUT tier text)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
DECLARE
  v_template_id uuid;
  v_template_chain jsonb;
  v_column_chain jsonb;
  v_metadata jsonb;
  v_attribute_chain jsonb;
  v_chain text[];
  v_calculated boolean;
BEGIN
  SELECT eav.source_id INTO winner
  FROM golden_master.entity_attribute_values eav
  JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
  WHERE eav.entity_id = p_entity_id
    AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
    AND eav.attribute_id = p_attribute_id
    AND eav.id IS DISTINCT FROM p_exclude_id
    AND eav.valid_to = DATE '9999-12-31'
    AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
    AND sr.source_code = 'MANUAL'
    AND eav.golden_value IS NOT NULL
    AND btrim(eav.golden_value) <> '';

  IF winner IS NULL AND p_extra_open AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '' THEN
    SELECT sr.id INTO winner
    FROM entity_instances.source_registry sr
    WHERE sr.id = p_extra_source_id
      AND sr.source_code = 'MANUAL';
  END IF;

  IF winner IS NOT NULL THEN
    tier := 'MANUAL_OVERRIDE';
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM metadata_register.calc_definitions cd
    WHERE cd.attribute_id = p_attribute_id
  ) INTO v_calculated;

  IF v_calculated THEN
    winner := NULL;
    SELECT eav.source_id INTO winner
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = p_attribute_id
      AND eav.id IS DISTINCT FROM p_exclude_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND sr.source_code = 'DERIVED'
      AND eav.golden_value IS NOT NULL
      AND btrim(eav.golden_value) <> '';

    IF winner IS NULL AND p_extra_open AND p_extra_value IS NOT NULL AND btrim(p_extra_value) <> '' THEN
      SELECT sr.id INTO winner
      FROM entity_instances.source_registry sr
      WHERE sr.id = p_extra_source_id
        AND sr.source_code = 'DERIVED';
    END IF;

    IF winner IS NOT NULL THEN
      tier := 'CALCULATED';
      RETURN;
    END IF;
  END IF;

  SELECT me.template_id INTO v_template_id
  FROM entity_instances.master_entities me
  WHERE me.id = p_entity_id;

  IF v_template_id IS NOT NULL THEN
    SELECT taa.default_precedence_chain INTO v_template_chain
    FROM metadata_register.template_attribute_assignments taa
    WHERE taa.template_id = v_template_id
      AND taa.attribute_id = p_attribute_id;
  END IF;

  v_chain := golden_master.source_codes(v_template_chain);
  IF COALESCE(array_length(v_chain, 1), 0) > 0 THEN
    tier := 'TEMPLATE_SEQUENCE';
  ELSE
    SELECT ar.default_precedence_chain, ar.metadata
      INTO v_column_chain, v_metadata
    FROM metadata_register.attribute_register ar
    WHERE ar.id = p_attribute_id;

    v_attribute_chain := CASE
      WHEN jsonb_typeof(v_column_chain) = 'array' AND jsonb_array_length(v_column_chain) > 0 THEN v_column_chain
      WHEN jsonb_typeof(v_metadata -> 'defaultPrecedenceChain') = 'array' THEN v_metadata -> 'defaultPrecedenceChain'
      ELSE '[]'::jsonb
    END;
    v_chain := golden_master.source_codes(v_attribute_chain);
    IF COALESCE(array_length(v_chain, 1), 0) > 0 THEN
      tier := 'ATTRIBUTE_SEQUENCE';
    ELSE
      SELECT COALESCE(array_agg(sr.source_code ORDER BY sr.precedence_rank, sr.source_code), ARRAY[]::text[])
        INTO v_chain
      FROM entity_instances.source_registry sr
      WHERE sr.is_active = true
        AND sr.source_code <> 'MANUAL';
      tier := 'DATA_SOURCE_SEQUENCE';
    END IF;
  END IF;

  SELECT picked.source_id INTO winner
  FROM (
    SELECT eav.source_id,
      COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999)) AS sort_key
    FROM golden_master.entity_attribute_values eav
    JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = p_attribute_id
      AND eav.id IS DISTINCT FROM p_exclude_id
      AND eav.valid_to = DATE '9999-12-31'
      AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
      AND eav.golden_value IS NOT NULL
      AND btrim(eav.golden_value) <> ''
    UNION ALL
    SELECT sr.id,
      COALESCE(array_position(v_chain, sr.source_code::text), 1000000 + COALESCE(sr.precedence_rank, 9999))
    FROM entity_instances.source_registry sr
    WHERE p_extra_open
      AND sr.id = p_extra_source_id
      AND p_extra_value IS NOT NULL
      AND btrim(p_extra_value) <> ''
  ) picked
  ORDER BY picked.sort_key, picked.source_id
  LIMIT 1;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.refresh_statement_covenants(p_statement uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_calc RECORD;
    v_end date;
    v_periods jsonb;
    v_slices jsonb;
    v_written integer := 0;
BEGIN
    v_end := golden_master.golden_date(p_statement, 'STATEMENT_END'::varchar, CURRENT_DATE);

    -- Every covenant attribute of a statement changes on the same dates and
    -- reads the same covenants on each.
    SELECT jsonb_agg(to_jsonb(d) || jsonb_build_object(
               'covenants', golden_master.statement_covenant(p_statement, GREATEST(d.as_of, v_end))
           ) ORDER BY d.as_of)
      INTO v_periods
    FROM golden_master.calc_output_dates((
        SELECT cd.id
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register a ON a.id = cd.attribute_id
        WHERE a.attribute_code LIKE 'STATEMENT_COV_%'
        ORDER BY a.attribute_code
        LIMIT 1
    ), p_statement, DATE '2020-01-01', DATE '9999-12-31') AS d;

    FOR v_calc IN
        SELECT cd.id, cd.attribute_id
        FROM metadata_register.calc_definitions cd
        JOIN metadata_register.attribute_register a ON a.id = cd.attribute_id
        WHERE a.attribute_code LIKE 'STATEMENT_COV_%'
    LOOP
        SELECT jsonb_agg(jsonb_build_object(
                   'valid_from', d.as_of,
                   'valid_to', d.valid_to,
                   'value', golden_master.statement_covenant_value(v_calc.attribute_id, p_statement, 0, d.as_of, d.covenants)
               ) ORDER BY d.as_of)
          INTO v_slices
        FROM jsonb_to_recordset(v_periods) AS d(as_of date, valid_to date, covenants jsonb);

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_slices) s WHERE jsonb_typeof(s->'value') = 'number')
           OR EXISTS (
            SELECT 1 FROM golden_master.entity_attribute_values eav
            WHERE eav.entity_id = p_statement AND eav.client_id = (SELECT entity_instances.record_client_id(p_statement)) AND eav.attribute_id = v_calc.attribute_id
              AND eav.system_to = golden_master.open_system_to()
        ) THEN
            PERFORM golden_master.write_derived_slices(p_statement, v_calc.attribute_id, v_slices);
            v_written := v_written + 1;
        END IF;
        UPDATE golden_master.calc_invalidations
        SET status = 'DONE', finished_at = clock_timestamp()
        WHERE entity_id = p_statement
          AND calc_attribute_id = v_calc.attribute_id
          AND status = 'PENDING';
    END LOOP;
    RETURN v_written;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.reresolve_golden_sources(p_entity_ids uuid[], p_attribute_code text)
 RETURNS TABLE(entity_id uuid, golden_value_id uuid, winning_source text, golden_value text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'golden_master', 'entity_instances', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_attribute_id UUID;
    v_entity UUID;
    v_backend BOOLEAN := tenancy.is_backend_caller();
BEGIN
    SELECT ar.id INTO v_attribute_id FROM metadata_register.attribute_register ar WHERE ar.attribute_code = p_attribute_code;
    IF v_attribute_id IS NULL THEN
        RAISE EXCEPTION 'Attribute not found: %', p_attribute_code USING ERRCODE = 'P0002';
    END IF;
    IF cardinality(p_entity_ids) > 1000 THEN
        RAISE EXCEPTION 'Re-resolve at most 1000 records a call' USING ERRCODE = '22023';
    END IF;

    FOR v_entity IN SELECT DISTINCT e FROM unnest(COALESCE(p_entity_ids, '{}'::UUID[])) AS e LOOP
        IF NOT v_backend AND NOT COALESCE(tenancy.has_entity_access(v_entity, 'WRITE'), FALSE) THEN
            CONTINUE;
        END IF;
        PERFORM golden_master.resolve_current_preference(v_entity, v_attribute_id);
        RETURN QUERY
        SELECT v_entity, eav.id, sr.source_code::TEXT, eav.golden_value::TEXT
        FROM golden_master.entity_attribute_values eav
        LEFT JOIN entity_instances.source_registry sr ON sr.id = eav.source_id
        WHERE eav.entity_id = v_entity
          AND eav.client_id = (SELECT entity_instances.record_client_id(v_entity))
          AND eav.attribute_id = v_attribute_id
          AND eav.valid_to = DATE '9999-12-31'
          AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
          AND eav.source_id = eav.golden_source_id
        ORDER BY eav.valid_from DESC
        LIMIT 1;
    END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.series_batch_slices(p_job_ids uuid[])
 RETURNS TABLE(entity_id uuid, valid_from date, valid_to date, value numeric)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
DECLARE
    v_grain TEXT; v_traversal TEXT; v_codes TEXT[];
    v_amount VARCHAR(100); v_flow VARCHAR(100); v_terminal VARCHAR(100);
BEGIN
    SELECT cd.output_grain, amt.traversal, amt.relationship_codes, amt.attribute_code, flow.attribute_code, term.attribute_code
      INTO v_grain, v_traversal, v_codes, v_amount, v_flow, v_terminal
    FROM golden_master.calc_invalidations i
    JOIN metadata_register.calc_definitions cd ON cd.attribute_id = i.calc_attribute_id
    JOIN metadata_register.calc_inputs amt ON amt.calc_definition_id = cd.id AND amt.input_role = 'AMOUNT'
    JOIN metadata_register.calc_inputs flow ON flow.calc_definition_id = cd.id AND flow.input_role = 'FLOW_DATE'
    JOIN metadata_register.calc_inputs term ON term.calc_definition_id = cd.id AND term.input_role = 'TERMINAL'
    WHERE i.id = ANY (p_job_ids) LIMIT 1;

    RETURN QUERY
    WITH RECURSIVE dates AS (
        SELECT * FROM golden_master.period_batch_dates(p_job_ids, v_grain)
    ),
    codes AS (
        SELECT hop.code, hop.ordinal::INTEGER AS ord
        FROM unnest(COALESCE(v_codes, ARRAY[]::TEXT[])) WITH ORDINALITY AS hop(code, ordinal)
    ),
    walk AS (
        SELECT d.entity_id AS root_id, d.valid_from AS as_of, d.valid_to, d.entity_id AS current_id, 0 AS depth
        FROM dates d
        UNION ALL
        SELECT w.root_id, w.as_of, w.valid_to,
               CASE WHEN v_traversal = 'DOWN' THEN er.child_entity_id ELSE er.parent_entity_id END,
               w.depth + 1
        FROM walk w
        JOIN codes c ON c.ord = w.depth + 1
        JOIN entity_instances.entity_relationships er
          ON er.relationship_code = c.code AND er.system_to = golden_master.open_system_to()
         AND er.valid_from <= w.as_of AND er.valid_to >= w.as_of
         AND ((v_traversal = 'DOWN' AND er.parent_entity_id = w.current_id) OR (v_traversal <> 'DOWN' AND er.child_entity_id = w.current_id))
        WHERE w.depth < 8
    ),
    members AS (
        SELECT root_id, as_of, valid_to, current_id FROM walk
        WHERE depth = CASE WHEN v_traversal = 'SELF' OR COALESCE(cardinality(v_codes), 0) = 0 THEN 0 ELSE COALESCE(cardinality(v_codes), 0) END
    ),
    flows AS (
        SELECT m.root_id, m.as_of, m.valid_to,
               (SELECT COALESCE(eav.golden_value_date, CASE WHEN eav.golden_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(eav.golden_value, 10)::DATE END)
                FROM golden_master.entity_attribute_values eav JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
                WHERE eav.entity_id = m.current_id AND eav.client_id = entity_instances.record_client_id(m.current_id) AND ar.attribute_code = v_flow AND eav.source_id = eav.golden_source_id
                  AND eav.valid_from <= m.as_of AND eav.valid_to >= m.as_of AND eav.system_to = golden_master.open_system_to() LIMIT 1) AS flow_date,
               (SELECT COALESCE(eav.golden_value_numeric, CASE WHEN eav.golden_value ~ '^-?[0-9]+([.][0-9]+)?$' THEN eav.golden_value::NUMERIC END)
                FROM golden_master.entity_attribute_values eav JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
                WHERE eav.entity_id = m.current_id AND eav.client_id = entity_instances.record_client_id(m.current_id) AND ar.attribute_code = v_amount AND eav.source_id = eav.golden_source_id
                  AND eav.valid_from <= m.as_of AND eav.valid_to >= m.as_of AND eav.system_to = golden_master.open_system_to() LIMIT 1) AS amount
        FROM members m
    ),
    kept AS (
        SELECT root_id, as_of, valid_to, flow_date, amount FROM flows
        WHERE amount IS NOT NULL AND flow_date IS NOT NULL AND flow_date <= as_of
        UNION ALL
        SELECT d.entity_id, d.valid_from, d.valid_to, d.valid_from,
               (SELECT COALESCE(eav.golden_value_numeric, CASE WHEN eav.golden_value ~ '^-?[0-9]+([.][0-9]+)?$' THEN eav.golden_value::NUMERIC END)
                FROM golden_master.entity_attribute_values eav JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
                WHERE eav.entity_id = d.entity_id AND eav.client_id = entity_instances.record_client_id(d.entity_id) AND ar.attribute_code = v_terminal AND eav.source_id = eav.golden_source_id
                  AND eav.valid_from <= d.valid_from AND eav.valid_to >= d.valid_from AND eav.system_to = golden_master.open_system_to() LIMIT 1)
        FROM dates d
    ),
    solved AS (
        SELECT k.root_id, k.as_of, k.valid_to,
               golden_master.xirr(array_agg(k.flow_date ORDER BY k.flow_date, k.amount), array_agg(k.amount ORDER BY k.flow_date, k.amount)) AS rate
        FROM kept k WHERE k.amount IS NOT NULL
        GROUP BY k.root_id, k.as_of, k.valid_to
    )
    SELECT d.entity_id, d.valid_from, d.valid_to, s.rate
    FROM dates d
    LEFT JOIN solved s ON s.root_id = d.entity_id AND s.as_of = d.valid_from;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.write_derived_slices(p_entity_id uuid, p_attribute_id uuid, p_slices jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'metadata_register', 'entity_instances', 'public', 'pg_temp'
AS $function$
DECLARE
    v_source UUID;
    v_rank INTEGER;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
    v_ts TIMESTAMPTZ := clock_timestamp();
    v_start DATE;
    v_end DATE;
    v_before JSONB;
    v_desired JSONB := '[]'::jsonb;
    v_old RECORD;
    v_slice JSONB;
    v_value NUMERIC;
    v_text TEXT;
BEGIN
    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = 'DERIVED';

    IF v_source IS NULL THEN
        RAISE EXCEPTION 'DERIVED source is not registered';
    END IF;

    SELECT MIN((slice->>'valid_from')::DATE), MAX((slice->>'valid_to')::DATE)
      INTO v_start, v_end
    FROM jsonb_array_elements(COALESCE(p_slices, '[]'::jsonb)) AS slice;

    IF v_start IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT COALESCE(jsonb_agg(
               CASE
                   WHEN eav.golden_value_numeric IS NULL AND eav.golden_value IS NOT NULL THEN
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'text', eav.golden_value)
                   ELSE
                       jsonb_build_object('valid_from', eav.valid_from, 'valid_to', eav.valid_to, 'value', eav.golden_value_numeric)
               END
               ORDER BY eav.valid_from, eav.valid_to
           ), '[]'::jsonb)
      INTO v_before
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = p_entity_id
      AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
      AND eav.attribute_id = p_attribute_id
      AND eav.source_id = v_source
      AND eav.system_to = v_open
      AND eav.valid_to >= v_start
      AND eav.valid_from <= v_end;

    FOR v_old IN
        SELECT valid_from, valid_to, golden_value, golden_value_numeric
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_old.valid_from, 'valid_to', v_start - 1, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            IF v_old.golden_value_numeric IS NULL AND v_old.golden_value IS NOT NULL THEN
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'text', v_old.golden_value
                ));
            ELSE
                v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                    'valid_from', v_end + 1, 'valid_to', v_old.valid_to, 'value', v_old.golden_value_numeric
                ));
            END IF;
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'text', v_slice->>'text'
            ));
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_desired := v_desired || jsonb_build_array(jsonb_build_object(
                'valid_from', (v_slice->>'valid_from')::DATE,
                'valid_to', (v_slice->>'valid_to')::DATE,
                'value', (v_slice->>'value')::NUMERIC
            ));
        END IF;
    END LOOP;

    SELECT COALESCE(jsonb_agg(item ORDER BY item->>'valid_from', item->>'valid_to'), '[]'::jsonb)
      INTO v_desired
    FROM jsonb_array_elements(v_desired) AS item;

    IF v_before = v_desired THEN
        RETURN FALSE;
    END IF;

    FOR v_old IN
        SELECT *
        FROM golden_master.entity_attribute_values
        WHERE entity_id = p_entity_id
          AND client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND attribute_id = p_attribute_id
          AND source_id = v_source
          AND system_to = v_open
          AND valid_to >= v_start
          AND valid_from <= v_end
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_ts
        WHERE id = v_old.id AND client_id = v_old.client_id;

        IF v_old.valid_from < v_start AND (v_start - 1) >= v_old.valid_from THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_old.valid_from, v_start - 1, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;

        IF v_old.valid_to > v_end AND (v_end + 1) <= v_old.valid_to THEN
            INSERT INTO golden_master.entity_attribute_values (
                entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
                valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
            ) VALUES (
                p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_old.golden_value, v_old.golden_value_numeric,
                v_end + 1, v_old.valid_to, v_ts, v_open, COALESCE(v_old.precedence_rank, v_rank), FALSE
            );
        END IF;
    END LOOP;

    FOR v_slice IN SELECT value FROM jsonb_array_elements(p_slices) LOOP
        IF jsonb_typeof(v_slice->'text') = 'string' THEN
            v_text := v_slice->>'text';
            v_value := NULL;
        ELSIF jsonb_typeof(v_slice->'value') = 'number' THEN
            v_value := (v_slice->>'value')::NUMERIC;
            v_text := v_value::TEXT;
        ELSE
            CONTINUE;
        END IF;
        INSERT INTO golden_master.entity_attribute_values (
            entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
            valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
        ) VALUES (
            p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, v_source, v_text, v_value,
            (v_slice->>'valid_from')::DATE, (v_slice->>'valid_to')::DATE,
            v_ts, v_open, v_rank, FALSE
        );
    END LOOP;

    -- A calculated value has one source. The preference trigger only marks open rows, so the
    -- closed periods written above are marked here. Without this, history reads back blank.
    PERFORM set_config('golden_master.resolving', '1', true);
    UPDATE golden_master.entity_attribute_values eav
    SET golden_source_id = v_source, resolved_at = now()
    WHERE eav.entity_id = p_entity_id AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id)) AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
      AND eav.system_to = v_open AND eav.golden_source_id IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM golden_master.entity_attribute_values other
          WHERE other.entity_id = p_entity_id AND other.client_id = (SELECT entity_instances.record_client_id(p_entity_id)) AND other.attribute_id = p_attribute_id
            AND other.system_to = v_open AND other.source_id <> v_source
      );
    PERFORM set_config('golden_master.resolving', '0', true);

    -- A covenant has the borrower's certificate beside the calculation. While the
    -- calculation is the current golden value, its past periods are golden too,
    -- unless another source claims the golden value for part of that period.
    IF EXISTS (
        SELECT 1 FROM metadata_register.calc_definitions cd
        WHERE cd.attribute_id = p_attribute_id AND cd.calc_kind = 'DEFINITION'
    ) THEN
        PERFORM set_config('golden_master.resolving', '1', true);
        UPDATE golden_master.entity_attribute_values eav
        SET golden_source_id = v_source, resolved_at = now()
        WHERE eav.entity_id = p_entity_id AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id)) AND eav.attribute_id = p_attribute_id AND eav.source_id = v_source
          AND eav.system_to = v_open AND eav.valid_to <> DATE '9999-12-31'
          AND eav.golden_source_id IS DISTINCT FROM v_source
          AND EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values latest
              WHERE latest.entity_id = p_entity_id AND latest.client_id = (SELECT entity_instances.record_client_id(p_entity_id)) AND latest.attribute_id = p_attribute_id
                AND latest.system_to = v_open AND latest.valid_to = DATE '9999-12-31'
                AND latest.golden_source_id = v_source
          )
          AND NOT EXISTS (
              SELECT 1 FROM golden_master.entity_attribute_values other
              WHERE other.entity_id = p_entity_id AND other.client_id = (SELECT entity_instances.record_client_id(p_entity_id)) AND other.attribute_id = p_attribute_id
                AND other.system_to = v_open AND other.source_id <> v_source
                AND other.golden_source_id = other.source_id
                AND other.valid_from <= eav.valid_to AND other.valid_to >= eav.valid_from
          );
        PERFORM set_config('golden_master.resolving', '0', true);
    END IF;

    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.write_value(p_entity_id uuid, p_attribute_id uuid, p_source_id uuid, p_valid_from date, p_value jsonb, p_valid_to date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'golden_master', 'pg_temp'
AS $function$
DECLARE
    v_open_ts CONSTANT TIMESTAMPTZ := '9999-12-31 23:59:59+00';
    v_open_d CONSTANT DATE := '9999-12-31';
    v_now TIMESTAMPTZ := now();
    v_new golden_master.entity_attribute_values;
    v_to DATE := p_valid_to;
    v_grain TEXT := NULLIF(p_value ->> 'period_grain', '');
    v_basis TEXT := NULLIF(p_value ->> 'statement_basis', '');
    v_rank INTEGER;
    v_row golden_master.entity_attribute_values;
    v_retired UUID[] := ARRAY[]::UUID[];
    v_id UUID;
BEGIN
    IF p_entity_id IS NULL OR p_attribute_id IS NULL OR p_source_id IS NULL THEN
        RAISE EXCEPTION 'A value needs a record, an attribute and a source' USING ERRCODE = '22023';
    END IF;
    IF p_valid_from IS NULL THEN
        RAISE EXCEPTION 'A value needs the date it takes effect' USING ERRCODE = '22023';
    END IF;

    -- One writer at a time per record, attribute and source, so two people
    -- saving at once cannot both leave a current row.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(p_entity_id::TEXT || '|' || p_attribute_id::TEXT || '|' || p_source_id::TEXT, 0)
    );

    IF v_to IS NULL THEN
        SELECT min(e.valid_from) - 1 INTO v_to
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from > p_valid_from;
        v_to := COALESCE(v_to, v_open_d);
    END IF;
    IF v_to < p_valid_from THEN
        RAISE EXCEPTION 'A value cannot end (%) before it starts (%)', v_to, p_valid_from USING ERRCODE = '22023';
    END IF;

    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.entity_id = p_entity_id
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.attribute_id = p_attribute_id
          AND e.source_id = p_source_id
          AND e.system_to = v_open_ts
          AND e.period_grain IS NOT DISTINCT FROM v_grain
          AND e.statement_basis IS NOT DISTINCT FROM v_basis
          AND e.valid_from <= v_to
          AND e.valid_to >= p_valid_from
        ORDER BY e.valid_from
        FOR UPDATE
    LOOP
        UPDATE golden_master.entity_attribute_values
        SET system_to = v_now
        WHERE id = v_row.id AND client_id = v_row.client_id;
        v_retired := v_retired || v_row.id;

        -- The part of the row before the new period stays current, received when the row was.
        IF v_row.valid_from < p_valid_from THEN
            v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
            v_row.valid_to := p_valid_from - 1;
            PERFORM golden_master.reassert_value(v_row);
        END IF;
    END LOOP;

    -- The part of a retired row after the new period stays current too. Read
    -- the rows again: the loop above changed v_row for the earlier part.
    FOR v_row IN
        SELECT *
        FROM golden_master.entity_attribute_values e
        WHERE e.id = ANY (v_retired)
          AND e.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
          AND e.valid_to > v_to
    LOOP
        v_row.last_received_at := golden_master.received_at(v_row.id, v_row.last_received_at);
        v_row.valid_from := v_to + 1;
        PERFORM golden_master.reassert_value(v_row);
    END LOOP;

    -- No value: the source has none for the period. Nothing new is written.
    IF p_value IS NULL THEN
        RETURN NULL;
    END IF;

    v_new := jsonb_populate_record(NULL::golden_master.entity_attribute_values, p_value);
    v_rank := v_new.precedence_rank;
    IF v_rank IS NULL THEN
        SELECT s.precedence_rank INTO v_rank FROM entity_instances.source_registry s WHERE s.id = p_source_id;
    END IF;

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, source_value_id,
        golden_value, golden_value_jsonb, golden_value_numeric, golden_value_date,
        golden_value_timestamp, golden_value_boolean,
        valid_from, valid_to,
        precedence_rank, confidence_score, is_manual_override, override_reason,
        metadata, period_grain, statement_basis, load_batch_id
    ) VALUES (
        p_entity_id, entity_instances.record_client_id(p_entity_id), p_attribute_id, p_source_id, v_new.source_value_id,
        v_new.golden_value, v_new.golden_value_jsonb, v_new.golden_value_numeric, v_new.golden_value_date,
        v_new.golden_value_timestamp, v_new.golden_value_boolean,
        p_valid_from, v_to,
        COALESCE(v_rank, 100), v_new.confidence_score, COALESCE(v_new.is_manual_override, FALSE), v_new.override_reason,
        COALESCE(v_new.metadata, '{}'::jsonb), v_grain, v_basis, v_new.load_batch_id
    )
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION golden_master.apply_expression_batch(p_job_ids uuid[])
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
DECLARE
    v_source UUID;
    v_rank INTEGER;
    v_open TIMESTAMPTZ := golden_master.open_system_to();
    v_ts TIMESTAMPTZ := clock_timestamp();
    v_changed INTEGER := 0;
BEGIN
    IF COALESCE(cardinality(p_job_ids), 0) = 0 THEN
        RETURN 0;
    END IF;

    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = 'DERIVED';
    IF v_source IS NULL THEN
        RAISE EXCEPTION 'DERIVED source is not registered';
    END IF;

    PERFORM set_config('golden_master.suppress_calc_enqueue', '1', true);

    CREATE TEMP TABLE IF NOT EXISTS calc_batch_write (
        entity_id UUID,
        attribute_id UUID,
        valid_from DATE,
        valid_to DATE,
        value NUMERIC
    ) ON COMMIT DROP;
    TRUNCATE calc_batch_write;

    INSERT INTO calc_batch_write (entity_id, attribute_id, valid_from, valid_to, value)
    WITH jobs AS (
        SELECT i.entity_id, i.calc_attribute_id, i.window_start, i.window_end
        FROM golden_master.calc_invalidations i
        WHERE i.id = ANY (p_job_ids)
          AND i.window_start <= LEAST(i.window_end, CURRENT_DATE)
    ),
    fresh AS (
        SELECT s.entity_id, j.calc_attribute_id, s.valid_from, s.valid_to, s.value
        FROM jobs j
        JOIN golden_master.expression_batch_slices(p_job_ids) s ON s.entity_id = j.entity_id
        WHERE s.value IS NOT NULL
    ),
    overlap AS (
        SELECT eav.entity_id, eav.attribute_id, eav.valid_from, eav.valid_to, eav.golden_value_numeric,
               j.window_start, j.window_end
        FROM jobs j
        JOIN golden_master.entity_attribute_values eav
          ON eav.entity_id = j.entity_id
            AND eav.client_id = entity_instances.record_client_id(j.entity_id)
         AND eav.attribute_id = j.calc_attribute_id
         AND eav.source_id = v_source
         AND eav.system_to = v_open
         AND eav.valid_to >= j.window_start
         AND eav.valid_from <= j.window_end
    ),
    desired AS (
        SELECT entity_id, attribute_id, valid_from, (window_start - 1) AS valid_to, golden_value_numeric AS value
        FROM overlap
        WHERE valid_from < window_start AND golden_value_numeric IS NOT NULL
        UNION ALL
        SELECT entity_id, attribute_id, (window_end + 1), valid_to, golden_value_numeric
        FROM overlap
        WHERE valid_to > window_end AND golden_value_numeric IS NOT NULL
        UNION ALL
        SELECT entity_id, calc_attribute_id, valid_from, valid_to, value FROM fresh
    ),
    current_rows AS (
        SELECT entity_id, attribute_id,
               jsonb_agg(jsonb_build_array(valid_from, valid_to, golden_value_numeric) ORDER BY valid_from, valid_to) AS signature
        FROM overlap
        GROUP BY entity_id, attribute_id
    ),
    desired_rows AS (
        SELECT entity_id, attribute_id,
               jsonb_agg(jsonb_build_array(valid_from, valid_to, value) ORDER BY valid_from, valid_to) AS signature
        FROM desired
        GROUP BY entity_id, attribute_id
    ),
    changed AS (
        SELECT COALESCE(d.entity_id, c.entity_id) AS entity_id,
               COALESCE(d.attribute_id, c.attribute_id) AS attribute_id
        FROM desired_rows d
        FULL JOIN current_rows c USING (entity_id, attribute_id)
        WHERE d.signature IS DISTINCT FROM c.signature
    )
    SELECT d.entity_id, d.attribute_id, d.valid_from, d.valid_to, d.value
    FROM desired d
    JOIN changed c ON c.entity_id = d.entity_id AND c.attribute_id = d.attribute_id;

    UPDATE golden_master.entity_attribute_values eav
    SET system_to = v_ts
    FROM golden_master.calc_invalidations i
    WHERE i.id = ANY (p_job_ids)
      AND i.window_start <= LEAST(i.window_end, CURRENT_DATE)
      AND eav.entity_id = i.entity_id
      AND eav.client_id = entity_instances.record_client_id(i.entity_id)
      AND eav.attribute_id = i.calc_attribute_id
      AND eav.source_id = v_source
      AND eav.system_to = v_open
      AND eav.valid_to >= i.window_start
      AND eav.valid_from <= i.window_end
      AND EXISTS (
          SELECT 1 FROM calc_batch_write w
          WHERE w.entity_id = eav.entity_id AND w.attribute_id = eav.attribute_id
      );

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
        valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override
    )
    SELECT w.entity_id, entity_instances.record_client_id(w.entity_id), w.attribute_id, v_source, w.value::TEXT, w.value,
           w.valid_from, w.valid_to, v_ts, v_open, v_rank, FALSE
    FROM calc_batch_write w;

    GET DIAGNOSTICS v_changed = ROW_COUNT;
    PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
    RETURN v_changed;
EXCEPTION
    WHEN OTHERS THEN
        PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
        RAISE;
END;
$function$;

CREATE OR REPLACE FUNCTION ops.workflow_trigger_value_changes(p_trigger ops.workflow_triggers)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'ops', 'golden_master', 'entity_instances', 'metadata_register', 'pg_temp'
AS $function$
    WITH attrs AS (
        SELECT ar.id, ar.attribute_code
        FROM metadata_register.attribute_register AS ar
        WHERE upper(ar.attribute_code) = ANY (ops.workflow_trigger_list(p_trigger.match -> 'attributeCodes'))
    ),
    scanned AS (
        SELECT v.id, v.created_at, v.entity_id, v.golden_value, a.attribute_code, m.entity_code, m.domain_code
        FROM golden_master.entity_attribute_values AS v
        JOIN attrs AS a ON a.id = v.attribute_id
        JOIN entity_instances.master_entities AS m ON m.id = v.entity_id
        WHERE m.client_id = p_trigger.client_id
          AND v.client_id = p_trigger.client_id
          AND v.system_to = golden_master.open_system_to()
          AND v.created_at IS NOT NULL
          AND (v.created_at, v.id) > (p_trigger.cursor_at, COALESCE(p_trigger.cursor_id, '00000000-0000-0000-0000-000000000000'::uuid))
          AND (cardinality(ops.workflow_trigger_list(p_trigger.match -> 'domainCodes')) = 0
               OR upper(m.domain_code) = ANY (ops.workflow_trigger_list(p_trigger.match -> 'domainCodes')))
        ORDER BY v.created_at, v.id
        LIMIT 2000
    ),
    numbered AS (SELECT s.*, row_number() OVER (ORDER BY s.created_at, s.id) AS rn FROM scanned AS s)
    SELECT jsonb_build_object(
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'entityId', n.entity_id, 'entityCode', n.entity_code, 'attributeCode', n.attribute_code,
                     'value', left(n.golden_value, 200)) ORDER BY n.rn)
                   FROM numbered AS n WHERE n.rn <= 50), '[]'::jsonb),
        'entityIds', COALESCE((SELECT to_jsonb((array_agg(DISTINCT n.entity_id))[1:500]) FROM numbered AS n), '[]'::jsonb),
        'count', (SELECT count(*) FROM scanned),
        'lastAt', (SELECT max(s.created_at) FROM scanned AS s),
        'lastId', (SELECT s.id FROM scanned AS s ORDER BY s.created_at DESC, s.id DESC LIMIT 1)
    );
$function$;

CREATE OR REPLACE FUNCTION public.confirm_attribute_receipt(p_entity_id uuid, p_attribute_code text)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_catalog'
AS $function$
DECLARE
  v_attribute_id uuid;
  v_id uuid;
  v_received timestamptz := clock_timestamp();
BEGIN
  IF p_entity_id IS NULL OR NULLIF(btrim(COALESCE(p_attribute_code, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Entity and attribute are required' USING ERRCODE = '22023';
  END IF;
  IF NOT tenancy.has_entity_access(p_entity_id, 'WRITE') THEN
    RAISE EXCEPTION 'You cannot update this entity' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_attribute_id FROM metadata_register.attribute_register WHERE attribute_code = btrim(p_attribute_code);
  IF v_attribute_id IS NULL THEN
    RAISE EXCEPTION 'Unknown attribute %', p_attribute_code USING ERRCODE = '22023';
  END IF;
  SELECT eav.id INTO v_id
  FROM golden_master.entity_attribute_values eav
  WHERE eav.entity_id = p_entity_id
    AND eav.client_id = (SELECT entity_instances.record_client_id(p_entity_id))
    AND eav.attribute_id = v_attribute_id
    AND eav.system_to = '9999-12-31 23:59:59'
    AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
  ORDER BY (eav.golden_source_id IS NOT NULL AND eav.source_id = eav.golden_source_id) DESC, eav.precedence_rank ASC, eav.valid_from DESC
  LIMIT 1;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'No current value to confirm' USING ERRCODE = '02000';
  END IF;
  INSERT INTO golden_master.value_receipts (value_id, received_at) VALUES (v_id, v_received)
  ON CONFLICT (value_id) DO UPDATE SET received_at = GREATEST(golden_master.value_receipts.received_at, EXCLUDED.received_at);
  RETURN v_received;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dq_availability_detail(p_attribute_code text, p_domain_code text DEFAULT NULL::text, p_from_date date DEFAULT NULL::date, p_to_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_to date := COALESCE(p_to_date, CURRENT_DATE);
  v_from date := COALESCE(p_from_date, COALESCE(p_to_date, CURRENT_DATE) - 1);
  v_swap date;
  v_result jsonb;
BEGIN
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  IF v_from > v_to THEN
    v_swap := v_from;
    v_from := v_to;
    v_to := v_swap;
  END IF;

  WITH readable AS MATERIALIZED (
    SELECT me.client_id, me.id, me.entity_code, me.entity_name, me.domain_code, me.template_id
    FROM entity_instances.master_entities me
    WHERE me.is_active IS TRUE
      AND me.client_id IN (
        SELECT cid
        FROM tenancy.current_client_ids() AS cid
        WHERE tenancy.has_permission(cid, 'entity.read')
      )
      AND CASE
        WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
          THEN tenancy.has_entity_access(me.id, 'READ')
        ELSE TRUE
      END
      AND (v_domain IS NULL OR me.domain_code = v_domain)
      AND (p_entity_id IS NULL OR me.id = p_entity_id)
  ),
  -- "My records": only the ones the caller is accountable for.
  scoped AS MATERIALIZED (
    SELECT r.*
    FROM readable r
    WHERE NOT COALESCE(p_mine, FALSE)
       OR r.id IN (
         SELECT unnest(data_quality.my_records(array_agg(x.id), array_agg(x.domain_code::text), array_agg(x.client_id)))
         FROM readable x
       )
  ),
  required_attr AS MATERIALIZED (
    SELECT s.id AS entity_id, s.entity_code, s.entity_name, s.domain_code, ar.id AS attribute_id
    FROM scoped s
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = s.template_id
     AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar
      ON ar.id = taa.attribute_id
     AND ar.attribute_code = p_attribute_code
    WHERE s.template_id IS NOT NULL
    UNION
    SELECT s.id, s.entity_code, s.entity_name, s.domain_code, ar.id
    FROM scoped s
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = s.domain_code
     AND ar.is_required IS TRUE
     AND ar.attribute_code = p_attribute_code
    WHERE s.template_id IS NULL
  ),
  resolved AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id, snapshot.as_of)
      eav.entity_id,
      eav.attribute_id,
      snapshot.as_of,
      NULLIF(btrim(eav.golden_value), '') AS golden_value
    FROM required_attr r
    JOIN golden_master.entity_attribute_values eav
      ON eav.entity_id = r.entity_id
        AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
     AND eav.attribute_id = r.attribute_id
    JOIN (
      VALUES (v_from), (v_to)
    ) AS snapshot(as_of) ON TRUE
    WHERE (
      (p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59')
      OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)
    )
      AND eav.valid_from <= snapshot.as_of
      AND eav.valid_to >= snapshot.as_of
    ORDER BY eav.entity_id, eav.attribute_id, snapshot.as_of, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  required_values AS (
    SELECT DISTINCT
           r.entity_id,
           r.entity_code,
           r.entity_name,
           r.domain_code,
           rv.golden_value,
           fr.golden_value AS previous_value
    FROM required_attr r
    LEFT JOIN resolved rv
      ON rv.entity_id = r.entity_id
     AND rv.attribute_id = r.attribute_id
     AND rv.as_of = v_to
     AND rv.golden_value IS NOT NULL
    LEFT JOIN resolved fr
      ON fr.entity_id = r.entity_id
     AND fr.attribute_id = r.attribute_id
     AND fr.as_of = v_from
     AND fr.golden_value IS NOT NULL
  )
  SELECT jsonb_build_object(
    'missingEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE golden_value IS NULL), '[]'::jsonb),
    'resolvedEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code,
        'previousValue', NULL,
        'currentValue', golden_value
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE previous_value IS NULL AND golden_value IS NOT NULL), '[]'::jsonb),
    'introducedEntities', COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', entity_id,
        'entityCode', entity_code,
        'entityName', entity_name,
        'domainCode', domain_code,
        'previousValue', previous_value,
        'currentValue', NULL
      )
      ORDER BY entity_name, entity_code
    ) FILTER (WHERE previous_value IS NOT NULL AND golden_value IS NULL), '[]'::jsonb)
  )
  INTO v_result
  FROM required_values;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.dq_rule_preview(p_domain_code text, p_expression text, p_attribute_code text DEFAULT NULL::text, p_columns text[] DEFAULT NULL::text[], p_as_of date DEFAULT NULL::date, p_outcome text DEFAULT 'FAIL'::text, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_as_of date := COALESCE(p_as_of, CURRENT_DATE);
  v_outcome text := upper(COALESCE(NULLIF(btrim(p_outcome), ''), 'FAIL'));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 200);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_attr text := lower(regexp_replace(COALESCE(p_attribute_code, ''), '[^A-Za-z0-9_]', '', 'g'));
  v_passes_blank boolean := false;
  v_columns text[];
  v_compiled text;
  v_sql text;
  v_result jsonb;
BEGIN
  IF v_outcome NOT IN ('FAIL', 'PASS', 'ALL') THEN
    RAISE EXCEPTION 'Outcome must be FAIL, PASS or ALL';
  END IF;
  IF NULLIF(btrim(COALESCE(p_expression, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Rule expression is empty';
  END IF;

  v_compiled := data_quality.compile_rule_expression(p_expression);

  -- A rule written "ATTRIBUTE IS NULL OR ..." passes when the attribute has no value at all.
  IF v_attr <> '' THEN
    v_passes_blank := data_quality.rule_passes_when_blank(p_expression, v_attr);
  END IF;

  SELECT COALESCE(array_agg(DISTINCT lower(c)), ARRAY[]::text[])
  INTO v_columns
  FROM unnest(COALESCE(p_columns, ARRAY[]::text[])) AS c;

  v_sql := format($q$
    WITH scoped AS MATERIALIZED (
      SELECT me.id, me.entity_code, me.entity_name
      FROM entity_instances.master_entities me
      WHERE me.is_active IS TRUE
        AND me.client_id IN (
          SELECT cid
          FROM tenancy.current_client_ids() AS cid
          WHERE tenancy.has_permission(cid, 'entity.read')
        )
        AND CASE
          WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
            THEN tenancy.has_entity_access(me.id, 'READ')
          ELSE TRUE
        END
        AND ($1 IS NULL OR me.domain_code = $1)
    ),
    resolved AS MATERIALIZED (
      SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
        eav.entity_id,
        eav.attribute_id,
        NULLIF(btrim(eav.golden_value), '') AS golden_value
      FROM golden_master.entity_attribute_values eav
      JOIN scoped s ON s.id = eav.entity_id AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
      WHERE eav.system_to = '9999-12-31 23:59:59'
        AND eav.valid_from <= $2
        AND eav.valid_to >= $2
      ORDER BY eav.entity_id, eav.attribute_id, eav.precedence_rank ASC, eav.valid_from DESC
    ),
    value_map AS MATERIALIZED (
      SELECT rv.entity_id,
             jsonb_object_agg(lower(ar.attribute_code), rv.golden_value) AS vals
      FROM resolved rv
      JOIN metadata_register.attribute_register ar ON ar.id = rv.attribute_id
      WHERE rv.golden_value IS NOT NULL
      GROUP BY rv.entity_id
    ),
    checked AS (
      SELECT s.id, s.entity_code, s.entity_name,
             COALESCE(vm.vals, '{}'::jsonb) AS vals,
             $2::date AS as_of
      FROM scoped s
      LEFT JOIN value_map vm ON vm.entity_id = s.id
    ),
    evaluated AS MATERIALIZED (
      SELECT c.id, c.entity_code, c.entity_name, c.vals,
             CASE
               WHEN $3::boolean AND NOT jsonb_exists(c.vals, $4)
                 THEN jsonb_build_object('passed', true, 'evaluated', true, 'message', NULL, 'actualValue', NULL)
               ELSE (%s)
             END AS result
      FROM checked c
    ),
    outcome AS (
      SELECT e.*, COALESCE((e.result ->> 'passed')::boolean, false) AS passed
      FROM evaluated e
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*) FROM outcome),
      'passed', (SELECT count(*) FROM outcome WHERE passed),
      'failed', (SELECT count(*) FROM outcome WHERE NOT passed),
      'rows', COALESCE((
        SELECT jsonb_agg(r.row ORDER BY r.entity_code, r.id)
        FROM (
          SELECT o.id, o.entity_code,
                 jsonb_build_object(
                   'entityId', o.id,
                   'entityCode', o.entity_code,
                   'entityName', o.entity_name,
                   'passed', o.passed,
                   'message', o.result ->> 'message',
                   'actualValue', o.result ->> 'actualValue',
                   'values', COALESCE((
                     SELECT jsonb_object_agg(k, o.vals -> k)
                     FROM unnest($5::text[]) AS k
                     WHERE jsonb_exists(o.vals, k)
                   ), '{}'::jsonb)
                 ) AS row
          FROM outcome o
          WHERE $6 = 'ALL' OR ($6 = 'FAIL' AND NOT o.passed) OR ($6 = 'PASS' AND o.passed)
          ORDER BY o.entity_code, o.id
          LIMIT %s OFFSET %s
        ) r
      ), '[]'::jsonb)
    )
  $q$, v_compiled, v_limit, v_offset);

  EXECUTE v_sql INTO v_result USING v_domain, v_as_of, v_passes_blank, v_attr, v_columns, v_outcome;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.stale_attributes(p_domain_code text DEFAULT NULL::text, p_older_than_days integer DEFAULT 30, p_as_of_date date DEFAULT NULL::date, p_knowledge_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_entity_id uuid DEFAULT NULL::uuid, p_mine boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '30s'
 SET search_path TO 'public', 'entity_instances', 'metadata_register', 'golden_master', 'tenancy', 'pg_catalog'
AS $function$
DECLARE
  v_domain text := NULLIF(btrim(COALESCE(p_domain_code, '')), '');
  v_days integer := LEAST(GREATEST(COALESCE(p_older_than_days, 30), 1), 3650);
  v_as_of date := COALESCE(p_as_of_date, CURRENT_DATE);
  v_cutoff timestamptz := NOW() - make_interval(days => v_days);
  v_known timestamptz := COALESCE(p_knowledge_date, clock_timestamp());
  v_result jsonb;
BEGIN
  PERFORM set_config('statement_timeout', '45000', true);
  PERFORM set_config('plan_cache_mode', 'force_custom_plan', true);
  PERFORM set_config('enable_nestloop', 'off', true);

  WITH readable AS MATERIALIZED (
    SELECT me.client_id, me.id, me.entity_code, me.entity_name, me.domain_code
    FROM entity_instances.master_entities me
    WHERE me.is_active IS TRUE
      AND me.client_id IN (
        SELECT cid
        FROM tenancy.current_client_ids() AS cid
        WHERE tenancy.has_permission(cid, 'entity.read')
      )
      AND CASE
        WHEN EXISTS (SELECT 1 FROM tenancy.entity_grants)
          THEN tenancy.has_entity_access(me.id, 'READ')
        ELSE TRUE
      END
      AND (v_domain IS NULL OR me.domain_code = v_domain)
      AND (p_entity_id IS NULL OR me.id = p_entity_id)
  ),
  -- "My records": only the ones the caller is accountable for.
  scoped AS MATERIALIZED (
    SELECT r.*
    FROM readable r
    WHERE NOT COALESCE(p_mine, FALSE)
       OR r.id IN (
         SELECT unnest(data_quality.my_records(array_agg(x.id), array_agg(x.domain_code::text), array_agg(x.client_id)))
         FROM readable x
       )
  ),
  winners AS MATERIALIZED (
    SELECT DISTINCT ON (eav.entity_id, eav.attribute_id)
      eav.entity_id,
      eav.attribute_id,
      eav.source_id,
      NULLIF(btrim(eav.golden_value), '') AS golden_value,
      COALESCE(golden_master.received_at(eav.id, eav.last_received_at), eav.system_from) AS received_at
    FROM golden_master.entity_attribute_values eav
    JOIN scoped s ON s.id = eav.entity_id AND eav.client_id >= (SELECT tenancy.current_client_low()) AND eav.client_id <= (SELECT tenancy.current_client_high())
    WHERE (
      (p_knowledge_date IS NULL AND eav.system_to = '9999-12-31 23:59:59')
      OR (p_knowledge_date IS NOT NULL AND eav.system_from <= p_knowledge_date AND eav.system_to > p_knowledge_date)
    )
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
      AND NULLIF(btrim(eav.golden_value), '') IS NOT NULL
    ORDER BY eav.entity_id, eav.attribute_id,
      COALESCE(eav.source_id = golden_master.golden_source_at(eav.id, eav.golden_source_id, p_knowledge_date), FALSE) DESC,
      eav.precedence_rank ASC,
      eav.valid_from DESC
  ),
  stale AS MATERIALIZED (
    SELECT
      s.id AS entity_id,
      s.entity_code,
      s.entity_name,
      s.domain_code,
      ar.attribute_code,
      ar.attribute_name,
      sr.source_code,
      sr.source_name,
      w.golden_value,
      w.received_at,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - w.received_at)) / 86400))::int AS age_days
    FROM winners w
    JOIN scoped s ON s.id = w.entity_id
    JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id
    JOIN entity_instances.source_registry sr ON sr.id = w.source_id
    WHERE w.received_at < v_cutoff
      AND sr.source_code NOT IN ('DERIVED', 'CALCULATED')
  )
  SELECT jsonb_build_object(
    'olderThanDays', v_days,
    'asOfDate', v_as_of,
    'count', (SELECT count(*)::int FROM stale),
    'attributes', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'entityId', row.entity_id,
          'entityCode', row.entity_code,
          'entityName', row.entity_name,
          'domainCode', row.domain_code,
          'attributeCode', row.attribute_code,
          'attributeName', row.attribute_name,
          'sourceCode', row.source_code,
          'sourceName', row.source_name,
          'value', row.golden_value,
          'receivedAt', row.received_at,
          'ageDays', row.age_days
        )
        ORDER BY row.received_at ASC, row.entity_name, row.attribute_name
      )
      FROM (
        SELECT * FROM stale
        ORDER BY received_at ASC, entity_name, attribute_name
        LIMIT 200
      ) row
    ), '[]'::jsonb)
  )
  INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.entity_resolution_population()
 RETURNS TABLE(id uuid, entity_code character varying, entity_name character varying, domain_code character varying, client_id uuid, created_at timestamp with time zone, attributes jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO 'entity_instances', 'golden_master', 'metadata_register', 'pg_temp'
AS $function$
    WITH readable AS (
        SELECT me.id, me.entity_code, me.entity_name, me.domain_code, me.client_id, me.created_at
        FROM entity_instances.master_entities me
        WHERE me.is_active IS TRUE
            AND me.merged_into_id IS NULL
        ORDER BY me.entity_name
        LIMIT 8000
    ),
    wanted AS (
        SELECT DISTINCT upper(btrim(code)) AS attribute_code
        FROM metadata_register.match_rule_clauses clause
        CROSS JOIN LATERAL unnest(clause.attribute_codes) AS code
        WHERE clause.is_active IS TRUE
            AND btrim(code) <> ''
    ),
    current_values AS (
        SELECT DISTINCT ON (eav.entity_id, ar.attribute_code)
            eav.entity_id,
            ar.attribute_code,
            eav.golden_value
        FROM golden_master.entity_attribute_values eav
        JOIN readable r ON r.id = eav.entity_id AND eav.client_id = r.client_id
        JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
        JOIN wanted w ON w.attribute_code = upper(ar.attribute_code)
        WHERE eav.system_to = TIMESTAMP '9999-12-31 23:59:59'
            AND eav.valid_to = DATE '9999-12-31'
            AND eav.golden_value IS NOT NULL
            AND btrim(eav.golden_value) <> ''
        ORDER BY eav.entity_id, ar.attribute_code, eav.precedence_rank ASC
    )
    SELECT
        r.id,
        r.entity_code,
        r.entity_name,
        r.domain_code,
        r.client_id,
        r.created_at,
        COALESCE(
            jsonb_object_agg(cv.attribute_code, cv.golden_value) FILTER (WHERE cv.attribute_code IS NOT NULL),
            '{}'::jsonb
        ) AS attributes
    FROM readable r
    LEFT JOIN current_values cv ON cv.entity_id = r.id
    GROUP BY r.id, r.entity_code, r.entity_name, r.domain_code, r.client_id, r.created_at
    ORDER BY r.entity_name;
$function$;

CREATE OR REPLACE FUNCTION public.load_batch_quality(p_batch_id uuid, p_client_id uuid, p_after uuid DEFAULT NULL::uuid, p_limit integer DEFAULT NULL::integer, p_count_unchanged boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'data_quality', 'entity_instances', 'metadata_register', 'golden_master', 'pg_catalog'
AS $function$
DECLARE
  v_batch entity_instances.load_batches%ROWTYPE;
  v_as_of DATE;
  v_result JSONB;
BEGIN
    -- A signed-in caller may check only their own client's batches.
    IF NOT tenancy.is_backend_caller()
       AND NOT COALESCE(p_client_id IN (SELECT tenancy.current_client_ids()), FALSE) THEN
        RAISE EXCEPTION 'Batch not found';
    END IF;
  SELECT * INTO v_batch FROM entity_instances.load_batches WHERE id = p_batch_id AND client_id = p_client_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Batch not found';
  END IF;
  SELECT GREATEST(v_batch.as_of_date, COALESCE(max(valid_from), v_batch.as_of_date))
    INTO v_as_of
  FROM entity_instances.load_batch_values WHERE batch_id = p_batch_id;

  WITH recs AS MATERIALIZED (
    SELECT r.id, r.domain_code, r.file_code, r.action, r.entity_id,
           COALESCE(me.entity_name, r.entity_name, r.file_code) AS entity_name,
           COALESCE(me.template_id, r.template_id) AS template_id
    FROM (
      -- The records this batch changes, a chunk at a time by id: new records, and
      -- matched records with a value added, changed or corrected here. A record
      -- whose staged values are all unchanged stands the same before and after,
      -- so it can bring no new failure and clear none.
      SELECT r0.*
      FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id
        AND (p_after IS NULL OR r0.id > p_after)
        AND (r0.entity_id IS NULL OR EXISTS (
              SELECT 1 FROM entity_instances.load_batch_values v0
              WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
                AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL)))
      ORDER BY r0.id
      LIMIT p_limit
    ) r
    LEFT JOIN entity_instances.master_entities me ON me.id = r.entity_id
  ),
  live AS MATERIALIZED (
    SELECT DISTINCT ON (r.id, eav.attribute_id)
           r.id AS record_id, eav.attribute_id,
           NULLIF(btrim(eav.golden_value), '') AS value,
           eav.precedence_rank, eav.valid_from
    FROM recs r
    JOIN golden_master.entity_attribute_values eav ON eav.entity_id = r.entity_id AND eav.client_id = p_client_id
    WHERE eav.system_to = '9999-12-31 23:59:59'
      AND eav.valid_from <= v_as_of
      AND eav.valid_to >= v_as_of
    ORDER BY r.id, eav.attribute_id, eav.precedence_rank ASC, eav.valid_from DESC
  ),
  staged AS MATERIALIZED (
    SELECT DISTINCT ON (v.record_id, v.attribute_id)
           v.id AS value_id, v.record_id, v.attribute_id,
           NULLIF(btrim(COALESCE(v.edited_value, v.proposed_value)), '') AS value,
           v.precedence_rank, v.valid_from,
           (v.origin_row IS NOT NULL AND v.origin_column IS NOT NULL) AS editable
    FROM entity_instances.load_batch_values v
    WHERE v.batch_id = p_batch_id
      AND v.record_id IN (SELECT id FROM recs)
      AND v.valid_from <= v_as_of
    ORDER BY v.record_id, v.attribute_id, v.valid_from DESC
  ),
  merged AS MATERIALIZED (
    SELECT DISTINCT ON (u.record_id, u.attribute_id)
           u.record_id, u.attribute_id, u.value, u.from_batch
    FROM (
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, TRUE AS from_batch FROM staged
      UNION ALL
      SELECT record_id, attribute_id, value, precedence_rank, valid_from, FALSE FROM live
    ) u
    ORDER BY u.record_id, u.attribute_id, u.precedence_rank ASC, u.valid_from DESC, u.from_batch DESC
  ),
  after_map AS MATERIALIZED (
    SELECT m.record_id, jsonb_object_agg(lower(ar.attribute_code), m.value) AS vals
    FROM merged m
    JOIN metadata_register.attribute_register ar ON ar.id = m.attribute_id
    WHERE m.value IS NOT NULL
    GROUP BY m.record_id
  ),
  before_map AS MATERIALIZED (
    SELECT l.record_id, jsonb_object_agg(lower(ar.attribute_code), l.value) AS vals
    FROM live l
    JOIN metadata_register.attribute_register ar ON ar.id = l.attribute_id
    WHERE l.value IS NOT NULL
    GROUP BY l.record_id
  ),
  outranked AS (
    SELECT s.value_id, s.record_id, s.attribute_id, s.value AS proposed, m.value AS winning
    FROM staged s
    JOIN merged m ON m.record_id = s.record_id AND m.attribute_id = s.attribute_id
    WHERE m.from_batch IS FALSE
      AND s.value IS DISTINCT FROM m.value
  ),
  active_rules AS (
    SELECT r.id, r.rule_code, r.rule_name, r.domain_code, r.rule_severity,
           ar.id AS attribute_id, ar.attribute_code, ar.attribute_name,
           (ar.attribute_code IS NOT NULL AND data_quality.rule_passes_when_blank(r.rule_expression, ar.attribute_code)) AS passes_when_blank,
           data_quality.apply_compiled_rule(r.id, '{}'::jsonb, v_as_of) AS probe
    FROM data_quality.dq_rules r
    LEFT JOIN metadata_register.attribute_register ar ON ar.id = r.attribute_id
    WHERE r.is_active IS TRUE
      AND (r.domain_code IS NULL OR r.domain_code IN (SELECT domain_code FROM recs))
  ),
  scope AS MATERIALIZED (
    SELECT aru.*, r.id AS record_id, r.entity_id
    FROM active_rules aru
    JOIN recs r ON aru.domain_code IS NULL OR aru.domain_code = r.domain_code
    WHERE COALESCE((aru.probe->>'evaluated')::boolean, false)
  ),
  accepted AS (
    SELECT DISTINCT ex.rule_id, ex.entity_id
    FROM data_quality.dq_exceptions ex
    WHERE ex.status IN ('WAIVED', 'FALSE_POSITIVE')
      AND ex.valid_from <= v_as_of
      AND ex.valid_to >= v_as_of
      AND ex.entity_id IN (SELECT entity_id FROM recs WHERE entity_id IS NOT NULL)
  ),
  checks AS MATERIALIZED (
    SELECT c.record_id, c.entity_id, c.id AS rule_id, c.rule_code, c.rule_name, c.rule_severity,
           c.attribute_id, c.attribute_code, c.attribute_name,
           COALESCE((c.after_result->>'passed')::boolean, false) AS after_passed,
           c.after_result->>'message' AS message,
           c.after_result->>'actualValue' AS actual_value,
           CASE WHEN c.before_result IS NULL THEN NULL
                ELSE COALESCE((c.before_result->>'passed')::boolean, false) END AS before_passed
    FROM (
      SELECT s.*,
             CASE
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(am.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(am.vals, '{}'::jsonb), v_as_of)
             END AS after_result,
             CASE
               WHEN s.entity_id IS NULL THEN NULL
               WHEN s.attribute_code IS NOT NULL AND s.passes_when_blank
                AND NOT jsonb_exists(COALESCE(bm.vals, '{}'::jsonb), lower(s.attribute_code))
               THEN jsonb_build_object('passed', true)
               ELSE data_quality.apply_compiled_rule(s.id, COALESCE(bm.vals, '{}'::jsonb), v_as_of)
             END AS before_result
      FROM scope s
      LEFT JOIN after_map am ON am.record_id = s.record_id
      LEFT JOIN before_map bm ON bm.record_id = s.record_id
      WHERE NOT EXISTS (
        SELECT 1 FROM accepted ax WHERE ax.rule_id = s.id AND ax.entity_id = s.entity_id
      )
      OFFSET 0
    ) c
  ),
  failures AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN c.before_passed IS FALSE THEN 'EXISTING' ELSE 'NEW' END AS state,
           st.value_id, COALESCE(st.editable, false) AS editable, st.value AS staged_value
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    LEFT JOIN staged st ON st.record_id = c.record_id AND st.attribute_id = c.attribute_id
    WHERE NOT c.after_passed
  ),
  cleared AS (
    SELECT c.*, r.domain_code, r.file_code, r.entity_name
    FROM checks c
    JOIN recs r ON r.id = c.record_id
    WHERE c.after_passed AND c.before_passed IS FALSE
  ),
  required_attr AS (
    SELECT r.id AS record_id, ar.id AS attribute_id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.template_attribute_assignments taa
      ON taa.template_id = r.template_id AND taa.is_required IS TRUE
    JOIN metadata_register.attribute_register ar ON ar.id = taa.attribute_id
    WHERE r.template_id IS NOT NULL
    UNION
    SELECT r.id, ar.id, ar.attribute_code, ar.attribute_name
    FROM recs r
    JOIN metadata_register.attribute_register ar
      ON ar.domain_code = r.domain_code AND ar.is_required IS TRUE
    WHERE r.template_id IS NULL
  ),
  missing AS (
    SELECT ra.*, r.domain_code, r.file_code, r.entity_name, r.action,
           CASE WHEN r.entity_id IS NULL THEN 'NEW' ELSE 'EXISTING' END AS state
    FROM required_attr ra
    JOIN recs r ON r.id = ra.record_id
    LEFT JOIN merged m
      ON m.record_id = ra.record_id AND m.attribute_id = ra.attribute_id AND m.value IS NOT NULL
    WHERE m.record_id IS NULL
  )
  SELECT jsonb_build_object(
    'batchId', p_batch_id,
    'asOf', v_as_of,
    'recordCount', (SELECT count(*) FROM recs),
    'lastRecordId', (SELECT id FROM recs ORDER BY id DESC LIMIT 1),
    -- Told once, with the first chunk, unless the caller already knows it from staging.
    'unchangedRecords', CASE WHEN p_after IS NOT NULL OR NOT p_count_unchanged THEN 0 ELSE (
      SELECT count(*) FROM entity_instances.load_batch_records r0
      WHERE r0.batch_id = p_batch_id AND r0.entity_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM entity_instances.load_batch_values v0
          WHERE v0.batch_id = p_batch_id AND v0.record_id = r0.id
            AND (v0.action <> 'UNCHANGED' OR v0.edited_raw IS NOT NULL))) END,
    'ruleCount', (SELECT count(*) FROM active_rules WHERE COALESCE((probe->>'evaluated')::boolean, false)),
    'summary', jsonb_build_object(
      'newFailures', (SELECT count(*) FROM failures WHERE state = 'NEW'),
      'existingFailures', (SELECT count(*) FROM failures WHERE state = 'EXISTING'),
      'cleared', (SELECT count(*) FROM cleared),
      'missingRequired', (SELECT count(*) FROM missing),
      'blocking', (SELECT count(*) FROM failures WHERE state = 'NEW' AND rule_severity = 'CRITICAL'),
      'outranked', (SELECT count(*) FROM outranked)
    ),
    'failures', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', f.record_id, 'entityId', f.entity_id, 'domainCode', f.domain_code,
        'fileCode', f.file_code, 'entityName', f.entity_name, 'recordAction', f.action,
        'ruleCode', f.rule_code, 'ruleName', f.rule_name, 'severity', f.rule_severity,
        'attributeCode', f.attribute_code, 'attributeName', f.attribute_name,
        'message', f.message, 'actualValue', f.actual_value, 'state', f.state,
        'valueId', f.value_id, 'editable', f.editable, 'stagedValue', f.staged_value
      ) ORDER BY (f.state = 'NEW') DESC,
                 array_position(ARRAY['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']::text[], f.rule_severity::text),
                 f.entity_name, f.rule_code)
      FROM (SELECT * FROM failures ORDER BY (state = 'NEW') DESC, entity_name LIMIT 500) f
    ), '[]'::jsonb),
    'cleared', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', c.record_id, 'domainCode', c.domain_code, 'fileCode', c.file_code,
        'entityName', c.entity_name, 'ruleCode', c.rule_code, 'ruleName', c.rule_name,
        'attributeCode', c.attribute_code
      ) ORDER BY c.entity_name, c.rule_code)
      FROM (SELECT * FROM cleared ORDER BY entity_name LIMIT 200) c
    ), '[]'::jsonb),
    'missing', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'recordId', m.record_id, 'domainCode', m.domain_code, 'fileCode', m.file_code,
        'entityName', m.entity_name, 'recordAction', m.action,
        'attributeCode', m.attribute_code, 'attributeName', m.attribute_name, 'state', m.state
      ) ORDER BY m.entity_name, m.attribute_code)
      FROM (SELECT * FROM missing ORDER BY entity_name LIMIT 500) m
    ), '[]'::jsonb),
    'outranked', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'valueId', o.value_id, 'recordId', o.record_id, 'fileCode', r.file_code,
        'entityName', r.entity_name, 'attributeCode', ar.attribute_code,
        'attributeName', ar.attribute_name, 'proposed', o.proposed, 'winning', o.winning
      ) ORDER BY r.entity_name, ar.attribute_code)
      FROM (SELECT * FROM outranked LIMIT 200) o
      JOIN recs r ON r.id = o.record_id
      JOIN metadata_register.attribute_register ar ON ar.id = o.attribute_id
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.merge_entities(p_survivor_id uuid, p_retired_id uuid, p_field_choices jsonb DEFAULT '[]'::jsonb, p_match_score numeric DEFAULT NULL::numeric, p_match_reasons jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'entity_instances', 'golden_master', 'metadata_register', 'tenancy', 'pg_temp'
AS $function$
DECLARE
    v_survivor entity_instances.master_entities%ROWTYPE;
    v_retired entity_instances.master_entities%ROWTYPE;
    v_rel entity_instances.entity_relationships%ROWTYPE;
    v_attr RECORD;
    v_survivor_value TEXT;
    v_take TEXT;
    v_new_parent UUID;
    v_new_child UUID;
    v_copied INTEGER := 0;
    v_moved INTEGER := 0;
    v_intersections INTEGER := 0;
    v_positions INTEGER := 0;
    v_n INTEGER := 0;
    v_sentinel_ts TIMESTAMPTZ := TIMESTAMP '9999-12-31 23:59:59';
    v_sentinel_date DATE := DATE '9999-12-31';
    v_name_choice TEXT;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Sign in to merge entities';
    END IF;
    IF p_survivor_id IS NULL OR p_retired_id IS NULL OR p_survivor_id = p_retired_id THEN
        RAISE EXCEPTION 'Choose two different entities';
    END IF;

    IF NOT tenancy.has_entity_access(p_survivor_id, 'WRITE')
        OR NOT tenancy.has_entity_access(p_retired_id, 'WRITE') THEN
        RAISE EXCEPTION 'You need write access to both entities';
    END IF;

    SELECT * INTO v_survivor FROM entity_instances.master_entities WHERE id = p_survivor_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Surviving entity was not found';
    END IF;
    SELECT * INTO v_retired FROM entity_instances.master_entities WHERE id = p_retired_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Entity to retire was not found';
    END IF;

    IF v_survivor.client_id IS DISTINCT FROM v_retired.client_id THEN
        RAISE EXCEPTION 'Those entities belong to different clients';
    END IF;
    IF v_survivor.is_active IS NOT TRUE OR v_survivor.merged_into_id IS NOT NULL THEN
        RAISE EXCEPTION 'The surviving entity is not active';
    END IF;
    IF v_retired.is_active IS NOT TRUE OR v_retired.merged_into_id IS NOT NULL THEN
        RAISE EXCEPTION 'The entity being retired is already merged or inactive';
    END IF;

    v_name_choice := COALESCE((
        SELECT lower(elem->>'takeFrom')
        FROM jsonb_array_elements(COALESCE(p_field_choices, '[]'::jsonb)) elem
        WHERE lower(elem->>'attributeCode') = 'entity_name'
        LIMIT 1
    ), 'survivor');
    IF v_name_choice = 'retired' THEN
        UPDATE entity_instances.master_entities
        SET entity_name = v_retired.entity_name, updated_at = NOW(), updated_by = auth.uid()
        WHERE id = p_survivor_id;
    END IF;

    FOR v_attr IN
        SELECT DISTINCT ON (ar.attribute_code)
            ar.attribute_code,
            eav.attribute_id,
            eav.source_id,
            eav.golden_value,
            eav.golden_value_jsonb,
            eav.golden_value_numeric,
            eav.golden_value_date,
            eav.golden_value_timestamp,
            eav.golden_value_boolean,
            eav.precedence_rank,
            eav.confidence_score
        FROM golden_master.entity_attribute_values eav
        JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
        WHERE eav.entity_id = p_retired_id
          AND eav.client_id = v_survivor.client_id
            AND eav.system_to = v_sentinel_ts
            AND eav.valid_to = v_sentinel_date
            AND eav.golden_value IS NOT NULL
            AND btrim(eav.golden_value) <> ''
        ORDER BY ar.attribute_code, eav.precedence_rank ASC
    LOOP
        SELECT eav.golden_value INTO v_survivor_value
        FROM golden_master.entity_attribute_values eav
        WHERE eav.entity_id = p_survivor_id
          AND eav.client_id = v_survivor.client_id
            AND eav.attribute_id = v_attr.attribute_id
            AND eav.system_to = v_sentinel_ts
            AND eav.valid_to = v_sentinel_date
            AND eav.golden_value IS NOT NULL
            AND btrim(eav.golden_value) <> ''
        ORDER BY eav.precedence_rank ASC
        LIMIT 1;

        v_take := COALESCE((
            SELECT lower(elem->>'takeFrom')
            FROM jsonb_array_elements(COALESCE(p_field_choices, '[]'::jsonb)) elem
            WHERE lower(elem->>'attributeCode') = lower(v_attr.attribute_code)
            LIMIT 1
        ), 'survivor');

        IF v_survivor_value IS NOT NULL AND btrim(v_survivor_value) = btrim(v_attr.golden_value) THEN
            CONTINUE;
        END IF;
        IF v_survivor_value IS NOT NULL AND v_take <> 'retired' THEN
            CONTINUE;
        END IF;

        IF v_survivor_value IS NOT NULL AND v_take = 'retired' THEN
            UPDATE golden_master.entity_attribute_values
            SET system_to = NOW(), updated_by = auth.uid()
            WHERE entity_id = p_survivor_id
              AND client_id = v_survivor.client_id
                AND attribute_id = v_attr.attribute_id
                AND system_to = v_sentinel_ts;
        END IF;

        INSERT INTO golden_master.entity_attribute_values (
            entity_id, client_id, attribute_id, source_id,
            golden_value, golden_value_jsonb, golden_value_numeric,
            golden_value_date, golden_value_timestamp, golden_value_boolean,
            valid_from, valid_to, precedence_rank, confidence_score,
            is_manual_override, override_reason, resolution_rule_applied, metadata, created_by
        ) VALUES (
            p_survivor_id, entity_instances.record_client_id(p_survivor_id), v_attr.attribute_id, v_attr.source_id,
            v_attr.golden_value, v_attr.golden_value_jsonb, v_attr.golden_value_numeric,
            v_attr.golden_value_date, v_attr.golden_value_timestamp, v_attr.golden_value_boolean,
            CURRENT_DATE, v_sentinel_date, COALESCE(v_attr.precedence_rank, 100), v_attr.confidence_score,
            TRUE,
            'Merged from ' || v_retired.entity_code,
            'ENTITY_MERGE',
            jsonb_build_object(
                'merged_from_entity_id', p_retired_id,
                'merged_from_entity_code', v_retired.entity_code,
                'merged_from_domain_code', v_retired.domain_code
            ),
            auth.uid()
        );
        v_copied := v_copied + 1;
    END LOOP;

    FOR v_rel IN
        SELECT *
        FROM entity_instances.entity_relationships
        WHERE system_to = v_sentinel_ts
            AND valid_to = v_sentinel_date
            AND (parent_entity_id = p_retired_id OR child_entity_id = p_retired_id)
    LOOP
        v_new_parent := CASE WHEN v_rel.parent_entity_id = p_retired_id THEN p_survivor_id ELSE v_rel.parent_entity_id END;
        v_new_child := CASE WHEN v_rel.child_entity_id = p_retired_id THEN p_survivor_id ELSE v_rel.child_entity_id END;

        UPDATE entity_instances.entity_relationships
        SET system_to = NOW()
        WHERE id = v_rel.id;

        IF v_new_parent = v_new_child THEN
            CONTINUE;
        END IF;
        IF EXISTS (
            SELECT 1
            FROM entity_instances.entity_relationships existing
            WHERE existing.parent_entity_id = v_new_parent
                AND existing.child_entity_id = v_new_child
                AND existing.relationship_code = v_rel.relationship_code
                AND existing.system_to = v_sentinel_ts
                AND existing.valid_to = v_sentinel_date
        ) THEN
            CONTINUE;
        END IF;

        BEGIN
            INSERT INTO entity_instances.entity_relationships (
                parent_entity_id, child_entity_id, relationship_type, relationship_code,
                is_primary, valid_from, valid_to, metadata
            ) VALUES (
                v_new_parent, v_new_child, v_rel.relationship_type, v_rel.relationship_code,
                COALESCE(v_rel.is_primary, FALSE), v_rel.valid_from, v_rel.valid_to,
                COALESCE(v_rel.metadata, '{}'::jsonb) || jsonb_build_object('merged_from_entity_id', p_retired_id)
            );
            v_moved := v_moved + 1;
        EXCEPTION WHEN unique_violation THEN
            NULL;
        END;
    END LOOP;

    UPDATE entity_instances.intersection_members
    SET entity_id = p_survivor_id,
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('merged_from_entity_id', p_retired_id)
    WHERE entity_id = p_retired_id
        AND system_to = v_sentinel_ts
        AND valid_to = v_sentinel_date;
    GET DIAGNOSTICS v_intersections = ROW_COUNT;

    UPDATE entity_instances.master_entities
    SET is_active = FALSE,
        merged_into_id = p_survivor_id,
        merged_at = NOW(),
        updated_at = NOW(),
        updated_by = auth.uid(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'merged_into_id', p_survivor_id,
            'merged_at', NOW()
        )
    WHERE id = p_retired_id;

    UPDATE entity_instances.master_entities
    SET updated_at = NOW(),
        updated_by = auth.uid(),
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
            'merged_from',
            COALESCE(metadata->'merged_from', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                'entity_id', p_retired_id,
                'entity_code', v_retired.entity_code,
                'entity_name', v_retired.entity_name,
                'domain_code', v_retired.domain_code
            ))
        )
    WHERE id = p_survivor_id;

    INSERT INTO entity_instances.entity_merges (
        client_id, survivor_entity_id, retired_entity_id, cross_domain,
        survivor_domain_code, retired_domain_code, match_score, match_reasons, field_choices,
        attributes_copied, relationships_moved, intersections_moved, positions_moved, created_by
    ) VALUES (
        v_survivor.client_id, p_survivor_id, p_retired_id,
        v_survivor.domain_code IS DISTINCT FROM v_retired.domain_code,
        v_survivor.domain_code, v_retired.domain_code, p_match_score,
        COALESCE(p_match_reasons, '[]'::jsonb), COALESCE(p_field_choices, '[]'::jsonb),
        v_copied, v_moved, v_intersections, v_positions, auth.uid()
    );

    RETURN jsonb_build_object(
        'survivorId', p_survivor_id,
        'retiredId', p_retired_id,
        'attributesCopied', v_copied,
        'relationshipsMoved', v_moved,
        'intersectionsMoved', v_intersections,
        'positionsMoved', v_positions
    );
END;
$function$;

CREATE OR REPLACE FUNCTION reporting.view_values(p_entity_ids uuid[], p_fields text[], p_as_of date, p_knowledge timestamp with time zone)
 RETURNS TABLE(entity_id uuid, code text, txt text, num numeric, dt date, ts timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
    WITH f AS (
        SELECT DISTINCT fld,
               split_part(fld, '@', 1) AS attr_code,
               NULLIF(split_part(fld, '@', 2), '') AS src_code
        FROM unnest(COALESCE(p_fields, '{}'::text[])) AS fld
        WHERE fld IS NOT NULL AND fld <> ''
    ), golden AS (
        SELECT w.entity_id, f.fld AS code,
               w.golden_value AS txt, w.golden_value_numeric AS num,
               w.golden_value_date AS dt, w.golden_value_timestamp AS ts
        FROM golden_master.persisted_attribute_values(
               p_entity_ids,
               ARRAY(SELECT ar.id
                     FROM metadata_register.attribute_register ar
                     JOIN f ON f.src_code IS NULL AND f.attr_code = ar.attribute_code),
               p_as_of, p_knowledge) w
        JOIN metadata_register.attribute_register ar ON ar.id = w.attribute_id
        JOIN f ON f.src_code IS NULL AND f.attr_code = ar.attribute_code
    ), sourced AS (
        SELECT DISTINCT ON (eav.entity_id, f.fld)
               eav.entity_id, f.fld AS code,
               eav.golden_value AS txt, eav.golden_value_numeric AS num,
               eav.golden_value_date AS dt, eav.golden_value_timestamp AS ts
        FROM f
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = f.attr_code
        JOIN entity_instances.source_registry sr ON sr.source_code = f.src_code
        JOIN golden_master.entity_attribute_values eav
          ON eav.attribute_id = ar.id AND eav.source_id = sr.id
        WHERE f.src_code IS NOT NULL
          AND eav.entity_id = ANY (p_entity_ids)
          AND eav.client_id >= (SELECT c FROM entity_instances.record_client_id(p_entity_ids) c ORDER BY c LIMIT 1) AND eav.client_id <= (SELECT c FROM entity_instances.record_client_id(p_entity_ids) c ORDER BY c DESC LIMIT 1)
          AND eav.valid_from <= p_as_of
          AND eav.valid_to >= p_as_of
          AND eav.system_from <= p_knowledge
          AND eav.system_to >= p_knowledge
          AND eav.golden_value IS NOT NULL
          AND eav.golden_value <> ''
        ORDER BY eav.entity_id, f.fld, eav.valid_from DESC, eav.system_from DESC
    )
    SELECT * FROM golden
    UNION ALL
    SELECT * FROM sourced;
$function$;
