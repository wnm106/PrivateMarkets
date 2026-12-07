-- Saved maps start at version 1 (follows 20261217100000_feed_map_versions).
--
-- That migration set every existing map to version 1 with an UPDATE, but the
-- new trigger saw no change to the map's columns and kept the old version, 0.
-- Their version-1 rows in feed_map_versions were written. The trigger now never
-- keeps a version below 1, and the maps are set to 1.

CREATE OR REPLACE FUNCTION entity_instances.feed_map_bump_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.assignment_template IS NOT DISTINCT FROM OLD.assignment_template
           AND NEW.column_mappings IS NOT DISTINCT FROM OLD.column_mappings
           AND NEW.map_name IS NOT DISTINCT FROM OLD.map_name
           AND NEW.header_signature IS NOT DISTINCT FROM OLD.header_signature THEN
            -- Nothing the map does changed: no new version, and the last change's who and why stay.
            NEW.version := GREATEST(OLD.version, 1);
            NEW.changed_by := OLD.changed_by;
            NEW.change_reason := OLD.change_reason;
            NEW.change_token := OLD.change_token;
            RETURN NEW;
        END IF;
        IF NEW.change_token IS NOT DISTINCT FROM OLD.change_token THEN
            -- The writer named nobody: a load saved the map on its own.
            NEW.changed_by := NULL;
            NEW.change_reason := NULL;
        END IF;
        NEW.version := GREATEST(OLD.version, 1) + 1;
    ELSE
        NEW.version := 1;
    END IF;
    RETURN NEW;
END;
$$;

-- Version 1 is already kept for each of these, so the version trigger writes nothing new.
UPDATE entity_instances.feed_maps SET version = 1 WHERE version < 1;
