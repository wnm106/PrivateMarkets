import type Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeModel, explain } from './claude';

describe('explain', () => {
  it('says to set a key and retry when the worker has none', () => {
    const error = new Error('Could not resolve authentication method. Expected one of apiKey, authToken, credentials, config, or profile to be set.');
    expect(explain(error).message).toBe('No Anthropic key is set where the worker runs. Set ANTHROPIC_API_KEY for the worker, then retry the run: it continues from this step.');
  });

  it('passes any other error through as it is', () => {
    const error = new Error('Something else');
    expect(explain(error)).toBe(error);
  });
});

describe('claudeModel', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A client that records each request and answers with an empty turn. */
  function recording() {
    const sent: Array<Record<string, unknown>> = [];
    const client = {
      beta: {
        messages: {
          create: async (body: Record<string, unknown>) => {
            sent.push(body);
            return { model: body.model, content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } };
          },
        },
      },
    } as unknown as Anthropic;
    return { client, sent };
  }

  it('runs a step that names nothing on the worker settings', async () => {
    vi.stubEnv('WORKFLOW_AGENT_MODEL', '');
    vi.stubEnv('WORKFLOW_AGENT_EFFORT', '');
    const { client, sent } = recording();
    const model = claudeModel(client);
    expect(model.model).toBe('claude-opus-5-5');
    await model.turn('system', [], [model.userMessage('task')]);
    expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'high' }, fallbacks: 'default', thinking: { type: 'adaptive' } });

    vi.stubEnv('WORKFLOW_AGENT_MODEL', 'claude-sonnet-5-5');
    vi.stubEnv('WORKFLOW_AGENT_EFFORT', 'medium');
    const set = claudeModel(client);
    await set.turn('system', [], [set.userMessage('task')]);
    expect(sent[1]).toMatchObject({ model: 'claude-sonnet-5-5', output_config: { effort: 'medium' } });
  });

  it('runs a step on the model and effort it chose, over the worker settings', async () => {
    vi.stubEnv('WORKFLOW_AGENT_MODEL', 'claude-opus-5-5');
    vi.stubEnv('WORKFLOW_AGENT_EFFORT', 'high');
    const { client, sent } = recording();
    const model = claudeModel(client, { model: 'claude-sonnet-5-5', effort: 'low' });
    expect(model.model).toBe('claude-sonnet-5-5');
    const turn = await model.turn('system', [], [model.userMessage('task')]);
    expect(turn).toMatchObject({ text: 'Done.', stop: 'end' });
    expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', output_config: { effort: 'low' }, fallbacks: 'default' });
  });

  it('asks for no fallback on Haiku, which has none', async () => {
    const { client, sent } = recording();
    const model = claudeModel(client, { model: 'claude-haiku-5-5' });
    await model.turn('system', [], [model.userMessage('task')]);
    expect(sent[0].model).toBe('claude-haiku-5-5');
    expect(sent[0]).not.toHaveProperty('fallbacks');
    expect(sent[0]).not.toHaveProperty('betas');
  });

  it('keeps the same tools on every turn', () => {
    expect(claudeModel(recording().client).fixedTools).toBe(true);
  });
});
