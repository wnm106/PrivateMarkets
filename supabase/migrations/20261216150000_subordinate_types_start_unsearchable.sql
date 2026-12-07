-- A type that sits under another type stays out of search until someone turns
-- Enabled for Search on (20261120153000_search_main_entity_types). That rule ran
-- once, and the column defaults to on, so every type added under a parent since
-- then went into global search and the assistant's @ list.
--
-- From now on a type starts out of search when it is added with a parent, or is
-- given a parent later in a statement that does not set the flag itself. Turning
-- it on afterwards is an ordinary update and is kept.

CREATE OR REPLACE FUNCTION metadata_register.subordinate_type_starts_unsearchable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.parent_domain_code IS NOT NULL THEN
      NEW.enabled_for_search := false;
    END IF;
  ELSIF OLD.parent_domain_code IS NULL
    AND NEW.parent_domain_code IS NOT NULL
    AND NEW.enabled_for_search IS NOT DISTINCT FROM OLD.enabled_for_search THEN
    NEW.enabled_for_search := false;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION metadata_register.subordinate_type_starts_unsearchable() IS
  'A type added under a parent, or moved under one, starts with Enabled for Search off. Turning it on later is kept.';

DROP TRIGGER IF EXISTS subordinate_type_starts_unsearchable ON metadata_register.domain_types;
CREATE TRIGGER subordinate_type_starts_unsearchable
  BEFORE INSERT OR UPDATE OF parent_domain_code ON metadata_register.domain_types
  FOR EACH ROW
  EXECUTE FUNCTION metadata_register.subordinate_type_starts_unsearchable();

-- guard: data-migration Types added under a parent since the rule ran took the column default; this applies the rule to them once.
-- Only types added after the rule ran (it ran on the hosted database at 2026-11-20
-- 14:17 UTC). A type it already saw and someone turned back on since (Security) keeps
-- that choice. On a database built from migrations every type is newer, which matches
-- what the rule did there.
UPDATE metadata_register.domain_types AS child
SET enabled_for_search = false,
    updated_at = NOW()
WHERE child.enabled_for_search
  AND child.parent_domain_code IS NOT NULL
  AND child.created_at > TIMESTAMPTZ '2026-11-20 14:18:00+00'
  AND EXISTS (
    SELECT 1
    FROM metadata_register.domain_types AS parent
    WHERE parent.domain_code = child.parent_domain_code
      AND parent.is_active
  );
