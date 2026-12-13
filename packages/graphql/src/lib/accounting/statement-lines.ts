/**
 * A book's statements laid out in the NAV chart's lines: the same lines the NAV statement and the
 * fund administrator use, so the two sets on Accounting > Statements show the same line items.
 * Pure.
 *
 * Each account reports on one chart line (accounting.accounts.statement_line). A line adds up the
 * accounts on it, and they are shown under it. A line with a ledgerSum (navLine.ledgerSum on its
 * attribute) is worked out from other lines instead: the totals, and lines no account posts to,
 * such as accumulated results or the changes in net assets. An account on no line is listed
 * apart, so nothing in the trial balance goes missing.
 */
import { money } from './money';
import type { StatementAccount, StatementRow } from './statements';

/** One part of a ledgerSum: a line, or every line of a role in a section. */
export interface LedgerSumPart {
  line?: string;
  section?: string;
  role?: string;
  /** -1 takes it away. */
  sign?: number;
  /** The figure the day before the period, or what moved over it. Default: the end of the period. */
  at?: 'opening' | 'moved';
}

/** A NAV chart line, as accounting.setup_for hands it out. */
export interface StatementLineDef {
  code: string;
  name: string;
  section: string;
  role: string;
  indent: number;
  order: number;
  ledgerSum?: LedgerSumPart[] | null;
}

/** The book statements laid out in chart lines, and which statement each section belongs to. */
export type ChartStatementKind = 'BS' | 'OPS' | 'CHANGES';
const KIND_OF_SECTION = (section: string): ChartStatementKind | null =>
  section.startsWith('BS_') ? 'BS' : section === 'OPS' ? 'OPS' : section === 'CHANGES' ? 'CHANGES' : null;

/** An account's balance on its normal side: debit for assets and expenses, credit for the rest. */
const normal = (account: Pick<StatementAccount, 'type'>, amount: number) => (account.type === 'ASSET' || account.type === 'EXPENSE' ? amount : -amount);

interface Figure {
  /** The end of the period (a balance-sheet line) or what moved over it (operations). */
  now: number;
  /** The day before the period, on a balance-sheet line. */
  opening: number;
}

export interface ChartRowPart {
  label: string;
  amount: number;
}

export interface ChartStatementRow extends StatementRow {
  /** The chart line the row is, or reports under. */
  line: string;
  /** How a worked-out line is worked out, and its parts, for right-click. */
  formula?: string;
  parts?: ChartRowPart[];
}

export interface ChartStatementsInput {
  lines: StatementLineDef[];
  accounts: StatementAccount[];
  /** Each account's chart line. */
  lineOf: (account: string) => string | null | undefined;
  /** Lines the fund's NAV statement shows: they are shown here too, even at nothing. */
  onNavStatement?: ReadonlySet<string>;
}

export interface ChartStatements {
  BS: ChartStatementRow[];
  OPS: ChartStatementRow[];
  CHANGES: ChartStatementRow[];
  /** Accounts with a balance or a movement that report on no chart line. */
  unplaced: StatementAccount[];
  /** The figure of each line, for tests and the published tab. */
  figures: Record<string, Figure>;
}

const AT_LABEL = { opening: ', day before', moved: ', moved' } as const;

