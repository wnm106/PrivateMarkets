/**
 * Database test for covenant targets written at load: storing a statement's covenant limits writes
 * its compliance.rule_thresholds rows from the rule's target_from metadata, so the quarter is scored.
 * A restated limit updates the row, a blank limit writes none, and a queued calculation writes too.
 * See supabase/migrations/20261228120000_covenant_targets_from_limits.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/covenant-targets.ts
 *
 * The checks are in covenant-targets.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'covenant-targets.sql'), 'utf8'));
    console.log('Covenant targets: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Covenant targets failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
