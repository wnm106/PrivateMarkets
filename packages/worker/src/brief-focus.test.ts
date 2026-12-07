import { describe, expect, it } from 'vitest';
import { FOCUS_AREAS, comparisonDates, materialMoves, moveLine, resolveFocus } from '@tapestrai/graphql/src/lib/brief-focus';
import { BRIEF_PERSONAS } from '@tapestrai/graphql/src/lib/brief-personas';
import { focusPass, focusText } from './brief-focus-pass';
import { briefSystemPrompt } from './brief-writer';

const thresholds = { minChangePct: 1, minChangePoints: 0.25 };

describe('materialMoves', () => {
  it('keeps moves past the threshold, reads rates in points, and ignores small ones', () => {
    const before = { nav: 343_800_000, netIrrPct: 8.7, tvpi: 1.21, positions: [{ label: 'Cormorant', marketValue: 50_000_000, pct: 4.0 }] };
    const after = { nav: 351_000_000, netIrrPct: 8.8, tvpi: 1.25, positions: [{ label: 'Cormorant', marketValue: 50_200_000, pct: 4.9 }] };
    const moves = materialMoves(before, after, thresholds);
    expect(moves.map((move) => move.path).sort()).toEqual(['nav', 'positions[Cormorant].pct']);
    expect(moveLine(moves.find((move) => move.path === 'nav')!)).toMatch(/343,800,000 -> 351,000,000 \(\+2\.09%\)/);
    expect(moveLine(moves.find((move) => move.path === 'positions[Cormorant].pct')!)).toMatch(/\+0\.9 pts/);
  });

  it('always reports a change of status and a new row, and never a change of wording', () => {
    const before = { tests: [{ test: 'OC Class D', status: 'PASS', note: 'fine' }] };
    const after = { tests: [{ test: 'OC Class D', status: 'SOFT_BREACH', note: 'watch it' }, { test: 'WARF', status: 'PASS' }] };
    const moves = materialMoves(before, after, thresholds);
    expect(moves.map((move) => [move.kind, move.path])).toEqual([
      ['status', 'tests[OC Class D].status'],
      ['added', 'tests[WARF]'],
    ]);
  });
});

describe('materialMoves on bucket lists', () => {
  const industries = (rows: Array<[string, number, number, number]>) => ({
    byIndustry: rows.map(([industry, holdings, par, pct]) => ({ industry, holdings, par, pct })),
  });

  it('matches an industry with itself, so a re-sorted list is not a move', () => {
    const before = industries([['Retail', 3, 28_500_000, 6.3], ['Automotive', 3, 26_500_000, 5.9]]);
    const after = industries([['Automotive', 3, 26_500_000, 5.9], ['Retail', 3, 28_500_000, 6.3]]);
    expect(materialMoves(before, after, thresholds)).toEqual([]);
  });

  it('reads an industry saved again as its code, with the same figures, as no move', () => {
    const before = industries([['Hotel, Gaming & Leisure', 3, 28_500_000, 6.3], ['Banking, Finance, Insurance & Real Estate', 3, 28_500_000, 6.3]]);
    const after = industries([['FIRE_FINANCE', 3, 28_500_000, 6.3], ['HOTEL_GAMING_LEISURE', 3, 28_500_000, 6.3]]);
    expect(materialMoves(before, after, thresholds)).toEqual([]);
  });

  it('still reports a real move in an industry, under its name', () => {
    const before = industries([['Retail', 3, 28_500_000, 6.3]]);
    const after = industries([['RETAIL', 4, 38_000_000, 8.4]]);
    const moves = materialMoves(before, after, thresholds);
    expect(moves.map((move) => move.path).sort()).toEqual(['byIndustry[RETAIL].holdings', 'byIndustry[RETAIL].par', 'byIndustry[RETAIL].pct']);
  });

  it('keeps two rows with the same key apart', () => {
    const before = { tests: [{ test: 'OC', status: 'PASS' }, { test: 'OC', status: 'PASS' }] };
    const after = { tests: [{ test: 'OC', status: 'PASS' }, { test: 'OC', status: 'HARD_BREACH' }] };
    expect(materialMoves(before, after, thresholds).map((move) => move.path)).toEqual(['tests[OC#2].status']);
  });
});

describe('resolveFocus', () => {
  it('starts from the persona and lets the person turn areas off, pin them and set thresholds', () => {
    const choices = resolveFocus(BRIEF_PERSONAS.PORTFOLIO_MANAGER.focus, [
      { areaCode: 'CREDIT', enabled: false, pinned: false, minChangePct: null, minChangePoints: null },
      { areaCode: 'LIQUIDITY', enabled: true, pinned: true, minChangePct: 10, minChangePoints: null },
    ]);
    const byCode = Object.fromEntries(choices.map((choice) => [choice.area.code, choice]));
    expect(byCode.RETURNS).toMatchObject({ enabled: true, pinned: true, minChangePct: FOCUS_AREAS.RETURNS.minChangePct });
    expect(byCode.CREDIT.enabled).toBe(false);
    expect(byCode.LIQUIDITY).toMatchObject({ enabled: true, pinned: true, minChangePct: 10, minChangePoints: FOCUS_AREAS.LIQUIDITY.minChangePoints });
    expect(byCode.INVESTORS).toBeUndefined();
  });
});

