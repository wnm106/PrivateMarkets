-- The books keep within the worker's time limit when a run moves a whole year of figures.
--
-- accounting.write_position_figures writes each position's figures for every day they change
-- (golden_master.write_derived_slices, 20261213120000). When a run moves a whole year of a figure, such
-- as accrued interest once a rate arrives, every day's value is ended and written again: about 4,500
-- rows for a 13-position book. Each row went through the source-preference trigger on its own (about
-- 4ms a row), and accounting_write_run did it inside the same statement as the books, so the run took
-- 20 to 40 seconds on hosted, past the 8 second limit the worker's calls run under, and failed.
--
--   1. golden_master.write_derived_slices writes in bulk. What the preference trigger decides for a
--      value that is not the record's current one depends only on the record's current values, so it
--      is the same for every row one call ends or writes. The writer ends the old values in one
--      statement, works the decision out once (golden_master.preference_decision) and writes the new
--      values in one statement, every row stamped with it; then the record's current values take the
--      decision for current values (golden_master.resolve_current_preference), as the trigger left
--      them. Queueing calculations is skipped for an attribute no calculation reads, where it finds
--      nothing to queue. Comparing with the values on file, the parts kept before and after the days
--      written, and the marks made afterwards are as before. On hosted, the same rows and stamps as
--      before (checked against the old writer in a rolled-back transaction), in 5 to 9 seconds
--      instead of 20 to 40.
--   2. accounting.write_position_figures takes the positions to write (all, when none are given).
--   3. accounting_write_run takes p_write_figures (default true, as before). The worker passes false
--      and writes the figures after the books, a few positions a call, through
--      accounting_write_position_figures, so no one call holds a whole book's figures. A failed
--      figures call leaves the books written; the next run writes the figures again from the first
--      day that differs.
--
-- Functions only; no data changes.

-- 1. The writer, in bulk.
CREATE OR REPLACE FUNCTION golden_master.write_derived_slices(p_entity_id uuid, p_attribute_id uuid, p_slices jsonb, p_source_code text DEFAULT 'DERIVED', p_whole boolean DEFAULT FALSE)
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
    v_i INTEGER := 0;
    v_client UUID;
    v_hist_winner UUID;
    v_hist_tier TEXT;
    v_ended JSONB;
    v_current_count INTEGER;
    v_current_id UUID;
    v_quiet BOOLEAN;
