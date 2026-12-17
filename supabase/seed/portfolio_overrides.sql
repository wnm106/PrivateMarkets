-- Portfolio overrides: the attributes a manager may override per portfolio. Safe to run again.
--
-- A row in metadata_register.override_attributes opens an attribute to the overrides described in
-- supabase/migrations/20270550100000_portfolio_overrides.sql: the portfolio's manager sets a value for one record
-- (a borrower's Moody's industry), from a date, with a reason, and the compliance engine and the reports read it
-- in place of the global value for that portfolio only. Run this after the migration.
--
-- Add a row for another attribute that is open to manager discretion. Its overrides must be on its reference
-- list when it has one. Nothing else changes: an attribute with no row cannot be overridden.

INSERT INTO metadata_register.override_attributes (attribute_id, note)
SELECT ar.id, 'Manager discretion: a CLO manager classifies a borrower''s industry for its own portfolio.'
FROM metadata_register.attribute_register ar
WHERE ar.attribute_code = 'MOODYS_INDUSTRY_CODE'
ON CONFLICT (attribute_id) DO NOTHING;
