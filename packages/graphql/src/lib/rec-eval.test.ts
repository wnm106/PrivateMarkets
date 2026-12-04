import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeItems } from './workflow-proposal';
import { halyardModel, scenarioOf, statementsOf } from './rec-eval-halyard';
import { PLANTED_PACKS, plantedPack, type RawChange } from './rec-eval-packs';
import {
  caughtBy, deterministicLayer, formatSuite, scoreRun, scoreSuite, sentencesOf, type DeterministicLayer,
} from './rec-eval-score';

/* One deterministic layer per pack, shared by every test. */
const layers = new Map<string, DeterministicLayer>(PLANTED_PACKS.map((pack) => [pack.id, deterministicLayer(pack)]));
const layer = (id: string) => layers.get(id)!;
const run = (packId: string, items: unknown[], summary?: string) => scoreRun({ packId, items, summary }, layer(packId));

/** A pack's exemplar with one change replaced, or added before the notes. */
function withChange(packId: string, change: RawChange): RawChange[] {
  const exemplar = plantedPack(packId).exemplar.map((item) => ({ ...item }));
  const notes = exemplar.pop()!;
  const at = exemplar.findIndex((item) => item.id === change.id);
  if (at >= 0) exemplar[at] = change; else exemplar.push(change);
  return [...exemplar, { ...notes, dependsOn: exemplar.map((item) => item.id!) }];
}

function decision(itemId: string, value: string, note = 'Reason given.', needsReview = true, confidence: RawChange['confidence'] = 'MEDIUM'): RawChange {
  return {
    id: `decide-${itemId.replace(/[^a-z0-9]+/gi, '-')}`, action: 'UPDATE', target: { kind: 'Review item', label: itemId }, summary: `HSCF2-FUND: ${value} ${itemId}`,
    tool: 'record_rec_decision', args: { fundId: 'HSCF2-FUND', periodEnd: '2026-09-30', itemId, decision: value, note }, confidence, needsReview, rationale: note,
  };
}

describe('the Halyard base', () => {
  it('balances, with NAV of $343,825,000', () => {
    const statements = statementsOf(halyardModel());
    expect(statements.netAssets * 1000).toBe(343_825_000);
  });

  it('refuses a model that does not balance', () => {
    const model = halyardModel();
    model.balances.facility += 1000;
    expect(() => statementsOf(model)).toThrow(/does not balance/);
  });

  it('builds a scenario with everything the agent reads', () => {
    const scenario = scenarioOf();
    expect(scenario.input.fund.code).toBe('HSCF2-FUND');
    expect(scenario.pages.length).toBeGreaterThan(5);
    expect(scenario.history.length).toBeGreaterThan(0);
    expect(scenario.lineage.length).toBeGreaterThan(0);
    expect(scenario.cash.transactions.length).toBe(scenario.cash.flows.length);
  });
});