BEGIN
    SELECT id, precedence_rank INTO v_source, v_rank
    FROM entity_instances.source_registry
    WHERE source_code = COALESCE(p_source_code, 'DERIVED');

    IF v_source IS NULL THEN
        RAISE EXCEPTION '% source is not registered', COALESCE(p_source_code, 'DERIVED');
    END IF;

    SELECT MIN((slice->>'valid_from')::DATE), MAX((slice->>'valid_to')::DATE)
      INTO v_start, v_end
    FROM jsonb_array_elements(COALESCE(p_slices, '[]'::jsonb)) AS slice;

    IF v_start IS NULL THEN
        RETURN FALSE;
    END IF;

    IF p_whole THEN
        -- The slices are the whole series from this source: compare them with every value on file
        -- from it, and write again from the first slice that differs.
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
          AND eav.system_to = v_open;

        SELECT COALESCE(jsonb_agg(
                   CASE
                       WHEN jsonb_typeof(slice->'text') = 'string' THEN
                           jsonb_build_object('valid_from', (slice->>'valid_from')::DATE, 'valid_to', (slice->>'valid_to')::DATE, 'text', slice->>'text')
                       ELSE
                           jsonb_build_object('valid_from', (slice->>'valid_from')::DATE, 'valid_to', (slice->>'valid_to')::DATE, 'value', (slice->>'value')::NUMERIC)
                   END
                   ORDER BY (slice->>'valid_from')::DATE
               ), '[]'::jsonb)
          INTO v_desired
        FROM jsonb_array_elements(p_slices) AS slice
        WHERE jsonb_typeof(slice->'text') = 'string' OR jsonb_typeof(slice->'value') = 'number';

        IF v_before = v_desired THEN
            RETURN FALSE;
        END IF;
        WHILE v_i < jsonb_array_length(v_before) AND v_i < jsonb_array_length(v_desired)
              AND (v_before -> v_i) = (v_desired -> v_i) LOOP
            v_i := v_i + 1;
        END LOOP;
        -- From the first day that differs (LEAST passes over a series that has ended) to the end of time.
        v_start := LEAST((v_before -> v_i ->> 'valid_from')::DATE, (v_desired -> v_i ->> 'valid_from')::DATE);
        v_end := DATE '9999-12-31';
        SELECT COALESCE(jsonb_agg(slice ORDER BY n), '[]'::jsonb) INTO p_slices
        FROM jsonb_array_elements(v_desired) WITH ORDINALITY AS x(slice, n)
        WHERE n > v_i;
    ELSE
    -- A part of the series: the values on file outside the slices' days stay as they are.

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
    END IF;

    -- What the preference trigger works out for a value that is not the record's current one depends
    -- only on the record's current values, which do not change while old values are ended and past
    -- days written. So it is worked out once, as the trigger saw it for each row (after this source's
    -- current value is ended), and every row ended or written takes it. With at most one current value
    -- from this source among those ended, that is the decision now leaving that value out, and the old
    -- values are ended and stamped in one statement; otherwise they are stamped after they are ended.
    v_client := entity_instances.record_client_id(p_entity_id);
    SELECT COUNT(*), MIN(eav.id::TEXT)::UUID INTO v_current_count, v_current_id
    FROM golden_master.entity_attribute_values eav
    WHERE eav.entity_id = p_entity_id AND eav.client_id = v_client AND eav.attribute_id = p_attribute_id
      AND eav.source_id = v_source AND eav.system_to = v_open
      AND eav.valid_to = DATE '9999-12-31' AND eav.valid_from <= v_end;
    IF v_current_count <= 1 THEN
        SELECT d.winner, d.tier INTO v_hist_winner, v_hist_tier
        FROM golden_master.preference_decision(p_entity_id, p_attribute_id, v_current_id, v_source, NULL, FALSE) AS d;
    END IF;

    -- No calculation reads this attribute: queueing calculations for each row written finds nothing
    -- to queue, so it is skipped for this call (golden_master.enqueue_value_change).
    v_quiet := NOT EXISTS (
        SELECT 1 FROM metadata_register.calc_inputs ci
        JOIN metadata_register.calc_definitions cd ON cd.id = ci.calc_definition_id
        JOIN metadata_register.attribute_register ar ON ar.attribute_code = ci.attribute_code
        WHERE ar.id = p_attribute_id AND cd.evaluation_mode = 'MATERIALIZED'
    ) AND COALESCE(current_setting('golden_master.suppress_calc_enqueue', true), '') <> '1';
    IF v_quiet THEN
        PERFORM set_config('golden_master.suppress_calc_enqueue', '1', true);
    END IF;

    PERFORM set_config('golden_master.resolving', '1', true);
    WITH ended AS (
        UPDATE golden_master.entity_attribute_values eav
        SET system_to = v_ts,
            golden_source_id = CASE WHEN v_current_count <= 1 THEN v_hist_winner ELSE eav.golden_source_id END,
            resolution_rule_applied = CASE WHEN v_current_count <= 1 THEN v_hist_tier ELSE eav.resolution_rule_applied END,
            resolved_at = CASE WHEN v_current_count <= 1 THEN now() ELSE eav.resolved_at END
        WHERE eav.entity_id = p_entity_id
          AND eav.client_id = v_client
          AND eav.attribute_id = p_attribute_id
          AND eav.source_id = v_source
          AND eav.system_to = v_open
          AND eav.valid_to >= v_start
          AND eav.valid_from <= v_end
        RETURNING eav.id, eav.valid_from, eav.valid_to, eav.golden_value, eav.golden_value_numeric, eav.precedence_rank
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(e)), '[]'::jsonb) INTO v_ended FROM ended e;

    IF v_current_count > 1 THEN
        SELECT d.winner, d.tier INTO v_hist_winner, v_hist_tier
        FROM golden_master.preference_decision(p_entity_id, p_attribute_id, NULL, v_source, NULL, FALSE) AS d;
        UPDATE golden_master.entity_attribute_values eav
        SET golden_source_id = v_hist_winner, resolution_rule_applied = v_hist_tier, resolved_at = now()
        WHERE eav.client_id = v_client
          AND eav.id IN (SELECT (x->>'id')::UUID FROM jsonb_array_elements(v_ended) x);
    END IF;

    WITH ended AS (
        SELECT x->>'golden_value' AS golden_value, (x->>'golden_value_numeric')::NUMERIC AS golden_value_numeric,
               (x->>'valid_from')::DATE AS valid_from, (x->>'valid_to')::DATE AS valid_to, (x->>'precedence_rank')::INTEGER AS precedence_rank
        FROM jsonb_array_elements(v_ended) x
    ), written AS (
        -- The part of an ended value before the first day written, and after the last.
        SELECT e.golden_value, e.golden_value_numeric, e.valid_from, v_start - 1 AS valid_to, COALESCE(e.precedence_rank, v_rank) AS precedence_rank
        FROM ended e WHERE e.valid_from < v_start
        UNION ALL
        SELECT e.golden_value, e.golden_value_numeric, v_end + 1, e.valid_to, COALESCE(e.precedence_rank, v_rank)
        FROM ended e WHERE e.valid_to > v_end
        UNION ALL
        SELECT CASE WHEN jsonb_typeof(s.slice->'text') = 'string' THEN s.slice->>'text' ELSE ((s.slice->>'value')::NUMERIC)::TEXT END,
               CASE WHEN jsonb_typeof(s.slice->'text') = 'string' THEN NULL ELSE (s.slice->>'value')::NUMERIC END,
               (s.slice->>'valid_from')::DATE, (s.slice->>'valid_to')::DATE, v_rank
        FROM jsonb_array_elements(p_slices) AS s(slice)
        WHERE jsonb_typeof(s.slice->'text') = 'string' OR jsonb_typeof(s.slice->'value') = 'number'
    )
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value, golden_value_numeric,
        valid_from, valid_to, system_from, system_to, precedence_rank, is_manual_override,
        golden_source_id, resolution_rule_applied, resolved_at
    )
    SELECT p_entity_id, v_client, p_attribute_id, v_source, w.golden_value, w.golden_value_numeric,
           w.valid_from, w.valid_to, v_ts, v_open, w.precedence_rank, FALSE,
           v_hist_winner, v_hist_tier, now()
    FROM written w;
    PERFORM set_config('golden_master.resolving', '0', true);

    -- The record's current values, the ones written here among them, take the decision the
    -- trigger would have left on them (golden_master.resolve_current_preference).
    PERFORM golden_master.resolve_current_preference(p_entity_id, p_attribute_id);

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

    IF v_quiet THEN
        PERFORM set_config('golden_master.suppress_calc_enqueue', '0', true);
    END IF;

    RETURN TRUE;
