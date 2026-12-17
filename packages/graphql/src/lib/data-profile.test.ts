import { describe, expect, it } from 'vitest';
import { normFinding, profileType, ruledAttributes, shapePattern, tidy, type ProfileAttribute, type ProfileRecord } from './data-profile';
import { findingKeyOf, patternGroupKey, patternGroups, planGroups, rankGroups } from './dq-review-plan';
import { patternCounts, patternTree, patternsTab, type PatternState } from './dq-patterns';

function attribute(code: string, dataType: string, extra: Partial<ProfileAttribute> = {}): ProfileAttribute {
  return { code, name: code.toLowerCase().replace(/_/g, ' '), dataType, timeVarying: false, required: false, derived: false, usedBy: 0, readBy: [], ...extra };
}

function records(count: number, values: (index: number) => Record<string, string | null>, previous?: (index: number) => Record<string, string | null>): ProfileRecord[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `r${index}`, code: `R${index}`, name: `Record ${index}`, values: values(index), ...(previous ? { previous: previous(index) } : {}),
  }));
}

describe('the data profile', () => {
  it('finds a number far outside the spread and writes the rule that would catch it', () => {
    const out = profileType({
      domainCode: 'POSITION', asOf: '2026-12-17',
      attributes: [attribute('MARK', 'DECIMAL', { usedBy: 2 })],
      records: records(40, (index) => ({ MARK: index === 7 ? '9850' : String(95 + (index % 8)) })),
      rules: [],
    });
    const outlier = out.findings.find((finding) => finding.kind === 'OUTLIER')!;
    expect(outlier.key).toBe('OUTLIER:POSITION:MARK');
    expect(outlier.records).toBe(1);
    expect(outlier.members[0]).toMatchObject({ id: 'r7', value: '9850' });
    expect(outlier.expression).toMatch(/MARK > \d+/);
    expect(out.coverage).toMatchObject({ attributes: 1, measured: 0, unmeasured: 1 });
  });

  it('reads amounts that span orders of magnitude on a log scale, so a large fund is not an outlier', () => {
    const out = profileType({
      domainCode: 'FUND', asOf: '2026-12-17',
      attributes: [attribute('COMMITMENTS', 'CURRENCY')],
      records: records(40, (index) => ({ COMMITMENTS: String(10 ** (5 + (index % 5))) })),
      rules: [],
    });
    expect(out.findings.filter((finding) => finding.kind === 'OUTLIER')).toEqual([]);
  });

  it('leaves an attribute a rule already checks to the rule, apart from moves between dates', () => {
    const out = profileType({
      domainCode: 'POSITION', asOf: '2026-12-17',
      attributes: [attribute('MARK', 'DECIMAL')],
      records: records(40, (index) => ({ MARK: index === 7 ? '9850' : '97' })),
      rules: [{ expression: 'MARK > 150', attributeCode: null, domainCode: 'POSITION' }],
    });
    expect(out.findings).toEqual([]);
    expect(out.coverage).toMatchObject({ measured: 1, unmeasured: 0 });
  });

  it('finds a value that belongs to another kind of record: a fixed-rate security with a floating spread', () => {
    const out = profileType({
      domainCode: 'SECURITY', asOf: '2026-12-17',
      attributes: [attribute('IS_FIXED_RATE', 'BOOLEAN'), attribute('SPREAD_BPS', 'DECIMAL', { usedBy: 3, readBy: ['compliance rule Spread limit'] })],
      records: records(60, (index) => index < 40
        ? { IS_FIXED_RATE: 'false', SPREAD_BPS: String(450 + index) }
        : { IS_FIXED_RATE: 'true', SPREAD_BPS: index < 43 ? '500' : null }),
      rules: [],
    });
    const found = out.findings.find((finding) => finding.kind === 'GOES_WITH')!;
    expect(found.key).toBe('GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE');
    expect(found.records).toBe(3);
    expect(found.population).toBe(20);
    expect(found.expression).toBe("IS_FIXED_RATE IN ('true') AND SPREAD_BPS IS NOT NULL");
    expect(found.members.map((member) => member.with)).toEqual(['true', 'true', 'true']);
    expect(found.summary).toContain('100% of records with is fixed rate = No have spread bps');
  });

  it('finds a value missing where its kind nearly always has it, but not a plain required value', () => {
    const make = (required: boolean) => profileType({
      domainCode: 'SECURITY', asOf: '2026-12-17',
      attributes: [attribute('RATE_TYPE', 'REFERENCE_LIST'), attribute('BENCHMARK', 'STRING', { required })],
      records: records(60, (index) => index < 40
        ? { RATE_TYPE: 'FLOATING', BENCHMARK: index === 5 ? null : 'SOFR' }
        : { RATE_TYPE: 'FIXED', BENCHMARK: null }),
      rules: [],
    });
    const found = make(false).findings.find((finding) => finding.kind === 'MISSING_WITH')!;
    expect(found).toMatchObject({ key: 'MISSING_WITH:SECURITY:BENCHMARK:RATE_TYPE:FLOATING', records: 1, expression: "RATE_TYPE IN ('FLOATING') AND BENCHMARK IS NULL" });
    expect(make(true).findings.some((finding) => finding.kind === 'MISSING_WITH')).toBe(false);
  });

  it('does not test a pair a rule already reads together', () => {
    const out = profileType({
      domainCode: 'SECURITY', asOf: '2026-12-17',
      attributes: [attribute('IS_FIXED_RATE', 'BOOLEAN'), attribute('SPREAD_BPS', 'DECIMAL')],
      records: records(60, (index) => index < 40 ? { IS_FIXED_RATE: 'false', SPREAD_BPS: '450' } : { IS_FIXED_RATE: 'true', SPREAD_BPS: index < 43 ? '500' : null }),
      rules: [{ expression: "IS_FIXED_RATE NOT IN ('true') AND SPREAD_BPS IS NULL", attributeCode: null, domainCode: 'SECURITY' }],
    });
    expect(out.findings.some((finding) => finding.kind === 'GOES_WITH')).toBe(false);
  });

  it('finds a value off the format nearly every other value has, with the pattern as a rule', () => {
    const out = profileType({
      domainCode: 'SECURITY', asOf: '2026-12-17',
      attributes: [attribute('ISIN', 'STRING')],
      records: records(30, (index) => ({ ISIN: index === 3 ? 'US-12345' : `US${String(1000000000 + index)}` })),
      rules: [],
    });
    const found = out.findings.find((finding) => finding.kind === 'OFF_SHAPE')!;
    expect(found.members.map((member) => member.value)).toEqual(['US-12345']);
    expect(found.expression).toBe("ISIN !~ '^[A-Za-z]{2}[0-9]{10}$'");
  });

  it('flags a list value seen once only when it reads like a usual one or is written unlike them', () => {
    const base = (odd: string) => profileType({
      domainCode: 'DEAL', asOf: '2026-12-17',
      attributes: [attribute('STAGE', 'REFERENCE_LIST')],
      records: records(60, (index) => ({ STAGE: index === 0 ? odd : ['SCREENING', 'IC_APPROVED', 'CLOSED'][index % 3] })),
      rules: [],
    });
    expect(base('Ic Approved').findings[0]).toMatchObject({ kind: 'RARE_VALUE', records: 1 });
    expect(base('Ic Approved').findings[0].members[0].with).toBe('IC_APPROVED');
    expect(base('WITHDRAWN').findings.filter((finding) => finding.kind === 'RARE_VALUE')).toEqual([]);
  });

  it('finds moves since the earlier date far larger than the attribute usually makes', () => {
    const out = profileType({
      domainCode: 'FUND', asOf: '2026-12-17', compareTo: '2026-09-17',
      attributes: [attribute('NAV', 'CURRENCY', { timeVarying: true })],
      records: records(30, (index) => ({ NAV: index === 4 ? '400' : String(100 + index) }), (index) => ({ NAV: String(99 + index) })),
      rules: [],
    });
    const found = out.findings.find((finding) => finding.kind === 'JUMP')!;
    expect(found.members[0]).toMatchObject({ id: 'r4', value: '400', with: '103' });
    expect(found.expression).toBeNull();
  });

  it('finds dates before 1900 and the odd future date', () => {
    const out = profileType({
      domainCode: 'POSITION', asOf: '2026-12-17',
      attributes: [attribute('TRADE_DATE', 'DATE')],
      records: records(40, (index) => ({ TRADE_DATE: index === 0 ? '1026-03-01' : index === 1 ? '2031-01-01' : '2025-06-30' })),
      rules: [],
    });
    const found = out.findings.find((finding) => finding.kind === 'DATE_RANGE')!;
    expect(found.records).toBe(2);
    expect(found.expression).toBe("TRADE_DATE < '1900-01-01' OR TRADE_DATE > CURRENT_DATE");
  });

  it('raises an attribute no rule checks that a compliance test reads', () => {
    const out = profileType({
      domainCode: 'FUND', asOf: '2026-12-17',
      attributes: [attribute('STRATEGY', 'STRING', { usedBy: 2, readBy: ['compliance rule Strategy mix'] })],
      records: records(5, () => ({ STRATEGY: 'Direct lending' })),
      rules: [],
    });
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ kind: 'UNMEASURED', key: 'UNMEASURED:FUND:STRATEGY', members: [] });
  });

  it('keeps the same fingerprint while the records and values stay the same', () => {
    const run = (value: string) => profileType({
      domainCode: 'POSITION', asOf: '2026-12-17',
      attributes: [attribute('MARK', 'DECIMAL')],
      records: records(40, (index) => ({ MARK: index === 7 ? value : String(95 + (index % 8)) })),
      rules: [],
    }).findings[0].fingerprint;
    expect(run('9850')).toBe(run('9850'));
    expect(run('9850')).not.toBe(run('9900'));
  });

  it('turns a norm the interpreter found broken into a finding, unless a rule says the same', () => {
    const norm = { code: 'FIXED_RATE_HAS_NO_SPREAD', name: 'Fixed-rate debt carries no floating spread', domainCode: 'SECURITY', appliesTo: 'Fixed-rate debt', expression: "IS_FIXED_RATE IN ('true') AND SPREAD_BPS > 0", rationale: 'A spread belongs to floating-rate debt.', severity: 'HIGH' };
    const found = normFinding(norm, { total: 26, failed: 8, rows: [{ entityId: 'a', entityCode: 'A', entityName: 'Alpha', actualValue: 500 }] })!;
    expect(found).toMatchObject({ key: 'NORM:SECURITY:FIXED_RATE_HAS_NO_SPREAD', records: 8, population: 26, strength: 90 });
    expect(found.members).toEqual([{ id: 'a', code: 'A', name: 'Alpha', value: '500' }]);
    expect(normFinding(norm, { total: 26, failed: 0, rows: [] })).toBeNull();
    expect(normFinding(norm, { total: 26, failed: 8, rows: [] }, [{ expression: "is_fixed_rate in ('true')  and spread_bps > 0", attributeCode: null, domainCode: 'SECURITY' }])).toBeNull();
  });

  it('reads helpers the same way the rules do', () => {
    expect(shapePattern('AA99-9')).toBe('^[A-Za-z]{2}[0-9]{2}\\-[0-9]$');
    expect(tidy(124500000.00000001)).toBe(124500000);
    const { single, pairs } = ruledAttributes([{ expression: 'maturity_date < issue_date', attributeCode: null, domainCode: null }], 'SECURITY', ['MATURITY_DATE', 'ISSUE_DATE', 'COUPON']);
    expect([...single].sort()).toEqual(['ISSUE_DATE', 'MATURITY_DATE']);
    expect(pairs.has('MATURITY_DATE|ISSUE_DATE')).toBe(true);
  });
});

