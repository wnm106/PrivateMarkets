/**
 * Database test for summary views: group by, totals, ordering and opening a
 * summary row's records in reporting.grid. See
 * supabase/migrations/20261201130000_grid_summaries.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/view-summaries.ts
 *
 * The checks are in view-summaries.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'view-summaries.sql'), 'utf8'));
    console.log('View summaries: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`View summaries failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
