import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { capacityTabData, capacityWords, fundCapacityHow, summarize, type CapacityFund, type CapacityReport } from './api-tester';

const fund = (over: Partial<CapacityFund>): CapacityFund => ({
  fundId: 'f', fundCode: 'F', fundName: 'Fund', parentFundId: null, scored: true, ruleCodes: ['A', 'B'],
  capacityPar: 5_000_000, bindingRuleCode: 'A', bindingGroup: null, elapsedMs: 900, lines: [], errors: [], ...over,
});

const report = (funds: CapacityFund[]): CapacityReport => ({
  query: 'acme', security: { id: 's', entityCode: 'ACME', entityName: 'Acme TLB', domainCode: 'SECURITY' }, otherMatches: [],
  asOfDate: '2026-11-26', knowledgeDate: '2026-11-26T23:59:59.999Z', limitKind: 'HARD', method: 'BATCHED', elapsedMs: 3000, funds, errors: [],
});

describe('capacityWords', () => {
  it('names each state', () => {
    assert.equal(capacityWords(fund({})), '$5.00M');
    assert.equal(capacityWords(fund({ capacityPar: null })), 'Uncapped');
    assert.equal(capacityWords(fund({ capacityPar: 0 })), 'Blocked');
    assert.equal(capacityWords(fund({ scored: false })), 'No rules scored');
    assert.equal(capacityWords(fund({ errors: [{ message: 'x' }] })), 'Failed');
  });
});

describe('summarize', () => {
  it('counts funds by outcome', () => {
    const out = summarize(report([fund({}), fund({ capacityPar: 0 }), fund({ scored: false, ruleCodes: [] }), fund({ errors: [{ message: 'x' }] })]));
    assert.deepEqual(out, { fundCount: 4, scoredCount: 3, cappedCount: 1, blockedCount: 1, failedCount: 1, ruleLineCount: 0 });
  });
});

describe('fundCapacityHow', () => {
  it('lists the tightest rules first and names the binding one', () => {
    const lines = [
      { ruleCode: 'B', ruleName: 'Sector', groupByValue: 'Tech', limitDirection: 'MAX', impact: 'worsens', baselineValue: 10, limitValue: 15, nativeHeadroom: 5, capacityPar: 9_000_000, binding: false },
      { ruleCode: 'A', ruleName: 'Issuer', groupByValue: null, limitDirection: 'MAX', impact: 'worsens', baselineValue: 2, limitValue: 5, nativeHeadroom: 3, capacityPar: 5_000_000, binding: true },
    ];
    const how = fundCapacityHow(fund({ lines }), report([]));
    assert.deepEqual(how.rows?.map((row) => row.label), ['Issuer', 'Sector, Tech']);
    assert.ok(how.formula.includes('set by Issuer'));
  });
});

describe('capacityTabData', () => {
  it('publishes null until a response arrives', () => {
    const request = { security: 'acme', asOfDate: '2026-11-26', knowledgeDate: '2026-11-26', limitKind: 'HARD' };
    assert.deepEqual(capacityTabData(request, null), { request, response: null });
  });

  it('leaves out funds no rule is scored for, and counts them', () => {
    const data = capacityTabData({ security: 'acme', asOfDate: '', knowledgeDate: '', limitKind: 'HARD' }, report([fund({}), fund({ scored: false })]));
    assert.equal('funds' in data ? data.funds?.length : -1, 1);
    assert.equal('unscoredFunds' in data && data.unscoredFunds, 1);
  });
});
