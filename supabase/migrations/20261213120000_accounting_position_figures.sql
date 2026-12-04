-- Accounting figures on each position, written back into the entity model.
--
-- Each live run writes, for each position it keeps, the figures its books hold: cost, amortized cost,
-- accrued interest, unamortized discount, realized and unrealized gain, funded par, and the accounting
-- mode. Each basis has its own attributes (ACCT_<BASIS>_<MEASURE>, on POSITION), so GAAP and cash
-- figures sit side by side. docs/INVESTMENT_ACCOUNTING.md, "Figures on the position".
--
-- Dates follow one rule:
--   * A figure is written for the day it belongs to (valid date): an entry counts on the day it
--     adjusts when it is a prior-day adjustment, else on its accounting date (accounting.entry_day).
--     The last value runs on (valid to 9999-12-31).
--   * It is stamped with the instant it is written (knowledge). A backdated booking writes the
--     position's figures again from its own day on, as a new version; a read with an earlier Known
--     still gets the figures as they were. A month close is a certification, whose knowledge instant
--     pins its reads, so the figures current at the close stay readable at that Known.
--   * Only the days that differ from the values on file are written again. As-known runs write none.
--
--   1. accounting.measures: what each figure adds up (account roles, signed, and face). Records in
--      supabase/seed/accounting_standard.sql, which also registers the ACCOUNTING source and calls
--      accounting.register_basis_attributes for every basis. A basis added later registers its own
--      attributes (trigger on accounting.bases).
--   2. golden_master.write_derived_slices takes the source to write as (default DERIVED, as before),
--      and p_whole: the slices are the whole series from that source, so it compares them with every
--      value on file from the source and writes again from the first slice that differs. A value on
--      file before the series starts is ended (the books have no figure for those days).
--   3. accounting.write_position_figures, called by accounting_write_run (20261213110000).

-- 1. Measures.
CREATE TABLE IF NOT EXISTS accounting.measures (
    code TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
    label TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN ('BALANCE', 'MODE')),
    roles TEXT[] NOT NULL DEFAULT '{}',
    role_sign NUMERIC NOT NULL DEFAULT 1 CHECK (role_sign IN (1, -1)),
    adds_face BOOLEAN NOT NULL DEFAULT FALSE,
    display_order INTEGER NOT NULL DEFAULT 0
);
COMMENT ON TABLE accounting.measures IS
    'Figures written back on each position, per basis. A BALANCE adds up the lines in its account roles (times role_sign, debit positive), plus the face moved when adds_face; a MODE is the accounting mode from coverage.';
ALTER TABLE accounting.measures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON accounting.measures FROM PUBLIC, anon, authenticated;

-- The attribute a basis keeps a measure in.
CREATE OR REPLACE FUNCTION accounting.measure_attribute(p_basis_code TEXT, p_measure TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
    SELECT 'ACCT_' || regexp_replace(upper(p_basis_code), '[^A-Z0-9]+', '_', 'g') || '_' || p_measure;
$$;

-- Registers a basis's attributes on POSITION, one per measure. Safe to run again.
CREATE OR REPLACE FUNCTION accounting.register_basis_attributes(p_basis_code TEXT)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = accounting, pg_temp
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    INSERT INTO metadata_register.attribute_register (
        attribute_code, attribute_name, data_type, description, domain_code,
        is_multi_valued, is_required, default_precedence_rank, display_section, display_group,
        is_editable, is_visible, is_time_varying, time_dimension, metadata
    )
    SELECT accounting.measure_attribute(b.code, m.code),
           b.label || ' ' || m.label,
           CASE m.kind WHEN 'MODE' THEN 'STRING' ELSE 'CURRENCY' END,
           m.description || ' On the ' || b.label || ' books, written by the accounting engine after each run.',
           'POSITION', FALSE, FALSE, 100, 'Accounting', m.display_order,
           FALSE, TRUE, TRUE, 'VALID_TIME',
           jsonb_build_object('accounting_measure', m.code, 'basis', b.code)
    FROM accounting.measures m
    CROSS JOIN (
        SELECT DISTINCT ON (code) code, label FROM accounting.bases WHERE code = p_basis_code ORDER BY code, client_id NULLS FIRST
    ) b
    ON CONFLICT (attribute_code) DO UPDATE
    SET attribute_name = EXCLUDED.attribute_name,
        description = EXCLUDED.description,
        data_type = EXCLUDED.data_type,
        display_section = EXCLUDED.display_section,
        display_group = EXCLUDED.display_group,
        is_editable = FALSE,
        metadata = metadata_register.attribute_register.metadata || EXCLUDED.metadata;
    GET DIAGNOSTICS v_count = ROW_COUNT;

    INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
    SELECT t.id, a.id, FALSE, 100, a.display_group
    FROM metadata_register.attribute_register a
    JOIN metadata_register.domain_templates t ON t.domain_code = a.domain_code AND t.template_code = 'POSITION_STANDARD'
    WHERE a.metadata ->> 'basis' = p_basis_code AND a.metadata ? 'accounting_measure'
    ON CONFLICT (template_id, attribute_id) DO NOTHING;
    RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION accounting.register_basis_attributes(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION accounting.register_new_basis()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = accounting, pg_temp
AS $$
BEGIN
    PERFORM accounting.register_basis_attributes(NEW.code);
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION accounting.register_new_basis() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_accounting_bases_register ON accounting.bases;
CREATE TRIGGER trg_accounting_bases_register
    AFTER INSERT ON accounting.bases
    FOR EACH ROW EXECUTE FUNCTION accounting.register_new_basis();

-- 2. One writer of calculated slices, for any source that writes them.
DROP FUNCTION IF EXISTS golden_master.write_derived_slices(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS golden_master.write_derived_slices(uuid, uuid, jsonb, text);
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
REVOKE ALL ON FUNCTION golden_master.write_derived_slices(uuid, uuid, jsonb, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 3. The figures. For each position the live books hold and each measure: the value on each day it
-- changes, as the whole series from the ACCOUNTING source; the writer compares it with the values on
-- file and writes again from the first slice that differs. Returns how many figures it wrote.
CREATE OR REPLACE FUNCTION accounting.write_position_figures(p_book_id UUID, p_basis_code TEXT)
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
            GROUP BY m.code, l.position_id, 3, m.role_sign
            UNION ALL
            -- Face moved, on the day it moved.
            SELECT m.code, f.position_id, f.move_date, SUM(f.face)
            FROM accounting.face_moves f
            JOIN measures m ON m.kind = 'BALANCE' AND m.adds_face
            WHERE f.book_id = p_book_id AND f.basis_code = p_basis_code AND f.as_known_run IS NULL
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
REVOKE ALL ON FUNCTION accounting.write_position_figures(UUID, TEXT) FROM PUBLIC, anon, authenticated;
