import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  correctionSummary,
  fixRoundsFor,
  fixSystemPrompt,
  fixUserPrompt,
  markCorrectedChecks,
  normalizeEdits,
  numbersIn,
  stillFlagged,
  type ReviewIssue,
} from './narrative-review';
import type { NarrativeBlock } from './narrative-spec';

const blocks = (): Array<{ key: string; blocks: NarrativeBlock[] }> => [
  {
    key: 'bottom_line',
    blocks: [
      { key: 'kpis', type: 'kpis', items: [{ label: 'Revenue LTM', value: '$58.1M' }, { label: 'Interest coverage', value: '2.77x' }] },
      { key: 'story', type: 'markdown', text: 'Revenue reached $58.1M, and coverage held at 2.77x. Data not available in the platform for churn.' },
    ],
  },
  {
    key: 'performance',
    blocks: [
      { key: 'p', type: 'markdown', text: 'Interest coverage was 2.81x at quarter end, up 15 bps of margin.' },
      { key: 't', type: 'table', columns: ['Metric', 'Value'], rows: [['Revenue', '$58.1M'], ['Coverage', '2.81x']] },
    ],
  },
];

const issues: ReviewIssue[] = [
  { severity: 'high', kind: 'inaccurate', sections: ['bottom_line'], quote: '$58.1M', problem: 'Revenue is $58.0M.', checked: 'Revenue LTM 58.0M at 2026-09-30 (get_borrower_financials)' },
  { severity: 'high', kind: 'contradiction', sections: ['bottom_line', 'performance'], quote: 'coverage held at 2.77x', problem: 'Performance says 2.81x.' },
  { severity: 'low', kind: 'language', sections: ['bottom_line'], quote: 'Data not available in the platform for churn', problem: 'Internal language.' },
];

describe('fixRoundsFor', () => {
  it('corrects by default, is bounded, and is off only when asked', () => {
    expect(fixRoundsFor(undefined)).toBe(2);
    expect(fixRoundsFor({ fixRounds: 9 })).toBe(3);
    expect(fixRoundsFor({ fixRounds: 1 })).toBe(1);
    expect(fixRoundsFor({ autoFix: false, fixRounds: 3 })).toBe(0);
  });
});

describe('normalizeEdits', () => {
  it('drops edits for issues not given or with nothing to find', () => {
    const { edits, skipped } = normalizeEdits({
      edits: [
        { issue: 0, section: 'bottom_line', find: '$58.1M', replace: '$58.0M' },
        { issue: 7, section: 'bottom_line', find: 'x', replace: 'y' },
        { issue: 1, section: 'bottom_line', find: '  ', replace: 'y' },
      ],
      skipped: [{ issue: 2, reason: 'Needs a person.' }, { issue: 2 }],
    }, 3);
    expect(edits).toHaveLength(1);
    expect(skipped).toEqual([{ issue: 2, reason: 'Needs a person.' }]);
  });
});

describe('numbersIn', () => {
  it('reads figures as plain numbers and ignores dates', () => {
    expect(numbersIn('$1,234.50M at 2.80x on 2026-09-30')).toEqual(['1234.5', '2.8']);
  });
});

