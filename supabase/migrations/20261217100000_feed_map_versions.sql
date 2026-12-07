-- Saved import maps keep every version (docs/IMPORT_MAPS.md).
--
-- A saved map (entity_instances.feed_maps) was overwritten in place by every
-- confirmed load, so a wrong column choice could not be traced or undone. Each
-- change to what a map does now writes a version: the column choices as they
-- stood, who changed them and why. A load records the version it was read
-- with, so a value can be traced to the map that placed it.
--
-- Several writers save maps (the load screen, the feed loader, load sessions,
-- the Import maps page). The version is written by trigger so none of them can
-- skip it. A writer that knows who made the change and why sets changed_by and
-- change_reason with a fresh change_token. A write that leaves the token as it
-- was is a load saving the map on its own, and is kept with no person.
--
-- A file load also gains map_choice: MAP (the default) lets the load save its
-- column choices onto the saved map; FILE keeps them on this file only.

-- ============================================================
-- 1. Who and why on the map, and its version number
-- ============================================================
ALTER TABLE entity_instances.feed_maps
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS changed_by UUID,
    ADD COLUMN IF NOT EXISTS change_reason TEXT,
    ADD COLUMN IF NOT EXISTS change_token UUID;

COMMENT ON COLUMN entity_instances.feed_maps.version IS
    'The map''s current version. Raised by trigger whenever the column choices, the name or the file shape change.';
COMMENT ON COLUMN entity_instances.feed_maps.changed_by IS
    'Who made the latest change. Null when a load saved the map on its own.';
COMMENT ON COLUMN entity_instances.feed_maps.change_reason IS
    'Why the latest change was made, as the person gave it.';
COMMENT ON COLUMN entity_instances.feed_maps.change_token IS
    'Set fresh by a writer that names who and why. A write that keeps the old token is a load saving the map on its own.';

-- ============================================================
-- 2. The versions
-- ============================================================
CREATE TABLE IF NOT EXISTS entity_instances.feed_map_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    feed_map_id UUID NOT NULL REFERENCES entity_instances.feed_maps(id) ON DELETE CASCADE,
    client_id UUID REFERENCES tenancy.clients(id),
    map_code VARCHAR(100) NOT NULL,
    version INTEGER NOT NULL,
    map_name VARCHAR(200) NOT NULL,
    header_signature TEXT,
    assignment_template JSONB,
    column_mappings JSONB,
    changed_by UUID,
    change_reason TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (feed_map_id, version)
);

COMMENT ON TABLE entity_instances.feed_map_versions IS
    'Every version of a saved import map: its column choices as they stood, who changed them and why. Written by trigger on feed_maps.';

CREATE INDEX IF NOT EXISTS idx_feed_map_versions_map
    ON entity_instances.feed_map_versions (feed_map_id, version DESC);

ALTER TABLE entity_instances.feed_map_versions ENABLE ROW LEVEL SECURITY;
-- Read through the service role with an explicit client filter, like feed_maps.
GRANT SELECT, INSERT ON entity_instances.feed_map_versions TO service_role;

-- ============================================================
-- 3. The trigger
-- ============================================================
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
            -- Nothing the map does changed: no version, and the last change's who and why stay.
            NEW.version := OLD.version;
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
        NEW.version := OLD.version + 1;
    ELSE
        NEW.version := 1;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION entity_instances.feed_map_write_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.version = OLD.version THEN
        RETURN NULL;
    END IF;
    INSERT INTO entity_instances.feed_map_versions (
        feed_map_id, client_id, map_code, version, map_name, header_signature,
        assignment_template, column_mappings, changed_by, change_reason
    ) VALUES (
        NEW.id, NEW.client_id, NEW.map_code, NEW.version, NEW.map_name, NEW.header_signature,
        NEW.assignment_template, NEW.column_mappings, NEW.changed_by, NEW.change_reason
    )
    ON CONFLICT (feed_map_id, version) DO NOTHING;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_feed_map_bump_version ON entity_instances.feed_maps;
CREATE TRIGGER trg_feed_map_bump_version
    BEFORE INSERT OR UPDATE ON entity_instances.feed_maps
    FOR EACH ROW EXECUTE FUNCTION entity_instances.feed_map_bump_version();

DROP TRIGGER IF EXISTS trg_feed_map_write_version ON entity_instances.feed_maps;
CREATE TRIGGER trg_feed_map_write_version
    AFTER INSERT OR UPDATE ON entity_instances.feed_maps
    FOR EACH ROW EXECUTE FUNCTION entity_instances.feed_map_write_version();

-- ============================================================
-- 4. Maps already saved start at version 1
-- ============================================================
UPDATE entity_instances.feed_maps SET version = 1 WHERE version = 0;

INSERT INTO entity_instances.feed_map_versions (
    feed_map_id, client_id, map_code, version, map_name, header_signature,
    assignment_template, column_mappings, change_reason, changed_at
)
SELECT id, client_id, map_code, 1, map_name, header_signature,
       assignment_template, column_mappings, 'On file before versions were kept.', COALESCE(updated_at, created_at, NOW())
FROM entity_instances.feed_maps
ON CONFLICT (feed_map_id, version) DO NOTHING;

-- ============================================================
-- 5. On each file load: the version it used, and whether it may change the map
-- ============================================================
ALTER TABLE entity_instances.import_instances
    ADD COLUMN IF NOT EXISTS feed_map_version INTEGER,
    ADD COLUMN IF NOT EXISTS map_choice VARCHAR(10),
    ADD COLUMN IF NOT EXISTS map_change_reason TEXT;

ALTER TABLE entity_instances.import_instances
    DROP CONSTRAINT IF EXISTS import_instances_map_choice_check;
ALTER TABLE entity_instances.import_instances
    ADD CONSTRAINT import_instances_map_choice_check CHECK (map_choice IS NULL OR map_choice IN ('MAP', 'FILE'));

COMMENT ON COLUMN entity_instances.import_instances.feed_map_version IS
    'The version of the saved map the latest load of this file was read with.';
COMMENT ON COLUMN entity_instances.import_instances.map_choice IS
    'MAP (or null): a load saves its column choices onto the saved map. FILE: they stay on this file only.';
COMMENT ON COLUMN entity_instances.import_instances.map_change_reason IS
    'Why the person is changing the saved map with this file''s column choices. Kept on the map version the load saves.';
