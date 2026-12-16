import { describe, expect, it } from 'vitest';
import type { AgentModel, ModelToolCall } from '../workflow/agent';
import { JobError } from '../worker';
import { openingMessage, supportTriageHandler, type SupportRequestView } from './triage';
import type { AgentSession } from './session';

const REQUEST_ID = '11111111-1111-1111-1111-111111111111';
const CLIENT_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const CLIENT_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const GOOD = '<p>Open <strong>Funds</strong>, choose the fund and press <strong>Save</strong>.</p>';

const requestRow = {
  id: REQUEST_ID,
  ref: 'SR-00001',
  title: 'Cannot save a fund',
  body: 'Saving drops my second share class.',
  kind: 'PROBLEM',
  status: 'OPEN',
  priority: 'NORMAL',
  requestedBy: 'Jordan Rivers',
  messages: [],
  attachments: [],
};

function setup(over: { target?: unknown; claim?: unknown; decide?: ModelToolCall[]; applyError?: string; applied?: unknown } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ended: string[] = [];
  const started: Array<Record<string, unknown>> = [];
  const service = {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      if (name === 'support_triage_target') return { data: over.target === undefined ? { ref: 'SR-00001', clientId: CLIENT_A } : over.target, error: null };
      if (name === 'support_triage_claim') return { data: over.claim ?? { triageId: 'T1', clientCode: 'ACME', clientName: 'Acme Capital' }, error: null };
      if (name === 'support_triage_apply') return over.applyError ? { data: null, error: { message: over.applyError } } : { data: over.applied ?? { status: 'ANSWERED', workItemRef: null }, error: null };
      return { data: null, error: null };
    },
  } as never;
  const session = {
    sessionId: 'S1',
    expiresAt: 'soon',
    client: { rpc: async () => ({ data: requestRow, error: null }) },
    end: async () => void ended.push('S1'),
  } as unknown as AgentSession;
  let at = 0;
  const decide = over.decide ?? [{ id: 'c1', name: 'reply_to_client', input: { message_html: GOOD, summary: 'Matched the guide for Funds.', confidence: 'HIGH' } }];
  const model: AgentModel = {
    provider: 'test',
    model: 'm',
    userMessage: (text) => text,
    resultMessage: (r) => r,
    async turn() {
      at += 1;
      return { message: {}, text: '', calls: decide, stop: 'tools' };
    },
  };
  const handler = supportTriageHandler({
    service,
    env: { url: 'u', anonKey: 'k' },
    model: () => model,
    startSession: async (_s, _e, input) => (started.push(input as unknown as Record<string, unknown>), session),
    buildTools: () => ({ specs: [], run: async () => ({}) }),
  });
  const run = (clientId: string | null, payload: Record<string, unknown> = { requestId: REQUEST_ID }) =>
    handler({ id: 'J1', clientId, scheduleId: null, requestedBy: null, jobType: 'support.triage', payload, attempts: 1, maxAttempts: 2 } as never);
  return { run, calls, ended, started, turns: () => at };
}

describe('supportTriageHandler', () => {
  it('starts a session for this request in this client, applies the decision, and ends the session', async () => {
    const t = setup();
    const result = await t.run(CLIENT_A);
    expect(result).toMatchObject({ ref: 'SR-00001', outcome: 'REPLIED', status: 'ANSWERED' });
    expect(t.started).toEqual([expect.objectContaining({ clientId: CLIENT_A, requestRef: 'SR-00001' })]);
    const apply = t.calls.find((c) => c.name === 'support_triage_apply')!;
    expect(apply.args.p_triage_id).toBe('T1');
    expect((apply.args.p_decision as { outcome: string }).outcome).toBe('REPLIED');
    expect(t.ended).toEqual(['S1']);
  });

  it('refuses a run for another client than the request, and starts no session', async () => {
    const t = setup();
    await expect(t.run(CLIENT_B)).rejects.toBeInstanceOf(JobError);
    expect(t.started).toEqual([]);
    expect(t.calls.some((c) => c.name === 'support_triage_apply')).toBe(false);
  });

  it('needs a request id and a client', async () => {
    await expect(setup().run(CLIENT_A, {})).rejects.toBeInstanceOf(JobError);
    await expect(setup().run(null)).rejects.toBeInstanceOf(JobError);
  });

  it('ends the session and does not run the model when there is nothing to read', async () => {
    const t = setup({ claim: { skipped: 'Nothing new to read.' } });
    expect(await t.run(CLIENT_A)).toMatchObject({ skipped: 'Nothing new to read.' });
    expect(t.turns()).toBe(0);
    expect(t.ended).toEqual(['S1']);
  });

  it('marks the pass failed, and still ends the session, when the model gives no decision', async () => {
    const t = setup({ decide: [] });
    await expect(t.run(CLIENT_A)).rejects.toThrow();
    const fail = t.calls.find((c) => c.name === 'support_triage_fail');
    expect(fail?.args.p_triage_id).toBe('T1');
    expect(t.ended).toEqual(['S1']);
  });

  it('marks the pass failed when the database refuses the decision', async () => {
    const t = setup({ applyError: 'The support agent session is not open for this request.' });
    await expect(t.run(CLIENT_A)).rejects.toThrow(/not open/);
    expect(t.calls.some((c) => c.name === 'support_triage_fail')).toBe(true);
  });

  it('reports a decision the database skipped as skipped, with its reason', async () => {
    const t = setup({ applied: { skipped: 'The person added to the request while the agent worked; it is read again.' } });
    const result = await t.run(CLIENT_A);
    expect(result).toMatchObject({ ref: 'SR-00001', skipped: expect.stringContaining('read again') });
    expect(result).not.toHaveProperty('outcome');
    expect(t.ended).toEqual(['S1']);
  });
});

describe('openingMessage', () => {
  const view: SupportRequestView = {
    ...requestRow,
    pagePath: '/funds',
    pageTab: 'Positions',
    asOfDate: null,
    knowledgeDate: null,
    messages: [
      { authorKind: 'AGENT', authorName: 'Support agent', body: 'Which fund?', createdAt: 't1' },
      { authorKind: 'PERSON', authorName: 'Jordan Rivers', body: 'Alpha.', createdAt: 't2' },
    ],
    attachments: [],
  };

  it('puts the request between markers and counts what the agent has already asked', () => {
    const text = openingMessage(view);
    expect(text).toContain('<request>');
    expect(text).toContain('</request>');
    expect(text).toMatch(/already written to this person 1 time on this request/);
    expect(text).toContain('/funds');
  });

  it('says nothing was sent yet when it has not written', () => {
    expect(openingMessage({ ...view, messages: [] })).toMatch(/not written to this person yet/);
  });
});
