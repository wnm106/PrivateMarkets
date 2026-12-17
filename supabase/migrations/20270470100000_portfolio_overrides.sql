-- Portfolio overrides: a manager's own value for a record's attribute, in one portfolio.
--
-- Some attributes are open to manager discretion (a borrower's Moody's industry is the one this was
-- built for). The global value stays what the data sources say; a CLO's manager can say "in this
-- portfolio, this issuer counts as Healthcare". The override applies to that one portfolio, from a date,
-- with a reason and who set it, and the compliance engine reads it exactly where it reads the global value:
--
--   compliance.group_membership   which group each position falls in (every concentration test)
--   compliance.clo_diversity_rows the diversity score's industries and obligor groups
--
-- so a test, a pro forma, a buy's capacity and every report built on them agree. Nothing else changes: with
-- no override both functions return what they returned before.
--
--   metadata_register.override_attributes  the attributes open to override (records, in supabase/seed)
--   compliance.portfolio_overrides         the overrides, kept as known (valid and system time), so a past
--                                          As Of or Knowledge date reads the override that stood then
--   compliance.override_text / position_overrides   the readers the two functions above call
--   public.set_portfolio_override / clear_portfolio_override   the writers, as the caller (row security)
--
-- An override is read only from the golden value. A reading pinned to one named source (a reconciliation)
-- sees that source's own value, so a source can still be compared with what it said.
-- Not covered: eligibility conditions that filter positions by the attribute, and reads of other records
-- of the attribute by the assistant outside the CLO surface, which still show the global value.

-- ---------------------------------------------------------------------------
-- 1. Which attributes are open to override
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS metadata_register.override_attributes (
  attribute_id UUID PRIMARY KEY REFERENCES metadata_register.attribute_register(id) ON DELETE CASCADE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
COMMENT ON TABLE metadata_register.override_attributes IS
  'The attributes a manager may override per portfolio (manager discretion). A row opens an attribute to portfolio overrides; the value must be on the attribute''s reference list when it has one.';
ALTER TABLE metadata_register.override_attributes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS override_attributes_read ON metadata_register.override_attributes;
CREATE POLICY override_attributes_read ON metadata_register.override_attributes FOR SELECT TO authenticated USING (true);
REVOKE ALL ON metadata_register.override_attributes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON metadata_register.override_attributes TO authenticated;
GRANT ALL ON metadata_register.override_attributes TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The overrides
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS compliance.portfolio_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  fund_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
  entity_id UUID NOT NULL REFERENCES entity_instances.master_entities(id) ON DELETE CASCADE,
  attribute_id UUID NOT NULL REFERENCES metadata_register.attribute_register(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  reason TEXT NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL DEFAULT DATE '9999-12-31',
  system_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  system_to TIMESTAMPTZ NOT NULL DEFAULT '9999-12-31 23:59:59',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  ended_by_name TEXT,
  CONSTRAINT portfolio_overrides_value CHECK (length(btrim(value)) BETWEEN 1 AND 200),
  CONSTRAINT portfolio_overrides_reason CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  CONSTRAINT portfolio_overrides_valid CHECK (valid_from <= valid_to)
);
COMMENT ON TABLE compliance.portfolio_overrides IS
  'A manager''s value for one record''s attribute in one portfolio, over a valid period, kept as known: a row ended in system time is history, not deleted.';
COMMENT ON COLUMN compliance.portfolio_overrides.fund_id IS 'The portfolio the override applies to. No other portfolio sees it.';
COMMENT ON COLUMN compliance.portfolio_overrides.entity_id IS 'The record whose attribute is overridden (an issuer for its industry).';

-- The overrides in force for an attribute and portfolio.
CREATE INDEX IF NOT EXISTS idx_portfolio_overrides_read ON compliance.portfolio_overrides (attribute_id, fund_id, entity_id);
CREATE INDEX IF NOT EXISTS idx_portfolio_overrides_fund ON compliance.portfolio_overrides (fund_id) WHERE system_to = '9999-12-31 23:59:59';
-- One value per record and attribute in a portfolio at a time.
CREATE UNIQUE INDEX IF NOT EXISTS uq_portfolio_overrides_now ON compliance.portfolio_overrides (fund_id, entity_id, attribute_id, valid_from) WHERE system_to = '9999-12-31 23:59:59';

ALTER TABLE compliance.portfolio_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS portfolio_overrides_select ON compliance.portfolio_overrides;
DROP POLICY IF EXISTS portfolio_overrides_insert ON compliance.portfolio_overrides;
DROP POLICY IF EXISTS portfolio_overrides_update ON compliance.portfolio_overrides;
CREATE POLICY portfolio_overrides_select ON compliance.portfolio_overrides
  FOR SELECT TO authenticated USING (client_id IN (SELECT tenancy.current_client_ids()));
CREATE POLICY portfolio_overrides_insert ON compliance.portfolio_overrides
  FOR INSERT TO authenticated WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()) AND created_by = auth.uid());
