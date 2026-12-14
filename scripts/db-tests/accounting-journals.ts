/**
 * Database test for the journal desk (Accounting > Journals): journal options, reversals, files of
 * journals, drafts, templates, documents, the approval amount, the lock, position adjustments,
 * recurring schedules and maker-checker on fund postings. See the migrations
 * 20270270100000_accounting_journals.sql, 20270270110000_accounting_journal_schedules.sql and
 * 20270270120000_accounting_posting_approval.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-journals.ts
 *
 * The checks are in accounting-journals.sql, inside a transaction that is rolled back. The
 * shared accounting setup goes in first (with the first migration when the database does not have
 * it yet), then the later migrations when they are missing. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { accountingSeed } from './accounting-seed';

const root = join(__dirname, '..', '..');
const MIGRATIONS: Array<{ file: string; probe: string }> = [
  { file: '20270270100000_accounting_journals.sql', probe: `SELECT to_regprocedure('public.accounting_journal_desk(date,timestamptz,integer)') IS NOT NULL AS ok` },
  { file: '20270270110000_accounting_journal_schedules.sql', probe: `SELECT to_regprocedure('public.accounting_journal_schedules(date)') IS NOT NULL AS ok` },
  { file: '20270270120000_accounting_posting_approval.sql', probe: `SELECT to_regprocedure('public.accounting_pending_postings(integer)') IS NOT NULL AS ok` },
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    const missing: string[] = [];
    for (const migration of MIGRATIONS) {
      const { rows } = await client.query(migration.probe);
      if (!rows[0]?.ok) missing.push(migration.file);
    }
    const seed = await accountingSeed(client);
    // The seed brings the first migration with it when it is missing; the later ones follow it.
    const setup = [
      seed.sql,
      ...missing.filter((file) => !seed.missing.includes(file)).map((file) => readFileSync(join(root, 'supabase/migrations', file), 'utf8')),
    ].join('\n');
    const checks = readFileSync(join(__dirname, 'accounting-journals.sql'), 'utf8').replace('-- @setup', () => setup);
    try {
      await client.query(checks);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    console.log(`Accounting journals: every check passed${missing.length ? ' (migrations not applied yet: checked inside the transaction and rolled back)' : ''}.`);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting journals failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
