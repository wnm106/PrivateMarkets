import { describe, expect, it } from 'vitest';
import { parseBrief, renderBrief, type BriefDoc } from '@tapestrai/graphql/src/lib/brief-format';
import { assistantBriefHandler } from './assistant';
import { WRITE_BRIEF, listedBrief, writeBrief, type BriefRequest, type BriefWriterDeps } from './brief-writer';
import type { AgentModel, ModelTurn } from './workflow/agent';

const follow = { id: 'f1', subjectType: 'ENTITY', subjectId: 'fund-1', subjectCode: null, label: 'Meridian Direct Lending IV' };
const alerts = { id: 'f2', subjectType: 'KIND', subjectId: null, subjectCode: 'FEED_FAILED', label: 'Files that failed' };

const request = (overrides: Partial<BriefRequest> = {}): BriefRequest => ({
  actor: { userId: 'user-1', clientId: 'client-a' },
  follows: [follow, alerts],
  events: [],
  truncated: false,
  now: new Date('2026-11-28T07:00:00Z'),
  ...overrides,
});

function scripted(turns: Array<Partial<ModelTurn>>): { model: AgentModel; seen: unknown[][] } {
  const seen: unknown[][] = [];
  let index = 0;
  return {
    seen,
    model: {
      provider: 'fake',
      model: 'fake',
      userMessage: (text) => ({ role: 'user', text }),
      resultMessage: (results) => ({ role: 'user', results: results.map((result) => result.content) }),
      async turn(_system, _tools, messages) {
        seen.push([...messages]);
        const next = turns[Math.min(index, turns.length - 1)];
        index += 1;
        return { message: { role: 'assistant' }, text: '', calls: [], stop: 'end', ...next } as ModelTurn;
      },
    },
  };
}

const tools = (calls: string[] = []): BriefWriterDeps['tools'] => ({
  specs: () => [
    { name: 'get_entity', description: '', inputSchema: {} },
    { name: 'query_data', description: '', inputSchema: {} },
    { name: 'update_entity', description: '', inputSchema: {} },
  ],
  async run(name) {
    calls.push(name);
    if (name === 'get_entity') return { entity: { domain_code: 'FUND', entity_name: 'Meridian Direct Lending IV' } };
    return { rows: [{ nav: 412_000_000 }] };
  },
});

const finished = {
  overview: 'NAV is up and one file failed overnight.',
  topics: [
    {
      followIds: ['f1'],
      title: 'Meridian Direct Lending IV',
      kind: 'Fund',
      status: 'WATCH',
      headline: 'NAV $412.0m, up 1.8% on the quarter.',
      points: ['Called 64% of commitments.', 'One soft breach on single-name concentration.'],
      detail: '### Why it matters\nConcentration sits at 9.6% against a 10% limit.',
    },
  ],
};