-- A row is only ever ended (system_to), never edited or deleted, so the history stays.
CREATE POLICY portfolio_overrides_update ON compliance.portfolio_overrides
  FOR UPDATE TO authenticated USING (client_id IN (SELECT tenancy.current_client_ids()))
  WITH CHECK (client_id IN (SELECT tenancy.current_client_ids()));
REVOKE ALL ON compliance.portfolio_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON compliance.portfolio_overrides TO authenticated;
GRANT ALL ON compliance.portfolio_overrides TO service_role;

-- A change to either table changes test results, so kept answers follow them.
SELECT kept.watch('compliance.portfolio_overrides');
SELECT kept.watch('metadata_register.override_attributes');

-- ---------------------------------------------------------------------------
-- 3. The readers
-- ---------------------------------------------------------------------------
-- The portfolio's override for one record's attribute, or null. Only a golden reading sees it.
CREATE OR REPLACE FUNCTION compliance.override_text(
  p_fund_id UUID, p_entity_id UUID, p_attribute_code TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ, p_source VARCHAR DEFAULT NULL
) RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT po.value
  FROM compliance.portfolio_overrides po
  JOIN metadata_register.attribute_register ar ON ar.id = po.attribute_id
  WHERE (p_source IS NULL OR p_source = 'GOLDEN')
    AND po.fund_id = p_fund_id
    AND po.entity_id = p_entity_id
    AND ar.attribute_code = p_attribute_code
    AND po.valid_from <= p_as_of AND po.valid_to >= p_as_of
    AND po.system_from <= p_knowledge AND po.system_to > p_knowledge
  ORDER BY po.valid_from DESC
  LIMIT 1
$$;
COMMENT ON FUNCTION compliance.override_text(UUID, UUID, TEXT, DATE, TIMESTAMPTZ, VARCHAR) IS
  'The value a portfolio''s manager has set for one record''s attribute, as of a date and as known then; null when there is none or the reading is pinned to one source.';

-- The same for the positions of a portfolio: for each position, the override on the record (subject)
-- it reaches. The portfolio is the one the position is held in. p_as_of and p_knowledge pick the override;
-- p_link_as_of and p_link_knowledge pick the position's link to its portfolio.
CREATE OR REPLACE FUNCTION compliance.position_overrides(
  p_base_ids UUID[], p_attribute_code TEXT, p_as_of DATE, p_knowledge TIMESTAMPTZ,
  p_link_as_of DATE, p_link_knowledge TIMESTAMPTZ, p_source VARCHAR DEFAULT NULL
) RETURNS TABLE (base_id UUID, subject_id UUID, val TEXT)
LANGUAGE sql
STABLE
AS $$
  -- The portfolio a position is held in comes from the shared relationship reader (a position is the parent of
  -- its POSITION_FUND link and the portfolio its child).
  SELECT DISTINCT ON (b.base, po.entity_id) b.base, po.entity_id, po.value
  FROM unnest(COALESCE(p_base_ids, '{}'::UUID[])) AS b(base)
  CROSS JOIN LATERAL compliance.walk_relationship(ARRAY[b.base], 'POSITION_FUND', 'DOWN', FALSE, p_link_as_of, p_link_knowledge) w
  JOIN compliance.portfolio_overrides po ON po.fund_id = w.entity_id
  JOIN metadata_register.attribute_register ar ON ar.id = po.attribute_id AND ar.attribute_code = p_attribute_code
  WHERE (p_source IS NULL OR p_source = 'GOLDEN')
    AND po.valid_from <= p_as_of AND po.valid_to >= p_as_of
    AND po.system_from <= p_knowledge AND po.system_to > p_knowledge
  ORDER BY b.base, po.entity_id, po.valid_from DESC
