/**
 * Database test for agent track records, precedents and autonomy grants. See
 * supabase/migrations/20261129120000_agent_track_record_and_autonomy.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/agent-autonomy.ts
 *
 * The checks are in agent-autonomy.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'agent-autonomy.sql'), 'utf8'));
    console.log('Agent autonomy: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Agent autonomy failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
