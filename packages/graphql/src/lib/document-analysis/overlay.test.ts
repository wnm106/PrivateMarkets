import { describe, expect, it } from 'vitest';
import { found, notAddressed, seededFramework, seededPlaybook, strongDeal } from './fixtures';
import { compareVersions, comparisonMatrix, scoreDrift } from './compare';
import { effectiveState, familySteps, type FamilyMember } from './overlay';
import { referenceEbitda, scoreDocument } from './score';
import type { ExtractedField, FieldMap } from './types';

const framework = seededFramework();
const playbook = seededPlaybook();
const card = (fields: FieldMap) => scoreDocument({ framework, playbook, fields, ebitda: referenceEbitda(framework, fields, null) });

const original: FamilyMember = { documentId: 'ca', title: 'Credit Agreement', role: 'ORIGINAL', label: null, seq: 1, effectiveDate: '2025-03-01', fields: strongDeal() };
const amendment1: FamilyMember = {
  documentId: 'a1', title: 'Amendment No. 1', role: 'AMENDMENT', label: 'No. 1', seq: 2, effectiveDate: '2025-09-01',
  fields: [found('spread_bps', 525), found('serta_blocker', 'OPEN_MARKET_EXCEPTION'), notAddressed('jcrew_blocker')],
};
const amendment2: FamilyMember = {
  documentId: 'a2', title: 'Amendment No. 2', role: 'AMENDMENT', label: 'No. 2', seq: 3, effectiveDate: '2026-06-01',
  fields: [found('serta_blocker', 'NONE')],
};
const draft: FamilyMember = { documentId: 'd1', title: 'Draft 3', role: 'DRAFT', label: null, seq: 0, effectiveDate: '2025-02-01', fields: [found('spread_bps', 600)] };

describe('effectiveState', () => {
  const family = [amendment2, draft, original, amendment1];

  it('is the original before any amendment takes effect', () => {
    const state = effectiveState(family, '2025-06-30');
    expect(state.base?.documentId).toBe('ca');
    expect(state.applied).toEqual([]);
    expect(state.pending.map((member) => member.documentId)).toEqual(['a1', 'a2']);
    expect(state.fields.spread_bps.value).toBe(575);
  });

  it('lays each amendment over it in order, changing only what it addresses', () => {
    const state = effectiveState(family, '2026-12-31');
    expect(state.applied.map((member) => member.documentId)).toEqual(['a1', 'a2']);
    expect(state.fields.spread_bps).toMatchObject({ value: 525, documentId: 'a1' });
    expect(state.fields.serta_blocker).toMatchObject({ value: 'NONE', documentId: 'a2' });
    // Not addressed leaves the original's words in force.
    expect(state.fields.jcrew_blocker).toMatchObject({ value: 'HARD', documentId: 'ca' });
  });

  it('starts again from an amendment and restatement', () => {
    const restated: FamilyMember = { documentId: 'ar', title: 'A&R Credit Agreement', role: 'AMENDED_AND_RESTATED', label: null, seq: 4, effectiveDate: '2026-09-01', fields: [found('spread_bps', 500)] };
    const state = effectiveState([...family, restated], '2026-12-31');
    expect(state.base?.documentId).toBe('ar');
    expect(state.fields.serta_blocker).toBeUndefined();
    expect(state.fields.spread_bps.value).toBe(500);
  });

  it('keeps drafts out of the agreement in force', () => {
    expect(effectiveState(family, null).fields.spread_bps.value).toBe(525);
  });

  it('names a member in force that has not been read', () => {
    const unread = { ...amendment1, fields: null };
    expect(effectiveState([original, unread], null).unread.map((member) => member.documentId)).toEqual(['a1']);
  });
});