$$;
COMMENT ON FUNCTION compliance.position_overrides(UUID[], TEXT, DATE, TIMESTAMPTZ, DATE, TIMESTAMPTZ, VARCHAR) IS
  'For each position, the manager override on the record it reaches, in the portfolio the position is held in. Empty when no portfolio has an override for the attribute.';

REVOKE ALL ON FUNCTION compliance.override_text(UUID, UUID, TEXT, DATE, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION compliance.position_overrides(UUID[], TEXT, DATE, TIMESTAMPTZ, DATE, TIMESTAMPTZ, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION compliance.override_text(UUID, UUID, TEXT, DATE, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION compliance.position_overrides(UUID[], TEXT, DATE, TIMESTAMPTZ, DATE, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. The two interpreters read them
-- ---------------------------------------------------------------------------
-- Each is as it was left (20261120203000_compliance_group_bulk, 20270310100000_clo_diversity_tie_break)
-- with the override read beside the global value.

CREATE OR REPLACE FUNCTION compliance.group_membership(
    p_base_ids UUID[],
    p_path JSONB,
    p_attribute VARCHAR,
    p_dimension JSONB,
    p_as_of DATE,
    p_knowledge TIMESTAMPTZ,
    p_source VARCHAR
) RETURNS TABLE (base_id UUID, group_key TEXT, subject_id UUID)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_dim RECORD;
    v_hop JSONB;
    v_recursive BOOLEAN := FALSE;
    v_base UUID;
    v_subject UUID;
    v_walked UUID[];
    v_key TEXT;
    v_over TEXT;
    v_origins UUID[];
    v_currents UUID[];
    v_next_origins UUID[];
    v_next_currents UUID[];
BEGIN
    IF p_base_ids IS NULL OR cardinality(p_base_ids) = 0 THEN
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(p_path, '[]'::jsonb)) AS hop
        WHERE COALESCE((hop->>'recursive')::BOOLEAN, FALSE)
    ) INTO v_recursive;

    IF v_recursive THEN
        SELECT * INTO v_dim FROM compliance.resolve_dimension(p_as_of, p_knowledge, p_source, COALESCE(p_dimension, '{}'::jsonb));
        FOREACH v_base IN ARRAY p_base_ids LOOP
            v_subject := NULL;
            v_key := NULL;
            IF p_path IS NULL OR jsonb_array_length(p_path) = 0 THEN
                v_subject := v_base;
            ELSE
                v_walked := compliance.walk_path(ARRAY[v_base], p_path, p_as_of, p_knowledge);
                IF v_walked IS NOT NULL AND array_length(v_walked, 1) IS NOT NULL THEN
                    v_subject := v_walked[1];
                END IF;
            END IF;
            IF v_subject IS NOT NULL THEN
                v_key := compliance.get_text_value(v_subject, p_attribute, v_dim.o_as_of, v_dim.o_knowledge, v_dim.o_source);
                -- A manager's override for this portfolio replaces the global value.
                SELECT o.val INTO v_over
                FROM compliance.position_overrides(ARRAY[v_base], p_attribute, v_dim.o_as_of, v_dim.o_knowledge, p_as_of, p_knowledge, v_dim.o_source) o
                WHERE o.subject_id = v_subject;
                v_key := COALESCE(v_over, v_key);
            END IF;
            base_id := v_base;
            group_key := COALESCE(v_key, '__UNASSIGNED__');
            subject_id := v_subject;
            RETURN NEXT;
        END LOOP;
        RETURN;
    END IF;

    v_origins := p_base_ids;
    v_currents := p_base_ids;

    IF p_path IS NOT NULL AND jsonb_typeof(p_path) = 'array' AND jsonb_array_length(p_path) > 0 THEN
        FOR v_hop IN SELECT value FROM jsonb_array_elements(p_path) LOOP
            IF COALESCE(v_hop->>'direction', 'UP') = 'DOWN' THEN
                SELECT array_agg(picked.origin), array_agg(picked.current)
                INTO v_next_origins, v_next_currents
                FROM (
                    SELECT DISTINCT ON (s.origin) s.origin, er.child_entity_id AS current
                    FROM unnest(v_origins, v_currents) AS s(origin, current)
                    JOIN entity_instances.entity_relationships er ON er.parent_entity_id = s.current
                    WHERE er.relationship_code = v_hop->>'relationship_code'
                      AND er.valid_from <= p_as_of AND er.valid_to >= p_as_of
                      AND er.system_from <= p_knowledge AND er.system_to >= p_knowledge
                    ORDER BY s.origin, er.child_entity_id
                ) AS picked;
            ELSE
                SELECT array_agg(picked.origin), array_agg(picked.current)
                INTO v_next_origins, v_next_currents
                FROM (
                    SELECT DISTINCT ON (s.origin) s.origin, er.parent_entity_id AS current
                    FROM unnest(v_origins, v_currents) AS s(origin, current)
                    JOIN entity_instances.entity_relationships er ON er.child_entity_id = s.current
                    WHERE er.relationship_code = v_hop->>'relationship_code'
                      AND er.valid_from <= p_as_of AND er.valid_to >= p_as_of
                      AND er.system_from <= p_knowledge AND er.system_to >= p_knowledge
                    ORDER BY s.origin, er.parent_entity_id
                ) AS picked;
            END IF;
            v_origins := COALESCE(v_next_origins, '{}'::UUID[]);
            v_currents := COALESCE(v_next_currents, '{}'::UUID[]);
        END LOOP;
    END IF;

    SELECT * INTO v_dim FROM compliance.resolve_dimension(p_as_of, p_knowledge, p_source, COALESCE(p_dimension, '{}'::jsonb));

    RETURN QUERY
    WITH linked AS (
        SELECT s.origin, s.current
        FROM unnest(v_origins, v_currents) AS s(origin, current)
    ),
    subjects AS (
        SELECT array_agg(DISTINCT current) AS ids FROM linked
    ),
    vals AS (
        SELECT t.entity_id, t.val
        FROM subjects s
        CROSS JOIN LATERAL compliance.text_values(s.ids, p_attribute, v_dim.o_as_of, v_dim.o_knowledge, v_dim.o_source) t
    )
    SELECT h.origin, COALESCE(o.val, v.val, '__UNASSIGNED__'), h.current
    FROM linked h
    LEFT JOIN vals v ON v.entity_id = h.current
    LEFT JOIN compliance.position_overrides(p_base_ids, p_attribute, v_dim.o_as_of, v_dim.o_knowledge, p_as_of, p_knowledge, v_dim.o_source) o
           ON o.base_id = h.origin AND o.subject_id = h.current
    UNION ALL
    SELECT missing.id, '__UNASSIGNED__', NULL::UUID
    FROM unnest(p_base_ids) AS missing(id)
    WHERE NOT EXISTS (SELECT 1 FROM linked h WHERE h.origin = missing.id);
END;
$$;

COMMENT ON FUNCTION compliance.group_membership(UUID[], JSONB, VARCHAR, JSONB, DATE, TIMESTAMPTZ, VARCHAR) IS
    'Which group each position belongs to. One relationship pass and one attribute read for the set, with no temporary tables, so a read-only score can call it. A portfolio''s manager override of the attribute replaces the global value for its positions. A recursive path still walks one position at a time.';

CREATE OR REPLACE FUNCTION compliance.clo_diversity_rows(
    p_anchor_id UUID,
    p_term JSONB,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR,
    p_scenario_code VARCHAR,
    p_ids UUID[] DEFAULT NULL
) RETURNS TABLE (industry TEXT, obligors INTEGER, par NUMERIC, units NUMERIC, score NUMERIC)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_ids UUID[];
    v_weight_attr TEXT := COALESCE(NULLIF(p_term ->> 'weight_attribute', ''), 'FUNDED_PAR_AMOUNT');
    v_industry_attr TEXT := COALESCE(NULLIF(p_term ->> 'attribute', ''), 'MOODYS_INDUSTRY_CODE');
    v_group_attr TEXT := COALESCE(NULLIF(p_term ->> 'group_attribute', ''), 'OBLIGOR_GROUP_ID');
    v_table TEXT := COALESCE(NULLIF(p_term ->> 'table_list', ''), 'MOODYS_DIVERSITY_TABLE');
    v_rd RECORD;
BEGIN
    SELECT * INTO v_rd FROM compliance.resolve_dimension(p_as_of_date, p_knowledge_date, p_source_scope, p_term -> 'dimension');
    v_ids := COALESCE(p_ids, compliance.clo_term_ids(p_anchor_id, p_term -> 'path', p_term -> 'where',
                                                     p_as_of_date, p_knowledge_date, p_source_scope, p_scenario_code));
    IF v_ids IS NULL OR array_length(v_ids, 1) IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    WITH holdings AS (
        SELECT g.entity_id AS holding, g.val AS par
        FROM compliance.get_numeric_values(v_ids, v_weight_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source) g
        WHERE g.val > 0
    ), placed AS (
        -- The obligor each holding is a claim on, and its group and industry.
        SELECT h.holding, h.par, o.obligor
        FROM holdings h
        LEFT JOIN LATERAL (
            SELECT CASE
                WHEN jsonb_typeof(p_term -> 'value_path') = 'array' AND jsonb_array_length(p_term -> 'value_path') > 0
                THEN (compliance.walk_path_flexible(ARRAY[h.holding], p_term -> 'value_path', p_as_of_date, p_knowledge_date))[1]
                ELSE h.holding
            END AS obligor
        ) o ON TRUE
    ), keyed AS (
        SELECT p.par,
               COALESCE(NULLIF(btrim(COALESCE(compliance.override_text(p_anchor_id, p.obligor, v_group_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source),
                                              compliance.get_text_value(p.obligor, v_group_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source))), ''),
                        p.obligor::TEXT, p.holding::TEXT) AS obligor_key,
               NULLIF(btrim(COALESCE(compliance.override_text(p_anchor_id, p.obligor, v_industry_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source),
                                     compliance.get_text_value(p.obligor, v_industry_attr, v_rd.o_as_of, v_rd.o_knowledge, v_rd.o_source))), '') AS industry
        FROM placed p
    ), by_obligor AS (
        -- An obligor group in more than one industry is counted in the industry of most of its par;
        -- on a tie, the first industry code, so the score is the same on every run.
        SELECT k.obligor_key, SUM(k.par) AS par,
               (array_agg(k.industry ORDER BY k.industry IS NULL, k.par DESC, k.industry))[1] AS industry
        FROM keyed k
        GROUP BY k.obligor_key
    ), average AS (
        SELECT SUM(b.par) / NULLIF(COUNT(*), 0) AS par FROM by_obligor b
    ), by_industry AS (
        SELECT b.industry, COUNT(*)::INTEGER AS obligors, SUM(b.par) AS par,
               SUM(LEAST(1, b.par / NULLIF(a.par, 0))) AS units
        FROM by_obligor b CROSS JOIN average a
        GROUP BY b.industry
    ), diversity_table AS (
        SELECT (v.metadata ->> 'units')::NUMERIC AS u, (v.metadata ->> 'score')::NUMERIC AS s
        FROM metadata_register.reference_lists l
        JOIN metadata_register.reference_list_values v ON v.list_id = l.id
        WHERE l.list_code = v_table
          AND v.metadata ? 'units' AND v.metadata ? 'score'
    )
    SELECT i.industry, i.obligors, i.par, i.units,
           CASE
               WHEN i.industry IS NULL OR NOT EXISTS (SELECT 1 FROM diversity_table) THEN 0::NUMERIC
               -- Above the table's last row the last score holds.
               WHEN i.units >= (SELECT MAX(t.u) FROM diversity_table t)
                   THEN (SELECT t.s FROM diversity_table t ORDER BY t.u DESC LIMIT 1)
               ELSE (
                   -- Linear between the rows on either side.
                   SELECT lo.s + CASE WHEN hi.u = lo.u THEN 0 ELSE (i.units - lo.u) / (hi.u - lo.u) * (hi.s - lo.s) END
                   FROM (SELECT t.u, t.s FROM diversity_table t WHERE t.u <= i.units ORDER BY t.u DESC LIMIT 1) lo,
                        (SELECT t.u, t.s FROM diversity_table t WHERE t.u >= i.units ORDER BY t.u ASC LIMIT 1) hi
               )
           END
    FROM by_industry i;
END;
$$;

COMMENT ON FUNCTION compliance.clo_diversity_rows(UUID, JSONB, DATE, TIMESTAMPTZ, VARCHAR, VARCHAR, UUID[]) IS
    'Moody''s diversity score by industry for the holdings a term selects: par by obligor group, units of min(1, par / average obligor par), each industry''s units through the diversity table. A portfolio''s manager override of the industry or the group replaces the global value. The score is the sum of the rows. The one interpreter of the score: the DIVERSITY term kind and the breakdown both read it.';

-- ---------------------------------------------------------------------------
-- 5. The writers
-- ---------------------------------------------------------------------------
-- Set a portfolio's value for a record's attribute from a date. An override already in force from an earlier
-- date is kept up to the day before; one that would overlap is ended. Everything is kept as known.
CREATE OR REPLACE FUNCTION public.set_portfolio_override(
  p_fund_id UUID, p_entity_id UUID, p_attribute_code TEXT, p_value TEXT, p_reason TEXT,
  p_valid_from DATE DEFAULT CURRENT_DATE, p_by_name TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SET search_path = compliance, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
  v_attr UUID;
  v_list TEXT;
  v_client UUID;
  v_value TEXT := btrim(COALESCE(p_value, ''));
  v_reason TEXT := btrim(COALESCE(p_reason, ''));
  v_now TIMESTAMPTZ := clock_timestamp();
  v_id UUID;
BEGIN
  IF v_value = '' THEN RAISE EXCEPTION 'An override needs a value.' USING ERRCODE = '22023'; END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'An override needs a reason.' USING ERRCODE = '22023'; END IF;
  IF p_valid_from IS NULL THEN RAISE EXCEPTION 'An override needs a start date.' USING ERRCODE = '22023'; END IF;

  SELECT ar.id, ar.reference_list_code INTO v_attr, v_list
  FROM metadata_register.attribute_register ar
  JOIN metadata_register.override_attributes oa ON oa.attribute_id = ar.id
  WHERE ar.attribute_code = p_attribute_code;
  IF v_attr IS NULL THEN
    RAISE EXCEPTION '% is not open to overrides.', p_attribute_code USING ERRCODE = '22023';
  END IF;
  IF v_list IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM metadata_register.reference_lists l
    JOIN metadata_register.reference_list_values lv ON lv.list_id = l.id
    WHERE l.list_code = v_list AND lv.value_code = v_value AND lv.is_active IS DISTINCT FROM FALSE
  ) THEN
    RAISE EXCEPTION '% is not a value on the % list.', v_value, v_list USING ERRCODE = '22023';
  END IF;

  SELECT me.client_id INTO v_client FROM entity_instances.master_entities me WHERE me.id = p_fund_id;
  IF v_client IS NULL THEN RAISE EXCEPTION 'That portfolio was not found.' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM entity_instances.master_entities me WHERE me.id = p_entity_id) THEN
    RAISE EXCEPTION 'That record was not found.' USING ERRCODE = '42501';
  END IF;

  -- End every override that reaches this date or later, and keep the earlier part of one that started before it.
  WITH ended AS (
    UPDATE compliance.portfolio_overrides o
       SET system_to = v_now, ended_by_name = p_by_name
     WHERE o.fund_id = p_fund_id AND o.entity_id = p_entity_id AND o.attribute_id = v_attr
       AND o.system_to = '9999-12-31 23:59:59' AND o.valid_to >= p_valid_from AND o.system_from < v_now
    RETURNING o.*
  )
  INSERT INTO compliance.portfolio_overrides
    (client_id, fund_id, entity_id, attribute_id, value, reason, valid_from, valid_to, system_from, created_by, created_by_name)
  SELECT e.client_id, e.fund_id, e.entity_id, e.attribute_id, e.value, e.reason, e.valid_from, p_valid_from - 1, v_now, e.created_by, e.created_by_name
  FROM ended e
  WHERE e.valid_from < p_valid_from;

  INSERT INTO compliance.portfolio_overrides
    (client_id, fund_id, entity_id, attribute_id, value, reason, valid_from, system_from, created_by, created_by_name)
  VALUES (v_client, p_fund_id, p_entity_id, v_attr, v_value, v_reason, p_valid_from, v_now, auth.uid(), p_by_name)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
COMMENT ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) IS
  'Set a portfolio''s value for a record''s attribute from a date, with a reason. Only an attribute in metadata_register.override_attributes, and only a value on its reference list. Runs as the caller, so row security keeps it to their clients.';

