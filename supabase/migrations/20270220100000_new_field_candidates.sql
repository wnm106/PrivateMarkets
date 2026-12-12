-- New fields: wording found in files that the catalog does not hold yet.
--
-- Every column or statement line a map could not place, and every wording a
-- person confirmed that is not an alias yet, becomes a candidate for its
-- client and entity type. Each file it is seen in adds a sighting. A reviewer
-- decides once per candidate: an alias of an existing field, a new field, a
-- figure worked out from other fields, this file only, or ignore always.
-- docs/NEW_FIELDS.md.
--
-- Catalog changes carry Known dates and never rewrite stored values: an alias
-- or a field records when it became known (known_from) and when it stopped
-- (known_to), and retiring one closes it instead of deleting it.

-- ============================================================
-- 1. Known dates on aliases and fields
-- ============================================================
ALTER TABLE metadata_register.attribute_aliases
  ADD COLUMN IF NOT EXISTS known_from TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS known_to TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_candidate_id UUID,
  ADD COLUMN IF NOT EXISTS added_by UUID,
  ADD COLUMN IF NOT EXISTS retired_reason TEXT;

-- guard: data-migration existing aliases became known when they were created; inactive ones stopped when last changed
UPDATE metadata_register.attribute_aliases
SET known_from = COALESCE(created_at, NOW())
WHERE known_from IS NULL;
UPDATE metadata_register.attribute_aliases
SET known_to = COALESCE(updated_at, created_at, NOW())
WHERE NOT is_active AND known_to IS NULL;

ALTER TABLE metadata_register.attribute_aliases
  ALTER COLUMN known_from SET DEFAULT NOW(),
  ALTER COLUMN known_from SET NOT NULL;

COMMENT ON COLUMN metadata_register.attribute_aliases.known_from IS
  'When the platform first read this wording as the field. A read as Known before this does not use it.';
COMMENT ON COLUMN metadata_register.attribute_aliases.known_to IS
  'When the alias was retired. NULL while it is in use. Retiring never deletes the row.';
COMMENT ON COLUMN metadata_register.attribute_aliases.source_candidate_id IS
  'The new-field candidate the alias was decided from, when it came from one.';

ALTER TABLE metadata_register.attribute_register
  ADD COLUMN IF NOT EXISTS known_from TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_candidate_id UUID,
  ADD COLUMN IF NOT EXISTS related_attribute_id UUID REFERENCES metadata_register.attribute_register(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS not_same_reason TEXT;

-- guard: data-migration existing fields became known when they were created
UPDATE metadata_register.attribute_register
SET known_from = COALESCE(created_at, NOW())
WHERE known_from IS NULL;

ALTER TABLE metadata_register.attribute_register
  ALTER COLUMN known_from SET DEFAULT NOW();

COMMENT ON COLUMN metadata_register.attribute_register.related_attribute_id IS
  'A field this one is a qualified or narrower version of, such as Adjusted EBITDA beside EBITDA.';
COMMENT ON COLUMN metadata_register.attribute_register.not_same_reason IS
  'Why the field was created although the duplicate check judged it the same as an existing field.';

-- ============================================================
-- 2. Candidates, sightings and what happened to them
-- ============================================================
CREATE TABLE IF NOT EXISTS metadata_register.field_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  domain_code VARCHAR(50) NOT NULL REFERENCES metadata_register.domain_types(domain_code),
  wording TEXT NOT NULL,
  phrase TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'column' CHECK (kind IN ('column', 'statement_line')),
  data_type TEXT,
  unit TEXT,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'alias', 'new_field', 'calculated', 'map_only', 'ignored', 'added')),
  recommendation JSONB,
  checked_at TIMESTAMPTZ,
  decided_attribute_id UUID REFERENCES metadata_register.attribute_register(id) ON DELETE SET NULL,
  decided_alias_id UUID REFERENCES metadata_register.attribute_aliases(id) ON DELETE SET NULL,
  decided_scope TEXT CHECK (decided_scope IN ('client', 'shared')),
  decided_reason TEXT,
  decided_formula TEXT,
  decided_by UUID,
  decided_at TIMESTAMPTZ,
  sighting_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client_id, domain_code, phrase)
);

COMMENT ON TABLE metadata_register.field_candidates IS
  'Wording a client''s files use that no field or alias holds yet, or that a person confirmed as a field. One row per client, entity type and phrase. docs/NEW_FIELDS.md.';
COMMENT ON COLUMN metadata_register.field_candidates.status IS
  'open: waiting for a reviewer. alias, new_field, calculated, map_only, ignored: a reviewer''s decision. added: a person''s mapping already added it as this client''s alias, which a reviewer can undo.';

CREATE INDEX IF NOT EXISTS idx_field_candidates_client_status
  ON metadata_register.field_candidates (client_id, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS metadata_register.field_candidate_sightings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NOT NULL REFERENCES metadata_register.field_candidates(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('load_map', 'extraction_map', 'manual')),
  how TEXT NOT NULL CHECK (how IN ('unplaced', 'not_in_model', 'renamed', 'person_confirmed', 'model_only')),
  map_code TEXT,
  import_instance_id UUID,
  file_name TEXT,
  issuer_id UUID,
  -- The file's own date (its As Of, or the latest quarter a statement file reports) and when it was read (Known).
  file_as_of DATE,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  mapped_attribute_id UUID REFERENCES metadata_register.attribute_register(id) ON DELETE SET NULL,
  samples JSONB NOT NULL DEFAULT '[]'::jsonb,
  figures JSONB,
  context JSONB
);

