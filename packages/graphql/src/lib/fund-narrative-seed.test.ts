import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateDataQueries } from './data-query-engine';
import { validateNarrative } from './narrative-engine';
import { sectionRunOrder, type NarrativeSection } from './narrative-spec';
import { FUND_TAB_INFO } from './fund-surface-tabs';

// The seeded fund review (supabase/seed/fund_narrative.sql).
const seed = readFileSync(resolve(__dirname, '../../../../supabase/seed/fund_narrative.sql'), 'utf8');

/** The text between a dollar-quote tag's two marks, such as $s$ ... $s$. */
function quoted(sql: string, tag: string): string {
  const parts = sql.split(`$${tag}$`);
  if (parts.length < 3) throw new Error(`No $${tag}$ block in the seed`);
  return parts[1];
}

describe('seeded fund review', () => {
  const sections = JSON.parse(quoted(seed, 's')) as NarrativeSection[];
  const rules = JSON.parse(quoted(seed, 'r')) as string[];
  const spec = { narrativeName: 'Fund review', domainCode: 'FUND', sections, rules, allowExternalSearch: true };
  const section = (key: string) => sections.find((s) => s.key === key)!;

  it('is valid', () => {
    expect(validateNarrative(spec)).toEqual([]);
    expect(validateDataQueries(section('market').dataQueries)).toEqual([]);
  });

  it('gives the full rundown, and writes the actions and the bottom line last', () => {
    expect(sections.map((s) => s.title)).toEqual([
      'Bottom line', 'NAV and returns', 'Portfolio and concentration', 'Positions to watch', 'Capital deployment',
      'Liquidity and leverage', 'Investors', 'NAV review and controls', 'Market backdrop', 'Outlook and actions',
    ]);
    expect(sectionRunOrder(sections).slice(-2)).toEqual(['outlook', 'bottom_line']);
    expect(section('bottom_line').dependsOn).toEqual(sections.filter((s) => s.key !== 'bottom_line').map((s) => s.key));
  });

  it('reads the fund only through tabs every fund has, so it runs on any fund', () => {
    const always = Object.keys(FUND_TAB_INFO).filter((key) => key !== 'accounts' && key !== 'filings');
    const read = sections.flatMap((s) => s.surface?.tabs ?? []);
    // The fund review reads the fund tabs it needs; the All positions tab loads
    // through the saved view instead and is not part of the narrative's evidence.
    expect(read.every((key) => always.includes(key))).toBe(true);
    expect(new Set(read)).toEqual(new Set(always.filter((key) => key !== 'positions')));
    expect(section('watchlist').agentic?.enabled).toBe(true);
  });

  it('searches the web for the sectors the fund holds, never for a name', () => {
    const queries = section('market').research?.queries ?? [];
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q).toContain('{{industries}}');
      expect(q).not.toMatch(/entity_name|entity_code|names/);
    }
  });

  it('opens every section with its bottom line, and the evidence does not repeat it', () => {
    for (const s of sections) {
      expect(s.blocks[0]).toMatchObject({ type: 'markdown', key: 'finding' });
      expect(s.blocks.slice(1).some((b) => b.type === 'markdown' && /without repeating it/.test(b.guidance ?? ''))).toBe(true);
    }
  });

  it('names no investor but one the PM must act on, and leaves successor funds out', () => {
    const investors = section('investors').instructions;
    expect(investors).toMatch(/Name only an investor with called capital past due/);
    expect(investors).not.toMatch(/End with[^.]*successor/);
    expect(rules.some((r) => /Never speculate about a successor fund/.test(r))).toBe(true);
    expect(rules.some((r) => /Never count months, quarters or items yourself/.test(r))).toBe(true);
  });

  it('takes the quarters and the call per quarter from the pacing figures, and keeps a source figure in its unit', () => {
    expect(section('capital').instructions).toMatch(/quarters remaining and the call needed each quarter/);
    expect(section('capital').instructions).toMatch(/Never work out quarters from months/);
    expect(rules.some((r) => /keeps the unit and scale the source gives it/.test(r))).toBe(true);
  });

  it('keeps the audience within its column', () => {
    expect(quoted(seed, 'a').length).toBeLessThanOrEqual(200);
  });
});
