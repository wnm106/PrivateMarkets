/**
 * Database test for the Bond security template and its Price sequence: a security whose
 * Asset Class is Bond takes SECURITY_BOND, and its Price is taken from Bloomberg, then WSO,
 * with a manual value first. See supabase/seed/security_bond_template.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/bond-price-sequence.ts
 *
 * The checks are in bond-price-sequence.sql, inside a transaction that is rolled back,
 * with the seed run inside it. Exits non-zero on any failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const seed = readFileSync(join(__dirname, '..', '..', 'supabase', 'seed', 'security_bond_template.sql'), 'utf8');
  const checks = readFileSync(join(__dirname, 'bond-price-sequence.sql'), 'utf8');
  if (!checks.includes('-- @seed')) throw new Error('bond-price-sequence.sql has no -- @seed line');
  const client = new Client({ connectionString: url });
  client.on('notice', (notice) => console.log(`${notice.severity}: ${notice.message}`));
  await client.connect();
  try {
    await client.query(checks.replace('-- @seed', () => seed));
    console.log('Bond price sequence: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Bond price sequence failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
