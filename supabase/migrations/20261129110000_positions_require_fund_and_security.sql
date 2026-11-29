-- Migration: A position needs its fund and its security
-- Description: Marks POSITION_FUND and POSITION_SECURITY required, so no writer (the create form and API,
-- imports, feeds, the assistant, seeds) makes a position without the fund that holds it and the security it
-- holds. A security already needs its issuer (SECURITY_ISSUER).
--
-- Both were set not required by 00009 and 00032 when the flag was added, with no reason recorded. Because
-- nothing required them, a filed report's schedule of investments loaded 390 positions with a fund and no
-- security (NAV_REPORT_POSITIONS on 2026-11-22), and every report on those positions lost its borrowers,
-- industries and terms. The NAV report feed now loads each holding's issuer and security with it, and the
-- loader refuses a map that has no column for a required parent, and a matched row that does not name one.
--
-- The 390 positions are repaired by loading that report again with the fixed feed, before this applies.
-- scripts/guard/required-parents.sql (npm run guard:db) checks every position against the new rule.

UPDATE metadata_register.relationship_types
SET is_required = TRUE
WHERE relationship_code IN ('POSITION_FUND', 'POSITION_SECURITY');

NOTIFY pgrst, 'reload schema';
