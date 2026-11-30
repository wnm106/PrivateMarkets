/**
 * The shipped report templates as seed SQL. The JSON files in ./templates are the
 * source; supabase/seed/report_templates.sql is written from them by
 * `npx tsx packages/graphql/src/lib/report-engine/template-seed.ts`, and a test
 * fails when the two differ. A seed never overwrites a template already in the
 * database, so a designer's changes survive a re-seed.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReportDefinition } from './definition';

const HERE = typeof __filename === 'string' ? __filename : fileURLToPath(import.meta.url);
export const TEMPLATE_DIR = path.join(path.dirname(HERE), 'templates');

export function shippedTemplates(dir = TEMPLATE_DIR): ReportDefinition[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as ReportDefinition);
}

const literal = (s: string | undefined | null) => (s == null ? 'NULL' : `'${s.replace(/'/g, "''")}'`);

export function templateSeedSql(templates: ReportDefinition[]): string {
  const parts = [
    '-- Shipped report templates (shared by every client). Written from',
    '-- packages/graphql/src/lib/report-engine/templates/*.json by template-seed.ts; do not edit by hand.',
    '-- A template already in the database is left as it is, so a designer\'s changes survive a re-seed.',
    '',
  ];
  for (const t of templates) {
    const json = JSON.stringify(t, null, 2);
    if (json.includes('$definition$')) throw new Error(`${t.code} contains the seed's quote marker`);
    parts.push(
      `-- ${t.code}: ${t.name}`,
      'INSERT INTO public.report_templates (client_id, template_code, template_name, description, domain_code, exposed_domains, canvas, definition, version)',
      `SELECT NULL, ${literal(t.code)}, ${literal(t.name)}, ${literal(t.description)}, ${literal(t.domainCode)}, ARRAY[${(t.exposedDomains ?? []).map(literal).join(', ')}]::TEXT[], ${literal(t.canvas)}, $definition$${json}$definition$::jsonb, 1`,
      `WHERE NOT EXISTS (SELECT 1 FROM public.report_templates WHERE client_id IS NULL AND template_code = ${literal(t.code)});`,
      '',
      'INSERT INTO public.report_template_versions (template_id, version, definition, note)',
      `SELECT t.id, 1, t.definition, 'Shipped template' FROM public.report_templates t`,
      `WHERE t.client_id IS NULL AND t.template_code = ${literal(t.code)}`,
      '  AND NOT EXISTS (SELECT 1 FROM public.report_template_versions v WHERE v.template_id = t.id AND v.version = 1);',
      '',
    );
  }
  return parts.join('\n');
}

/** The definitions a seed file carries, in order. */
export function definitionsInSeed(sql: string): ReportDefinition[] {
  return [...sql.matchAll(/\$definition\$([\s\S]*?)\$definition\$/g)].map((m) => JSON.parse(m[1]) as ReportDefinition);
}

export const SEED_FILE = path.resolve(TEMPLATE_DIR, '../../../../../../supabase/seed/report_templates.sql');

if (process.argv[1] && /template-seed\.ts$/.test(process.argv[1])) {
  writeFileSync(SEED_FILE, templateSeedSql(shippedTemplates()));
  console.log(`wrote ${SEED_FILE}`);
}
