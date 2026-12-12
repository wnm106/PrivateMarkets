-- Shape facts: what a record holds, as facts its surface rules can test
-- (docs/SURFACE_SHAPE.md).
--
-- Why: surface rules (experiences, page slots, handoffs) test a record's own attributes and
-- links. A fund page should also follow what the fund holds: one strategy or several, which
-- asset classes, how many deals. Those are figures worked out from the record's children, so
-- they are defined here as rows and worked out by one function, never written in code.
--
-- What changes:
--
--   metadata_register.shape_facts   one row per fact: the record type it is about, the path to
--                                   the records it counts (hops in the compliance path form,
--                                   plus "self" to keep the records a hop starts from), the
--                                   attribute it reads there, and how it sums them up (COUNT,
--                                   COUNT_DISTINCT, ANY, LIST). client_id NULL is shared; a
--                                   client's own row with the same code takes its place.
--   public.shape_facts(...)         every fact of the record type given for one record, as
--                                   {code: value}. Only records the
--                                   caller may read are counted, and a fact on an attribute the
--                                   caller may not read is left out. Kept until anything it
--                                   could read changes (kept.source_token), shared by callers
--                                   with the same access (kept.caller_key).
--   DEAL_LTV, DEAL_DSCR             a real estate loan's headline loan-to-value and debt service
--                                   cover, so a real estate sleeve has figures of its own.
--
-- Shared fact rows and the fund home handoff are records: supabase/seed/shape_facts.sql.

