/**
 * Database test for support requests. See
 * supabase/migrations/20261203180000_support_requests.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/support-requests.ts
 *
 * The checks are in support-requests.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'support-requests.sql'), 'utf8'));
    console.log('Support requests: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Support requests failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
