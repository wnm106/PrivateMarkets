/**
 * Database test for onboarding runs. See supabase/migrations/20270280100000_onboarding_runs.sql and
 * docs/ONBOARDING.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/onboarding-runs.ts
 *
 * The checks are in onboarding-runs.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'onboarding-runs.sql'), 'utf8'));
    console.log('Onboarding runs: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Onboarding runs failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
