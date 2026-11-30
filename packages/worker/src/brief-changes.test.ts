import { describe, expect, it } from 'vitest';
import { BRIEF_PERSONAS, briefPersona, briefWindow } from '@tapestrai/graphql/src/lib/brief-personas';
import { parseBrief, renderBrief } from '@tapestrai/graphql/src/lib/brief-format';
import { matchedOf, scanChanges, scanText } from './brief-changes';
import { briefSystemPrompt } from './brief-writer';

const actor = { userId: 'user-1', clientId: 'client-a' };
const since = new Date('2026-11-22T07:00:00Z');
const until = new Date('2026-11-29T07:00:00Z');

describe('scanChanges', () => {
  it('counts what was received and what is new, in the persona order, and names the busiest records', async () => {
    const asked: Array<Record<string, unknown>> = [];
    const tools = {
      async run(_name: string, args: Record<string, unknown>) {
        asked.push(args);
        const query = JSON.parse(String(args.query));
        if (query.grain === 'value' && query.groupBy[0] === 'domain_code') {
          return { rows: [{ domain_code: 'INVESTOR_COMMITMENT', records: 27, values: 93 }, { domain_code: 'POSITION', records: 209, values: 5077 }] };
        }
        if (query.grain === 'entity') {
          const before = args.knowledgeDate === since.toISOString();
          const total = query.domainCode === 'POSITION' ? (before ? 643 : 852) : before ? 12 : 39;
          return { grain: 'entity', datasets: { n: { matchedEntities: total } } };
        }
        return { rows: [{ entity_name: 'Atlas Pension: Fund IV', entity_id: 'c1', values: 4 }] };
      },
    };
    const scan = await scanChanges(tools, actor, ['POSITION', 'INVESTOR_COMMITMENT'], since, until);
    expect(scan.domains.map((domain) => [domain.domain, domain.records, domain.added])).toEqual([
      ['POSITION', 209, 209],
      ['INVESTOR_COMMITMENT', 27, 27],
    ]);
    expect(scanText(scan)).toMatch(/INVESTOR_COMMITMENT: 27 records received values \(93 values\), 27 new records\.\n  Most activity: Atlas Pension: Fund IV \[c1\]/);
    // Only the persona's kinds of record are asked about.
    expect(JSON.parse(String(asked[0].query)).filters[1]).toEqual({ field: 'domain_code', op: 'in', value: ['POSITION', 'INVESTOR_COMMITMENT'] });
  });

  it('says what it could not read instead of failing', async () => {
    const scan = await scanChanges({ run: async () => ({ error: 'permission denied' }) }, actor, ['POSITION'], since, until);
    expect(scan.domains).toEqual([]);
    expect(scanText(scan)).toMatch(/could not be read: permission denied/);
  });

  it('reads the count of an entity query', () => {
    expect(matchedOf({ datasets: { n: { matchedEntities: 7 } } })).toBe(7);
    expect(matchedOf({ error: 'x' })).toBeNull();
  });
});

describe('personas', () => {
  it('falls back to the executive overview and the persona window', () => {
    expect(briefPersona('NOPE').code).toBe('EXECUTIVE');
    expect(briefWindow(null, BRIEF_PERSONAS.RISK)).toBe(1);
    expect(briefWindow(30, BRIEF_PERSONAS.RISK)).toBe(30);
    expect(briefWindow(3, BRIEF_PERSONAS.PORTFOLIO_MANAGER)).toBe(7);
  });

  it('asks a portfolio manager brief for new investments, realizations and financials quarter over quarter and year over year', () => {
    const prompt = briefSystemPrompt(until, BRIEF_PERSONAS.PORTFOLIO_MANAGER, 7);
    expect(prompt).toMatch(/New investments/);
    expect(prompt).toMatch(/Realizations/);
    expect(prompt).toMatch(/prior quarter and the same quarter a year earlier/);
    expect(prompt).toMatch(/past week/);
  });

  it('keeps who the brief is for at the top of the brief', () => {
    const doc = { lens: 'Portfolio manager brief · past week', overview: 'Deployed $42M.', topics: [] };
    expect(parseBrief(renderBrief(doc))).toEqual(doc);
  });
});

describe('theme order and required checks', () => {
  it('puts theme cards in the persona order, then records, then data operations', async () => {
    const { orderTopics } = await import('@tapestrai/graphql/src/lib/brief-personas');
    const cards = [{ kind: 'Data operations' }, { kind: 'Fund' }, { kind: 'Company financials' }, { kind: 'New investments' }];
    expect(orderTopics(cards, BRIEF_PERSONAS.PORTFOLIO_MANAGER).map((card) => card.kind)).toEqual(['New investments', 'Company financials', 'Fund', 'Data operations']);
    // For fund operations, data operations is a theme of its own and keeps its theme place.
    expect(orderTopics([{ kind: 'Fund' }, { kind: 'Data operations' }], BRIEF_PERSONAS.OPERATIONS).map((card) => card.kind)).toEqual(['Data operations', 'Fund']);
  });

  it('obliges the analyst to check a theme when its kinds of record had activity', async () => {
    const { themesToCheck } = await import('@tapestrai/graphql/src/lib/brief-personas');
    expect(themesToCheck(BRIEF_PERSONAS.PORTFOLIO_MANAGER, ['STATEMENT_PERIOD', 'INVESTOR'])).toEqual([{ label: 'Company financials', domains: ['STATEMENT_PERIOD'] }]);
  });
});
