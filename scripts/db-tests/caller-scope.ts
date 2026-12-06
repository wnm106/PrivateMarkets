/**
 * Database test for working out who the caller is once per transaction (docs/SCALING.md 3.2). See
 * supabase/migrations/20261214140000_caller_scope.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/caller-scope.ts
 *
 * The checks are in caller-scope.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'caller-scope.sql'), 'utf8'));
    console.log('Caller scope: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Caller scope failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
