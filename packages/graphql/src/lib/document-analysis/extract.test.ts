import { describe, expect, it } from 'vitest';
import { DefinitionGraph } from './definitions';
import {
  definitionGraph, domainContext, extractionRequest, locateQuote, normalizeValue, readAnswer, type AnalysisChunk,
} from './extract';
import { seededFramework } from './fixtures';

const framework = seededFramework();
const definition = framework.definition;

let offset = 0;
function chunk(seq: number, text: string, extra: Partial<AnalysisChunk> = {}): AnalysisChunk {
  const start = offset;
  offset += text.length + 2;
  return { id: `c${seq}`, seq, kind: 'CLAUSE', text, charStart: start, charEnd: start + text.length, page: seq, path: ['ARTICLE VII', 'Section 7.1'], tags: [], ...extra };
}

const def = (seq: number, term: string, text: string) => chunk(seq, text, { kind: 'DEFINITION', tags: [`term:${term}`], path: ['ARTICLE I', 'Section 1.01 Defined Terms'] });

const chunks: AnalysisChunk[] = [
  def(1, 'consolidated ebitda', '"Consolidated EBITDA" means Consolidated Net Income plus cost savings and synergies in connection with any Permitted Acquisition, provided that such amounts shall not exceed 20% of Consolidated EBITDA.'),
  def(2, 'permitted acquisition', '"Permitted Acquisition" means any acquisition by the Borrower, other than of an Unrestricted Subsidiary.'),
  def(3, 'unrestricted subsidiary', '"Unrestricted Subsidiary" means any Subsidiary designated as such under Section 6.14.'),
  def(4, 'consolidated net income', '"Consolidated Net Income" means net income of the Borrower.'),
  chunk(5, 'Section 7.11 Financial Covenant. The Borrower shall not permit the Total Leverage Ratio as of the last day of any Test Period to exceed 5.50:1.00, calculated using Consolidated EBITDA.'),
  chunk(6, 'Section 2.20 Incremental Facilities. The Borrower may request Incremental Term Loans in an amount not to exceed the greater of $50,000,000 and 50% of Consolidated EBITDA.', { path: ['ARTICLE II', 'Section 2.20'] }),
  chunk(7, 'Notices shall be sent to the addresses in Schedule 9.01.', { path: ['ARTICLE IX', 'Section 9.01'] }),
];

describe('DefinitionGraph', () => {
  it('follows a term through the definitions it leans on', () => {
    const graph = definitionGraph(chunks);
    expect(graph.size).toBe(4);
    expect(graph.termsIn('calculated using Consolidated EBITDA and Permitted Acquisitions')).toEqual(['consolidated ebitda', 'permitted acquisition']);
    // Lower case is ordinary English, not the defined term.
    expect(graph.termsIn('a permitted acquisition')).toEqual([]);
    const resolved = graph.resolve(['The Total Leverage Ratio uses Consolidated EBITDA.']);
    expect(resolved.map((item) => [item.term, item.depth])).toEqual([
      ['consolidated ebitda', 1], ['consolidated net income', 2], ['permitted acquisition', 2], ['unrestricted subsidiary', 3],
    ]);
    expect(resolved[3].via).toEqual(['consolidated ebitda', 'permitted acquisition', 'unrestricted subsidiary']);
    expect(graph.chainsFrom('consolidated ebitda')).toContain('consolidated ebitda > permitted acquisition > unrestricted subsidiary');
  });

  it('keeps within its budget', () => {
    const graph = new DefinitionGraph([{ id: 'x', term: 'alpha', text: 'Alpha means Beta.'.padEnd(500, '.') }, { id: 'y', term: 'beta', text: 'Beta means beta.' }]);
    expect(graph.resolve(['Alpha'], { budget: 100 })).toEqual([]);
  });
});

describe('domainContext and extractionRequest', () => {
  it('picks the domain\'s clauses and the definitions behind them, by reference', () => {
    const graph = definitionGraph(chunks);
    const covenants = definition.domains.find((domain) => domain.code === 'COVENANTS')!;
    const context = domainContext(definition, covenants, chunks, graph);
    expect(context.passages.map((passage) => passage.chunk.id)).toContain('c5');
    expect(context.passages.map((passage) => passage.chunk.id)).not.toContain('c7');
    expect(context.definitions.map((item) => item.definition.term)).toContain('unrestricted subsidiary');
    const request = extractionRequest({ definition, context, documentTitle: 'Acme Credit Agreement', typeName: 'Credit agreement', role: 'ORIGINAL', overlay: false, prior: [] });
    expect(request.fieldCodes).toContain('addback_cap_pct');
    expect(request.prompt).toMatch(/\[P1\] ARTICLE VII > Section 7.1 \(page 5\)/);
    // Reached from the definition of Consolidated EBITDA, which the domain names, through Permitted Acquisition.
    expect(request.prompt).toMatch(/\[D\d+\] "unrestricted subsidiary" \(reached by permitted acquisition > unrestricted subsidiary\)/);
    expect(request.system).toMatch(/direct lending/);
  });

  it('tells an amendment what is in force and to leave the rest alone', () => {
    const graph = definitionGraph(chunks);
    const context = domainContext(definition, definition.domains[0], chunks, graph);
    const request = extractionRequest({ definition, context, documentTitle: 'Amendment No. 2', typeName: 'Credit agreement', role: 'AMENDMENT', overlay: true, prior: [{ code: 'spread_bps', words: '575 bps' }] });
    expect(request.prompt).toMatch(/NOT_ADDRESSED/);
    expect(request.prompt).toMatch(/- spread_bps: 575 bps/);
  });
});

