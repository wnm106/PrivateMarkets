import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Run } from './deal-tabs/common';
import { loadNarrativeBook, narrativeTab, writtenBy, type NarrativeBook, type RunDetail } from './narrative-tab';

const NOW = Date.parse('2026-12-04T12:00:00Z');

function report(id: string, asOfDate: string, extra: Partial<RunDetail> = {}): RunDetail {
  return {
    id,
    status: 'COMPLETED',
    asOfDate,
    createdAt: '2026-12-04T09:00:00Z',
    origin: 'APP',
    createdByLabel: 'Pat Analyst',
    publishedAt: null,
    sections: [
      { sectionKey: 'perspective', ord: 5, title: 'Perspective and recommendation', status: 'COMPLETED', blocks: [{ type: 'markdown', key: 'r', text: '**Maintain.**' } as any] },
      { sectionKey: 'bottom_line', ord: 0, title: 'Bottom line', status: 'COMPLETED', blocks: [{ type: 'markdown', key: 's', text: 'On thesis: LTM EBITDA $42.6M.' } as any], verification: { checked: 1, matched: 0, unmatched: [{ figure: '42.6' }] } },
      { sectionKey: 'industry_update', ord: 3, title: 'Industry update', status: 'FAILED', blocks: [] },
    ],
    ...extra,
  };
}

function book(): NarrativeBook {
  return {
    entityId: 'deal-1',
    asOfDate: '2026-09-30',
    entries: [
      {
        narrative: { id: 'n1', narrativeCode: 'DEAL_CREDIT_UPDATE', narrativeName: 'Deal credit update (IC)', description: 'For IC', sectionCount: 6, parameters: [] },
        runs: [report('r1', '2026-09-30'), report('r0', '2026-06-30')],
        shown: report('r1', '2026-09-30'),
        sameDate: true,
        schedules: [{
          id: 's1', narrativeId: 'n1', entityId: 'deal-1', asOf: 'quarter_end', cronExpression: '0 7 5 1,4,7,10 *', timezone: 'America/New_York',
          isActive: true, nextRunAt: '2027-01-05T12:00:00Z', lastRunAt: null, lastRunStatus: null, lastRunError: null, createdByLabel: 'Pat Analyst', mine: true, canChange: true,
        }],
      },
      {
        narrative: { id: 'n2', narrativeCode: 'DEAL_WATCH', narrativeName: 'Watchlist note', description: null, sectionCount: 2, parameters: [] },
        runs: [],
        shown: null,
        sameDate: false,
        schedules: [],
      },
    ],
  };
}

describe('narrativeTab', () => {
  it('publishes every narrative, the open one with its sections in reading order', () => {
    const tab = narrativeTab(book(), 'DEAL_CREDIT_UPDATE', NOW);
    const data = tab.data as any;
    assert.equal(tab.label, 'Narrative');
    assert.equal(data.narratives, 2);
    assert.equal(data.written, 1);
    assert.equal(data.scheduled, 1);
    const [open, other] = data.list;
    assert.equal(open.open, true);
    assert.deepEqual(open.report.sections.map((s: any) => s.title), ['Bottom line', 'Industry update', 'Perspective and recommendation']);
    assert.match(open.report.sections[0].text, /LTM EBITDA \$42\.6M/);
    assert.equal(open.report.sections[1].text, undefined, 'a failed section has no text');
    assert.equal(open.report.untracedFigures, 1);
    assert.equal(open.report.age, '3 hours ago');
    assert.equal(open.earlierReports, 1);
    assert.match(open.schedules[0].when, /quarter/i);
    assert.equal(other.open, false);
    assert.equal(other.report, null);
  });

  it('opens the first narrative when none is chosen, and only its sections carry text', () => {
    const data = narrativeTab(book(), 'DEAL_WATCH', NOW).data as any;
    assert.equal(data.list[0].open, false);
    assert.equal(data.list[0].report.sections[0].text, undefined);
    assert.equal((narrativeTab(book(), null, NOW).data as any).list[0].open, true);
  });

  it('tells the report on screen when the reader opened an earlier one', () => {
    const earlier = report('r0', '2026-06-30', { publishedAt: '2026-07-10T00:00:00Z', publishedLabel: 'Q2 IC' });
    const data = narrativeTab(book(), 'DEAL_CREDIT_UPDATE', NOW, { run: earlier, sameDate: false }).data as any;
    assert.equal(data.list[0].report.asOfDate, '2026-06-30');
    assert.equal(data.list[0].report.sameDate, false);
    assert.equal(data.list[0].report.published, 'Q2 IC');
  });

  it('says so when no narrative is designed for the type', () => {
    const data = narrativeTab({ entityId: 'x', asOfDate: '2026-09-30', entries: [] }, null, NOW).data as any;
    assert.equal(data.narratives, 0);
    assert.match(data.note, /No narrative is designed/);
  });
});

describe('writtenBy', () => {
  it('names a schedule, an outside assistant or a person', () => {
    assert.equal(writtenBy({ origin: 'SCHEDULE', createdByLabel: 'Pat Analyst (scheduled)' }), 'a schedule for Pat Analyst');
    assert.equal(writtenBy({ origin: 'MCP', createdByLabel: 'Pat Analyst' }), 'Pat Analyst, through an outside assistant');
    assert.equal(writtenBy({ origin: 'APP', createdByLabel: null }), 'unknown');
  });
});

describe('loadNarrativeBook', () => {
  it('reads each narrative\'s runs and opens the one a reader sees for the date', async () => {
    const calls: string[] = [];
    const run: Run = async <T,>(query: string, variables?: Record<string, unknown>) => {
      const name = /query (\w+)/.exec(query)?.[1] ?? '';
      calls.push(name);
      if (name === 'NarrativeTabNarratives') {
        assert.equal(variables?.domainCode, 'DEAL');
        return { data: { narratives: [{ id: 'n1', narrativeCode: 'DEAL_CREDIT_UPDATE', narrativeName: 'Deal credit update (IC)', sections: [{}, {}], parameters: [] }] } as T };
      }
      if (name === 'NarrativeTabSchedules') return { error: { message: 'not allowed' } };
      if (name === 'NarrativeTabRuns') {
        return { data: { narrativeRuns: [
          { id: 'old', status: 'COMPLETED', asOfDate: '2026-06-30', createdAt: '2026-07-01T00:00:00Z', origin: 'APP', createdByLabel: 'A', publishedAt: null },
          { id: 'match', status: 'COMPLETED', asOfDate: '2026-09-30', createdAt: '2026-10-01T00:00:00Z', origin: 'SCHEDULE', createdByLabel: 'A (scheduled)', publishedAt: null },
        ] } as T };
      }
      assert.equal(variables?.id, 'match');
      return { data: { narrativeRun: { ...report('match', '2026-09-30'), origin: 'SCHEDULE' } } as T };
    };
    const loaded = await loadNarrativeBook(run, { entityId: 'deal-1', domainCode: 'DEAL', asOfDate: '2026-09-30' });
    assert.ok('value' in loaded);
    const entry = loaded.value.entries[0];
    assert.equal(entry.shown?.id, 'match');
    assert.equal(entry.sameDate, true);
    assert.equal(entry.narrative.sectionCount, 2);
    assert.deepEqual(entry.schedules, [], 'a refused schedule read still shows the reports');
    assert.deepEqual(calls.sort(), ['NarrativeTabNarratives', 'NarrativeTabRun', 'NarrativeTabRuns', 'NarrativeTabSchedules']);
  });
});
