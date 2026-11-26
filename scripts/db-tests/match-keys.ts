/**
 * Database test for the candidate filters a feed load reads records by
 * (supabase/migrations/20261124160000_match_candidate_keys.sql). They must never
 * hide a record the loader's own rule would match:
 *
 *   - every word normalizeName keeps is among entity_instances.match_tokens
 *   - for ASCII text, entity_instances.match_key is compactIdentifier
 *   - text outside ASCII is flagged, so the loader is handed it whole
 *
 *   DATABASE_URL=postgres://... npx tsx scripts/db-tests/match-keys.ts
 *
 * Exits non-zero on any failure.
 */
import { Client } from 'pg';
import { compactIdentifier, normalizeName } from '../../packages/graphql/src/lib/entity-resolution/similarity';

const SAMPLES = [
  'Acme Holdings, Inc.',
  'ACME HOLDINGS',
  'Smith & Wesson Corp.',
  'J.P. Morgan Chase & Co.',
  'Blue Owl Capital Ltd Holdings',
  'O\'Reilly - Fund L.P.',
  '  spaced   out  name  ',
  'US-0378331005',
  'lei 5493 00SH ARED 0000 001',
  'Fund (2024) No. 3',
  'ALL CAPS LLC',
  'a',
  '',
  'Soci\u00e9t\u00e9 G\u00e9n\u00e9rale',
  'STRA\u00dfE-1',
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL');
  const client = new Client({ connectionString: url });
  await client.connect();
  const problems: string[] = [];
  try {
    for (const text of SAMPLES) {
      const { rows } = await client.query<{ tokens: string[]; key: string; ascii: boolean }>(
        'SELECT entity_instances.match_tokens($1) AS tokens, entity_instances.match_key($1) AS key, entity_instances.is_ascii($1) AS ascii',
        [text],
      );
      const { tokens, key, ascii } = rows[0];
      const plainAscii = /^[\x01-\x7f]*$/.test(text);
      if (ascii !== plainAscii) problems.push(`"${text}": is_ascii says ${ascii}`);
      if (!ascii) continue;
      const kept = normalizeName(text).split(' ').filter(Boolean);
      const missing = kept.filter((word) => !tokens.includes(word));
      if (missing.length) problems.push(`"${text}": normalizeName keeps ${missing.join(', ')}, which match_tokens (${tokens.join(' ')}) lacks`);
      if (key !== compactIdentifier(text)) problems.push(`"${text}": match_key ${key}, compactIdentifier ${compactIdentifier(text)}`);
    }
  } finally {
    await client.end();
  }
  if (problems.length) throw new Error(problems.join('\n'));
  console.log(`Match keys: ${SAMPLES.length} samples agree with the loader's own rule.`);
}

main().catch((error) => {
  console.error(`Match keys failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
