/**
 * Database test for kept answers that follow their sources. See
 * supabase/migrations/20270101140000_kept_answers_follow_sources.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/kept-answers.ts
 *
 * The checks are in kept-answers.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'kept-answers.sql'), 'utf8'));
    console.log('Kept answers: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Kept answers failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
