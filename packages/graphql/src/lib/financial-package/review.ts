/**
 * A financial review reads many files of one borrower for one quarter: a PDF
 * package, a data workbook, a compliance certificate, a budget. Each file is
 * read through its own extraction map and loads as its own batch, so every
 * value keeps the file it came from. This sets the files' figures side by
 * side: which quarters each file gives, where two files give the same line of
 * the same quarter, and where they disagree by more than rounding.
 *
 * Pure, so the tool, the stage screen and the narrative read it the same way.
 */

import type { TextBox } from './page-lines';
import type { PeriodBasis } from './periods';

export type ReviewFileRole = 'STATEMENTS' | 'CERTIFICATE' | 'OTHER';

export interface ReviewFigure {
  periodEnd: string;
  basis: PeriodBasis;
  code: string;
  value: number;
  /** How finely it was printed: 1000 for a figure in thousands. */
  step: number;
  page: number | null;
  /** Where it is printed, for a PDF. */
  box?: TextBox | null;
}

export interface ReviewFileFigures {
  instanceId: string;
  fileName: string;
  /** Load order: lower loads first. A later load is the later received figure. */
  order: number;
  figures: ReviewFigure[];
}

export interface FigureConflict {
  periodEnd: string;
  basis: PeriodBasis;
  code: string;
  values: Array<{ instanceId: string; fileName: string; value: number; page: number | null; box?: TextBox | null }>;
  /** The file loaded last, whose figure is the latest received. */
  latest: { instanceId: string; fileName: string; value: number };
  /** The largest gap between two files' figures. */
  gap: number;
}

export interface QuarterCoverage {
  periodEnd: string;
  basis: PeriodBasis;
  /** Lines with a figure from any file. */
  lines: number;
  files: Array<{ instanceId: string; fileName: string; lines: number }>;
}

export interface CombinedFiles {
  quarters: QuarterCoverage[];
  conflicts: FigureConflict[];
  /** Lines two or more files give alike, to rounding. */
  agreeing: number;
  /** Lines only one file gives. */
  single: number;
}

/** Two printed figures are the same line when they differ by no more than the coarser one's rounding. */
export function sameFigure(a: ReviewFigure, b: ReviewFigure): boolean {
  const tolerance = Math.max(Math.abs(a.step || 0), Math.abs(b.step || 0), 0.01) / 2 + 1e-6;
  return Math.abs(a.value - b.value) <= tolerance;
}

const keyOf = (figure: { periodEnd: string; basis: string; code: string }) => `${figure.periodEnd.slice(0, 10)}|${figure.basis}|${figure.code}`;

