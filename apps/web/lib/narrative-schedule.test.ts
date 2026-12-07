import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { choiceOf, cronFor, describeSchedule, scheduledAsOf } from './narrative-schedule';

describe('scheduledAsOf', () => {
  const now = new Date('2026-12-04T12:00:00Z');

  it('writes a quarterly review for the last quarter that has ended', () => {
    assert.equal(scheduledAsOf('quarter_end', now), '2026-09-30');
    assert.equal(scheduledAsOf('quarter_end', new Date('2026-10-01T00:30:00Z')), '2026-09-30');
    assert.equal(scheduledAsOf('quarter_end', new Date('2026-02-15T00:00:00Z')), '2025-12-31');
  });

  it('writes a monthly report for the last month that has ended', () => {
    assert.equal(scheduledAsOf('month_end', now), '2026-11-30');
    assert.equal(scheduledAsOf('month_end', new Date('2026-03-10T00:00:00Z')), '2026-02-28');
  });

  it('uses the day it runs, or a date given outright', () => {
    assert.equal(scheduledAsOf('today', now), '2026-12-04');
    assert.equal(scheduledAsOf(undefined, now), '2026-12-04');
    assert.equal(scheduledAsOf('2026-06-30', now), '2026-06-30');
  });
});

describe('schedule choices', () => {
  it('round-trips every choice through its cron', () => {
    const choices = [
      { frequency: 'daily', hour: 7 },
      { frequency: 'weekdays', hour: 6 },
      { frequency: 'weekly', hour: 8, weekday: 1 },
      { frequency: 'monthly', hour: 7, day: 3 },
      { frequency: 'quarterly', hour: 7, day: 15 },
    ] as const;
    for (const choice of choices) assert.deepEqual(choiceOf(cronFor(choice)), choice);
    assert.equal(cronFor({ frequency: 'quarterly', hour: 7, day: 15 }), '0 7 15 1,4,7,10 *');
  });

  it('keeps a day of the month every month has', () => {
    assert.equal(cronFor({ frequency: 'monthly', hour: 7, day: 31 }), '0 7 28 * *');
  });

  it('describes a schedule in words, and a cron made elsewhere as it is', () => {
    assert.equal(describeSchedule('0 7 15 1,4,7,10 *', 'America/New_York', 'quarter_end'), 'Every quarter (Jan, Apr, Jul, Oct) on the 15th at 07:00 America/New_York, as of the last quarter end');
    assert.equal(describeSchedule('0 7 * * 1-5', 'UTC', 'today'), 'Every weekday at 07:00 UTC, as of the day it runs');
    assert.equal(choiceOf('*/15 * * * *'), null);
    assert.match(describeSchedule('*/15 * * * *', 'UTC', 'today'), /cron \*\/15/);
  });
});
