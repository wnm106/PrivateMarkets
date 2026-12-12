-- Extraction maps for borrower financial files (docs/FINANCIAL_PACKAGES.md, "Extraction maps").
--
-- The package reader decides, on every read, which tables of a file are
-- statements, what each column's period and basis is, and which field each
-- line goes to. Nothing of that was kept for a person to see or fix. An
-- extraction map keeps it per file layout: the layout's fingerprint (its
-- wording with dates and figures taken out), and a person's overrides of the
-- reader, which the reader applies before its own choices. The next file of
-- the same layout is read with the same map.
--
-- Each change is a version with who and why, written by trigger as feed maps
-- are (20261217100000_feed_map_versions.sql). A file records the map and the
-- version it was read with.

-- ============================================================
-- 1. The maps
-- ============================================================
CREATE TABLE IF NOT EXISTS entity_instances.extraction_maps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id),
    map_code VARCHAR(100) NOT NULL,
    map_name VARCHAR(200) NOT NULL,
    -- The borrower whose files the map was made from. Its maps are offered first for its files.
    issuer_id UUID,
    -- PACKAGE (statements in a PDF or scan), DATA_WORKBOOK (a spreadsheet), CERTIFICATE (a compliance certificate).
    file_kind VARCHAR(20) NOT NULL DEFAULT 'PACKAGE',
    -- The layout: table keys ("t:...") and line keys ("l:...") of the file the map was made from.
    fingerprint TEXT[] NOT NULL DEFAULT '{}',
    -- A person's overrides: { tables: [...], columns: [...], lines: [...] }. Empty: the reader decides everything.
    rules JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- The map as last read over a file, for the page to draw without the file: tables, columns, lines, counts.
    last_reading JSONB,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    version INTEGER NOT NULL DEFAULT 0,
    changed_by UUID,
    change_reason TEXT,
    change_token UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (client_id, map_code),
    CONSTRAINT extraction_maps_file_kind_check CHECK (file_kind IN ('PACKAGE', 'DATA_WORKBOOK', 'CERTIFICATE'))
);

COMMENT ON TABLE entity_instances.extraction_maps IS
    'How a borrower''s financial file of one layout is read: the layout''s fingerprint and a person''s overrides of the package reader. docs/FINANCIAL_PACKAGES.md.';
COMMENT ON COLUMN entity_instances.extraction_maps.rules IS
    'Overrides the reader applies before its own choices: tables (skip, kind, scale), columns (use, basis, by place), lines (field or left out, sign).';
COMMENT ON COLUMN entity_instances.extraction_maps.last_reading IS
    'The map as the reader last applied it to a file (extraction-map.ts mapReading). Shown on the Import maps page; never read back as rules.';

CREATE INDEX IF NOT EXISTS idx_extraction_maps_client_issuer
    ON entity_instances.extraction_maps (client_id, issuer_id) WHERE is_active;

ALTER TABLE entity_instances.extraction_maps ENABLE ROW LEVEL SECURITY;
-- Read and written through the service role with an explicit client filter, like feed_maps: the app's
-- routes check the caller's client and permission first.
GRANT SELECT, INSERT, UPDATE ON entity_instances.extraction_maps TO service_role;

-- ============================================================
-- 2. The versions
-- ============================================================
CREATE TABLE IF NOT EXISTS entity_instances.extraction_map_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    extraction_map_id UUID NOT NULL REFERENCES entity_instances.extraction_maps(id) ON DELETE CASCADE,
    client_id UUID NOT NULL,
    map_code VARCHAR(100) NOT NULL,
    version INTEGER NOT NULL,
    map_name VARCHAR(200) NOT NULL,
    fingerprint TEXT[] NOT NULL DEFAULT '{}',
    rules JSONB NOT NULL DEFAULT '{}'::jsonb,
    changed_by UUID,
    change_reason TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (extraction_map_id, version)
);

COMMENT ON TABLE entity_instances.extraction_map_versions IS
    'Every version of an extraction map: its overrides as they stood, who changed them and why. Written by trigger.';

CREATE INDEX IF NOT EXISTS idx_extraction_map_versions_map
    ON entity_instances.extraction_map_versions (extraction_map_id, version DESC);

ALTER TABLE entity_instances.extraction_map_versions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON entity_instances.extraction_map_versions TO service_role;

