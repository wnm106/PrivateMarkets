-- Score pro forma legs on their own, without the booked book.
--
-- Why: a CLO's model portfolio (20270300100000_clo_model_portfolio) is scored by the compliance
-- engine as the plan alone: its targets, with none of the fund's booked positions. A pro forma
-- adds legs to the booked book, and a sell (a negative-par leg) cannot stand in for leaving a
-- holding out: several CLO terms read only positive holdings (the diversity score keeps par > 0),
-- so selling a holding by a leg would leave its obligor counted.
--
-- Now compliance.proforma_snapshot_alone scores the legs as the only positions of the fund. It
-- marks the transaction (the setting compliance.legs_alone) for the length of the snapshot, and
-- the gates that decide which positions a run counts leave out every position that is not one
-- of the pro forma's own legs. Records that are not positions (note classes, trustee accounts,
-- the fund itself) are read as always, so coverage tests still read the notes and the principal
-- cash. One check, compliance.legs_alone_ids, used by every gate:
--   * compliance.clo_term_ids              the records a CLO term reads
--   * compliance.without_allocation_locks  the positions a scenario keeps (evaluate_rule)
--   * compliance.scenario_strict_include   strict membership, one record
--   * compliance.include_in_scenario       membership for the other evaluators, one record
-- With the setting off (every run but proforma_snapshot_alone's), each gate returns what it did.
-- compliance.proforma_snapshot is unchanged and stays the one scorer: the alone version calls it.
--
-- clo_term_ids is copied from 20270160100000_compliance_latest_record_filter, which hosted runs,
-- with its two returns of the kept set passed through legs_alone_ids. without_allocation_locks is
-- copied from 20261120203000_compliance_group_bulk, scenario_strict_include from
-- 20261106110000_clo_compliance_engine and include_in_scenario from 20261119200100_hypo_scenarios,
-- each with the one check added first.

-- ============================================================
-- 1. The check
-- ============================================================

CREATE OR REPLACE FUNCTION compliance.legs_alone_ids(
    p_ids UUID[],
    p_scenario_code VARCHAR,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR
) RETURNS UUID[]
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_out UUID[];
BEGIN
    -- Off: every run but a pro forma scored alone.
    IF p_scenario_code IS NULL OR COALESCE(current_setting('compliance.legs_alone', TRUE), '') <> 'on'
       OR p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
        RETURN p_ids;
    END IF;
    -- On: a position counts only when it is one of this pro forma's legs. Other records stay.
    -- A position is a record held in a fund (POSITION_FUND), read through the shared walker.
    WITH legs AS (
        SELECT t.entity_id FROM compliance.text_values(p_ids, 'POSITION_SCENARIO_CODE', p_as_of_date, p_knowledge_date, p_source_scope) t
        WHERE t.val = p_scenario_code
    ), positions AS (
        SELECT k.id FROM unnest(p_ids) AS k(id)
        WHERE NOT EXISTS (SELECT 1 FROM legs l WHERE l.entity_id = k.id)
          AND EXISTS (SELECT 1 FROM compliance.walk_relationship(ARRAY[k.id], 'POSITION_FUND', 'DOWN', FALSE, p_as_of_date, p_knowledge_date))
    )
    SELECT COALESCE(array_agg(k.id ORDER BY k.ord), '{}'::UUID[]) INTO v_out
    FROM unnest(p_ids) WITH ORDINALITY AS k(id, ord)
    WHERE NOT EXISTS (SELECT 1 FROM positions p WHERE p.id = k.id)
       OR EXISTS (SELECT 1 FROM legs l WHERE l.entity_id = k.id);
    RETURN v_out;
END;
$$;

COMMENT ON FUNCTION compliance.legs_alone_ids(UUID[], VARCHAR, DATE, TIMESTAMPTZ, VARCHAR) IS
    'The records a run reads when a pro forma is scored alone (compliance.proforma_snapshot_alone sets compliance.legs_alone): positions only when they are the pro forma''s own legs, every other record as given. With the setting off, the ids as given.';

GRANT EXECUTE ON FUNCTION compliance.legs_alone_ids(UUID[], VARCHAR, DATE, TIMESTAMPTZ, VARCHAR) TO authenticated, service_role;

-- ============================================================
-- 2. The gates
-- ============================================================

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
            -- A latest filter picks from the set rather than testing each
            -- record: keep the records whose date (the filter's attribute, on
            -- the record or along its path) is the latest on or before the As
            -- Of date. A record with no date, or a date after the As Of date,
            -- is left out. Ties are all kept.
            IF lower(COALESCE(v_filter ->> 'op', '')) = 'latest' THEN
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
                ),
                dated AS (
                    SELECT k.id, k.ord, left(btrim(v.val), 10)::DATE AS d
                    FROM unnest(v_ids) WITH ORDINALITY AS k(id, ord)
                    JOIN subj s ON s.origin = k.id
                    JOIN vals v ON v.entity_id = s.subject
                    WHERE btrim(v.val) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
                      AND left(btrim(v.val), 10)::DATE <= p_as_of_date
                )
                SELECT COALESCE(array_agg(d.id ORDER BY d.ord), '{}'::UUID[]) INTO v_ids
                FROM dated d
                WHERE d.d = (SELECT max(x.d) FROM dated x);
                CONTINUE;
            END IF;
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
        RETURN compliance.legs_alone_ids(v_ids, p_scenario_code, p_as_of_date, p_knowledge_date, p_source_scope);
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
    -- Pro forma legs scored on their own (compliance.proforma_snapshot_alone): no booked position.
    RETURN compliance.legs_alone_ids(v_ids, p_scenario_code, p_as_of_date, p_knowledge_date, p_source_scope);
