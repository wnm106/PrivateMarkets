-- Two child record types whose records repeat a name under the same parent get
-- a composite identifier, so a list can tell them apart and a feed can match them.
--
-- A deal's reporting obligations are all "Monthly financials": one per due date.
-- A fund's capital activity is many a "Distribution": one per date and kind.
-- Until now nothing said what tells two of them apart, so a list showed the same
-- name under the same deal, and the feed matcher could only match them by name,
-- which puts every month's obligation onto the first one.
--
-- The identifier names the parent (parent_domain_codes) and the fields. Record
-- lists (recordContexts) show the fields after the parent chain; the feed matcher
-- matches on the parent plus the fields before it falls back to the name.
--
-- Not required: an existing obligation or activity without a date still loads and
-- is matched by name as before. Catalog rows only; no record is changed.

INSERT INTO metadata_register.entity_identifier_definitions (
    domain_code, identifier_code, identifier_name, attribute_codes, parent_domain_codes,
    is_primary, is_required, description
)
SELECT v.domain_code, v.identifier_code, v.identifier_name, v.attribute_codes, v.parent_domain_codes, TRUE, FALSE, v.description
FROM (VALUES
    ('REPORTING_OBLIGATION', 'REPORT_DEAL_DUE', 'Deal and due date',
     ARRAY['REPORT_DUE_DATE'], ARRAY['DEAL'],
     'One obligation per deal and due date: the monthly financials due on the 20th are a different obligation each month.'),
    ('CAPITAL_ACTIVITY', 'ACTIVITY_FUND_DATE_KIND', 'Fund, date and kind',
     ARRAY['ACTIVITY_DATE', 'ACTIVITY_KIND'], ARRAY['FUND'],
     'One capital activity per fund, date and kind: each quarter''s distribution is its own record.')
) AS v(domain_code, identifier_code, identifier_name, attribute_codes, parent_domain_codes, description)
WHERE EXISTS (SELECT 1 FROM metadata_register.domain_types dt WHERE dt.domain_code = v.domain_code)
  AND NOT EXISTS (
      SELECT 1 FROM unnest(v.attribute_codes) AS code
      WHERE NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register a WHERE a.attribute_code = code)
  )
ON CONFLICT (domain_code, identifier_code) DO UPDATE
SET identifier_name = EXCLUDED.identifier_name,
    attribute_codes = EXCLUDED.attribute_codes,
    parent_domain_codes = EXCLUDED.parent_domain_codes,
    is_primary = EXCLUDED.is_primary,
    is_required = EXCLUDED.is_required,
    description = EXCLUDED.description,
    is_active = TRUE,
    updated_at = NOW();