export function chartStatements(input: ChartStatementsInput): ChartStatements {
  const chart = input.lines.filter((line) => KIND_OF_SECTION(line.section) && line.role !== 'NOTE').sort((a, b) => a.order - b.order || a.code.localeCompare(b.code));
  const byCode = new Map(chart.map((line) => [line.code, line]));
  const leaves = input.accounts.filter((row) => !row.heading);
  const accountsOn = new Map<string, StatementAccount[]>();
  const unplaced: StatementAccount[] = [];
  for (const account of leaves) {
    const code = input.lineOf(account.account);
    const line = code ? byCode.get(code) : undefined;
    if (line && line.role !== 'HEADER') accountsOn.set(line.code, [...(accountsOn.get(line.code) || []), account]);
    else if (account.closing !== 0 || account.opening !== 0) unplaced.push(account);
  }

  const accountFigure = (account: StatementAccount, kind: ChartStatementKind): Figure => (kind === 'OPS'
    ? { now: money(normal(account, account.closing - account.opening)), opening: 0 }
    : { now: money(normal(account, account.closing)), opening: money(normal(account, account.opening)) });

  const figures: Record<string, Figure> = {};
  const working = new Set<string>();
  const partsOf = (line: StatementLineDef) => (line.ledgerSum || []).flatMap((part) => {
    if (part.line) return byCode.has(part.line) ? [{ line: byCode.get(part.line)!, sign: part.sign ?? 1, at: part.at }] : [];
    return chart.filter((other) => other.section === part.section && other.role === (part.role || 'LINE') && other.code !== line.code)
      .map((other) => ({ line: other, sign: part.sign ?? 1, at: part.at }));
  });
  const figure = (line: StatementLineDef): Figure => {
    if (figures[line.code]) return figures[line.code];
    if (working.has(line.code)) return { now: 0, opening: 0 }; // A loop in the chart's sums adds nothing.
    working.add(line.code);
    const kind = KIND_OF_SECTION(line.section)!;
    let result: Figure;
    if (line.ledgerSum?.length) {
      result = partsOf(line).reduce<Figure>((sum, part) => {
        const value = figure(part.line);
        const now = part.at === 'opening' ? value.opening : part.at === 'moved' ? value.now - value.opening : value.now;
        return { now: sum.now + part.sign * now, opening: sum.opening + part.sign * (part.at ? 0 : value.opening) };
      }, { now: 0, opening: 0 });
    } else {
      result = (accountsOn.get(line.code) || []).reduce<Figure>((sum, account) => {
        const value = accountFigure(account, kind);
        return { now: sum.now + value.now, opening: sum.opening + value.opening };
      }, { now: 0, opening: 0 });
    }
    working.delete(line.code);
    figures[line.code] = { now: money(result.now), opening: money(result.opening) };
    return figures[line.code];
  };
  for (const line of chart) figure(line);

  // What is shown: a line with accounts that moved or carry a balance, a line on the fund's NAV
  // statement, and a worked-out line any of whose parts is shown. A heading shows when a line under it does.
  const shown = new Map<string, boolean>();
  const showing = new Set<string>();
  const isShown = (line: StatementLineDef): boolean => {
    if (shown.has(line.code)) return shown.get(line.code)!;
    if (showing.has(line.code)) return false;
    showing.add(line.code);
    const active = (accountsOn.get(line.code) || []).some((account) => account.closing !== 0 || account.opening !== 0);
    const result = line.role !== 'HEADER' && (active || !!input.onNavStatement?.has(line.code) || (!!line.ledgerSum?.length && partsOf(line).some((part) => isShown(part.line))));
    showing.delete(line.code);
    shown.set(line.code, result);
    return result;
  };

  // A worked-out subtotal that only repeats one line is left out, unless the NAV statement shows it:
  // a subtotal of named lines with one of them shown (net realized gain, total, over the one
  // realized line), and a subtotal that is the one part shown of the total after it (expenses
  // before waivers, when there are no waivers).
  const repeats = new Set<string>();
  for (const line of chart) {
    if (!line.ledgerSum?.length || !isShown(line)) continue;
    const reaching = partsOf(line).filter((part) => isShown(part.line));
    if (reaching.length !== 1) continue;
    const only = reaching[0].line;
    if (line.role === 'SUBTOTAL' && line.ledgerSum.every((part) => part.line) && !only.ledgerSum?.length) repeats.add(line.code);
    if (only.role === 'SUBTOTAL' && only.ledgerSum?.length && KIND_OF_SECTION(only.section) === KIND_OF_SECTION(line.section)) repeats.add(only.code);
  }
  for (const code of [...repeats]) if (input.onNavStatement?.has(code)) repeats.delete(code);

  const rowsFor = (kind: ChartStatementKind): ChartStatementRow[] => {
    const lines = chart.filter((line) => KIND_OF_SECTION(line.section) === kind);
    const rows: ChartStatementRow[] = [];
    let heading: StatementLineDef | null = null;
    let headingShown = false;
    const amounts = (value: Figure) => (kind === 'BS' ? [value.now, value.opening] : [value.now]);
    for (const line of lines) {
      if (line.role === 'HEADER') { heading = line; headingShown = false; continue; }
      if (!isShown(line) || repeats.has(line.code)) continue;
      if (heading && !headingShown) {
        rows.push({ key: heading.code, line: heading.code, label: heading.name, level: 0, kind: 'heading', amounts: kind === 'BS' ? [null, null] : [null] });
        headingShown = true;
      }
      const value = figure(line);
      const total = line.role === 'TOTAL' || line.role === 'SUBTOTAL';
      const level = total ? 0 : 1 + Math.max(0, line.indent - 1);
      const parts = line.ledgerSum?.length
        ? partsOf(line).filter((part) => isShown(part.line) || figure(part.line).now !== 0).map((part) => {
            const of = figure(part.line);
            const amount = part.at === 'opening' ? of.opening : part.at === 'moved' ? money(of.now - of.opening) : of.now;
            return { label: `${part.sign < 0 ? '− ' : '+ '}${part.line.name}${part.at ? AT_LABEL[part.at] : ''}`, amount };
          })
        : undefined;
      rows.push({
        key: line.code, line: line.code, label: line.name, level, kind: total ? 'total' : 'line', amounts: amounts(value),
        ...(parts ? { formula: 'Worked out from the lines above it.', parts } : {}),
      });
      if (!line.ledgerSum?.length) {
        for (const account of accountsOn.get(line.code) || []) {
          if (account.closing === 0 && account.opening === 0) continue;
          const own = accountFigure(account, kind);
          rows.push({ key: `${line.code}:${account.account}`, line: line.code, label: `${account.account} ${account.name}`, level: level + 1, kind: 'line', amounts: amounts(own), account: account.account });
        }
      }
    }
    return rows;
  };

  return { BS: rowsFor('BS'), OPS: rowsFor('OPS'), CHANGES: rowsFor('CHANGES'), unplaced, figures };
}
