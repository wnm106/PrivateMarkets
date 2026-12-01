import { describe, expect, it } from 'vitest';
import type { MatchRule } from './match';
import { DEFAULT_AUTO_SCORE, matchRuleFromRows, resolveRecord, rulesForDomain, suggestListValues, type RecordCandidate } from './resolve';
import { conflictingSeriesNumbers } from './similarity';

const RULE: MatchRule = {
  ruleCode: 'LEGAL_ENTITY',
  ruleName: 'Legal entity',
  minScore: 72,
  autoScore: null,
  domainCodes: ['FUND', 'ISSUER'],
  isActive: true,
  clauses: [
    { clauseCode: 'EXACT_LEGAL_KEYS', attributeCodes: ['LEI'], useEntityName: false, algorithm: 'exact', threshold: 1, weight: 60, deterministic: true, isActive: true },
    { clauseCode: 'NAME_JARO', attributeCodes: [], useEntityName: true, algorithm: 'jaro_winkler', threshold: 0.88, weight: 30, deterministic: false, isActive: true },
    { clauseCode: 'NAME_JACCARD', attributeCodes: [], useEntityName: true, algorithm: 'jaccard', threshold: 0.55, weight: 20, deterministic: false, isActive: true },
    { clauseCode: 'NAME_LEVENSHTEIN', attributeCodes: [], useEntityName: true, algorithm: 'levenshtein', threshold: 0.82, weight: 15, deterministic: false, isActive: true },
  ],
};

const FUNDS: RecordCandidate[] = [
  { id: 'f2', code: 'HSCF2-FUND', name: 'Halyard Senior Credit Fund II', aliases: ['Halyard SCF II'] },
  { id: 'f1', code: 'HSCF1-FUND', name: 'Halyard Senior Credit Fund I' },
  { id: 'f3', code: 'MER-FUND', name: 'Meridian Credit Fund I', identifiers: { LEI: '5493001KJTIIGC8Y1R12' } },
];

describe('resolveRecord', () => {
  it('matches exactly on the code, then the name with punctuation and legal suffixes ignored', () => {
    expect(resolveRecord({ text: 'hscf2-fund' }, FUNDS, [RULE])).toMatchObject({ kind: 'match', id: 'f2', matchedBy: 'code', confidence: 100 });
    expect(resolveRecord({ text: 'Halyard Senior Credit Fund II, L.P.' }, FUNDS, [RULE])).toMatchObject({ kind: 'match', id: 'f2', matchedBy: 'name', confidence: 100 });
  });

  it('matches on an alias', () => {
    expect(resolveRecord({ text: 'HALYARD SCF II' }, FUNDS, [RULE])).toMatchObject({ kind: 'match', id: 'f2', matchedBy: 'alias' });
  });

  it('matches on an identifier given beside the name, or as the value', () => {
    expect(resolveRecord({ text: 'Meridian', identifiers: { LEI: '5493001kjtiigc8y1r12' } }, FUNDS, [RULE])).toMatchObject({ kind: 'match', id: 'f3', matchedBy: 'identifier' });
    expect(resolveRecord({ text: '5493-001K-JTII-GC8Y-1R12' }, FUNDS, [RULE])).toMatchObject({ kind: 'match', id: 'f3', matchedBy: 'identifier' });
  });

  it('never takes Fund I for Fund II', () => {
    expect(conflictingSeriesNumbers('Halyard Senior Credit Fund II', 'Halyard Senior Credit Fund I')).toBe(true);
    expect(conflictingSeriesNumbers('Fund II', 'Fund 2')).toBe(false);
    const result = resolveRecord({ text: 'Halyard Senior Credit Fnd II' }, FUNDS, [RULE]);
    expect(result.kind === 'match' ? result.id : result.kind === 'suggest' ? result.suggestions[0].id : null).toBe('f2');
    if (result.kind === 'suggest') expect(result.suggestions.map((item) => item.id)).not.toContain('f1');
  });

  it('matches a close name on its own only at the auto score', () => {
    const issuers: RecordCandidate[] = [{ id: 'i1', code: 'ISS-1', name: 'Cobalt Software Holdings' }, { id: 'i2', code: 'ISS-2', name: 'Northwind Logistics' }];
    // A one-letter difference scores 96: under the default auto score it is only suggested.
    const suggested = resolveRecord({ text: 'Cobalt Softwares Holdings' }, issuers, [RULE]);
    expect(suggested).toMatchObject({ kind: 'suggest' });
    if (suggested.kind === 'suggest') {
      expect(suggested.suggestions[0]).toMatchObject({ id: 'i1', via: 'name' });
      expect(suggested.suggestions[0].confidence).toBeLessThan(DEFAULT_AUTO_SCORE);
    }
    const taken = resolveRecord({ text: 'Cobalt Softwares Holdings' }, issuers, [{ ...RULE, autoScore: 90 }]);
    expect(taken).toMatchObject({ kind: 'match', id: 'i1', matchedBy: 'fuzzy' });
  });

  it('suggests rather than picks when two records are about as close', () => {
    const twins: RecordCandidate[] = [{ id: 'a', code: 'A', name: 'Atlas Industrial Rentals' }, { id: 'b', code: 'B', name: 'Atlas Industrial Rental' }];
    const result = resolveRecord({ text: 'Atlas Industrial Rentalz' }, twins, [RULE]);
    expect(result.kind).toBe('suggest');
  });

  it('rules out a record whose identifier conflicts, however close its name', () => {
    const lenient = { ...RULE, autoScore: 50 };
    expect(resolveRecord({ text: 'Meridian Credit Fnd I' }, FUNDS, [lenient])).toMatchObject({ kind: 'match', id: 'f3', matchedBy: 'fuzzy' });
    const result = resolveRecord({ text: 'Meridian Credit Fnd I', identifiers: { LEI: '000000000000000000XX' } }, FUNDS, [lenient]);
    expect(result.kind === 'match' && result.id === 'f3').toBe(false);
    if (result.kind === 'suggest') expect(result.suggestions.map((item) => item.id)).not.toContain('f3');
  });

  it('scores nothing without rules', () => {
    expect(resolveRecord({ text: 'Cobalt Softwares Holdings' }, [{ id: 'i1', code: 'ISS-1', name: 'Cobalt Software Holdings' }], [])).toEqual({ kind: 'none' });
  });
});

