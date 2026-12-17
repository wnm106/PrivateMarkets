-- Properties on list values.
--
-- A list value can carry facts that belong to it, not to the records that pick
-- it: a Moody's notch has a WARF rating factor, a place on the scale and a CCC
-- flag. Until now those sat in reference_list_values.metadata, a loose JSON
-- object nobody could see, edit or check, read only by seeds.
--
-- Now a list declares its properties (code, name, type), and each value holds a
-- value for each, typed and checked. A property value is dated on both axes, like
-- an attribute value: valid_from / valid_to is when it applies (As Of), and
-- system_from / system_to is when it was on file (Known). A change is a new row;
-- the row it replaces is closed in system time, never overwritten, so a past
-- figure read as it was known then reads the same.
--
--   metadata_register.reference_list_properties        what a list's values carry
--   metadata_register.reference_list_value_properties  one value's property, dated
--   metadata_register.list_property(...)               the one reader
--   public.set_list_value_property(...)                the one writer
--
-- A list's properties follow the list: whoever may see or change the list may
-- see or change them (reference_list_client).
--
-- Calculations read properties through list_property: a field derived from a
-- list (a security's rating factor from its rating) is worked out by the
-- LIST_PROPERTY calculation (20270350110000_rating_derivation).

-- ============================================================
-- 1. Tables
-- ============================================================

CREATE TABLE metadata_register.reference_list_properties (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    list_id UUID NOT NULL REFERENCES metadata_register.reference_lists(id) ON DELETE CASCADE,
    property_code VARCHAR(100) NOT NULL CHECK (property_code ~ '^[a-z][a-z0-9_]*$'),
    property_name VARCHAR(200) NOT NULL,
    data_type VARCHAR(20) NOT NULL CHECK (data_type IN ('NUMBER', 'BOOLEAN', 'STRING')),
    description TEXT,
    display_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (list_id, property_code)
);

COMMENT ON TABLE metadata_register.reference_list_properties IS
    'The properties a list''s values carry, such as a rating notch''s rating_factor. Values are in reference_list_value_properties.';
COMMENT ON COLUMN metadata_register.reference_list_properties.property_code IS
    'Lower-case code calculations name, for example rating_factor.';

CREATE TABLE metadata_register.reference_list_value_properties (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    value_id UUID NOT NULL REFERENCES metadata_register.reference_list_values(id) ON DELETE CASCADE,
    property_id UUID NOT NULL REFERENCES metadata_register.reference_list_properties(id) ON DELETE CASCADE,
    property_value TEXT NOT NULL,
    property_value_numeric NUMERIC,
    valid_from DATE NOT NULL DEFAULT DATE '1900-01-01',
    valid_to DATE NOT NULL DEFAULT DATE '9999-12-31',
    system_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    system_to TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '9999-12-31 23:59:59+00',
    changed_by UUID,
    reason TEXT,
    CHECK (valid_from <= valid_to),
    CHECK (system_from < system_to)
);

CREATE INDEX idx_list_value_properties_lookup
    ON metadata_register.reference_list_value_properties (value_id, property_id, valid_from)
    WHERE system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00';
CREATE INDEX idx_list_value_properties_property
    ON metadata_register.reference_list_value_properties (property_id);

COMMENT ON TABLE metadata_register.reference_list_value_properties IS
    'One list value''s value for one property, dated by As Of (valid_from/valid_to) and Known (system_from/system_to). Written only by public.set_list_value_property.';

-- A value is typed by its property, and open rows of one value and property never overlap.
CREATE OR REPLACE FUNCTION metadata_register.check_list_value_property()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = metadata_register, pg_temp
AS $$
DECLARE
    v_type TEXT;
    v_prop_list UUID;
    v_value_list UUID;
BEGIN
    SELECT data_type, list_id INTO v_type, v_prop_list
    FROM metadata_register.reference_list_properties WHERE id = NEW.property_id;
    SELECT list_id INTO v_value_list
    FROM metadata_register.reference_list_values WHERE id = NEW.value_id;
    IF v_prop_list IS DISTINCT FROM v_value_list THEN
        RAISE EXCEPTION 'The property belongs to another list' USING ERRCODE = '23514';
    END IF;

    NEW.property_value := btrim(NEW.property_value);
    IF v_type = 'NUMBER' THEN
        IF NEW.property_value !~ '^-?[0-9]+(\.[0-9]+)?$' THEN
            RAISE EXCEPTION '"%" is not a number', NEW.property_value USING ERRCODE = '22P02';
        END IF;
        NEW.property_value_numeric := NEW.property_value::NUMERIC;
    ELSIF v_type = 'BOOLEAN' THEN
        NEW.property_value := lower(NEW.property_value);
        IF NEW.property_value NOT IN ('true', 'false') THEN
            RAISE EXCEPTION '"%" is not true or false', NEW.property_value USING ERRCODE = '22P02';
        END IF;
        NEW.property_value_numeric := NULL;
    ELSE
        NEW.property_value_numeric := NULL;
    END IF;

    IF NEW.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00' AND EXISTS (
        SELECT 1 FROM metadata_register.reference_list_value_properties p
        WHERE p.value_id = NEW.value_id
          AND p.property_id = NEW.property_id
          AND p.id IS DISTINCT FROM NEW.id
          AND p.system_to = TIMESTAMPTZ '9999-12-31 23:59:59+00'
          AND p.valid_from <= NEW.valid_to
          AND p.valid_to >= NEW.valid_from
    ) THEN
        RAISE EXCEPTION 'Two values of one property would apply on the same date' USING ERRCODE = '23P01';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_check_list_value_property
    BEFORE INSERT OR UPDATE ON metadata_register.reference_list_value_properties
    FOR EACH ROW EXECUTE FUNCTION metadata_register.check_list_value_property();

