/**
 * Database test for rule conditions matched for many records at once: the same
 * answer as one record at a time. See
 * supabase/migrations/20270715100000_match_conditions_for_many_records.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/condition-sets.ts
 *
 * The checks are in condition-sets.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'condition-sets.sql'), 'utf8'));
    console.log('Condition sets: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Condition sets failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
