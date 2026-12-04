/**
 * Database test for the accounting watch: a value on a record that feeds a book queues one run of it,
 * a running book holds the cursor, and the engine's own figures queue nothing.
 * See supabase/migrations/20261213130000_accounting_watch.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-watch.ts
 *
 * The checks are in accounting-watch.sql, inside a transaction that is rolled back.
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
    const checks = readFileSync(join(__dirname, 'accounting-watch.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting watch: every check passed${applied ? '' : ' (migrations not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting watch failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
