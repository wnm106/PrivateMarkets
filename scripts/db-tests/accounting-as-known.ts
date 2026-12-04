/**
 * Database test for As Of and Known on the books: entries read on the day they belong to, and as-known
 * runs kept beside the live books, read by run, never posted or listed as the last run, found again by
 * the minute they were asked for, and pruned. See
 * supabase/migrations/20261213110000_accounting_as_known_runs.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-as-known.ts
 *
 * The checks are in accounting-as-known.sql, inside a transaction that is rolled back.
 * The shared setup (supabase/seed/accounting_standard.sql) goes in first, inside the
 * same transaction. When the database does not have the migration yet, it goes in
 * too, so the migration can be checked before it is applied; nothing is kept.
 * Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { accountingSeed } from './accounting-seed';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const { sql: setup, missing } = await accountingSeed(client);
    const applied = missing.length === 0;
    const checks = readFileSync(join(__dirname, 'accounting-as-known.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting as known: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting as known failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
