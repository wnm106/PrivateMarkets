/**
 * Database test for golden_master.apply_value_changes, the call a feed load
 * writes its value changes through: touches as receipts, supersedes that keep
 * history, a change built on an earlier one, and failures reported one by one.
 * See supabase/migrations/20261124150000_apply_value_changes.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/value-changes.ts
 *
 * The checks are in value-changes.sql, inside a transaction that is rolled back.
 * Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    await client.query(readFileSync(join(__dirname, 'value-changes.sql'), 'utf8'));
    console.log('Value changes: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Value changes failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
