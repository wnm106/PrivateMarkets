/**
 * Database test for the investor KYC model: kyc.assess_risk scores each
 * factor and rates by the client's bands (Prohibited on a prohibiting value),
 * kyc.investor_standing reads the stored status, Refresh due, an open
 * sanctions hit as it was known, and an administrator's case per fund,
 * kyc.effective_ownership multiplies down each chain, and kyc.requirements_for
 * follows the rules, the due level and the ownership threshold.
 * See supabase/migrations/20270450110000_investor_kyc_model.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/kyc-model.ts
 *
 * The checks are in kyc-model.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'kyc-model.sql'), 'utf8'));
    console.log('KYC model: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`KYC model failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
