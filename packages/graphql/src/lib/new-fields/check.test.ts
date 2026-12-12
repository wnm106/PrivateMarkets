import { describe, expect, it } from 'vitest';
import { combine, figuresTest, parseJudge, quickCheck, wordsTest, type CandidateInput, type FieldCard } from './check';
import { checkWording } from './runner';

const card = (code: string, name: string, aliases: string[] = []): FieldCard => ({
  attributeId: `id-${code}`,
  attributeCode: code,
  attributeName: name,
  domainCode: 'STATEMENT_PERIOD',
  dataType: 'NUMBER',
  aliases,
});

const cards = [
  card('REVENUE', 'Revenue', ['Total revenues']),
  card('COGS', 'Cost of revenue'),
  card('GROSS_PROFIT', 'Gross profit'),
  card('EBITDA', 'EBITDA'),
  card('MGMT_FEE', 'Management fee'),
];

const wording = (text: string, extra: Partial<CandidateInput> = {}): CandidateInput => ({ wording: text, domainCode: 'STATEMENT_PERIOD', ...extra });

describe('words', () => {
  it('reads a stored alias as that field', () => {
    const [top] = wordsTest(wording('Total Revenues'), cards);
    expect(top).toMatchObject({ attributeCode: 'REVENUE', how: 'alias' });
  });

  it('reads another finance name for a field as a synonym', () => {
    const [top] = wordsTest(wording('Net sales'), cards);
    expect(top).toMatchObject({ attributeCode: 'REVENUE', how: 'synonym' });
  });

  it('reads a qualified figure as another field, linked to the plain one', () => {
    const result = quickCheck(wording('Adjusted EBITDA'), cards);
    expect(result).toMatchObject({ verdict: 'qualified', attributeCode: 'EBITDA' });
    expect(result.reason).toContain('adjusted');
  });

  it('finds nothing for new wording', () => {
    const result = quickCheck(wording('Customer churn'), cards);
    expect(result.verdict).toBe('new');
  });
});

describe('figures', () => {
  const peers = [
    { attributeCode: 'REVENUE', label: 'Revenue', values: { q1: 100, q2: 120 } },
    { attributeCode: 'COGS', label: 'Cost of revenue', values: { q1: 40, q2: 50 } },
  ];

  it('calls figures equal to a field in every period an alias, whatever the words', () => {
    const result = combine(wording('Turnover from operations'), {
      words: wordsTest(wording('Turnover from operations'), cards),
      meaning: null,
      figures: figuresTest([{ values: { q1: 100, q2: 120 }, peers }]),
      model: null,
    });
    expect(result).toMatchObject({ verdict: 'alias', attributeCode: 'REVENUE' });
    expect(result.tests.find((test) => test.test === 'figures')?.finding).toContain('2 periods');
  });

  it('calls a difference of two fields worked out', () => {
    const result = combine(wording('Contribution'), {
      words: wordsTest(wording('Contribution'), cards),
      meaning: null,
      figures: figuresTest([{ values: { q1: 60, q2: 70 }, peers }]),
      model: null,
    });
    expect(result.verdict).toBe('calculated');
    expect(result.formula).toBe('Revenue - Cost of revenue');
  });

  it('does not call a synonym an alias when its figures differ', () => {
    const result = combine(wording('Net sales'), {
      words: wordsTest(wording('Net sales'), cards),
      meaning: null,
      figures: figuresTest([{ values: { q1: 90, q2: 110 }, peers }]),
      model: null,
    });
    expect(result.verdict).toBe('new');
    expect(result.reason).toContain('figures differ');
  });
});

describe('model', () => {
  it('takes a code only from the fields it was shown', () => {
    const shown = wordsTest(wording('Sponsor fees'), cards);
    expect(parseJudge('{"verdict":"alias","attributeCode":"MADE_UP","confidence":0.9,"reason":"x"}', shown)).toBeNull();
    expect(parseJudge('{"verdict":"alias","attributeCode":"MGMT_FEE","confidence":0.9,"reason":"Fee paid to the sponsor"}', shown)).toMatchObject({ verdict: 'alias', attributeCode: 'MGMT_FEE' });
  });

  it('never lets the model alone reach the confirm line', async () => {
    const db = { schema: () => { throw new Error('no database in this test'); } } as never;
    const result = await checkWording(db, 'client', wording('Management fees to sponsor'), {
      cards,
      embed: null,
      judge: async () => '{"verdict":"alias","attributeCode":"MGMT_FEE","confidence":0.99,"reason":"A management fee paid to the sponsor"}',
    });
    expect(result.verdict).toBe('alias');
    expect(result.confidence).toBeLessThanOrEqual(0.75);
    expect(result.tests.find((test) => test.test === 'meaning')?.finding).toContain('no embedding key');
  });
});
