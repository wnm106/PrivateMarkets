import { describe, expect, it, vi } from 'vitest';
import { groupReports, localToday, planSheetSwap, ReportsClient, runTarget, utcToday } from './report-run';

const report = ['Tear sheet', 'Financials', 'Positions', 'Live settings'];

describe('planSheetSwap', () => {
  it('puts the new report where the old one was, after the person’s sheet before it', () => {
    const plan = planSheetSwap(['Notes', 'Tear sheet', 'Financials', 'Positions', 'Live settings', 'My model'], report, report);
    expect(plan.remove).toEqual(report);
    expect(plan.position).toEqual({ type: 'After', relativeTo: 'Notes' });
    expect(plan.needsPlaceholder).toBe(false);
    expect(plan.clashes).toEqual([]);
  });

  it('starts at the beginning when the report came first, and needs a placeholder when it is every sheet', () => {
    expect(planSheetSwap([...report, 'My model'], report, report).position).toEqual({ type: 'Beginning' });
    const all = planSheetSwap(report, report, report);
    expect(all.needsPlaceholder).toBe(true);
    expect(all.position).toEqual({ type: 'Beginning' });
  });

  it('matches sheet names whatever their case, and refuses a new sheet that one of the person’s own sheets is named', () => {
    const plan = planSheetSwap(['tear sheet', 'Live Settings', 'Halyard Systems'], ['Tear sheet', 'Live settings'], ['Tear sheet', 'Halyard Systems', 'Live settings']);
    expect(plan.remove).toEqual(['tear sheet', 'Live Settings']);
    expect(plan.clashes).toEqual(['Halyard Systems']);
  });

  it('adds after the last sheet when the report sheets were deleted by hand', () => {
    expect(planSheetSwap(['A', 'B'], report, report).position).toEqual({ type: 'After', relativeTo: 'B' });
  });
});

describe('ReportsClient', () => {
  it('asks for the workbook as the signed-in person and retries once with a fresh token', async () => {
    const tokens = ['old', 'new'];
    const auth = { getAccessToken: vi.fn(async () => tokens.shift() ?? null) };
    const file = { subject: { id: 'x', code: 'X', name: 'X Co', domain: 'ISSUER' }, asOfDate: '2026-11-30', fileName: 'f.xlsx', xlsx: 'UEsDB', sheets: ['A'] };
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(file), { status: 200 }));
    const client = new ReportsClient('/api/reports', auth, fetchImpl);
    await expect(client.buildWorkbook({ templateId: 't', entityId: 'e', asOfDate: '2026-11-30' })).resolves.toEqual(file);
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe('Bearer new');
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ action: 'workbook', templateId: 't', entityId: 'e', asOfDate: '2026-11-30' });
  });

  it('passes the server’s reason on', async () => {
    const client = new ReportsClient('/api/reports', { getAccessToken: async () => 't' }, async () => new Response(JSON.stringify({ error: 'This template is not a workbook.' }), { status: 500 }));
    await expect(client.buildWorkbook({ templateId: 't', entityId: 'e', asOfDate: '2026-11-30' })).rejects.toThrow('This template is not a workbook.');
  });
});

describe('groupReports', () => {
  it('offers only workbook templates, grouped by the entity type they are for, by name', () => {
    const groups = groupReports([
      { id: '1', name: 'Tear sheet', domainCode: 'ISSUER', canvas: 'workbook' },
      { id: '2', name: 'Quarterly letter', domainCode: 'FUND', canvas: 'document' },
      { id: '3', name: 'Backing book', domainCode: 'FUND', canvas: 'workbook' },
      { id: '4', name: 'Accounts', domainCode: 'ISSUER', canvas: 'workbook' },
      { id: '5', name: 'Deal model', domainCode: 'NEW_TYPE', canvas: 'workbook' },
    ], [{ domainCode: 'ISSUER', domainName: 'Company' }, { domainCode: 'FUND', domainName: 'Fund' }]);
    expect(groups.map((g) => [g.label, g.reports.map((r) => r.name)])).toEqual([
      ['Company', ['Accounts', 'Tear sheet']],
      ['Fund', ['Backing book']],
      ['NEW_TYPE', ['Deal model']],
    ]);
  });
});

describe('runTarget', () => {
  const all = { insertSheets: true, createWorkbook: true };
  it('adds to a workbook with no report, replaces the same report, and opens another report in a new workbook', () => {
    expect(runTarget(null, 't1', all)).toBe('add');
    expect(runTarget({ templateId: 't1' }, 't1', all)).toBe('replace');
    expect(runTarget({ templateId: 't1' }, 't2', all)).toBe('new');
  });
  it('opens a new workbook when Excel cannot insert sheets, and says when it can do neither', () => {
    expect(runTarget(null, 't1', { insertSheets: false, createWorkbook: true })).toBe('new');
    expect(runTarget(null, 't1', { insertSheets: false, createWorkbook: false })).toBe('none');
  });
});

describe('dates', () => {
  it('starts As of at the local day and Known at the UTC day, as the app does', () => {
    const late = new Date(2026, 11, 16, 23, 30);
    expect(localToday(late)).toBe('2026-12-16');
    expect(utcToday(new Date('2026-12-16T23:30:00Z'))).toBe('2026-12-16');
  });

  it('sends the Known date with the build', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ xlsx: 'UEsDB', sheets: ['A'] }), { status: 200 }));
    const client = new ReportsClient('/api/reports', { getAccessToken: async () => 't' }, fetchImpl);
    await client.buildWorkbook({ templateId: 't', entityId: 'e', asOfDate: '2026-11-30', knowledgeDate: '2026-12-01' });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toMatchObject({ asOfDate: '2026-11-30', knowledgeDate: '2026-12-01' });
  });
});
