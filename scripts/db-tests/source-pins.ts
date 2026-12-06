/**
 * Database test for pinned sources: a source pinned for one record's attribute
 * wins the golden-source decision after an open manual value, follows that
 * source's new values, falls through while it has none, and is written only by
 * someone who may change the record.
 * See supabase/migrations/20261214120000_pinned_golden_source.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/source-pins.ts
 *
 * The checks are in source-pins.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'source-pins.sql'), 'utf8'));
    console.log('Source pins: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Source pins failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
