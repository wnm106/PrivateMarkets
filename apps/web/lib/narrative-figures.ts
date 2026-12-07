/**
 * How a figure in a written report is explained on right-click: which section wrote it, and whether
 * the figure check found it in the evidence that section read.
 */
import type { Derivation } from '@/components/detail/DerivedValue';

/** Explains one figure: the text as shown, what it is (row and column, or the KPI's label), and the block it sits in. */
export type FigureHow = (figure: string, label: string, blockKey: string) => Derivation;

const NUMBER = /-?\d[\d,]*(?:\.\d+)?/g;

/** The numbers in a piece of text, without thousands separators: "$58.1M" gives [58.1]. */
export function numbersIn(text: string): number[] {
  return (text.match(NUMBER) ?? []).map((n) => Number(n.replace(/,/g, ''))).filter((n) => Number.isFinite(n));
}

interface SectionCheck {
  title: string;
  verification?: { checked?: number; matched?: number; unmatched?: Array<{ block: string; figure: string }> } | null;
}

/** Whether the figure check traced a figure: false when one of the block's untraced figures is a number in it. */
export function figureTraced(figure: string, blockKey: string, unmatched: Array<{ block: string; figure: string }>): boolean {
  const shown = numbersIn(figure);
  return !unmatched.some((u) => u.block === blockKey && numbersIn(u.figure).some((n) => shown.includes(n)));
}

/** The explainer for one section of a run. */
export function sectionFigureHow(section: SectionCheck): FigureHow {
  const unmatched = section.verification?.unmatched ?? [];
  const checked = (section.verification?.checked ?? 0) > 0;
  return (figure, label, blockKey) => {
    const traced = figureTraced(figure, blockKey, unmatched);
    const formula = !checked
      ? `Written by the narrative's writer in the "${section.title}" section. The figure check did not run on this section, so the figure is not traced to its evidence.`
      : traced
        ? `Written by the narrative's writer in the "${section.title}" section. The figure check found it, to the rounding shown, in the evidence the section read.`
        : `Written by the narrative's writer in the "${section.title}" section. The figure check could not find it in the evidence the section read: the writer worked it out or rounded it, or it is wrong. Check it before you repeat it.`;
    return {
      title: label,
      value: figure,
      formula,
      rows: [
        { label: 'Section', value: section.title },
        { label: 'Figure check', value: !checked ? 'Not run' : traced ? 'Found in the evidence' : 'Not found in the evidence' },
      ],
    };
  };
}

interface CheckedFigure { claim: string; found: string; via: string; verdict: 'confirmed' | 'differs' | 'could-not-check' }

const VERDICT: Record<CheckedFigure['verdict'], string> = {
  confirmed: 'Confirmed: the data matches to the last digit shown',
  differs: 'Differs: the data shows another figure',
  'could-not-check': 'Not checked: the reviewer could not read it from the data',
};

/** A figure the report states, as the reviewer quoted it. */
export function claimHow(check: CheckedFigure, section: string): Derivation {
  return {
    title: 'The report says',
    value: check.claim,
    formula: `Quoted by the reviewer from the "${section}" section, then looked up in the data with read-only tools.`,
    rows: [{ label: 'Result', value: VERDICT[check.verdict] }],
  };
}

/** What the reviewer read from the data for a figure the report states. */
export function foundHow(check: CheckedFigure): Derivation {
  return {
    title: 'The data shows',
    value: check.found,
    formula: 'Read by the reviewer from the platform with a read-only tool, after the report was written. The tool and its key argument are listed.',
    rows: [
      { label: 'Read with', value: check.via || 'not stated' },
      { label: 'Result', value: VERDICT[check.verdict] },
    ],
  };
}

interface Correction { round: number; kind: string; problem: string; flagged: string; before: string; after: string; checked?: string }

/** A change made to the report after its review, before it was finished: what it said, what it says, and why. */
export function correctionHow(c: Correction, section: string): Derivation {
  return {
    title: 'Corrected before the report was finished',
    value: c.after || '(taken out)',
    formula: `The reviewer flagged "${c.flagged}" in the "${section}" section (${c.kind.replace(/-/g, ' ')}): ${c.problem} The editor changed the words, a second review read the corrected report, and the change was kept because it uses only figures in the report or in the data the reviewer checked.`,
    rows: [
      { label: 'Section', value: section },
      { label: 'Was', value: c.before },
      { label: 'Now', value: c.after || '(taken out)' },
      ...(c.checked ? [{ label: 'The data shows', value: c.checked }] : []),
      { label: 'Round', value: String(c.round) },
    ],
  };
}
