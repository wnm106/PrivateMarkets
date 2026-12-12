import { describe, expect, it } from 'vitest';
import type { RecBind, RecStatementLine } from '../fund-rec';
import { navStatementCsv, navStatementFileName, navStatementFromReview, navStatementStory } from './nav-statement';

const bind = (code: string): RecBind => ({ entityId: 'nav-1', entityName: 'Fund One NAV', domainCode: 'NAV_STATEMENT', code, name: code, dataType: 'NUMERIC', asOfDate: '2026-09-30' });
const line = (id: string, label: string, role: string, current: number | null, internal: number | null, prior: number | null, extra: Partial<RecStatementLine> = {}): RecStatementLine => ({
  id, label, role, indent: role === 'DETAIL' ? 1 : 0, unit: 'AMOUNT',
  current, internal, variance: current != null && internal != null ? current - internal : null, varianceFlagged: false,
  prior, change: current != null && prior != null ? current - prior : null, changePct: current != null && prior ? ((current - prior) / Math.abs(prior)) * 100 : null, flagged: false,
  currentSources: [bind(`${id}_ADMIN`)], internalSources: internal == null ? [] : [bind(`${id}_INT`)], priorSources: [bind(`${id}_PRIOR`)],
  ...extra,
});

const review = {
  fundName: 'Fund One, L.P.',
  periodLabel: 'Q3 2026',
  periodEnd: '2026-09-30',
  priorPeriodEnd: '2026-06-30',
  navReported: 900,
  navPrior: 850,
  sources: { navReported: [bind('NAV')], navPrior: [bind('NAV_PRIOR')] } as never,
  statements: [
    {
      kind: 'BS', title: 'Statement of assets and liabilities', lines: [
        line('h', 'Assets', 'HEADER', null, null, null),
        line('inv', 'Investments at fair value', 'DETAIL', 1000, 990, 950, { varianceFlagged: true }),
        line('debt', 'Credit facility', 'DETAIL', -100, -100, -100),
        line('net', 'Net assets', 'TOTAL', 900, 890, 850),
      ],
    },
    { kind: 'OPS', title: 'Statement of operations', lines: [line('ii', 'Interest income', 'DETAIL', 30, null, 10, { flagged: true })] },
    { kind: 'CASH', title: 'Statement of cash flows', lines: [] },
  ],
};

describe('navStatementFromReview', () => {
  it('keeps the reconciliation statements that have lines, with their sources', () => {
    const read = navStatementFromReview(review);
    if (read.status !== 'READY') throw new Error('not ready');
    expect(read.statements.map((sheet) => sheet.kind)).toEqual(['BS', 'OPS']);
    expect(read.statements[0].lines[1].currentSources[0].code).toBe('inv_ADMIN');
    expect(read.navReportedSources[0].code).toBe('NAV');
  });
});

describe('navStatementStory', () => {
  it('is null until read, and says why when there is none', () => {
    expect(navStatementStory(undefined)).toBeNull();
    expect(navStatementStory({ status: 'UNAVAILABLE', reason: 'This fund has no close calendar.' })).toEqual({ available: false, reason: 'This fund has no close calendar.' });
  });

  it('publishes net assets each side, the lines to look at, and every line without its sources', () => {
    const story = navStatementStory(navStatementFromReview(review));
    if (!story || !story.available) throw new Error('not available');
    expect(story.measures).toMatchObject({ netAssetsAdministrator: 900, netAssetsInternal: 890, netAssetsVariance: 10, linesWithVariance: 1, linesWithDrift: 1, linesWithoutInternal: 1 });
    expect(story.period).toBe('Q3 2026');
    expect(story.comparedWith).toBe('2026-06-30');
    const inv = story.statements[0].lines[1];
    expect(inv).toMatchObject({ label: 'Investments at fair value', administrator: 1000, internal: 990, variance: 10, varianceFlagged: true, prior: 950, change: 50 });
    expect(JSON.stringify(story)).not.toContain('Sources');
  });
});

describe('navStatementCsv', () => {
  it('writes each statement with its columns, headers blank', () => {
    const read = navStatementFromReview(review);
    if (read.status !== 'READY') throw new Error('not ready');
    const csv = navStatementCsv(read).split('\r\n');
    expect(csv[0]).toBe('"Fund One, L.P."');
    expect(csv).toContain('Statement of assets and liabilities');
    expect(csv).toContain(',Fund admin,Internal,Variance,Prior,Change,Change %');
    expect(csv).toContain('Assets,,,,,,');
    expect(csv).toContain('  Investments at fair value,1000,990,10,950,50,5.26');
    expect(navStatementFileName('Fund One, L.P.', '2026-09-30')).toBe('fund-one-l-p-nav-statement-2026-09-30.csv');
  });
});
