/**
 * Database test for golden_master.entity_attribute_values partitioned by client and by current,
 * past periods and superseded rows: rows that move keep what they recorded,
 * their golden source history and their receipts.
 * See supabase/migrations/20261128110000_partition_values_by_client.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/value-partitions.ts
 *
 * The checks are in value-partitions.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'value-partitions.sql'), 'utf8'));
    console.log('Value partitions: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Value partitions failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