describe('data patterns in the review plan', () => {
  const finding = {
    id: '11111111-1111-1111-1111-111111111111', key: 'GOES_WITH:SECURITY:SPREAD_BPS:IS_FIXED_RATE:TRUE', kind: 'GOES_WITH', domainCode: 'SECURITY',
    attributeCode: 'SPREAD_BPS', otherAttributeCode: 'IS_FIXED_RATE', label: 'Spread on fixed-rate records', summary: '8 of 26 fixed-rate securities carry a spread.',
    evidence: {}, expression: "IS_FIXED_RATE IN ('true') AND SPREAD_BPS IS NOT NULL", records: 8, population: 26, strength: 80, fingerprint: 'abc:1', status: 'OPEN',
    members: [{ id: 's1', code: 'S1', name: 'Alpha', value: '500', with: 'true' }, { id: 's2', code: 'S2', name: 'Beta', value: '450', with: 'true' }],
  };

  it('keys a pattern group with the type second, as the other kinds are', () => {
    expect(patternGroupKey(finding.key)).toBe('PATTERN:SECURITY:GOES_WITH:SPREAD_BPS:IS_FIXED_RATE:TRUE');
    expect(findingKeyOf('PATTERN:SECURITY:GOES_WITH:SPREAD_BPS:IS_FIXED_RATE:TRUE')).toBe(finding.key);
    expect(findingKeyOf('RULE:X:SECURITY')).toBeNull();
  });

  it('makes one group per open finding, ranked with rule failures by records, strength and what reads it', () => {
    const groups = patternGroups([finding, { ...finding, key: 'OUTLIER:SECURITY:X', status: 'NORMAL' }], [{ attributeCode: 'SPREAD_BPS', usedBy: 2, compliance: [{ ruleName: 'Spread limit' }] }]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: 'PATTERN', domainCode: 'SECURITY', records: 8, usedBy: 2 });
    expect(groups[0].impact).toBeCloseTo(8 * 0.8 * 4 * 3);
    expect(groups[0].pattern).toMatchObject({ expression: finding.expression, findingId: finding.id, fingerprint: 'abc:1' });
    expect(groups[0].why).toBe('8 records look wrong, no rule checks it; read by compliance rule Spread limit');
    const ranked = rankGroups([...planGroups({ quality: [], availability: [] }, []), ...groups]);
    expect(ranked[0].key).toBe('PATTERN:SECURITY:GOES_WITH:SPREAD_BPS:IS_FIXED_RATE:TRUE');
  });

  it('leaves patterns out of a review of chosen rules, and keeps those the chosen records are in', () => {
    expect(patternGroups([finding], [], { ruleCodes: ['ANY'] })).toEqual([]);
    expect(patternGroups([finding], [], { entityIds: ['s2'] })[0].records).toBe(1);
    expect(patternGroups([finding], [], { entityIds: ['zz'] })).toEqual([]);
    expect(patternGroups([finding], [], { domainCode: 'FUND' })).toEqual([]);
  });
});

