/**
 * Database test for a support agent account. See
 * supabase/migrations/20261203170000_support_agent_accounts.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/support-agent.ts
 *
 * The checks are in support-agent.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'support-agent.sql'), 'utf8'));
    console.log('Support agent: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Support agent failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
