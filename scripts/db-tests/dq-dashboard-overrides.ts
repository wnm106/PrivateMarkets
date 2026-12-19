/**
 * Database test for the lean Data quality dashboard: only ready overrides on the
 * page, every override read on its own, stale values kept. See
 * supabase/migrations/20270720100000_dq_dashboard_lean.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/dq-dashboard-overrides.ts
 *
 * The checks are in dq-dashboard-overrides.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'dq-dashboard-overrides.sql'), 'utf8'));
    console.log('Lean dashboard: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Lean dashboard failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
