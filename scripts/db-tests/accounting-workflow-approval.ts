/**
 * Database test for saved drafts and maker-checker approval on accounting workflows.
 * See supabase/migrations/20261231100000_accounting_workflow_drafts_approval.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/accounting-workflow-approval.ts
 *
 * The checks are in accounting-workflow-approval.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'accounting-workflow-approval.sql'), 'utf8'));
    console.log('Accounting workflow approval: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Accounting workflow approval failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