COMMENT ON TABLE metadata_register.field_candidate_sightings IS
  'Each file a candidate''s wording was seen in: which map, which file, the file''s As Of date, when it was read, sample values, and the figures beside it that the duplicate check compares.';

CREATE INDEX IF NOT EXISTS idx_field_candidate_sightings_candidate
  ON metadata_register.field_candidate_sightings (candidate_id, seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_field_candidate_sightings_client
  ON metadata_register.field_candidate_sightings (client_id);

CREATE TABLE IF NOT EXISTS metadata_register.field_candidate_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NOT NULL REFERENCES metadata_register.field_candidates(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES tenancy.clients(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE metadata_register.field_candidate_events IS
  'What happened to a candidate, in order: checked, decided, undone, filled from past files, made shared.';

CREATE INDEX IF NOT EXISTS idx_field_candidate_events_candidate
  ON metadata_register.field_candidate_events (candidate_id, at DESC);

-- The meaning test: one card per field, embedded the way document search embeds text.
CREATE TABLE IF NOT EXISTS metadata_register.attribute_cards (
  attribute_id UUID PRIMARY KEY REFERENCES metadata_register.attribute_register(id) ON DELETE CASCADE,
  card_text TEXT NOT NULL,
  card_hash TEXT NOT NULL,
  embedding extensions.vector(1024),
  embedding_model TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE metadata_register.attribute_cards IS
  'A field''s name, description, aliases, entity type, data type and unit as one text, and its embedding, for finding the fields closest in meaning to new wording.';

ALTER TABLE metadata_register.field_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE metadata_register.field_candidate_sightings ENABLE ROW LEVEL SECURITY;
ALTER TABLE metadata_register.field_candidate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE metadata_register.attribute_cards ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS field_candidates_read ON metadata_register.field_candidates;
CREATE POLICY field_candidates_read ON metadata_register.field_candidates
  FOR SELECT TO authenticated USING (tenancy.schema_row_visible(client_id));
DROP POLICY IF EXISTS field_candidate_sightings_read ON metadata_register.field_candidate_sightings;
CREATE POLICY field_candidate_sightings_read ON metadata_register.field_candidate_sightings
  FOR SELECT TO authenticated USING (tenancy.schema_row_visible(client_id));
DROP POLICY IF EXISTS field_candidate_events_read ON metadata_register.field_candidate_events;
CREATE POLICY field_candidate_events_read ON metadata_register.field_candidate_events
  FOR SELECT TO authenticated USING (tenancy.schema_row_visible(client_id));
DROP POLICY IF EXISTS attribute_cards_read ON metadata_register.attribute_cards;
CREATE POLICY attribute_cards_read ON metadata_register.attribute_cards
  FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM metadata_register.attribute_register AS ar
    WHERE ar.id = attribute_id AND tenancy.schema_row_visible(ar.client_id)));

GRANT SELECT ON metadata_register.field_candidates, metadata_register.field_candidate_sightings,
  metadata_register.field_candidate_events, metadata_register.attribute_cards TO authenticated;
GRANT ALL ON metadata_register.field_candidates, metadata_register.field_candidate_sightings,
  metadata_register.field_candidate_events, metadata_register.attribute_cards TO service_role;

-- ============================================================
-- 3. Who may act for a candidate's client
-- ============================================================
-- The service role (feed code, after its route checked the caller) or a member
-- of the client. Writing to the catalog itself is checked again per scope.
CREATE OR REPLACE FUNCTION metadata_register.field_candidate_caller_ok(p_client_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT tenancy.is_backend_caller()
    OR p_client_id IN (SELECT tenancy.current_client_ids())
    OR (tenancy.is_tenant_admin() AND tenancy.active_impersonation_client_id() IS NULL);
$$;
REVOKE ALL ON FUNCTION metadata_register.field_candidate_caller_ok(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.field_candidate_caller_ok(UUID) TO authenticated, service_role;

-- Who may write a catalog row in a scope: the client's editors for its own, staff for shared.
CREATE OR REPLACE FUNCTION metadata_register.field_scope_writable(p_client_id UUID, p_scope TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
  SELECT CASE
    WHEN tenancy.is_backend_caller() THEN p_scope IN ('client', 'shared')
    WHEN p_scope = 'shared' THEN tenancy.can_write_schema_row(NULL)
    WHEN p_scope = 'client' THEN tenancy.can_write_schema_row(p_client_id)
    ELSE FALSE
  END;
$$;
REVOKE ALL ON FUNCTION metadata_register.field_scope_writable(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.field_scope_writable(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION metadata_register.field_candidate_event(
  p_candidate_id UUID, p_client_id UUID, p_action TEXT, p_detail JSONB, p_actor UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = metadata_register, pg_temp
AS $$
  INSERT INTO metadata_register.field_candidate_events (candidate_id, client_id, action, detail, actor_id)
  VALUES (p_candidate_id, p_client_id, p_action, COALESCE(p_detail, '{}'::jsonb), p_actor);
$$;
REVOKE ALL ON FUNCTION metadata_register.field_candidate_event(UUID, UUID, TEXT, JSONB, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION metadata_register.field_candidate_event(UUID, UUID, TEXT, JSONB, UUID) TO service_role;

-- ============================================================
-- 4. Noting a sighting
-- ============================================================
-- One call per wording per file. The candidate is found by client, entity type
-- and phrase, or made. A decided candidate keeps its decision; the sighting is
-- still kept. A candidate decided "this file only" opens again on a new file.
CREATE OR REPLACE FUNCTION metadata_register.note_field_sighting(
  p_client_id UUID,
  p_domain_code TEXT,
  p_wording TEXT,
  p_sighting JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_phrase TEXT := metadata_register.alias_phrase(p_wording);
  v_wording TEXT := left(regexp_replace(btrim(COALESCE(p_wording, '')), '\s+', ' ', 'g'), 300);
  v_id UUID;
  v_status TEXT;
  v_how TEXT := COALESCE(p_sighting ->> 'how', 'unplaced');
  v_instance UUID := NULLIF(p_sighting ->> 'import_instance_id', '')::uuid;
BEGIN
  IF NOT metadata_register.field_candidate_caller_ok(p_client_id) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  IF v_phrase IS NULL OR v_phrase = '' OR p_domain_code IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO metadata_register.field_candidates (client_id, domain_code, wording, phrase, kind, data_type, unit, status)
  VALUES (
    p_client_id, p_domain_code, v_wording, v_phrase,
    COALESCE(p_sighting ->> 'kind', 'column'),
    p_sighting ->> 'data_type',
    p_sighting ->> 'unit',
    CASE WHEN v_how = 'person_confirmed' THEN 'added' ELSE 'open' END)
  ON CONFLICT (client_id, domain_code, phrase) DO UPDATE
    SET last_seen_at = NOW(), updated_at = NOW()
  RETURNING id, status INTO v_id, v_status;

  -- The same file read again is one sighting, refreshed.
  IF v_instance IS NOT NULL THEN
    DELETE FROM metadata_register.field_candidate_sightings
    WHERE candidate_id = v_id AND import_instance_id = v_instance;
  END IF;

  INSERT INTO metadata_register.field_candidate_sightings (
    candidate_id, client_id, source, how, map_code, import_instance_id, file_name, issuer_id,
    file_as_of, mapped_attribute_id, samples, figures, context)
  VALUES (
    v_id, p_client_id,
    COALESCE(p_sighting ->> 'source', 'load_map'),
    v_how,
    p_sighting ->> 'map_code',
    v_instance,
    left(p_sighting ->> 'file_name', 300),
    NULLIF(p_sighting ->> 'issuer_id', '')::uuid,
    NULLIF(p_sighting ->> 'file_as_of', '')::date,
    NULLIF(p_sighting ->> 'mapped_attribute_id', '')::uuid,
    COALESCE(p_sighting -> 'samples', '[]'::jsonb),
    p_sighting -> 'figures',
    p_sighting -> 'context');

  UPDATE metadata_register.field_candidates AS c
  SET sighting_count = (SELECT count(*) FROM metadata_register.field_candidate_sightings AS s WHERE s.candidate_id = c.id),
      data_type = COALESCE(c.data_type, p_sighting ->> 'data_type'),
      unit = COALESCE(c.unit, p_sighting ->> 'unit'),
      status = CASE WHEN c.status = 'map_only' THEN 'open' ELSE c.status END
  WHERE c.id = v_id;

  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.note_field_sighting(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.note_field_sighting(UUID, TEXT, TEXT, JSONB) TO authenticated, service_role;

-- A person mapped a column to a field and its wording is no alias yet: keep it as
-- the client's alias at once, known from now, and show it as added for review.
CREATE OR REPLACE FUNCTION metadata_register.keep_confirmed_wording(
  p_candidate_id UUID,
  p_attribute_id UUID,
  p_actor UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_candidate metadata_register.field_candidates%ROWTYPE;
  v_attribute metadata_register.attribute_register%ROWTYPE;
  v_alias UUID;
  v_code TEXT;
BEGIN
  SELECT * INTO v_candidate FROM metadata_register.field_candidates WHERE id = p_candidate_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT metadata_register.field_candidate_caller_ok(v_candidate.client_id) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  -- A reviewer's decision stands.
  IF v_candidate.status NOT IN ('open', 'added') THEN RETURN v_candidate.decided_alias_id; END IF;
  SELECT * INTO v_attribute FROM metadata_register.attribute_register WHERE id = p_attribute_id;
  IF NOT FOUND OR (v_attribute.client_id IS NOT NULL AND v_attribute.client_id <> v_candidate.client_id) THEN
    RETURN NULL;
  END IF;
  IF metadata_register.alias_phrase(v_attribute.attribute_name) = v_candidate.phrase THEN
    RETURN NULL;
  END IF;
  v_code := metadata_register.alias_code_for(v_candidate.wording);
  SELECT id INTO v_alias
  FROM metadata_register.attribute_aliases
  WHERE client_id = v_candidate.client_id AND alias_code = v_code
    AND COALESCE(domain_code, '') = COALESCE(v_attribute.domain_code, '') AND template_id IS NULL;
  IF v_alias IS NOT NULL THEN
    -- Kept already (or kept before and retired): a retired one is not brought back by a load.
    RETURN v_alias;
  END IF;
  INSERT INTO metadata_register.attribute_aliases (
    attribute_id, alias_label, alias_code, domain_code, match_kind, confidence, is_active,
    client_id, known_from, source_candidate_id, added_by)
  VALUES (
    p_attribute_id, left(v_candidate.wording, 300), v_code, v_attribute.domain_code, 'manual', 1, TRUE,
    v_candidate.client_id, NOW(), v_candidate.id, p_actor)
  RETURNING id INTO v_alias;
  UPDATE metadata_register.field_candidates
  SET status = 'added', decided_attribute_id = p_attribute_id, decided_alias_id = v_alias,
      decided_scope = 'client', decided_by = p_actor, decided_at = NOW(),
      decided_reason = 'A person mapped this wording to the field on a load.', updated_at = NOW()
  WHERE id = v_candidate.id;
  PERFORM metadata_register.field_candidate_event(v_candidate.id, v_candidate.client_id, 'added',
    jsonb_build_object('attribute_code', v_attribute.attribute_code, 'alias_id', v_alias), p_actor);
  RETURN v_alias;
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.keep_confirmed_wording(UUID, UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.keep_confirmed_wording(UUID, UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION metadata_register.set_field_recommendation(p_candidate_id UUID, p_recommendation JSONB, p_actor UUID DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_client UUID;
BEGIN
  SELECT client_id INTO v_client FROM metadata_register.field_candidates WHERE id = p_candidate_id;
  IF v_client IS NULL OR NOT metadata_register.field_candidate_caller_ok(v_client) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  UPDATE metadata_register.field_candidates
  SET recommendation = p_recommendation, checked_at = NOW(), updated_at = NOW()
  WHERE id = p_candidate_id;
  PERFORM metadata_register.field_candidate_event(p_candidate_id, v_client, 'checked',
    jsonb_build_object('verdict', p_recommendation ->> 'verdict', 'attribute_code', p_recommendation ->> 'attributeCode',
                       'confidence', p_recommendation -> 'confidence'),
    COALESCE(p_actor, auth.uid()));
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.set_field_recommendation(UUID, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.set_field_recommendation(UUID, JSONB, UUID) TO authenticated, service_role;

-- ============================================================
-- 5. The one place a decision is written
-- ============================================================
-- p_action: alias, new_field, calculated, map_only, ignore.
-- p_payload: scope ('client' or 'shared'), reason, and per action
--   alias:      attribute_id
--   new_field:  attribute_code, attribute_name, data_type, description, unit,
--               section, related_attribute_id, not_same_reason
--   calculated: formula
-- A new field whose candidate the duplicate check judged the same as an
-- existing field needs not_same_reason. A shared code may never equal a
-- client's code, and the other way round: codes stay unique across the
-- catalog until docs/CODES_PER_CLIENT.md is built.
CREATE OR REPLACE FUNCTION metadata_register.decide_field_candidate(
  p_candidate_id UUID,
  p_action TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb,
  p_actor UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_c metadata_register.field_candidates%ROWTYPE;
  v_actor UUID := COALESCE(auth.uid(), p_actor);
  v_scope TEXT := COALESCE(NULLIF(p_payload ->> 'scope', ''), 'client');
  v_owner UUID;
  v_reason TEXT := NULLIF(btrim(COALESCE(p_payload ->> 'reason', '')), '');
  v_attribute metadata_register.attribute_register%ROWTYPE;
  v_alias UUID;
  v_code TEXT;
  v_new_code TEXT;
  v_name TEXT;
  v_type TEXT;
  v_related UUID;
  v_same_as TEXT;
  v_not_same TEXT := NULLIF(btrim(COALESCE(p_payload ->> 'not_same_reason', '')), '');
BEGIN
  SELECT * INTO v_c FROM metadata_register.field_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That new field was not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT metadata_register.field_candidate_caller_ok(v_c.client_id) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  IF v_c.status NOT IN ('open', 'added', 'map_only') THEN
    RAISE EXCEPTION 'This wording was already decided. Undo that decision first.' USING ERRCODE = '22023';
  END IF;
  IF p_action NOT IN ('alias', 'new_field', 'calculated', 'map_only', 'ignore') THEN
    RAISE EXCEPTION 'Unknown decision %', p_action USING ERRCODE = '22023';
  END IF;
  IF p_action IN ('alias', 'new_field', 'ignore') AND NOT metadata_register.field_scope_writable(v_c.client_id, v_scope) THEN
    RAISE EXCEPTION '%', CASE WHEN v_scope = 'shared'
      THEN 'Only platform staff can add to the shared catalog. Keep it for this client instead.'
      ELSE 'You need permission to edit records in this client to change its fields.' END
      USING ERRCODE = '42501';
  END IF;
  v_owner := CASE WHEN v_scope = 'shared' THEN NULL ELSE v_c.client_id END;

  -- A person's alias added on a load is replaced by the reviewer's decision.
  IF v_c.status = 'added' AND v_c.decided_alias_id IS NOT NULL AND p_action <> 'alias' THEN
    UPDATE metadata_register.attribute_aliases
    SET is_active = FALSE, known_to = NOW(), retired_reason = 'Replaced by a reviewer''s decision.', updated_at = NOW()
    WHERE id = v_c.decided_alias_id AND is_active;
  END IF;

  IF p_action = 'alias' THEN
    SELECT * INTO v_attribute FROM metadata_register.attribute_register WHERE id = NULLIF(p_payload ->> 'attribute_id', '')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Choose the field this wording means.' USING ERRCODE = '22023';
    END IF;
    IF v_attribute.client_id IS NOT NULL AND v_attribute.client_id <> v_c.client_id THEN
      RAISE EXCEPTION 'That field belongs to another client.' USING ERRCODE = '42501';
    END IF;
    IF v_scope = 'shared' AND v_attribute.client_id IS NOT NULL THEN
      RAISE EXCEPTION 'A shared alias needs a shared field. Make the field shared first, or keep the alias for this client.' USING ERRCODE = '22023';
    END IF;
    IF v_attribute.domain_code IS DISTINCT FROM v_c.domain_code THEN
      RAISE EXCEPTION 'That field is not on the same record type as the wording.' USING ERRCODE = '22023';
    END IF;
    v_code := metadata_register.alias_code_for(v_c.wording);
    -- The same wording already in use in this scope for another field is a clash.
    IF EXISTS (
      SELECT 1 FROM metadata_register.attribute_aliases
      WHERE alias_code = v_code AND COALESCE(domain_code, '') = COALESCE(v_c.domain_code, '')
        AND template_id IS NULL AND is_active
        AND client_id IS NOT DISTINCT FROM v_owner AND attribute_id <> v_attribute.id
    ) THEN
      RAISE EXCEPTION '"%" is already an alias of another field here. Retire that alias first.', v_c.wording USING ERRCODE = '23505';
    END IF;
    IF v_c.status = 'added' AND v_c.decided_alias_id IS NOT NULL THEN
      SELECT id INTO v_alias FROM metadata_register.attribute_aliases
      WHERE id = v_c.decided_alias_id AND is_active AND attribute_id = v_attribute.id AND client_id IS NOT DISTINCT FROM v_owner;
      IF v_alias IS NULL THEN
        UPDATE metadata_register.attribute_aliases
        SET is_active = FALSE, known_to = NOW(), retired_reason = 'Replaced by a reviewer''s decision.', updated_at = NOW()
        WHERE id = v_c.decided_alias_id AND is_active;
      END IF;
    END IF;
    IF v_alias IS NULL THEN
      SELECT id INTO v_alias FROM metadata_register.attribute_aliases
      WHERE alias_code = v_code AND COALESCE(domain_code, '') = COALESCE(v_c.domain_code, '')
        AND template_id IS NULL AND is_active AND client_id IS NOT DISTINCT FROM v_owner AND attribute_id = v_attribute.id;
    END IF;
    IF v_alias IS NULL THEN
      -- A retired row with the same code in this scope would clash with the unique index: it is closed, so it
      -- is kept as history under a code that says so, and the new row takes the code.
      UPDATE metadata_register.attribute_aliases
      SET alias_code = left(alias_code, 70) || '_RETIRED_' || to_char(COALESCE(known_to, NOW()), 'YYYYMMDDHH24MISS')
      WHERE alias_code = v_code AND COALESCE(domain_code, '') = COALESCE(v_c.domain_code, '')
        AND template_id IS NULL AND NOT is_active AND client_id IS NOT DISTINCT FROM v_owner;
      INSERT INTO metadata_register.attribute_aliases (
        attribute_id, alias_label, alias_code, domain_code, match_kind, confidence, is_active,
        client_id, known_from, source_candidate_id, added_by)
      VALUES (
        v_attribute.id, left(v_c.wording, 300), v_code, v_c.domain_code, 'manual', 1, TRUE,
        v_owner, NOW(), v_c.id, v_actor)
      RETURNING id INTO v_alias;
    END IF;
    UPDATE metadata_register.field_candidates
    SET status = 'alias', decided_attribute_id = v_attribute.id, decided_alias_id = v_alias, decided_scope = v_scope,
        decided_reason = v_reason, decided_formula = NULL, decided_by = v_actor, decided_at = NOW(), updated_at = NOW()
    WHERE id = v_c.id;
    PERFORM metadata_register.field_candidate_event(v_c.id, v_c.client_id, 'alias',
      jsonb_build_object('attribute_code', v_attribute.attribute_code, 'scope', v_scope, 'reason', v_reason, 'alias_id', v_alias), v_actor);
    RETURN jsonb_build_object('status', 'alias', 'attribute_id', v_attribute.id, 'attribute_code', v_attribute.attribute_code, 'alias_id', v_alias);
  END IF;

  IF p_action = 'new_field' THEN
    v_new_code := upper(regexp_replace(btrim(COALESCE(p_payload ->> 'attribute_code', '')), '[^A-Za-z0-9]+', '_', 'g'));
    v_new_code := btrim(v_new_code, '_');
    v_name := left(btrim(COALESCE(NULLIF(p_payload ->> 'attribute_name', ''), v_c.wording)), 200);
    v_type := upper(COALESCE(NULLIF(p_payload ->> 'data_type', ''), v_c.data_type, 'NUMBER'));
    v_related := NULLIF(p_payload ->> 'related_attribute_id', '')::uuid;
    IF v_new_code = '' THEN
      RAISE EXCEPTION 'Give the new field a code.' USING ERRCODE = '22023';
    END IF;
    IF length(v_new_code) > 100 THEN
      RAISE EXCEPTION 'A field code is at most 100 letters.' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = v_new_code) THEN
      RAISE EXCEPTION 'The code % is taken. Choose another.', v_new_code USING ERRCODE = '23505';
    END IF;
    -- The duplicate check's verdict is the guard: "same as" needs a reason to go ahead.
    IF v_c.recommendation ->> 'verdict' = 'alias' AND v_not_same IS NULL THEN
      v_same_as := COALESCE(v_c.recommendation ->> 'attributeName', v_c.recommendation ->> 'attributeCode');
      RAISE EXCEPTION 'The check found this is most likely % already. Say why it is a different field, or add it as an alias.', v_same_as
        USING ERRCODE = '22023';
    END IF;
    IF v_related IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM metadata_register.attribute_register
      WHERE id = v_related AND (client_id IS NULL OR client_id = v_c.client_id)
    ) THEN
      RAISE EXCEPTION 'The related field was not found.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO metadata_register.attribute_register (
      attribute_code, attribute_name, data_type, description, unit_of_measure, domain_code, client_id,
      display_section, known_from, source_candidate_id, related_attribute_id, not_same_reason)
    VALUES (
      v_new_code, v_name, v_type, NULLIF(p_payload ->> 'description', ''), NULLIF(COALESCE(p_payload ->> 'unit', v_c.unit), ''),
      v_c.domain_code, v_owner, NULLIF(p_payload ->> 'section', ''), NOW(), v_c.id, v_related, v_not_same)
    RETURNING * INTO v_attribute;
    -- On the record type's form: the owner's own template first, else the shared one.
    INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, display_label, display_order)
    SELECT t.id, v_attribute.id, FALSE, v_name,
           COALESCE((SELECT max(display_order) + 1 FROM metadata_register.template_attribute_assignments WHERE template_id = t.id), 0)
    FROM metadata_register.domain_templates AS t
    WHERE t.domain_code = v_c.domain_code AND COALESCE(t.is_active, TRUE)
      AND (t.client_id IS NULL OR t.client_id = v_c.client_id)
      AND (v_owner IS NOT NULL OR t.client_id IS NULL)
    ORDER BY (t.client_id IS NULL), t.created_at
    LIMIT 1;
    -- The file's own wording reads as the new field from now on, when it is not the field's name.
    IF metadata_register.alias_phrase(v_name) <> v_c.phrase THEN
      INSERT INTO metadata_register.attribute_aliases (
        attribute_id, alias_label, alias_code, domain_code, match_kind, confidence, is_active,
        client_id, known_from, source_candidate_id, added_by)
      VALUES (
        v_attribute.id, left(v_c.wording, 300), metadata_register.alias_code_for(v_c.wording), v_c.domain_code, 'manual', 1, TRUE,
        v_owner, NOW(), v_c.id, v_actor)
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_alias;
    END IF;
    UPDATE metadata_register.field_candidates
    SET status = 'new_field', decided_attribute_id = v_attribute.id, decided_alias_id = v_alias, decided_scope = v_scope,
        decided_reason = COALESCE(v_reason, v_not_same), decided_formula = NULL, decided_by = v_actor, decided_at = NOW(), updated_at = NOW()
    WHERE id = v_c.id;
    PERFORM metadata_register.field_candidate_event(v_c.id, v_c.client_id, 'new_field',
      jsonb_build_object('attribute_code', v_attribute.attribute_code, 'attribute_name', v_attribute.attribute_name,
                         'scope', v_scope, 'reason', v_reason, 'not_same_reason', v_not_same), v_actor);
    RETURN jsonb_build_object('status', 'new_field', 'attribute_id', v_attribute.id, 'attribute_code', v_attribute.attribute_code, 'alias_id', v_alias);
  END IF;

  UPDATE metadata_register.field_candidates
  SET status = CASE p_action WHEN 'ignore' THEN 'ignored' ELSE p_action END,
      decided_attribute_id = NULL, decided_alias_id = NULL,
      decided_scope = CASE WHEN p_action = 'ignore' THEN v_scope ELSE NULL END,
      decided_reason = v_reason,
      decided_formula = CASE WHEN p_action = 'calculated' THEN NULLIF(btrim(COALESCE(p_payload ->> 'formula', '')), '') ELSE NULL END,
      decided_by = v_actor, decided_at = NOW(), updated_at = NOW()
  WHERE id = v_c.id;
  PERFORM metadata_register.field_candidate_event(v_c.id, v_c.client_id, p_action,
    jsonb_build_object('reason', v_reason, 'formula', p_payload ->> 'formula', 'scope', CASE WHEN p_action = 'ignore' THEN v_scope END), v_actor);
  RETURN jsonb_build_object('status', CASE p_action WHEN 'ignore' THEN 'ignored' ELSE p_action END);
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.decide_field_candidate(UUID, TEXT, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.decide_field_candidate(UUID, TEXT, JSONB, UUID) TO authenticated, service_role;

-- Undo: the alias the decision added is retired (known_to now, never deleted) and the candidate opens again.
-- A field the decision created stays: values may already be stored against it.
CREATE OR REPLACE FUNCTION metadata_register.reopen_field_candidate(p_candidate_id UUID, p_reason TEXT DEFAULT NULL, p_actor UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_c metadata_register.field_candidates%ROWTYPE;
  v_actor UUID := COALESCE(auth.uid(), p_actor);
  v_alias metadata_register.attribute_aliases%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM metadata_register.field_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That new field was not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT metadata_register.field_candidate_caller_ok(v_c.client_id) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  IF v_c.status = 'open' THEN
    RETURN jsonb_build_object('status', 'open');
  END IF;
  IF v_c.decided_alias_id IS NOT NULL THEN
    SELECT * INTO v_alias FROM metadata_register.attribute_aliases WHERE id = v_c.decided_alias_id;
    IF FOUND AND v_alias.is_active THEN
      IF NOT metadata_register.field_scope_writable(v_c.client_id, CASE WHEN v_alias.client_id IS NULL THEN 'shared' ELSE 'client' END) THEN
        RAISE EXCEPTION 'You may not retire that alias.' USING ERRCODE = '42501';
      END IF;
      UPDATE metadata_register.attribute_aliases
      SET is_active = FALSE, known_to = NOW(), retired_reason = COALESCE(NULLIF(btrim(p_reason), ''), 'Decision undone.'), updated_at = NOW()
      WHERE id = v_alias.id;
    END IF;
  END IF;
  UPDATE metadata_register.field_candidates
  SET status = 'open', decided_alias_id = NULL, decided_scope = NULL, decided_reason = NULL, decided_formula = NULL,
      decided_by = NULL, decided_at = NULL,
      -- A field created by the decision is kept and named here, so it can be chosen again as the alias target.
      decided_attribute_id = CASE WHEN v_c.status = 'new_field' THEN v_c.decided_attribute_id ELSE NULL END,
      updated_at = NOW()
  WHERE id = v_c.id;
  PERFORM metadata_register.field_candidate_event(v_c.id, v_c.client_id, 'undone',
    jsonb_build_object('was', v_c.status, 'reason', p_reason, 'alias_retired', v_c.decided_alias_id), v_actor);
  RETURN jsonb_build_object('status', 'open', 'was', v_c.status);
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.reopen_field_candidate(UUID, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.reopen_field_candidate(UUID, TEXT, UUID) TO authenticated, service_role;

-- Make a client's alias or field shared. Staff only. An alias moves by closing
-- the client's row and opening a shared one; a field keeps its id and values.
CREATE OR REPLACE FUNCTION metadata_register.share_field_candidate(p_candidate_id UUID, p_actor UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_c metadata_register.field_candidates%ROWTYPE;
  v_actor UUID := COALESCE(auth.uid(), p_actor);
  v_alias metadata_register.attribute_aliases%ROWTYPE;
  v_attribute metadata_register.attribute_register%ROWTYPE;
  v_new UUID;
BEGIN
  SELECT * INTO v_c FROM metadata_register.field_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That new field was not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT metadata_register.field_scope_writable(v_c.client_id, 'shared') THEN
    RAISE EXCEPTION 'Only platform staff can add to the shared catalog.' USING ERRCODE = '42501';
  END IF;
  IF v_c.status NOT IN ('alias', 'new_field', 'added') THEN
    RAISE EXCEPTION 'Only an alias or a new field can be made shared.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_attribute FROM metadata_register.attribute_register WHERE id = v_c.decided_attribute_id;
  IF FOUND AND v_attribute.client_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = v_attribute.attribute_code AND id <> v_attribute.id) THEN
      RAISE EXCEPTION 'Another field already uses the code %.', v_attribute.attribute_code USING ERRCODE = '23505';
    END IF;
    UPDATE metadata_register.attribute_register SET client_id = NULL, updated_at = NOW() WHERE id = v_attribute.id;
  END IF;
  SELECT * INTO v_alias FROM metadata_register.attribute_aliases WHERE id = v_c.decided_alias_id AND is_active;
  IF FOUND AND v_alias.client_id IS NOT NULL THEN
    UPDATE metadata_register.attribute_aliases
    SET is_active = FALSE, known_to = NOW(), retired_reason = 'Made shared.', updated_at = NOW(),
        alias_code = left(alias_code, 70) || '_SHARED_' || to_char(NOW(), 'YYYYMMDDHH24MISS')
    WHERE id = v_alias.id;
    SELECT id INTO v_new FROM metadata_register.attribute_aliases
    WHERE client_id IS NULL AND is_active AND attribute_id = v_alias.attribute_id
      AND alias_code = metadata_register.alias_code_for(v_alias.alias_label)
      AND COALESCE(domain_code, '') = COALESCE(v_alias.domain_code, '') AND template_id IS NULL;
    IF v_new IS NULL THEN
      INSERT INTO metadata_register.attribute_aliases (
        attribute_id, alias_label, alias_code, domain_code, match_kind, confidence, is_active,
        client_id, known_from, source_candidate_id, added_by)
      VALUES (
        v_alias.attribute_id, v_alias.alias_label, metadata_register.alias_code_for(v_alias.alias_label), v_alias.domain_code,
        'manual', 1, TRUE, NULL, NOW(), v_c.id, v_actor)
      RETURNING id INTO v_new;
    END IF;
  END IF;
  UPDATE metadata_register.field_candidates
  SET decided_scope = 'shared', decided_alias_id = COALESCE(v_new, decided_alias_id),
      status = CASE WHEN status = 'added' THEN 'alias' ELSE status END, updated_at = NOW()
  WHERE id = v_c.id;
  PERFORM metadata_register.field_candidate_event(v_c.id, v_c.client_id, 'shared',
    jsonb_build_object('attribute_code', v_attribute.attribute_code, 'alias_id', v_new), v_actor);
  RETURN jsonb_build_object('scope', 'shared', 'alias_id', v_new, 'attribute_id', v_attribute.id);
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.share_field_candidate(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.share_field_candidate(UUID, UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION metadata_register.note_field_backfill(p_candidate_id UUID, p_detail JSONB, p_actor UUID DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, tenancy, pg_temp
AS $$
DECLARE
  v_client UUID;
BEGIN
  SELECT client_id INTO v_client FROM metadata_register.field_candidates WHERE id = p_candidate_id;
  IF v_client IS NULL OR NOT metadata_register.field_candidate_caller_ok(v_client) THEN
    RAISE EXCEPTION 'Not allowed for this client' USING ERRCODE = '42501';
  END IF;
  PERFORM metadata_register.field_candidate_event(p_candidate_id, v_client, 'filled', p_detail, COALESCE(auth.uid(), p_actor));
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.note_field_backfill(UUID, JSONB, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.note_field_backfill(UUID, JSONB, UUID) TO authenticated, service_role;

-- ============================================================
-- 6. The words a client used for its fields, as known at a time
-- ============================================================
-- The client's own aliases and the shared ones, each with its Known dates, in
-- force at p_known (now when NULL).
CREATE OR REPLACE FUNCTION metadata_register.attribute_aliases_known(p_client_id UUID, p_known TIMESTAMPTZ DEFAULT NULL, p_domain_code TEXT DEFAULT NULL)
RETURNS TABLE (
  alias_id UUID, attribute_id UUID, attribute_code TEXT, alias_label TEXT, domain_code TEXT,
  client BOOLEAN, known_from TIMESTAMPTZ, known_to TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, pg_temp
AS $$
  SELECT aa.id, aa.attribute_id, ar.attribute_code::text, aa.alias_label::text, aa.domain_code::text,
         aa.client_id IS NOT NULL, aa.known_from, aa.known_to
  FROM metadata_register.attribute_aliases AS aa
  JOIN metadata_register.attribute_register AS ar ON ar.id = aa.attribute_id
  WHERE (p_client_id IS NULL OR metadata_register.field_candidate_caller_ok(p_client_id))
    AND (aa.client_id IS NULL OR aa.client_id = p_client_id)
    AND (ar.client_id IS NULL OR ar.client_id = p_client_id)
    AND (p_domain_code IS NULL OR aa.domain_code = p_domain_code)
    AND aa.known_from <= COALESCE(p_known, NOW())
    AND (aa.known_to IS NULL OR aa.known_to > COALESCE(p_known, NOW()))
    AND (p_known IS NOT NULL OR aa.is_active);
$$;
REVOKE ALL ON FUNCTION metadata_register.attribute_aliases_known(UUID, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.attribute_aliases_known(UUID, TIMESTAMPTZ, TEXT) TO authenticated, service_role;

-- ============================================================
-- 7. The meaning test: nearest field cards
-- ============================================================
CREATE OR REPLACE FUNCTION metadata_register.save_attribute_cards(p_cards JSONB, p_model TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = metadata_register, extensions, pg_temp
AS $$
DECLARE
  v_count INTEGER := 0;
  v_card JSONB;
BEGIN
  FOR v_card IN SELECT * FROM jsonb_array_elements(COALESCE(p_cards, '[]'::jsonb)) LOOP
    -- Only a field the caller can see, and only its card: the text is rebuilt from the catalog by the caller.
    IF NOT EXISTS (
      SELECT 1 FROM metadata_register.attribute_register AS ar
      WHERE ar.id = (v_card ->> 'attribute_id')::uuid
        AND (tenancy.is_backend_caller() OR tenancy.schema_row_visible(ar.client_id))
    ) THEN
      CONTINUE;
    END IF;
    INSERT INTO metadata_register.attribute_cards (attribute_id, card_text, card_hash, embedding, embedding_model, updated_at)
    VALUES (
      (v_card ->> 'attribute_id')::uuid, v_card ->> 'text', v_card ->> 'hash',
      CASE WHEN v_card ? 'embedding' THEN (v_card ->> 'embedding')::extensions.vector(1024) END,
      p_model, NOW())
    ON CONFLICT (attribute_id) DO UPDATE
      SET card_text = EXCLUDED.card_text, card_hash = EXCLUDED.card_hash,
          embedding = EXCLUDED.embedding, embedding_model = EXCLUDED.embedding_model, updated_at = NOW();
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION metadata_register.save_attribute_cards(JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.save_attribute_cards(JSONB, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION metadata_register.nearest_attribute_cards(
  p_embedding TEXT,
  p_domain_code TEXT,
  p_client_id UUID,
  p_limit INTEGER DEFAULT 10
)
RETURNS TABLE (attribute_id UUID, attribute_code TEXT, attribute_name TEXT, similarity DOUBLE PRECISION)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = metadata_register, extensions, pg_temp
AS $$
  SELECT ar.id, ar.attribute_code::text, ar.attribute_name::text,
         1 - (c.embedding OPERATOR(extensions.<=>) p_embedding::extensions.vector(1024)) AS similarity
  FROM metadata_register.attribute_cards AS c
  JOIN metadata_register.attribute_register AS ar ON ar.id = c.attribute_id
  WHERE c.embedding IS NOT NULL
    AND (p_client_id IS NULL OR metadata_register.field_candidate_caller_ok(p_client_id))
    AND (ar.client_id IS NULL OR ar.client_id = p_client_id)
    AND (p_domain_code IS NULL OR ar.domain_code = p_domain_code)
  ORDER BY c.embedding OPERATOR(extensions.<=>) p_embedding::extensions.vector(1024)
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
$$;
REVOKE ALL ON FUNCTION metadata_register.nearest_attribute_cards(TEXT, TEXT, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION metadata_register.nearest_attribute_cards(TEXT, TEXT, UUID, INTEGER) TO authenticated, service_role;

-- Kept answers see writes to the new tables.
SELECT kept.watch('metadata_register.field_candidates');
SELECT kept.watch('metadata_register.field_candidate_sightings');
SELECT kept.watch('metadata_register.field_candidate_events');
SELECT kept.watch('metadata_register.attribute_cards');
