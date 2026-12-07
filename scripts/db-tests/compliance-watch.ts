/**
 * Database test for the compliance watch: a write to anything a rule reads marks the results it touches
 * dirty (only those anchors and dates), a run is queued per rule and date, and a run clears only what
 * was dirty before it was claimed.
 * See supabase/migrations/20261219130000_compliance_dirty_scopes.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/compliance-watch.ts
 *
 * The checks are in compliance-watch.sql, inside a transaction that is rolled back. When the database
 * does not have the migration yet it goes in too, so it can be checked before it is applied; nothing is kept.
 * Exits non-zero on any failure.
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
    const { rowCount } = await client.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'compliance' AND table_name = 'dirty_scopes'`,
    );
    const applied = Boolean(rowCount);
    const setup = applied ? '' : readFileSync(join(root, 'supabase/migrations/20261219130000_compliance_dirty_scopes.sql'), 'utf8');
    const checks = readFileSync(join(__dirname, 'compliance-watch.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Compliance watch: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Compliance watch failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
