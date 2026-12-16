import { describe, expect, it } from 'vitest';
import { boardForRules, boardWithScore, capGroupRows, complianceAssist, entityComplianceTab, readEntityComplianceTab, resultsForRules, GROUP_CAP, limitSourceOf, testCapacity, testLines, testRows, resultsTabData, type TargetBoard, type TestResult } from './compliance-tabs';

const board: TargetBoard = {
  types: [{ domainCode: 'FUND', domainName: 'Fund', ruleCount: 2, targetedCount: 1 }],
  domainCode: 'FUND',
  entities: [
    { entityId: 'f1', entityCode: 'F1', entityName: 'Fund One' },
    { entityId: 'f2', entityCode: 'F2', entityName: 'Fund Two' },
  ],
  entityCount: 2,
  entitiesCapped: false,
  rules: [
    { id: 'r1', ruleCode: 'ISSUER_CAP', ruleName: 'Issuer cap', ruleCategory: 'CONCENTRATION', resultUnit: 'PERCENTAGE', limitDirection: 'MAX', groupByAttributeCode: 'ISSUER', groupLabel: 'Issuer', consolidateDescendants: false, isActive: true },
    { id: 'r2', ruleCode: 'MIN_POSITIONS', ruleName: 'Minimum positions', ruleCategory: 'DIVERSIFICATION', resultUnit: 'COUNT', limitDirection: 'MIN', groupByAttributeCode: null, consolidateDescendants: false, isActive: true },
  ],
  thresholds: [{ id: 't1', ruleId: 'r1', entityId: 'f1', limitDirection: 'MAX', softLimitValue: 4, hardLimitValue: 5, applies: true }],
  enrollments: [{ ruleId: 'r1', entityIds: ['f1'] }],
};

const result = (over: Partial<TestResult>): TestResult => ({
  id: 'x', ruleId: 'r1', anchorEntityId: 'f1', status: 'PASS', limitDirection: 'MAX', softLimitValue: 4, hardLimitValue: 5, ...over,
});

const results: TestResult[] = [
  result({ id: 'a', groupByValue: 'Apex', rankPosition: 2, numeratorValue: 2_000_000, denominatorValue: 100_000_000, computedValue: 2 }),
  result({ id: 'b', groupByValue: 'Birch', rankPosition: 1, numeratorValue: 4_500_000, denominatorValue: 100_000_000, computedValue: 4.5, status: 'SOFT_BREACH' }),
];

describe('testRows', () => {
  it('expands a grouped rule into one row per group, breaches first, with the target and capacity', () => {
    const rows = testRows(board, results, 'active');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ entityName: 'Fund One', ruleName: 'Issuer cap', resultId: 'b', group: 'Birch', rank: 1, groups: 2, hard: 5, soft: 4, status: 'SOFT_BREACH', expanded: true });
    expect(rows[1]).toMatchObject({ resultId: 'a', group: 'Apex', rank: 2, status: 'PASS', expanded: true });
    // 5% of 100M less the 4.5M held.
    expect(rows[0].capacity).toBeCloseTo(500_000);
  });

  it('lists only the rules an entity is scored for unless all rules are asked for', () => {
    expect([...new Set(testRows(board, results, 'active').map((row) => row.ruleId))]).toEqual(['r1']);
    const all = testRows(board, results, 'all');
    expect(all.map((row) => `${row.entityId}:${row.ruleId}:${row.status}`)).toEqual(['f1:r1:SOFT_BREACH', 'f1:r1:PASS', 'f1:r2:NOT_USED']);
  });

  it('tells the assistant the same tests', () => {
    const story = resultsTabData(board, { asOfDate: '2026-12-04', results });
    expect(story.entityType).toBe('Fund');
    expect(story.tests[0]).toMatchObject({ entity: 'Fund One', rule: 'Issuer cap', status: 'Warning', group: 'Issuer: Birch', target: 5, capacity: 500_000 });
  });

  it('opens the assistant with the same counts and asks about the first warning', () => {
    const assist = complianceAssist(resultsTabData(board, { asOfDate: '2026-12-04', results }));
    expect(assist?.summary).toBe('I can see the results on this page: 1 entity, 0 breaches and 1 warning as of 12/4/2026.');
    expect(assist?.suggestions).toEqual(['Which tests are closest to their limit?', 'Why is Fund One in warning on issuer cap?', 'What changed since the last run?']);
    expect(complianceAssist(null)).toBeNull();
  });
});