describe('applyEdits', () => {
  it('corrects a figure from the data in a card and in the text, and records each change', () => {
    const out = applyEdits({
      sections: blocks(), issues, round: 1,
      edits: [
        { issue: 0, section: 'bottom_line', find: '$58.1M', replace: '$58.0M' },
        { issue: 0, section: 'bottom_line', find: 'Revenue reached $58.1M', replace: 'Revenue reached $58.0M' },
      ],
    });
    expect(out.rejected).toEqual([]);
    expect(out.changed).toEqual(['bottom_line']);
    const kpis = out.sections[0].blocks[0] as any;
    expect(kpis.items[0].value).toBe('$58.0M');
    expect((out.sections[0].blocks[1] as any).text).toContain('Revenue reached $58.0M');
    expect(out.corrections[0]).toMatchObject({ round: 1, section: 'bottom_line', kind: 'inaccurate', before: '$58.1M', after: '$58.0M', flagged: '$58.1M' });
    // The other section is untouched.
    expect(out.sections[1]).toEqual(blocks()[1]);
  });

  it('makes sections agree using a figure another section already gives', () => {
    const out = applyEdits({ sections: blocks(), issues, round: 1, edits: [{ issue: 1, section: 'bottom_line', find: 'coverage held at 2.77x', replace: 'coverage held at 2.81x' }] });
    expect(out.corrections).toHaveLength(1);
    expect((out.sections[0].blocks[1] as any).text).toContain('2.81x');
  });

  it('refuses a figure that neither the report nor the data shows', () => {
    const out = applyEdits({ sections: blocks(), issues, round: 1, edits: [{ issue: 1, section: 'bottom_line', find: 'coverage held at 2.77x', replace: 'coverage held at 2.95x' }] });
    expect(out.corrections).toEqual([]);
    expect(out.rejected[0].reason).toMatch(/2\.95/);
  });

  it('refuses a wording change that changes a figure', () => {
    const out = applyEdits({ sections: blocks(), issues, round: 1, edits: [{ issue: 2, section: 'bottom_line', find: 'coverage held at 2.77x', replace: 'coverage held at 2.81x' }] });
    expect(out.rejected[0].reason).toMatch(/may not change a figure/);
  });

  it('takes internal language out of running text', () => {
    const out = applyEdits({ sections: blocks(), issues, round: 2, edits: [{ issue: 2, section: 'bottom_line', find: ' Data not available in the platform for churn.', replace: '' }] });
    expect((out.sections[0].blocks[1] as any).text).toBe('Revenue reached $58.1M, and coverage held at 2.77x.');
    expect(out.corrections[0].after).toBe('');
  });

  it('never blanks a card value or a cell, and says when the words are not there', () => {
    const out = applyEdits({
      sections: blocks(), issues, round: 1,
      edits: [
        { issue: 0, section: 'bottom_line', find: '$58.1M', replace: '' },
        { issue: 0, section: 'bottom_line', find: 'a sentence nobody wrote', replace: 'x' },
      ],
    });
    expect(out.corrections).toEqual([]);
    expect((out.sections[0].blocks[0] as any).items[0].value).toBe('$58.1M');
    expect((out.sections[0].blocks[1] as any).text).toContain('$58.1M');
    expect(out.rejected.map((r) => r.reason)).toEqual(['would leave a figure or cell empty', 'the words were not found in the section']);
  });

  it('falls back to the issue\'s own sections when the edit names none', () => {
    const out = applyEdits({ sections: blocks(), issues, round: 1, edits: [{ issue: 1, section: '', find: '2.81x at quarter end', replace: '2.77x at quarter end' }] });
    expect(out.changed).toEqual(['performance']);
  });
});

describe('after a round', () => {
  it('marks a differing figure check corrected once its figure is replaced', () => {
    const checks = markCorrectedChecks([
      { section: 'bottom_line', claim: 'Revenue LTM $58.1M', found: '$58.0M', via: 'x', verdict: 'differs' },
      { section: 'performance', claim: 'Coverage 2.81x', found: '2.81x', via: 'x', verdict: 'confirmed' },
    ], [{ round: 1, section: 'bottom_line', kind: 'inaccurate', severity: 'high', problem: 'p', flagged: '$58.1M', before: '$58.1M', after: '$58.0M' }]);
    expect(checks?.[0].corrected).toBe(true);
    expect(checks?.[1].corrected).toBeUndefined();
  });

  it('keeps an earlier issue flagged when it was not corrected and its words remain, even if the second review missed it', () => {
    const left = stillFlagged({
      confirmed: [],
      earlier: issues,
      correctedQuotes: ['$58.1M', 'coverage held at 2.77x'],
      sections: [{ key: 'bottom_line', markdown: 'Revenue reached $58.0M. Data not available in the platform for churn.' }],
    });
    expect(left.map((i) => i.kind)).toEqual(['language']);
  });

  it('drops an earlier issue whose words are gone, and does not repeat one the second review raised again', () => {
    const again: ReviewIssue = { ...issues[2], severity: 'medium' };
    const left = stillFlagged({ confirmed: [again], earlier: issues, correctedQuotes: [], sections: [{ key: 'bottom_line', markdown: 'Data not available in the platform for churn' }] });
    expect(left).toHaveLength(1);
    expect(left[0].severity).toBe('medium');
  });

  it('summarises the corrections for the banner', () => {
    expect(correctionSummary({ corrections: [] })).toBe('');
    expect(correctionSummary({ corrections: [{} as any, {} as any] })).toBe('2 corrections made before it was finished');
  });
});

describe('the editor\'s brief', () => {
  it('numbers the issues, carries what the data shows, and forbids new figures', () => {
    expect(fixSystemPrompt()).toMatch(/Never introduce a figure/);
    const brief = fixUserPrompt([{ key: 'bottom_line', title: 'Bottom line', markdown: 'Revenue reached $58.1M', notes: [] }], issues);
    expect(brief).toContain('### Issue 0: high inaccurate in bottom_line');
    expect(brief).toContain('The data shows: Revenue LTM 58.0M');
  });
});
