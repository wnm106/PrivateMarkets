import { describe, expect, it } from 'vitest';
import { fitHeadlines, fitTabs, headline, readableSurfaceIndex, registerSurfaceTab, withAddedTabs, type ReadableSurface, type SurfaceReadRequest } from './surface-reader';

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

describe('a tab added to a surface from outside', () => {
  const base: ReadableSurface = {
    name: 'Test surface',
    tabs: { nav: { label: 'NAV', purpose: 'Worth.' } },
    read: async () => ({ nav: { label: 'NAV', purpose: 'Worth.', data: { nav: 1 } } }),
  };
  let reads = 0;
  registerSurfaceTab('TEST_ADDED', 'narrative', {
    info: { label: 'Narrative', purpose: 'Reports.' },
    read: async () => { reads += 1; return { label: 'Narrative', purpose: 'Reports.', data: { written: 1 } }; },
  });
  const surface = withAddedTabs('TEST_ADDED', base);
  const request = (open: string[], requested: string[] | null): SurfaceReadRequest => ({
    open: new Set(open), requested: requested && new Set(requested), run: async () => ({}) as never,
  });

  it('is listed with the surface and read with its other tabs', async () => {
    expect(Object.keys(surface.tabs)).toEqual(['nav', 'narrative']);
    const tabs = await surface.read(null as never, 'fund-1', request(['nav', 'narrative'], null));
    expect(tabs.narrative.data).toEqual({ written: 1 });
    expect(tabs.nav.data).toEqual({ nav: 1 });
  });

  it('is listed unread when other tabs are asked for, and left out when the rules do not open it', async () => {
    reads = 0;
    const named = await surface.read(null as never, 'fund-1', request(['nav', 'narrative'], ['nav']));
    expect(named.narrative.data).toBeNull();
    const closed = await surface.read(null as never, 'fund-1', request(['nav'], null));
    expect(closed.narrative).toBeUndefined();
    expect(reads).toBe(0);
  });

  it('leaves a surface with nothing added as it is', () => {
    expect(withAddedTabs('NOTHING_ADDED', base)).toBe(base);
    expect(readableSurfaceIndex()).toContain('Fund surface');
  });
});
