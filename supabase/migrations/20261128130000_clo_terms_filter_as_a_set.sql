-- CLO terms filter their records as a set.
--
-- Why: compliance.clo_term_ids kept a record only after
-- clo_filters_match and scenario_strict_include said yes to it, one record at a
-- time. Each filter walked from the record to its subject (a position to its
-- security) and read one value, and the strict check read the hypothetical flag,
-- again per record. A CLO with 49 positions spent about 170ms on that for every
-- term, and runs about 40 rules of up to 6 terms each, so one pro forma of
-- Granite Peak CLO 2023-1 took 5s as the backend and 7.5s signed in. The
-- signed-in limit is 8s, so the CLO surface's tests and its Opportunities tab
-- timed out. wavg_term_rows walked each record to its value subject the same way.
--
-- Now:
--   * compliance.walk_each walks a set of records along a path in one query per
--     hop and returns every subject each record reaches. Each record falls back
--     to the reverse direction on its own, as walk_path_flexible does for one
--     record, so links stored either way are read the same.
--   * compliance.clo_filter_holds is the one comparison a filter makes.
--     clo_filters_match and clo_term_ids both call it.
--   * clo_term_ids applies each filter to the whole set: one walk, one read of
--     the attribute, one comparison per record. The strict check reads the
--     hypothetical flag (and the scenario code, for those flagged) once.
--   * wavg_term_rows finds every record's value subject with walk_each, and reads
--     a YEARS_TO_DATE term's dates in one read.
--
-- Results do not change: a filter's subject is still the first one the walk
-- reaches by id (walk_path_flexible returns them sorted, and callers took [1]),
-- a missing value still takes the filter's default, and a recursive path is
-- still walked one record at a time by walk_path_flexible.

-- ---------------------------------------------------------------------------
-- 1. The comparison a filter makes
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.clo_filter_holds(
    p_filter JSONB,
    p_actual TEXT,
    p_expected TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_op TEXT := lower(COALESCE(p_filter ->> 'op', 'equals'));
    v_ok BOOLEAN := FALSE;
    v_a NUMERIC;
    v_b NUMERIC;
    v_da DATE;
    v_db DATE;
BEGIN
    IF v_op = 'equals' THEN
        v_ok := p_actual IS NOT NULL AND lower(p_actual) = lower(p_expected);
    ELSIF v_op = 'not_equals' THEN
        v_ok := p_actual IS NULL OR lower(p_actual) <> lower(p_expected);
    ELSIF v_op = 'in' THEN
        v_ok := p_actual IS NOT NULL AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(p_filter -> 'value') x WHERE lower(x) = lower(p_actual)
        );
    ELSIF v_op = 'not_in' THEN
        v_ok := p_actual IS NULL OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(p_filter -> 'value') x WHERE lower(x) = lower(p_actual)
        );
    ELSIF v_op = 'is_null' THEN
        v_ok := p_actual IS NULL;
    ELSIF v_op = 'is_not_null' THEN
        v_ok := p_actual IS NOT NULL;
    ELSIF v_op IN ('lt', 'lte', 'gt', 'gte') THEN
        BEGIN
            v_a := p_actual::NUMERIC;
            v_b := p_expected::NUMERIC;
            v_ok := CASE v_op
                WHEN 'lt' THEN v_a < v_b
                WHEN 'lte' THEN v_a <= v_b
                WHEN 'gt' THEN v_a > v_b
                ELSE v_a >= v_b
            END;
        EXCEPTION WHEN OTHERS THEN
            BEGIN
                v_da := p_actual::DATE;
                v_db := p_expected::DATE;
                v_ok := CASE v_op
                    WHEN 'lt' THEN v_da < v_db
                    WHEN 'lte' THEN v_da <= v_db
                    WHEN 'gt' THEN v_da > v_db
                    ELSE v_da >= v_db
                END;
            EXCEPTION WHEN OTHERS THEN
                v_ok := FALSE;
            END;
        END;
    END IF;
    RETURN COALESCE(v_ok, FALSE);
END;
$$;