-- ============================================================
-- 2. Row security: a list's properties follow the list
-- ============================================================

CREATE OR REPLACE FUNCTION metadata_register.list_property_client(p_property_id UUID)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, pg_temp
AS $$
    SELECT rl.client_id
    FROM metadata_register.reference_list_properties p
    JOIN metadata_register.reference_lists rl ON rl.id = p.list_id
    WHERE p.id = p_property_id;
$$;

REVOKE ALL ON FUNCTION metadata_register.list_property_client(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.list_property_client(UUID) TO authenticated, service_role;

ALTER TABLE metadata_register.reference_list_properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE metadata_register.reference_list_value_properties ENABLE ROW LEVEL SECURITY;

CREATE POLICY reference_list_properties_select_scoped ON metadata_register.reference_list_properties
  FOR SELECT TO authenticated
  USING (tenancy.schema_row_visible(metadata_register.reference_list_client(list_id)));
CREATE POLICY reference_list_properties_insert_scoped ON metadata_register.reference_list_properties
  FOR INSERT TO authenticated
  WITH CHECK (tenancy.can_write_schema_row(metadata_register.reference_list_client(list_id)));
CREATE POLICY reference_list_properties_update_scoped ON metadata_register.reference_list_properties
  FOR UPDATE TO authenticated
  USING (tenancy.can_write_schema_row(metadata_register.reference_list_client(list_id)))
  WITH CHECK (tenancy.can_write_schema_row(metadata_register.reference_list_client(list_id)));
CREATE POLICY reference_list_properties_delete_scoped ON metadata_register.reference_list_properties
  FOR DELETE TO authenticated
  USING (tenancy.can_write_schema_row(metadata_register.reference_list_client(list_id)));

-- Property values are read by everyone who can see the list. They change only
-- through set_list_value_property, which checks the caller may change the list.
CREATE POLICY reference_list_value_properties_select_scoped ON metadata_register.reference_list_value_properties
  FOR SELECT TO authenticated
  USING (tenancy.schema_row_visible(metadata_register.list_property_client(property_id)));

GRANT SELECT, INSERT, UPDATE, DELETE ON metadata_register.reference_list_properties TO authenticated;
GRANT SELECT ON metadata_register.reference_list_value_properties TO authenticated;
GRANT ALL ON metadata_register.reference_list_properties, metadata_register.reference_list_value_properties TO service_role;

-- Kept answers see writes to both tables.
SELECT kept.watch('metadata_register.reference_list_properties', 'metadata_register.reference_lists', 'list_id');
SELECT kept.watch('metadata_register.reference_list_value_properties');

CREATE OR REPLACE VIEW public.reference_list_properties WITH (security_invoker = on) AS
  SELECT id, list_id, property_code, property_name, data_type, description, display_order, created_at, updated_at
  FROM metadata_register.reference_list_properties;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.reference_list_properties TO authenticated;
GRANT ALL ON public.reference_list_properties TO service_role;

-- ============================================================
-- 3. The reader
-- ============================================================

-- One property of one list value, as it applied on p_as_of and as it was on
-- file at p_knowledge (NULL: as on file now). The value is matched on its code,
-- case-insensitively, then on its label, so a rating written "b2" or a code
-- whose label is what a file carries still finds its row. NULL when the value is
-- not on the list or carries no value for the property on that date.
CREATE OR REPLACE FUNCTION metadata_register.list_property(
    p_list_code TEXT,
    p_value TEXT,
    p_property_code TEXT,
    p_as_of DATE DEFAULT NULL,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = metadata_register, golden_master, pg_temp
AS $$
    SELECT vp.property_value
    FROM metadata_register.reference_lists rl
    JOIN metadata_register.reference_list_values rlv ON rlv.list_id = rl.id
    JOIN metadata_register.reference_list_properties p
      ON p.list_id = rl.id AND p.property_code = p_property_code
    JOIN metadata_register.reference_list_value_properties vp
      ON vp.value_id = rlv.id AND vp.property_id = p.id
    WHERE rl.list_code = p_list_code
      AND p_value IS NOT NULL
      AND (upper(rlv.value_code) = upper(btrim(p_value)) OR upper(rlv.value_label) = upper(btrim(p_value)))
      AND vp.valid_from <= COALESCE(p_as_of, CURRENT_DATE)
      AND vp.valid_to >= COALESCE(p_as_of, CURRENT_DATE)
      AND golden_master.row_known(vp.system_from, vp.system_to, p_knowledge)
    ORDER BY CASE WHEN upper(rlv.value_code) = upper(btrim(p_value)) THEN 0 ELSE 1 END
    LIMIT 1;
$$;

COMMENT ON FUNCTION metadata_register.list_property(TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ) IS
    'The one reader of list value properties: one property of one value on a list, by As Of and Known.';

-- The value on the list whose property equals a number, such as the Moody''s notch
-- at scale position 15. Used to move a rating along its scale and across scales.
CREATE OR REPLACE FUNCTION metadata_register.list_value_with_property(
    p_list_code TEXT,
    p_property_code TEXT,
    p_number NUMERIC,
    p_as_of DATE DEFAULT NULL,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = metadata_register, golden_master, pg_temp
AS $$
    SELECT rlv.value_code
    FROM metadata_register.reference_lists rl
    JOIN metadata_register.reference_list_values rlv ON rlv.list_id = rl.id
    JOIN metadata_register.reference_list_properties p
      ON p.list_id = rl.id AND p.property_code = p_property_code
    JOIN metadata_register.reference_list_value_properties vp
      ON vp.value_id = rlv.id AND vp.property_id = p.id
    WHERE rl.list_code = p_list_code
      AND rlv.is_active IS NOT FALSE
      AND vp.property_value_numeric = p_number
      AND vp.valid_from <= COALESCE(p_as_of, CURRENT_DATE)
      AND vp.valid_to >= COALESCE(p_as_of, CURRENT_DATE)
      AND golden_master.row_known(vp.system_from, vp.system_to, p_knowledge)
    ORDER BY rlv.display_order, rlv.value_code
    LIMIT 1;
$$;

-- The highest number a property takes on a list, such as the bottom of a rating scale.
CREATE OR REPLACE FUNCTION metadata_register.list_property_max(
    p_list_code TEXT,
    p_property_code TEXT,
    p_as_of DATE DEFAULT NULL,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS NUMERIC
LANGUAGE sql
STABLE
SET search_path = metadata_register, golden_master, pg_temp
AS $$
    SELECT MAX(vp.property_value_numeric)
    FROM metadata_register.reference_lists rl
    JOIN metadata_register.reference_list_values rlv ON rlv.list_id = rl.id
    JOIN metadata_register.reference_list_properties p
      ON p.list_id = rl.id AND p.property_code = p_property_code
    JOIN metadata_register.reference_list_value_properties vp
      ON vp.value_id = rlv.id AND vp.property_id = p.id
    WHERE rl.list_code = p_list_code
      AND rlv.is_active IS NOT FALSE
      AND vp.valid_from <= COALESCE(p_as_of, CURRENT_DATE)
      AND vp.valid_to >= COALESCE(p_as_of, CURRENT_DATE)
      AND golden_master.row_known(vp.system_from, vp.system_to, p_knowledge);
$$;

-- Every property of every value on a list, for the list page and the assistant.
CREATE OR REPLACE FUNCTION public.list_value_properties(
    p_list_code TEXT,
    p_as_of DATE DEFAULT NULL,
    p_knowledge TIMESTAMPTZ DEFAULT NULL
) RETURNS TABLE (
    value_id UUID,
    value_code TEXT,
    property_code TEXT,
    property_value TEXT,
    valid_from DATE,
    valid_to DATE,
    system_from TIMESTAMPTZ,
    reason TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = metadata_register, golden_master, pg_temp
AS $$
    SELECT rlv.id, rlv.value_code::TEXT, p.property_code::TEXT, vp.property_value,
           vp.valid_from, vp.valid_to, vp.system_from, vp.reason
    FROM metadata_register.reference_lists rl
    JOIN metadata_register.reference_list_values rlv ON rlv.list_id = rl.id
    JOIN metadata_register.reference_list_properties p ON p.list_id = rl.id
    JOIN metadata_register.reference_list_value_properties vp
      ON vp.value_id = rlv.id AND vp.property_id = p.id
    WHERE rl.list_code = p_list_code
      AND vp.valid_from <= COALESCE(p_as_of, CURRENT_DATE)
      AND vp.valid_to >= COALESCE(p_as_of, CURRENT_DATE)
      AND golden_master.row_known(vp.system_from, vp.system_to, p_knowledge)
    ORDER BY rlv.display_order, rlv.value_code, p.display_order;
$$;

-- Every dated version of one value's properties, newest first, for its history.
CREATE OR REPLACE FUNCTION public.list_value_property_history(p_value_id UUID)
RETURNS TABLE (
    property_code TEXT,
    property_value TEXT,
    valid_from DATE,
    valid_to DATE,
    system_from TIMESTAMPTZ,
    system_to TIMESTAMPTZ,
    reason TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = metadata_register, pg_temp
AS $$
    SELECT p.property_code::TEXT, vp.property_value, vp.valid_from, vp.valid_to,
           vp.system_from, vp.system_to, vp.reason
    FROM metadata_register.reference_list_value_properties vp
    JOIN metadata_register.reference_list_properties p ON p.id = vp.property_id
    WHERE vp.value_id = p_value_id
    ORDER BY p.display_order, vp.system_from DESC, vp.valid_from DESC;
$$;

-- ============================================================
-- 4. The writer
-- ============================================================

-- Sets one property of one list value from p_valid_from on (NULL: for all
-- time). The rows it overlaps are closed in system time and what stays outside
-- the new dates is written again, so history read as it was known is kept. An
-- empty p_value ends the property from p_valid_from on. Returns the number of
-- rows written.
CREATE OR REPLACE FUNCTION public.set_list_value_property(
    p_value_id UUID,
    p_property_code TEXT,
    p_value TEXT,
    p_valid_from DATE DEFAULT NULL,
    p_reason TEXT DEFAULT NULL
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, golden_master, pg_temp
AS $$
DECLARE
    v_open TIMESTAMPTZ := TIMESTAMPTZ '9999-12-31 23:59:59+00';
    v_now TIMESTAMPTZ := clock_timestamp();
    v_from DATE := COALESCE(p_valid_from, DATE '1900-01-01');
    v_list UUID;
    v_property UUID;
    v_old RECORD;
    v_written INTEGER := 0;
BEGIN
    SELECT list_id INTO v_list FROM metadata_register.reference_list_values WHERE id = p_value_id;
    IF v_list IS NULL THEN
        RAISE EXCEPTION 'List value not found' USING ERRCODE = 'P0002';
    END IF;
    -- A signed-in caller must be allowed to change the list. The service role,
    -- seeds and migrations (no request role) may.
    IF auth.role() IN ('authenticated', 'anon')
       AND NOT tenancy.can_write_schema_row(metadata_register.reference_list_client(v_list)) THEN
        RAISE EXCEPTION 'You cannot change this list' USING ERRCODE = '42501';
    END IF;

    SELECT id INTO v_property
    FROM metadata_register.reference_list_properties
    WHERE list_id = v_list AND property_code = p_property_code;
    IF v_property IS NULL THEN
        RAISE EXCEPTION 'The list has no property %', p_property_code USING ERRCODE = 'P0002';
    END IF;

    -- Unchanged: nothing to write.
    IF NULLIF(btrim(COALESCE(p_value, '')), '') IS NOT NULL AND EXISTS (
        SELECT 1 FROM metadata_register.reference_list_value_properties vp
        WHERE vp.value_id = p_value_id AND vp.property_id = v_property
          AND vp.system_to = v_open
          AND vp.valid_from <= v_from AND vp.valid_to = DATE '9999-12-31'
          AND lower(vp.property_value) = lower(btrim(p_value))
    ) AND NOT EXISTS (
        SELECT 1 FROM metadata_register.reference_list_value_properties vp
        WHERE vp.value_id = p_value_id AND vp.property_id = v_property
          AND vp.system_to = v_open
          AND vp.valid_from > v_from
    ) THEN
        RETURN 0;
    END IF;

    FOR v_old IN
        SELECT * FROM metadata_register.reference_list_value_properties vp
        WHERE vp.value_id = p_value_id AND vp.property_id = v_property
          AND vp.system_to = v_open
          AND vp.valid_to >= v_from
        ORDER BY vp.valid_from
    LOOP
        UPDATE metadata_register.reference_list_value_properties
        SET system_to = v_now
        WHERE id = v_old.id;
        IF v_old.valid_from < v_from THEN
            INSERT INTO metadata_register.reference_list_value_properties
                (value_id, property_id, property_value, valid_from, valid_to, system_from, changed_by, reason)
            VALUES (p_value_id, v_property, v_old.property_value, v_old.valid_from, v_from - 1, v_now, v_old.changed_by, v_old.reason);
            v_written := v_written + 1;
        END IF;
    END LOOP;

    IF NULLIF(btrim(COALESCE(p_value, '')), '') IS NOT NULL THEN
        INSERT INTO metadata_register.reference_list_value_properties
            (value_id, property_id, property_value, valid_from, valid_to, system_from, changed_by, reason)
        VALUES (p_value_id, v_property, p_value, v_from, DATE '9999-12-31', v_now, auth.uid(), NULLIF(btrim(COALESCE(p_reason, '')), ''));
        v_written := v_written + 1;
    END IF;
    RETURN v_written;
END;
$$;

COMMENT ON FUNCTION public.set_list_value_property(UUID, TEXT, TEXT, DATE, TEXT) IS
    'The one writer of list value properties. Closes what it replaces in system time, so Known reads keep their history.';

REVOKE ALL ON FUNCTION metadata_register.list_property(TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION metadata_register.list_value_with_property(TEXT, TEXT, NUMERIC, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION metadata_register.list_property_max(TEXT, TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_value_properties(TEXT, DATE, TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_value_property_history(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_list_value_property(UUID, TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.list_property(TEXT, TEXT, TEXT, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION metadata_register.list_value_with_property(TEXT, TEXT, NUMERIC, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION metadata_register.list_property_max(TEXT, TEXT, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_value_properties(TEXT, DATE, TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_value_property_history(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_list_value_property(UUID, TEXT, TEXT, DATE, TEXT) TO authenticated, service_role;

-- ============================================================
-- 5. The rating scales move onto properties
-- ============================================================

-- guard: data-migration The rating scales were created by migration 20261106100000 with their notch facts in metadata. Declaring those facts as properties and copying them across keeps every scale's numbers in one place for the calculations that follow.
INSERT INTO metadata_register.reference_list_properties (list_id, property_code, property_name, data_type, description, display_order)
SELECT rl.id, v.code, v.name, v.dtype, v.descr, v.ord
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('ordinal', 'Scale position', 'NUMBER', 'Place on the scale. 1 is the best rating; one notch is one step. Scales line up by position, so Moody''s B2 and S&P B are both 15.', 1),
    ('ccc_bucket', 'CCC bucket', 'BOOLEAN', 'True for CCC+/Caa1 and below.', 3)
) AS v(code, name, dtype, descr, ord) ON TRUE
WHERE rl.list_code IN ('MOODYS_RATING_SCALE', 'SP_RATING_SCALE', 'FITCH_RATING_SCALE')
ON CONFLICT (list_id, property_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_properties (list_id, property_code, property_name, data_type, description, display_order)
SELECT rl.id, 'rating_factor', 'Rating factor', 'NUMBER', 'Moody''s WARF rating factor of the notch.', 2
FROM metadata_register.reference_lists rl
WHERE rl.list_code = 'MOODYS_RATING_SCALE'
ON CONFLICT (list_id, property_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_value_properties (value_id, property_id, property_value, reason)
SELECT rlv.id, p.id,
       CASE WHEN p.data_type = 'BOOLEAN' THEN lower(rlv.metadata ->> p.property_code) ELSE rlv.metadata ->> p.property_code END,
       'Moved from the list value''s metadata'
FROM metadata_register.reference_lists rl
JOIN metadata_register.reference_list_values rlv ON rlv.list_id = rl.id
JOIN metadata_register.reference_list_properties p ON p.list_id = rl.id
WHERE rl.list_code IN ('MOODYS_RATING_SCALE', 'SP_RATING_SCALE', 'FITCH_RATING_SCALE')
  AND NULLIF(rlv.metadata ->> p.property_code, '') IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM metadata_register.reference_list_value_properties x
      WHERE x.value_id = rlv.id AND x.property_id = p.id
  );

-- The loader helper reads the properties now.
CREATE OR REPLACE FUNCTION metadata_register.rating_scale_value(
    p_list_code VARCHAR,
    p_rating TEXT,
    p_key TEXT DEFAULT 'ordinal'
) RETURNS NUMERIC
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(metadata_register.list_property(p_list_code, p_rating, p_key), '')::NUMERIC;
$$;

COMMENT ON FUNCTION metadata_register.rating_scale_value(VARCHAR, TEXT, TEXT) IS
    'A numeric property (ordinal, rating_factor) of a rating on a rating scale, through metadata_register.list_property.';

NOTIFY pgrst, 'reload schema';
