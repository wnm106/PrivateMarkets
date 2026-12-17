/**
 * Database test for the CRM coverage revision. See
 * supabase/migrations/20270530100000_crm_coverage.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/crm-coverage.ts
 *
 * The checks are in crm-coverage.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'crm-coverage.sql'), 'utf8'));
    console.log('CRM coverage: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`CRM coverage failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
