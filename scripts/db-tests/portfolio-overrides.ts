/**
 * Database test for portfolio overrides (20270470100000_portfolio_overrides.sql and
 * supabase/seed/portfolio_overrides.sql): a manager's own industry for an issuer, in one CLO only, read by the
 * compliance engine's group reader and diversity reader. Runs the CLO seeds and the override seed, then the checks
 * in portfolio-overrides.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/portfolio-overrides.ts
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
    await client.query(seed('portfolio_overrides.sql'));
    await client.query(seed('portfolio_overrides.sql'));
    await client.query(readFileSync(join(__dirname, 'portfolio-overrides.sql'), 'utf8'));
    console.log('Portfolio overrides: every check passed.');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Portfolio overrides failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
