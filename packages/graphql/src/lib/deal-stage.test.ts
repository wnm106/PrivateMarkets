import { describe, expect, it } from 'vitest';
import { icWarning, stageOptions } from './deal-stage';
import { icStanding } from './ic-memo';

const LIST = new Map([
  ['ORIGINATION', { label: 'Origination', order: 1 }],
  ['DILIGENCE', { label: 'Diligence', order: 2 }],
  ['COMMITTEE', { label: 'IC approved', order: 3 }],
  ['ALLOCATION', { label: 'Allocation', order: 4 }],
  ['CLOSING', { label: 'Closing', order: 5 }],
  ['CLOSED', { label: 'Funded', order: 6 }],
  ['CANCELLED', { label: 'Cancelled', order: 7 }],
]);

const vote = (decision: string) => ({ id: decision, member: 'M', decision, decidedOn: '' });

describe('stageOptions', () => {
  it('orders the list and marks booked stages and those that need the committee', () => {
    const stages = stageOptions(LIST);
    expect(stages.map((stage) => stage.code)).toEqual(['ORIGINATION', 'DILIGENCE', 'COMMITTEE', 'ALLOCATION', 'CLOSING', 'CLOSED', 'CANCELLED']);
    expect(stages.filter((stage) => stage.books).map((stage) => stage.code)).toEqual(['CLOSING', 'CLOSED']);
    expect(stages.filter((stage) => stage.needsIc).map((stage) => stage.code)).toEqual(['COMMITTEE', 'ALLOCATION', 'CLOSING', 'CLOSED']);
  });

  it('needs no committee anywhere when the list has no IC stage', () => {
    const stages = stageOptions(new Map([['OPEN', { label: 'Open', order: 1 }], ['DONE', { label: 'Done', order: 2 }]]));
    expect(stages.some((stage) => stage.needsIc)).toBe(false);
  });
});

describe('icStanding', () => {
  it('is clear when the memo is approved', () => {
    expect(icStanding('APPROVED', []).clear).toBe(true);
  });

  it('is clear when every vote is in with approvals and no declines', () => {
    const standing = icStanding('CIRCULATED', [vote('APPROVED'), vote('APPROVED'), vote('ABSTAINED')]);
    expect(standing).toMatchObject({ clear: true, approved: 2, abstained: 1, pending: 0, declined: 0 });
  });

  it('is not clear with a pending or declined vote, or no votes', () => {
    expect(icStanding('CIRCULATED', [vote('APPROVED'), vote('PENDING')]).clear).toBe(false);
    expect(icStanding('CIRCULATED', [vote('APPROVED'), vote('DECLINED')]).clear).toBe(false);
    const none = icStanding('DRAFT', []);
    expect(none.clear).toBe(false);
    expect(none.summary).toBe('The IC memo is Draft; no committee votes recorded. The committee has not approved the deal.');
  });
});

describe('icWarning', () => {
  const stages = stageOptions(LIST);
  const at = (code: string) => stages.find((stage) => stage.code === code);
  it('warns on a move to IC approved or later without approval', () => {
    const open = icStanding('DRAFT', [vote('PENDING')]);
    expect(icWarning(at('DILIGENCE'), open)).toBe(false);
    expect(icWarning(at('COMMITTEE'), open)).toBe(true);
    expect(icWarning(at('CLOSING'), open)).toBe(true);
    expect(icWarning(at('CANCELLED'), open)).toBe(false);
    expect(icWarning(at('CLOSING'), icStanding('APPROVED', []))).toBe(false);
  });
});
