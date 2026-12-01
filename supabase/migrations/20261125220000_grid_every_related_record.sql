-- One grid row for every related record.
--
-- reporting.grid reached a related record through a lookup and kept one per row
-- (the first by entity_code), so a view of issuers showed one security each and
-- gave no sign of the others. A lookup can now ask for all of them:
--   "each": true        one row for every record the lookup reaches
--   "direction": "BOTH" links stored either way round, each record once
-- A lookup without "each" behaves as before.
--
-- A row is a record together with the related records it shows. A lookup that
-- no field reads only passes through to the lookups chained from it, so it does
-- not add rows of its own. A record that reaches nothing keeps its one row.
-- Values repeat across a record's rows, so "each" is for rows only: grouping
-- and metrics are refused, and no summary totals are returned.
--
-- Same as 20261122220001_grid_lookup_entity_id.sql except what is above.

CREATE OR REPLACE FUNCTION reporting.grid(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE
    c_builtin CONSTANT text[] := ARRAY['entity_id', 'entity_code', 'entity_name', 'domain_code'];
    v_lk jsonb := COALESCE(p_request->'lookups', '[]'::jsonb);
    v_laliases text[] := '{}';
    v_lkctes text := '';
    v_joins text := '';
    v_fields text[];
    v_own text[];
    v_lcodes text[];
    v_lmap jsonb := '{}'::jsonb;
    v_lpiv text;
    v_src text;
    v_rel text;
    v_each boolean := false;     -- some lookup asks for every related record
    v_shown boolean;             -- a field reads this lookup
    v_expand boolean[] := '{}';  -- per lookup: it adds a row for each record
    v_via int[] := '{}';         -- per lookup: the nearest lookup above it that does
    v_parent int;
    v_anchor int;
    v_xcols text := '';          -- the related record each expanded row stands for
    v_xgroup text := '';
    v_xorder text := '';
    k int;
    v_asof date := COALESCE(NULLIF(p_request->>'asOfDate', '')::date, CURRENT_DATE);
    v_know timestamptz := COALESCE(NULLIF(p_request->>'knowledgeDate', '')::timestamptz, now());
    v_domain text := NULLIF(p_request->>'domainCode', '');
    v_export boolean := COALESCE((p_request->>'export')::boolean, false);
    v_limit int;
    v_offset int := GREATEST(COALESCE((p_request->>'offset')::int, 0), 0);
    v_columns jsonb := COALESCE(p_request->'columns', '[]'::jsonb);
    v_filters jsonb := COALESCE(p_request->'filters', '[]'::jsonb);
    v_sort jsonb := COALESCE(p_request->'sort', '[]'::jsonb);
    v_group_by jsonb := COALESCE(p_request->'groupBy', '[]'::jsonb);
    v_group_keys jsonb := COALESCE(p_request->'groupKeys', '[]'::jsonb);
    v_metrics jsonb := COALESCE(p_request->'metrics', '[]'::jsonb);
    v_flat boolean := COALESCE((p_request->>'flat')::boolean, false);
    v_n int := jsonb_array_length(COALESCE(p_request->'groupBy', '[]'::jsonb));
    v_l int := jsonb_array_length(COALESCE(p_request->'groupKeys', '[]'::jsonb));
    v_ids uuid[];
    v_codes text[];
    v_extra text[];
    v_missing text[];
    v_meta jsonb;
    v_mode text;
    v_pivot text := '';
    v_where text := 'TRUE';
    v_gk_where text := 'TRUE';
    v_order text := '';
    v_rowobj text;
    v_pairs text[];
    v_sum_pairs text[] := ARRAY['''_count'', count(*)'];
    v_agg_cols text[] := '{}';   -- visible columns that have a summary aggregate (in order)
    v_agg_exprs text[] := '{}';
    v_prefix text;
    v_sql text;
    v_result jsonb;
    v_cols_meta jsonb;
    v_item jsonb;
    v_field text;
    v_kind text;
    v_expr text;
    v_agg text;
    v_gexprs text[] := '{}';
    v_gsel text := '';
    v_msel text := '';
    v_aorder text := '';
    v_gorder text;
    v_dir text;
    i int;
    j int;
BEGIN
    v_limit := LEAST(GREATEST(COALESCE((p_request->>'limit')::int, 50), 1), CASE WHEN v_export THEN 100000 ELSE 10000 END);
    IF v_l > v_n THEN RAISE EXCEPTION 'groupKeys has more entries than groupBy'; END IF;

    -- ---- lookups: attributes of RELATED entities, addressed as <alias>.<ATTRIBUTE> ----
    FOR i IN 0..jsonb_array_length(v_lk) - 1 LOOP
        v_item := v_lk->i;
        IF COALESCE(v_item->>'alias', '') !~ '^[A-Za-z_][A-Za-z0-9_]*$' THEN
            RAISE EXCEPTION 'Each lookup needs an identifier alias (letters, digits, _)';
        END IF;
        IF (v_item->>'alias') = ANY (v_laliases) THEN RAISE EXCEPTION 'Duplicate lookup alias: %', v_item->>'alias'; END IF;
        IF upper(COALESCE(v_item->>'direction', '')) NOT IN ('UP', 'DOWN', 'BOTH') THEN
            RAISE EXCEPTION 'Lookup % needs direction UP, DOWN or BOTH', v_item->>'alias';
        END IF;
        v_each := v_each OR COALESCE((v_item->>'each')::boolean, false);
        IF v_item->>'from' IS NOT NULL AND NOT ((v_item->>'from') = ANY (v_laliases)) THEN
            RAISE EXCEPTION 'Lookup % refers to unknown (or later-defined) lookup %', v_item->>'alias', v_item->>'from';
        END IF;
        v_laliases := v_laliases || (v_item->>'alias');
    END LOOP;

    -- ---- fields this request touches (builtins excluded) ----
    SELECT COALESCE(array_agg(DISTINCT f ORDER BY f), '{}') INTO v_fields FROM (
        SELECT jsonb_array_elements_text(v_columns) AS f
        UNION SELECT jsonb_array_elements_text(v_group_by)
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_filters) x
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_sort) x
            WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_metrics) m WHERE m->>'alias' = x->>'field')
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_metrics) x
        UNION SELECT x->>'weightField' FROM jsonb_array_elements(v_metrics) x
    ) s WHERE f IS NOT NULL AND f <> ALL (c_builtin);

    v_meta := '{}'::jsonb;
    FOREACH v_field IN ARRAY v_fields LOOP
        v_meta := v_meta || jsonb_build_object(v_field, reporting.field_meta(v_field, v_lk));
    END LOOP;
    -- weight fields needed by default (WEIGHTED_AVG) aggregations
    SELECT COALESCE(array_agg(DISTINCT m.value->>'weight'), '{}') INTO v_extra
    FROM jsonb_each(v_meta) m
    WHERE m.value->>'agg' = 'WEIGHTED_AVG' AND m.value->>'weight' IS NOT NULL AND NOT (v_meta ? (m.value->>'weight'));
    FOREACH v_field IN ARRAY v_extra LOOP
        v_meta := v_meta || jsonb_build_object(v_field, reporting.field_meta(v_field, v_lk));
    END LOOP;
    SELECT COALESCE(array_agg(kk ORDER BY kk), '{}') INTO v_codes FROM jsonb_object_keys(v_meta) kk;
    SELECT COALESCE(array_agg(c), '{}') INTO v_own FROM unnest(v_codes) c WHERE position('.' in c) = 0;

    -- ---- entity set ----
    v_ids := reporting.resolve_entities(
        COALESCE(p_request->>'start', 'CONTEXT'), v_domain,
        NULLIF(p_request->>'contextEntityId', '')::uuid,
        p_request->'path', COALESCE((p_request->>'includeAnchor')::boolean, false),
        v_asof, v_know);

    -- ---- pivot columns ----
    -- lookup CTEs: the related records each base entity reaches, then their attributes.
    -- A lookup keeps one record (nearest by entity_code) unless it asks for each.
    -- "via" is the record of the nearest expanded lookup above, so a chained
    -- lookup stays on the same row as the record it was reached from.
    FOR k IN 0..jsonb_array_length(v_lk) - 1 LOOP
        v_item := v_lk->k;
        v_dir := upper(v_item->>'direction');
        v_parent := array_position(v_laliases, v_item->>'from') - 1;
        v_anchor := CASE WHEN v_parent IS NULL THEN NULL
                         WHEN v_expand[v_parent + 1] THEN v_parent
                         ELSE v_via[v_parent + 1] END;
        v_shown := EXISTS (SELECT 1 FROM unnest(v_codes) f
                           WHERE left(f, char_length(v_item->>'alias') + 1) = (v_item->>'alias') || '.');
        v_expand := v_expand || (v_shown AND COALESCE((v_item->>'each')::boolean, false));
        v_via := array_append(v_via, v_anchor);
        v_src := CASE
            WHEN v_parent IS NULL THEN 'SELECT id AS sid, id AS src, NULL::uuid AS via FROM ents'
            WHEN v_expand[v_parent + 1] THEN format('SELECT sid, rid AS src, rid AS via FROM lk%s', v_parent)
            ELSE format('SELECT sid, rid AS src, via FROM lk%s', v_parent) END;
        -- A link read from the child up, from the parent down, or both.
        v_rel := concat_ws(' UNION ALL ',
            CASE WHEN v_dir IN ('UP', 'BOTH') THEN
                'SELECT child_entity_id AS from_id, parent_entity_id AS to_id, relationship_code, relationship_type,'
                || ' valid_from, valid_to, system_from, system_to FROM entity_instances.entity_relationships' END,
            CASE WHEN v_dir IN ('DOWN', 'BOTH') THEN
                'SELECT parent_entity_id AS from_id, child_entity_id AS to_id, relationship_code, relationship_type,'
                || ' valid_from, valid_to, system_from, system_to FROM entity_instances.entity_relationships' END);
        v_lkctes := v_lkctes || format($q$
        , lk%1$s AS (
            SELECT %2$s s.sid, s.via, t.id AS rid, t.entity_code AS ecode, t.entity_name AS ename
            FROM (%3$s) s
            JOIN (%4$s) r ON r.from_id = s.src
            JOIN entity_instances.master_entities t ON t.id = r.to_id
            WHERE r.valid_from <= $3 AND r.valid_to >= $3 AND r.system_from <= $5 AND r.system_to >= $5
              AND t.is_active%5$s%6$s
            %7$s)$q$,
            k,
            CASE WHEN COALESCE((v_item->>'each')::boolean, false) THEN 'DISTINCT' ELSE 'DISTINCT ON (s.sid, s.via)' END,
            v_src, v_rel,
            CASE WHEN NULLIF(v_item->>'relationshipCode', '') IS NULL THEN ''
                 ELSE format(' AND (r.relationship_code = %1$L OR r.relationship_type = %1$L)', v_item->>'relationshipCode') END,
            CASE WHEN NULLIF(v_item->>'domainCode', '') IS NULL THEN ''
                 ELSE format(' AND t.domain_code = %L', v_item->>'domainCode') END,
            CASE WHEN COALESCE((v_item->>'each')::boolean, false) THEN '' ELSE 'ORDER BY s.sid, s.via, t.entity_code, t.id' END);
        -- Only a lookup some field reads joins the rows.
        IF v_shown THEN
            v_joins := v_joins || format(' LEFT JOIN lk%1$s ON lk%1$s.sid = e.id', k)
                || CASE WHEN v_anchor IS NULL THEN '' ELSE format(' AND lk%s.via = lk%s.rid', k, v_anchor) END;
        END IF;
        IF v_expand[k + 1] THEN
            v_xcols := v_xcols || format(', lk%1$s.rid AS xk%1$s, lk%1$s.ename AS xn%1$s', k);
            v_xgroup := v_xgroup || format(', lk%1$s.rid, lk%1$s.ename', k);
            v_xorder := v_xorder || format(', b.xn%1$s, b.xk%1$s', k);
        END IF;

        SELECT COALESCE(array_agg(c ORDER BY c), '{}') INTO v_lcodes FROM (
            SELECT DISTINCT substr(f, char_length(v_item->>'alias') + 2) AS c
            FROM unnest(v_codes) f
            WHERE left(f, char_length(v_item->>'alias') + 1) = (v_item->>'alias') || '.'
              AND substr(f, char_length(v_item->>'alias') + 2) <> ALL (ARRAY['entity_id', 'entity_code', 'entity_name'])
        ) s;
        IF cardinality(v_lcodes) > 0 THEN
            v_lpiv := '';
            FOR j IN 1..cardinality(v_lcodes) LOOP
                v_lpiv := v_lpiv || format(', max(CASE WHEN v.code = %L THEN %s END) AS r%s', v_lcodes[j],
                    reporting.val_expr(v_meta->((v_item->>'alias') || '.' || v_lcodes[j])->>'kind'), j);
                v_lmap := v_lmap || jsonb_build_object((v_item->>'alias') || '.' || v_lcodes[j], format('rp%s.r%s', k, j));
            END LOOP;
            v_lkctes := v_lkctes || format($q$
        , rp%1$s AS (
            SELECT v.entity_id %2$s FROM (
                SELECT w.entity_id, w.code, w.txt, w.num, w.dt, w.ts
                FROM reporting.view_values(ARRAY(SELECT DISTINCT rid FROM lk%1$s), %3$L::text[], $3, $5) w) v
            GROUP BY v.entity_id)$q$, k, v_lpiv, v_lcodes);
            v_joins := v_joins || format(' LEFT JOIN rp%1$s ON rp%1$s.entity_id = lk%1$s.rid', k);
        END IF;
    END LOOP;

    FOR i IN 1..COALESCE(cardinality(v_codes), 0) LOOP
        IF position('.' in v_codes[i]) = 0 THEN
            v_pivot := v_pivot || format(', max(CASE WHEN v.code = %L THEN %s END) AS c%s',
                v_codes[i], reporting.val_expr(v_meta->v_codes[i]->>'kind'), i);
        ELSIF (v_meta->v_codes[i]->>'builtin') = 'true' THEN
            v_pivot := v_pivot || format(', max(lk%s.%s) AS c%s',
                array_position(v_laliases, split_part(v_codes[i], '.', 1)) - 1,
                CASE v_meta->v_codes[i]->>'code' WHEN 'entity_name' THEN 'ename' WHEN 'entity_id' THEN 'rid::text' ELSE 'ecode' END, i);
        ELSE
            v_pivot := v_pivot || format(', max(%s) AS c%s', v_lmap->>v_codes[i], i);
        END IF;
    END LOOP;

    -- ---- filters ----
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_filters) LOOP
        v_where := v_where || ' AND (' || reporting.filter_sql(v_item, v_codes, v_meta) || ')';
    END LOOP;

    -- ---- group key restriction (hierarchical drill-down) ----
    FOR i IN 1..v_l LOOP
        v_field := v_group_by->>(i - 1);
        v_expr := reporting.col_expr(v_field, v_codes);
        v_kind := reporting.col_kind(v_field, v_meta);
        IF jsonb_typeof(v_group_keys->(i - 1)) = 'null' THEN
            v_gk_where := v_gk_where || format(' AND %s IS NULL', v_expr);
        ELSE
            v_gk_where := v_gk_where || format(' AND %s = %s', v_expr, reporting.lit(v_group_keys->(i - 1), v_kind));
        END IF;
    END LOOP;

    -- ---- default aggregates for visible columns (attribute-defined aggregation) ----
    FOR i IN 0..jsonb_array_length(v_columns) - 1 LOOP
        v_field := v_columns->>i;
        CONTINUE WHEN v_each OR v_field = ANY (c_builtin);
        v_expr := reporting.agg_sql(v_field, v_meta->v_field->>'agg', v_meta->v_field->>'weight',
                                    NULLIF(v_meta->v_field->>'precision', '')::int, v_codes, v_meta, false);
        IF v_expr IS NOT NULL THEN
            v_agg_cols := v_agg_cols || v_field;
            v_agg_exprs := v_agg_exprs || v_expr;
            v_sum_pairs := v_sum_pairs || format('%L, %s', v_field, v_expr);
        END IF;
    END LOOP;

    -- ---- sort (rows mode) ----
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_sort) LOOP
        CONTINUE WHEN (v_item->>'field') IS NULL;
        v_dir := CASE WHEN lower(v_item->>'dir') = 'desc' THEN 'DESC' ELSE 'ASC' END;
        BEGIN
            v_order := v_order || format('%s %s NULLS LAST, ', reporting.col_expr(v_item->>'field', v_codes), v_dir);
        EXCEPTION WHEN OTHERS THEN
            NULL; -- aggregate-mode sorts on metric aliases are resolved separately
        END;
    END LOOP;
    v_order := v_order || 'b.entity_code, b.id' || v_xorder;

    -- ---- common CTE prefix ----
    v_prefix := format($q$
        WITH ents AS (
            SELECT me.id, me.entity_code, me.entity_name, me.domain_code
            FROM entity_instances.master_entities me
            WHERE me.id = ANY ($1) AND me.is_active AND ($4::text IS NULL OR me.domain_code = $4::text)
        ), vals AS (
            SELECT w.entity_id, w.code, w.txt, w.num, w.dt, w.ts
            FROM reporting.view_values($1, $2, $3, $5) w
        )%s
        , base AS (
            SELECT e.id, e.entity_code, e.entity_name, e.domain_code %s
            FROM ents e LEFT JOIN vals v ON v.entity_id = e.id%s
            GROUP BY e.id, e.entity_code, e.entity_name, e.domain_code%s
        ), filt AS (
            SELECT * FROM base b WHERE %s
        )
    $q$, v_lkctes, v_xcols || v_pivot, v_joins, v_xgroup, v_where);

    v_mode := CASE
        WHEN jsonb_array_length(v_metrics) > 0 OR v_flat THEN 'aggregate'
        WHEN v_n > 0 AND v_l < v_n THEN 'groups'
        ELSE 'rows' END;
    IF v_each AND v_mode <> 'rows' THEN
        RAISE EXCEPTION 'A lookup with each returns rows; it cannot be grouped or totalled';
    END IF;

    IF v_mode = 'rows' THEN
        v_pairs := ARRAY['''entity_id'', b.id', '''entity_code'', b.entity_code', '''entity_name'', b.entity_name', '''domain_code'', b.domain_code'];
        FOR i IN 0..jsonb_array_length(v_columns) - 1 LOOP
            v_field := v_columns->>i;
            CONTINUE WHEN v_field = ANY (c_builtin);
            v_pairs := v_pairs || format('%L, %s', v_field, reporting.col_expr(v_field, v_codes));
        END LOOP;
        -- Most cells are empty. Drop null keys so a full book is not a multi-megabyte payload.
        v_rowobj := 'jsonb_strip_nulls(' || reporting.obj_sql(v_pairs) || ')';

        v_sql := v_prefix || format($q$
            , scoped AS (SELECT * FROM filt b WHERE %s)
            , page AS (
                SELECT b.*, row_number() OVER (ORDER BY %s) AS rn
                FROM scoped b ORDER BY rn LIMIT $6 OFFSET $7)
            SELECT jsonb_build_object(
                'mode', 'rows', 'level', %s,
                'total', (SELECT count(*) FROM scoped),
                'matched', (SELECT count(*) FROM scoped),
                'rows', COALESCE((SELECT jsonb_agg(%s ORDER BY b.rn) FROM page b), '[]'::jsonb),
                'summary', (SELECT %s FROM filt b))
        $q$, v_gk_where, v_order, v_l, v_rowobj, reporting.obj_sql(v_sum_pairs));

    ELSIF v_mode = 'groups' THEN
        v_field := v_group_by->>v_l;
        v_expr := reporting.col_expr(v_field, v_codes);
        v_pairs := ARRAY['''_key'', g.gk', '''_count'', g.cnt'];
        FOR j IN 1..COALESCE(cardinality(v_agg_cols), 0) LOOP
            v_msel := v_msel || format(', %s AS a%s', v_agg_exprs[j], j);
            v_pairs := v_pairs || format('%L, g.a%s', v_agg_cols[j], j);
        END LOOP;
        -- order groups by an aggregated column if requested, else by key
        v_gorder := 'g.gk NULLS LAST';
        IF jsonb_array_length(v_sort) > 0 THEN
            j := array_position(v_agg_cols, v_sort->0->>'field');
            IF j IS NOT NULL THEN
                v_gorder := format('g.a%s %s NULLS LAST, g.gk NULLS LAST', j,
                    CASE WHEN lower(v_sort->0->>'dir') = 'desc' THEN 'DESC' ELSE 'ASC' END);
            ELSIF (v_sort->0->>'field') = v_field AND lower(v_sort->0->>'dir') = 'desc' THEN
                v_gorder := 'g.gk DESC NULLS LAST';
            END IF;
        END IF;

        v_sql := v_prefix || format($q$
            , scoped AS (SELECT * FROM filt b WHERE %s)
            , grp AS (SELECT %s AS gk, count(*) AS cnt %s FROM scoped b GROUP BY 1)
            , gpage AS (
                SELECT g.*, row_number() OVER (ORDER BY %s) AS rn
                FROM grp g ORDER BY rn LIMIT $6 OFFSET $7)
            SELECT jsonb_build_object(
                'mode', 'groups', 'level', %s, 'groupField', %L,
                'total', (SELECT count(*) FROM grp),
                'matched', (SELECT count(*) FROM scoped),
                'rows', COALESCE((SELECT jsonb_agg(%s ORDER BY g.rn) FROM gpage g), '[]'::jsonb),
                'summary', (SELECT %s FROM filt b))
        $q$, v_gk_where, v_expr, v_msel, v_gorder, v_l, v_field,
             reporting.obj_sql(v_pairs), reporting.obj_sql(v_sum_pairs));

    ELSE  -- aggregate: group by ALL groupBy fields at once, explicit metrics
        v_pairs := '{}';
        FOR i IN 0..v_n - 1 LOOP
            v_field := v_group_by->>i;
            v_gexprs := v_gexprs || reporting.col_expr(v_field, v_codes);
            v_gsel := v_gsel || format('%s AS g%s, ', v_gexprs[i + 1], i + 1);
            v_pairs := v_pairs || format('%L, g.g%s', v_field, i + 1);
        END LOOP;
        FOR j IN 0..jsonb_array_length(v_metrics) - 1 LOOP
            v_item := v_metrics->j;
            v_expr := reporting.agg_sql(v_item->>'field', v_item->>'agg', v_item->>'weightField', NULL, v_codes, v_meta, true);
            IF v_expr IS NULL THEN RAISE EXCEPTION 'Metric % is not computable', COALESCE(v_item->>'alias', j::text); END IF;
            v_msel := v_msel || format('%s AS m%s, ', v_expr, j + 1);
            v_pairs := v_pairs || format('%L, g.m%s', COALESCE(v_item->>'alias', 'metric_' || (j + 1)), j + 1);
        END LOOP;
        IF jsonb_array_length(v_metrics) = 0 THEN
            v_msel := 'count(*) AS m1, ';
            v_pairs := v_pairs || '''count'', g.m1';
        END IF;
        v_msel := rtrim(v_msel, ', ');

        -- sorting: group field or metric alias; default = group keys
        FOR v_item IN SELECT value FROM jsonb_array_elements(v_sort) LOOP
            v_dir := CASE WHEN lower(v_item->>'dir') = 'desc' THEN 'DESC' ELSE 'ASC' END;
            FOR i IN 0..v_n - 1 LOOP
                IF v_group_by->>i = v_item->>'field' THEN v_aorder := v_aorder || format('g.g%s %s NULLS LAST, ', i + 1, v_dir); END IF;
            END LOOP;
            FOR j IN 0..jsonb_array_length(v_metrics) - 1 LOOP
                IF v_metrics->j->>'alias' = v_item->>'field' THEN v_aorder := v_aorder || format('g.m%s %s NULLS LAST, ', j + 1, v_dir); END IF;
            END LOOP;
        END LOOP;
        FOR i IN 1..v_n LOOP v_aorder := v_aorder || format('g.g%s NULLS LAST, ', i); END LOOP;
        v_aorder := CASE WHEN v_aorder = '' THEN '1' ELSE rtrim(v_aorder, ', ') END;

        v_sql := v_prefix || format($q$
            , grp AS (SELECT %s %s FROM filt b %s)
            , gpage AS (
                SELECT g.*, row_number() OVER (ORDER BY %s) AS rn
                FROM grp g ORDER BY rn LIMIT $6 OFFSET $7)
            SELECT jsonb_build_object(
                'mode', 'aggregate',
                'total', (SELECT count(*) FROM grp),
                'matched', (SELECT count(*) FROM filt),
                'rows', COALESCE((SELECT jsonb_agg(%s ORDER BY g.rn) FROM gpage g), '[]'::jsonb))
        $q$, v_gsel, v_msel,
             CASE WHEN v_n > 0 THEN 'GROUP BY ' || (SELECT string_agg(x::text, ', ') FROM generate_series(1, v_n) x) ELSE '' END,
             v_aorder, reporting.obj_sql(v_pairs));
    END IF;

    EXECUTE v_sql INTO v_result USING v_ids, v_own, v_asof, v_domain, v_know, v_limit, v_offset;

    -- ---- column metadata for the UI ----
    SELECT COALESCE(jsonb_agg(
        CASE WHEN c = ANY (c_builtin)
             THEN jsonb_build_object('code', c, 'name', c, 'kind', 'text', 'aggregation', 'NONE')
             ELSE jsonb_build_object('code', c, 'name', v_meta->c->>'name', 'kind', v_meta->c->>'kind',
                      'aggregation', v_meta->c->>'agg', 'weight', v_meta->c->>'weight',
                      'unit', v_meta->c->>'unit', 'precision', v_meta->c->'precision') END), '[]'::jsonb)
    INTO v_cols_meta
    FROM jsonb_array_elements_text(v_columns) c;

    RETURN v_result || jsonb_build_object(
        'columns', v_cols_meta, 'groupBy', v_group_by,
        'asOfDate', v_asof, 'knowledgeDate', v_know, 'entityCount', cardinality(v_ids));
END;
$fn$;

NOTIFY pgrst, 'reload schema';
