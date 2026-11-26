import { describe, expect, it } from 'vitest';
import { asGraph, validateGraph } from './workflow-graph';
import { WORKFLOW_MODELS, modelProblems, refusalFallback, stepModel, workflowModel } from './workflow-models';
import { WORKFLOW_TEMPLATES } from './workflow-templates';

describe('stepModel', () => {
  it('runs a step that names nothing on the worker default for its provider', () => {
    expect(stepModel({})).toEqual({ provider: 'claude', model: null, effort: null });
    expect(stepModel({ provider: 'gemini', model: '' })).toEqual({ provider: 'gemini', model: null, effort: null });
    // A provider nobody knows is Claude, as it was before a step could name a model.
    expect(stepModel({ provider: 'other' }).provider).toBe('claude');
  });

  it('runs a step on the model it names, at the effort it sets', () => {
    expect(stepModel({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'low' })).toEqual({ provider: 'claude', model: 'claude-haiku-5-5', effort: 'low' });
    expect(stepModel({ model: ' claude-sonnet-5-5 ', effort: 'XHIGH' })).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5', effort: 'xhigh' });
    expect(stepModel({ model: 'claude-opus-5-5', effort: 'hardest' }).effort).toBeNull();
  });

  it('takes the provider from the model, whatever the provider setting says', () => {
    expect(stepModel({ provider: 'claude', model: 'gemini-3.8-flash' }).provider).toBe('gemini');
    expect(stepModel({ provider: 'gemini', model: 'claude-opus-5-5' }).provider).toBe('claude');
  });

  it('drops an effort the model does not take', () => {
    expect(stepModel({ model: 'gemini-3.8-flash', effort: 'high' }).effort).toBeNull();
    expect(stepModel({ provider: 'gemini', effort: 'high' }).effort).toBeNull();
  });
});

describe('the models a step can choose', () => {
  it('has one entry per id, each with a provider', () => {
    const ids = WORKFLOW_MODELS.map((model) => model.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(workflowModel('claude-fable-5-2')?.label).toBe('Claude Fable 5.2');
    expect(workflowModel('claude-opus-9')).toBeNull();
    expect(workflowModel(undefined)).toBeNull();
  });

  it('asks for a fallback only where the provider gives one', () => {
    expect(refusalFallback('claude-opus-5-5')).toBe(true);
    expect(refusalFallback('claude-sonnet-5-5')).toBe(true);
    expect(refusalFallback('claude-haiku-5-5')).toBe(false);
    // A model set on the worker that is not on the list goes by its name.
    expect(refusalFallback('claude-opus-4-8')).toBe(true);
    expect(refusalFallback('claude-haiku-4-5')).toBe(false);
    expect(refusalFallback('gemini-3.8-flash')).toBe(false);
  });
});

describe('modelProblems', () => {
  it('passes a blank choice and every listed model', () => {
    expect(modelProblems({})).toEqual([]);
    expect(modelProblems({ provider: 'claude', model: '', effort: '' })).toEqual([]);
    for (const model of WORKFLOW_MODELS) expect(modelProblems({ provider: model.provider, model: model.id, effort: 'medium' })).toEqual([]);
  });

  it('names a model, a provider or an effort that does not exist', () => {
    expect(modelProblems({ model: 'claude-opus-55' })[0]).toMatch(/"claude-opus-55" is not a model this step can run on/);
    expect(modelProblems({ provider: 'openai' })[0]).toMatch(/"openai" is not a model provider/);
    expect(modelProblems({ effort: 'hardest' })[0]).toMatch(/"hardest" is not a thinking effort/);
  });

  it('stops a workflow with a misspelt model being published', () => {
    const graph = asGraph(JSON.parse(JSON.stringify(WORKFLOW_TEMPLATES.find((template) => template.code === 'DATA_CLEANUP')!.graph)));
    const agent = graph.nodes.find((node) => node.type === 'agent')!;
    agent.config = { ...agent.config, model: 'claude-haiku-5-5', effort: 'low' };
    expect(validateGraph(graph)).toEqual([]);
    agent.config = { ...agent.config, model: 'claude-haiku-55' };
    expect(validateGraph(graph).map((problem) => problem.nodeId)).toEqual([agent.id]);
  });
});