describe('comparisonDates', () => {
  it('is the last quarter-end and the same quarter-end a year earlier', () => {
    expect(comparisonDates(new Date('2026-11-29T12:00:00Z'))).toEqual({ quarterEnd: '2026-09-30', yearEarlier: '2025-09-30' });
    expect(comparisonDates(new Date('2026-01-05T12:00:00Z'))).toEqual({ quarterEnd: '2025-12-31', yearEarlier: '2024-12-31' });
  });
});

describe('focusPass', () => {
  it('reads each followed record’s focus tabs now and at the comparison dates, and keeps what is material', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const tools = {
      async run(_name: string, args: Record<string, unknown>) {
        calls.push(args);
        const tabs = args.tabs as string[];
        if (tabs.length === 0) return { found: true, surface: 'Fund surface', available: [{ key: 'returns', label: 'Returns' }, { key: 'exposure', label: 'Exposure' }] };
        const quarter = args.asOfDate === '2026-09-30';
        return {
          found: true,
          surface: 'Fund surface',
          tabs: {
            returns: { label: 'Returns', data: { netIrrPct: quarter ? 8.1 : 8.7, nav: 343_800_000 } },
            exposure: { label: 'Exposure', data: { sector: [{ label: 'Consumer', pct: 26.9 }] } },
          },
        };
      },
    };
    const choices = resolveFocus(BRIEF_PERSONAS.PORTFOLIO_MANAGER.focus, null);
    const pass = await focusPass(tools, { userId: 'u', clientId: 'c' }, [{ id: 'fund-1', label: 'Halyard II' }], choices, new Date('2026-11-22T07:00:00Z'), new Date('2026-11-29T07:00:00Z'));
    expect(pass.records).toHaveLength(1);
    expect(pass.records[0]).toMatchObject({ record: 'Halyard II', basis: 343_800_000 });
    expect(pass.records[0].levels.FUND?.[0]).toMatchObject({ area: 'Returns and valuation', tab: 'Returns', compare: 'QUARTER' });
    // Deployment and company financials are pinned but have no tab on this surface: they are still said.
    expect(pass.quietPinned).toEqual(['Deployment and realizations', 'Company financials and covenants']);
    expect(focusText(pass)).toMatch(/netIrrPct: 8\.1 -> 8\.7 \(\+0\.6 pts\)/);
    // The window is read as known when it opened.
    expect(calls.some((call) => call.knowledgeDate === '2026-11-22T07:00:00.000Z')).toBe(true);
  });
});