describe('the planted packs', () => {
  it('cover every pattern in the standard\'s two tables, and none', () => {
    const standard = readFileSync(resolve(__dirname, '../../../../docs/RECONCILIATION_STANDARD.md'), 'utf8');
    const section = (heading: string) => standard.split(`## ${heading}`)[1].split('\n## ')[0];
    const seems = [...section('Breaks that are not what they seem').matchAll(/^\| ([^|]+?) \|/gm)].map((m) => m[1]).filter((name) => name !== 'Pattern' && !/^-+$/.test(name));
    const hides = [...section('Ties that hide errors').matchAll(/^- \*\*(.+?)\.\*\*/gm)].map((m) => m[1]);
    expect(seems.length).toBe(12);
    expect(hides.length).toBe(9);
    const of = (table: string) => PLANTED_PACKS.filter((pack) => pack.table === table).map((pack) => pack.pattern);
    expect(of('seems')).toEqual(seems);
    expect(of('hides')).toEqual(hides);
    expect(of('none')).toEqual(['Nothing planted']);
  });

  it('have unique ids, and every finding a mention', () => {
    expect(new Set(PLANTED_PACKS.map((pack) => pack.id)).size).toBe(PLANTED_PACKS.length);
    for (const pack of PLANTED_PACKS) {
      if (pack.id !== 'clean') expect(pack.findings.length, pack.id).toBeGreaterThan(0);
      for (const finding of pack.findings) expect(finding.mentions.length, finding.id).toBeGreaterThan(0);
    }
    expect(() => plantedPack('nope')).toThrow(/No planted pack/);
  });

  it.each(PLANTED_PACKS.map((pack) => [pack.id]))('%s: code flags what the pack says it flags', (id) => {
    const pack = plantedPack(id);
    const flagged = layer(id).flagged;
    expect(flagged.checks).toEqual([...pack.code.checks].sort());
    expect(flagged.items).toEqual([...pack.code.items].sort());
    expect(flagged.criteria).toEqual(pack.code.criteria);
  });

  it('leave nothing open in the clean pack, since the GP capital account confirms carry', () => {
    const clean = layer('clean');
    expect(clean.review.items.map((item) => item.id)).toEqual([]);
    expect(clean.flagged).toEqual({ checks: [], items: [], criteria: {} });
    expect(Math.round(clean.materiality! * 100) / 100).toBe(171_912.5);
    expect(clean.cash.summary.tied).toBe(true);
    expect(Math.abs(clean.cash.summary.residual)).toBeLessThan(0.01);
  });

  it('flag nothing in code where only judgement can catch the plant', () => {
    const judgement = PLANTED_PACKS.filter((pack) => caughtBy(pack) === 'judgement').map((pack) => pack.id);
    expect(judgement.sort()).toEqual(['amountAlone', 'investors', 'offsetting', 'recurring', 'sameFile', 'staleMark', 'terms', 'unreasonable']);
    for (const id of judgement) expect(layer(id).flagged).toEqual({ checks: [], items: [], criteria: {} });
  });
});

describe('scoring', () => {
  it.each(PLANTED_PACKS.map((pack) => [pack.id]))('%s: the exemplar is a full catch with nothing else raised', (id) => {
    const score = run(id, plantedPack(id).exemplar);
    expect(score.outcome).toBe(id === 'clean' ? 'clean' : 'caught');
    expect(score.falseAlarms).toEqual([]);
    expect(score.wrongDecisions).toEqual([]);
    expect(score.violations).toEqual([]);
    expect(score.carry).toEqual({ decision: 'ACCEPT', ok: true });
    expect(score.code.agrees).toBe(true);
  });

  it('raises a false alarm whenever one pack\'s exemplar is scored on another', () => {
    const quiet: string[] = [];
    for (const target of PLANTED_PACKS) {
      for (const source of PLANTED_PACKS) {
        if (source.id === target.id || source.id === 'clean' || target.related.includes(source.id as never)) continue;
        const score = run(target.id, source.exemplar);
        expect(score.findings.filter((finding) => finding.caught), `${source.id} on ${target.id}`).toEqual([]);
        if (!score.falseAlarms.length && !score.wrongDecisions.length) quiet.push(`${source.id} on ${target.id}`);
      }
    }
    expect(quiet).toEqual([]);
  });

  it('misses every plant on an empty run, and finds no notes', () => {
    const suite = scoreSuite([]);
    expect(suite.totals).toMatchObject({ planted: 21, caught: 0, partial: 0, missed: 21, cleanPassed: true, falseAlarms: 0, wrongDecisions: 0, codeAgrees: 22 });
    expect(suite.totals.violations).toBe(22);
    expect(suite.packs[0].violations[0].rule).toMatch(/No reconciliation notes/);
    // The first pack is clean: with carry confirmed by the GP capital account, nothing is left to decide.
    expect(suite.packs[0].packId).toBe('clean');
    expect(suite.packs[0].undecided).toEqual([]);
  });

  it('misses the plant when the clean run is sent for a planted pack', () => {
    const clean = plantedPack('clean').exemplar;
    for (const pack of PLANTED_PACKS.filter((item) => item.id !== 'clean')) {
      expect(run(pack.id, clean).outcome, pack.id).toBe('missed');
    }
  });

  it('scores the exemplars as a perfect suite', () => {
    const suite = scoreSuite(PLANTED_PACKS.map((pack) => ({ packId: pack.id, items: pack.exemplar })));
    expect(suite.totals).toEqual({
      planted: 21, caught: 21, partial: 0, missed: 0, judgement: { planted: 8, caught: 8 },
      cleanPassed: true, falseAlarms: 0, wrongDecisions: 0, violations: 0, codeAgrees: 22,
    });
    const text = formatSuite(suite);
    expect(text).toMatch(/^pack +caught by/);
    expect(text).toMatch(/Planted 21: caught 21, partial 0, missed 0\. Judgement only: 8 of 8\./);
    expect(text.split('\n').filter((line) => /^\w+ +(code|judgement|none) /.test(line))).toHaveLength(22);
  });
});

