-- The NAV chart under one "Net realized and unrealized gain (loss)" heading.
--
-- Most reports print their gains under that one heading. Three of the chart's
-- rules read the heading as their own:
--
--   NAV_OP_REALIZED        took every "... investments" line under a heading
--                          starting "net realized", so the unrealized line and
--                          the heading's total were added to realized gains.
--   NAV_OP_REALIZED_OTHER  took the unrealized currency translation line the
--                          same way.
--   NAV_OP_UNREALIZED      took the heading's own total ("Net realized and
--                          unrealized gain on investments"), which contains
--                          "unrealized".
--
-- Each section rule now leaves out wording that belongs to the other side: a
-- realized rule does not take a label that says "unrealized", and the unrealized
-- rule does not take one that says "realized and unrealized". The rules that match
-- a label on its own are unchanged.
--
-- The rules are the dollar-quoted JSON below (tag nav_match), by chart line: each
-- replaces that line's navLine.match. nav-report-map.test.ts reads this block,
-- so the rules tested are the rules shipped. Records are not touched.

WITH patch AS (
    SELECT key AS attribute_code, value AS match
    FROM jsonb_each($nav_match${
        "NAV_OP_REALIZED": [
            {"label": "^net realized gain on investments$"},
            {"label": "^(?!.*unrealized).*(investments|investment transactions)$", "section": "^(net )?realized"}
        ],
        "NAV_OP_REALIZED_OTHER": [
            {"label": "^(?!.*unrealized).*(currenc|forward|swap|futures|option|derivative|hedg)", "section": "^(net )?realized"},
            {"label": "^net realized gain on .*(currenc|forward|swap|futures|option|derivative)"}
        ],
        "NAV_OP_UNREALIZED": [
            {"label": "^(?!.*realized and unrealized).*(investments|investment transactions)$", "section": "unrealized"},
            {"label": "^net change in unrealized .*on investments$"}
        ]
    }$nav_match$::jsonb)
)
UPDATE metadata_register.attribute_register a
SET validation_rules = jsonb_set(a.validation_rules, '{navLine,match}', patch.match),
    updated_at = NOW()
FROM patch
WHERE a.attribute_code = patch.attribute_code
  AND a.validation_rules ? 'navLine';

NOTIFY pgrst, 'reload schema';
