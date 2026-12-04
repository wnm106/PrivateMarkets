/**
 * Database test for the investment accounting core. See
 * supabase/migrations/20261204100000_accounting_core.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-core.ts
 *
 * The checks are in accounting-core.sql, inside a transaction that is rolled back.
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
    const { rows } = await client.query(`SELECT to_regclass('accounting.journal_entries') IS NOT NULL AS applied, to_regclass('accounting.face_moves') IS NOT NULL AS accruals, to_regclass('accounting.amortization_segments') IS NOT NULL AS ledger, to_regclass('accounting.commitment_segments') IS NOT NULL AS commitments, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'journal_lines' AND column_name = 'local_amount') AS currency_fees, to_regclass('accounting.borrowing_segments') IS NOT NULL AS borrowings, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'runs' AND column_name = 'true_ups') AS adjustments, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_activity' AND prosrc LIKE '%broughtForward%') AS position_ledger, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'accounting' AND table_name = 'event_types' AND column_name = 'accrued_interest') AS bond_coupons`);
    const applied = Boolean(rows[0]?.applied);
    // The shared setup names the accrual event effects and amounts, so the accruals migration goes in with it.
    const setup = [
      applied ? '' : readFileSync(join(root, 'supabase/migrations/20261204100000_accounting_core.sql'), 'utf8'),
      rows[0]?.accruals ? '' : readFileSync(join(root, 'supabase/migrations/20261205100000_accounting_accruals.sql'), 'utf8'),
      // The shared setup needs the ledger migration (headings in the chart).
      rows[0]?.ledger ? '' : readFileSync(join(root, 'supabase/migrations/20261206100000_accounting_ledger.sql'), 'utf8'),
      // The seed's commitment event types need the commitments migration's effects.
      rows[0]?.commitments ? '' : readFileSync(join(root, 'supabase/migrations/20261207100000_accounting_commitments.sql'), 'utf8'),
      rows[0]?.currency_fees ? '' : readFileSync(join(root, 'supabase/migrations/20261208100000_accounting_currency_fees.sql'), 'utf8'),
      rows[0]?.borrowings ? '' : readFileSync(join(root, 'supabase/migrations/20261209100000_accounting_borrowings.sql'), 'utf8'),
      rows[0]?.adjustments ? '' : readFileSync(join(root, 'supabase/migrations/20261210110000_accounting_adjustments_methods.sql'), 'utf8'),
      rows[0]?.position_ledger ? '' : readFileSync(join(root, 'supabase/migrations/20261211100000_accounting_position_ledger.sql'), 'utf8'),
      rows[0]?.bond_coupons ? '' : readFileSync(join(root, 'supabase/migrations/20261212100000_accounting_bond_coupons.sql'), 'utf8'),
      (await accountingSeed(client)).sql,
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'accounting-core.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting core: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting core failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