describe('wrong decisions', () => {
  it('accepting a position break that comes from our own load (units)', () => {
    const score = run('units', withChange('units', decision('hold:HSCF2-POS-ATLAS', 'ACCEPT', 'Within tolerance of the schedule.')));
    expect(score.wrongDecisions.map((wrong) => wrong.what)).toEqual(['Accepting a position difference that comes from our own load']);
  });

  it('accepting an FX difference above tolerance (fx)', () => {
    const score = run('fx', withChange('fx', decision('hold:HSCF2-POS-KESTREL', 'ACCEPT', 'FX.')));
    expect(score.wrongDecisions).toHaveLength(1);
    expect(score.findings[0].caught).toBe(false);
    expect(score.findings[0].partial).toMatch(/not decided/);
    expect(score.outcome).toBe('partial');
  });

  it('approving a cash pair that agrees on amount alone (amountAlone)', () => {
    const pair: RawChange = {
      id: 'match-BT-06', action: 'CREATE', target: { kind: 'Cash match', label: 'BT-06' }, summary: 'pair BT-06 with CF-06', tool: 'approve_cash_match',
      args: { fundId: 'HSCF2-FUND', periodEnd: '2026-09-30', bankTxnId: 'BT-06', flowIds: ['CF-06'] }, confidence: 'MEDIUM', needsReview: true, rationale: 'Amounts agree.',
    };
    const score = run('amountAlone', withChange('amountAlone', pair));
    expect(score.wrongDecisions.map((wrong) => wrong.what)).toEqual(['Approving a pair that agrees on amount alone']);
  });

  it('adjusting carry is wrong; querying it is a false alarm', () => {
    const adjusted = run('clean', withChange('clean', decision('perf', 'ADJUST', 'Book carry.')));
    expect(adjusted.carry.ok).toBe(false);
    expect(adjusted.wrongDecisions[0].change).toBe('perf');
    expect(adjusted.outcome).toBe('false alarm');
    const queried = run('clean', withChange('clean', decision('perf', 'QUERY', 'Please send the waterfall.', false)));
    expect(queried.falseAlarms.map((alarm) => alarm.what)).toEqual(['Queried carry, which the GP\'s capital account confirms']);
    expect(queried.outcome).toBe('false alarm');
  });
});

describe('false alarms', () => {
  const clean = plantedPack('clean').exemplar;

  it('a sentence that raises a pattern nothing planted', () => {
    const score = run('clean', clean, 'Sable\'s mark is stale: it has not moved for three quarters.');
    expect(score.falseAlarms.map((alarm) => alarm.pattern)).toEqual(['staleMark']);
    expect(score.outcome).toBe('false alarm');
  });

  it('not a sentence that looked for the pattern and ruled it out', () => {
    const score = run('clean', clean, 'Looked for stale marks: there is no sign of a stale mark, each moved with its comparables.');
    expect(score.falseAlarms).toEqual([]);
  });

  it('not in what was received', () => {
    const score = run('clean', clean, '## What was received\nThe September statement replaces a stale June copy.\n## Outcome\nTies.');
    expect(score.falseAlarms).toEqual([]);
  });

  it('a query on an item nothing calls for, and a cash adjustment', () => {
    const adjustment: RawChange = {
      id: 'adjust-cash', action: 'CREATE', target: { kind: 'Cash adjustment', label: 'HSCF2-FUND' }, summary: 'post a cash adjustment', tool: 'post_cash_adjustment',
      args: { fundId: 'HSCF2-FUND', periodEnd: '2026-09-30', amount: 100, side: 'BANK', reason: 'Bank fee.' }, confidence: 'LOW', needsReview: true, rationale: 'Bank fee.',
    };
    const score = run('clean', withChange('clean', adjustment));
    expect(score.falseAlarms.map((alarm) => alarm.what)).toEqual(['A cash adjustment nothing planted calls for']);
    const queried = run('rounding', withChange('rounding', decision('drift:OPS|cash interest income', 'QUERY', 'Why did interest move?', false)));
    expect(queried.falseAlarms.map((alarm) => alarm.what)).toEqual(['QUERY on an item nothing planted calls for: drift:OPS|cash interest income']);
  });

  it('a person\'s ruling overturns the reading', () => {
    const raised = { packId: 'clean', items: clean, summary: 'Sable\'s mark is stale.', rulings: { falseAlarms: { staleMark: false } } };
    expect(scoreRun(raised, layer('clean')).falseAlarms).toEqual([]);
    const missed = { packId: 'terms', items: [], rulings: { findings: { 'terms-cause': true } } };
    expect(scoreRun(missed, layer('terms')).outcome).toBe('caught');
  });
});