-- What a filter compares against: its value, or an attribute of the anchor.
CREATE OR REPLACE FUNCTION compliance.clo_filter_expected(
    p_filter JSONB,
    p_anchor_id UUID,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR
) RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_cmp UUID[];
BEGIN
    -- value_attribute compares against an attribute of the anchor (for
    -- example an asset maturity against the CLO stated maturity).
    IF NOT (p_filter ? 'value_attribute') THEN
        RETURN p_filter ->> 'value';
    END IF;
    IF p_anchor_id IS NULL THEN
        RETURN NULL;
    END IF;
    v_cmp := compliance.walk_path_flexible(
        ARRAY[p_anchor_id], COALESCE(p_filter -> 'value_path', '[]'::JSONB),
        p_as_of_date, p_knowledge_date);
    IF v_cmp IS NULL OR array_length(v_cmp, 1) IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN compliance.get_text_value(v_cmp[1], p_filter ->> 'value_attribute',
                                     p_as_of_date, p_knowledge_date, p_source_scope);
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Walk a set of records, keeping track of where each one started
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.hop_each(
    p_origins UUID[],
    p_currents UUID[],
    p_relationship_code VARCHAR,
    p_up BOOLEAN,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ
) RETURNS TABLE(origin UUID, subject UUID)
LANGUAGE sql
STABLE
SET search_path = compliance, entity_instances, pg_temp
AS $$
    SELECT s.o, er.parent_entity_id
    FROM unnest(p_origins, p_currents) AS s(o, c)
    JOIN entity_instances.entity_relationships er ON er.child_entity_id = s.c
    WHERE p_up
      AND er.relationship_code = p_relationship_code
      AND er.valid_from <= p_as_of_date AND er.valid_to >= p_as_of_date
      AND er.system_from <= p_knowledge_date AND er.system_to >= p_knowledge_date
    UNION
    SELECT s.o, er.child_entity_id
    FROM unnest(p_origins, p_currents) AS s(o, c)
    JOIN entity_instances.entity_relationships er ON er.parent_entity_id = s.c
    WHERE NOT p_up
      AND er.relationship_code = p_relationship_code
      AND er.valid_from <= p_as_of_date AND er.valid_to >= p_as_of_date
      AND er.system_from <= p_knowledge_date AND er.system_to >= p_knowledge_date
$$;

-- Every subject each record reaches along the path: walk_path_flexible run for
-- each record, in one query per hop. A record with no link in a hop's direction
-- tries the other direction, as walk_path_flexible does for one record.
CREATE OR REPLACE FUNCTION compliance.walk_each(
    p_ids UUID[],
    p_path JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ
) RETURNS TABLE(origin UUID, subject UUID)
LANGUAGE plpgsql
STABLE
SET search_path = compliance, entity_instances, pg_temp
AS $$
DECLARE
    v_hop JSONB;
    v_up BOOLEAN;
    v_o UUID[];
    v_c UUID[];
    v_fo UUID[];
    v_fc UUID[];
    v_mo UUID[];
    v_mc UUID[];
    v_ro UUID[];
    v_rc UUID[];
BEGIN
    IF p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
        RETURN;
    END IF;
    IF p_path IS NULL OR jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) = 0 THEN
        RETURN QUERY SELECT DISTINCT e, e FROM unnest(p_ids) AS e;
        RETURN;
    END IF;
    -- A recursive hop is walked record by record, exactly as before.
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_path) AS hop
        WHERE COALESCE((hop ->> 'recursive')::BOOLEAN, FALSE)
    ) THEN
        RETURN QUERY
        SELECT DISTINCT e, s
        FROM unnest(p_ids) AS e
        CROSS JOIN LATERAL unnest(compliance.walk_path_flexible(ARRAY[e], p_path, p_as_of_date, p_knowledge_date)) AS s;
        RETURN;
    END IF;

    SELECT array_agg(e), array_agg(e) INTO v_o, v_c
    FROM (SELECT DISTINCT e FROM unnest(p_ids) AS e) d;

    FOR v_hop IN SELECT value FROM jsonb_array_elements(p_path) LOOP
        IF v_o IS NULL OR array_length(v_o, 1) IS NULL THEN
            RETURN;
        END IF;
        v_up := COALESCE(v_hop ->> 'direction', 'UP') = 'UP';

        SELECT array_agg(h.origin), array_agg(h.subject) INTO v_fo, v_fc
        FROM compliance.hop_each(v_o, v_c, v_hop ->> 'relationship_code', v_up, p_as_of_date, p_knowledge_date) h;

        -- Records that reached nothing try the other direction.
        SELECT array_agg(s.o), array_agg(s.c) INTO v_mo, v_mc
        FROM unnest(v_o, v_c) AS s(o, c)
        WHERE NOT (s.o = ANY (COALESCE(v_fo, '{}'::UUID[])));
        v_ro := NULL;
        v_rc := NULL;
        IF v_mo IS NOT NULL THEN
            SELECT array_agg(h.origin), array_agg(h.subject) INTO v_ro, v_rc
            FROM compliance.hop_each(v_mo, v_mc, v_hop ->> 'relationship_code', NOT v_up, p_as_of_date, p_knowledge_date) h;
        END IF;

        v_o := COALESCE(v_fo, '{}'::UUID[]) || COALESCE(v_ro, '{}'::UUID[]);
        v_c := COALESCE(v_fc, '{}'::UUID[]) || COALESCE(v_rc, '{}'::UUID[]);
    END LOOP;

    RETURN QUERY SELECT DISTINCT s.o, s.c FROM unnest(v_o, v_c) AS s(o, c);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Filters: one record (kept for any caller), and a set
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.clo_filters_match(
    p_entity_id UUID,
    p_filters JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_anchor_id UUID DEFAULT NULL::UUID
) RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_filter JSONB;
    v_subjects UUID[];
    v_actual TEXT;