-- ============================================================
-- 3. A version for every change to what the map does
-- ============================================================
CREATE OR REPLACE FUNCTION entity_instances.extraction_map_bump_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := NOW();
    IF TG_OP = 'UPDATE' THEN
        IF NEW.rules IS NOT DISTINCT FROM OLD.rules
           AND NEW.map_name IS NOT DISTINCT FROM OLD.map_name
           AND NEW.fingerprint IS NOT DISTINCT FROM OLD.fingerprint THEN
            -- A read stamping last_reading, or nothing that the map does: no version.
            NEW.version := OLD.version;
            NEW.changed_by := OLD.changed_by;
            NEW.change_reason := OLD.change_reason;
            NEW.change_token := OLD.change_token;
            RETURN NEW;
        END IF;
        IF NEW.change_token IS NOT DISTINCT FROM OLD.change_token THEN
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

CREATE OR REPLACE FUNCTION entity_instances.extraction_map_write_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.version = OLD.version THEN
        RETURN NULL;
    END IF;
    INSERT INTO entity_instances.extraction_map_versions (
        extraction_map_id, client_id, map_code, version, map_name, fingerprint, rules, changed_by, change_reason
    ) VALUES (
        NEW.id, NEW.client_id, NEW.map_code, NEW.version, NEW.map_name, NEW.fingerprint, NEW.rules, NEW.changed_by, NEW.change_reason
    )
    ON CONFLICT (extraction_map_id, version) DO NOTHING;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_extraction_map_bump_version ON entity_instances.extraction_maps;
CREATE TRIGGER trg_extraction_map_bump_version
    BEFORE INSERT OR UPDATE ON entity_instances.extraction_maps
    FOR EACH ROW EXECUTE FUNCTION entity_instances.extraction_map_bump_version();

DROP TRIGGER IF EXISTS trg_extraction_map_write_version ON entity_instances.extraction_maps;
CREATE TRIGGER trg_extraction_map_write_version
    AFTER INSERT OR UPDATE ON entity_instances.extraction_maps
    FOR EACH ROW EXECUTE FUNCTION entity_instances.extraction_map_write_version();

-- ============================================================
-- 4. Which map and version read each file
-- ============================================================
ALTER TABLE entity_instances.import_instances
    ADD COLUMN IF NOT EXISTS extraction_map_id UUID REFERENCES entity_instances.extraction_maps(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS extraction_map_version INTEGER;

COMMENT ON COLUMN entity_instances.import_instances.extraction_map_id IS
    'The extraction map the latest read of this financial file used.';
COMMENT ON COLUMN entity_instances.import_instances.extraction_map_version IS
    'The version of that map the latest read used.';

CREATE INDEX IF NOT EXISTS idx_import_instances_extraction_map
    ON entity_instances.import_instances (extraction_map_id) WHERE extraction_map_id IS NOT NULL;

-- ============================================================
-- Financial reviews
-- ============================================================
-- A financial review reads every file a borrower sent for one quarter, each
-- through its extraction map, and loads each as its own batch so every value
-- keeps the file it came from. The review keeps which files it read, with
-- which map and version, what each gave, where files disagreed, the batches
-- it staged and what became of them, for the review step and the issuer
-- narrative to say how complete the quarter's load is.
CREATE TABLE IF NOT EXISTS entity_instances.financial_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID NOT NULL REFERENCES tenancy.clients(id),
    issuer_id UUID NOT NULL,
    period_end DATE NOT NULL,
    -- READ (files read, nothing staged), STAGED, LOADED, DISCARDED, ABANDONED.
    status VARCHAR(20) NOT NULL DEFAULT 'READ',
    -- One entry per file in load order: role, map and version, counts, findings, batch and its status.
    files JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- The files side by side: quarters each gives, lines they agree on, lines they disagree on.
    combined JSONB NOT NULL DEFAULT '{}'::jsonb,
    certificate_instance_id UUID,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    loaded_at TIMESTAMPTZ,
    CONSTRAINT financial_reviews_status_check CHECK (status IN ('READ', 'STAGED', 'LOADED', 'DISCARDED', 'ABANDONED'))
);

COMMENT ON TABLE entity_instances.financial_reviews IS
    'A borrower''s files for one quarter, read through their extraction maps and loaded file by file. docs/FINANCIAL_PACKAGES.md, "Financial review".';

CREATE INDEX IF NOT EXISTS idx_financial_reviews_issuer
    ON entity_instances.financial_reviews (client_id, issuer_id, period_end DESC, created_at DESC);

ALTER TABLE entity_instances.financial_reviews ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON entity_instances.financial_reviews TO service_role;

-- Kept answers see writes to the maps and their versions.
SELECT kept.watch('entity_instances.extraction_maps');
SELECT kept.watch('entity_instances.extraction_map_versions');
SELECT kept.watch('entity_instances.financial_reviews');
