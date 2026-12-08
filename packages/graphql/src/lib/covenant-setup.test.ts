import { describe, expect, it } from 'vitest';
import { covenantFacts, parseCovenantPlans, setupHeadline } from './covenant-setup';
import { reviewCovenantSetup, setUpCovenants } from './covenant-setup-store';
import { fakeSupabase, filterValue, type FakeCall } from '../testing/fake-supabase';

const LINES = new Map([
  ['STATEMENT_DEBT', 'Term loan'],
  ['STATEMENT_UNRESTRICTED_CASH', 'Unrestricted cash'],
  ['STATEMENT_EBITDA', 'EBITDA'],
  ['STATEMENT_INTEREST', 'Interest expense'],
]);

const leverage = {
  name: 'Maximum total leverage',
  metric: 'TOTAL_LEVERAGE',
  level: '3.50x',
  firstTest: '2022-12-31',
  source: 'Credit Agreement section 7.11(a)',
  lines: [
    { side: 'NUMERATOR', statementLine: 'STATEMENT_DEBT', period: 'POINT' },
    { side: 'DENOMINATOR', statementLine: 'STATEMENT_EBITDA', period: 'LTM' },
  ],
  stepDowns: [{ from: '2024-03-31', level: 3.25 }],
  certificate: { testDate: '2022-12-31', value: 4.3 },
};

const coverage = {
  name: 'Minimum interest coverage',
  metric: 'INTEREST_COVERAGE',
  level: 2,
  firstTest: '2022-12-31',
  lines: [
    { side: 'NUMERATOR', statementLine: 'STATEMENT_EBITDA', period: 'LTM' },
    { side: 'DENOMINATOR', statementLine: 'STATEMENT_INTEREST', period: 'LTM' },
  ],
};

describe('parseCovenantPlans', () => {
  it('reads every covenant asked for, with the usual direction and unit', () => {
    const plans = parseCovenantPlans([leverage, coverage], LINES);
    expect(plans.map((plan) => [plan.metric, plan.direction, plan.unit, plan.level])).toEqual([
      ['TOTAL_LEVERAGE', 'MAX', 'MULTIPLE', 3.5],
      ['INTEREST_COVERAGE', 'MIN', 'MULTIPLE', 2],
    ]);
  });

  it('refuses a covenant with no calculation', () => {
    expect(() => parseCovenantPlans([{ ...leverage, lines: undefined }], LINES)).toThrow(/has no calculation/);
  });

  it('reports every problem at once', () => {
    const run = () => parseCovenantPlans([
      { ...leverage, lines: [{ side: 'NUMERATOR', statementLine: 'STATEMENT_DEBT', period: 'POINT' }] },
      { ...coverage, firstTest: 'Q4 2022' },
    ], LINES);
    expect(run).toThrow(/no denominator line.*firstTest/);
  });
});

describe('covenantFacts', () => {
  it('words the test and its calculation without codes', () => {
    const [plan] = parseCovenantPlans([leverage], LINES);
    const { facts } = covenantFacts(plan, { name: null, lines: plan.lines }, LINES);
    const said = facts.map((fact) => `${fact.label}: ${fact.value}`);
    expect(said).toContain('Test: Total leverage must be no higher than 3.50x');
    expect(said).toContain('Later levels: 3.25x from Mar 31, 2024');
    expect(said).toContain('Calculation: top: Term loan (balance at the test date)');
    expect(said).toContain('divided by: EBITDA (last four quarters)');
    expect(JSON.stringify(facts)).not.toMatch(/STATEMENT_|TOTAL_LEVERAGE|MULTIPLE/);
  });
});

describe('setupHeadline', () => {
  it('says what each covenant calculates to, or why it cannot', () => {
    const base = { unit: 'MULTIPLE', direction: 'MAX', level: 3.5, status: 'NO_DATA', missing: [], problem: null };
    const said = setupHeadline({ id: 'd1', name: 'Brightwater' }, [
      { ...base, name: 'Leverage', id: 'c1', value: 4.3, testDate: '2026-09-30', status: 'BREACH' },
      { ...base, name: 'Coverage', id: 'c2', value: null, testDate: null, missing: ['EBITDA has no value'] },
    ]);
    expect(said).toContain('Set up 2 of 2 covenants');
    expect(said).toContain('calculated 4.30x for the quarter ended Sep 30, 2026 against a maximum 3.50x: past the limit.');
    expect(said).toContain('cannot be calculated yet: EBITDA has no value');
  });
});

