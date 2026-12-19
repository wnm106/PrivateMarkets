import { describe, expect, it } from 'vitest';
import { checkDraft, draftPrompt, type DraftRequest } from './draft';
import { dealWith, found, seededFramework, seededPlaybook } from './fixtures';
import { improvementPlan } from './improve';
import { referenceEbitda } from './score';
import type { ExtractionRequest, RawAnswer } from './extract';

const framework = seededFramework();
const playbook = seededPlaybook();
const fields = dealWith(found('serta_blocker', 'NONE', 'the Required Lenders may consent to subordinate the Liens'));
const ebitda = referenceEbitda(framework, fields, null);
const recommendation = improvementPlan({ framework, playbook, fields, ebitda }).recommendations[0];

const request: DraftRequest = {
  criterion: { code: 'SERTA', label: 'Serta blocker', pillar: 'LME' },
  targetTier: 'STRONG',
  targetLabel: 'Each affected lender to subordinate',
  tiers: [{ tier: 'STRONG', label: 'Each affected lender to subordinate' }, { tier: 'MARKET', label: 'Open market loophole' }, { tier: 'WEAK', label: 'Majority can prime' }],
  changes: recommendation.changes,
  currentClauses: [{ quote: 'the Required Lenders may consent to subordinate the Liens', context: 'Section 9.02(b) ... the Required Lenders may consent to subordinate the Liens ...', page: 88, section: 'Section 9.02' }],
  definitions: ['required lenders'],
  precedents: [{ id: 'lib-1', kind: 'LIBRARY', title: 'Lien subordination needs each affected lender', source: 'Acme Corp. Credit Agreement (2024)', sourceUrl: 'https://www.sec.gov/x', tier: 'STRONG', text: 'without the consent of each Lender directly and adversely affected thereby, subordinate the Liens' }],
  fields,
  ebitda,
  scoreBefore: 64,
};

describe('draftPrompt', () => {
  it('gives the model the change, the agreement\'s words and the precedents, each marked for what it is', () => {
    const { system, prompt } = draftPrompt(request, 'Acme Credit Agreement');
    expect(system).toMatch(/never quote the precedents as if they were this agreement/);
    expect(prompt).toMatch(/- Serta blocker: from Majority lenders can prime to Each affected lender must consent, no exception/);
    expect(prompt).toMatch(/\[C1\] Section 9.02 \(page 88\)/);
    expect(prompt).toMatch(/\[R1\] Lien subordination needs each affected lender\. Acme Corp\. Credit Agreement \(2024\) \(strong\)/);
  });
});

describe('checkDraft', () => {
  const reader = (status: string, text: string | null) => async (extraction: ExtractionRequest): Promise<{ answer: RawAnswer; model: string }> => {
    expect(extraction.fieldCodes).toEqual(['serta_blocker']);
    expect(extraction.prompt).toMatch(/\[P1\] Drafted language/);
    return { answer: { fields: [{ code: 'serta_blocker', status, text, quotes: [{ ref: 'P1', quote: 'each Lender directly and adversely affected' }] }] }, model: 'test' };
  };
  const proposedText = 'No amendment shall subordinate the Liens securing the Obligations without the consent of each Lender directly and adversely affected thereby.';

  it('reads the drafted words back and scores them on the whole agreement', async () => {
    const check = await checkDraft({ framework, playbook, request, proposedText, documentTitle: 'Acme', typeName: 'Credit agreement', extractor: reader('FOUND', 'ALL_LENDERS_FULL') });
    expect(check).toMatchObject({ tierReached: 'STRONG', reaches: true, scoreBefore: 64, scoreAfter: 100, riskAfter: 0 });
  });

  it('says when the draft falls short', async () => {
    const check = await checkDraft({ framework, playbook, request, proposedText, documentTitle: 'Acme', typeName: 'Credit agreement', extractor: reader('FOUND', 'OPEN_MARKET_EXCEPTION') });
    expect(check).toMatchObject({ tierReached: 'MARKET', reaches: false });
  });

  it('keeps the agreement as it is when the draft does not address the field', async () => {
    const check = await checkDraft({ framework, playbook, request, proposedText, documentTitle: 'Acme', typeName: 'Credit agreement', extractor: reader('NOT_ADDRESSED', null) });
    expect(check).toMatchObject({ tierReached: 'WEAK', reaches: false, scoreAfter: 64 });
  });
});
