/**
 * Database test for data quality rules a client owns and shared rules a client switches off. See
 * supabase/migrations/20261129160000_client_dq_rules.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/client-dq-rules.ts
 *
 * The checks are in client-dq-rules.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'client-dq-rules.sql'), 'utf8'));
    console.log('Client DQ rules: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Client DQ rules failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
