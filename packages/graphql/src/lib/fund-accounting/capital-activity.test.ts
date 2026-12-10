import { describe, expect, it } from 'vitest';
import { capitalActivityEvents, parseCapitalActivityCsv } from './capital-activity';

const csv = [
  'Effective Date,Investor,Transaction Type,Amount,Description',
  '01/15/2026,Pension One,Commitment,"6,000,000.00",First close',
  '01/15/2026,LP2,Commitment,"4,000,000.00",First close',
  '02/01/2026,Pension One,Capital Call,"600,000.00",Investment',
  '02/01/2026,LP2,Capital Call,"400,000.00",Investment',
  '02/10/2026,Pension One,Contribution,"60,000.00",Expenses',
  '05/20/2026,Pension One,Distribution,"(30,000.00)",Income',
  '05/20/2026,LP2,Distribution,"(20,000.00)",Income',
  'Total,,,"11,050,000.00",',
].join('\n');
const story = { interests: [{ code: 'LP1', owner: 'Pension One' }, { code: 'LP2', owner: 'Offshore Feeder' }, { code: 'LP3', owner: 'Twin' }, { code: 'LP4', owner: 'Twin' }] } as never;

describe('capital activity file', () => {
  it('reads each row with what its type means', () => {
    const parsed = parseCapitalActivityCsv(csv);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows).toHaveLength(7);
    expect(parsed.rows[0]).toMatchObject({ date: '2026-01-15', owner: 'Pension One', kinds: ['COMMITMENT'], amount: 6_000_000 });
    expect(parsed.rows[4].kinds).toEqual(['CALL', 'RECEIPT']);
    expect(parsed.rows[5]).toMatchObject({ kinds: ['DISTRIBUTION', 'PAYMENT'], amount: 30_000 });
  });
  it('says what it cannot read', () => {
    expect(parseCapitalActivityCsv('Date,Amount\n2026-01-01,5').problems).toHaveLength(2);
    expect(parseCapitalActivityCsv('Date,Investor,Type,Amount\n2026-01-01,A,Rebate,5\nsoon,A,Call,5').problems).toEqual([expect.stringMatching(/"Rebate" is not one this reads/), expect.stringMatching(/"soon" is not a date/)]);
  });
  it('groups rows into one event a kind a day, oldest first, matched by code or name', () => {
    const worked = capitalActivityEvents(parseCapitalActivityCsv(csv).rows, story, 'activity.csv');
    expect(worked.problems).toEqual([]);
    expect(worked.events.map((event) => [event.key, event.amount, event.lines.length])).toEqual([
      ['file:commitment:2026-01-15', 10_000_000, 2], ['file:call:2026-02-01', 1_000_000, 2], ['file:call:2026-02-10', 60_000, 1], ['file:receipt:2026-02-10', 60_000, 1], ['file:distribution:2026-05-20', 50_000, 2], ['file:payment:2026-05-20', 50_000, 2],
    ]);
    expect(worked.events[1].lines).toEqual([{ interest: 'LP1', owner: 'Pension One', amount: 600_000 }, { interest: 'LP2', owner: 'Offshore Feeder', amount: 400_000 }]);
    expect(worked.events[1].detail).toMatchObject({ purpose: 'Investment', file: 'activity.csv' });
  });
  it('names an owner it cannot place and one that is ambiguous', () => {
    const rows = parseCapitalActivityCsv('Date,Investor,Type,Amount\n2026-01-01,Nobody LP,Call,5\n2026-01-01,Twin,Call,5\n2026-01-01,lp1,Call,7').rows;
    const worked = capitalActivityEvents(rows, story, 'f.csv');
    expect(worked.problems).toEqual([expect.stringMatching(/No owner of the fund is called "Nobody LP"/), expect.stringMatching(/More than one interest belongs to "Twin"/)]);
    expect(worked.events).toHaveLength(1);
    expect(worked.events[0].lines).toEqual([{ interest: 'LP1', owner: 'Pension One', amount: 7 }]);
  });
});
