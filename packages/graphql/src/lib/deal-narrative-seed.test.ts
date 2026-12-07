import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateNarrative } from './narrative-engine';
import { sectionRunOrder, type NarrativeSection } from './narrative-spec';

// The seeded deal credit update (supabase/seed/deal_narrative.sql).
const seed = readFileSync(resolve(__dirname, '../../../../supabase/seed/deal_narrative.sql'), 'utf8');

function quoted(sql: string, tag: string): string {
  const match = sql.match(new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`));
  if (!match) throw new Error(`No $${tag}$ block in the seed`);
  return match[1];
}

describe('seeded deal credit update', () => {
  const sections = JSON.parse(quoted(seed, 's')) as NarrativeSection[];
  const rules = JSON.parse(quoted(seed, 'r')) as string[];
  const spec = { narrativeName: 'Deal credit update (IC)', domainCode: 'DEAL', sections, rules, allowExternalSearch: true };
  const section = (key: string) => sections.find((s) => s.key === key)!;

  it('is valid', () => {
    expect(validateNarrative(spec)).toEqual([]);
  });

  it('reads in the IC memo\'s order and writes the bottom line and the recommendation last', () => {
    expect(sections.map((s) => s.title)).toEqual([
      'Bottom line', 'Company performance', 'Peer comparison', 'Industry update', 'Covenant details', 'Perspective and recommendation',
    ]);
    expect(sectionRunOrder(sections).slice(-2)).toEqual(['perspective', 'bottom_line']);
  });

  it('reads the deal through its own tabs, so it runs on any deal', () => {
    expect(section('company_performance').surface?.tabs).toEqual(['financials', 'performance']);
    expect(section('covenant_details').surface?.tabs).toContain('servicing');
    expect(section('peer_comparison').agentic?.enabled).toBe(true);
  });

  it('searches the web for the sector, never for the deal or the borrower by name', () => {
    const queries = section('industry_update').research?.queries ?? [];
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q).toContain('{{industries}}');
      expect(q).not.toMatch(/entity_name|entity_code|names/);
    }
  });
});
