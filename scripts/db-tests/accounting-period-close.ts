/**
 * Database test for the month-end close of a book: submit, send back, close and reopen.
 * See supabase/migrations/20270110100000_accounting_period_close.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-period-close.ts
 *
 * The checks are in accounting-period-close.sql, inside a transaction that is rolled back. The
 * shared accounting setup goes in first, and the migration too when the database does not have it
 * yet, so it can be checked before it is applied. Exits non-zero on any failure.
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
    const { rows } = await client.query(`SELECT to_regclass('accounting.period_closes') IS NOT NULL AS applied, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'accounting_books' AND prosrc LIKE '%closedThrough%') AS board, to_regprocedure('public.accounting_prior_period_adjustments(uuid,text,integer)') IS NOT NULL AS schedule`);
    const applied = Boolean(rows[0]?.applied);
    const setup = [
      applied ? '' : readFileSync(join(root, 'supabase/migrations/20270110100000_accounting_period_close.sql'), 'utf8'),
      rows[0]?.board ? '' : readFileSync(join(root, 'supabase/migrations/20270110110000_accounting_close_board.sql'), 'utf8'),
      rows[0]?.schedule ? '' : readFileSync(join(root, 'supabase/migrations/20270110120000_accounting_prior_period_adjustments.sql'), 'utf8'),
      (await accountingSeed(client)).sql,
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'accounting-period-close.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting period close: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting period close failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
