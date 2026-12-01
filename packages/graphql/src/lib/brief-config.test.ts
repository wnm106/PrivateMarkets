import { describe, expect, it } from 'vitest';
import { briefConfig, hasPersona, personaIn } from './brief-config';
import { FOCUS_AREAS, resolveFocus } from './brief-focus';
import { BRIEF_PERSONAS } from './brief-personas';

const ownPersona = {
  code: 'MANDATE_PM',
  hidden: false,
  name: 'Mandate portfolio manager',
  audience: 'a portfolio manager running client mandates against their targets',
  description: 'Allocation against targets, commitment pacing and the pipeline.',
  voice: 'Lead with any sleeve outside its band.',
  windowDays: 7,
  domains: ['FUND', 'POSITION', 'DEAL'],
  themes: [{ label: 'Allocation', domains: ['FUND'], ask: 'Each sleeve against its minimum, target and maximum.' }],
  focus: [{ area: 'TARGETS', pinned: true }, { area: 'RETURNS' }],
  displayOrder: 1,
};

const ownArea = {
  code: 'TARGETS',
  hidden: false,
  name: 'Allocation against targets',
  description: 'Each sleeve against its band.',
  surfaceTabs: ['allocation'],
  sections: [],
  domains: ['FUND'],
  minChangePct: 2,
  minChangePoints: 0.5,
  compare: ['WINDOW', 'QUARTER'],
  passes: [],
  displayOrder: 1,
};

describe('briefConfig', () => {
  it('is the shipped set when the client has no rows', () => {
    for (const rows of [null, undefined, {}, { personas: [], focusAreas: [] }]) {
      const config = briefConfig(rows);
      expect(config.personas).toEqual(Object.values(BRIEF_PERSONAS));
      expect(config.focusAreas).toEqual(FOCUS_AREAS);
      expect(config.defaultPersona).toBe('EXECUTIVE');
      expect(config.problems).toEqual([]);
    }
    // The same objects, so the brief's prompt is unchanged for a client with no rows.
    expect(personaIn(briefConfig(null), 'PORTFOLIO_MANAGER')).toBe(BRIEF_PERSONAS.PORTFOLIO_MANAGER);
  });

  it('adds a client persona and area after the shipped ones', () => {
    const config = briefConfig({ personas: [ownPersona], focusAreas: [ownArea] });
    expect(config.personas.map((p) => p.code)).toEqual([...Object.keys(BRIEF_PERSONAS), 'MANDATE_PM']);
    expect(config.personaOrigin.MANDATE_PM).toBe('ADDED');
    expect(config.focusAreas.TARGETS).toMatchObject({ name: 'Allocation against targets', surfaceTabs: ['allocation'], passes: [] });
    expect(personaIn(config, 'mandate_pm').themes[0].label).toBe('Allocation');
    // The persona's own area turns on, pinned, with the area's thresholds.
    const choices = resolveFocus(personaIn(config, 'MANDATE_PM').focus, null, config.focusAreas);
    expect(choices.find((c) => c.area.code === 'TARGETS')).toMatchObject({ enabled: true, pinned: true, minChangePct: 2 });
  });

  it('replaces a shipped persona in its place, and hides one', () => {
    const config = briefConfig({
      personas: [
        { ...ownPersona, code: 'RISK', name: 'Mandate compliance' },
        { code: 'INVESTOR_RELATIONS', hidden: true },
      ],
    });
    expect(config.personas.map((p) => p.code)).toEqual(['EXECUTIVE', 'PORTFOLIO_MANAGER', 'RISK', 'OPERATIONS']);
    expect(personaIn(config, 'RISK').name).toBe('Mandate compliance');
    expect(config.personaOrigin.RISK).toBe('REPLACED');
    expect(hasPersona(config, 'INVESTOR_RELATIONS')).toBe(false);
    // A person who chose a hidden persona gets the client's default.
    expect(personaIn(config, 'INVESTOR_RELATIONS').code).toBe('EXECUTIVE');
  });

  it('hides a focus area, and a persona or person turning it on does not bring it back', () => {
    const config = briefConfig({ focusAreas: [{ code: 'CLO_DRIFT', hidden: true }] });
    expect(config.focusAreas.CLO_DRIFT).toBeUndefined();
    const choices = resolveFocus(BRIEF_PERSONAS.PORTFOLIO_MANAGER.focus, [{ areaCode: 'CLO_DRIFT', enabled: true, pinned: true, minChangePct: null, minChangePoints: null }], config.focusAreas);
    expect(choices.some((c) => c.area.code === 'CLO_DRIFT')).toBe(false);
  });

  it('passes over a malformed row and keeps the shipped definition', () => {
    const config = briefConfig({
      personas: [{ ...ownPersona, code: 'RISK', windowDays: 3 }, { ...ownPersona, code: 'NEW_ONE', themes: [{ label: 'x' }] }, { ...ownPersona, code: 'bad code' }],
      focusAreas: [{ ...ownArea, code: 'CREDIT', passes: ['SOMETHING'] }, { ...ownArea, code: 'X_AREA', compare: ['MONTH'] }],
    });
    expect(personaIn(config, 'RISK')).toBe(BRIEF_PERSONAS.RISK);
    expect(hasPersona(config, 'NEW_ONE')).toBe(false);
    expect(config.focusAreas.CREDIT).toBe(FOCUS_AREAS.CREDIT);
    expect(config.focusAreas.X_AREA).toBeUndefined();
    expect(config.problems).toHaveLength(4);
  });

  it('keeps one persona when the client hid them all', () => {
    const config = briefConfig({ personas: Object.keys(BRIEF_PERSONAS).map((code) => ({ code, hidden: true })) });
    expect(config.personas.map((p) => p.code)).toEqual(['EXECUTIVE']);
    const own = briefConfig({ personas: [...Object.keys(BRIEF_PERSONAS).map((code) => ({ code, hidden: true })), ownPersona] });
    expect(own.personas.map((p) => p.code)).toEqual(['MANDATE_PM']);
    expect(own.defaultPersona).toBe('MANDATE_PM');
  });

  it('reads thresholds the database returns as text', () => {
    const config = briefConfig({ focusAreas: [{ ...ownArea, minChangePct: '2.5', minChangePoints: '0.25' }] });
    expect(config.focusAreas.TARGETS).toMatchObject({ minChangePct: 2.5, minChangePoints: 0.25 });
  });

  it('turns on the borrower financials pass from the area, not its code', () => {
    expect(FOCUS_AREAS.CREDIT.passes).toEqual(['BORROWER_FINANCIALS']);
    const config = briefConfig({ focusAreas: [{ ...ownArea, passes: ['BORROWER_FINANCIALS'] }] });
    expect(config.focusAreas.TARGETS.passes).toEqual(['BORROWER_FINANCIALS']);
  });
});
