-- SECURITY DEFINER functions that read attribute values past row security: they
-- name a value table, the winning-value reader or a read projection, and do not
-- mask what they return (golden_master.mask_restricted) or test each value
-- (golden_master.restricted_value_readable, hidden_attribute_ids,
-- restricted_permission). See supabase/migrations/20261130120000_restricted_attributes.sql.
WITH fns AS (
    SELECT n.nspname || '.' || p.proname AS fn, p.prosrc AS src
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_language l ON l.oid = p.prolang
    WHERE p.prosecdef
      AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'extensions', 'auth', 'storage', 'vault', 'realtime', 'graphql', 'graphql_public', 'pgsodium', 'net', 'supabase_functions', 'cron')
      AND n.nspname NOT LIKE 'pg\_%'
      AND l.lanname IN ('sql', 'plpgsql')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
)
SELECT DISTINCT fn AS function_name
FROM fns
WHERE src ~* '\m(entity_attribute_values|source_attribute_values|winning_attribute_values|current_golden_records|entity_master|fund_master|deal_master|issuer_master|security_master)\M'
  AND src !~* '\m(mask_restricted|restricted_value_readable|restricted_value_readable_for_record|hidden_attribute_ids|restricted_permission)\M'
ORDER BY 1;
