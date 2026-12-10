import { describe, expect, it } from 'vitest';
import { buildPackIntake, packRunInput, pickPackWorkflow, takesReport, type IntakeRunRow, type IntakeWorkflow } from './rec-pack-intake';

const report = { key: 'importInstanceId', label: 'Stored report', type: 'text' as const };
const wf = (over: Partial<IntakeWorkflow>): IntakeWorkflow => ({
  id: 'w1', name: 'NAV reconciliation', clientId: 'c1', publishedVersion: 2,
  setup: { appliesTo: 'FUND', requiresRecords: false, inputs: [report] }, reportTriggers: [], ...over,
});
const run = (over: Partial<IntakeRunRow>): IntakeRunRow => ({
  id: 'r1', workflowId: 'w1', status: 'RUNNING', input: packRunInput('f1', 'file1', '2026-09-30', 'pack.pdf'), openReviews: 0,
  createdAt: '2026-12-09T10:00:00Z', finishedAt: null, errorMessage: null, currentNode: 'load', ...over,
});

describe('submitting a pack on the reconciliation page', () => {
  it('takes a published fund workflow that asks for a stored report, whatever it is called', () => {
    expect(takesReport(wf({ name: 'Quarter-end close' }))).toBe(true);
    expect(takesReport(wf({ publishedVersion: null }))).toBe(false);
    expect(takesReport(wf({ setup: { appliesTo: 'FUND', requiresRecords: false, inputs: [] } }))).toBe(false);
    expect(takesReport(wf({ setup: { appliesTo: 'DEAL', requiresRecords: false, inputs: [report] } }))).toBe(false);
  });

  it('prefers the client\'s own workflow, then one a report trigger already starts', () => {
    const shared = wf({ id: 'shared', clientId: null, name: 'A shared one' });
    const own = wf({ id: 'own', name: 'Zed' });
    const triggered = wf({ id: 'trig', name: 'Zulu', reportTriggers: [{ id: 't', name: 'Reports', entityNames: [] }] });
    expect(pickPackWorkflow([shared, own]).chosen?.id).toBe('own');
    expect(pickPackWorkflow([own, triggered, shared]).chosen?.id).toBe('trig');
    expect(pickPackWorkflow([own, triggered, shared]).others.map((item) => item.id)).toEqual(['own', 'shared']);
  });

  it('says what to do when no workflow takes a report', () => {
    const intake = buildPackIntake([wf({ publishedVersion: null })], [], 'f1');
    expect(intake.workflow).toBeNull();
    expect(intake.problem).toMatch(/publish/);
  });

  it('lists this fund\'s runs only, newest first, and a trigger\'s run of a file submitted here', () => {
    const rows = [
      run({ id: 'old', status: 'SUCCEEDED', createdAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:09:00Z' }),
      run({ id: 'now' }),
      run({ id: 'other-fund', input: packRunInput('f2', 'file2', '', null) }),
      run({ id: 'other-workflow', workflowId: 'w9' }),
      run({ id: 'by-trigger', status: 'WAITING', openReviews: 1, createdAt: '2026-12-09T11:00:00Z', input: { importInstanceId: 'file7', trigger: { source: 'REPORT' } } }),
    ];
    const intake = buildPackIntake([wf({})], rows, 'f1', { fileIds: ['file7'], steps: { 'by-trigger': 'Check the report before it loads' } });
    expect(intake.runs.map((item) => item.id)).toEqual(['by-trigger', 'now', 'old']);
    expect(intake.running).toBe(true);
    expect(intake.runs[0]).toMatchObject({ startedBy: 'trigger', standing: 'Waiting for a person at "Check the report before it loads" (1 to do)' });
    expect(intake.runs[1]).toMatchObject({ startedBy: 'page', fileName: 'pack.pdf', periodEnd: '2026-09-30', open: true });
    expect(intake.runs[2].open).toBe(false);
  });

  it('pins the run to the fund the pack was submitted on', () => {
    expect(packRunInput('f1', 'file1', null)).toEqual({ filters: { domainCode: 'FUND', entityIds: ['f1'] }, importInstanceId: 'file1', periodEnd: '' });
  });
});
