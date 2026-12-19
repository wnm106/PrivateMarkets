/**
 * Database test for document analysis: families, readings, corrections and the Known date. See
 * supabase/migrations/20270711100000_document_analysis.sql and docs/DOCUMENT_ANALYSIS.md.
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/document-analysis.ts
 *
 * The checks are in document-analysis.sql, inside a transaction that is rolled back.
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
    await client.query(readFileSync(join(__dirname, 'document-analysis.sql'), 'utf8'));
    console.log('Document analysis: every check passed.');
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(`Document analysis failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