-- ---------------------------------------------------------------------------
-- 1. Definitions
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS metadata_register.shape_facts (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id      uuid REFERENCES tenancy.clients(id) ON DELETE CASCADE,
    domain_code    varchar(100) NOT NULL,
    fact_code      varchar(100) NOT NULL CHECK (fact_code ~ '^[A-Z][A-Z0-9_]*$'),
    fact_name      varchar(200) NOT NULL,
    description    text,
    path           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(path) = 'array'),
    attribute_code varchar(100),
    aggregate      varchar(20) NOT NULL CHECK (aggregate IN ('COUNT', 'COUNT_DISTINCT', 'ANY', 'LIST')),
    is_active      boolean NOT NULL DEFAULT TRUE,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (aggregate = 'COUNT' OR attribute_code IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS shape_facts_code
    ON metadata_register.shape_facts (COALESCE(client_id, '00000000-0000-0000-0000-000000000000'::uuid), domain_code, fact_code);

COMMENT ON TABLE metadata_register.shape_facts IS
    'Facts about what a record holds (a fund''s strategy count, a deal''s position count), worked out by public.shape_facts and tested by surface rules like any attribute. path: hops [{relationship_code, direction UP|DOWN, recursive, self}] from the record; attribute_code: read on the records reached; aggregate: COUNT (records reached), COUNT_DISTINCT / LIST (distinct values), ANY (true when one has a value). client_id NULL is shared; a client''s row with the same domain and code replaces it for that client.';

ALTER TABLE metadata_register.shape_facts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Shape facts readable" ON metadata_register.shape_facts;
CREATE POLICY "Shape facts readable" ON metadata_register.shape_facts
    FOR SELECT TO authenticated
    USING (client_id IS NULL OR client_id IN (SELECT * FROM tenancy.current_client_ids()));

DROP POLICY IF EXISTS "Shape facts written by admins" ON metadata_register.shape_facts;
CREATE POLICY "Shape facts written by admins" ON metadata_register.shape_facts
    FOR ALL TO authenticated
    USING (tenancy.is_tenant_admin() OR (client_id IS NOT NULL AND tenancy.has_permission(client_id, 'surface.manage')))
    WITH CHECK (tenancy.is_tenant_admin() OR (client_id IS NOT NULL AND tenancy.has_permission(client_id, 'surface.manage')));

GRANT SELECT, INSERT, UPDATE, DELETE ON metadata_register.shape_facts TO authenticated;
GRANT ALL ON metadata_register.shape_facts TO service_role;

-- A changed definition changes every answer worked out from it.
SELECT kept.watch('metadata_register.shape_facts');

-- ---------------------------------------------------------------------------
-- 2. Walking a path
-- ---------------------------------------------------------------------------

-- The records a path reaches from a start set, read at the dates given. Each hop is walked by
-- compliance.walk_relationship (the compliance engine's walker); "self": true keeps the records
-- the hop starts from as well (a fund and its sleeves).
CREATE OR REPLACE FUNCTION metadata_register.shape_walk(
    p_start uuid[],
    p_path jsonb,
    p_as_of date,
    p_knowledge timestamptz
) RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_current uuid[] := COALESCE(p_start, '{}'::uuid[]);
    v_hop jsonb;
    v_next uuid[];
BEGIN
    FOR v_hop IN SELECT h FROM jsonb_array_elements(COALESCE(p_path, '[]'::jsonb)) AS h LOOP
        IF cardinality(v_current) = 0 THEN
            RETURN v_current;
        END IF;
        SELECT COALESCE(array_agg(DISTINCT w.entity_id), '{}'::uuid[]) INTO v_next
        FROM compliance.walk_relationship(
            v_current,
            v_hop ->> 'relationship_code',
            COALESCE(v_hop ->> 'direction', 'UP'),
            COALESCE((v_hop ->> 'recursive')::boolean, FALSE),
            p_as_of,
            p_knowledge) w;
        IF COALESCE((v_hop ->> 'self')::boolean, FALSE) THEN
            SELECT array_agg(DISTINCT x) INTO v_next FROM unnest(v_current || v_next) AS x;
        END IF;
        v_current := COALESCE(v_next, '{}'::uuid[]);
    END LOOP;
    RETURN v_current;
END;
$$;

COMMENT ON FUNCTION metadata_register.shape_walk(uuid[], jsonb, date, timestamptz) IS
    'The records a shape fact''s path reaches from a start set: each hop walked by compliance.walk_relationship; "self": true keeps the records it starts from.';

REVOKE ALL ON FUNCTION metadata_register.shape_walk(uuid[], jsonb, date, timestamptz) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Working the facts out
-- ---------------------------------------------------------------------------

-- Every fact for one record, worked out live. Records the caller may not read are not counted.
CREATE OR REPLACE FUNCTION metadata_register.shape_facts_live(
    p_entity_id uuid,
    p_domain_code text,
    p_as_of date,
    p_knowledge timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_clients uuid[] := (tenancy.caller_identity()).client_ids;
    v_hidden uuid[] := golden_master.hidden_attribute_ids();
    v_fact record;
    v_ids uuid[];
    v_values text[];
    v_result jsonb := '{}'::jsonb;
BEGIN
    IF p_domain_code IS NULL OR NOT tenancy.has_entity_access(p_entity_id, 'READ') THEN
        RETURN v_result;
    END IF;

    FOR v_fact IN
        -- A client's own row takes the place of the shared one with the same code.
        SELECT DISTINCT ON (sf.fact_code) sf.fact_code, sf.path, sf.attribute_code, sf.aggregate
        FROM metadata_register.shape_facts sf
        WHERE sf.is_active
          AND sf.domain_code = p_domain_code
          AND (sf.client_id IS NULL OR sf.client_id = ANY (v_clients))
        ORDER BY sf.fact_code, (sf.client_id IS NULL), sf.updated_at DESC
    LOOP
        -- A fact on an attribute the caller may not read is left out, not shown as zero.
        IF v_fact.attribute_code IS NOT NULL AND v_hidden IS NOT NULL AND EXISTS (
            SELECT 1 FROM metadata_register.attribute_register ar
            WHERE ar.attribute_code = v_fact.attribute_code AND ar.id = ANY (v_hidden)
        ) THEN
            CONTINUE;
        END IF;

        SELECT COALESCE(array_agg(x), '{}'::uuid[]) INTO v_ids
        FROM unnest(metadata_register.shape_walk(ARRAY[p_entity_id], v_fact.path, p_as_of, p_knowledge)) AS x
        WHERE tenancy.has_entity_access(x, 'READ');

        IF v_fact.aggregate = 'COUNT' THEN
            v_result := v_result || jsonb_build_object(v_fact.fact_code, cardinality(v_ids));
            CONTINUE;
        END IF;

        SELECT COALESCE(array_agg(DISTINCT t.val ORDER BY t.val), '{}'::text[]) INTO v_values
        FROM compliance.text_values(v_ids, v_fact.attribute_code, p_as_of, p_knowledge, 'GOLDEN') t
        WHERE t.val IS NOT NULL AND btrim(t.val) <> '';

        v_result := v_result || jsonb_build_object(v_fact.fact_code, CASE v_fact.aggregate
            WHEN 'COUNT_DISTINCT' THEN to_jsonb(cardinality(v_values))
            WHEN 'ANY' THEN to_jsonb(cardinality(v_values) > 0)
            ELSE to_jsonb(array_to_string(v_values, ','))
        END);
    END LOOP;

    RETURN v_result;
END;
$$;

COMMENT ON FUNCTION metadata_register.shape_facts_live(uuid, text, date, timestamptz) IS
    'Every shape fact of a record type for one record, worked out now. public.shape_facts keeps it.';

REVOKE ALL ON FUNCTION metadata_register.shape_facts_live(uuid, text, date, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.shape_facts(
    p_entity_id uuid,
    p_domain_code text,
    p_as_of_date date DEFAULT NULL,
    p_knowledge_date timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_as_of date := COALESCE(p_as_of_date, CURRENT_DATE);
    v_token text;
    v_key text;
    v_result jsonb;
BEGIN
    IF p_entity_id IS NULL OR p_domain_code IS NULL THEN
        RETURN '{}'::jsonb;
    END IF;
    -- A past Knowledge date is answered live: what was known then does not change.
    IF current_setting('kept.off', TRUE) = 'on' OR (p_knowledge_date IS NOT NULL AND p_knowledge_date < now() - interval '1 minute') THEN
        RETURN golden_master.mask_restricted(
            metadata_register.shape_facts_live(p_entity_id, p_domain_code, v_as_of, COALESCE(p_knowledge_date, now())));
    END IF;

    v_token := kept.source_token();
    v_key := 'shape_facts:' || md5(concat_ws(E'\x1f',
        p_entity_id::text, p_domain_code, v_as_of::text, CURRENT_DATE::text, kept.caller_key(FALSE)));
    v_result := kept.answer(v_key, v_token);
    IF v_result IS NULL THEN
        v_result := metadata_register.shape_facts_live(p_entity_id, p_domain_code, v_as_of, now());
        PERFORM kept.keep(v_key, v_token, v_result);
    END IF;
    RETURN golden_master.mask_restricted(v_result);
END;
$$;

COMMENT ON FUNCTION public.shape_facts(uuid, text, date, timestamptz) IS
    'What a record holds, as {fact code: value} for surface rules (metadata_register.shape_facts): the facts defined for the record type given (the caller knows it from the record it read). Counts only records the caller may read. Kept per record, As Of and access until anything it could read changes (kept.source_token), at most 10 minutes. A past Knowledge date is answered live.';

REVOKE ALL ON FUNCTION public.shape_facts(uuid, text, date, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.shape_facts(uuid, text, date, timestamptz) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Real estate loan headline figures
-- ---------------------------------------------------------------------------

ALTER TABLE metadata_register.attribute_register DISABLE TRIGGER trg_validate_derived_attribute;

INSERT INTO metadata_register.attribute_register (
    attribute_code, attribute_name, data_type, description, domain_code,
    is_multi_valued, is_required, default_precedence_rank,
    display_section, display_group, is_editable, is_visible, is_time_varying, time_dimension
) VALUES
    ('DEAL_LTV', 'Loan to Value', 'PERCENTAGE', 'The loan over the latest appraised value of the collateral, as last reported', 'DEAL',
     FALSE, FALSE, 100, 'Real estate', 1, TRUE, TRUE, TRUE, 'VALID_TIME'),
    ('DEAL_DSCR', 'Debt Service Cover', 'NUMBER', 'Net operating income over debt service, trailing twelve months, as last reported', 'DEAL',
     FALSE, FALSE, 100, 'Real estate', 2, TRUE, TRUE, TRUE, 'VALID_TIME')
ON CONFLICT (attribute_code) DO NOTHING;

ALTER TABLE metadata_register.attribute_register ENABLE TRIGGER trg_validate_derived_attribute;

NOTIFY pgrst, 'reload schema';
