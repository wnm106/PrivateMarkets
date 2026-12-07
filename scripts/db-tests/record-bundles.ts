/**
 * Database test for record bundles: a draft of related records promotes whole, as the caller under
 * row security, or not at all; a value someone else changed since stops it; and a promoted bundle
 * reverts exactly. See supabase/migrations/20261214160000_record_bundles.sql and docs/RECORD_BUNDLES.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/record-bundles.ts
 *
 * The checks are in record-bundles.sql, inside a transaction that is rolled back. When the database
 * does not have the migration yet, it goes in first, inside the same transaction, so the migration
 * can be checked before it is applied; nothing is kept. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const root = join(__dirname, '..', '..');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT to_regprocedure('public.bundle_promote(uuid)') IS NOT NULL AS applied`);
    const applied = Boolean(rows[0]?.applied);
    const setup = applied ? '' : readFileSync(join(root, 'supabase/migrations/20261214160000_record_bundles.sql'), 'utf8');
    const checks = readFileSync(join(__dirname, 'record-bundles.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Record bundles: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Record bundles failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
