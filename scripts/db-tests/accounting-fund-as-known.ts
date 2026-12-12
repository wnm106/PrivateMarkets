/**
 * Database test for the fund-level reads as known at an earlier time (an as-known run of the book).
 * See supabase/migrations/20270110250000_accounting_fund_as_known.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-fund-as-known.ts
 *
 * The checks are in accounting-fund-as-known.sql, inside a transaction that is rolled back. The shared
 * accounting setup goes in first, and the migration too when the database does not have it yet,
 * so it can be checked before it is applied. Exits non-zero on any failure.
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
    const { rows } = await client.query(`SELECT to_regproc('accounting.read_at') IS NOT NULL AS applied`);
    const applied = Boolean(rows[0]?.applied);
    const setup = [
      applied ? '' : readFileSync(join(root, 'supabase/migrations/20270110250000_accounting_fund_as_known.sql'), 'utf8'),
      (await accountingSeed(client)).sql,
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'accounting-fund-as-known.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting fund as known: every check passed${applied ? '' : ' (migration not applied yet: checked inside the transaction and rolled back)'}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting fund as known failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
