/**
 * Writes supabase/seed/clause_library.sql from scripts/seed-gen/clause-library.json: the shared
 * clause library of public filings (docs/DOCUMENT_ANALYSIS.md, "The clause library").
 *
 *   npx tsx scripts/seed-gen/clause-library.ts
 *
 * Each clause is quoted verbatim from a credit agreement filed on SEC EDGAR, with its filing.
 * A clause whose criterion, tier or fields the seeded credit agreement framework does not have is
 * refused, so the library never offers terms the rubric cannot read.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanFramework } from '../../packages/graphql/src/lib/document-analysis/framework';
import type { FrameworkDefinition } from '../../packages/graphql/src/lib/document-analysis/types';

const ROOT = join(__dirname, '..', '..');

interface Clause {
  criterion: string;
  tier: string;
  title: string;
  text: string;
  fields: Record<string, unknown>;
  sourceName: string;
  sourceUrl: string;
  filingUrl?: string;
  sourceDate?: string | null;
  section?: string | null;
  borrower?: string;
  notes?: string;
}

function framework(): FrameworkDefinition {
  const seed = readFileSync(join(ROOT, 'supabase/seed/credit_agreement_framework.sql'), 'utf8');
  const open = seed.indexOf('$framework$');
  const close = seed.indexOf('$framework$', open + 11);
  return cleanFramework(JSON.parse(seed.slice(open + 11, close)));
}

/** What is wrong with a clause, against the framework. Empty when it is sound. */
export function clauseProblems(clause: Clause, definition: FrameworkDefinition): string[] {
  const problems: string[] = [];
  const criterion = definition.criteria.find((item) => item.code === clause.criterion);
  if (!criterion) problems.push(`no criterion ${clause.criterion}`);
  if (!['STRONG', 'MARKET', 'WEAK'].includes(clause.tier)) problems.push(`tier ${clause.tier}`);
  if (!clause.text?.trim() || !clause.title?.trim()) problems.push('no text or title');
  if (!/^https:\/\/www\.sec\.gov\//.test(clause.sourceUrl || '')) problems.push('source is not a sec.gov filing');
  for (const [code, value] of Object.entries(clause.fields || {})) {
    const field = definition.fields.find((item) => item.code === code);
    if (!field) { problems.push(`no field ${code}`); continue; }
    if (field.type === 'enum' && !field.options?.some((option) => option.code === value)) problems.push(`${code}: ${String(value)} is not an option`);
    if (['number', 'usd', 'bps', 'pct', 'multiple', 'months', 'days'].includes(field.type) && typeof value !== 'number') problems.push(`${code}: not a number`);
    if (field.type === 'boolean' && typeof value !== 'boolean') problems.push(`${code}: not yes or no`);
    if (field.type === 'basket' && (typeof value !== 'object' || value === null || Array.isArray(value))) problems.push(`${code}: not a basket`);
  }
  return problems;
}

/** A dollar-quoted literal whose tag cannot occur in the text. */
function quote(text: string | null | undefined): string {
  if (text === null || text === undefined || text === '') return 'NULL';
  let tag = 'q';
  while (text.includes(`$${tag}$`)) tag += 'q';
  return `$${tag}$${text}$${tag}$`;
}

function main() {
  const definition = framework();
  const clauses: Clause[] = JSON.parse(readFileSync(join(__dirname, 'clause-library.json'), 'utf8'));
  const refused: string[] = [];
  const rows: string[] = [];
  for (const clause of clauses) {
    // Fields the rubric does not read for this criterion are kept only when they are sound.
    const problems = clauseProblems(clause, definition);
    if (problems.length) {
      refused.push(`${clause.criterion} "${clause.title}": ${problems.join('; ')}`);
      continue;
    }
    const notes = [clause.notes, clause.borrower ? `Borrower: ${clause.borrower}.` : null, clause.filingUrl && clause.filingUrl !== clause.sourceUrl ? `Filing: ${clause.filingUrl}` : null]
      .filter(Boolean).join(' ');
    rows.push(`    (${[
      quote(clause.criterion), quote(clause.tier), quote(clause.title), quote(clause.text), `${quote(JSON.stringify(clause.fields || {}))}::jsonb`,
      quote(clause.sourceName), quote(clause.sourceUrl), clause.sourceDate ? `DATE '${clause.sourceDate}'` : 'NULL', quote(clause.section ?? null), quote(notes),
    ].join(', ')})`);
  }
  if (refused.length) {
    console.error(`Refused ${refused.length} clause(s):\n${refused.join('\n')}`);
    process.exit(1);
  }
  const sql = `-- The shared clause library: reference clauses quoted verbatim from credit agreements filed on
-- SEC EDGAR, by criterion and tier (docs/DOCUMENT_ANALYSIS.md, "The clause library").
--
-- Written by scripts/seed-gen/clause-library.ts from scripts/seed-gen/clause-library.json. Do not
-- edit by hand. Every clause keeps its filing (source_name, source_url, source_date, section);
-- tiers and fields are a reading of each clause against the credit agreement framework, with the
-- reason in notes. Shared with every client; a client adds its own on Document templates, Clause
-- library. Safe to run again: a clause already here (same criterion, source and title) is left alone.

INSERT INTO docs.clause_library (client_id, type_id, criterion_code, tier, title, text, fields, source_kind, source_name, source_url, source_date, section, notes)
SELECT NULL, ty.id, v.criterion, v.tier, v.title, v.text, v.fields, 'PUBLIC_FILING', v.source_name, v.source_url, v.source_date, v.section, v.notes
FROM (VALUES
${rows.join(',\n')}
) AS v(criterion, tier, title, text, fields, source_name, source_url, source_date, section, notes)
JOIN docs.document_types AS ty ON ty.client_id IS NULL AND ty.type_code = 'CREDIT_AGREEMENT'
WHERE NOT EXISTS (
    SELECT 1 FROM docs.clause_library AS c
    WHERE c.client_id IS NULL AND c.criterion_code = v.criterion AND c.source_url IS NOT DISTINCT FROM v.source_url AND c.title = v.title
);
`;
  writeFileSync(join(ROOT, 'supabase/seed/clause_library.sql'), sql);
  console.log(`Wrote ${rows.length} clauses to supabase/seed/clause_library.sql.`);
}

if (require.main === module) main();
