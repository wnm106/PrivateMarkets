/**
 * Database test for CLO ratings and the Moody's matrix: list value properties
 * (20270350100000), ratings worked out by the calculation engine (20270350110000) and choosing a
 * matrix point (20270350120000). Runs the CLO seeds, the matrix seed twice (it must be
 * rerunnable), then the checks in clo-ratings.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/clo-ratings.ts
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
    await client.query(seed('clo_matrix.sql'));
    await client.query(seed('clo_matrix.sql'));
    await client.query(readFileSync(join(__dirname, 'clo-ratings.sql'), 'utf8'));
    console.log('CLO ratings and matrix: every check passed.');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => {
  console.error(`CLO ratings and matrix failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
