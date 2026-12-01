/**
 * Database test for a background job running in its own client. See
 * supabase/migrations/20261201190000_jobs_run_in_their_own_client.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/job-client.ts
 *
 * The checks are in job-client.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'job-client.sql'), 'utf8'));
    console.log('Job client: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Job client failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
