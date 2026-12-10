import { describe, expect, it } from 'vitest';
import { closeFigures, closeStanding, lastEndedMonth, monthLabel, periodCloseStory, type AccountingPeriod, type AccountingPeriods } from './period-close';

const step = (action: 'SUBMITTED' | 'RETURNED' | 'CLOSED' | 'REOPENED', by: string, at: string, note: string | null = null) => ({ action, by, byName: by.toUpperCase(), at, note });
const month = (periodEnd: string, status: AccountingPeriod['status'], history: AccountingPeriod['history'] = [], extra: Partial<AccountingPeriod> = {}): AccountingPeriod => ({ periodEnd, status, locked: status === 'CLOSED', history, certification: null, ...extra });
const cert = (version = 1) => ({ id: 'c', version, knowledgeAt: '2026-11-03T10:00:00Z', certifiedAt: '2026-11-03T10:00:00Z', certifiedByName: 'BEA', figures: { netAssets: { label: 'Net assets, investment book', value: 980 } } });
const periods = (rows: AccountingPeriod[], extra: Partial<AccountingPeriods> = {}): AccountingPeriods => ({ startsOn: '2026-09-01', approvalRequired: false, canManage: true, me: 'ann', lockRefusal: null, periodsLeftOut: 0, periods: rows, ...extra });

describe('periodCloseStory', () => {
  it('is null with no months to read', () => {
    expect(periodCloseStory(null)).toBeNull();
  });

  it('names months and lists them newest first', () => {
    expect(monthLabel('2026-11-30')).toBe('November 2026');
    const story = periodCloseStory(periods([month('2026-11-30', 'OPEN'), month('2026-10-31', 'OPEN'), month('2026-09-30', 'OPEN')]))!;
    expect(story.rows.map((row) => row.month)).toEqual(['November 2026', 'October 2026', 'September 2026']);
    expect(story.next?.month).toBe('September 2026');
    expect(story.closedThrough).toBeNull();
  });

  it('closes months in order: only the earliest open month can move', () => {
    const story = periodCloseStory(periods([month('2026-11-30', 'OPEN'), month('2026-10-31', 'OPEN'), month('2026-09-30', 'OPEN')]))!;
    const [nov, oct, sep] = story.rows;
    expect(sep.actions).toEqual(['SUBMIT', 'CLOSE']);
    expect(oct.actions).toEqual([]);
    expect(oct.waitingOn).toBe('Close September 2026 first: months close in order.');
    expect(nov.waitingOn).toBe('Close October 2026 first: months close in order.');
  });

  it('with maker-checker on, a month is submitted and the submitter cannot close it', () => {
    const open = periodCloseStory(periods([month('2026-09-30', 'OPEN')], { approvalRequired: true }))!;
    expect(open.rows[0].actions).toEqual(['SUBMIT']);
    const mine = periodCloseStory(periods([month('2026-09-30', 'IN_REVIEW', [step('SUBMITTED', 'ann', '2026-10-02T09:00:00Z')])], { approvalRequired: true }))!;
    expect(mine.rows[0].actions).toEqual(['RETURN']);
    expect(mine.rows[0].waitingOn).toBe('You submitted this month. A second person closes it.');
    expect(mine.rows[0].preparedBy).toBe('ANN');
    const theirs = periodCloseStory(periods([month('2026-09-30', 'IN_REVIEW', [step('SUBMITTED', 'bea', '2026-10-02T09:00:00Z')])], { approvalRequired: true }))!;
    expect(theirs.rows[0].actions).toEqual(['CLOSE', 'RETURN']);
    expect(theirs.next?.step).toContain('submitted by BEA');
  });

  it('only the latest closed month can be reopened', () => {
    const closed = (end: string) => month(end, 'CLOSED', [step('CLOSED', 'bea', '2026-11-03T10:00:00Z'), step('SUBMITTED', 'ann', '2026-11-02T10:00:00Z')], { certification: cert() });
    const story = periodCloseStory(periods([month('2026-11-30', 'OPEN'), closed('2026-10-31'), closed('2026-09-30')]))!;
    const [nov, oct, sep] = story.rows;
    expect(story.closedThrough).toBe('2026-10-31');
    expect(story.counts).toEqual({ closed: 2, inReview: 0, open: 1, reopened: 0 });
    expect(oct.actions).toEqual(['REOPEN']);
    expect(oct.closedBy).toBe('BEA');
    expect(oct.preparedBy).toBe('ANN');
    expect(oct.closedKnowledgeAt).toBe('2026-11-03T10:00:00Z');
    expect(oct.figures[0]).toEqual({ key: 'netAssets', label: 'Net assets, investment book', value: 980 });
    expect(sep.actions).toEqual([]);
    expect(sep.waitingOn).toBeNull();
    expect(nov.actions).toEqual(['SUBMIT', 'CLOSE']);
  });

  it('a reopened month holds the month after it, and says what to do', () => {
    const story = periodCloseStory(periods([month('2026-10-31', 'OPEN'), month('2026-09-30', 'REOPENED', [step('REOPENED', 'bea', '2026-11-05T10:00:00Z', 'Late invoice'), step('CLOSED', 'bea', '2026-10-03T10:00:00Z')], { locked: true })]))!;
    const [oct, sep] = story.rows;
    expect(sep.actions).toEqual(['SUBMIT', 'CLOSE']);
    expect(sep.locked).toBe(true);
    expect(sep.closedBy).toBeNull();
    expect(sep.lastStep).toEqual({ label: 'Reopened', byName: 'BEA', at: '2026-11-05T10:00:00Z', note: 'Late invoice' });
    expect(oct.waitingOn).toBe('Close September 2026 first: months close in order.');
    expect(story.next?.step).toContain('Book the correction');
  });

  it('says why the lock refuses, and gives a reader no step', () => {
    const blocked = periodCloseStory(periods([month('2026-09-30', 'OPEN')], { lockRefusal: 'Run the books before locking a day.' }))!;
    expect(blocked.rows[0].actions).toEqual([]);
    expect(blocked.rows[0].waitingOn).toBe('Run the books before locking a day.');
    expect(blocked.next?.step).toBe('Run the books before locking a day.');
    const reader = periodCloseStory(periods([month('2026-09-30', 'OPEN')], { canManage: false }))!;
    expect(reader.rows[0].actions).toEqual([]);
    expect(reader.rows[0].waitingOn).toBe('You can read this book but not close it.');
  });

  it('does not hold the first month shown when earlier months are left out', () => {
    const story = periodCloseStory(periods([month('2026-10-31', 'OPEN'), month('2026-09-30', 'CLOSED', [step('CLOSED', 'bea', '2026-10-03T10:00:00Z')])], { periodsLeftOut: 6 }))!;
    expect(story.rowsLeftOut).toBe(6);
    expect(story.rows[0].actions).toEqual(['SUBMIT', 'CLOSE']);
  });
});

