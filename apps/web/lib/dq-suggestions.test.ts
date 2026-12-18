import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FIX_NOUN, RULE_NOUN, byReason, finishedDecision, fixesFor, groupDecisions, forRule, indexSuggestions, markLabel, reviewProgress, splitFixes, ruleInUniverse, suggestionTypes, suggestionsInUniverse, suggestionsSummary, universeOf, withChoice, type CoveredDashboard, type Suggestion } from './dq-suggestions';

function suggestion(over: Partial<Suggestion>): Suggestion {
  return {
    reviewId: 'rev', runId: 'run', itemId: 'c1', tool: 'submit_manual_override', kind: 'FIX', confidence: 'MEDIUM', needsReview: false,
    summary: 'Set Currency to USD', rationale: 'SOFR is a dollar rate', evidence: [], entityId: 'p1', entityName: 'Position 1', domainCode: 'POSITION',
    attributeCode: 'POSITION_CURRENCY', value: 'USD', ruleCode: null, ruleName: null, ruleKind: null, ruleExpression: null, sampled: null, wouldFail: null, choice: null,
    ...over,
  };
}

const fixA = suggestion({ itemId: 'c1', entityId: 'p1' });
const fixB = suggestion({ itemId: 'c2', entityId: 'p2', needsReview: true });
const fixCost = suggestion({ itemId: 'c3', entityId: 'p1', attributeCode: 'COST_BASIS', value: '0' });
const rule = suggestion({ itemId: 'c4', kind: 'RULE', tool: 'suggest_dq_rule_change', entityId: null, attributeCode: 'COST_BASIS', value: null, ruleCode: 'POS_COST_NOT_NEGATIVE', ruleName: 'Cost Basis Not Negative', ruleKind: 'CHANGE_RULE', sampled: 852, wouldFail: 1 });

