/**
 * Database test for the accounting engine per client: off stops and refuses, on queues a run, read as known.
 * See supabase/migrations/20270240100000_accounting_engine_switch.sql and docs/CASH_POSTING.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-engine-switch.ts
 *
 * The checks are in accounting-engine-switch.sql, inside a transaction that is rolled back. The shared
 * setup goes in first, with the migration when the database does not have it yet; nothing is kept.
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
    const checks = readFileSync(join(__dirname, 'accounting-engine-switch.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting engine switch: every check passed${missing.length ? ' (migration not applied yet: checked inside the transaction and rolled back)' : ''}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting engine switch failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
