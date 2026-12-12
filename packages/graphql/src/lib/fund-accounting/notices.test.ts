import { describe, expect, it } from 'vitest';
import { capitalStory, type CapitalEventRead, type CapitalRead } from './capital';
import { capitalNoticeCsv, capitalNoticeHtml, noticeRows } from './notices';

const event = (key: string, kind: CapitalEventRead['kind'], date: string, lines: Array<[string, number]>, detail: CapitalEventRead['detail'] = {}): CapitalEventRead => ({
  key, version: 1, kind, date, amount: lines.reduce((sum, [, amount]) => sum + amount, 0), lines: lines.map(([interest, amount]) => ({ interest, amount })), detail, posts: true, status: 'ACTIVE', recordedAt: `${date}T10:00:00Z`,
});
const read: CapitalRead = {
  from: '2026-06-01', to: '2026-06-30', canManage: true, keptBy: 'OURS',
  classes: [{ code: 'A', name: 'Class A', measure: 'CAPITAL', feeRate: null, feeBase: 'COMMITMENT', carry: 'PAYS', investments: null, status: 'ACTIVE' }],
  interests: ['LP1', 'LP2'].map((code) => ({ code, ownerId: null, ownerName: code === 'LP1' ? 'Pension <One>' : 'Feeder', ownerKind: 'INVESTOR', classCode: 'A', feeOverride: false, feeRate: null, excused: [], admittedOn: null, note: null, status: 'ACTIVE' })),
  events: [
    event('c1', 'COMMITMENT', '2026-01-15', [['LP1', 600], ['LP2', 400]]),
    event('k1', 'CALL', '2026-02-01', [['LP1', 60], ['LP2', 40]], { purpose: 'Investment', dueDate: '2026-02-15' }),
    event('d1', 'DISTRIBUTION', '2026-05-20', [['LP1', 30], ['LP2', 20]], { recallable: true }),
    event('k2', 'CALL', '2026-06-10', [['LP1', 120]], { purpose: 'Expenses' }),
    { ...event('k3', 'CALL', '2026-06-12', [['LP1', 1]]), status: 'CANCELLED' },
  ],
  ledger: [], figures: null,
};

describe('capital notices', () => {
  const story = capitalStory(read)!;
  const of = (key: string) => story.events.find((row) => row.key === key)!;
  it('gives each owner its amount and its unfunded commitment before and after', () => {
    expect(of('k1').notice).toEqual([
      { interest: 'LP1', owner: 'Pension <One>', amount: 60, commitment: 600, unfundedBefore: 600, unfundedAfter: 540, calledToDate: 60, distributedToDate: 0 },
      { interest: 'LP2', owner: 'Feeder', amount: 40, commitment: 400, unfundedBefore: 400, unfundedAfter: 360, calledToDate: 40, distributedToDate: 0 },
    ]);
    expect(of('d1').notice![0]).toMatchObject({ unfundedBefore: 540, unfundedAfter: 570, distributedToDate: 30 });
    expect(of('k2').notice![0]).toMatchObject({ unfundedBefore: 570, unfundedAfter: 450, calledToDate: 180 });
  });
  it('has no notice for a commitment or a cancelled event', () => {
    expect(of('c1').notice).toBeNull();
    expect(of('k3').notice).toBeNull();
    expect(capitalNoticeHtml(of('c1'), 'Fund I')).toBe('');
  });
  it('prints a page per owner and escapes names', () => {
    const html = capitalNoticeHtml(of('k1'), 'Fund I');
    expect(html.match(/<section>/g)).toHaveLength(2);
    expect(html).toContain('Pension &lt;One&gt;');
    expect(html).toContain('Capital call notice');
    expect(noticeRows(of('k1'), of('k1').notice![0])).toContainEqual(['Your share of the total', '60%']);
    expect(noticeRows(of('k1'), of('k1').notice![0])).toContainEqual(['Payment due', '2026-02-15']);
  });
  it('writes the notices as CSV', () => {
    const csv = capitalNoticeCsv(of('d1'), 'Fund I').split('\n');
    expect(csv).toHaveLength(3);
    expect(csv[1]).toContain('"Distribution"');
    expect(csv[1]).toContain('30.00');
  });
});
