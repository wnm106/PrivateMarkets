-- A feed load reads the stored records a file can match, not every record of
-- the client.
--
-- The loader matched each file row against an index of every record of the
-- domain for the client, with their identifier values and aliases. Measured on
-- the hosted database (apps/web/scripts/measure-import-scale.ts), a 1,000-row
-- reload spent about 60 of its 99 seconds reading 11,717 records the file did
-- not name. A load grew with the database, not with the file.
--
-- How a file row matches a record is decided in one place,
-- packages/mcp-server/src/feeds/entity-match.ts: by code and identifier
-- (letters and digits, upper-cased) and by name (normalizeName, which also
-- drops legal suffixes such as Inc or Ltd). These columns do not decide a
-- match. They let the database hand the loader every record that could match,
-- so the loader's own rule then decides:
--
--   match_code_key     the code as compactIdentifier gives it
--   match_name_tokens  the words of the name before normalizeName drops any
--   match_code_tokens  the same for the code, which a name may match
--   match_ascii        false when the code or name has a character outside
--                      ASCII. Upper and lower case of such characters can
--                      differ between JavaScript and Postgres, so those records
--                      are always handed over and the loader decides.
--
-- A name key matches only a record whose words contain all of the key's words,
-- because normalizeName only ever drops words. So the filter can hand over too
-- much, never too little.

CREATE OR REPLACE FUNCTION entity_instances.match_tokens(p_text TEXT)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    -- The words normalizeName starts from: lower case, & read as "and", dots
    -- dropped, anything but letters and digits a break. It drops no word.
    SELECT CASE WHEN words = '' THEN '{}'::TEXT[] ELSE string_to_array(words, ' ') END
    FROM (
        SELECT btrim(regexp_replace(replace(replace(lower(COALESCE(p_text, '')), '&', ' and '), '.', ''), '[^a-z0-9]+', ' ', 'g')) AS words
    ) normalized;
$$;

COMMENT ON FUNCTION entity_instances.match_tokens(TEXT) IS
    'The words of a name or code, as entity-match.ts normalizeName starts from them, before it drops legal suffixes. A candidate filter for feed loads: it decides no match.';

CREATE OR REPLACE FUNCTION entity_instances.match_key(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    -- compactIdentifier: letters and digits only, upper-cased.
    SELECT regexp_replace(upper(COALESCE(p_text, '')), '[^A-Z0-9]', '', 'g');
$$;

COMMENT ON FUNCTION entity_instances.match_key(TEXT) IS
    'A code or identifier as entity-match.ts compactIdentifier gives it, for ASCII text. A candidate filter for feed loads: it decides no match.';

CREATE OR REPLACE FUNCTION entity_instances.is_ascii(p_text TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT COALESCE(p_text, '') ~ '^[\x01-\x7f]*$';
$$;

ALTER TABLE entity_instances.master_entities
    ADD COLUMN IF NOT EXISTS match_code_key TEXT GENERATED ALWAYS AS (entity_instances.match_key(entity_code)) STORED,
    ADD COLUMN IF NOT EXISTS match_name_tokens TEXT[] GENERATED ALWAYS AS (entity_instances.match_tokens(entity_name)) STORED,
    ADD COLUMN IF NOT EXISTS match_code_tokens TEXT[] GENERATED ALWAYS AS (entity_instances.match_tokens(entity_code)) STORED,
    ADD COLUMN IF NOT EXISTS match_ascii BOOLEAN GENERATED ALWAYS AS (entity_instances.is_ascii(entity_code) AND entity_instances.is_ascii(entity_name)) STORED;

CREATE INDEX IF NOT EXISTS idx_master_entities_match_code_key
    ON entity_instances.master_entities (client_id, domain_code, match_code_key);
CREATE INDEX IF NOT EXISTS idx_master_entities_match_name_tokens
    ON entity_instances.master_entities USING gin (match_name_tokens);
CREATE INDEX IF NOT EXISTS idx_master_entities_match_code_tokens
    ON entity_instances.master_entities USING gin (match_code_tokens);
CREATE INDEX IF NOT EXISTS idx_master_entities_match_not_ascii
    ON entity_instances.master_entities (client_id, domain_code) WHERE NOT match_ascii;

ALTER TABLE entity_instances.entity_aliases
    ADD COLUMN IF NOT EXISTS match_tokens TEXT[] GENERATED ALWAYS AS (entity_instances.match_tokens(alias_label)) STORED,
    ADD COLUMN IF NOT EXISTS match_ascii BOOLEAN GENERATED ALWAYS AS (entity_instances.is_ascii(alias_label)) STORED;

CREATE INDEX IF NOT EXISTS idx_entity_aliases_match_tokens
    ON entity_instances.entity_aliases USING gin (match_tokens) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_entity_aliases_match_not_ascii
    ON entity_instances.entity_aliases (entity_id) WHERE is_active AND NOT match_ascii;

-- Identifier values (LEI, ISIN, ...) by their compact key. A view, so the value
-- table carries no new column; the index below serves it.
CREATE INDEX IF NOT EXISTS idx_eav_match_key
    ON golden_master.entity_attribute_values (attribute_id, (entity_instances.match_key(golden_value)))
    WHERE system_to = '9999-12-31 23:59:59+00';

CREATE OR REPLACE VIEW golden_master.identifier_match_keys
WITH (security_invoker = on) AS
SELECT v.entity_id,
       v.attribute_id,
       entity_instances.match_key(v.golden_value) AS match_key,
       entity_instances.is_ascii(v.golden_value) AS match_ascii
FROM golden_master.entity_attribute_values v
WHERE v.system_to = '9999-12-31 23:59:59+00';

COMMENT ON VIEW golden_master.identifier_match_keys IS
    'Current identifier values by compact key, for feed loads to find the records a file can match. A candidate filter: entity-match.ts decides the match.';

REVOKE ALL ON golden_master.identifier_match_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT ON golden_master.identifier_match_keys TO service_role;

REVOKE ALL ON FUNCTION entity_instances.match_tokens(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION entity_instances.match_key(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION entity_instances.is_ascii(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION entity_instances.match_tokens(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION entity_instances.match_key(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION entity_instances.is_ascii(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
