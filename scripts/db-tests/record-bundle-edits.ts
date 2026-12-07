/**
 * Database test for record bundle edits: a person starts, changes, lists and discards their own
 * draft, nobody else may, and a draft built only through public.bundle_edit promotes. See
 * supabase/migrations/20261214170000_record_bundle_edits.sql and docs/RECORD_BUNDLES.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/record-bundle-edits.ts
 *
 * The checks are in record-bundle-edits.sql, inside a transaction that is rolled back. When the
 * database does not have the bundle migrations yet, they go in first, inside the same transaction,
 * so they can be checked before they are applied; nothing is kept. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const root = join(__dirname, '..', '..');
const MIGRATIONS: Array<[string, string]> = [
  ['public.bundle_promote(uuid)', 'supabase/migrations/20261214160000_record_bundles.sql'],
  ['public.bundle_edit(uuid,jsonb)', 'supabase/migrations/20261214170000_record_bundle_edits.sql'],
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const missing: string[] = [];
    for (const [fn, file] of MIGRATIONS) {
      const { rows } = await client.query('SELECT to_regprocedure($1) IS NOT NULL AS applied', [fn]);
      if (!rows[0]?.applied) missing.push(file);
    }
    const setup = missing.map((file) => readFileSync(join(root, file), 'utf8')).join('\n');
    const checks = readFileSync(join(__dirname, 'record-bundle-edits.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Record bundle edits: every check passed${missing.length ? ` (not applied yet, checked inside the transaction and rolled back: ${missing.join(', ')})` : ''}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Record bundle edits failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
