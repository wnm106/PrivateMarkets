-- An uploaded file is kept in storage and its rows in a table of their own,
-- not in one database row.
--
-- On 2026-11-24 a 30,000-row position file (7.9 MB) uploaded to the hosted
-- database restarted Postgres: the import kept the file as base64 in
-- import_instances.source_base64 and every parsed row in parsed_rows, in one
-- row written by one request, tens of MB of JSON at once. Every read of an
-- import also carried the whole file, even to show 40 rows on a screen.
--
--   storage bucket import-files     the original file, at <client>/<import>/original;
--                                   import_instances.file_path says where
--   entity_instances.import_rows    the parsed rows, written and read 1,000 at a
--                                   time; import_instances.rows_stored says they are here
--
-- packages/mcp-server/src/feeds/import-file-store.ts is the one reader and
-- writer of both. An import stored before this keeps its file and rows in the
-- row, and the same module reads them there, so nothing is moved.

ALTER TABLE entity_instances.import_instances
    ADD COLUMN IF NOT EXISTS file_path TEXT,
    ADD COLUMN IF NOT EXISTS rows_stored BOOLEAN NOT NULL DEFAULT FALSE,
    ALTER COLUMN source_base64 SET DEFAULT '',
    ALTER COLUMN parsed_rows SET DEFAULT '[]'::jsonb;

COMMENT ON COLUMN entity_instances.import_instances.file_path IS
    'Where the original file is kept in the import-files storage bucket. Null for an import stored before, whose file is in source_base64.';
COMMENT ON COLUMN entity_instances.import_instances.rows_stored IS
    'True when the parsed rows are in entity_instances.import_rows. False for an import stored before, whose rows are in parsed_rows.';

CREATE TABLE IF NOT EXISTS entity_instances.import_rows (
    instance_id UUID NOT NULL REFERENCES entity_instances.import_instances(id) ON DELETE CASCADE,
    row_index INTEGER NOT NULL,
    cells JSONB NOT NULL,
    PRIMARY KEY (instance_id, row_index)
);

COMMENT ON TABLE entity_instances.import_rows IS
    'The rows read from an uploaded file, in file order (row_index from 0), one per row. Written and read in pages by import-file-store.ts.';

-- The rows are read on the server with the service role, as the import itself is.
ALTER TABLE entity_instances.import_rows ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON entity_instances.import_rows FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON entity_instances.import_rows TO service_role;

-- A private bucket. Only the service role reads or writes it; no policy opens it to anyone else.
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('import-files', 'import-files', FALSE, 52428800)
ON CONFLICT (id) DO NOTHING;

NOTIFY pgrst, 'reload schema';
