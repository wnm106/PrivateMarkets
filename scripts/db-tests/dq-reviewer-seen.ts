/**
 * Database test for the data quality reviewer's memory of what a full pass sent. See
 * supabase/migrations/20270460100000_dq_reviewer_seen.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/dq-reviewer-seen.ts
 *
 * The checks are in dq-reviewer-seen.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'dq-reviewer-seen.sql'), 'utf8'));
    console.log('DQ reviewer memory: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`DQ reviewer memory failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
