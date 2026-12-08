/**
 * Database test for the Data quality dashboard kept for a minute. See
 * supabase/migrations/20270101130000_dq_dashboard_minute_cache.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/dq-dashboard-kept.ts
 *
 * The checks are in dq-dashboard-kept.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'dq-dashboard-kept.sql'), 'utf8'));
    console.log('Kept dashboard: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Kept dashboard failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
