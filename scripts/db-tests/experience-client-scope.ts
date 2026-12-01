/**
 * Database test for record experience client scope: a client designs its own
 * working screens and cannot write shared ones or another client's. See
 * supabase/migrations/20261201150000_record_experiences_client_writes.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/experience-client-scope.ts
 *
 * The checks are in experience-client-scope.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'experience-client-scope.sql'), 'utf8'));
    console.log('Experience client scope: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Experience client scope failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