export function combineFiles(files: ReviewFileFigures[]): CombinedFiles {
  const ordered = [...files].sort((a, b) => a.order - b.order);
  const byLine = new Map<string, Array<{ file: ReviewFileFigures; figure: ReviewFigure }>>();
  for (const file of ordered) {
    for (const figure of file.figures) {
      const key = keyOf(figure);
      const list = byLine.get(key) || [];
      // A file that prints the same line twice (a summary and a detail table) is counted once.
      if (!list.some((one) => one.file.instanceId === file.instanceId)) list.push({ file, figure });
      byLine.set(key, list);
    }
  }

  const conflicts: FigureConflict[] = [];
  let agreeing = 0;
  let single = 0;
  for (const list of byLine.values()) {
    if (list.length === 1) {
      single += 1;
      continue;
    }
    const differ = list.some((one, index) => list.slice(index + 1).some((other) => !sameFigure(one.figure, other.figure)));
    if (!differ) {
      agreeing += 1;
      continue;
    }
    const values = list.map(({ file, figure }) => ({ instanceId: file.instanceId, fileName: file.fileName, value: figure.value, page: figure.page, box: figure.box ?? null }));
    const last = list[list.length - 1];
    const numbers = values.map((one) => one.value);
    conflicts.push({
      periodEnd: last.figure.periodEnd.slice(0, 10),
      basis: last.figure.basis,
      code: last.figure.code,
      values,
      latest: { instanceId: last.file.instanceId, fileName: last.file.fileName, value: last.figure.value },
      gap: Math.max(...numbers) - Math.min(...numbers),
    });
  }
  conflicts.sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || b.gap - a.gap || a.code.localeCompare(b.code));

  const quarterMap = new Map<string, QuarterCoverage>();
  for (const file of ordered) {
    const counts = new Map<string, number>();
    for (const figure of file.figures) {
      const key = `${figure.periodEnd.slice(0, 10)}|${figure.basis}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const [key, lines] of counts) {
      const [periodEnd, basis] = key.split('|');
      const quarter = quarterMap.get(key) || { periodEnd, basis: basis as PeriodBasis, lines: 0, files: [] };
      quarter.files.push({ instanceId: file.instanceId, fileName: file.fileName, lines });
      quarterMap.set(key, quarter);
    }
  }
  for (const [key, list] of byLine) {
    const quarterKey = key.split('|').slice(0, 2).join('|');
    const quarter = quarterMap.get(quarterKey);
    if (quarter && list.length) quarter.lines += 1;
  }
  const quarters = [...quarterMap.values()].sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || a.basis.localeCompare(b.basis));
  return { quarters, conflicts, agreeing, single };
}

/** The role a file plays in a review, from what reading it found. */
export function roleOf(read: { statements: number; isCertificate: boolean }): ReviewFileRole {
  if (read.statements > 0) return 'STATEMENTS';
  if (read.isCertificate) return 'CERTIFICATE';
  return 'OTHER';
}

export const ROLE_WORDS: Record<ReviewFileRole, string> = {
  STATEMENTS: 'Statements',
  CERTIFICATE: 'Compliance certificate',
  OTHER: 'Kept for reference',
};

/* ------------------------------------------------------------ completeness */

export type CheckStatus = 'DONE' | 'WATCH' | 'OPEN';

export interface CompletenessCheck {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

/** What a stored review says of itself, for the completeness checks. */
export interface ReviewForChecks {
  periodEnd: string;
  status: string;
  certificateInstanceId: string | null;
  files: Array<{
    fileName: string;
    role: ReviewFileRole;
    map: { id: string | null; created: boolean } | null;
    counts: { unplaced: number; checksFailing: number; checks: number };
    quarters: Array<{ periodEnd: string; basis: string }>;
    settled: boolean;
    batch: { status: string; blocking: number } | null;
    problem: string | null;
  }>;
  combined: { conflicts: unknown[] };
}

const words = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * How complete a borrower's quarter is, from its financial review: each step
 * the workflow takes, done, to watch, or still open. Computed, never written
 * by a model, so the narrative reports it and does not judge it.
 */
export function reviewCompleteness(review: ReviewForChecks): { checks: CompletenessCheck[]; done: number; total: number; complete: boolean; headline: string } {
  const statements = review.files.filter((file) => file.role === 'STATEMENTS');
  const unread = review.files.filter((file) => file.problem && !file.batch);
  const quarter = review.periodEnd.slice(0, 7);
  const covering = statements.filter((file) => file.quarters.some((one) => one.basis === 'ACTUAL' && one.periodEnd.slice(0, 7) === quarter));
  const newMaps = statements.filter((file) => file.map?.created).length;
  const unplaced = statements.reduce((total, file) => total + file.counts.unplaced, 0);
  const totalsFailing = statements.reduce((total, file) => total + file.counts.checksFailing, 0);
  const totals = statements.reduce((total, file) => total + file.counts.checks, 0);
  const loaded = statements.filter((file) => file.batch && file.batch.status === 'PROMOTED').length;
  const blocking = statements.reduce((total, file) => total + (file.batch?.blocking ?? 0), 0);
  const conflicts = review.combined.conflicts.length;

  const checks: CompletenessCheck[] = [
    {
      key: 'files_read',
      label: 'Every file read',
      status: !statements.length ? 'OPEN' : unread.length ? 'WATCH' : 'DONE',
      detail: !statements.length
        ? `None of the ${words(review.files.length, 'file')} has statements.`
        : unread.length ? `${unread.map((file) => file.fileName).join(', ')} could not be read.` : `${words(review.files.length, 'file')} read, ${statements.length} with statements.`,
    },
    {
      key: 'quarter_covered',
      label: 'The quarter under review is reported',
      status: covering.length ? 'DONE' : 'OPEN',
      detail: covering.length ? `${covering.map((file) => file.fileName).join(', ')} report${covering.length === 1 ? 's' : ''} the quarter to ${review.periodEnd}.` : `No file reports the quarter to ${review.periodEnd}.`,
    },
    {
      key: 'maps',
      label: 'Each file read through an extraction map',
      status: statements.every((file) => file.map?.id) ? 'DONE' : 'OPEN',
      detail: statements.every((file) => file.map?.id)
        ? newMaps ? `${words(newMaps, 'file')} read with a new map, made from this reading; check it once.` : 'Every file read with an existing map.'
        : `${statements.filter((file) => !file.map?.id).map((file) => file.fileName).join(', ')} has no map.`,
    },
    {
      key: 'lines_placed',
      label: 'Every line has a field',
      status: unplaced ? 'WATCH' : 'DONE',
      detail: unplaced ? `${words(unplaced, 'line has', 'lines have')} no field and did not load.` : 'Every line read went to a field or was left out on purpose.',
    },
    {
      key: 'totals_tie',
      label: "The files' own totals tie",
      status: totalsFailing ? 'WATCH' : 'DONE',
      detail: totals ? `${totals - totalsFailing} of ${totals} totals tie.` : 'The files print no totals to check.',
    },
    {
      key: 'files_agree',
      label: 'The files agree with each other',
      status: conflicts ? 'WATCH' : 'DONE',
      detail: conflicts ? `${words(conflicts, 'line')} differ between files; the file loaded last gives the latest figure.` : 'No line differs between files.',
    },
    {
      key: 'loaded',
      label: 'Every statement file loaded',
      status: review.status === 'LOADED' ? 'DONE' : 'OPEN',
      detail: review.status === 'LOADED' ? `${words(loaded, 'file')} loaded${blocking ? `, ${words(blocking, 'critical check')} approved with a reason` : ''}.` : `The review is ${review.status.toLowerCase()}; ${loaded} of ${statements.length} files are live.`,
    },
    {
      key: 'certificate',
      label: 'A compliance certificate is among the files',
      status: review.certificateInstanceId ? 'DONE' : 'WATCH',
      detail: review.certificateInstanceId ? 'The certificate was read with the statements.' : 'No certificate among the files; the covenants are tested without one.',
    },
  ];
  const done = checks.filter((check) => check.status === 'DONE').length;
  const open = checks.filter((check) => check.status === 'OPEN');
  const watch = checks.filter((check) => check.status === 'WATCH');
  const complete = open.length === 0;
  const headline = complete
    ? `The quarter's load is complete: ${done} of ${checks.length} checks done${watch.length ? `, ${watch.length} to watch (${watch.map((check) => check.label.toLowerCase()).join('; ')})` : ''}.`
    : `The quarter's load is not complete: ${open.map((check) => check.label.toLowerCase()).join('; ')}.`;
  return { checks, done, total: checks.length, complete, headline };
}
