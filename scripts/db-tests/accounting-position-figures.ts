/**
 * Database test for the books' figures on each position: written for the day each belongs to, only
 * where they differ, as a new version an earlier Known does not see, and never by an as-known run.
 * See supabase/migrations/20261213120000_accounting_position_figures.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-position-figures.ts
 *
 * The checks are in accounting-position-figures.sql, inside a transaction that is rolled back.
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
    const checks = readFileSync(join(__dirname, 'accounting-position-figures.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting position figures: every check passed${applied ? '' : ' (migrations not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting position figures failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
