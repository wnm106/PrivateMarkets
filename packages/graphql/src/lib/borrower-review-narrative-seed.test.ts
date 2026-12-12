import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateNarrative } from './narrative-engine';
import { sectionRunOrder, type NarrativeSection } from './narrative-spec';

// The seeded borrower financial review (supabase/seed/borrower_financial_review_narrative.sql).
const seed = readFileSync(resolve(__dirname, '../../../../supabase/seed/borrower_financial_review_narrative.sql'), 'utf8');

function quoted(sql: string, tag: string): string {
  const match = sql.match(new RegExp(`\\$${tag}\\$([\\s\\S]*?)\\$${tag}\\$`));
  if (!match) throw new Error(`No $${tag}$ block in the seed`);
  return match[1];
}

describe('seeded borrower financial review', () => {
  const sections = JSON.parse(quoted(seed, 's')) as NarrativeSection[];
  const rules = JSON.parse(quoted(seed, 'r')) as string[];
  const spec = { narrativeName: 'Borrower financial review', domainCode: 'ISSUER', sections, rules, allowExternalSearch: false };

  it('is valid', () => {
    expect(validateNarrative(spec)).toEqual([]);
  });

  it('reports completeness first and writes the bottom line last', () => {
    expect(sections.map((s) => s.key)).toEqual(['bottom_line', 'load_completeness', 'financial_performance', 'covenants', 'open_items']);
    const order = sectionRunOrder(sections);
    expect(order[order.length - 1]).toBe('bottom_line');
    expect(order.indexOf('load_completeness')).toBeLessThan(order.indexOf('open_items'));
  });

  it('reads the completeness checks from the review, not from the model', () => {
    const completeness = sections.find((s) => s.key === 'load_completeness')!;
    expect(completeness.agentic?.enabled).toBe(true);
    expect(completeness.instructions).toContain('get_financial_review');
    expect(completeness.instructions).toContain('completeness.checks');
  });
});
