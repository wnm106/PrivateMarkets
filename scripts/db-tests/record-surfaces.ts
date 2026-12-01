/**
 * Database test for record surfaces: who may set them and which applies to the caller. See
 * supabase/migrations/20261130180000_record_surfaces.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/record-surfaces.ts
 *
 * The checks are in record-surfaces.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'record-surfaces.sql'), 'utf8'));
    console.log('Record surfaces: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Record surfaces failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
