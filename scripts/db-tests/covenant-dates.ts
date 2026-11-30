/**
 * Database test for the dates a covenant quarter is read at: the definition and level of the
 * quarter end, and the statement figures on file on the As Of date. The stored value, the test and
 * the statement's Covenant section must agree.
 * See supabase/migrations/20261127220000_covenant_latest_statement_figures.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/covenant-dates.ts
 *
 * The checks are in covenant-dates.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'covenant-dates.sql'), 'utf8'));
    console.log('Covenant dates: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Covenant dates failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