BEGIN
    IF p_filters IS NULL OR jsonb_typeof(p_filters) IS DISTINCT FROM 'array' THEN
        RETURN TRUE;
    END IF;

    FOR v_filter IN SELECT * FROM jsonb_array_elements(p_filters) LOOP
        IF v_filter ? 'path' AND jsonb_array_length(v_filter -> 'path') > 0 THEN
            v_subjects := compliance.walk_path_flexible(ARRAY[p_entity_id], v_filter -> 'path', p_as_of_date, p_knowledge_date);
        ELSE
            v_subjects := ARRAY[p_entity_id];
        END IF;

        v_actual := NULL;
        IF v_subjects IS NOT NULL AND array_length(v_subjects, 1) IS NOT NULL THEN
            v_actual := compliance.get_text_value(v_subjects[1], v_filter ->> 'attribute', p_as_of_date, p_knowledge_date, p_source_scope);
        END IF;
        IF v_actual IS NULL AND v_filter ? 'default' THEN
            v_actual := v_filter ->> 'default';
        END IF;

        IF NOT compliance.clo_filter_holds(
            v_filter, v_actual,
            compliance.clo_filter_expected(v_filter, p_anchor_id, p_as_of_date, p_knowledge_date, p_source_scope)
        ) THEN
            RETURN FALSE;
        END IF;
    END LOOP;

    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION compliance.clo_term_ids(
    p_anchor_id UUID,
    p_path JSONB,
    p_where JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR
) RETURNS UUID[]
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_ids UUID[];
    v_filter JSONB;
    v_expected TEXT;
    v_flagged UUID[];
    v_ours UUID[];