describe('reviewer suggestions on the data quality screen', () => {
  const index = indexSuggestions([fixA, fixB, fixCost, rule]);

  it('finds a fix by record and attribute, whatever the case of the code', () => {
    assert.deepEqual(fixesFor(index, 'p1', 'position_currency'), [fixA]);
    assert.deepEqual(fixesFor(index, 'p1', null), []);
    assert.equal(index.byEntity.get('p1')?.length, 2);
    assert.equal(index.byAttribute.get('POSITION_CURRENCY')?.length, 2);
  });

  it('puts on a rule row the fixes for the records it fails and changes to the rule itself', () => {
    const row = { ruleCode: 'pos_cost_not_negative', attributeCode: 'COST_BASIS', failingEntities: [{ id: 'p1' }, { id: 'p9' }] };
    assert.deepEqual(forRule(index, row), [fixCost, rule]);
    const split = splitFixes(index, [row]);
    assert.deepEqual(split.quality, [fixCost]);
    assert.deepEqual(split.other, [fixA, fixB]);
  });

  it('says how many wait and how many it flagged', () => {
    assert.equal(markLabel([fixA, fixB]), '2 suggested · 1 needs you');
    assert.equal(markLabel(withChoice([fixA, fixB], fixB, 'APPROVE')), '1 suggested');
    assert.equal(markLabel([{ ...fixA, choice: 'REJECT' }]), '1 decided');
    assert.equal(markLabel([fixA, fixB], FIX_NOUN), '2 value fixes · 1 needs you');
    assert.equal(markLabel([fixA], RULE_NOUN), '1 rule change');
  });

  it('finishes a review only once every change has a choice', () => {
    const items = [fixA, fixB];
    assert.equal(finishedDecision(items, 'rev'), null);
    const chosen = withChoice(withChoice(items, fixA, 'APPROVE'), fixB, 'REJECT');
    assert.deepEqual(reviewProgress(chosen, 'rev'), { total: 2, approved: 1, rejected: 1, open: 0 });
    assert.deepEqual(finishedDecision(chosen, 'rev'), { items: { c1: { decision: 'APPROVE' }, c2: { decision: 'REJECT' } } });
    assert.equal(finishedDecision(chosen, 'other'), null);
  });

  const covered = (over: Partial<CoveredDashboard> = {}): CoveredDashboard => ({
    summary: { entityCount: 2 }, entityTypeScores: [{ domainCode: null, entityCount: 2 }, { domainCode: 'POSITION', entityCount: 2 }],
    quality: [], trajectory: [], overrideMatches: [], ...over,
  });
  const every = { domainCode: '', mine: false };
  const items = [fixA, fixB, rule];

  it('offers nothing before the dashboard is read, or when the query holds no record', () => {
    assert.deepEqual(suggestionsInUniverse(items, universeOf(every, null)), []);
    assert.deepEqual(suggestionsInUniverse(items, universeOf({ domainCode: 'FINANCIAL_PERIOD', mine: true }, covered({ summary: { entityCount: 0 }, entityTypeScores: [] }))), []);
  });

  it('offers a suggestion only where its entity type is in the query', () => {
    assert.deepEqual(suggestionsInUniverse(items, universeOf(every, covered())), items);
    const funds = covered({ entityTypeScores: [{ domainCode: 'FUND', entityCount: 4 }] });
    assert.deepEqual(suggestionsInUniverse(items, universeOf({ domainCode: 'FUND', mine: false }, funds)), []);
  });

  it('under My records offers fixes only for records the query names, from the lists or the stale values', () => {
    const mine = { domainCode: '', mine: true };
    const named = covered({ consensusConflicts: [{ id: 'p2' }] });
    assert.deepEqual(suggestionsInUniverse([fixA, fixB], universeOf(mine, named)), [fixB]);
    assert.deepEqual(suggestionsInUniverse([fixA, fixB], universeOf(mine, named, { attributes: [{ entityId: 'p1' }] })), [fixA, fixB]);
    assert.deepEqual(suggestionsInUniverse([fixA, fixB], universeOf(mine, covered({ entities: [{ id: 'p1' }] }))), [fixA]);
  });

  it('on one record offers only that record\'s fixes, and the rule changes for its type', () => {
    assert.deepEqual(suggestionsInUniverse(items, universeOf({ domainCode: 'POSITION', entityId: 'p2', mine: false }, covered())), [fixB, rule]);
  });

  it('places a rule change with no entity type by the rule it changes', () => {
    const untyped = { ruleCode: 'ANY_RULE', domainCode: null, ruleKind: 'CHANGE_RULE' };
    const checked = covered({ quality: [{ ruleCode: 'any_rule', domainCode: 'FUND', failingEntities: [], acceptedEntities: [], resolvedEntities: [], introducedEntities: [] }] });
    assert.equal(ruleInUniverse(untyped, universeOf(every, covered())), true);
    assert.equal(ruleInUniverse(untyped, universeOf({ domainCode: 'POSITION', mine: false }, covered())), false);
    assert.equal(ruleInUniverse(untyped, universeOf(every, checked)), false);
    assert.equal(ruleInUniverse({ ...untyped, ruleKind: 'NEW_RULE' }, universeOf({ domainCode: 'POSITION', mine: false }, covered())), true);
  });

  it('tells the assistant what waits, and nothing when there is none', () => {
    assert.equal(suggestionsSummary([]), null);
    const summary = suggestionsSummary([fixA, rule]) as Record<string, any>;
    assert.equal(summary.open, 2);
    assert.equal(summary.fixes[0].value, 'USD');
    assert.equal(summary.ruleChanges[0].wouldFail, 1);
  });

  it('gathers the changes one decision made, and leaves single changes alone', () => {
    const g = { groupKey: 'MISSING:POSITION_CURRENCY:POSITION|POSITION_CURRENCY|USD', groupLabel: 'SOFR loans are USD', groupSize: 2 };
    const groups = groupDecisions([{ ...fixA, ...g }, { ...fixB, ...g }, fixCost, { ...rule, groupKey: 'solo' }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].label, 'SOFR loans are USD');
    assert.deepEqual(groups[0].items.map((item) => item.itemId), ['c1', 'c2']);
  });

  it('sorts fixes into kinds of change, largest first, across reviews', () => {
    const fixC = suggestion({ itemId: 'c5', entityId: 'p3', reviewId: 'rev2', runId: 'run2' });
    const low = suggestion({ itemId: 'c6', entityId: 'p4', confidence: 'LOW' });
    const types = suggestionTypes([fixA, fixC, low, fixCost, rule, { ...fixB, needsReview: false, value: 'EUR' }]);
    assert.deepEqual(types.map((type) => type.items.map((item) => item.itemId)), [['c1', 'c5'], ['c3'], ['c2'], ['c6']]);
    assert.equal(types[0].value, 'USD');
    assert.equal(types[0].label, null);
    const grouped = suggestionTypes([{ ...fixA, groupKey: 'g', groupLabel: 'SOFR loans are USD' }, { ...low, groupKey: 'g' }]);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].label, 'SOFR loans are USD');
    assert.equal(grouped[0].why, 'SOFR loans are USD');
    assert.equal(grouped[0].whyFrom, 'REASON');
  });

  it('splits one value by the reviewer\'s reason, and shows the reason once', () => {
    const sofr = { reason: 'SOFR-priced line, so USD' };
    const types = suggestionTypes([
      suggestion({ itemId: 'a', entityId: 'p1', ...sofr, rationale: 'The loan pays S + 4.50%, a SOFR benchmark.' }),
      suggestion({ itemId: 'b', entityId: 'p2', reason: 'SOFR-priced line, so USD.', rationale: 'SOFR-priced line.' }),
      suggestion({ itemId: 'c', entityId: 'p3', reason: 'Issuer reports in US dollars', rationale: 'The issuer files in USD.' }),
    ]);
    assert.deepEqual(types.map((type) => type.items.map((item) => item.itemId)), [['a', 'b'], ['c']]);
    assert.equal(types[0].why, 'SOFR-priced line, so USD');
    assert.equal(types[0].whyFrom, 'REASON');
    assert.equal(types[0].value, 'USD');
  });

  it('puts together rationales from older runs that say the same thing in other words', () => {
    const wordy = [
      'The loan pays S + 4.50%, a SOFR (US dollar) benchmark. In this fund every line with a currency follows its benchmark (C+ is CAD, E+ is EUR, SN+ is GBP), so a SOFR line is USD.',
      'SOFR-priced line; in this fund every line with a currency follows its benchmark, so a SOFR line is USD. Currency does not change over time.',
      'SOFR-priced line; in this fund every line with a currency follows its benchmark, so a SOFR line is USD.',
      'SOFR-priced line; in this fund every line with a currency follows its benchmark, so a SOFR line is USD.',
      'The issuer is incorporated in Delaware and reports its accounts in dollars.',
    ];
    const items = wordy.map((rationale, i) => suggestion({ itemId: `w${i}`, entityId: `p${i}`, rationale }));
    const clusters = byReason(items);
    assert.deepEqual(clusters.map((cluster) => cluster.items.map((item) => item.itemId)), [['w0', 'w1', 'w2', 'w3'], ['w4']]);
    const types = suggestionTypes(items);
    assert.equal(types[0].whyFrom, 'WORDING');
    assert.equal(types[0].why, wordy[2]);
    assert.equal(types[0].wordings, 3);
    // Short rationales match only when they read the same.
    const short = byReason([suggestion({ itemId: 's1', rationale: 'SOFR, so USD' }), suggestion({ itemId: 's2', rationale: 'sofr, so usd.' }), suggestion({ itemId: 's3', rationale: 'Issuer in USD' })]);
    assert.deepEqual(short.map((cluster) => cluster.items.length), [2, 1]);
  });
});
