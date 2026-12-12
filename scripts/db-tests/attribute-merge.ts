/**
 * Database test for merging fields. See
 * supabase/migrations/20270200110000_attribute_merge.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/attribute-merge.ts
 *
 * The checks are in attribute-merge.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'attribute-merge.sql'), 'utf8'));
    console.log('Attribute merge: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Attribute merge failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
