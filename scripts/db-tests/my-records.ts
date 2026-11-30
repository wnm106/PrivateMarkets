/**
 * Database test for accountable records: "My records" on data quality and one
 * person's assignments. See
 * supabase/migrations/20261126130000_my_records_and_person_filter.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/my-records.ts
 *
 * The checks are in my-records.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'my-records.sql'), 'utf8'));
    console.log('My records: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`My records failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
