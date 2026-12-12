/**
 * Database test for the BDC rule library: the RIC and BDC quarter-end tests as compliance rules on
 * the fund. Sets up a BDC with two quarters (the second filed tomorrow), runs
 * supabase/seed/bdc_compliance_rules.sql, then checks the targets it writes, that each test reads
 * the latest quarter on or before the As Of date as known at the Knowledge date, the statuses, and
 * the page's read (compliance.latest_results_as_of). Running the seed twice writes no second target.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/bdc-compliance-rules.ts
 *
 * Everything runs in one transaction that is rolled back. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => { if (!/already exists, skipping/.test(notice.message)) console.log(`${notice.severity}: ${notice.message}`); });
  await client.connect();
  const seed = readFileSync(join(__dirname, '../../supabase/seed/bdc_compliance_rules.sql'), 'utf8');
  try {
    await client.query('BEGIN');
    await client.query(readFileSync(join(__dirname, 'bdc-compliance-rules.sql'), 'utf8'));
    await client.query(seed);
    await client.query(seed);
    await client.query(readFileSync(join(__dirname, 'bdc-compliance-rules-checks.sql'), 'utf8'));
    console.log('BDC compliance rules: every check passed.');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => {
  console.error(`BDC compliance rules failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