describe('the Patterns tab', () => {
  const state: PatternState = {
    available: true,
    job: null,
    run: {
      id: 'run', asOf: '2026-12-17', knowledge: '2026-12-17T20:00:00Z', compareTo: '2026-09-17', finishedAt: '2026-12-17T20:05:00Z', recordTypes: 2, attributes: 10, records: 100, valuesRead: 900, findings: 2,
      coverage: [
        { domainCode: 'SECURITY', records: 80, attributes: 8, measured: 2, unmeasured: 6, findings: 2, unmeasuredAttributes: [] },
        { domainCode: 'FUND', records: 20, attributes: 2, measured: 2, unmeasured: 0, findings: 0, unmeasuredAttributes: [] },
      ],
      notes: [],
    },
    findings: [
      { id: '1', key: 'OUTLIER:SECURITY:COUPON', kind: 'OUTLIER', domainCode: 'SECURITY', attributeCode: 'COUPON', otherAttributeCode: null, label: 'Coupon far outside', summary: 's', evidence: {}, expression: 'COUPON > 25', records: 2, population: 80, strength: 50, fingerprint: 'f', status: 'OPEN', decidedReason: null, decidedAt: null, firstSeenAt: null, lastSeenAt: null, members: [{ id: 'a', code: 'A', name: 'Alpha', value: '850' }] },
      { id: '2', key: 'NORM:SECURITY:FIXED', kind: 'NORM', domainCode: 'SECURITY', attributeCode: null, otherAttributeCode: null, label: 'Fixed-rate debt carries no floating spread', summary: 's', evidence: {}, expression: 'X', records: 8, population: 26, strength: 90, fingerprint: 'g', status: 'OPEN', decidedReason: null, decidedAt: null, firstSeenAt: null, lastSeenAt: null, members: [] },
    ],
  };

  it('counts open findings, the records in them and how much of the data a rule measures', () => {
    expect(patternCounts(state)).toMatchObject({ open: 2, records: 10, withRule: 2, attributes: 10, measured: 4, unmeasured: 6 });
  });

  it('puts each finding under its type and attribute, a norm under its own name', () => {
    const tree = patternTree(state.findings, state.run!.coverage);
    expect(tree.map((node) => node.id)).toEqual(['SECURITY']);
    expect(tree[0].children.map((node) => node.label)).toEqual(['Fixed-rate debt carries no floating spread', 'COUPON']);
  });

  it('publishes the dates it was profiled at and the findings the tab lists', () => {
    const tab = patternsTab(state);
    expect(tab.label).toBe('Patterns');
    expect((tab.data as any).profiledAs).toEqual({ asOf: '2026-12-17', knownAt: '2026-12-17T20:00:00Z', comparedWith: '2026-09-17', finishedAt: '2026-12-17T20:05:00Z' });
    expect((tab.data as any).findings).toHaveLength(2);
    expect((patternsTab(state, 'SECURITY/COUPON').data as any).findings.map((row: any) => row.finding)).toEqual(['Coupon far outside']);
    expect(patternsTab(null).data).toBeNull();
  });
});