describe('locateQuote', () => {
  it('finds a quote whatever its spacing and quote marks, in the document\'s offsets', () => {
    const passage = { text: 'shall not\n   exceed the “greater of” $50,000,000', charStart: 1000 };
    const place = locateQuote('not exceed the "greater of"', passage);
    expect(place).toEqual({ charStart: 1006, charEnd: 1036 });
    expect(passage.text.slice(place!.charStart - 1000, place!.charEnd - 1000)).toBe('not\n   exceed the “greater of”');
    expect(locateQuote('not in it at all', passage)).toBeNull();
  });
});

describe('normalizeValue', () => {
  const field = (code: string) => definition.fields.find((item) => item.code === code)!;

  it('keeps each answer in its field\'s type', () => {
    expect(normalizeValue({ code: 'spread_bps', status: 'FOUND', number: 575 }, field('spread_bps'))).toEqual({ value: 575, problem: null });
    expect(normalizeValue({ code: 'serta_blocker', status: 'FOUND', text: 'all_lenders_full' }, field('serta_blocker')).value).toBe('ALL_LENDERS_FULL');
    expect(normalizeValue({ code: 'serta_blocker', status: 'FOUND', text: 'MAYBE' }, field('serta_blocker')).problem).toMatch(/not one of the options/);
    expect(normalizeValue({ code: 'maturity_date', status: 'FOUND', text: 'March 2031' }, field('maturity_date')).problem).toMatch(/not a date/);
    expect(normalizeValue({ code: 'incremental_free_clear', status: 'FOUND', basket: { fixedUsd: 5e7, growerPctEbitda: 50, testType: 'GREATER_OF' } }, field('incremental_free_clear')).value)
      .toEqual({ fixedUsd: 5e7, growerPctEbitda: 50, testType: 'GREATER_OF', leverageCondition: null, reclassificationAllowed: null });
    expect(normalizeValue({ code: 'facility_types', status: 'FOUND', items: ['term_loan', 'BOAT'] }, field('facility_types')).value).toEqual(['TERM_LOAN']);
  });
});

describe('readAnswer', () => {
  const graph = definitionGraph(chunks);
  const baskets = definition.domains.find((domain) => domain.code === 'BASKETS')!;
  const context = domainContext(definition, baskets, chunks, graph);
  const ref = context.passages.find((passage) => passage.chunk.id === 'c6')!.ref;

  it('verifies each quote against its passage and follows the definitions it leans on', () => {
    const fields = readAnswer({
      fields: [
        { code: 'incremental_free_clear', status: 'FOUND', basket: { fixedUsd: 5e7, growerPctEbitda: 50, testType: 'GREATER_OF' }, quotes: [{ ref, quote: 'the greater of $50,000,000 and 50% of Consolidated EBITDA' }], confidence: 0.95 },
        { code: 'reclassification', status: 'FOUND', text: 'ONE_WAY', quotes: [{ ref, quote: 'words the passage does not have' }] },
        { code: 'basket_stacking', status: 'FOUND', text: 'SOMETIMES' },
      ],
    }, context, graph, false);
    const byCode = Object.fromEntries(fields.map((field) => [field.fieldCode, field]));
    expect(byCode.incremental_free_clear.citations[0]).toMatchObject({ chunkId: 'c6', verified: true, page: 6, section: 'Section 2.20' });
    expect(byCode.incremental_free_clear.definitions).toContain('consolidated ebitda > permitted acquisition > unrestricted subsidiary');
    expect(byCode.reclassification.citations[0].verified).toBe(false);
    expect(byCode.basket_stacking).toMatchObject({ status: 'UNCLEAR', value: null });
    expect(byCode.basket_stacking.note).toMatch(/not one of the options/);
    // A field the answer left out.
    expect(byCode.rp_ratio_test.status).toBe('UNCLEAR');
  });

  it('reads a field an amendment left out as not addressed', () => {
    const fields = readAnswer({ fields: [] }, context, graph, true);
    expect(fields.every((field) => field.status === 'NOT_ADDRESSED')).toBe(true);
  });
});
