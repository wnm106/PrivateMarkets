/**
 * Database test for the agent notice queue.
 * See supabase/migrations/20270390100000_agent_notices.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/agent-notices.ts
 *
 * The checks are in agent-notices.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'agent-notices.sql'), 'utf8'));
    console.log('Agent notices: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Agent notices failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
