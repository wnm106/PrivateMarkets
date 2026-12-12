/**
 * Database test for new-field candidates, decisions and Known dates on aliases. See
 * supabase/migrations/20270220100000_new_field_candidates.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/new-fields.ts
 *
 * The checks are in new-fields.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'new-fields.sql'), 'utf8'));
    console.log('New fields: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`New fields failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
