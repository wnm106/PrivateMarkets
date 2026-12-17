/**
 * Database test for records a complete load leaves out (docs/LOAD_ABSENCE.md): a
 * closure written the way the loader writes it holds As Of the file and Known from
 * the load, a revert puts the value and the link back, and a map's scope is versioned.
 * See supabase/migrations/20270220120000_load_absence.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/load-absence.ts
 *
 * The checks are in load-absence.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'load-absence.sql'), 'utf8'));
    console.log('Load absence: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Load absence failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
