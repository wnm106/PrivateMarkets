/**
 * Guardrail checks against a database built from supabase/migrations.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/guard/check-db.ts
 *
 * 1. No database function names a rule, client or entity by its code
 *    (hardcodes.sql). scripts/guard/allowlist.json holds the exceptions, each
 *    with a reason:
 *      [{ "kind": "rule", "function": "compliance.example", "code": "SOME_RULE", "reason": "..." }]
 *    Keep it empty.
 * 2. Provisional rows are read only where docs/PROVISIONAL_RECORDS.md says
 *    (provisional.sql). A function that names a provisional table or column is
 *    listed in provisional-readers.json with a reason, and a function that
 *    takes p_scope defaults it to null and passes it through
 *    entity_instances.scope_for_caller.
 * 3. Every function that reads the entity attribute tables directly is listed
 *    as a db line in direct-reads.txt (direct-reads.sql). That list only
 *    shrinks; npm run guard refuses new lines.
 *
 * 4. No record exists without a parent its entity type requires
 *    (required-parents.sql). The application refuses to create one; this
 *    catches a migration or a seed, which write rows directly.
 *
 * 5. Every industry value is a code on the industry list
 *    (registered-industry.sql): reports group by it, so text off the list
 *    would be a classification nobody registered.
 *
 * 6. Every industry concentration result groups on a code on the industry
 *    list (registered-industry-results.sql). The engine snapshots
 *    group_by_value as it read the record, so a value normalised onto the
 *    list, or a code renamed, after a run leaves a stale group that surfaces
 *    beside the corrected one. A migration that changes an industry code must
 *    re-map these rows in the same migration; this catches one that forgets.
 *
 * 7. A SECURITY DEFINER function reads past row security, so one that reads
 *    attribute values masks what it returns (golden_master.mask_restricted) or
 *    tests each value (golden_master.restricted_value_readable), or is listed
 *    in restricted-readers.json with a reason (restricted-readers.sql).
 *    Otherwise it would hand restricted values to people without their
 *    permission (supabase/migrations/20261130120000_restricted_attributes.sql).
 *
 * 8. Every attribute a scored position rule measures is one a pro forma buy
 *    fills (proforma-coverage.sql): FUNDED_PAR_AMOUNT, UNFUNDED_COMMITMENT_AMOUNT,
 *    MARKET_VALUE, or a POSITION attribute whose metadata sets proforma_amount.
 *    Otherwise the pro forma misses the buy and capacity calls the fund
 *    uncapped on that rule. proforma-coverage.json lists the exceptions by rule
 *    and attribute, each with a reason.
 *
 * 8. Every table has a class in scripts/cells/tables.json (docs/SCALING.md
 *    4.6), and every listed table exists. A child names its parent table and
 *    one of its own columns, and the parent is a client or child table, so a
 *    move between databases can find each row's client.
 *
 * 9. Only tenancy.caller_scope, tenancy.caller_identity and
 *    tenancy.caller_scope_reset set a tenancy.* setting (docs/SCALING.md 3.2).
 *    The row security policies trust tenancy.scope and tenancy.identity, so no
 *    other function, and no caller, may write them.
 *
 * 10. Every table a kept answer could read (golden_master, entity_instances,
 *    metadata_register, compliance, data_quality, tenancy.entity_grants) is in
 *    kept.source_tables, watched or not with a reason, and each watched one has
 *    its three change triggers, so a kept answer cannot miss a write
 *    (20270101140000). Register a new table with kept.watch or kept.unwatched.
 *
 * 11. A function the authenticated role can call, that calls a function with its
 *    own statement_timeout, carries a statement_timeout too (time-limits.sql).
 *    PostgREST applies only the called function's own limit; without one the
 *    call keeps the role's 8 s and the inner function's longer limit never
 *    starts (20270400100000: the Data quality page timed out this way).
 *
 * An entry in any list that no longer matches fails the check, so no list can
 * go stale. A pro forma coverage entry is judged only where its rule is scored.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

interface Finding { kind: string; function_name: string; code: string }
interface Allowed { kind: string; function: string; code: string; reason: string }
interface ProvisionalFinding { kind: string; function_name: string; detail: string }
interface ProvisionalReader { function: string; reason: string }
interface DirectRead { function_name: string; table_name: string }
interface Unfilled { rule_code: string; client_code: string | null; side: string; attribute_code: string; problem: string }
interface UnfilledAllowed { rule: string; attribute: string; reason: string }

const dir = join(__dirname);
const read = (name: string) => readFileSync(join(dir, name), 'utf8');

async function hardcodes(db: Client, problems: string[]) {
  const allowed = JSON.parse(read('allowlist.json')) as Allowed[];
  const { rows } = await db.query<Finding>(read('hardcodes.sql'));
  const key = (kind: string, fn: string, code: string) => `${kind}|${fn}|${code}`;
  const allowedKeys = new Set(allowed.map((item) => key(item.kind, item.function, item.code)));
  const found = new Set(rows.map((row) => key(row.kind, row.function_name, row.code)));
  for (const row of rows) {
    if (!allowedKeys.has(key(row.kind, row.function_name, row.code))) problems.push(`${row.function_name} names the ${row.kind} ${row.code}`);
  }
  for (const item of allowed) {
    if (!item.reason) problems.push(`allowlist entry ${item.function} ${item.code} has no reason`);
    if (!found.has(key(item.kind, item.function, item.code))) problems.push(`allowlist entry ${item.function} ${item.code} no longer matches; remove it`);
  }
  return allowed.length;
}

async function provisional(db: Client, problems: string[]) {
  const readers = JSON.parse(read('provisional-readers.json')) as ProvisionalReader[];
  const { rows } = await db.query<ProvisionalFinding>(read('provisional.sql'));
  const listed = new Set(readers.map((item) => item.function));
  const holding = new Set(rows.filter((row) => row.kind === 'held-rows').map((row) => row.function_name));
  for (const row of rows) {
    if (row.kind === 'held-rows' && !listed.has(row.function_name)) {
      problems.push(`${row.function_name} reads provisional rows but is not in provisional-readers.json. Read them through the shared readers, or list it with a reason`);
    }
    if (row.kind === 'scope-arg') {
      problems.push(`${row.function_name}(${row.detail}) takes p_scope but does not default it to null and pass it through entity_instances.scope_for_caller(p_scope)`);
    }
  }
  for (const item of readers) {
    if (!item.reason) problems.push(`provisional-readers.json entry ${item.function} has no reason`);
    if (!holding.has(item.function)) problems.push(`provisional-readers.json entry ${item.function} no longer reads provisional rows; remove it`);
  }
  return readers.length;
}

async function directReads(db: Client, problems: string[]) {
  const listed = new Set(
    read('direct-reads.txt').split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts[0] === 'db' && parts.length === 3)
      .map(([, fn, table]) => `${fn} ${table}`),
  );
  const { rows } = await db.query<DirectRead>(read('direct-reads.sql'));
  const found = new Set(rows.map((row) => `${row.function_name} ${row.table_name}`));
  for (const key of found) {
    if (!listed.has(key)) problems.push(`${key.replace(' ', ' reads ')} directly. Read it through the shared readers (docs/PROVISIONAL_RECORDS.md)`);
  }
  for (const key of listed) {
    if (!found.has(key)) problems.push(`direct-reads.txt line "db ${key}" no longer matches; remove it`);
  }
  return found.size;
}

async function requiredParents(db: Client, problems: string[]) {
  const found = (await db.query<{ domain_code: string; entity_code: string; relationship_code: string; required_domain_code: string }>(read('required-parents.sql'))).rows;
  // One line per entity type and missing parent, with a few codes, so 100 rows read as one problem.
  const groups = new Map<string, string[]>();
  for (const row of found) {
    const key = `${row.domain_code} without ${row.required_domain_code} (${row.relationship_code})`;
    groups.set(key, [...(groups.get(key) || []), row.entity_code]);
  }
  for (const [key, codes] of groups) {
    problems.push(`${codes.length} ${key}: ${codes.slice(0, 5).join(', ')}${codes.length > 5 ? ', ...' : ''}. Link each to its parent in the migration or seed that creates it`);
  }
  return found.length;
}

async function registeredIndustry(db: Client, problems: string[]) {
  const found = (await db.query<{ domain_code: string; entity_code: string; golden_value: string }>(read('registered-industry.sql'))).rows;
  if (found.length) {
    const words = [...new Set(found.map((row) => `"${row.golden_value}"`))];
    problems.push(`${found.length} industry value(s) are not a code on the industry list (${words.slice(0, 5).join(', ')}${words.length > 5 ? ', ...' : ''}) on ${found.slice(0, 5).map((row) => row.entity_code).join(', ')}${found.length > 5 ? ', ...' : ''}. Write the Moody's industry code in the migration or seed that sets it`);
  }
  return found.length;
}

async function registeredIndustryResults(db: Client, problems: string[]) {
  const found = (await db.query<{ rule_code: string; group_by_value: string }>(read('registered-industry-results.sql'))).rows;
  if (found.length) {
    const words = [...new Set(found.map((row) => `"${row.group_by_value}"`))];
    problems.push(`${found.length} industry concentration result group(s) are not a code on the industry list (${words.slice(0, 5).join(', ')}${words.length > 5 ? ', ...' : ''}) for ${found.slice(0, 5).map((row) => row.rule_code).join(', ')}${found.length > 5 ? ', ...' : ''}. Re-map the results in the migration that changes the code`);
  }
  return found.length;
}

async function restrictedReaders(db: Client, problems: string[]) {
  const listed = JSON.parse(read('restricted-readers.json')) as ProvisionalReader[];
  const { rows } = await db.query<{ function_name: string }>(read('restricted-readers.sql'));
  const found = new Set(rows.map((row) => row.function_name));
  const names = new Set(listed.map((item) => item.function));
  for (const fn of found) {
    if (!names.has(fn)) problems.push(`${fn} is SECURITY DEFINER and reads attribute values without masking them. Return golden_master.mask_restricted(<result>), test each value with golden_master.restricted_value_readable, or list it in restricted-readers.json with a reason`);
  }
  for (const item of listed) {
    if (!item.reason) problems.push(`restricted-readers.json entry ${item.function} has no reason`);
    if (!found.has(item.function)) problems.push(`restricted-readers.json entry ${item.function} no longer reads values unmasked; remove it`);
  }
  return listed.length;
}

async function proformaCoverage(db: Client, problems: string[]) {
  const allowed = JSON.parse(read('proforma-coverage.json')) as UnfilledAllowed[];
  const { rows } = await db.query<Unfilled>(read('proforma-coverage.sql'));
  const key = (rule: string, attribute: string) => `${rule}|${attribute}`;
  const allowedKeys = new Set(allowed.map((item) => key(item.rule, item.attribute)));
  const found = new Set(rows.map((row) => key(row.rule_code, row.attribute_code)));
  // A rule is scored only where a threshold applies it to a fund, and those rows are
  // often seed data. An entry for a rule this database does not score cannot be judged.
  const scored = new Set((await db.query<{ rule_code: string }>(
    'SELECT r.rule_code FROM compliance.rules r WHERE EXISTS (SELECT 1 FROM compliance.rule_thresholds t WHERE t.rule_id = r.id AND t.applies)',
  )).rows.map((row) => row.rule_code));
  for (const row of rows) {
    if (allowedKeys.has(key(row.rule_code, row.attribute_code))) continue;
    const who = row.client_code ? ` (${row.client_code})` : '';
    problems.push(row.problem === 'not-on-positions'
      ? `${row.rule_code}${who} reads ${row.attribute_code} off positions for its ${row.side}, but ${row.attribute_code} is not a position attribute, so neither the book nor a buy carries it. Read it through a path or a weighted term, or list it in proforma-coverage.json with a reason`
      : `${row.rule_code}${who} measures ${row.attribute_code} in its ${row.side}, but a pro forma buy does not fill it, so the buy counts as zero. Set proforma_amount in its attribute_register metadata (true, or {"divide_by": "<security attribute>"}), or list it in proforma-coverage.json with a reason`);
  }
  for (const item of allowed) {
    if (!item.reason) problems.push(`proforma-coverage.json entry ${item.rule} ${item.attribute} has no reason`);
    if (scored.has(item.rule) && !found.has(key(item.rule, item.attribute))) problems.push(`proforma-coverage.json entry ${item.rule} ${item.attribute} no longer matches; remove it`);
  }
  return allowed.length;
}

const SUPABASE_SCHEMAS = ['pg_catalog', 'information_schema', 'pg_toast', 'auth', 'storage', 'vault', 'supabase_migrations', 'extensions', 'realtime', 'graphql', 'graphql_public', 'net', 'pgsodium', 'supabase_functions', 'cron'];

async function tableClasses(db: Client, problems: string[]) {
  const file = JSON.parse(readFileSync(join(dir, '..', 'cells', 'tables.json'), 'utf8')) as { tables: Record<string, string> };
  const { rows } = await db.query<{ name: string; columns: string[] }>(
    `SELECT n.nspname || '.' || c.relname AS name, array_agg(a.attname::text) AS columns
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname <> ALL ($1::text[]) AND n.nspname NOT LIKE 'pg_temp%'
      GROUP BY 1`,
    [SUPABASE_SCHEMAS],
  );
  const columns = new Map(rows.map((row) => [row.name, new Set(row.columns)]));
  for (const name of columns.keys()) {
    if (!file.tables[name]) problems.push(`${name} has no class in scripts/cells/tables.json. Add it as client, child:<parent table>.<column>, catalog or platform`);
  }
  for (const [name, kind] of Object.entries(file.tables)) {
    const own = columns.get(name);
    if (!own) { problems.push(`scripts/cells/tables.json lists ${name}, which does not exist; remove it`); continue; }
    if (kind === 'client') {
      if (!own.has('client_id') && name !== 'tenancy.clients') problems.push(`scripts/cells/tables.json classes ${name} as client, but it has no client_id`);
    } else if (kind.startsWith('child:')) {
      const target = kind.slice('child:'.length);
      const column = target.slice(target.lastIndexOf('.') + 1);
      const parent = target.slice(0, target.lastIndexOf('.'));
      if (!own.has(column)) problems.push(`scripts/cells/tables.json: ${name} has no column ${column} (${kind})`);
      const parentKind = file.tables[parent];
      if (!parentKind || !(parentKind === 'client' || parentKind.startsWith('child:'))) problems.push(`scripts/cells/tables.json: the parent of ${name}, ${parent}, is not a client or child table`);
    } else if (kind !== 'catalog' && kind !== 'platform') {
      problems.push(`scripts/cells/tables.json: ${name} has the unknown class ${kind}`);
    }
  }
  return columns.size;
}

const SCOPE_WRITERS = new Set(['tenancy.caller_scope', 'tenancy.caller_identity', 'tenancy.caller_scope_reset']);

async function scopeWriters(db: Client, problems: string[]) {
  const { rows } = await db.query<{ function_name: string }>(
    `SELECT DISTINCT n.nspname || '.' || p.proname AS function_name
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname <> ALL ($1::text[])
        AND (p.prosrc ~* $2 OR p.prosrc ~* $3
          OR EXISTS (SELECT 1 FROM unnest(p.proconfig) AS setting WHERE setting LIKE 'tenancy.%'))`,
    [SUPABASE_SCHEMAS, String.raw`set_config\s*\(\s*'tenancy\.`, String.raw`\mset\s+(local\s+)?tenancy\.`],
  );
  for (const row of rows) {
    if (!SCOPE_WRITERS.has(row.function_name)) problems.push(`${row.function_name} sets a tenancy.* setting. Only tenancy.caller_scope and tenancy.caller_identity write who the caller is (docs/SCALING.md 3.2)`);
  }
  return rows.length;
}

const KEPT_SOURCE_SCHEMAS = ['golden_master', 'entity_instances', 'metadata_register', 'compliance', 'data_quality'];

async function keptSources(db: Client, problems: string[]) {
  const present = await db.query(`SELECT to_regclass('kept.source_tables') IS NOT NULL AS ok`);
  if (!present.rows[0].ok) return 0;
  const { rows } = await db.query<{ name: string; watched: boolean | null; triggers: number }>(
    `SELECT t.name, s.watched,
            (SELECT count(*)::int FROM pg_trigger g WHERE g.tgrelid = t.name::regclass AND g.tgname LIKE 'kept_source_%') AS triggers
       FROM (SELECT n.nspname || '.' || c.relname AS name
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname = ANY ($1::text[])
             UNION SELECT 'tenancy.entity_grants') t
       LEFT JOIN kept.source_tables s ON s.table_name = t.name`,
    [KEPT_SOURCE_SCHEMAS],
  );
  for (const row of rows) {
    if (row.watched === null) problems.push(`${row.name} is not in kept.source_tables. Call kept.watch('${row.name}') in its migration (or kept.unwatched with why), so kept answers see its writes`);
    else if (row.watched && row.triggers !== 3) problems.push(`${row.name} is watched for kept answers but has ${row.triggers} of its 3 triggers. Call kept.watch('${row.name}') again`);
  }
  return rows.filter((row) => row.watched).length;
}

async function timeLimits(db: Client, problems: string[]) {
  const { rows } = await db.query<{ caller: string; callee: string; timeout: string }>(read('time-limits.sql'), [SUPABASE_SCHEMAS]);
  for (const row of rows) {
    problems.push(`${row.caller} calls ${row.callee}, which sets statement_timeout ${row.timeout}, but has no statement_timeout of its own, so a signed-in call stops at the role's limit. Add SET statement_timeout = '${row.timeout}' to ${row.caller}`);
  }
  return rows.length;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL to a database built from supabase/migrations.');
  const db = new Client({ connectionString: url });
  await db.connect();
  const problems: string[] = [];
  let counts: number[];
  try {
    counts = [await hardcodes(db, problems), await provisional(db, problems), await directReads(db, problems), await requiredParents(db, problems), await registeredIndustry(db, problems), await registeredIndustryResults(db, problems), await restrictedReaders(db, problems), await proformaCoverage(db, problems), await tableClasses(db, problems), await scopeWriters(db, problems), await keptSources(db, problems), await timeLimits(db, problems)];
  } finally {
    await db.end();
  }
  if (problems.length) {
    console.error(`Guardrails (database): ${problems.length} problem(s). See docs/GUARDRAILS.md.\n`);
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(2);
  }
  console.log(`Guardrails (database): no function names a rule, client or entity by code (${counts[0]} allowed); provisional rows are read only by the ${counts[1]} listed reader(s); ${counts[2]} direct read(s) left to move onto the shared readers; no record is missing a parent its entity type requires; every industry value is on the industry list; every industry concentration result groups on the industry list; definer functions mask restricted values (${counts[6]} listed that return none); a pro forma buy fills every attribute a scored position rule measures (${counts[7]} listed exception(s)); all ${counts[8]} tables have a class for moving a client; only the caller scope functions set tenancy.* settings; kept answers watch ${counts[10]} source tables; every signed-in wrapper of a time-limited function carries its limit.`);
}

main().catch((error) => { console.error(error); process.exit(1); });
