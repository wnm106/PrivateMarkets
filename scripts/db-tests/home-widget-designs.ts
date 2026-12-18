/**
 * Database test for home widgets designed with the assistant (docs/HOME_WIDGETS.md).
 * See supabase/migrations/20270730100000_home_widget_designs.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/home-widget-designs.ts
 *
 * The checks are in home-widget-designs.sql, inside a transaction that is rolled back. The migration goes in
 * first when the database does not have it yet, so it can be checked before it is applied. Exits non-zero on any failure.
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
    const { rows } = await client.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'ops' AND table_name = 'home_widget_designs' AND column_name = 'spec') AS applied`,
    );
    const applied = Boolean(rows[0]?.applied);
    const setup = [
      applied ? '' : readFileSync(join(root, 'supabase/migrations/20270730100000_home_widget_designs.sql'), 'utf8'),
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'home-widget-designs.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Home widget designs: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Home widget designs failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
