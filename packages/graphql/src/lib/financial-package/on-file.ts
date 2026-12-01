/**
 * A reading set against the statements already on file, for the person who
 * approves the load.
 *
 * Every figure the file holds is loaded, whether it matches what is stored or
 * not: a figure the statement already holds is received again, so its received
 * date is refreshed, and one that differs comes in as provided, with the stored
 * figure kept in the record's history. Nothing here takes a figure out of the
 * load or changes it. It says, quarter by quarter, which figures match, which
 * are the stored figure rounded (a balance sheet in thousands prints
 * $66,781,731.84 of cash as 66,782, and loading it puts 66,782,000 in its place),
 * which restate it, which are new, and which quarters the file dates
 * differently from the statement on file.
 */

import type { PeriodBasis } from './periods';
import type { CatalogLine, Finding, StatementReading } from './statement-reading';

export interface StatementHeld {
  code: string;
  end: string;
  basis: PeriodBasis;
  /** What it holds now, by field code. */
  stored?: Record<string, number | string>;
}

export interface FigureOnFile {
  statement: string;
  end: string;
  code: string;
  name: string;
  label: string;
  stored: number;
  read: number;
}

export interface FileComparison {
  /** The reading, with what the comparison found added to its findings. Every figure is kept. */
  reading: StatementReading;
  /** Figures the statement on file holds as the file prints them. Loading them refreshes their received date. */
  same: number;
  /** Figures that are the stored figure rounded. Loading them puts the rounded figure in place of the exact one. */
  rounded: FigureOnFile[];
  /** Figures that differ from the stored one by more than rounding. */
  restated: FigureOnFile[];
  /** Figures for fields the statement on file does not hold yet. */
  added: number;
  /** Quarters the file dates differently from the statement on file, in the same month. */
  redated: Array<{ statement: string; read: string; stored: string }>;
}

const month = (iso: string) => iso.slice(0, 7);

function quarterWords(end: string, basis: PeriodBasis): string {
  return `Q${Math.ceil(Number(end.slice(5, 7)) / 3)} ${end.slice(0, 4)}${basis === 'ACTUAL' ? '' : ` ${basis.toLowerCase()}`}`;
}

function dateWords(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function amountWords(value: number): string {
  return Math.abs(value) >= 1000 ? (Math.round(value * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(Math.round(value * 10000) / 10000);
}

/** Figures this close are the same figure: the cents a stored value may carry that a file never prints. */
const SAME = 0.005 + 1e-9;

/** The reading set against the statements on file. Pure: the caller passes what is stored. */
export function compareWithFile(reading: StatementReading, held: StatementHeld[], catalog: CatalogLine[]): FileComparison {
  const nameOf = new Map(catalog.map((line) => [line.code, line.name]));
  const findings: Finding[] = [];
  const rounded: FigureOnFile[] = [];
  const restated: FigureOnFile[] = [];
  const redated: FileComparison['redated'] = [];
  let same = 0;
  let added = 0;

  for (const statement of reading.statements) {
    const onFile = held.find((one) => one.basis === statement.basis && month(one.end) === month(statement.end));
    // The lines the platform calculates are loaded as reported too, so they are set against what is stored as well.
    const figures = { ...statement.calculated, ...statement.figures };
    if (!onFile) {
      added += Object.keys(figures).length;
      continue;
    }
    if (onFile.end !== statement.end) redated.push({ statement: onFile.code, read: statement.end, stored: onFile.end });
    for (const [code, figure] of Object.entries(figures)) {
      const stored = onFile.stored?.[code];
      if (typeof stored !== 'number') {
        added += 1;
        continue;
      }
      const apart = Math.abs(stored - figure.value);
      const entry: FigureOnFile = { statement: onFile.code, end: statement.end, code, name: nameOf.get(code) || code, label: figure.label, stored, read: figure.value };
      if (apart <= SAME) {
        same += 1;
      } else if (apart <= figure.step * 0.5 + 1e-6) {
        // Rounding alone moves a printed figure by half its step from the exact one.
        rounded.push(entry);
      } else {
        restated.push(entry);
        findings.push({
          kind: 'restated',
          severity: 'review',
          title: `${entry.name} for ${quarterWords(statement.end, statement.basis)} is restated`,
          detail: `${onFile.code} holds ${amountWords(stored)}; the file prints ${amountWords(figure.value)} ("${figure.label}"), ${amountWords(figure.value - stored)} apart, more than its rounding. It is loaded as provided, and ${amountWords(stored)} stays in the record's history.`,
          label: figure.label,
          code,
          codeName: nameOf.get(code),
          figures: [{ period: statement.end, printed: String(figure.value), value: figure.value }],
          where: [{ tableId: figure.tableId, page: figure.page, box: figure.box }],
        });
      }
    }
  }

  if (same) {
    findings.push({
      kind: 'matches_file',
      severity: 'info',
      title: `${same} figure${same === 1 ? ' matches' : 's match'} the statements on file`,
      detail: 'They are loaded all the same: each is received again, so its received date is refreshed.',
      where: [],
    });
  }
  if (rounded.length) {
    const examples = rounded.slice(0, 3).map((one) => `${one.name} for ${quarterWords(one.end, 'ACTUAL')}: ${amountWords(one.stored)} on file, ${amountWords(one.read)} in the file`);
    findings.push({
      kind: 'rounded_on_file',
      severity: 'review',
      title: `${rounded.length} figure${rounded.length === 1 ? ' is' : 's are'} the figure on file, rounded`,
      detail: `${examples.join('; ')}${rounded.length > 3 ? '; and more' : ''}. They are loaded as provided, so the rounded figure takes the exact one's place and the exact one stays in the record's history. Load the file that carries the exact figures after this one if they should win.`,
      where: [],
    });
  }
  if (redated.length) {
    findings.push({
      kind: 'period_end_on_file',
      severity: 'review',
      title: `${redated.length} quarter${redated.length === 1 ? ' is' : 's are'} dated differently from the statement on file`,
      detail: `${redated.map((one) => `${one.statement} is stored at ${dateWords(one.stored)}; the file says ${dateWords(one.read)}`).join('. ')}. The same quarter, so it loads onto the same statement, with the file's date.`,
      where: [],
    });
  }

  return { reading: { ...reading, findings: [...reading.findings, ...findings] }, same, rounded, restated, added, redated };
}
