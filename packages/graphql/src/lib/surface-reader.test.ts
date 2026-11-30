import { describe, expect, it } from 'vitest';
import { fitHeadlines, fitTabs, headline } from './surface-reader';

const row = (n: number) => ({ name: `Position ${n}`, fairValue: n * 1_000_000, sector: 'Software', issuer: `Issuer ${n}` });

describe('surface reader', () => {
  it('reduces a tab to its headline figures, with each list as its row count', () => {
    expect(headline({ nav: 90, chart: { labels: ['Q1', 'Q2'], values: [1, 2] }, positions: [row(1), row(2), row(3)], facility: null }))
      .toEqual({ nav: 90, chart: { labels: { rows: 2 }, values: { rows: 2 } }, positions: { rows: 3 }, facility: null });
  });

  it('reduces only the largest tabs to headlines, so a short list with a flag keeps its rows', () => {
    const tabs = {
      indenture: { label: 'Indenture', purpose: 'p', data: { tests: [{ test: 'Single obligor', status: 'HARD_BREACH' }] } },
      collateral: { label: 'Collateral', purpose: 'p', data: { holdings: Array.from({ length: 200 }, (_, i) => row(i)) } },
    };
    const fitted = fitHeadlines(tabs, 4_000);
    expect(fitted.headlined).toEqual(['collateral']);
    expect(fitted.tabs.indenture).toEqual(tabs.indenture);
    expect(fitted.tabs.collateral.data).toEqual({ holdings: { rows: 200 } });
    expect(fitHeadlines(tabs, 1_000_000)).toEqual({ tabs, headlined: [] });
  });

  it('leaves tabs that fit alone', () => {
    const tabs = { exposure: { label: 'Exposure', purpose: 'p', data: { positions: [row(1)] } } };
    expect(fitTabs(tabs)).toEqual({ tabs, rowLimit: null });
  });

  it('cuts long lists, keeping their first rows, until the tabs fit', () => {
    const tabs = { exposure: { label: 'Exposure', purpose: 'p', data: { total: 5, positions: Array.from({ length: 200 }, (_, i) => row(i)) } } };
    const fitted = fitTabs(tabs, 4_000);
    expect(JSON.stringify(fitted.tabs).length).toBeLessThanOrEqual(4_000);
    expect(fitted.rowLimit).not.toBeNull();
    const positions = (fitted.tabs.exposure.data as { total: number; positions: unknown[] }).positions;
    expect(positions[0]).toEqual(row(0));
    expect(positions.length).toBe(fitted.rowLimit);
    expect((fitted.tabs.exposure.data as { total: number }).total).toBe(5);
  });
});
