import { describe, expect, it } from 'vitest';
import { applyRaiseChange, changedValues, stagesFromList } from './crm-raise';

// The stages as the migration seeds CRM_RAISE_STAGE.
const stages = stagesFromList([
  { code: 'PROSPECT', order: 1, metadata: { probability: 0 } },
  { code: 'CONTACTED', order: 2, metadata: { probability: 0.05 } },
  { code: 'MEETING', order: 3, metadata: { probability: 0.15 } },
  { code: 'DDQ', order: 4, metadata: { probability: 0.3 } },
  { code: 'SOFT_CIRCLE', order: 5, metadata: { probability: 0.6, holds_amount: true } },
  { code: 'COMMITTED', order: 6, metadata: { probability: 0.9, holds_amount: true, committed: true } },
  { code: 'CLOSED', order: 7, metadata: { probability: 1, holds_amount: true, committed: true } },
]);

describe('raise stage and amount rules', () => {
  it('moving to soft circle, committed or closed takes the ask when the amount is zero', () => {
    expect(applyRaiseChange(stages, { stage: 'DDQ', ask: 30, amount: 0 }, { stage: 'SOFT_CIRCLE' })).toEqual({ stage: 'SOFT_CIRCLE', ask: 30, amount: 30 });
    expect(applyRaiseChange(stages, { stage: 'MEETING', ask: 10, amount: 0 }, { stage: 'COMMITTED' })).toEqual({ stage: 'COMMITTED', ask: 10, amount: 10 });
  });

  it('keeps an amount already there when moving between stages that hold one', () => {
    // Scenario 6: Ironbridge soft circle 40 moves to committed; indicated is unchanged.
    expect(applyRaiseChange(stages, { stage: 'SOFT_CIRCLE', ask: 40, amount: 40 }, { stage: 'COMMITTED' })).toEqual({ stage: 'COMMITTED', ask: 40, amount: 40 });
    expect(applyRaiseChange(stages, { stage: 'SOFT_CIRCLE', ask: 40, amount: 25 }, { stage: 'CLOSED' }).amount).toBe(25);
  });

  it('moving back before soft circle sets the amount to zero', () => {
    // Scenario 6: Ironbridge back to contacted; its amount is 0.
    expect(applyRaiseChange(stages, { stage: 'COMMITTED', ask: 40, amount: 40 }, { stage: 'CONTACTED' })).toEqual({ stage: 'CONTACTED', ask: 40, amount: 0 });
  });

  it('an amount entered before soft circle moves the investor to soft circle', () => {
    expect(applyRaiseChange(stages, { stage: 'MEETING', ask: 10, amount: 0 }, { amount: 8 })).toEqual({ stage: 'SOFT_CIRCLE', ask: 10, amount: 8 });
  });

  it('an amount and an early stage together keep the stage and zero the amount', () => {
    expect(applyRaiseChange(stages, { stage: 'SOFT_CIRCLE', ask: 10, amount: 10 }, { stage: 'MEETING', amount: 8 })).toEqual({ stage: 'MEETING', ask: 10, amount: 0 });
  });

  it('a new ask leaves the stage and amount alone', () => {
    expect(applyRaiseChange(stages, { stage: 'DDQ', ask: 30, amount: 0 }, { ask: 35 })).toEqual({ stage: 'DDQ', ask: 35, amount: 0 });
  });

  it('refuses a stage the list does not have', () => {
    expect(() => applyRaiseChange(stages, { stage: 'DDQ', ask: 30, amount: 0 }, { stage: 'WON' })).toThrow(/No such raise stage/);
  });

  it('writes only what changed', () => {
    const before = { stage: 'DDQ', ask: 30, amount: 0 };
    expect(changedValues(before, applyRaiseChange(stages, before, { stage: 'SOFT_CIRCLE' }))).toEqual([
      { code: 'RAISE_INV_STAGE', value: 'SOFT_CIRCLE' },
      { code: 'RAISE_INV_AMOUNT', value: '30' },
    ]);
    expect(changedValues(before, applyRaiseChange(stages, before, { ask: 30 }))).toEqual([]);
  });
});
