import { describe, expect, it } from 'vitest';
import { failed, workerFailure } from './failures';

const base = {
  scriptName: 'tapestrai-web',
  eventTimestamp: Date.parse('2026-12-14T05:30:19Z'),
  wallTime: 31535,
  cpuTime: 1180,
  scriptVersion: { id: 'v1' },
  event: { request: { method: 'POST', url: 'https://tapestr.ai/api/chat?x=secret', headers: { 'cf-ray': 'abc' } }, response: { status: 200 } },
  exceptions: [],
  logs: [
    { level: 'info', message: ['agent call'] },
    { level: 'error', message: ['Worker exceeded memory limit.', { a: 1 }] },
  ],
};

describe('workerFailure', () => {
  it('keeps nothing for a request that finished cleanly', () => {
    expect(workerFailure({ ...base, outcome: 'ok' })).toBeNull();
  });

  it('keeps a request that ran out of memory, without its query string or info logs', () => {
    expect(workerFailure({ ...base, outcome: 'exceededMemory' })).toEqual({
      occurredAt: '2026-12-14T05:30:19.000Z',
      script: 'tapestrai-web',
      outcome: 'exceededMemory',
      method: 'POST',
      path: '/api/chat',
      status: 200,
      wallMs: 31535,
      cpuMs: 1180,
      rayId: 'abc',
      versionId: 'v1',
      exceptions: [],
      logs: [{ level: 'error', message: 'Worker exceeded memory limit. {"a":1}' }],
    });
  });

  it('counts a thrown exception or a server error as a failure', () => {
    expect(failed({ ...base, outcome: 'ok', exceptions: [{ name: 'TypeError', message: 'x' }] })).toBe(true);
    expect(failed({ ...base, outcome: 'ok', event: { response: { status: 502 } } })).toBe(true);
    expect(failed({ ...base, outcome: 'ok', event: { response: { status: 404 } } })).toBe(false);
  });
});
