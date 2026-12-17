import { describe, expect, it } from 'vitest';
import { campaignsStory, type CampaignsRead } from './investor-campaigns';
import type { CrmInteraction } from './crm-store';

const stage = (code: string, order: number, metadata: Record<string, unknown>) => ({ code, label: code[0] + code.slice(1).toLowerCase().replace('_', ' '), order, metadata });
const stages = [
  stage('PROSPECT', 1, { probability: 0 }), stage('MEETING', 3, { probability: 0.15 }),
  stage('SOFT_CIRCLE', 5, { probability: 0.6, holds_amount: true }), stage('COMMITTED', 6, { probability: 0.9, holds_amount: true, committed: true }),
];
const touch = (id: string, at: string, parties: Array<{ entityId: string | null; role?: string; internal?: boolean; name?: string }>, kind = 'MEETING'): CrmInteraction => ({
  id, kind, subject: `Subject ${id}`, occurredAt: at, endsAt: null, direction: null, source: 'MANUAL', location: null, private: false, dueOn: null, doneAt: null,
  createdBy: null, createdAt: at, hasBody: false, snippet: '', attachments: 0, documentId: null,
  parties: parties.map((party) => ({ entityId: party.entityId, address: null, name: party.name || null, role: party.role || 'ATTENDEE', internal: party.internal || false })),
});

const read = (): CampaignsRead => ({
  asOf: '2026-12-15', knowledge: '2026-12-15T23:59:59Z', investorId: 'inv', investorName: 'Northgate',
  companies: [{ id: 'co', name: 'Northgate' }], people: [{ id: 'p1', name: 'Jo Smith', companyId: 'co' }],
  campaigns: [
    { id: 'r1', code: 'FR-1', name: 'Fund III', values: { RAISE_TARGET: '1000', RAISE_FIRST_CLOSE: '2027-03-31', RAISE_STATUS: 'OPEN' }, fundId: null, fundName: null },
    { id: 'r2', code: 'FR-2', name: 'Fund II top-up', values: { RAISE_TARGET: '200', RAISE_STATUS: 'CLOSED' }, fundId: 'f2', fundName: 'Fund II' },
  ],
  places: [
    { id: 'pl1', code: 'RI-1', name: 'Northgate in Fund III', values: { RAISE_INV_STAGE: 'SOFT_CIRCLE', RAISE_INV_ASK: '100', RAISE_INV_AMOUNT: '80' }, raiseId: 'r1', companyId: 'co', companyName: 'Northgate' },
    { id: 'pl2', code: 'RI-2', name: 'Other in Fund III', values: { RAISE_INV_STAGE: 'COMMITTED', RAISE_INV_ASK: '50', RAISE_INV_AMOUNT: '50' }, raiseId: 'r1', companyId: 'other', companyName: 'Other' },
    { id: 'pl3', code: 'RI-3', name: 'Northgate in Fund II top-up', values: { RAISE_INV_STAGE: 'COMMITTED', RAISE_INV_ASK: '20', RAISE_INV_AMOUNT: '20' }, raiseId: 'r2', companyId: 'co', companyName: 'Northgate' },
  ],
  interactions: [
    touch('t1', '2026-11-01T15:00:00Z', [{ entityId: 'p1', name: 'Jo Smith' }, { entityId: null, internal: true, name: 'Bill' }, { entityId: 'r1', role: 'TAGGED' }]),
    // Tagged to the raise but with another investor: not on Northgate's timeline.
    touch('t2', '2026-11-02T15:00:00Z', [{ entityId: 'other' }, { entityId: 'r1', role: 'TAGGED' }]),
    // With Northgate but untagged.
    touch('t3', '2026-11-03T15:00:00Z', [{ entityId: 'co' }], 'CALL'),
  ],
  changes: [
    { entityId: 'pl1', code: 'RAISE_INV_STAGE', value: 'PROSPECT', validFrom: '2026-09-01', recordedAt: '2026-09-01T00:00:00Z', by: 'Bill', reason: null },
    { entityId: 'pl1', code: 'RAISE_INV_ASK', value: '100', validFrom: '2026-09-01', recordedAt: '2026-09-01T00:00:00Z', by: 'Bill', reason: null },
    { entityId: 'pl1', code: 'RAISE_INV_AMOUNT', value: '0', validFrom: '2026-09-01', recordedAt: '2026-09-01T00:00:00Z', by: 'Bill', reason: null },
    { entityId: 'pl1', code: 'RAISE_INV_STAGE', value: 'SOFT_CIRCLE', validFrom: '2026-11-20', recordedAt: '2026-11-20T00:00:00Z', by: 'Bill', reason: 'After the IC meeting' },
    { entityId: 'pl1', code: 'RAISE_INV_AMOUNT', value: '80', validFrom: '2026-11-20', recordedAt: '2026-11-20T00:00:00Z', by: 'Bill', reason: null },
    // After the As Of date: not shown.
    { entityId: 'pl1', code: 'RAISE_INV_STAGE', value: 'COMMITTED', validFrom: '2027-01-10', recordedAt: '2026-12-01T00:00:00Z', by: 'Bill', reason: null },
  ],
  stages, statuses: [{ code: 'OPEN', label: 'Open', order: 1, metadata: {} }, { code: 'CLOSED', label: 'Closed', order: 3, metadata: { done: true } }],
});

describe('campaignsStory', () => {
  it('lists the investor\'s campaigns, open first, with its stage, target and amount', () => {
    const story = campaignsStory(read());
    expect(story.campaigns.map((row) => row.name)).toEqual(['Fund III', 'Fund II top-up']);
    const [open] = story.campaigns;
    expect(open).toMatchObject({ target: 100, amount: 80, done: false, daysToFirstClose: 106 });
    expect(open.stage?.code).toBe('SOFT_CIRCLE');
    expect(open.weighted).toBeCloseTo(48);
    expect(open.campaign).toMatchObject({ investors: 2, targeted: 150, indicated: 130, committed: 50 });
    expect(story.totals).toMatchObject({ campaigns: 2, open: 1, target: 100, amount: 80 });
  });

  it('builds the timeline from tagged activity with the investor and the recorded changes, newest first', () => {
    const open = campaignsStory(read()).campaigns[0];
    expect(open.timeline.map((event) => [event.kind, event.title])).toEqual([
      ['STAGE', 'Stage Prospect to Soft circle'],
      ['AMOUNT', 'Indicated or committed $80'],
      ['MEETING', 'Subject t1'],
      ['JOINED', 'Added to Fund III'],
      ['STAGE', 'Stage set to Prospect'],
      ['TARGET', 'Target set at $100'],
    ]);
    const meeting = open.timeline.find((event) => event.interactionId === 't1')!;
    expect(meeting.with).toEqual(['Jo Smith']);
    expect(meeting.ours).toEqual(['Bill']);
    expect(open.touches).toBe(1);
  });

  it('counts touches with the investor tagged to none of its campaigns', () => {
    expect(campaignsStory(read()).untagged.count).toBe(1);
  });
});
