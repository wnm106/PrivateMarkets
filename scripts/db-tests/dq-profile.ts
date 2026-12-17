/**
 * Database test for the data profile (data patterns: docs/DATA_PATTERNS.md). See
 * supabase/migrations/20270570100000_dq_data_profile.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/dq-profile.ts
 *
 * The checks are in dq-profile.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'dq-profile.sql'), 'utf8'));
    console.log('Data profile: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Data profile failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