-- Take the override off from a date: the portfolio reads the global value again from then. Returns how many
-- overrides it reached.
CREATE OR REPLACE FUNCTION public.clear_portfolio_override(
  p_fund_id UUID, p_entity_id UUID, p_attribute_code TEXT, p_from DATE DEFAULT CURRENT_DATE, p_by_name TEXT DEFAULT NULL
) RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = compliance, metadata_register, entity_instances, public, pg_temp
AS $$
DECLARE
  v_attr UUID;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_n INTEGER;
BEGIN
  SELECT ar.id INTO v_attr FROM metadata_register.attribute_register ar WHERE ar.attribute_code = p_attribute_code;
  IF v_attr IS NULL THEN RAISE EXCEPTION '% is not an attribute.', p_attribute_code USING ERRCODE = '22023'; END IF;

  WITH ended AS (
    UPDATE compliance.portfolio_overrides o
       SET system_to = v_now, ended_by_name = p_by_name
     WHERE o.fund_id = p_fund_id AND o.entity_id = p_entity_id AND o.attribute_id = v_attr
       AND o.system_to = '9999-12-31 23:59:59' AND o.valid_to >= p_from AND o.system_from < v_now
    RETURNING o.*
  ), kept_head AS (
    INSERT INTO compliance.portfolio_overrides
      (client_id, fund_id, entity_id, attribute_id, value, reason, valid_from, valid_to, system_from, created_by, created_by_name)
    SELECT e.client_id, e.fund_id, e.entity_id, e.attribute_id, e.value, e.reason, e.valid_from, p_from - 1, v_now, e.created_by, e.created_by_name
    FROM ended e
    WHERE e.valid_from < p_from
    RETURNING 1
  )
  SELECT count(*)::INTEGER INTO v_n FROM ended;
  RETURN v_n;
END;
$$;
COMMENT ON FUNCTION public.clear_portfolio_override(UUID, UUID, TEXT, DATE, TEXT) IS
  'End a portfolio''s override from a date. Earlier dates keep it; the history is kept as known.';

REVOKE ALL ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.clear_portfolio_override(UUID, UUID, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_portfolio_override(UUID, UUID, TEXT, TEXT, TEXT, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clear_portfolio_override(UUID, UUID, TEXT, DATE, TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
