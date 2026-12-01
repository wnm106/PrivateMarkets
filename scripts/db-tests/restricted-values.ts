/**
 * Database test for restricted attributes: a value whose attribute names a
 * restricted_permission is read and written only by people who hold it in the
 * record's client, never by the assistant, and definer readers mask it.
 * See supabase/migrations/20261130120000_restricted_attributes.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/restricted-values.ts
 *
 * The checks are in restricted-values.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'restricted-values.sql'), 'utf8'));
    console.log('Restricted values: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Restricted values failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
