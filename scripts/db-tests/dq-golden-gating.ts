/**
 * Database test for golden-source gating: a data quality rule flagged
 * gates_golden checks each source value as the waterfall reaches it. A failing
 * value is held, the next source wins, and the hold is logged, closed when the
 * values change, kept or accepted by a person, and read by the Quality tab.
 * See supabase/migrations/20261227100000_dq_golden_gating.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/dq-golden-gating.ts
 *
 * The checks are in dq-golden-gating.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'dq-golden-gating.sql'), 'utf8'));
    console.log('DQ golden gating: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`DQ golden gating failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
