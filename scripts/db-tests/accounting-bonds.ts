/**
 * Database test for bond coupon schedules and accrued interest on bond trades: the security and cash
 * flow attributes, the accrued interest effects and event types, setup_for's accruedInterest, and a
 * trade's settle date and accrued interest kept through a run's events. See
 * supabase/migrations/20261212100000_accounting_bond_coupons.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-bonds.ts
 *
 * The checks are in accounting-bonds.sql, inside a transaction that is rolled back.
 * The shared setup (supabase/seed/accounting_standard.sql) goes in first, inside the
 * same transaction. When the database does not have the migration yet, it goes in
 * too, so the migration can be checked before it is applied; nothing is kept.
 * Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { accountingSeed } from './accounting-seed';

const root = join(__dirname, '..', '..');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const { rows } = await client.query(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'event_types' AND column_name = 'accrued_interest') AS applied`);
    const applied = Boolean(rows[0]?.applied);
    const setup = [
      applied ? '' : readFileSync(join(root, 'supabase/migrations/20261212100000_accounting_bond_coupons.sql'), 'utf8'),
      (await accountingSeed(client)).sql,
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'accounting-bonds.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting bonds: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting bonds failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
