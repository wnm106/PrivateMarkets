/**
 * Database test: the client a session entered decides its surfaces. See
 * supabase/migrations/20270330100000_entered_client_sets_surfaces.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/entered-client-surfaces.ts
 *
 * The checks are in entered-client-surfaces.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'entered-client-surfaces.sql'), 'utf8'));
    console.log('Entered client surfaces: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Entered client surfaces failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
