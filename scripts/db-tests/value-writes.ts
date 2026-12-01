/**
 * Database test for golden_master.write_value with no value (an end) and golden_master.write_values,
 * the bulk call a save writes through: an end keeps the earlier part and its
 * receipt, and a list is applied in order, all of it or none.
 * See supabase/migrations/20261126160000_bulk_value_writes.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/value-writes.ts
 *
 * The checks are in value-writes.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'value-writes.sql'), 'utf8'));
    console.log('Value writes: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Value writes failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