END;
$function$;
REVOKE ALL ON FUNCTION golden_master.write_derived_slices(uuid, uuid, jsonb, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 2. The figures, for the positions given (all, when none are).
DROP FUNCTION IF EXISTS accounting.write_position_figures(UUID, TEXT);
CREATE OR REPLACE FUNCTION accounting.write_position_figures(p_book_id UUID, p_basis_code TEXT, p_position_ids UUID[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_source UUID;
    v_item RECORD;
    v_written INTEGER := 0;
BEGIN
    SELECT id INTO v_source FROM entity_instances.source_registry WHERE source_code = 'ACCOUNTING';
    IF v_source IS NULL OR NOT EXISTS (SELECT 1 FROM accounting.measures) THEN
        RETURN 0;   -- the seed (supabase/seed/accounting_standard.sql) has not been applied
    END IF;

    FOR v_item IN
        WITH measures AS (
            SELECT m.code, m.kind, m.roles, m.role_sign, m.adds_face, a.id AS attribute_id
            FROM accounting.measures m
            JOIN metadata_register.attribute_register a ON a.attribute_code = accounting.measure_attribute(p_basis_code, m.code)
        ), moves AS (
            -- Lines in each measure's roles, on the day each entry belongs to.
            SELECT m.code, l.position_id, accounting.entry_day(e.accounting_date, e.adjusts_date) AS day, SUM(l.amount) * m.role_sign AS amount
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            JOIN measures m ON m.kind = 'BALANCE' AND l.role_code = ANY (m.roles)
            WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.as_known_run IS NULL AND l.position_id IS NOT NULL
              AND (p_position_ids IS NULL OR l.position_id = ANY (p_position_ids))
            GROUP BY m.code, l.position_id, 3, m.role_sign
            UNION ALL
            -- Face moved, on the day it moved.
            SELECT m.code, f.position_id, f.move_date, SUM(f.face)
            FROM accounting.face_moves f
            JOIN measures m ON m.kind = 'BALANCE' AND m.adds_face
            WHERE f.book_id = p_book_id AND f.basis_code = p_basis_code AND f.as_known_run IS NULL
              AND (p_position_ids IS NULL OR f.position_id = ANY (p_position_ids))
            GROUP BY m.code, f.position_id, f.move_date
        ), daily AS (
            SELECT code, position_id, day, SUM(amount) AS amount FROM moves GROUP BY 1, 2, 3
        ), running AS (
            SELECT code, position_id, day, round(SUM(amount) OVER (PARTITION BY code, position_id ORDER BY day), 2) AS value FROM daily
        ), changed AS (
            SELECT *, lag(value) OVER (PARTITION BY code, position_id ORDER BY day) AS prior FROM running
        ), bounded AS (
            SELECT code, position_id, day, value,
                   COALESCE(lead(day) OVER (PARTITION BY code, position_id ORDER BY day) - 1, DATE '9999-12-31') AS until
            FROM changed WHERE prior IS NULL OR prior <> value
        )
        SELECT b.position_id, m.attribute_id,
               jsonb_agg(jsonb_build_object('valid_from', b.day, 'valid_to', b.until, 'value', b.value) ORDER BY b.day) AS slices
        FROM bounded b JOIN measures m ON m.code = b.code
        GROUP BY b.position_id, m.attribute_id
        UNION ALL
        -- The mode each position is kept in, from the coverage in force: its own row, else the book's.
        SELECT p.position_id, m.attribute_id,
               jsonb_build_array(jsonb_build_object('valid_from', c.starts_on, 'valid_to', DATE '9999-12-31', 'text', c.mode))
        FROM (SELECT DISTINCT position_id FROM moves) p
        JOIN measures m ON m.kind = 'MODE'
        CROSS JOIN LATERAL (
            SELECT c.mode, c.starts_on FROM accounting.coverage c
            WHERE c.book_id = p_book_id AND c.basis_code = p_basis_code AND (c.position_id = p.position_id OR c.position_id IS NULL)
            ORDER BY (c.position_id IS NULL), c.set_at DESC LIMIT 1
        ) c
    LOOP
        IF golden_master.write_derived_slices(v_item.position_id, v_item.attribute_id, v_item.slices, 'ACCOUNTING', TRUE) THEN
            v_written := v_written + 1;
        END IF;
    END LOOP;
    RETURN v_written;
END;
$$;
REVOKE ALL ON FUNCTION accounting.write_position_figures(UUID, TEXT, UUID[]) FROM PUBLIC, anon, authenticated, service_role;

-- The worker's call: a few positions' figures, after the books are written.
CREATE OR REPLACE FUNCTION public.accounting_write_position_figures(p_book_id UUID, p_basis_code TEXT, p_position_ids UUID[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.require_service_role();
    IF accounting.client_of(p_book_id) IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    RETURN accounting.write_position_figures(p_book_id, p_basis_code, p_position_ids);
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_write_position_figures(UUID, TEXT, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_write_position_figures(UUID, TEXT, UUID[]) TO service_role;

-- 3. The books, with the figures written in the same call or left to accounting_write_position_figures.
DROP FUNCTION IF EXISTS public.accounting_write_run(UUID, TEXT, DATE, JSONB, UUID);
CREATE OR REPLACE FUNCTION public.accounting_write_run(
    p_book_id UUID,
    p_basis_code TEXT,
    p_locked_through DATE,
    p_run JSONB,
    p_job_run_id UUID DEFAULT NULL,
    p_write_figures BOOLEAN DEFAULT TRUE
)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_client UUID := accounting.client_of(p_book_id);
    v_run UUID;
    v_counts INTEGER[];
    v_replaced_entries INTEGER;
    v_replaced_pnl NUMERIC;
    v_prev_at TIMESTAMPTZ;
    v_old_days JSONB;
    v_new_days JSONB;
    v_restated JSONB := '{}'::JSONB;
BEGIN
    PERFORM accounting.require_service_role();
    IF v_client IS NULL THEN
        RAISE EXCEPTION 'There is no such book.' USING ERRCODE = 'P0002';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('accounting:' || p_book_id::TEXT || ':' || p_basis_code, 0));
    IF accounting.locked_through(p_book_id, p_basis_code) IS DISTINCT FROM p_locked_through THEN
        RAISE EXCEPTION 'A day was locked while the run was working. Run again.' USING ERRCODE = '40001';
    END IF;

    -- The live run this one replaces, and its P&L by the day each entry belongs to.
    SELECT r.finished_at INTO v_prev_at FROM accounting.runs r
    WHERE r.book_id = p_book_id AND r.basis_code = p_basis_code AND r.kind = 'LIVE'
    ORDER BY r.finished_at DESC LIMIT 1;
    SELECT COUNT(*) INTO v_replaced_entries
    FROM accounting.journal_entries e
    WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED' AND e.as_known_run IS NULL;
    SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB), COALESCE(SUM(x.pnl), 0)
    INTO v_old_days, v_replaced_pnl
    FROM (
        SELECT accounting.entry_day(e.accounting_date, e.adjusts_date)::TEXT AS day,
               COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
        FROM accounting.journal_entries e
        JOIN accounting.journal_lines l ON l.entry_id = e.id
        LEFT JOIN LATERAL (
            SELECT account_type FROM accounting.accounts x
            WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
            ORDER BY x.client_id NULLS LAST LIMIT 1
        ) a ON TRUE
        WHERE e.book_id = p_book_id AND e.basis_code = p_basis_code AND e.status = 'COMPUTED' AND e.as_known_run IS NULL
        GROUP BY 1
    ) x;

    INSERT INTO accounting.runs (client_id, book_id, basis_code, job_run_id, locked_through, event_count, flags, skipped, replaced, sweeps, true_ups, kind)
    VALUES (
        v_client, p_book_id, p_basis_code, p_job_run_id, p_locked_through,
        COALESCE((p_run ->> 'eventCount')::INTEGER, 0),
        COALESCE(p_run -> 'flags', '[]'::JSONB),
        COALESCE(p_run -> 'skipped', '[]'::JSONB),
        jsonb_build_object('entries', v_replaced_entries, 'pnl', v_replaced_pnl),
        COALESCE(p_run -> 'sweeps', '[]'::JSONB),
        COALESCE(p_run -> 'trueUps', '[]'::JSONB),
        'LIVE'
    ) RETURNING id INTO v_run;

    DELETE FROM accounting.journal_entries
    WHERE book_id = p_book_id AND basis_code = p_basis_code AND status = 'COMPUTED' AND as_known_run IS NULL;
    DELETE FROM accounting.lot_reliefs WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.lots WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.face_moves WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.accrual_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.amortization_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.commitment_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;
    DELETE FROM accounting.borrowing_segments WHERE book_id = p_book_id AND basis_code = p_basis_code AND as_known_run IS NULL;

    v_counts := accounting.write_run_rows(v_client, p_book_id, p_basis_code, v_run, NULL, p_locked_through, p_run);
    -- The figures on each position follow the books in the same transaction, unless the caller writes
    -- them itself (accounting_write_position_figures, a few positions a call).
    IF p_write_figures THEN
        PERFORM accounting.write_position_figures(p_book_id, p_basis_code);
    END IF;

    -- What the run restated: each day it moved the P&L of against the run before, and the events
    -- recorded or changed since that run that are dated before it (a backdated paydown, a correction).
    IF v_prev_at IS NOT NULL THEN
        SELECT COALESCE(jsonb_object_agg(x.day, x.pnl), '{}'::JSONB) INTO v_new_days
        FROM (
            SELECT accounting.entry_day(e.accounting_date, e.adjusts_date)::TEXT AS day,
                   COALESCE(SUM(-l.amount) FILTER (WHERE a.account_type IN ('INCOME', 'EXPENSE')), 0) AS pnl
            FROM accounting.journal_entries e
            JOIN accounting.journal_lines l ON l.entry_id = e.id
            LEFT JOIN LATERAL (
                SELECT account_type FROM accounting.accounts x
                WHERE x.code = l.account_code AND (x.client_id IS NULL OR x.client_id = v_client)
                ORDER BY x.client_id NULLS LAST LIMIT 1
            ) a ON TRUE
            WHERE e.run_id = v_run
            GROUP BY 1
        ) x;
        WITH days AS (
            SELECT k AS day, COALESCE((v_old_days ->> k)::NUMERIC, 0) AS before, COALESCE((v_new_days ->> k)::NUMERIC, 0) AS after
            FROM (SELECT jsonb_object_keys(v_old_days) AS k UNION SELECT jsonb_object_keys(v_new_days)) keys
        ), moved AS (
            SELECT * FROM days
            WHERE abs(after - before) >= 0.005 AND (v_old_days ? day OR day::DATE < v_prev_at::DATE)
        )
        SELECT jsonb_build_object(
            'since', v_prev_at,
            'pnl', COALESCE((SELECT round(SUM(after - before), 2) FROM moved), 0),
            'dayCount', (SELECT COUNT(*) FROM moved),
            'days', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', day, 'before', round(before, 2), 'after', round(after, 2)) ORDER BY day)
                              FROM (SELECT * FROM moved ORDER BY day LIMIT 400) m), '[]'::JSONB),
            'events', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('id', ev.event_key, 'typeCode', ev.type_code, 'positionId', ev.position_id,
                                                    'effectiveDate', ev.effective_date, 'amount', ev.amount, 'recordedAt', ev.recorded_at,
                                                    'change', CASE WHEN ev.status = 'CANCELLED' THEN 'CANCELLED' WHEN ev.version > 1 THEN 'CHANGED' ELSE 'NEW' END,
                                                    'label', ev.source_label)
                                 ORDER BY ev.effective_date, ev.event_key)
                FROM (
                    SELECT * FROM accounting.events ev
                    WHERE ev.book_id = p_book_id AND ev.superseded_at IS NULL
                      AND ev.recorded_at > v_prev_at AND ev.effective_date < v_prev_at::DATE
                    ORDER BY ev.effective_date, ev.event_key LIMIT 50
                ) ev
            ), '[]'::JSONB)
        ) INTO v_restated;
    END IF;

    UPDATE accounting.runs SET entry_count = v_counts[1], adjustment_count = v_counts[2], restated = v_restated WHERE id = v_run;
    RETURN v_run;
END;
$$;
REVOKE ALL ON FUNCTION public.accounting_write_run(UUID, TEXT, DATE, JSONB, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_write_run(UUID, TEXT, DATE, JSONB, UUID, BOOLEAN) TO service_role;

NOTIFY pgrst, 'reload schema';
