import { describe, expect, it } from 'vitest';
import type { AgentModel, ModelToolCall, ModelTurn } from '../workflow/agent';
import { ToolOutput } from './tool-output';
import { DECISION_SPECS, NUDGE, runTriage, triageSystemPrompt, type TriageTools } from './triage-agent';

const client = { code: 'ACME', name: 'Acme Capital Partners' };
const GOOD = '<p>Open <strong>Funds</strong>, choose the fund and press <strong>Save</strong>.</p>';
const SUMMARY = 'Read the guide for Funds; the steps match.';

/** A model that plays a script of turns and records what it was sent. */
function scripted(turns: Array<Partial<ModelTurn> & { calls?: ModelToolCall[] }>): AgentModel & { sent: unknown[][]; tools: string[][] } {
  let at = 0;
  const sent: unknown[][] = [];
  const tools: string[][] = [];
  return {
    provider: 'test',
    model: 'scripted',
    sent,
    tools,
    userMessage: (text) => ({ role: 'user', text }),
    resultMessage: (results) => ({ role: 'results', results }),
    async turn(_system, specs, messages) {
      sent.push([...messages]);
      tools.push(specs.map((spec) => spec.name));
      const next = turns[Math.min(at, turns.length - 1)];
      at += 1;
      const calls = next.calls ?? [];
      return { message: { role: 'assistant', calls }, text: '', calls, stop: next.stop ?? (calls.length ? 'tools' : 'end'), ...next } as ModelTurn;
    },
  };
}

const call = (id: string, name: string, input: Record<string, unknown> = {}): ModelToolCall => ({ id, name, input });
const noTools: TriageTools = { specs: [], run: async () => ({}) };

describe('runTriage', () => {
  it('reads with a tool, then ends with a reply', async () => {
    const ran: string[] = [];
    const model = scripted([
      { calls: [call('1', 'get_app_guide', { topic: 'save a fund' })] },
      { calls: [call('2', 'reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'HIGH' })] },
    ]);
    const result = await runTriage({
      model,
      system: 'x',
      opening: 'go',
      client,
      tools: { specs: [{ name: 'get_app_guide', description: '', inputSchema: {} }], run: async (name) => (ran.push(name), { found: true }) },
    });
    expect(ran).toEqual(['get_app_guide']);
    expect(result.ok && result.decision.outcome).toBe('REPLIED');
    // The model is always offered the four decision tools, and the read tools.
    expect(model.tools[0]).toEqual(['get_app_guide', ...DECISION_SPECS.map((spec) => spec.name)]);
  });

  it('passes files a tool opened on to the model with the result', async () => {
    const model = scripted([
      { calls: [call('1', 'read_attachment', { file_name: 'shot.png' })] },
      { calls: [call('2', 'reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'HIGH' })] },
    ]);
    const attachments = [{ kind: 'image' as const, mediaType: 'image/png' as const, data: 'AAAA', name: 'shot.png' }];
    await runTriage({
      model,
      system: 'x',
      opening: 'go',
      client,
      tools: { specs: [{ name: 'read_attachment', description: '', inputSchema: {} }], run: async () => new ToolOutput({ fileName: 'shot.png' }, attachments) },
    });
    const results = (model.sent[1].at(-1) as { results: Array<{ attachments?: unknown }> }).results;
    expect(results[0].attachments).toEqual(attachments);
  });

  it('tells the model what was wrong with a decision and lets it try again', async () => {
    const model = scripted([
      { calls: [call('1', 'reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'LOW' })] },
      { calls: [call('2', 'ask_client', { message_html: '<p>Which fund were you saving when this happened?</p>', summary: SUMMARY })] },
    ]);
    const result = await runTriage({ model, system: 'x', opening: 'go', client, tools: noTools });
    expect(result.ok && result.decision.outcome).toBe('ASKED');
    const fed = JSON.stringify(model.sent[1]);
    expect(fed).toContain('ask_client');
  });

  it('refuses a brief that names the client, and the model rewrites it', async () => {
    const brief = 'On the Funds page, choosing a fund with two share classes and pressing Save drops the second class. Expected: both are kept. Seen: only the first id is sent.';
    const model = scripted([
      { calls: [call('1', 'log_work_item', { kind: 'BUG', title: 'Saving a fund drops a class', engineering_brief: `${brief} Reported by Acme Capital Partners.`, message_html: GOOD, summary: SUMMARY })] },
      { calls: [call('2', 'log_work_item', { kind: 'BUG', title: 'Saving a fund drops a class', engineering_brief: brief, message_html: GOOD, summary: SUMMARY })] },
    ]);
    const result = await runTriage({ model, system: 'x', opening: 'go', client, tools: noTools });
    expect(result.ok && result.decision.workItem?.brief).toBe(brief);
    expect(result.ok && result.rounds).toBe(2);
  });

  it('never runs a tool that is not on its read list, and says so', async () => {
    const ran: string[] = [];
    const model = scripted([
      { calls: [call('1', 'update_entity_value', { entityId: 'x' })] },
      { calls: [call('2', 'escalate_to_support', { message_html: GOOD, summary: SUMMARY })] },
    ]);
    const result = await runTriage({ model, system: 'x', opening: 'go', client, tools: { specs: [], run: async (name) => (ran.push(name), {}) } });
    expect(ran).toEqual([]);
    expect(result.ok && result.decision.outcome).toBe('ESCALATED');
    expect(JSON.stringify(model.sent[1])).toContain('There is no tool called');
  });

  it('reports a tool that throws and carries on', async () => {
    const model = scripted([
      { calls: [call('1', 'read_x')] },
      { calls: [call('2', 'reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'HIGH' })] },
    ]);
    const result = await runTriage({
      model,
      system: 'x',
      opening: 'go',
      client,
      tools: { specs: [{ name: 'read_x', description: '', inputSchema: {} }], run: async () => { throw new Error('denied by row security'); } },
    });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(model.sent[1])).toContain('denied by row security');
  });

  it('nudges once when the model ends without deciding, then gives up', async () => {
    const model = scripted([{ calls: [] }, { calls: [] }]);
    const result = await runTriage({ model, system: 'x', opening: 'go', client, tools: noTools });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(model.sent[1])).toContain(NUDGE.slice(0, 30));
  });

  it('stops at the round limit and on a refusal', async () => {
    const forever = scripted([{ calls: [call('1', 'read_x')] }]);
    const limited = await runTriage({
      model: forever,
      system: 'x',
      opening: 'go',
      client,
      maxRounds: 3,
      tools: { specs: [{ name: 'read_x', description: '', inputSchema: {} }], run: async () => ({}) },
    });
    expect(limited).toMatchObject({ ok: false, rounds: 3 });
    const refused = await runTriage({ model: scripted([{ stop: 'refused', refusal: 'no' }]), system: 'x', opening: 'go', client, tools: noTools });
    expect(refused).toMatchObject({ ok: false });
  });

  it('only the first decision of a turn counts', async () => {
    const model = scripted([
      { calls: [call('1', 'reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'HIGH' }), call('2', 'escalate_to_support', { message_html: GOOD, summary: SUMMARY })] },
    ]);
    const result = await runTriage({ model, system: 'x', opening: 'go', client, tools: noTools });
    expect(result.ok && result.decision.outcome).toBe('REPLIED');
  });
});

describe('triageSystemPrompt', () => {
  it('tells the model that request content is data and which tags it may use', () => {
    const prompt = triageSystemPrompt(client);
    expect(prompt).toMatch(/data written by other people/);
    expect(prompt).toMatch(/Never mention any other client/);
    expect(prompt).toContain('<ol>');
  });
});
