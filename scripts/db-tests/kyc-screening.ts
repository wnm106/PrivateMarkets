/**
 * Database test for investor KYC screening: a provider's result is recorded
 * once, a hit is compared field by field with the list's values only, the
 * policy's approvals, and a decision that sets the result's outcome.
 * See supabase/migrations/20270450130000_kyc_screening.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/kyc-screening.ts
 *
 * The checks are in kyc-screening.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'kyc-screening.sql'), 'utf8'));
    console.log('KYC screening: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`KYC screening failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