describe('the brief format', () => {
  it('reads back what it writes', () => {
    const doc: BriefDoc = {
      overview: 'Two things need you today.',
      topics: [
        { title: 'Fund A', kind: 'Fund', status: 'ACTION', href: '/funds/1', headline: 'A NAV break of $1.2m.', points: ['Break is in cash.', 'Admin pack due Monday.'], detail: '### Detail\nMore here.\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
        { title: 'Data operations', kind: 'Data operations', status: 'QUIET', href: null, headline: 'All files loaded.', points: [], detail: '' },
      ],
    };
    expect(parseBrief(renderBrief(doc))).toEqual(doc);
  });

  it('keeps a model heading from starting a new topic, and drops links that leave the app', () => {
    const text = renderBrief({ overview: '## Not a topic\nText', topics: [{ title: 'T', kind: 'Fund', status: 'ON_TRACK', href: 'https://elsewhere.example', headline: 'H', points: [], detail: '## Nor this' }] });
    const doc = parseBrief(text);
    expect(doc.topics).toHaveLength(1);
    expect(doc.topics[0].href).toBeNull();
    expect(doc.overview).toBe('### Not a topic\nText');
  });

  it('treats an older brief as all overview', () => {
    expect(parseBrief('One thing you follow changed.\n\n- NAV pack loaded.')).toEqual({ overview: 'One thing you follow changed.\n\n- NAV pack loaded.', topics: [] });
  });
});

describe('writeBrief', () => {
  it('reads the followed records as the person, then returns the analyst topics linked to their pages', async () => {
    const calls: string[] = [];
    const { model, seen } = scripted([
      { calls: [{ id: 'c1', name: 'query_data', input: {} }, { id: 'c2', name: 'update_entity', input: {} }], stop: 'tools' },
      { calls: [{ id: 'c3', name: WRITE_BRIEF, input: finished }], stop: 'tools' },
    ]);
    const written = await writeBrief(request(), { tools: tools(calls), model: () => model });
    expect(written.analysed).toBe(true);
    expect(written.doc.topics.find((topic) => topic.title === 'Meridian Direct Lending IV')).toMatchObject({ status: 'WATCH', href: '/funds/fund-1' });
    // The snapshot and the change scan first, then only read tools: the write tool is refused.
    expect(calls).toContain('get_entity');
    expect(calls).not.toContain('update_entity');
    expect(JSON.stringify(seen[1])).toMatch(/not available for the brief/);
  });

  it('links a topic that names the record id, or only its title', async () => {
    const loose = { overview: 'x', topics: [{ ...finished.topics[0], followIds: ['fund-1'] }, { ...finished.topics[0], followIds: [] }] };
    const { model } = scripted([{ calls: [{ id: 'c1', name: WRITE_BRIEF, input: loose }], stop: 'tools' }]);
    const written = await writeBrief(request(), { tools: tools(), model: () => model });
    expect(written.doc.topics.filter((topic) => topic.title === 'Meridian Direct Lending IV').map((topic) => topic.href)).toEqual(['/funds/fund-1', '/funds/fund-1']);
  });

  it('nudges a model that answers in prose', async () => {
    const { model, seen } = scripted([{ text: 'Here is your brief…' }, { calls: [{ id: 'c1', name: WRITE_BRIEF, input: finished }], stop: 'tools' }]);
    const written = await writeBrief(request(), { tools: tools(), model: () => model });
    expect(written.analysed).toBe(true);
    expect(JSON.stringify(seen[1])).toMatch(/Call write_brief/);
  });

  it('lists the changes by topic, and says why, when the model fails', async () => {
    const failing: AgentModel = { ...scripted([]).model, turn: async () => Promise.reject(new Error('No Anthropic key is set where the worker runs.')) };
    const events = [{ id: 'e1', kind: 'FEED_FAILED', summary: 'NAV pack failed: bad header.', occurredAt: '2026-11-28T05:00:00Z' }];
    const written = await writeBrief(request({ events }), { tools: tools(), model: () => failing });
    expect(written.analysed).toBe(false);
    expect(written.doc.overview).toMatch(/No analysis was written today: No Anthropic key/);
    expect(written.doc.topics.find((topic) => topic.title === 'Files that failed')?.points[0]).toMatch(/NAV pack failed/);
  });

  it('puts events nobody follows under other changes', () => {
    const doc = listedBrief(request({ follows: [follow], events: [{ id: 'e9', summary: 'Something else.', occurredAt: '2026-11-28T05:00:00Z' }] }), null);
    expect(doc.topics.map((topic) => topic.title)).toEqual(['Meridian Direct Lending IV', 'Other changes']);
  });
});

describe('the brief job with a writer', () => {
  it('sends a standing brief when nothing changed, naming no events', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const supabase = {
      async rpc(fn: string, args: Record<string, unknown>) {
        rpcCalls.push({ fn, args });
        if (fn === 'job_run_assistant_collect') return { data: { events: [], truncated: false, follows: [follow] }, error: null };
        if (fn === 'job_run_assistant_commit') return { data: { delivered: true, events: 0, conversationId: 'conv-1' }, error: null };
        return { data: null, error: { message: `unexpected ${fn}` } };
      },
    };
    const { model } = scripted([{ calls: [{ id: 'c1', name: WRITE_BRIEF, input: finished }], stop: 'tools' }]);
    const handler = assistantBriefHandler(supabase as never, { tools: tools(), model: () => model });
    const result = await handler({ id: 'r', clientId: 'client-a', scheduleId: null, requestedBy: 'user-1', jobType: 'assistant.brief', payload: {}, attempts: 1, maxAttempts: 3 });
    expect(result).toMatchObject({ delivered: true, analysed: true });
    const commit = rpcCalls.find((call) => call.fn === 'job_run_assistant_commit');
    expect(commit?.args.p_event_ids).toEqual([]);
    expect(parseBrief(commit?.args.p_content as string).topics.find((topic) => topic.title === 'Meridian Direct Lending IV')?.headline).toBe('NAV $412.0m, up 1.8% on the quarter.');
  });
});

describe('a brief the model could not write', () => {
  const supabase = () => ({
    async rpc(fn: string) {
      if (fn === 'job_run_assistant_collect') return { data: { events: [], follows: [follow] }, error: null };
      if (fn === 'job_run_assistant_commit') return { data: { delivered: true, events: 0, conversationId: 'c' }, error: null };
      return { data: null, error: null };
    },
  });
  const down: AgentModel = { ...scripted([]).model, turn: async () => Promise.reject(new Error('The model could not be reached.')) };
  const run = (attempts: number) => ({ id: 'r', clientId: 'client-a', scheduleId: null, requestedBy: 'user-1', jobType: 'assistant.brief', payload: {}, attempts, maxAttempts: 3 });

  it('is tried again while attempts remain, and sent as a plain list on the last', async () => {
    const handler = assistantBriefHandler(supabase() as never, { tools: tools(), model: () => down });
    await expect(handler(run(1))).rejects.toThrow(/trying again/);
    await expect(handler(run(3))).resolves.toMatchObject({ delivered: true, analysed: false });
  });
});
