import { describe, expect, it } from 'vitest';
import { assistantResolvers } from './assistant';

type Rpc = (name: string, args?: unknown) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;

function context(rpc: Rpc) {
  return { supabase: { rpc } } as never;
}

const settings = (persona: string | null) => ({ is_enabled: true, preset: 'WEEKDAY_MORNING', timezone: 'UTC', morning_hour: 7, follow_count: 0, brief_persona: persona, brief_persona_source: persona ? 'PERSON' : 'DEFAULT', brief_window_days: null });

const own = {
  personas: [
    {
      code: 'MANDATE_PM', hidden: false, name: 'Mandate PM', audience: 'a mandate PM', description: 'Allocation against targets.', voice: 'Lead with bands.', windowDays: 7,
      domains: ['FUND'], themes: [{ label: 'Allocation', domains: ['FUND'], ask: 'Each sleeve against its band.' }], focus: [{ area: 'TARGETS', pinned: true }],
    },
    { code: 'RISK', hidden: true },
  ],
  focusAreas: [
    { code: 'TARGETS', hidden: false, name: 'Allocation against targets', description: 'Each sleeve against its band.', surfaceTabs: ['allocation'], sections: [], domains: ['FUND'], minChangePct: 2, minChangePoints: 0.5, compare: ['WINDOW'], passes: [] },
  ],
};

describe('brief configuration in the assistant resolvers', () => {
  it('uses the shipped set while the database has no assistant_brief_config', async () => {
    const rpc: Rpc = async (name) =>
      name === 'assistant_brief_config' ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } } : { data: settings('RISK'), error: null };
    const personas = (await assistantResolvers.Query.briefPersonas(null, null, context(rpc))) as Array<{ code: string; origin: string }>;
    expect(personas.map((p) => p.code)).toEqual(['EXECUTIVE', 'PORTFOLIO_MANAGER', 'INVESTOR_RELATIONS', 'RISK', 'OPERATIONS']);
    expect(personas.every((p) => p.origin === 'SHIPPED')).toBe(true);
    const read = await assistantResolvers.Query.assistantSettings(null, null, context(rpc));
    expect(read.briefPersona).toBe('RISK');
  });

  it('offers, keeps and saves a client persona, and refuses a hidden one', async () => {
    const saved: unknown[] = [];
    const rpc: Rpc = async (name, args) => {
      if (name === 'assistant_brief_config') return { data: own, error: null };
      if (name === 'assistant_brief_persona_save') {
        saved.push(args);
        return { data: settings('MANDATE_PM'), error: null };
      }
      if (name === 'assistant_brief_focus_list') return { data: [], error: null };
      return { data: settings('MANDATE_PM'), error: null };
    };
    const personas = (await assistantResolvers.Query.briefPersonas(null, null, context(rpc))) as Array<{ code: string; origin: string }>;
    expect(personas.map((p) => p.code)).toEqual(['EXECUTIVE', 'PORTFOLIO_MANAGER', 'INVESTOR_RELATIONS', 'OPERATIONS', 'MANDATE_PM']);
    expect(personas.at(-1)?.origin).toBe('ADDED');

    // A client persona is not read back as the default.
    expect((await assistantResolvers.Query.assistantSettings(null, null, context(rpc))).briefPersona).toBe('MANDATE_PM');

    const ok = await assistantResolvers.Mutation.saveBriefPersona(null, { persona: 'mandate_pm' }, context(rpc));
    expect(ok.errors).toEqual([]);
    expect(saved).toEqual([{ p_persona: 'MANDATE_PM', p_window_days: null }]);
    const hidden = await assistantResolvers.Mutation.saveBriefPersona(null, { persona: 'RISK' }, context(rpc));
    expect(hidden.errors[0]?.field).toBe('persona');

    // The client's own area is listed, on and pinned from the persona.
    const focus = (await assistantResolvers.Query.briefFocus(null, null, context(rpc))) as Array<{ code: string; enabled: boolean; pinned: boolean }>;
    expect(focus[0]).toMatchObject({ code: 'TARGETS', enabled: true, pinned: true });
    const area = await assistantResolvers.Mutation.saveBriefFocus(null, { areas: [{ code: 'NOT_HERE', enabled: true, pinned: false }] }, context(rpc));
    expect(area.errors[0]?.message).toMatch(/not a focus area/);
  });
});
