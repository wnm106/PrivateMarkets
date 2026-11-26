/**
 * Database test for coverage through links: who a responsibility or a follow
 * reaches, and who a review is routed to. See
 * supabase/migrations/20261125200000_coverage_through_links.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/coverage-walk.ts
 *
 * The checks are in coverage-walk.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'coverage-walk.sql'), 'utf8'));
    console.log('Coverage walk: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Coverage walk failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
