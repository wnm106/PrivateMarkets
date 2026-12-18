/**
 * Database test for the connection capability read (tenancy.my_capabilities).
 * See supabase/migrations/20270708100000_my_capabilities.sql and docs/API.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/connection-capabilities.ts
 *
 * The checks are in connection-capabilities.sql, inside a transaction that is
 * rolled back. The migration is applied in that transaction when the database
 * does not have it yet, so it can be checked before it is applied. Exits
 * non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const root = join(__dirname, '..', '..');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT to_regprocedure('tenancy.my_capabilities(uuid)') IS NOT NULL AS applied`);
    const applied = Boolean(rows[0]?.applied);
    const setup = applied ? '' : readFileSync(join(root, 'supabase/migrations/20270708100000_my_capabilities.sql'), 'utf8');
    const checks = readFileSync(join(__dirname, 'connection-capabilities.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Connection capabilities: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Connection capabilities failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
