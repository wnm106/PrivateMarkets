import { describe, expect, it } from 'vitest';
import {
  completeAssistantTurn,
  draftReady,
  emptySkillState,
  ingestUserTurn,
  skillById,
  skillPhase,
  skillSystemAddendum,
  type SkillState,
} from './chat-skills';

const dashboard = skillById('design-dashboard')!;
const entity = skillById('create-entity')!;

function anchored(): SkillState {
  const state = emptySkillState(dashboard);
  state.slots.anchor = { status: 'resolved', value: 'COMPANY' };
  state.discoveries = ['get_template_metadata', 'get_relationship_types', 'find_sample_entities'];
  return state;
}

const proposal = '```json\n{"dashboardName":"Credit watch","htmlTemplate":"<div></div>","dataQueries":[]}\n```';

describe('draft-first dashboards', () => {
  it('drafts once the anchor is settled and the data model is checked', () => {
    const state = anchored();
    expect(draftReady(dashboard, state)).toBe(true);
    expect(skillPhase(dashboard, state)).toBe('draft');
    const addendum = skillSystemAddendum(dashboard, state);
    expect(addendum).toContain('Draft first');
    expect(addendum).toContain('class="x-primary"');
  });

  it('keeps interviewing until the anchor and discovery are done', () => {
    const noAnchor = anchored();
    noAnchor.slots.anchor = { status: 'stated', value: 'companies' };
    expect(skillPhase(dashboard, noAnchor)).toBe('guided');
    const noDiscovery = anchored();
    noDiscovery.discoveries = [];
    expect(skillPhase(dashboard, noDiscovery)).toBe('guided');
  });

  it('shows the draft proposal and does not force a question onto it', () => {
    const turn = completeAssistantTurn(
      dashboard,
      anchored(),
      `Here is a first draft.\n${proposal}\n\`\`\`skill\n{"updates":[{"id":"audience","status":"stated","value":"Portfolio monitoring team","assumption":"They read it each quarter."}]}\n\`\`\``,
      ['preview_data_queries'],
      'companies, credit trends',
    );
    expect(turn.view.phase).toBe('draft');
    expect(turn.text).toContain('dashboardName');
    expect(turn.text).not.toContain('```skill');
    expect(turn.text).not.toContain('Who opens this');
  });

  it('holds the draft back until its queries were previewed', () => {
    const turn = completeAssistantTurn(dashboard, anchored(), `Draft.\n${proposal}`, [], 'companies');
    expect(turn.text).not.toContain('dashboardName');
  });

  it('accepts the assumptions when the user says the draft looks good', () => {
    const state = anchored();
    for (const slot of dashboard.slots) {
      if (slot.id === 'anchor' || slot.id === 'specAccepted') continue;
      state.slots[slot.id] = { status: 'stated', value: slot.label, assumption: 'Assumed for the draft.' };
    }
    state.discoveries.push('preview_data_queries');
    const accepted = ingestUserTurn(dashboard, state, 'looks good');
    expect(accepted.slots.specAccepted.status).toBe('confirmed');
    expect(skillPhase(dashboard, accepted)).toBe('apply');
  });

  it('leaves interview-first skills as they were', () => {
    const state = emptySkillState(entity);
    state.slots.domain = { status: 'resolved', value: 'FUND' };
    state.discoveries = ['list_domain_types', 'search_attributes', 'get_relationship_types', 'get_template_metadata'];
    expect(draftReady(entity, state)).toBe(false);
    expect(skillPhase(entity, state)).toBe('guided');
  });
});
