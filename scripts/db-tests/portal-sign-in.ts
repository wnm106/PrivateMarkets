/**
 * Database test for portal sign-in and file fields on "Ask for information":
 * a sign-in form shows nothing but its head until a code emailed to the
 * form's address is typed, codes are limited and spent, and a file answer may
 * name only the files uploaded for that field.
 * See supabase/migrations/20270450100000_portal_sign_in.sql.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/portal-sign-in.ts
 *
 * The checks are in portal-sign-in.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'portal-sign-in.sql'), 'utf8'));
    console.log('Portal sign-in: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Portal sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
