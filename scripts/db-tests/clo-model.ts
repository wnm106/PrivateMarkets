/**
 * Database test for the CLO model portfolio: scoring a set of legs as a fund's only positions
 * (compliance.proforma_snapshot_alone, 20270300110000) and the warehouse-phase sample CLO
 * (supabase/seed/clo_model_sample.sql) and reshaping it (20270370100000). Runs the CLO seeds, the sample twice (it must be
 * rerunnable), then the checks in clo-model.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/clo-model.ts
 *
 * Everything runs in one transaction that is rolled back. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const seed = (name: string) => readFileSync(join(__dirname, '../../supabase/seed', name), 'utf8');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => { if (!/(already exists|does not exist), skipping/.test(notice.message)) console.log(`${notice.severity}: ${notice.message}`); });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(seed('clo_book.sql'));
    await client.query(seed('clo_diversity_rule.sql'));
    await client.query(seed('clo_model_sample.sql'));
    await client.query(seed('clo_model_sample.sql'));
    await client.query(readFileSync(join(__dirname, 'clo-model.sql'), 'utf8'));
    console.log('CLO model portfolio: every check passed.');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => {
  console.error(`CLO model portfolio failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
