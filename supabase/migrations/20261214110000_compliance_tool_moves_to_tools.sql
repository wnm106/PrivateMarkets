-- Compliance moves from Admin to Tools, at /compliance, and Fund Thresholds
-- becomes its Targets tab. A tool's code is its href, so the Compliance switch's
-- code changes from /admin/compliance to /compliance: in the module catalog, in
-- each curated client's own choice, and in the grants rebuilt from them.

UPDATE tenancy.module_catalog
SET tool_hrefs = array_replace(tool_hrefs, '/admin/compliance', '/compliance')
WHERE '/admin/compliance' = ANY(tool_hrefs);

UPDATE tenancy.client_feature_choices
SET code = '/compliance'
WHERE kind = 'tool' AND code = '/admin/compliance';

UPDATE tenancy.module_catalog
SET description = 'Compliance results, the rule book, and the targets each entity applies.'
WHERE module_code = 'compliance';

SELECT tenancy.rebuild_client_grants(c.id) FROM tenancy.clients AS c WHERE c.curated_modules;

NOTIFY pgrst, 'reload schema';
