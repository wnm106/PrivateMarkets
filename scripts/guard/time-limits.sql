-- Functions the authenticated role can call that call a function with its own
-- statement_timeout, without one of their own (check-db.ts check 11).
-- $1: schemas Supabase owns, left out.
WITH limited AS (
  SELECT p.oid, n.nspname, p.proname,
         (SELECT split_part(s, '=', 2) FROM unnest(p.proconfig) AS s WHERE s LIKE 'statement_timeout=%') AS timeout
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE EXISTS (SELECT 1 FROM unnest(p.proconfig) AS s WHERE s LIKE 'statement_timeout=%')
)
SELECT DISTINCT gn.nspname || '.' || g.proname AS caller,
       l.nspname || '.' || l.proname AS callee,
       l.timeout
FROM pg_proc g
JOIN pg_namespace gn ON gn.oid = g.pronamespace
JOIN limited l
  ON l.oid <> g.oid
 AND g.prosrc ~ ('(^|[^a-z0-9_])(' || l.nspname || '\.)?' || l.proname || '\s*\(')
WHERE gn.nspname <> ALL ($1::text[])
  AND g.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'c')
  AND has_function_privilege('authenticated', g.oid, 'EXECUTE')
  AND NOT EXISTS (SELECT 1 FROM unnest(g.proconfig) AS s WHERE s LIKE 'statement_timeout=%')
ORDER BY 1, 2;