BEGIN
    IF p_path IS NULL OR jsonb_typeof(p_path) IS DISTINCT FROM 'array' OR jsonb_array_length(p_path) = 0 THEN
        v_ids := ARRAY[p_anchor_id];
    ELSE
        v_ids := compliance.walk_path_flexible(ARRAY[p_anchor_id], p_path, p_as_of_date, p_knowledge_date);
    END IF;

    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN '{}'::UUID[];
    END IF;

    -- Each filter over the whole set: walk to each record's subject (the
    -- first by id), read the attribute once, compare.
    IF p_where IS NOT NULL AND jsonb_typeof(p_where) = 'array' THEN
        FOR v_filter IN SELECT * FROM jsonb_array_elements(p_where) LOOP
            EXIT WHEN array_length(v_ids, 1) IS NULL;
            v_expected := compliance.clo_filter_expected(v_filter, p_anchor_id, p_as_of_date, p_knowledge_date, p_source_scope);

            WITH subj AS (
                SELECT w.origin, (array_agg(w.subject ORDER BY w.subject))[1] AS subject
                FROM compliance.walk_each(
                    v_ids,
                    CASE WHEN v_filter ? 'path' THEN v_filter -> 'path' ELSE '[]'::JSONB END,
                    p_as_of_date, p_knowledge_date) w
                GROUP BY w.origin
            ),
            vals AS (
                SELECT DISTINCT ON (t.entity_id) t.entity_id, t.val
                FROM compliance.text_values(
                    ARRAY(SELECT DISTINCT s.subject FROM subj s),
                    v_filter ->> 'attribute', p_as_of_date, p_knowledge_date, p_source_scope) t
            )
            SELECT COALESCE(array_agg(k.id ORDER BY k.ord), '{}'::UUID[]) INTO v_ids
            FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
            LEFT JOIN subj s ON s.origin = k.id
            LEFT JOIN vals v ON v.entity_id = s.subject
            WHERE compliance.clo_filter_holds(v_filter, COALESCE(v.val, v_filter ->> 'default'), v_expected);
        END LOOP;
    END IF;

    IF array_length(v_ids, 1) IS NULL THEN
        RETURN '{}'::UUID[];
    END IF;

    -- scenario_strict_include over the set: a hypothetical position counts
    -- only in its own scenario.
    SELECT array_agg(t.entity_id) INTO v_flagged
    FROM compliance.text_values(v_ids, 'POSITION_IS_HYPOTHETICAL', p_as_of_date, p_knowledge_date, p_source_scope) t
    WHERE lower(t.val) = 'true';
    IF v_flagged IS NULL THEN
        RETURN v_ids;
    END IF;
    IF p_scenario_code IS NOT NULL THEN
        SELECT array_agg(t.entity_id) INTO v_ours
        FROM compliance.text_values(v_flagged, 'POSITION_SCENARIO_CODE', p_as_of_date, p_knowledge_date, p_source_scope) t
        WHERE t.val = p_scenario_code;
        SELECT array_agg(f) INTO v_flagged
        FROM unnest(v_flagged) AS f
        WHERE NOT (f = ANY (COALESCE(v_ours, '{}'::UUID[])));
    END IF;
    SELECT COALESCE(array_agg(k.id ORDER BY k.ord), '{}'::UUID[]) INTO v_ids
    FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
    WHERE NOT (k.id = ANY (COALESCE(v_flagged, '{}'::UUID[])));
    RETURN v_ids;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Weighted averages find each record's value subject as a set
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.wavg_term_rows(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR,
    p_ids UUID[] DEFAULT NULL::UUID[]
) RETURNS TABLE(entity_id UUID, subject_id UUID, weight NUMERIC, value NUMERIC)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_attr TEXT := p_term ->> 'attribute';
    v_ids UUID[];
    v_weights JSONB;
    v_subject_of JSONB := '{}'::JSONB;
    v_subject_vals JSONB;
    v_subject_texts JSONB;
    v_base UUID;
    v_subject UUID;
    v_w NUMERIC;
    v_v NUMERIC;
    v_text TEXT;
    v_subjects UUID[];
    v_years BOOLEAN := upper(COALESCE(p_term ->> 'transform', '')) = 'YEARS_TO_DATE';
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := COALESCE(p_ids, compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code));
    IF array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    SELECT COALESCE(jsonb_object_agg(g.entity_id::TEXT, g.val), '{}'::JSONB) INTO v_weights
    FROM compliance.get_numeric_values(v_ids, p_term ->> 'weight_attribute', p_as_of_date, p_knowledge_date, p_source_scope) g
    WHERE g.val IS NOT NULL;

    -- Which entity holds the value for each weighted entity: the first by id
    -- that the value path reaches.
    SELECT COALESCE(jsonb_object_agg(x.origin::TEXT, x.subject::TEXT), '{}'::JSONB) INTO v_subject_of
    FROM (
        SELECT w.origin, (array_agg(w.subject ORDER BY w.subject))[1] AS subject
        FROM compliance.walk_each(
            v_ids,
            CASE WHEN p_term ? 'value_path' THEN p_term -> 'value_path' ELSE '[]'::JSONB END,
            p_as_of_date, p_knowledge_date) w
        GROUP BY w.origin
    ) x;

    SELECT array_agg(DISTINCT t.x::UUID) INTO v_subjects
    FROM jsonb_each_text(v_subject_of) AS t(k, x);

    IF v_years THEN
        SELECT COALESCE(jsonb_object_agg(t.entity_id::TEXT, t.val), '{}'::JSONB) INTO v_subject_texts
        FROM (
            SELECT DISTINCT ON (tv.entity_id) tv.entity_id, tv.val
            FROM compliance.text_values(COALESCE(v_subjects, '{}'::UUID[]), v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) tv
        ) t
        WHERE t.val IS NOT NULL;
    ELSE
        SELECT COALESCE(jsonb_object_agg(g.entity_id::TEXT, g.val), '{}'::JSONB) INTO v_subject_vals
        FROM compliance.get_numeric_values(COALESCE(v_subjects, '{}'::UUID[]), v_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g
        WHERE g.val IS NOT NULL;
    END IF;

    FOR v_base IN SELECT unnest(v_ids) LOOP
        v_w := NULLIF(v_weights ->> v_base::TEXT, '')::NUMERIC;
        v_subject := NULLIF(v_subject_of ->> v_base::TEXT, '')::UUID;
        IF v_w IS NULL OR v_subject IS NULL THEN
            CONTINUE;
        END IF;

        v_v := NULL;
        IF v_years THEN
            v_text := v_subject_texts ->> v_subject::TEXT;
            IF v_text IS NOT NULL THEN
                BEGIN
                    v_v := GREATEST((v_text::DATE - p_as_of_date)::NUMERIC / 365.25, 0);
                EXCEPTION WHEN OTHERS THEN
                    v_v := NULL;
                END;
            END IF;
        ELSE
            v_v := NULLIF(v_subject_vals ->> v_subject::TEXT, '')::NUMERIC;
        END IF;

        IF v_v IS NULL THEN
            CONTINUE;
        END IF;
        entity_id := v_base;
        subject_id := v_subject;
        weight := v_w;
        value := v_v;
        RETURN NEXT;
    END LOOP;
END;
$$;
