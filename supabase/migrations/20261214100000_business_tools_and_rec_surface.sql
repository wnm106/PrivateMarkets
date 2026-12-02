-- Business tools out of Admin, and fund reconciliation as a surface.
--
-- What sits where follows one rule: a feature that reads a client's own schema is a surface;
-- a feature that works the same over any entity type is a tool or an Admin page; and a tool
-- business users work in sits under Tools, not Admin.
--
--   * Compliance moves from /admin/compliance to /compliance (Tools). Its switch code is its
--     href, so the code changes with it.
--   * Fund reconciliation reads the client's NAV statement lines, so it becomes the mounted
--     surface `fund-rec` at /s/fund-rec (surfaces/fund-rec). Its tool link /fund-rec becomes
--     /s/fund-rec, and the funds module now carries the surface as well, the way the deals
--     module carries deal-pipeline.
--   * Filters (/filters) is a new tool: saved population filters and the view scopes built
--     from them, which were on Admin, Clients, Users & Roles. It gets a module of its own.
--
-- Curated clients keep exactly what they could open before: a choice of their own that named
-- an old code now names the new one, and each curated client gets Filters switched on, since
-- View Scopes was never behind a switch. Grants are then rebuilt from modules and choices.
--
-- guard: data-migration the switch codes are the pages' hrefs, which moved; rows that name the old hrefs must name the new ones or curated clients lose the links

-- ------------------------------------------------------------
-- Module contents
-- ------------------------------------------------------------

UPDATE tenancy.module_catalog
SET tool_hrefs = array_replace(tool_hrefs, '/admin/compliance', '/compliance')
WHERE '/admin/compliance' = ANY (tool_hrefs);

UPDATE tenancy.module_catalog
SET tool_hrefs = array_replace(tool_hrefs, '/fund-rec', '/s/fund-rec'),
    surface_codes = CASE WHEN 'fund-rec' = ANY (surface_codes) THEN surface_codes ELSE surface_codes || 'fund-rec'::TEXT END
WHERE '/fund-rec' = ANY (tool_hrefs);

INSERT INTO tenancy.module_catalog (module_code, module_name, description, display_order, tool_hrefs)
VALUES ('filters', 'Filters', 'Saved population filters, and the view scopes that narrow each person''s lists.', 106, ARRAY['/filters'])
ON CONFLICT (module_code) DO NOTHING;

-- ------------------------------------------------------------
-- Single choices a tenant admin made for a curated client
-- ------------------------------------------------------------

-- Compliance: same switch, new code. A client with both rows keeps the newer meaning.
INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on)
SELECT client_id, 'tool', '/compliance', is_on
FROM tenancy.client_feature_choices
WHERE kind = 'tool' AND code = '/admin/compliance'
ON CONFLICT DO NOTHING;
DELETE FROM tenancy.client_feature_choices WHERE kind = 'tool' AND code = '/admin/compliance';

-- Reconciliation: the tool link and the surface it opens go on or off together.
INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on)
SELECT client_id, 'tool', '/s/fund-rec', is_on
FROM tenancy.client_feature_choices
WHERE kind = 'tool' AND code = '/fund-rec'
ON CONFLICT DO NOTHING;
INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on)
SELECT client_id, 'surface', 'fund-rec', is_on
FROM tenancy.client_feature_choices
WHERE kind = 'tool' AND code = '/fund-rec'
ON CONFLICT DO NOTHING;
DELETE FROM tenancy.client_feature_choices WHERE kind = 'tool' AND code = '/fund-rec';

-- Filters: View Scopes had no switch, so every curated client keeps it.
INSERT INTO tenancy.client_feature_choices (client_id, kind, code, is_on)
SELECT c.id, 'tool', '/filters', TRUE
FROM tenancy.clients AS c
WHERE c.curated_modules
ON CONFLICT DO NOTHING;

SELECT tenancy.rebuild_client_grants(c.id) FROM tenancy.clients AS c WHERE c.curated_modules;

NOTIFY pgrst, 'reload schema';