describe('the focused prompt', () => {
  it('tells the analyst to leave out changes outside the focus areas', () => {
    const prompt = briefSystemPrompt(new Date('2026-11-29T07:00:00Z'), BRIEF_PERSONAS.PORTFOLIO_MANAGER, 7);
    expect(prompt).toMatch(/Returns and valuation\*\* \(pinned: always said/);
    expect(prompt).toMatch(/an edited contract, a memo/);
    expect(prompt).toMatch(/Never report a position on its own/);
    expect(prompt).toMatch(/1\. Fund summary[\s\S]*2\. Issuer financial review[\s\S]*3\. Positional movement/);
  });
});

describe('company financials and pinned areas', () => {
  it('reads the borrowers behind the statements recorded in the window', async () => {
    const { creditPass, creditText } = await import('./brief-credit-pass');
    const asked: Array<[string, Record<string, unknown>]> = [];
    const tools = {
      async run(name: string, args: Record<string, unknown>) {
        asked.push([name, args]);
        if (name === 'get_entity') return { parent_relationships: [{ parent_entity_id: 'cap-1', parent_domain_code: 'CAPITAL_STRUCTURE' }], child_relationships: [{ child_entity_id: 'iss-1', child_domain_code: 'ISSUER' }] };
        return { count: 1, headline: 'Brightwater Health, Q3 2026: statement on file.', borrowers: [{ borrower: { name: 'Brightwater Health' } }] };
      },
    };
    const scan = { since: '', until: '', problems: [], domains: [{ domain: 'STATEMENT_PERIOD', records: 1, values: 2, added: 0, names: [{ name: 'Brightwater Health Sep 2026', id: 'stmt-1', values: 2 }] }] };
    const pass = await creditPass(tools, { userId: 'u', clientId: 'c' }, scan);
    expect(asked.at(-1)).toEqual(['get_borrower_financials', { entityIds: ['cap-1', 'iss-1'], quarters: 5 }]);
    expect(creditText(pass!)).toMatch(/1 statement recorded in the window, 1 borrower/);
    expect(await creditPass(tools, { userId: 'u', clientId: 'c' }, { ...scan, domains: [] })).toBeNull();
  });

});

describe('top down', () => {
  it('judges a position by its effect on the fund, and rolls up the rest', async () => {
    const { judgeRows } = await import('@tapestrai/graphql/src/lib/brief-hierarchy');
    const before = { positions: [{ name: 'Big Co', fairValue: 50_000_000, mark: 98 }, { name: 'Small Co', fairValue: 1_000_000, mark: 95 }] };
    const after = { positions: [{ name: 'Big Co', fairValue: 51_000_000, mark: 100 }, { name: 'Small Co', fairValue: 970_000, mark: 92 }] };
    const moves = materialMoves(before, after, thresholds, 40);
    // On a $400m fund, 5 bps is $200k: Big Co (+$1m) stays, Small Co (-$30k) rolls up.
    const { kept, rolledUp } = judgeRows(moves, before, after, 400_000_000, 5);
    expect([...new Set(kept.map((move) => move.path.split('].')[0]))]).toEqual(['positions[Big Co']);
    expect(rolledUp).toEqual({ count: 1, net: -30_000 });
  });

  it('places fund figures, positions and limits at their levels', async () => {
    const { levelOf } = await import('@tapestrai/graphql/src/lib/brief-hierarchy');
    const move = (path: string) => ({ path, before: 1, after: 2, changePct: 100, changePoints: null, kind: 'changed' as const });
    expect(levelOf('RETURNS', move('netIrr'))).toBe('FUND');
    expect(levelOf('RETURNS', move('positions[Big Co].fairValue'))).toBe('POSITIONS');
    expect(levelOf('CONCENTRATION', move('byIssuer[Big Co].sharePct'))).toBe('LIMITS');
    expect(levelOf('CREDIT', move('holdings[Big Co].par'))).toBe('ISSUERS');
  });

  it('finds which funds hold a borrower, by name', async () => {
    const { holdsIssuer, issuersHeld } = await import('@tapestrai/graphql/src/lib/brief-hierarchy');
    const held = issuersHeld({ exposure: { data: { byIssuer: [{ label: 'Brightwater Health Inc.', amount: 12_000_000 }] } } });
    expect(holdsIssuer(held, 'Brightwater Health')).toEqual({ amount: 12_000_000 });
    expect(holdsIssuer(held, 'Brightwater')).toBeNull();
  });

  it('assembles a card top down and orders the cards most pressing first', async () => {
    const { assembleSections, orderCards, parentsOf } = await import('./brief-writer');
    const detail = assembleSections(
      [
        { level: 'POSITIONS', body: '## Big Co\nUp a point.' },
        { level: 'FUND', body: 'NAV up 0.4%.' },
        { level: 'NOPE', body: 'dropped' },
      ],
      '',
    );
    expect(detail).toBe('### Fund summary\n\nNAV up 0.4%.\n\n### Positional movement\n\n#### Big Co\nUp a point.');
    const card = (title: string, status: 'ACTION' | 'WATCH' | 'QUIET', kind = 'Fund') => ({ title, kind, status, href: null, headline: '', points: [], detail: '' });
    expect(orderCards([card('Data operations', 'ACTION', 'Data operations'), card('Quiet fund', 'QUIET'), card('Elsewhere in the book', 'WATCH', 'Issuers'), card('Breach fund', 'ACTION')]).map((item) => item.title)).toEqual([
      'Breach fund',
      'Quiet fund',
      'Elsewhere in the book',
      'Data operations',
    ]);
    expect(parentsOf({ domain_code: 'FUND', parent_relationships: [{ parent_entity_id: 'p1', parent_domain_code: 'FUND' }, { parent_entity_id: 'x', parent_domain_code: 'ISSUER' }] })).toEqual(['p1']);
  });

  it('places a borrower under the followed funds that hold it', async () => {
    const { creditPass, creditText } = await import('./brief-credit-pass');
    const tools = {
      async run(name: string) {
        if (name === 'get_entity') return { child_relationships: [{ child_entity_id: 'iss-1', child_domain_code: 'ISSUER' }] };
        return { count: 1, borrowers: [{ borrower: { name: 'Brightwater Health' } }] };
      },
    };
    const scan = { since: '', until: '', problems: [], domains: [{ domain: 'STATEMENT_PERIOD', records: 1, values: 2, added: 0, names: [{ name: 'Brightwater Health Sep 2026', id: 'stmt-1', values: 2 }] }] };
    const fund = { id: 'f1', record: 'Meridian DL IV', parentId: null, surface: 'Fund surface', basis: 1e9, levels: {}, rolledUp: {}, issuers: new Map([['brightwater health', 12_000_000]]) };
    const pass = await creditPass(tools, { userId: 'u', clientId: 'c' }, scan, [fund]);
    expect(creditText(pass!)).toMatch(/Brightwater Health is held by Meridian DL IV \(USD 12\.0m\)/);
  });
});
