-- Compliance follows the data: a write to anything a rule reads marks the results it touches
-- stale, and queues a scoped run for exactly those results.
--
-- Until now a result went stale only in the sense that rule_stale_watermarks (20261218140000)
-- could say "something this rule reads changed for this client after the run". It could not say
-- which records, which dates, or whether a run already covered the change. This adds:
--
--   compliance.rule_read_index   what each rule reads: attribute + the relationship path from the
--                                anchor to the record that holds it. Built from the rule's own
--                                definition (versions, conditions, measure lines), never by hand.
--   compliance.rule_hop_index    each hop of those paths, so a change to a relationship is found too.
--   compliance.rule_watch_state  a fingerprint of each rule's definition; a changed one marks the
--                                whole rule dirty. Also the widest as-of offset its dimensions read.
--   compliance.dirty_scopes      the stale set: (client, rule, anchor, as-of date). anchor NULL =
--                                every anchor of the rule. One row per scope however many writes.
--   compliance.watch_cursors     how far each client's values and relationships have been read.
--
--   compliance.detect_changes()  reads new values and relationships since the cursors, works out the
--                                anchors they reach (the rule's path walked backwards) and the as-of
--                                dates they affect, and marks only the results that exist (plus today).
--   compliance.drain_dirty()     after a quiet period, queues one compliance.evaluate per
--                                (client, rule, as-of) with the anchors; a finished run clears only
--                                what was dirtied before it was claimed.
--   public.job_run_compliance_watch()  the scheduled job: detect, then drain.
--   compliance.dirty_results()   what the compliance page reads to flag a result "stale".
--
-- Errs toward over-marking (a path is walked in both directions, an ambiguous attribute location
-- counts in every place it might be), never toward missing a change. docs/COMPLIANCE_WATCH.md.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS compliance.rule_read_index (
    rule_id UUID NOT NULL REFERENCES compliance.rules(id) ON DELETE CASCADE,
    attribute_code TEXT,
    attribute_id UUID,
    path JSONB NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS rule_read_index_key
    ON compliance.rule_read_index (rule_id, COALESCE(attribute_code, ''), path);
CREATE INDEX IF NOT EXISTS rule_read_index_attribute ON compliance.rule_read_index (attribute_id) WHERE attribute_id IS NOT NULL;
COMMENT ON TABLE compliance.rule_read_index IS
    'Each place a rule reads an attribute: the attribute and the path of relationship hops from the rule''s anchor to the record holding it. attribute NULL = the path is only used to decide which records belong.';

CREATE TABLE IF NOT EXISTS compliance.rule_hop_index (
    rule_id UUID NOT NULL REFERENCES compliance.rules(id) ON DELETE CASCADE,
    relationship_code TEXT NOT NULL,
    prefix JSONB NOT NULL,
    PRIMARY KEY (rule_id, relationship_code, prefix)
);
COMMENT ON TABLE compliance.rule_hop_index IS
    'For each relationship a rule walks, the hops before it (from the anchor). A change to such a relationship reaches the anchors found by walking prefix backwards from either end.';

CREATE TABLE IF NOT EXISTS compliance.rule_watch_state (
    rule_id UUID PRIMARY KEY REFERENCES compliance.rules(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    shift_forward INTEGER NOT NULL DEFAULT 0,
    shift_back INTEGER NOT NULL DEFAULT 0,
    refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE compliance.rule_watch_state IS
    'A fingerprint of everything that defines a rule. When it changes the whole rule is dirty. shift_forward/back: days an as-of date can differ from the date of a value the rule reads (dimension offsets).';

CREATE TABLE IF NOT EXISTS compliance.dirty_scopes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    rule_id UUID NOT NULL REFERENCES compliance.rules(id) ON DELETE CASCADE,
    anchor_id UUID REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
    as_of_date DATE NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    first_dirtied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_dirtied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    claimed_job_id UUID,
    claimed_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS dirty_scopes_key
    ON compliance.dirty_scopes (client_id, rule_id, as_of_date, (COALESCE(anchor_id, '00000000-0000-0000-0000-000000000000'::UUID)));
CREATE INDEX IF NOT EXISTS dirty_scopes_claim ON compliance.dirty_scopes (claimed_job_id) WHERE claimed_job_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS dirty_scopes_rule ON compliance.dirty_scopes (rule_id, client_id);
COMMENT ON TABLE compliance.dirty_scopes IS
    'The results known to be out of date: one row per (client, rule, anchor, as-of date); anchor NULL means every anchor of the rule. A row stays until a run claimed after its last change succeeds.';

CREATE TABLE IF NOT EXISTS compliance.watch_cursors (
    client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    feed TEXT NOT NULL CHECK (feed IN ('VALUES', 'RELATIONSHIPS')),
    cursor_at TIMESTAMPTZ NOT NULL,
    cursor_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (client_id, feed)
);
COMMENT ON TABLE compliance.watch_cursors IS 'How far the compliance watch has read each client''s values and relationships: the last row''s created_at and id.';

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['rule_read_index', 'rule_hop_index', 'rule_watch_state', 'dirty_scopes', 'watch_cursors'] LOOP
        EXECUTE format('ALTER TABLE compliance.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON compliance.%I FROM PUBLIC, anon, authenticated', t);
    END LOOP;
END $$;

-- Which results a rule has for an anchor, by as-of date: read by every dirty-marking.
CREATE INDEX IF NOT EXISTS idx_compliance_results_rule_anchor_asof
    ON compliance.rule_evaluation_results (rule_id, anchor_entity_id, as_of_date);

-- ---------------------------------------------------------------------------
-- 2. Small helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.as_path(p JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT CASE WHEN jsonb_typeof(p) = 'array' THEN p ELSE '[]'::jsonb END $$;

-- The relationship path a dimension adds (a condition's operand lives on a related record).
CREATE OR REPLACE FUNCTION compliance.relpath(p_dim JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$ SELECT compliance.as_path(p_dim -> 'relationship_path') $$;

-- The first p_n hops of a path.
CREATE OR REPLACE FUNCTION compliance.path_prefix(p_path JSONB, p_n INTEGER) RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
    SELECT COALESCE(jsonb_agg(t.hop ORDER BY t.ord), '[]'::jsonb)
    FROM jsonb_array_elements(compliance.as_path(p_path)) WITH ORDINALITY AS t(hop, ord)
    WHERE t.ord <= p_n
$$;

-- {forward, back}: how many days later (earlier) than a value's own date a result that reads it can
-- be as of. A dimension that reads one month ago makes a value matter to as-of dates a month later.
-- Rounded up (31/92/366 days); a snap to a period end widens both ways by the period.
CREATE OR REPLACE FUNCTION compliance.dimension_span(p_dim JSONB) RETURNS INTEGER[]
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
    SELECT ARRAY[
        GREATEST(0, -s.days) + s.snap,
        GREATEST(0, s.days) + s.snap
    ]
    FROM (
        SELECT
            round(COALESCE(NULLIF(p_dim ->> 'offset_amount', '')::NUMERIC, 0) * (CASE upper(COALESCE(p_dim ->> 'offset_unit', ''))
                WHEN 'DAY' THEN 1 WHEN 'WEEK' THEN 7 WHEN 'MONTH' THEN 31 WHEN 'QUARTER' THEN 92 WHEN 'YEAR' THEN 366 ELSE 0 END))::INTEGER AS days,
            CASE upper(COALESCE(p_dim ->> 'snap_to', ''))
                WHEN 'MONTH_END' THEN 31 WHEN 'QUARTER_END' THEN 92 WHEN 'YEAR_END' THEN 366 ELSE 0 END AS snap
    ) AS s
$$;

-- ---------------------------------------------------------------------------
-- 3. What a rule reads
-- ---------------------------------------------------------------------------

-- Every (attribute, path from the anchor) a rule reads. Where the engine's own reading is
-- ambiguous (a weight or price on a measure line, a limit attribute, an anchor-sourced denominator)
-- both places count. A NULL attribute is a path used only for membership.
CREATE OR REPLACE FUNCTION compliance.rule_read_paths(p_rule_id UUID)
RETURNS TABLE(attribute_code TEXT, path JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    WITH rv AS (
        SELECT v.* FROM compliance.rule_versions AS v
        WHERE v.rule_id = p_rule_id AND v.system_to = '9999-12-31 23:59:59'
    ),
    ln AS (
        SELECT l.*, rv.id AS version_id FROM rv JOIN compliance.rule_measure_lines AS l ON l.rule_version_id = rv.id
    ),
    reads AS (
        SELECT rv.numerator_attribute_code::TEXT AS a, compliance.as_path(rv.base_rollup_path) AS p FROM rv
        UNION ALL SELECT rv.denominator_attribute_code, compliance.as_path(rv.base_rollup_path) FROM rv
        UNION ALL SELECT rv.denominator_attribute_code, '[]'::JSONB FROM rv
        UNION ALL SELECT rv.group_by_attribute_code, compliance.as_path(rv.base_rollup_path) || compliance.as_path(rv.group_by_path) FROM rv
        UNION ALL SELECT rv.group_by_attribute_code, compliance.as_path(rv.base_rollup_path) FROM rv
        UNION ALL SELECT rv.hard_limit_attribute_code, '[]'::JSONB FROM rv
        UNION ALL SELECT rv.hard_limit_attribute_code, compliance.as_path(rv.base_rollup_path) FROM rv
        UNION ALL SELECT NULL, compliance.as_path(rv.base_rollup_path) FROM rv
        -- Conditions on the rule itself: BASE ones read the base record, ANCHOR ones the anchor.
        UNION ALL
        SELECT c.attribute_code,
               (CASE WHEN c.applies_to = 'ANCHOR' THEN '[]'::JSONB ELSE compliance.as_path(rv.base_rollup_path) END) || compliance.relpath(c.attribute_dimension)
        FROM rv JOIN compliance.rule_conditions AS c ON c.rule_version_id = rv.id WHERE c.measure_line_id IS NULL
        UNION ALL
        SELECT c.compare_attribute_code,
               (CASE WHEN c.applies_to = 'ANCHOR' THEN '[]'::JSONB ELSE compliance.as_path(rv.base_rollup_path) END) || compliance.relpath(c.compare_dimension)
        FROM rv JOIN compliance.rule_conditions AS c ON c.rule_version_id = rv.id WHERE c.measure_line_id IS NULL
        -- Measure lines: a term's own path runs from the anchor; its value may sit one more step on.
        UNION ALL SELECT l.attribute_code, compliance.as_path(l.path) FROM ln AS l
        UNION ALL SELECT l.attribute_code, compliance.as_path(l.path) || compliance.as_path(l.value_path) FROM ln AS l
        UNION ALL SELECT l.weight_attribute_code, compliance.as_path(l.path) FROM ln AS l
        UNION ALL SELECT l.weight_attribute_code, compliance.as_path(l.path) || compliance.as_path(l.value_path) FROM ln AS l
        UNION ALL SELECT l.price_attribute_code, compliance.as_path(l.path) FROM ln AS l
        UNION ALL SELECT l.price_attribute_code, compliance.as_path(l.path) || compliance.as_path(l.value_path) FROM ln AS l
        UNION ALL SELECT l.pct_attribute_code, compliance.as_path(l.pct_path) FROM ln AS l
        UNION ALL SELECT NULL, compliance.as_path(l.path) FROM ln AS l
        UNION ALL SELECT NULL, compliance.as_path(l.total_path) FROM ln AS l
        -- A line's WHERE filters read the record the line reaches; its TOTAL filters the total's records.
        UNION ALL
        SELECT c.attribute_code,
               (CASE WHEN c.filter_role = 'TOTAL' THEN compliance.as_path(COALESCE(l.total_path, l.path)) ELSE compliance.as_path(l.path) END)
                   || compliance.relpath(c.attribute_dimension)
        FROM ln AS l JOIN compliance.rule_conditions AS c ON c.measure_line_id = l.id
        UNION ALL
        SELECT c.compare_attribute_code, compliance.relpath(c.compare_dimension)
        FROM ln AS l JOIN compliance.rule_conditions AS c ON c.measure_line_id = l.id
    )
    SELECT DISTINCT reads.a, reads.p
    FROM reads
    WHERE (reads.a IS NULL AND jsonb_array_length(reads.p) > 0)
       OR (reads.a IS NOT NULL AND btrim(reads.a) <> '');
$$;
COMMENT ON FUNCTION compliance.rule_read_paths(UUID) IS
    'Every attribute a rule reads and the relationship path from its anchor to the record that holds it, from the rule''s open versions, conditions and measure lines. Ambiguous placements count in every place.';

-- Everything that defines what a rule scores and for which records.
CREATE OR REPLACE FUNCTION compliance.rule_fingerprint(p_rule_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT md5(jsonb_build_object(
        'rule', (SELECT to_jsonb(r) - 'updated_at' - 'created_at' - 'created_by' - 'metadata' FROM compliance.rules AS r WHERE r.id = p_rule_id),
        'versions', (SELECT COALESCE(jsonb_agg(to_jsonb(v) - 'created_at' ORDER BY v.id), '[]'::jsonb)
                     FROM compliance.rule_versions AS v WHERE v.rule_id = p_rule_id AND v.system_to = '9999-12-31 23:59:59'),
        'conditions', (SELECT COALESCE(jsonb_agg(to_jsonb(c) - 'created_at' ORDER BY c.id), '[]'::jsonb)
                       FROM compliance.rule_conditions AS c JOIN compliance.rule_versions AS v ON v.id = c.rule_version_id
                       WHERE v.rule_id = p_rule_id AND v.system_to = '9999-12-31 23:59:59'),
        'lines', (SELECT COALESCE(jsonb_agg(to_jsonb(l) - 'created_at' ORDER BY l.id), '[]'::jsonb)
                  FROM compliance.rule_measure_lines AS l JOIN compliance.rule_versions AS v ON v.id = l.rule_version_id
                  WHERE v.rule_id = p_rule_id AND v.system_to = '9999-12-31 23:59:59'),
        'scope', (SELECT COALESCE(jsonb_agg(to_jsonb(s) - 'created_at' - 'created_by' ORDER BY s.id), '[]'::jsonb)
                  FROM compliance.rule_scope_assignments AS s WHERE s.rule_id = p_rule_id),
        'thresholds', (SELECT COALESCE(jsonb_agg(to_jsonb(t) - 'created_at' - 'updated_at' ORDER BY t.id), '[]'::jsonb)
                       FROM compliance.rule_thresholds AS t WHERE t.rule_id = p_rule_id)
    )::TEXT)
$$;
COMMENT ON FUNCTION compliance.rule_fingerprint(UUID) IS
    'A hash of a rule''s definition: versions, conditions, measure lines, scope and thresholds. A change makes every result of the rule stale.';

-- Rebuild the read index for every rule whose definition changed since the last look.
-- changed = the rule was seen before and is active: its results are all stale now.
CREATE OR REPLACE FUNCTION compliance.refresh_rule_read_index()
RETURNS TABLE(rid UUID, changed BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    r RECORD;
    v_fp TEXT;
    v_old TEXT;
    v_fwd INTEGER;
    v_back INTEGER;
BEGIN
    FOR r IN SELECT ru.id, ru.is_active FROM compliance.rules AS ru LOOP
        v_fp := compliance.rule_fingerprint(r.id);
        SELECT s.fingerprint INTO v_old FROM compliance.rule_watch_state AS s WHERE s.rule_id = r.id;
        IF v_old IS NOT NULL AND v_old = v_fp THEN
            CONTINUE;
        END IF;

        DELETE FROM compliance.rule_read_index AS i WHERE i.rule_id = r.id;
        DELETE FROM compliance.rule_hop_index AS h WHERE h.rule_id = r.id;
        IF r.is_active THEN
            INSERT INTO compliance.rule_read_index (rule_id, attribute_code, attribute_id, path)
            SELECT r.id, p.attribute_code, a.id, p.path
            FROM compliance.rule_read_paths(r.id) AS p
            LEFT JOIN metadata_register.attribute_register AS a ON a.attribute_code = p.attribute_code
            ON CONFLICT DO NOTHING;

            INSERT INTO compliance.rule_hop_index (rule_id, relationship_code, prefix)
            SELECT DISTINCT i.rule_id, h.hop ->> 'relationship_code', compliance.path_prefix(i.path, h.ord::INTEGER - 1)
            FROM compliance.rule_read_index AS i
            CROSS JOIN LATERAL jsonb_array_elements(i.path) WITH ORDINALITY AS h(hop, ord)
            WHERE i.rule_id = r.id AND COALESCE(h.hop ->> 'relationship_code', '') <> ''
            ON CONFLICT DO NOTHING;
        END IF;

        SELECT COALESCE(max(x.span[1]), 0), COALESCE(max(x.span[2]), 0) INTO v_fwd, v_back
        FROM (
            SELECT compliance.dimension_span(d.dim) AS span
            FROM (
                SELECT v.numerator_dimension AS dim FROM compliance.rule_versions AS v WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
                UNION ALL SELECT v.denominator_dimension FROM compliance.rule_versions AS v WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
                UNION ALL SELECT v.group_by_dimension FROM compliance.rule_versions AS v WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
                UNION ALL
                SELECT c.attribute_dimension FROM compliance.rule_conditions AS c JOIN compliance.rule_versions AS v ON v.id = c.rule_version_id
                WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
                UNION ALL
                SELECT c.compare_dimension FROM compliance.rule_conditions AS c JOIN compliance.rule_versions AS v ON v.id = c.rule_version_id
                WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
                UNION ALL
                SELECT l.dimension FROM compliance.rule_measure_lines AS l JOIN compliance.rule_versions AS v ON v.id = l.rule_version_id
                WHERE v.rule_id = r.id AND v.system_to = '9999-12-31 23:59:59'
            ) AS d
            WHERE d.dim IS NOT NULL AND d.dim <> '{}'::JSONB
        ) AS x;

        INSERT INTO compliance.rule_watch_state (rule_id, fingerprint, shift_forward, shift_back, refreshed_at)
        VALUES (r.id, v_fp, v_fwd, v_back, NOW())
        ON CONFLICT (rule_id) DO UPDATE
        SET fingerprint = EXCLUDED.fingerprint, shift_forward = EXCLUDED.shift_forward,
            shift_back = EXCLUDED.shift_back, refreshed_at = EXCLUDED.refreshed_at;

        rid := r.id;
        changed := v_old IS NOT NULL AND r.is_active;
        RETURN NEXT;
    END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. From a changed record to the anchors it reaches
-- ---------------------------------------------------------------------------

-- The rule's path (anchor to the record holding the value), walked backwards from the changed
-- records. Each hop is followed in both directions and a recursive hop to a fixpoint, so it can
-- reach more anchors than the engine does, never fewer. Only anchors of p_anchor_domain are returned.
CREATE OR REPLACE FUNCTION compliance.reach_anchors(p_entities UUID[], p_path JSONB, p_anchor_domain TEXT)
RETURNS TABLE(from_id UUID, anchor_id UUID)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = compliance, entity_instances, pg_temp
AS $$
DECLARE
    v_n INTEGER;
    v_i INTEGER;
    v_hop JSONB;
    v_code TEXT;
    v_rec BOOLEAN;
    v_o UUID[];
    v_c UUID[];
    v_no UUID[];
    v_nc UUID[];
    v_guard INTEGER;
BEGIN
    IF p_entities IS NULL OR cardinality(p_entities) = 0 THEN
        RETURN;
    END IF;
    SELECT array_agg(e), array_agg(e) INTO v_o, v_c FROM (SELECT DISTINCT e FROM unnest(p_entities) AS e) AS d;
    v_n := CASE WHEN jsonb_typeof(p_path) = 'array' THEN jsonb_array_length(p_path) ELSE 0 END;

    FOR v_i IN REVERSE v_n..1 LOOP
        v_hop := p_path -> (v_i - 1);
        v_code := v_hop ->> 'relationship_code';
        v_rec := COALESCE((v_hop ->> 'recursive')::BOOLEAN, FALSE);
        v_guard := 0;
        LOOP
            v_guard := v_guard + 1;
            SELECT array_agg(x.o), array_agg(x.c) INTO v_no, v_nc
            FROM (
                SELECT s.o, er.parent_entity_id AS c
                FROM unnest(v_o, v_c) AS s(o, c)
                JOIN entity_instances.entity_relationships AS er ON er.child_entity_id = s.c
                WHERE er.relationship_code = v_code AND er.system_to = '9999-12-31 23:59:59'
                UNION
                SELECT s.o, er.child_entity_id
                FROM unnest(v_o, v_c) AS s(o, c)
                JOIN entity_instances.entity_relationships AS er ON er.parent_entity_id = s.c
                WHERE er.relationship_code = v_code AND er.system_to = '9999-12-31 23:59:59'
                UNION
                SELECT s.o, s.c FROM unnest(v_o, v_c) AS s(o, c) WHERE v_rec
            ) AS x;
            IF v_no IS NULL THEN
                RETURN;
            END IF;
            -- A recursive hop repeats until it reaches nothing new.
            IF v_rec AND cardinality(v_no) > cardinality(v_o) AND v_guard < 12 THEN
                v_o := v_no;
                v_c := v_nc;
                CONTINUE;
            END IF;
            v_o := v_no;
            v_c := v_nc;
            EXIT;
        END LOOP;
    END LOOP;

    RETURN QUERY
    SELECT DISTINCT s.o, s.c
    FROM unnest(v_o, v_c) AS s(o, c)
    JOIN entity_instances.master_entities AS m ON m.id = s.c
    WHERE upper(m.domain_code) = upper(p_anchor_domain);
END;
$$;
COMMENT ON FUNCTION compliance.reach_anchors(UUID[], JSONB, TEXT) IS
    'The anchors a change to the given records can reach, by walking a rule''s path from anchor to record backwards, each hop both ways. Over-reaches rather than misses.';

-- ---------------------------------------------------------------------------
-- 5. Marking results dirty
-- ---------------------------------------------------------------------------

-- Mark the results of one rule for the given anchors. anchors[i] is affected for values dated
-- from lo[i] to hi[i] (NULL hi: from lo onwards). Only as-of dates that already have a result for the
-- anchor are marked, plus today when the range reaches it and the anchor has any result.
CREATE OR REPLACE FUNCTION compliance.mark_dirty(
    p_rule_id UUID,
    p_client_id UUID,
    p_anchors UUID[],
    p_lo DATE[],
    p_hi DATE[],
    p_reason TEXT
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_fwd INTEGER := 0;
    v_back INTEGER := 0;
    v_n INTEGER;
BEGIN
    IF p_anchors IS NULL OR cardinality(p_anchors) = 0 THEN
        RETURN 0;
    END IF;
    SELECT s.shift_forward, s.shift_back INTO v_fwd, v_back FROM compliance.rule_watch_state AS s WHERE s.rule_id = p_rule_id;
    v_fwd := COALESCE(v_fwd, 0);
    v_back := COALESCE(v_back, 0);

    WITH h AS (
        SELECT t.a, t.lo - v_back AS lo, CASE WHEN t.hi IS NULL THEN NULL ELSE t.hi + v_fwd END AS hi
        FROM unnest(p_anchors, p_lo, p_hi) AS t(a, lo, hi)
    ),
    pairs AS (
        SELECT r.anchor_entity_id AS anchor_id, r.as_of_date AS as_of
        FROM h
        JOIN compliance.rule_evaluation_results AS r
          ON r.rule_id = p_rule_id AND r.anchor_entity_id = h.a
         AND r.as_of_date >= h.lo AND (h.hi IS NULL OR r.as_of_date <= h.hi)
        GROUP BY r.anchor_entity_id, r.as_of_date
        UNION
        SELECT h.a, CURRENT_DATE
        FROM h
        WHERE h.lo <= CURRENT_DATE AND (h.hi IS NULL OR h.hi >= CURRENT_DATE)
          AND EXISTS (SELECT 1 FROM compliance.rule_evaluation_results AS r WHERE r.rule_id = p_rule_id AND r.anchor_entity_id = h.a)
    )
    INSERT INTO compliance.dirty_scopes (client_id, rule_id, anchor_id, as_of_date, reason)
    SELECT p_client_id, p_rule_id, pairs.anchor_id, pairs.as_of, p_reason FROM pairs
    ON CONFLICT (client_id, rule_id, as_of_date, (COALESCE(anchor_id, '00000000-0000-0000-0000-000000000000'::UUID)))
    DO UPDATE SET last_dirtied_at = clock_timestamp(), reason = EXCLUDED.reason, attempts = 0;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;

-- The rule itself changed: every result it has, for every client that has one, is stale.
CREATE OR REPLACE FUNCTION compliance.mark_rule_dirty(p_rule_id UUID, p_reason TEXT) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    v_n INTEGER;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM compliance.rules AS ru WHERE ru.id = p_rule_id AND ru.is_active) THEN
        RETURN 0;
    END IF;
    INSERT INTO compliance.dirty_scopes (client_id, rule_id, anchor_id, as_of_date, reason)
    SELECT x.client_id, p_rule_id, NULL, x.as_of, p_reason
    FROM (
        SELECT DISTINCT m.client_id, r.as_of_date AS as_of
        FROM compliance.rule_evaluation_results AS r
        JOIN entity_instances.master_entities AS m ON m.id = r.anchor_entity_id
        JOIN compliance.rules AS ru ON ru.id = r.rule_id
        WHERE r.rule_id = p_rule_id AND m.client_id IS NOT NULL AND (ru.client_id IS NULL OR ru.client_id = m.client_id)
        UNION
        SELECT DISTINCT m.client_id, CURRENT_DATE
        FROM compliance.rule_evaluation_results AS r
        JOIN entity_instances.master_entities AS m ON m.id = r.anchor_entity_id
        JOIN compliance.rules AS ru ON ru.id = r.rule_id
        WHERE r.rule_id = p_rule_id AND m.client_id IS NOT NULL AND (ru.client_id IS NULL OR ru.client_id = m.client_id)
    ) AS x
    ON CONFLICT (client_id, rule_id, as_of_date, (COALESCE(anchor_id, '00000000-0000-0000-0000-000000000000'::UUID)))
    DO UPDATE SET last_dirtied_at = clock_timestamp(), reason = EXCLUDED.reason, attempts = 0;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Detect: read what changed since the cursors
-- ---------------------------------------------------------------------------

-- Writes inside a transaction still open when a batch is read are not seen yet and would be skipped
-- by a cursor that moved past them: the scan stops this far short of now.
CREATE OR REPLACE FUNCTION compliance.watch_settle() RETURNS INTERVAL
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT INTERVAL '20 seconds' $$;

CREATE OR REPLACE FUNCTION compliance.detect_changes()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, pg_temp
AS $$
DECLARE
    c_zero CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
    c_max CONSTANT UUID := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    c_batch CONSTANT INTEGER := 5000;
    v_settle TIMESTAMPTZ := clock_timestamp() - compliance.watch_settle();
    v_rule RECORD;
    v_client UUID;
    v_cursor compliance.watch_cursors;
    v_g RECORD;
    v_a UUID[];
    v_lo DATE[];
    v_hi DATE[];
    v_ents UUID[];
    v_count INTEGER;
    v_last_at TIMESTAMPTZ;
    v_last_id UUID;
    v_rules_changed INTEGER := 0;
    v_changes INTEGER := 0;
    v_dirty INTEGER := 0;
BEGIN
    -- 1. A rule whose definition changed: all of its results.
    FOR v_rule IN SELECT * FROM compliance.refresh_rule_read_index() AS f WHERE f.changed LOOP
        v_rules_changed := v_rules_changed + 1;
        v_dirty := v_dirty + compliance.mark_rule_dirty(v_rule.rid, 'RULE_CHANGED');
    END LOOP;

    IF to_regclass('pg_temp.cw_changes') IS NULL THEN
        CREATE TEMP TABLE cw_changes (
            created_at TIMESTAMPTZ, id UUID, entity_id UUID, attribute_id UUID, lo DATE, hi DATE
        ) ON COMMIT DROP;
    END IF;
    IF to_regclass('pg_temp.cw_rel') IS NULL THEN
        CREATE TEMP TABLE cw_rel (
            created_at TIMESTAMPTZ, id UUID, code TEXT, parent_id UUID, child_id UUID, lo DATE, hi DATE
        ) ON COMMIT DROP;
    END IF;

    FOR v_client IN SELECT cl.id FROM tenancy.clients AS cl LOOP
        -- 2. Values written to attributes a rule reads.
        SELECT * INTO v_cursor FROM compliance.watch_cursors AS w WHERE w.client_id = v_client AND w.feed = 'VALUES' FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
            INSERT INTO compliance.watch_cursors (client_id, feed, cursor_at) VALUES (v_client, 'VALUES', v_settle) ON CONFLICT DO NOTHING;
        ELSE
            TRUNCATE cw_changes;
            INSERT INTO cw_changes (created_at, id, entity_id, attribute_id, lo, hi)
            SELECT v.created_at, v.id, v.entity_id, v.attribute_id, v.valid_from,
                   -- This value holds until the same source's next one: results after that are unaffected.
                   (SELECT min(n.valid_from) - 1
                    FROM golden_master.entity_attribute_values AS n
                    WHERE n.entity_id = v.entity_id AND n.attribute_id = v.attribute_id AND n.source_id = v.source_id
                      AND n.valid_from > v.valid_from AND n.system_to = '9999-12-31 23:59:59')
            FROM golden_master.entity_attribute_values AS v
            WHERE v.client_id = v_client
              AND v.created_at IS NOT NULL AND v.created_at <= v_settle
              AND (v.created_at, v.id) > (v_cursor.cursor_at, v_cursor.cursor_id)
              AND v.attribute_id IN (SELECT DISTINCT i.attribute_id FROM compliance.rule_read_index AS i WHERE i.attribute_id IS NOT NULL)
            ORDER BY v.created_at, v.id
            LIMIT c_batch;
            SELECT count(*), max(created_at) INTO v_count, v_last_at FROM cw_changes;
            v_changes := v_changes + v_count;

            FOR v_g IN
                SELECT DISTINCT i.rule_id, i.attribute_id, i.path, ru.anchor_domain_code
                FROM compliance.rule_read_index AS i
                JOIN compliance.rules AS ru ON ru.id = i.rule_id AND ru.is_active AND (ru.client_id IS NULL OR ru.client_id = v_client)
                WHERE i.attribute_id IN (SELECT DISTINCT x.attribute_id FROM cw_changes AS x)
            LOOP
                SELECT array_agg(DISTINCT x.entity_id) INTO v_ents FROM cw_changes AS x WHERE x.attribute_id = v_g.attribute_id;
                SELECT array_agg(h.anchor_id), array_agg(h.lo), array_agg(h.hi) INTO v_a, v_lo, v_hi
                FROM (
                    SELECT ra.anchor_id, min(c.lo) AS lo, CASE WHEN bool_or(c.hi IS NULL) THEN NULL ELSE max(c.hi) END AS hi
                    FROM compliance.reach_anchors(v_ents, v_g.path, v_g.anchor_domain_code) AS ra
                    JOIN cw_changes AS c ON c.attribute_id = v_g.attribute_id AND c.entity_id = ra.from_id
                    GROUP BY ra.anchor_id
                ) AS h;
                v_dirty := v_dirty + compliance.mark_dirty(v_g.rule_id, v_client, v_a, v_lo, v_hi, 'VALUE_CHANGED');
            END LOOP;

            IF v_count >= c_batch THEN
                SELECT x.created_at, x.id INTO v_last_at, v_last_id FROM cw_changes AS x ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
            ELSE
                v_last_at := v_settle;
                v_last_id := c_max;
            END IF;
            UPDATE compliance.watch_cursors SET cursor_at = v_last_at, cursor_id = v_last_id, updated_at = NOW()
            WHERE client_id = v_client AND feed = 'VALUES';
        END IF;

        -- 3. Relationships a rule walks: a position that moves fund changes both funds' results.
        SELECT * INTO v_cursor FROM compliance.watch_cursors AS w WHERE w.client_id = v_client AND w.feed = 'RELATIONSHIPS' FOR UPDATE SKIP LOCKED;
        IF NOT FOUND THEN
            INSERT INTO compliance.watch_cursors (client_id, feed, cursor_at) VALUES (v_client, 'RELATIONSHIPS', v_settle) ON CONFLICT DO NOTHING;
        ELSE
            TRUNCATE cw_rel;
            INSERT INTO cw_rel (created_at, id, code, parent_id, child_id, lo, hi)
            SELECT er.created_at, er.id, er.relationship_code, er.parent_entity_id, er.child_entity_id, er.valid_from,
                   CASE WHEN er.valid_to >= '9999-12-31' THEN NULL ELSE er.valid_to END
            FROM entity_instances.entity_relationships AS er
            JOIN entity_instances.master_entities AS pm ON pm.id = er.parent_entity_id AND pm.client_id = v_client
            WHERE er.created_at IS NOT NULL AND er.created_at <= v_settle
              AND (er.created_at, er.id) > (v_cursor.cursor_at, v_cursor.cursor_id)
              AND er.relationship_code IN (SELECT DISTINCT h.relationship_code FROM compliance.rule_hop_index AS h)
            ORDER BY er.created_at, er.id
            LIMIT c_batch;
            SELECT count(*) INTO v_count FROM cw_rel;
            v_changes := v_changes + v_count;

            FOR v_g IN
                SELECT DISTINCT h.rule_id, h.relationship_code, h.prefix, ru.anchor_domain_code
                FROM compliance.rule_hop_index AS h
                JOIN compliance.rules AS ru ON ru.id = h.rule_id AND ru.is_active AND (ru.client_id IS NULL OR ru.client_id = v_client)
                WHERE h.relationship_code IN (SELECT DISTINCT x.code FROM cw_rel AS x)
            LOOP
                SELECT array_agg(DISTINCT e) INTO v_ents
                FROM (SELECT x.parent_id AS e FROM cw_rel AS x WHERE x.code = v_g.relationship_code
                      UNION SELECT x.child_id FROM cw_rel AS x WHERE x.code = v_g.relationship_code) AS u;
                SELECT array_agg(h.anchor_id), array_agg(h.lo), array_agg(h.hi) INTO v_a, v_lo, v_hi
                FROM (
                    SELECT ra.anchor_id, min(c.lo) AS lo, CASE WHEN bool_or(c.hi IS NULL) THEN NULL ELSE max(c.hi) END AS hi
                    FROM compliance.reach_anchors(v_ents, v_g.prefix, v_g.anchor_domain_code) AS ra
                    JOIN cw_rel AS c ON c.code = v_g.relationship_code AND ra.from_id IN (c.parent_id, c.child_id)
                    GROUP BY ra.anchor_id
                ) AS h;
                v_dirty := v_dirty + compliance.mark_dirty(v_g.rule_id, v_client, v_a, v_lo, v_hi, 'LINK_CHANGED');
            END LOOP;

            IF v_count >= c_batch THEN
                SELECT x.created_at, x.id INTO v_last_at, v_last_id FROM cw_rel AS x ORDER BY x.created_at DESC, x.id DESC LIMIT 1;
            ELSE
                v_last_at := v_settle;
                v_last_id := c_max;
            END IF;
            UPDATE compliance.watch_cursors SET cursor_at = v_last_at, cursor_id = v_last_id, updated_at = NOW()
            WHERE client_id = v_client AND feed = 'RELATIONSHIPS';
        END IF;
    END LOOP;

    RETURN jsonb_build_object('rulesChanged', v_rules_changed, 'changes', v_changes, 'dirty', v_dirty);
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Drain: queue one run per (client, rule, as-of) once the changes settle
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION compliance.drain_dirty(
    p_quiet INTERVAL DEFAULT INTERVAL '30 seconds',
    p_max_wait INTERVAL DEFAULT INTERVAL '5 minutes',
    p_max_attempts INTEGER DEFAULT 5,
    p_max_groups INTEGER DEFAULT 100,
    p_max_anchors INTEGER DEFAULT 500
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, ops, pg_temp
AS $$
DECLARE
    v_cleared INTEGER;
    v_released INTEGER;
    v_g RECORD;
    v_job UUID;
    v_queued INTEGER := 0;
    v_waiting INTEGER := 0;
    v_ids UUID[];
    v_anchors UUID[];
BEGIN
    -- A run that succeeded clears what was dirtied before it was claimed; later changes stay.
    DELETE FROM compliance.dirty_scopes AS d
    USING ops.job_runs AS j
    WHERE j.id = d.claimed_job_id AND j.status = 'SUCCEEDED' AND d.last_dirtied_at <= d.claimed_at;
    GET DIAGNOSTICS v_cleared = ROW_COUNT;

    -- Everything else claimed by a finished (or vanished) run goes back to waiting.
    UPDATE compliance.dirty_scopes AS d
    SET attempts = d.attempts + CASE WHEN j.status IN ('FAILED', 'CANCELLED') THEN 1 ELSE 0 END,
        claimed_job_id = NULL, claimed_at = NULL
    FROM ops.job_runs AS j
    WHERE j.id = d.claimed_job_id AND j.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED');
    GET DIAGNOSTICS v_released = ROW_COUNT;
    UPDATE compliance.dirty_scopes AS d
    SET claimed_job_id = NULL, claimed_at = NULL
    WHERE d.claimed_job_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ops.job_runs AS j WHERE j.id = d.claimed_job_id);

    FOR v_g IN
        SELECT d.client_id, d.rule_id, d.as_of_date, ru.rule_code, ru.anchor_domain_code,
               bool_or(d.anchor_id IS NULL) AS whole,
               array_agg(d.id ORDER BY d.id) AS row_ids,
               array_agg(d.anchor_id ORDER BY d.id) AS anchor_ids
        FROM compliance.dirty_scopes AS d
        JOIN compliance.rules AS ru ON ru.id = d.rule_id AND ru.is_active
        WHERE d.claimed_job_id IS NULL AND d.attempts < p_max_attempts
        GROUP BY d.client_id, d.rule_id, d.as_of_date, ru.rule_code, ru.anchor_domain_code
        HAVING max(d.last_dirtied_at) <= clock_timestamp() - p_quiet
            OR min(d.first_dirtied_at) <= clock_timestamp() - p_max_wait
        ORDER BY min(d.first_dirtied_at)
        LIMIT p_max_groups
    LOOP
        IF v_g.whole THEN
            v_ids := v_g.row_ids;
            v_anchors := NULL;
        ELSE
            v_ids := v_g.row_ids[1:p_max_anchors];
            v_anchors := v_g.anchor_ids[1:p_max_anchors];
        END IF;

        v_job := NULL;
        INSERT INTO ops.job_runs (client_id, job_type, payload, max_attempts, dedupe_key)
        VALUES (
            v_g.client_id, 'compliance.evaluate',
            jsonb_build_object(
                'ruleCodes', jsonb_build_array(v_g.rule_code),
                'asOfDate', v_g.as_of_date,
                'reason', 'data changed',
                'targets', jsonb_build_array(
                    CASE WHEN v_g.whole THEN jsonb_build_object('domainCode', v_g.anchor_domain_code)
                         ELSE jsonb_build_object('domainCode', v_g.anchor_domain_code, 'entityIds', to_jsonb(v_anchors)) END)
            ),
            3,
            'compliance-dirty:' || v_g.client_id::TEXT || ':' || v_g.rule_id::TEXT || ':' || v_g.as_of_date::TEXT
        )
        ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('QUEUED', 'RUNNING') DO NOTHING
        RETURNING id INTO v_job;

        IF v_job IS NULL THEN
            -- A run for this rule and date is queued or working: these anchors go in the next one.
            v_waiting := v_waiting + 1;
            CONTINUE;
        END IF;
        UPDATE compliance.dirty_scopes SET claimed_job_id = v_job, claimed_at = clock_timestamp()
        WHERE id = ANY (v_ids);
        v_queued := v_queued + 1;
    END LOOP;

    RETURN jsonb_build_object(
        'cleared', v_cleared, 'released', v_released, 'queued', v_queued, 'waiting', v_waiting,
        'open', (SELECT count(*) FROM compliance.dirty_scopes),
        'gaveUp', (SELECT count(*) FROM compliance.dirty_scopes WHERE attempts >= p_max_attempts)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.job_run_compliance_watch()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = compliance, ops, pg_temp
AS $$
DECLARE
    v_detect JSONB;
    v_drain JSONB;
BEGIN
    IF NOT ops.is_service_role() THEN
        RAISE EXCEPTION 'Only the worker may run the compliance watch.' USING ERRCODE = '42501';
    END IF;
    v_detect := compliance.detect_changes();
    v_drain := compliance.drain_dirty();
    RETURN jsonb_build_object('detect', v_detect, 'drain', v_drain);
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Reading the stale set
-- ---------------------------------------------------------------------------

-- Which of a client's results are known out of date, for the compliance page. anchor_id NULL =
-- every anchor of that rule on that date.
CREATE OR REPLACE FUNCTION compliance.dirty_results(p_rule_ids UUID[], p_client_id UUID, p_as_of_dates DATE[])
RETURNS TABLE(rule_id UUID, anchor_id UUID, as_of_date DATE, since TIMESTAMPTZ, queued BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT d.rule_id, d.anchor_id, d.as_of_date, d.first_dirtied_at, d.claimed_job_id IS NOT NULL
    FROM compliance.dirty_scopes AS d
    WHERE d.client_id = p_client_id
      AND d.rule_id = ANY (p_rule_ids)
      AND d.as_of_date = ANY (p_as_of_dates);
$$;
COMMENT ON FUNCTION compliance.dirty_results(UUID[], UUID, DATE[]) IS
    'The results of the given rules on the given dates that a change has made stale and a run has not yet replaced. anchor NULL = every anchor.';

-- ---------------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION compliance.rule_read_paths(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.rule_fingerprint(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.refresh_rule_read_index() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.reach_anchors(UUID[], JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.mark_dirty(UUID, UUID, UUID[], DATE[], DATE[], TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.mark_rule_dirty(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.detect_changes() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.drain_dirty(INTERVAL, INTERVAL, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.job_run_compliance_watch() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION compliance.dirty_results(UUID[], UUID, DATE[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION compliance.rule_read_paths(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION compliance.rule_fingerprint(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION compliance.refresh_rule_read_index() TO service_role;
GRANT EXECUTE ON FUNCTION compliance.reach_anchors(UUID[], JSONB, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION compliance.mark_dirty(UUID, UUID, UUID[], DATE[], DATE[], TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION compliance.mark_rule_dirty(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION compliance.detect_changes() TO service_role;
GRANT EXECUTE ON FUNCTION compliance.drain_dirty(INTERVAL, INTERVAL, INTEGER, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.job_run_compliance_watch() TO service_role;
GRANT EXECUTE ON FUNCTION compliance.dirty_results(UUID[], UUID, DATE[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
