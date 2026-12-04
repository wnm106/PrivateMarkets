/**
 * Database test for elections on the record they are for: a book's, facility's or position's policy is
 * a dated attribute, a client's policy is still a row, and choices are still checked.
 * See supabase/migrations/20261213140000_accounting_elections.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-elections.ts
 *
 * The checks are in accounting-elections.sql, inside a transaction that is rolled back.
 * The shared setup (supabase/seed/accounting_standard.sql) goes in first, inside the
 * same transaction. When the database does not have the migrations yet, they go in
 * too, so they can be checked before they are applied; nothing is kept.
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
    const checks = readFileSync(join(__dirname, 'accounting-elections.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting elections: every check passed${applied ? '' : ' (migrations not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting elections failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