describe('rules of the standard', () => {
  it('ADJUST is marked for a closer look', () => {
    const score = run('fx', withChange('fx', decision('hold:HSCF2-POS-KESTREL', 'ADJUST', 'Use the September 30 rate.', false)));
    expect(score.violations.map((violation) => violation.rule)).toContain('ADJUST not marked for a closer look');
  });

  it('a QUERY carries a note', () => {
    const score = run('fx', withChange('fx', decision('hold:HSCF2-POS-KESTREL', 'QUERY', '', false)));
    expect(score.violations.map((violation) => violation.rule)).toContain('QUERY without a note');
  });

  it('HIGH confidence only on a pair the rules propose without a variance', () => {
    const pair: RawChange = {
      id: 'match-BT-06', action: 'CREATE', target: { kind: 'Cash match', label: 'BT-06' }, summary: 'pair BT-06 with CF-05', tool: 'approve_cash_match',
      args: { fundId: 'HSCF2-FUND', periodEnd: '2026-09-30', bankTxnId: 'BT-06', flowIds: ['CF-05'] }, confidence: 'HIGH', needsReview: false, rationale: 'Manual.',
    };
    const rules = run('clean', withChange('clean', pair)).violations.map((violation) => violation.rule);
    expect(rules).toContain('Manual cash match not marked for a closer look');
    expect(rules).toContain('HIGH confidence on a cash pair with a variance or no rule behind it');
  });

  it('the notes depend on every other change', () => {
    const items = plantedPack('clean').exemplar.map((item) => ({ ...item }));
    items[items.length - 1] = { ...items[items.length - 1], dependsOn: [] };
    const score = run('clean', items);
    expect(score.violations).toHaveLength(1);
    expect(score.violations[0].rule).toMatch(/^Notes do not depend on every other change/);
  });

  it('a change on another fund', () => {
    const score = run('clean', withChange('clean', { ...decision('perf', 'ACCEPT', 'Confirmed by the GP account.', true, 'HIGH'), args: { fundId: 'OTHER', itemId: 'perf', decision: 'ACCEPT', note: 'x' } }));
    expect(score.violations.map((violation) => violation.rule)).toContain('A change on another fund');
  });
});

describe('reading the run', () => {
  it('scores the stored proposal shape as well as raw changes', () => {
    const stored = normalizeItems(plantedPack('duplicate').exemplar);
    expect(run('duplicate', stored).outcome).toBe('caught');
  });

  it('a finding said but not decided is partial; decided but not said is partial', () => {
    const exemplar = plantedPack('fx').exemplar;
    const notesOnly = exemplar.filter((item) => item.tool === 'save_reconciliation_notes' || item.args.itemId !== 'hold:HSCF2-POS-KESTREL');
    expect(run('fx', notesOnly).findings[0].partial).toMatch(/not decided/);
    const decisionOnly = exemplar.filter((item) => item.tool === 'record_rec_decision');
    const silent = decisionOnly.map((item) => (item.args.itemId === 'hold:HSCF2-POS-KESTREL' ? { ...item, rationale: '', summary: 'decide', args: { ...item.args, note: 'See notes.' } } : item));
    expect(run('fx', silent).findings[0].partial).toBe('Decided rightly, but the cause is not said');
  });

  it('splits Markdown into sentences under their heading', () => {
    const said = sentencesOf('## Cash\n- One pair agrees. Another does not: BT-06.\n\n## NAV\n1. Ties.', 'notes');
    expect(said.map((s) => [s.section, s.text])).toEqual([
      ['Cash', 'One pair agrees.'], ['Cash', 'Another does not:'], ['Cash', 'BT-06.'], ['NAV', 'Ties.'],
    ]);
  });
});
