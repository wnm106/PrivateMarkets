import { describe, expect, it, vi } from 'vitest';
import { planSheetSwap, ReportsClient } from './report-run';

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