/** A platform with one deal, no covenants yet, and the covenant metadata. */
function platform() {
  let made = 0;
  const attributes = (call: FakeCall) => ((filterValue(call, 'in', 'attribute_code') as string[] | undefined) ?? ['COVENANT_CURRENT']).map((attribute_code) => ({
    id: `attr-${attribute_code}`,
    attribute_code,
    data_type: attribute_code === 'COVENANT_FIRST_TEST' ? 'DATE' : 'STRING',
    default_precedence_rank: 100,
  }));
  return fakeSupabase((call) => {
    if (call.fn === 'deal_covenant_tests') return { data: [] };
    if (call.fn === 'covenant_test') return { data: { covenantId: 'c', name: 'x', unit: 'MULTIPLE', direction: 'MAX', level: 3.5, value: null, missing: ['No borrower statement'] } };
    if (call.fn === 'write_value') return { data: 'row' };
    // loadEntities reads the deal in one call (entity_rows_json).
    if (call.fn === 'entity_rows_json') return { data: [{ id: 'deal-1', entity_code: 'DEAL-1', entity_name: 'Brightwater', domain_code: 'DEAL', client_id: 'client-1' }] };
    if (call.fn) return { data: null };
    if (call.table === 'master_entities') {
      if (call.op === 'insert') return { data: { id: `new-${(made += 1)}` } };
      return { data: [{ id: 'deal-1', entity_code: 'DEAL-1', entity_name: 'Brightwater', domain_code: 'DEAL', client_id: 'client-1' }] };
    }
    if (call.table === 'reference_lists') return { data: [{ id: 'list' }] };
    if (call.table === 'reference_list_values') return { data: [...LINES].map(([value_code, value_label]) => ({ value_code, value_label })) };
    if (call.table === 'attribute_register') return { data: filterValue(call, 'in', 'attribute_code') ? attributes(call) : attributes(call)[0] };
    if (call.table === 'source_registry') return { data: { id: 'src', precedence_rank: 80 } };
    return { data: [] };
  });
}

describe('setting covenants up', () => {
  it('writes nothing while the change is being reviewed', async () => {
    const db = platform();
    const summary = await reviewCovenantSetup(db.client, { dealId: 'deal-1', covenants: [leverage, coverage] });
    expect(summary.title).toBe('Set up 2 covenants on Brightwater');
    expect(summary.items.map((item) => item.heading)).toEqual(['Maximum total leverage', 'Minimum interest coverage']);
    expect(summary.warnings.join(' ')).toMatch(/No borrower statements/);
    expect(db.calls.filter((call) => call.op === 'insert' || call.fn === 'write_value')).toEqual([]);
  });

  it('links each covenant to the deal, writes its lines, calculates it, and never writes the calculated value', async () => {
    const db = platform();
    const result = await setUpCovenants(db.client, { dealId: 'deal-1', covenants: [leverage, coverage] });
    const inserts = (table: string) => db.calls.filter((call) => call.table === table && call.op === 'insert').map((call) => call.payload as Record<string, unknown>);
    expect(inserts('master_entities').map((row) => row.domain_code)).toEqual(['DEAL_COVENANT', 'COVENANT_COMPONENT', 'COVENANT_COMPONENT', 'DEAL_COVENANT', 'COVENANT_COMPONENT', 'COVENANT_COMPONENT']);
    expect(inserts('entity_relationships').filter((row) => row.relationship_code === 'COVENANT_DEAL').map((row) => [row.child_entity_id, row.valid_from])).toEqual([['deal-1', '2020-01-01'], ['deal-1', '2020-01-01']]);
    expect(inserts('entity_relationships').filter((row) => row.relationship_code === 'COMPONENT_COVENANT')).toHaveLength(4);
    expect(db.calls.filter((call) => call.fn === 'recalculate_covenant')).toHaveLength(2);
    const readings = db.calls.filter((call) => call.fn === 'write_value' && (call.payload as Record<string, unknown>).p_attribute_id === 'attr-COVENANT_CURRENT');
    // Only the certificate, under its own source.
    expect(readings).toHaveLength(1);
    expect(result.covenants.map((covenant) => covenant.id)).toEqual(['new-1', 'new-4']);
  });
});
