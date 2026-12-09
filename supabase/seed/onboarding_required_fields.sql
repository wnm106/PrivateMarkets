-- What a new Fund and a new Issuer must carry to be created. Safe to run again.
--
-- The shared Fund and Issuer templates marked fields required that a record cannot have on the
-- day it is set up, so New fund and New security / New deal (docs/ONBOARDING.md) refused them:
--
--   FUND_STANDARD    NAV, NAV Date, NAV Currency  A new fund has not been valued yet.
--   ISSUER_STANDARD  LEI, Country, Sector         A private borrower often has no LEI; Country and
--                                                  Sector are free text beside Country of Domicile
--                                                  and Industry Sector, which are lists.
--
-- Only the templates' Required flag changes (what the create screens ask for). The fields stay on
-- the templates, so they are under More fields. The attribute's own required flag, which the data
-- quality program's completeness checks read, is left alone: a fund with no NAV is still flagged.
-- A client's own copy of a template is not touched.

UPDATE metadata_register.template_attribute_assignments taa
SET is_required = FALSE
FROM metadata_register.domain_templates t, metadata_register.attribute_register ar
WHERE taa.template_id = t.id
  AND taa.attribute_id = ar.id
  AND t.client_id IS NULL
  AND taa.is_required
  AND (t.template_code, ar.attribute_code) IN (
    ('FUND_STANDARD', 'NAV'),
    ('FUND_STANDARD', 'NAV_DATE'),
    ('FUND_STANDARD', 'NAV_CURRENCY'),
    ('ISSUER_STANDARD', 'LEI'),
    ('ISSUER_STANDARD', 'COUNTRY'),
    ('ISSUER_STANDARD', 'SECTOR')
  );
