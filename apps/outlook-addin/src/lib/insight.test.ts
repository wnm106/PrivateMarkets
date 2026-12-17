import { describe, expect, it } from 'vitest';
import { cardActivity, cardFacts, labelOf, paneSections, paneValue, staleText, tabFacts } from './insight';

const company = {
  kind: 'company', company: 'Ashgrove Partners', roles: ['Sponsor'], tier: 'Tier 1', owner: 'Dana Ruiz',
  status: 'CURRENT', lastTouch: '2026-12-12', lastTouchKind: 'Email', lastTouchWith: 'Tomas Abernathy', daysSince: 3, cadenceDays: 21,
  kpis: { last90: { total: 8 }, trend: 1, activePeople: 3, peopleTouched90: 2, openTasks: 1, nextTaskDue: '2026-12-19' },
  people: [], activity: { recent: [{ when: '2026-12-12', kind: 'Email', subject: 'Re: term sheet', with: ['Tomas Abernathy', 'Ashgrove Partners'] }] },
};

describe('pane insight', () => {
  it('sums up a company card', () => {
    const facts = Object.fromEntries(cardFacts(company).map((f) => [f.label, f.value]));
    expect(facts['Last touch']).toBe('12 Dec 2026 · Email with Tomas Abernathy');
    expect(facts.Staleness).toBe('3 days since, against every 21');
    expect(facts['Touches, 90 days']).toBe('8 (+1 on the 90 before)');
    expect(facts['People touched, 90 days']).toBe('2 of 3');
    expect(facts['Open tasks']).toBe('1, next due 19 Dec 2026');
  });

  it('says when there was no touch', () => {
    expect(staleText({ daysSince: null, cadenceDays: 30 })).toBe('No touch yet; aim for every 30 days');
  });

  it('lists the latest activity', () => {
    expect(cardActivity(company)).toEqual([{ when: '12 Dec 2026', kind: 'Email', subject: 'Re: term sheet', with: 'Tomas Abernathy, Ashgrove Partners' }]);
  });

  it('reads any surface tab as headline facts', () => {
    const facts = tabFacts({ asOf: '2026-12-15', dealName: 'Project Brightwater', commitment: 25000000, closeDate: '2026-11-30', tranches: [1, 2], leverage: { total: 4.25, senior: 3.5 }, memo: { rows: 7 } });
    expect(facts).toEqual([
      { label: 'Deal name', value: 'Project Brightwater' },
      { label: 'Commitment', value: '25,000,000' },
      { label: 'Close date', value: '30 Nov 2026' },
      { label: 'Tranches', value: '2 listed' },
      { label: 'Leverage: total', value: '4.25' },
      { label: 'Leverage: senior', value: '3.5' },
      { label: 'Memo', value: '7 listed' },
    ]);
  });

  it('labels keys in plain words', () => {
    expect(labelOf('peopleTouched90')).toBe('People touched90');
    expect(labelOf('net_irr')).toBe('Net irr');
  });
});

describe('pane summary values', () => {
  it('writes each value by its format', () => {
    expect(paneValue(250_000_000, 'amount')).toBe('250.0m');
    expect(paneValue(582_800_000, 'amount')).toBe('582.8m');
    expect(paneValue(0, 'amount')).toBe('0');
    expect(paneValue(-1_500, 'amount')).toBe('(1.5k)');
    expect(paneValue(1_250_000_000, 'amount')).toBe('1.25bn');
    expect(paneValue(10.1, 'percent')).toBe('10.1%');
    expect(paneValue(0.1234, 'fraction')).toBe('12.3%');
    expect(paneValue(1.3, 'multiple')).toBe('1.30x');
    expect(paneValue(525, 'bps')).toBe('525 bps');
    expect(paneValue(2.5, 'points')).toBe('2.5 pts');
    expect(paneValue('DIRECT_LENDING', 'label')).toBe('Direct lending');
    expect(paneValue('Brightwater Health', 'label')).toBe('Brightwater Health');
    expect(paneValue('2026-12-19', 'date')).toBe('19 Dec 2026');
    expect(paneValue(false, 'yesNo')).toBe('No');
    expect(paneValue(131, 'number')).toBe('131');
  });

  it('keeps the first four tabs', () => {
    const tab = (key: string) => ({ key, label: key, summary: true, facts: [{ label: 'A', value: 1 }] });
    expect(paneSections(['a', 'b', 'c', 'd', 'e'].map(tab)).map((section) => section.label)).toEqual(['a', 'b', 'c', 'd']);
  });
});
