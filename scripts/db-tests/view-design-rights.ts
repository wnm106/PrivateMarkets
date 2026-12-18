/**
 * Database test for the view design rights. See
 * supabase/migrations/20270709100000_view_design_rights.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/view-design-rights.ts
 *
 * The checks are in view-design-rights.sql, inside a transaction that is rolled
 * back. The migration is applied in that transaction when the database does
 * not have it yet, so it can be checked before it is applied. Exits non-zero on
 * any failure.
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
    const { rows } = await client.query(`
      SELECT EXISTS (SELECT 1 FROM tenancy.permissions WHERE permission_code = 'view.manage') AS permissions,
             EXISTS (SELECT 1 FROM tenancy.roles WHERE client_id IS NULL AND role_code = 'VIEW_DESIGNER') AS role
    `);
    const applied = Boolean(rows[0]?.permissions && rows[0]?.role);
    const setup = applied ? '' : readFileSync(join(root, 'supabase/migrations/20270709100000_view_design_rights.sql'), 'utf8');
    const checks = readFileSync(join(__dirname, 'view-design-rights.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`View design rights: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`View design rights failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
