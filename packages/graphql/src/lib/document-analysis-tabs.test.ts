import { describe, expect, it } from 'vitest';
import { ANALYSIS_TAB_INFO, analysisTabs, compareStory, unloadedAnalysisTabs } from './document-analysis-tabs';
import { comparisonMatrix, referenceEbitda, scoreDocument } from './document-analysis';
import { dealWith, fieldMap, found, seededFramework, seededPlaybook, strongDeal } from './document-analysis/fixtures';
import type { DocumentAnalysisView } from './document-analysis-store';

const framework = seededFramework();
const playbook = seededPlaybook();

function view(fields = dealWith(found('serta_blocker', 'NONE'))): DocumentAnalysisView {
  const ebitda = referenceEbitda(framework, fields, null);
  return {
    document: { id: 'doc-1', title: 'Acme Credit Agreement', typeId: 'type-ca', typeName: 'Credit agreement', status: 'READY', clientId: 'c' },
    framework, playbook, problems: [],
    reading: { id: 'x1', status: 'READY', model: 'claude-opus-5-5', recordedAt: '2026-12-01T00:00:00Z', frameworkId: framework.id, frameworkVersion: 1, mode: 'FULL', message: null },
    latest: { id: 'x1', status: 'READY', message: null, requestedAt: '2026-12-01T00:00:00Z' },
    member: null, own: Object.values(fields), basis: { kind: 'DOCUMENT', label: 'This document as read', builtFrom: [] },
    fields, ebitda, scorecard: scoreDocument({ framework, playbook, fields, ebitda }), family: null, runs: [],
  };
}

describe('analysisTabs', () => {
  it('publishes every tab, with no data before the analysis loads', () => {
    const tabs = unloadedAnalysisTabs();
    expect(Object.keys(tabs)).toEqual(['scorecard', 'terms', 'versions', 'negotiation']);
    // Negotiation has its own load: no data until it is opened, even once the analysis has loaded.
    expect(analysisTabs(view()).negotiation.data).toBeNull();
    expect(Object.values(tabs).every((tab) => tab.data === null && tab.purpose && tab.howToRead)).toBe(true);
    expect(analysisTabs(null).scorecard.label).toBe(ANALYSIS_TAB_INFO.scorecard.label);
  });

  it('tells the scorecard\'s story: score after caps, drift against the house, leakage', () => {
    const data = analysisTabs(view()).scorecard.data as Record<string, any>;
    expect(data.score).toBe(64);
    expect(data.rawScore).toBe(93.2);
    expect(data.capsApplied).toEqual([{ cap: 'Missing Serta blocker', ceiling: 64, binding: true }]);
    expect(data.materialDrifts).toEqual(['Serta blocker: Majority can prime (1.2 of 8; house 8)']);
    expect(data.leakage).toMatchObject({ multiple: 0.5, band: 'Tight: low leakage risk' });
    expect(data.criteria).toHaveLength(19);
  });

  it('gives each term in words with the words it was read from', () => {
    const data = analysisTabs(view()).terms.data as Record<string, any>;
    const lme = data.domains.find((domain: any) => domain.domain === 'LME and structural protections');
    const serta = lme.fields.find((field: any) => field.field === 'Serta blocker');
    expect(serta).toMatchObject({ value: 'Majority lenders can prime', status: 'FOUND', page: 12, verified: true });
  });

  it('says when a document is not in a family', () => {
    const data = analysisTabs(view()).versions.data as Record<string, any>;
    expect(data.family.note).toMatch(/not in a family/);
  });

  it('says why there is no score yet', () => {
    const empty = { ...view(), scorecard: null, reading: null, fields: {} };
    expect((analysisTabs(empty).scorecard.data as Record<string, any>).note).toMatch(/not been analyzed/);
  });
});

describe('compareStory', () => {
  it('puts the rows that differ first', () => {
    const a = fieldMap(strongDeal());
    const b = dealWith(found('serta_blocker', 'NONE'));
    const card = (fields: typeof a) => scoreDocument({ framework, playbook, fields, ebitda: referenceEbitda(framework, fields, null) });
    const matrix = comparisonMatrix(framework, playbook, [
      { documentId: 'a', title: 'Deal A', basis: 'As read', scorecard: card(a), fields: a },
      { documentId: 'b', title: 'Deal B', basis: 'As read', scorecard: card(b), fields: b },
    ]);
    const story = compareStory({ matrix, problems: [], leftOut: [] }) as Record<string, any>;
    expect(story.deals.map((deal: any) => deal.score)).toEqual([100, 64]);
    expect(story.rowsThatDiffer).toBe(2);
    expect(story.rows[0].values).toEqual({ 'Deal A': 'Each affected lender to subordinate (8 of 8)', 'Deal B': 'Majority can prime (1.2 of 8)' });
    expect(compareStory(null)).toEqual({ note: 'No documents chosen yet.' });
  });
});