describe('a grouped rule', () => {
  // Asset concentration, grouped by security, with only a plain amount limit: every group is a row.
  const rb: TargetBoard = {
    ...board,
    rules: [
      { id: 'r1', ruleCode: 'SECURITY_AMT', ruleName: 'Asset concentration', ruleCategory: 'CONCENTRATION', resultUnit: 'CURRENCY', limitDirection: 'MAX', groupByAttributeCode: 'SECURITY', groupLabel: 'Security', limitMode: 'UNIFORM', consolidateDescendants: false, isActive: true },
      { id: 'r2', ruleCode: 'MIN_POSITIONS', ruleName: 'Minimum positions', ruleCategory: 'DIVERSIFICATION', resultUnit: 'COUNT', limitDirection: 'MIN', groupByAttributeCode: null, consolidateDescendants: false, isActive: true },
    ],
    thresholds: [{ id: 't1', ruleId: 'r1', entityId: 'f1', limitDirection: 'MAX', softLimitValue: null, hardLimitValue: 20_000_000, applies: true }],
  };

  it('shows every group of a rule grouped with only a plain limit', () => {
    const many = Array.from({ length: 3 }, (_, i) => result({
      id: `g${i + 1}`, groupByValue: `Security ${i + 1}`, rankPosition: i + 1,
      numeratorValue: (3 - i) * 1_000_000, denominatorValue: null, computedValue: (3 - i) * 1_000_000,
      softLimitValue: null, hardLimitValue: 20_000_000,
    }));
    const rows = testRows(rb, many, 'active');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.group)).toEqual(['Security 1', 'Security 2', 'Security 3']);
    expect(rows.map((row) => row.rank)).toEqual([1, 2, 3]);
    expect(rows.every((row) => row.limitMode === 'UNIFORM')).toBe(true);
  });

  it('shows one row per group with its own limit and rank for a rank-limited rule', () => {
    const ranked: TargetBoard = {
      ...board,
      rules: [
        { id: 'r1', ruleCode: 'ISSUER_CAP', ruleName: 'Issuer cap', ruleCategory: 'CONCENTRATION', resultUnit: 'PERCENTAGE', limitDirection: 'MAX', groupByAttributeCode: 'ISSUER', groupLabel: 'Issuer', limitMode: 'RANK', consolidateDescendants: false, isActive: true },
        { id: 'r2', ruleCode: 'MIN_POSITIONS', ruleName: 'Minimum positions', ruleCategory: 'DIVERSIFICATION', resultUnit: 'COUNT', limitDirection: 'MIN', groupByAttributeCode: null, consolidateDescendants: false, isActive: true },
      ],
      thresholds: [
        { id: 't0', ruleId: 'r1', entityId: 'f1', limitDirection: 'MAX', softLimitValue: 1, hardLimitValue: 2, applies: true },
        { id: 'tr', ruleId: 'r1', entityId: 'f1', rankFrom: 1, rankTo: 2, limitDirection: 'MAX', softLimitValue: 2, hardLimitValue: 2.5, applies: true },
      ],
    };
    const rr: TestResult[] = [
      result({ id: 'a', groupByValue: 'Apex', rankPosition: 1, numeratorValue: 2_000_000, denominatorValue: 100_000_000, computedValue: 2, softLimitValue: 2, hardLimitValue: 2.5 }),
      result({ id: 'b', groupByValue: 'Birch', rankPosition: 2, numeratorValue: 4_500_000, denominatorValue: 100_000_000, computedValue: 4.5, status: 'SOFT_BREACH', softLimitValue: 2, hardLimitValue: 2.5 }),
    ];
    const rows = testRows(ranked, rr, 'active');
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.limitMode === 'RANK')).toBe(true);
    expect(rows.find((row) => row.group === 'Apex')).toMatchObject({ resultId: 'a', rank: 1, scoredHard: 2.5, value: 2, status: 'PASS' });
    expect(rows.find((row) => row.group === 'Birch')).toMatchObject({ resultId: 'b', rank: 2, scoredHard: 2.5, value: 4.5, status: 'SOFT_BREACH' });
  });

  it('marks a rule whose limits are set by named group', () => {
    const named: TargetBoard = {
      ...board,
      rules: [
        { id: 'r1', ruleCode: 'ISSUER_CAP', ruleName: 'Issuer cap', ruleCategory: 'CONCENTRATION', resultUnit: 'PERCENTAGE', limitDirection: 'MAX', groupByAttributeCode: 'ISSUER', groupLabel: 'Issuer', limitMode: 'NAMED', consolidateDescendants: false, isActive: true },
        { id: 'r2', ruleCode: 'MIN_POSITIONS', ruleName: 'Minimum positions', ruleCategory: 'DIVERSIFICATION', resultUnit: 'COUNT', limitDirection: 'MIN', groupByAttributeCode: null, consolidateDescendants: false, isActive: true },
      ],
      thresholds: [
        { id: 'tg', ruleId: 'r1', entityId: 'f1', groupValue: 'Apex', limitDirection: 'MAX', softLimitValue: 3, hardLimitValue: 4, applies: true },
      ],
    };
    const rows = testRows(named, [result({ id: 'a', groupByValue: 'Apex', rankPosition: 1, computedValue: 2, softLimitValue: 3, hardLimitValue: 4 })], 'active');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ limitMode: 'NAMED', group: 'Apex', scoredHard: 4 });
  });

  it('caps grouped results to the top groups by default', () => {
    const many = Array.from({ length: 15 }, (_, i) => result({
      id: `g${i + 1}`, groupByValue: `Security ${i + 1}`, rankPosition: i + 1,
      numeratorValue: i, denominatorValue: null, computedValue: i,
      softLimitValue: null, hardLimitValue: 20_000_000,
    }));
    const rows = capGroupRows(testRows(rb, many, 'active'), GROUP_CAP);
    expect(rows.map((row) => row.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('testLines', () => {
  it('shows a rule scored for several groups once, on its tightest group, with its other groups under it', () => {
    const lines = testLines(testRows(board, results, 'active'));
    expect(lines.map((line) => line.tier)).toEqual(['rule', 'group']);
    const [head, ...groups] = lines;
    expect(head).toMatchObject({ key: 'f1|r1', ruleName: 'Issuer cap', group: 'Birch', rank: 1, status: 'SOFT_BREACH', value: 4.5, denominator: 100_000_000, parentKey: null });
    expect(head.rollup).toEqual({ groups: 2, shown: 2, hardBreaches: 0, warnings: 1, tightestGroup: 'Birch' });
    expect(groups.map((line) => [line.group, line.rank, line.parentKey])).toEqual([['Apex', 2, 'f1|r1']]);
  });

  it('leaves a rule with one result, or one group, as a single line', () => {
    const one = testLines(testRows(board, [results[0]], 'active'));
    expect(one.map((line) => [line.tier, line.group])).toEqual([['test', 'Apex']]);
  });

  it('orders an entity\'s rules by their worst group, not each group on its own', () => {
    const two: TargetBoard = {
      ...board,
      enrollments: [{ ruleId: 'r1', entityIds: ['f1'] }, { ruleId: 'r2', entityIds: ['f1'] }],
      thresholds: [...board.thresholds, { id: 't2', ruleId: 'r2', entityId: 'f1', limitDirection: 'MIN', softLimitValue: null, hardLimitValue: 3, applies: true }],
    };
    const mixed = [
      ...results,
      result({ id: 'c', groupByValue: 'Cedar', rankPosition: 3, computedValue: 6, status: 'HARD_BREACH' }),
      result({ id: 'm', ruleId: 'r2', computedValue: 1, status: 'HARD_BREACH', limitDirection: 'MIN' }),
    ];
    const lines = testLines(testRows(two, mixed, 'active'));
    expect(lines.map((line) => `${line.tier}:${line.ruleName}:${line.group ?? ''}`)).toEqual([
      'rule:Issuer cap:Cedar',
      'group:Issuer cap:Birch',
      'group:Issuer cap:Apex',
      'test:Minimum positions:',
    ]);
    expect(lines[0].rollup).toMatchObject({ groups: 3, hardBreaches: 1, warnings: 1, tightestGroup: 'Cedar' });
  });
});

describe('testCapacity', () => {
  it('is 0 past a maximum and empty for a minimum', () => {
    const past = { direction: 'MAX' as const, resultUnit: 'PERCENTAGE', numerator: 6, denominator: 100, value: 6, status: 'HARD_BREACH' as const };
    expect(testCapacity(past, 5)).toBe(0);
    const floor = { direction: 'MIN' as const, resultUnit: 'COUNT', numerator: null, denominator: null, value: 12, status: 'PASS' as const };
    expect(testCapacity(floor, 5)).toBeNull();
  });
});

describe('limitSourceOf', () => {
  it('names only targets set on the entity', () => {
    expect(limitSourceOf({ soft: null, hard: 300 }, { soft: null, hard: 300 }, 'Fund One', null)).toMatchObject({ limitSource: 'TARGET', limitSourceText: "Fund One's target for this rule." });
    expect(limitSourceOf({ soft: null, hard: null }, { soft: 51, hard: 60 }, 'Fund One', 'SENIOR_SECURED').limitSource).toBe('GROUP');
    expect(limitSourceOf({ soft: null, hard: null }, { soft: 4, hard: 5 }, 'Fund One', null).limitSource).toBe('EARLIER');
    expect(limitSourceOf({ soft: null, hard: null }, { soft: null, hard: null }, 'Fund One', null).limitSource).toBeNull();
  });
});

describe('a surface\'s Compliance tab', () => {
  it('counts a supplied score\'s funds as scored, and adds a rule the board lacks', () => {
    const scored: TestResult[] = [
      result({ id: 'p1', ruleId: 'r2', anchorEntityId: 'f2', limitDirection: 'MIN', computedValue: 3, status: 'HARD_BREACH', hardLimitValue: 5 }),
      result({ id: 'p2', ruleId: 'r9', anchorEntityId: 'f3', anchorEntityName: 'Fund Three', computedValue: 1 }),
    ];
    const merged = boardWithScore(board, scored, [{ id: 'r9', ruleCode: 'NEW', ruleName: 'New rule', ruleCategory: 'OTHER', resultUnit: 'PERCENTAGE' }]);
    expect(merged.rules.map((rule) => rule.id)).toEqual(['r1', 'r2', 'r9']);
    expect(merged.entities.map((item) => item.entityId)).toEqual(['f1', 'f2', 'f3']);
    const rows = testRows(merged, scored, 'active');
    expect(rows.map((row) => `${row.entityName}:${row.ruleName}:${row.status}`)).toEqual(['Fund One:Issuer cap:NOT_SCORED', 'Fund Three:New rule:PASS', 'Fund Two:Minimum positions:HARD_BREACH']);
  });

  it('tells the assistant the Results data, its scope and whether it is a pre-trade score', () => {
    expect(entityComplianceTab({ board: null, results: null }).data).toBeNull();
    const tab = entityComplianceTab({ board, results: { asOfDate: '2026-12-04', results }, entityId: 'f1', proForma: { nothingSaved: true, note: 'n' } });
    expect(tab.label).toBe('Compliance');
    expect(tab.data).toMatchObject({ scope: ['Fund One', 'Fund Two'], proForma: true, nothingSaved: true, note: 'n', record: 'Fund One' });
    expect((tab.data as { tests: unknown[] }).tests).toHaveLength(2);
  });

  it('reads off the page with the records under the fund, then their results', async () => {
    const calls: Array<Record<string, unknown> | undefined> = [];
    const run = (async (_query: string, variables?: Record<string, unknown>) => {
      calls.push(variables);
      return calls.length === 1 ? { data: { complianceTargetBoard: board } } : { data: { complianceDashboard: { asOfDate: '2026-12-04', results } } };
    }) as Parameters<typeof readEntityComplianceTab>[0];
    const tab = await readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: ['f1'], includeDescendants: true, entityId: 'f1', asOfDate: '2026-12-04' });
    expect(calls[0]).toMatchObject({ domainCode: 'FUND', entityIds: ['f1'], includeDescendants: true });
    expect(calls[1]).toMatchObject({ entityIds: ['f1', 'f2'], asOfDate: '2026-12-04' });
    expect((tab.data as { record: string }).record).toBe('Fund One');
  });

  it('narrows the board and the results to the rules a tab asks for', async () => {
    const narrowed = boardForRules(board, ['r2']);
    expect(narrowed.rules.map((rule) => rule.id)).toEqual(['r2']);
    expect(narrowed.thresholds).toEqual([]);
    expect(narrowed.enrollments).toEqual([]);
    expect(narrowed.entities).toBe(board.entities);
    expect(boardForRules(board, null)).toBe(board);
    expect(resultsForRules({ results }, ['r2']).results).toEqual([]);
    expect(resultsForRules({ results }, ['r1']).results).toHaveLength(2);

    // Fund One is scored for both rules.
    const both: TargetBoard = {
      ...board,
      thresholds: [...board.thresholds, { id: 't2', ruleId: 'r2', entityId: 'f1', limitDirection: 'MIN', softLimitValue: 25, hardLimitValue: 20, applies: true }],
      enrollments: [...board.enrollments, { ruleId: 'r2', entityIds: ['f1'] }],
    };
    const run = (async (query: string) => (query.includes('complianceTargetBoard')
      ? { data: { complianceTargetBoard: both } }
      : { data: { complianceDashboard: { asOfDate: '2026-12-04', results: [...results, result({ id: 'c', ruleId: 'r2', computedValue: 30 })] } } }
    )) as Parameters<typeof readEntityComplianceTab>[0];
    const all = JSON.stringify((await readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: ['f1'], entityId: 'f1' })).data);
    const one = JSON.stringify((await readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: ['f1'], entityId: 'f1', ruleIds: ['r1'] })).data);
    expect(all).toContain('Minimum positions');
    expect(one).toContain('Issuer cap');
    expect(one).not.toContain('Minimum positions');
  });
});