describe('closeFigures', () => {
  it('labels the figures a close certifies', () => {
    const figures = closeFigures({ nav: 100, gav: 90, cash: 10, borrowings: null, pnl: 3, income: 2, gains: 1 }, { flags: 4, entries: 12 });
    expect(figures.netAssets).toEqual({ label: 'Net assets, investment book', value: 100 });
    expect(figures.borrowings).toBeUndefined();
    expect(figures.entries.value).toBe(12);
    expect(closeFigures(null, { flags: 0, entries: null })).toEqual({});
  });
});


describe('closeStanding', () => {
  const book = (extra: Partial<Parameters<typeof closeStanding>[0]> = {}) => ({ startsOn: '2026-09-01', reportedOnly: false, ...extra });
  it('finds the last ended month', () => {
    expect(lastEndedMonth('2026-12-09')).toBe('2026-11-30');
    expect(lastEndedMonth('2027-01-31')).toBe('2026-12-31');
  });
  it('counts the ended months not closed', () => {
    expect(closeStanding(book(), '2026-12-09')).toMatchObject({ standing: 'BEHIND', next: '2026-09-30', monthsToClose: 3, line: 'September 2026 is open. 3 months to close.' });
    expect(closeStanding(book({ closedThrough: '2026-10-31' }), '2026-12-09')).toMatchObject({ standing: 'BEHIND', next: '2026-11-30', monthsToClose: 1, line: 'November 2026 is open.' });
    expect(closeStanding(book({ closedThrough: '2026-11-30' }), '2026-12-09')).toMatchObject({ standing: 'CURRENT', next: null, monthsToClose: 0, line: 'Closed through November 2026.' });
  });
  it('says a month is in review or reopened', () => {
    expect(closeStanding(book({ closedThrough: '2026-10-31', inReview: { periodEnd: '2026-11-30', byName: 'Ann', at: 'x' } }), '2026-12-09')).toMatchObject({ standing: 'IN_REVIEW', line: 'November 2026 is in review, submitted by Ann.' });
    expect(closeStanding(book({ closedThrough: '2026-09-30', reopened: '2026-10-31' }), '2026-12-09')).toMatchObject({ standing: 'REOPENED', next: '2026-10-31', monthsToClose: 2 });
  });
  it('leaves out a book reported on only, and one with no month ended', () => {
    expect(closeStanding(book({ reportedOnly: true }), '2026-12-09').standing).toBe('NOT_KEPT');
    expect(closeStanding(book({ startsOn: '2026-12-01' }), '2026-12-09').standing).toBe('NOT_STARTED');
  });
});