END;
$$;



CREATE OR REPLACE FUNCTION compliance.without_allocation_locks(
    p_ids UUID[],
    p_as_of DATE,
    p_knowledge TIMESTAMPTZ,
    p_source VARCHAR,
    p_scenario VARCHAR DEFAULT NULL
) RETURNS UUID[]
LANGUAGE sql
STABLE
AS $$
    WITH roles AS (
        SELECT t.entity_id, t.val
        FROM compliance.text_values(p_ids, 'POSITION_ALLOCATION_ROLE', p_as_of, p_knowledge, p_source) t
    ),
    codes AS (
        SELECT t.entity_id, t.val
        FROM compliance.text_values(p_ids, 'POSITION_SCENARIO_CODE', p_as_of, p_knowledge, p_source) t
    )
    SELECT compliance.legs_alone_ids(COALESCE(array_agg(e.id), '{}'::UUID[]), p_scenario, p_as_of, p_knowledge, p_source)
    FROM unnest(COALESCE(p_ids, '{}'::UUID[])) AS e(id)
    LEFT JOIN roles r ON r.entity_id = e.id
    LEFT JOIN codes c ON c.entity_id = e.id
    WHERE CASE
        WHEN upper(COALESCE(r.val, '')) = 'LOCK' THEN FALSE
        WHEN c.val IS NULL OR c.val = '' THEN TRUE
        WHEN position('#' IN c.val) > 0 THEN c.val IS NOT DISTINCT FROM p_scenario
        WHEN p_scenario IS NOT NULL
             AND position('#' IN p_scenario) > 0
             AND split_part(p_scenario, '#', 1) = c.val THEN FALSE
        ELSE TRUE
    END;
$$;

CREATE OR REPLACE FUNCTION compliance.scenario_strict_include(
    p_entity_id UUID,
    p_scenario_code VARCHAR,
    p_as_of_date DATE,
    p_knowledge_date TIMESTAMPTZ,
    p_source_scope VARCHAR
) RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_hypo TEXT;
BEGIN
    IF COALESCE(current_setting('compliance.legs_alone', TRUE), '') = 'on' AND p_scenario_code IS NOT NULL THEN
        RETURN p_entity_id = ANY (compliance.legs_alone_ids(ARRAY[p_entity_id], p_scenario_code, p_as_of_date, p_knowledge_date, p_source_scope));
    END IF;
    v_hypo := compliance.get_text_value(p_entity_id, 'POSITION_IS_HYPOTHETICAL', p_as_of_date, p_knowledge_date, p_source_scope);
    IF v_hypo IS NULL OR lower(v_hypo) <> 'true' THEN
        RETURN TRUE;
    END IF;
    RETURN p_scenario_code IS NOT NULL
       AND compliance.get_text_value(p_entity_id, 'POSITION_SCENARIO_CODE', p_as_of_date, p_knowledge_date, p_source_scope)
           IS NOT DISTINCT FROM p_scenario_code;
