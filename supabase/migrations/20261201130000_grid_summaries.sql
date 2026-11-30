-- Summary views: group by, totals, several orderings, and drill-through.
--
-- A view can group its records and total its columns (columns[].group and
-- columns[].aggregate in public.entity_views; no table change). reporting.grid
-- already grouped and totalled, but refused a request that shows related
-- records ("each"), which every view uses. What this adds:
--
--   * Group by and totals with "each" lookups. A record with several related
--     records has several rows, so a total counts each record's values once in
--     each group: base fields once per record, a related field once per related
--     record. "recordTotals": true asks for the same without "each".
--     The answer then also carries, per group, "_count" (records) and "_keys"
--     (the group's values as text), and "summary" with the totals of everything
--     matched. A record in two groups is in both, and once in the totals.
--   * Ordering by "_count" as well as by any group field or total, in the order
--     the sort lists them.
--   * A weighted average with no "weightField" uses the attribute's own weight.
--   * "keyFilters": [{ "fields": [...], "keys": [[...], ...] }]. A record is
--     read when it matches one key of every entry; null matches blank. This is
--     how a summary row opens its records. A related entity that only a key
--     filter reads does not add rows.
--   * "alsoPopulations": more sets of population conditions, each of which a
--     record must also match (the filter in use where a summary row was chosen).
--
-- Same as the function after 20261125090000_population_filters.sql and
-- 20261125220000_grid_every_related_record.sql except what is above. It is
-- re-created whole, population filter included: 20261125220000 re-created the
-- grid from a copy without that block, so a database built from these files in
-- order lost population filters until now.

CREATE OR REPLACE FUNCTION reporting.grid(p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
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
    v_pop compliance.rule_conditions[];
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
    v_totals boolean := COALESCE((p_request->>'recordTotals')::boolean, false);
    v_once boolean;              -- totals count each record's values once
    v_keyf jsonb := COALESCE(p_request->'keyFilters', '[]'::jsonb);
    v_sets jsonb;
    v_set jsonb;
    v_key jsonb;
    v_nf int;
    v_any text[];
    v_all text[];
    v_read text[];               -- fields something other than a key filter reads
    v_collapse boolean := false; -- a lookup only key filters read must not add rows
    v_rowkey text := 'b.id';
    v_weight text;
    v_masked text[] := '{}';     -- columns a total reads, taken once per owner
    v_col text;
    v_owner text;
    v_gpart text := '';
    v_gref text := '';
    v_gtext text[] := '{}';
    v_dcols text := '';
    v_tcols text := '';
    v_tot_pairs text[] := ARRAY['''_count'', g.cnt'];
BEGIN
    IF jsonb_typeof(v_keyf) <> 'array' OR jsonb_array_length(v_keyf) > 20 THEN
        RAISE EXCEPTION 'keyFilters is a list of at most 20 entries';
    END IF;
    v_limit :=LEAST(GREATEST(COALESCE((p_request->>'limit')::int, 50), 1), CASE WHEN v_export THEN 100000 ELSE 10000 END);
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
    v_once := (v_each OR v_totals) AND (jsonb_array_length(v_metrics) > 0 OR v_flat);

    -- ---- fields this request touches (builtins excluded) ----
    SELECT COALESCE(array_agg(DISTINCT f), '{}') INTO v_read FROM (
        SELECT jsonb_array_elements_text(v_columns) AS f
        UNION SELECT jsonb_array_elements_text(v_group_by)
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_filters) x
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_sort) x
            WHERE x->>'field' IS DISTINCT FROM '_count'
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_metrics) m WHERE m->>'alias' = x->>'field')
        UNION SELECT x->>'field' FROM jsonb_array_elements(v_metrics) x
        UNION SELECT x->>'weightField' FROM jsonb_array_elements(v_metrics) x
    ) s WHERE f IS NOT NULL;
    SELECT COALESCE(array_agg(DISTINCT f ORDER BY f), '{}') INTO v_fields FROM (
        SELECT unnest(v_read) AS f
        UNION SELECT jsonb_array_elements_text(x->'fields') FROM jsonb_array_elements(v_keyf) x
    ) s WHERE f IS NOT NULL AND f <> ALL (c_builtin);

    v_meta := '{}'::jsonb;
    FOREACH v_field IN ARRAY v_fields LOOP
        v_meta := v_meta || jsonb_build_object(v_field, reporting.field_meta(v_field, v_lk));
    END LOOP;
    -- weight fields needed by default (WEIGHTED_AVG) aggregations, and by a
    -- weighted-average total that names no weight of its own
    SELECT COALESCE(array_agg(DISTINCT s.w), '{}') INTO v_extra FROM (
        SELECT m.value->>'weight' AS w FROM jsonb_each(v_meta) m
        WHERE m.value->>'agg' = 'WEIGHTED_AVG' AND m.key = ANY (v_read)
        UNION
        SELECT v_meta->(x->>'field')->>'weight' FROM jsonb_array_elements(v_metrics) x
        WHERE upper(x->>'agg') = 'WEIGHTED_AVG' AND NULLIF(x->>'weightField', '') IS NULL
    ) s WHERE s.w IS NOT NULL;
    v_read := v_read || v_extra;
    SELECT COALESCE(array_agg(w), '{}') INTO v_extra FROM unnest(v_extra) w WHERE NOT (v_meta ? w);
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

    -- ---- population filter ----
    -- The request's conditions, then each further set: a record must match every set.
    v_sets := jsonb_build_array(COALESCE(p_request->'populationConditions', '[]'::jsonb))
              || CASE WHEN jsonb_typeof(p_request->'alsoPopulations') = 'array' THEN p_request->'alsoPopulations' ELSE '[]'::jsonb END;
    IF jsonb_array_length(v_sets) > 21 THEN RAISE EXCEPTION 'alsoPopulations holds at most 20 sets'; END IF;
    FOR v_set IN SELECT value FROM jsonb_array_elements(v_sets) LOOP
        CONTINUE WHEN jsonb_typeof(v_set) <> 'array' OR jsonb_array_length(v_set) = 0;
        SELECT COALESCE(array_agg(
            jsonb_populate_record(NULL::compliance.rule_conditions,
                jsonb_build_object('applies_to', 'BASE', 'condition_group', 1, 'condition_order', 1,
                                   'logic_operator', 'AND', 'attribute_dimension', '{}'::jsonb, 'compare_dimension', '{}'::jsonb)
                || jsonb_strip_nulls(c) || jsonb_build_object('applies_to', 'BASE'))
            ORDER BY ordinality), ARRAY[]::compliance.rule_conditions[])
          INTO v_pop
        FROM jsonb_array_elements(v_set) WITH ORDINALITY AS t(c, ordinality)
        WHERE NULLIF(c ->> 'attribute_code', '') IS NOT NULL;
        IF cardinality(v_pop) > 0 THEN
            SELECT COALESCE(array_agg(e ORDER BY ord), '{}') INTO v_ids
            FROM unnest(v_ids) WITH ORDINALITY AS u(e, ord)
            WHERE compliance.entity_matches_condition_set(u.e, v_pop, 'BASE', v_asof, v_know, 'GOLDEN');
        END IF;
    END LOOP;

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
            -- Expanded so a key filter can match any of its records; the rows
            -- collapse again unless something else shows them.
            IF EXISTS (SELECT 1 FROM unnest(v_read) f
                       WHERE left(f, char_length(v_item->>'alias') + 1) = (v_item->>'alias') || '.') THEN
                v_rowkey := v_rowkey || format(', b.xk%s', k);
            ELSE
                v_collapse := true;
            END IF;
        END IF;
        IF v_once AND v_shown THEN
            v_xcols := v_xcols || format(', max(lk%1$s.rid::text) AS xo%1$s', k);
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

    -- ---- key filters: records matching one of each entry's keys ----
    FOR v_item IN SELECT value FROM jsonb_array_elements(v_keyf) LOOP
        IF jsonb_typeof(v_item->'fields') IS DISTINCT FROM 'array' OR jsonb_typeof(v_item->'keys') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'Each key filter needs fields and keys';
        END IF;
        v_nf := jsonb_array_length(v_item->'fields');
        IF v_nf = 0 OR jsonb_array_length(v_item->'keys') NOT BETWEEN 1 AND 1000 THEN
            RAISE EXCEPTION 'Each key filter needs fields and between 1 and 1000 keys';
        END IF;
        v_any := '{}';
        FOR v_key IN SELECT value FROM jsonb_array_elements(v_item->'keys') LOOP
            IF jsonb_typeof(v_key) <> 'array' THEN RAISE EXCEPTION 'Each key filter key is a list'; END IF;
            IF jsonb_array_length(v_key) <> v_nf THEN RAISE EXCEPTION 'Each key filter key needs one value per field'; END IF;
            v_all := '{}';
            FOR i IN 0..v_nf - 1 LOOP
                v_field := v_item->'fields'->>i;
                v_expr := reporting.col_expr(v_field, v_codes);
                v_all := v_all || CASE WHEN jsonb_typeof(v_key->i) = 'null' THEN v_expr || ' IS NULL'
                    ELSE format('%s = %s', v_expr, reporting.lit(v_key->i, reporting.col_kind(v_field, v_meta))) END;
            END LOOP;
            v_any := v_any || ('(' || array_to_string(v_all, ' AND ') || ')');
        END LOOP;
        v_where := v_where || ' AND (' || array_to_string(v_any, ' OR ') || ')';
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
            SELECT %s * FROM base b WHERE %s %s
        )
    $q$, v_lkctes, v_xcols || v_pivot, v_joins, v_xgroup,
         CASE WHEN v_collapse THEN format('DISTINCT ON (%s)', v_rowkey) ELSE '' END,
         v_where,
         CASE WHEN v_collapse THEN 'ORDER BY ' || v_rowkey ELSE '' END);

    v_mode := CASE
        WHEN jsonb_array_length(v_metrics) > 0 OR v_flat THEN 'aggregate'
        WHEN v_n > 0 AND v_l < v_n THEN 'groups'
        ELSE 'rows' END;
    IF v_each AND v_mode = 'groups' THEN
        RAISE EXCEPTION 'A lookup with each cannot be expanded group by group; ask for totals instead';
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

    ELSIF v_once THEN
        -- Totals over rows that repeat a record: each value is read on one row of
        -- its owner (the record, or the related record it belongs to) per group.
        v_pairs := '{}';
        FOR i IN 0..v_n - 1 LOOP
            v_field := v_group_by->>i;
            v_expr := reporting.col_expr(v_field, v_codes);
            v_gsel := v_gsel || format('%s AS g%s, ', v_expr, i + 1);
            v_gpart := v_gpart || v_expr || ', ';
            v_gref := v_gref || format('b.g%s, ', i + 1);
            v_gtext := v_gtext || format('g.g%s::text', i + 1);
            v_pairs := v_pairs || format('%L, g.g%s', v_field, i + 1);
        END LOOP;
        v_pairs := v_pairs || ARRAY['''_count'', g.cnt',
            format('''_keys'', jsonb_build_array(%s)', array_to_string(v_gtext, ', '))];

        FOR j IN 0..jsonb_array_length(v_metrics) - 1 LOOP
            v_item := v_metrics->j;
            v_field := v_item->>'field';
            v_agg := upper(COALESCE(v_item->>'agg', 'NONE'));
            IF v_field = 'entity_id' AND v_agg = 'COUNT' THEN v_agg := 'COUNT_DISTINCT'; END IF;
            v_weight := CASE WHEN v_agg = 'WEIGHTED_AVG'
                             THEN COALESCE(NULLIF(v_item->>'weightField', ''), v_meta->v_field->>'weight') END;
            IF v_weight IS NOT NULL AND v_field IS NOT NULL
               AND (CASE WHEN position('.' in v_weight) > 0 THEN split_part(v_weight, '.', 1) ELSE '' END)
                   <> (CASE WHEN position('.' in v_field) > 0 THEN split_part(v_field, '.', 1) ELSE '' END) THEN
                RAISE EXCEPTION 'Metric %: the weight must belong to the same record as the value', COALESCE(v_item->>'alias', j::text);
            END IF;
            v_expr := reporting.agg_sql(v_field, v_agg, v_weight, NULL, v_codes, v_meta, true);
            IF v_expr IS NULL THEN RAISE EXCEPTION 'Metric % is not computable', COALESCE(v_item->>'alias', j::text); END IF;
            v_msel := v_msel || format(', %s AS m%s', v_expr, j + 1);
            v_pairs := v_pairs || format('%L, g.m%s', COALESCE(v_item->>'alias', 'metric_' || (j + 1)), j + 1);
            v_tot_pairs := v_tot_pairs || format('%L, g.m%s', COALESCE(v_item->>'alias', 'metric_' || (j + 1)), j + 1);
            FOREACH v_col IN ARRAY ARRAY[v_field, v_weight] LOOP
                IF v_col IS NOT NULL AND v_col <> 'entity_id' AND NOT (v_col = ANY (v_masked)) THEN
                    v_masked := v_masked || v_col;
                END IF;
            END LOOP;
        END LOOP;

        FOREACH v_col IN ARRAY v_masked LOOP
            v_owner := CASE WHEN position('.' in v_col) = 0 THEN 'b.id'
                            ELSE format('b.xo%s', array_position(v_laliases, split_part(v_col, '.', 1)) - 1) END;
            v_expr := reporting.col_expr(v_col, v_codes);  -- b.cN, or b.<builtin>
            v_dcols := v_dcols || format(', CASE WHEN row_number() OVER (PARTITION BY %s%s) = 1 THEN %s END AS %s',
                                         v_gpart, v_owner, v_expr, substr(v_expr, 3));
            v_tcols := v_tcols || format(', CASE WHEN row_number() OVER (PARTITION BY %s) = 1 THEN %s END AS %s',
                                         v_owner, v_expr, substr(v_expr, 3));
        END LOOP;

        FOR v_item IN SELECT value FROM jsonb_array_elements(v_sort) LOOP
            v_dir := CASE WHEN lower(v_item->>'dir') = 'desc' THEN 'DESC' ELSE 'ASC' END;
            IF v_item->>'field' = '_count' THEN v_aorder := v_aorder || format('g.cnt %s, ', v_dir); END IF;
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
            , dd AS (SELECT %1$s b.id%2$s FROM filt b)
            , grp AS (SELECT %3$s count(DISTINCT b.id) AS cnt %4$s FROM dd b %5$s)
            , gpage AS (
                SELECT g.*, row_number() OVER (ORDER BY %6$s) AS rn
                FROM grp g ORDER BY rn LIMIT $6 OFFSET $7)
            , dt AS (SELECT b.id%7$s FROM filt b)
            , tot AS (SELECT count(DISTINCT b.id) AS cnt %4$s FROM dt b)
            SELECT jsonb_build_object(
                'mode', 'aggregate',
                'total', (SELECT count(*) FROM grp),
                'matched', (SELECT cnt FROM tot),
                'rows', COALESCE((SELECT jsonb_agg(%8$s ORDER BY g.rn) FROM gpage g), '[]'::jsonb),
                'summary', (SELECT %9$s FROM tot g))
        $q$, v_gsel, v_dcols, v_gref, v_msel,
             CASE WHEN v_n > 0 THEN 'GROUP BY ' || (SELECT string_agg(x::text, ', ') FROM generate_series(1, v_n) x) ELSE '' END,
             v_aorder, v_tcols, reporting.obj_sql(v_pairs), reporting.obj_sql(v_tot_pairs));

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
            v_expr := reporting.agg_sql(v_item->>'field', v_item->>'agg',
                CASE WHEN upper(v_item->>'agg') = 'WEIGHTED_AVG'
                     THEN COALESCE(NULLIF(v_item->>'weightField', ''), v_meta->(v_item->>'field')->>'weight') END,
                NULL, v_codes, v_meta, true);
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
$function$
;

NOTIFY pgrst, 'reload schema';