describe('suggestListValues', () => {
  const POSITION_TYPE = [
    { id: 'v1', code: 'DEBT', label: 'Debt', synonyms: ['First Lien Senior Secured Debt', 'Mezzanine Debt', 'Asset-Backed Securities'] },
    { id: 'v2', code: 'EQUITY', label: 'Equity', synonyms: ['Common Stocks', 'Preferred Equity'] },
  ];

  it('suggests the closest value and the wording it was scored on', () => {
    const [first] = suggestListValues('First Lien Senior Secured Loans', POSITION_TYPE, [RULE]);
    expect(first).toMatchObject({ id: 'v1', code: 'DEBT', via: 'synonym', matchedOn: 'First Lien Senior Secured Debt' });
    expect(first.confidence).toBeGreaterThanOrEqual(RULE.minScore);
  });

  it('suggests nothing when nothing is close, and does not offer a lookalike category', () => {
    expect(suggestListValues('Warrants', POSITION_TYPE, [RULE])).toEqual([]);
    expect(suggestListValues('Asset-Based Loans', POSITION_TYPE, [RULE]).map((item) => item.matchedOn)).not.toContain('Asset-Backed Securities');
  });
});

describe('rules', () => {
  it('reads a stored rule, its auto score and its record types', () => {
    const rule = matchRuleFromRows(
      { id: 'r', rule_code: 'R', rule_name: 'R', min_score: '72', auto_score: '95', domain_codes: ['fund', ' Issuer '], is_active: true },
      [{ id: 'c', rule_id: 'r', clause_code: 'NAME', attribute_codes: [], use_entity_name: true, algorithm: 'jaro_winkler', threshold: '0.9', weight: '1', deterministic: false, is_active: true }],
    );
    expect(rule).toMatchObject({ minScore: 72, autoScore: 95, domainCodes: ['FUND', 'ISSUER'] });
    expect(rule.clauses[0]).toMatchObject({ threshold: 0.9, weight: 1 });
    expect(matchRuleFromRows({ id: 'x', rule_code: 'X', rule_name: 'X', min_score: 72 }, []).autoScore).toBeNull();
  });

  it('scores names only for the record types a rule lists', () => {
    expect(rulesForDomain([RULE], 'issuer')).toHaveLength(1);
    expect(rulesForDomain([RULE], 'SECURITY')).toHaveLength(0);
  });
});