END;
$$;

CREATE OR REPLACE FUNCTION compliance.include_in_scenario(
    p_entity_id uuid,
    p_scenario_code character varying,
    p_as_of_date date,
    p_knowledge_date timestamp with time zone,
    p_source_scope character varying
) RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_role text;
    v_code text;
BEGIN
    IF COALESCE(current_setting('compliance.legs_alone', TRUE), '') = 'on' AND p_scenario_code IS NOT NULL THEN
        RETURN p_entity_id = ANY (compliance.legs_alone_ids(ARRAY[p_entity_id], p_scenario_code, p_as_of_date, p_knowledge_date, p_source_scope));
    END IF;

    -- A portfolio lock repeats its sleeves. Every other position stays in:
    -- the booked book, proposals already on the fund, and this deal.
    v_role := compliance.get_text_value(p_entity_id, 'POSITION_ALLOCATION_ROLE', p_as_of_date, p_knowledge_date, p_source_scope);
    IF upper(COALESCE(v_role, '')) = 'LOCK' THEN
        RETURN FALSE;
    END IF;

    v_code := compliance.get_text_value(p_entity_id, 'POSITION_SCENARIO_CODE', p_as_of_date, p_knowledge_date, p_source_scope);
    IF v_code IS NULL OR v_code = '' THEN
        RETURN TRUE;
    END IF;

    -- A variant's positions count only in that variant.
    IF position('#' IN v_code) > 0 THEN
        RETURN v_code IS NOT DISTINCT FROM p_scenario_code;
    END IF;

    -- A variant of this deal replaces the deal's saved proposals.
    IF p_scenario_code IS NOT NULL
       AND position('#' IN p_scenario_code) > 0
       AND split_part(p_scenario_code, '#', 1) = v_code THEN
        RETURN FALSE;
    END IF;

    RETURN TRUE;
END;
$$;

-- ============================================================
-- 3. Scoring legs alone
-- ============================================================

CREATE OR REPLACE FUNCTION compliance.proforma_snapshot_alone(
    p_anchor_entity_id uuid,
    p_legs jsonb,
    p_as_of_date date DEFAULT CURRENT_DATE,
    p_knowledge_date timestamp with time zone DEFAULT now(),
    p_source_scope character varying DEFAULT NULL,
    p_rule_codes text[] DEFAULT NULL
)
RETURNS TABLE(rule_code character varying, rule_name character varying, group_by_value text, limit_direction character varying, numerator_value numeric, denominator_value numeric, computed_value numeric, soft_limit_value numeric, hard_limit_value numeric, status character varying, result_unit character varying, error_message text)
LANGUAGE plpgsql
VOLATILE
SET search_path TO 'compliance', 'pg_temp'
AS $$
BEGIN
    -- With no legs the snapshot would score the booked book, which is not what was asked.
    IF p_legs IS NULL OR jsonb_typeof(p_legs) IS DISTINCT FROM 'array' OR jsonb_array_length(p_legs) = 0 THEN
        RAISE EXCEPTION 'Scoring legs alone needs at least one leg';
    END IF;
    PERFORM set_config('compliance.legs_alone', 'on', TRUE);
    BEGIN
        RETURN QUERY SELECT * FROM compliance.proforma_snapshot(
            p_anchor_entity_id, p_legs, p_as_of_date, p_knowledge_date, p_source_scope, p_rule_codes);
    EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('compliance.legs_alone', 'off', TRUE);
        RAISE;
    END;
    PERFORM set_config('compliance.legs_alone', 'off', TRUE);
END;
$$;

COMMENT ON FUNCTION compliance.proforma_snapshot_alone(uuid, jsonb, date, timestamptz, varchar, text[]) IS
    'compliance.proforma_snapshot with the legs as the fund''s only positions: no booked position counts. Records that are not positions (notes, accounts) are read as always. A CLO''s model portfolio is scored this way.';

REVOKE ALL ON FUNCTION compliance.proforma_snapshot_alone(uuid, jsonb, date, timestamptz, varchar, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION compliance.proforma_snapshot_alone(uuid, jsonb, date, timestamptz, varchar, text[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