describe('familySteps and scoreDrift', () => {
  it('scores each state in order and says what moved the score', () => {
    const steps = familySteps([amendment2, draft, original, amendment1]);
    expect(steps.map((step) => [step.member.documentId, step.kind])).toEqual([['d1', 'VERSION'], ['ca', 'STATE'], ['a1', 'STATE'], ['a2', 'STATE']]);
    const drift = scoreDrift(steps.filter((step) => step.kind === 'STATE').map((step) => ({
      key: step.member.documentId, label: step.member.title, date: step.member.effectiveDate, kind: step.kind, scorecard: card(step.fields),
    })));
    expect(drift.map((point) => point.score)).toEqual([100, 96.8, 64]);
    expect(drift[1].moved).toEqual([{ code: 'SERTA', label: 'Serta blocker', from: 'STRONG', to: 'MARKET', delta: -3.2 }]);
    expect(drift[2].capsBinding).toEqual(['Missing Serta blocker']);
    expect(drift[2].scoreDelta).toBe(-32.8);
  });
});

describe('compareVersions', () => {
  const base = Object.fromEntries(strongDeal().map((field) => [field.fieldCode, field]));
  const withChanges = (...changes: ExtractedField[]) => ({ ...base, ...Object.fromEntries(changes.map((field) => [field.fieldCode, field])) });

  it('classes each field and criterion as a match, favorable, minor or material', () => {
    const after = withChanges(found('serta_blocker', 'NONE'), found('spread_bps', 500), found('call_protection_months', 24), found('floor_bps', 75));
    const result = compareVersions({ framework, playbook, before: { fields: base, scorecard: card(base) }, after: { fields: after, scorecard: card(after) } });
    const byCode = Object.fromEntries(result.fields.map((field) => [field.code, field]));
    expect(byCode.serta_blocker.class).toBe('MATERIAL_DRIFT');
    expect(byCode.serta_blocker.why).toMatch(/Serta blocker went from strong \(8\) to weak \(1.2\)/);
    // 575 to 500 bps is 13% lower; the spread is material at 10%.
    expect(byCode.spread_bps.class).toBe('MATERIAL_DRIFT');
    expect(byCode.floor_bps.class).toBe('MINOR_DEVIATION');
    expect(byCode.jcrew_blocker.class).toBe('EXACT_MATCH');
    expect(result.fields[0].class).toBe('MATERIAL_DRIFT');
    expect(result.criteria.find((criterion) => criterion.code === 'SERTA')).toMatchObject({ class: 'MATERIAL_DRIFT', delta: -6.8 });
    expect(result.scoreDelta).toBe(-36);
  });

  it('reads a move the lender\'s way as favorable and a small move against as minor', () => {
    const after = withChanges(found('spread_bps', 600), found('annual_reporting_days', 92));
    const result = compareVersions({ framework, playbook, before: { fields: base, scorecard: card(base) }, after: { fields: after, scorecard: card(after) } });
    const byCode = Object.fromEntries(result.fields.map((field) => [field.code, field]));
    expect(byCode.spread_bps.class).toBe('FAVORABLE');
    // 92 days drops Reporting from strong to market: the rubric decides.
    expect(byCode.annual_reporting_days.class).toBe('MINOR_DEVIATION');
    expect(result.counts.EXACT_MATCH).toBe(framework.definition.fields.length - 2);
  });
});

describe('comparisonMatrix', () => {
  it('lines up criteria and fields across deals, with the spread of each figure', () => {
    const a = Object.fromEntries(strongDeal().map((field) => [field.fieldCode, field]));
    const b = { ...a, spread_bps: found('spread_bps', 625), serta_blocker: found('serta_blocker', 'NONE') };
    const matrix = comparisonMatrix(framework, playbook, [
      { documentId: 'a', title: 'Deal A', basis: 'As signed', scorecard: card(a), fields: a },
      { documentId: 'b', title: 'Deal B', basis: 'As signed', scorecard: card(b), fields: b },
    ]);
    expect(matrix.columns.map((column) => column.score)).toEqual([100, 64]);
    expect(matrix.rows.filter((row) => row.kind === 'criterion')).toHaveLength(framework.definition.criteria.length);
    const serta = matrix.rows.find((row) => row.code === 'SERTA')!;
    expect(serta.materialDrifts).toBe(1);
    expect(serta.houseText).toBe('Each affected lender to subordinate');
    const spread = matrix.rows.find((row) => row.code === 'spread_bps')!;
    expect(spread.spread).toEqual({ min: 575, median: 600, max: 625 });
    expect(spread.cells.map((cell) => cell.text)).toEqual(['575 bps', '625 bps']);
    expect(spread.cells[0].citation?.page).toBe(12);
  });
});
