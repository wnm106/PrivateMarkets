/** The =TAP formula lives with the web app's copy button, in one place. */
export * from '@tapestrai/graphql/src/lib/tap-formula';
import { callsTapFunction, SHORT_NAME, withCurrentNamespace, withoutMissingShortNames, withShortNames } from '@tapestrai/graphql/src/lib/tap-formula';

/**
 * The cells to write again, with the formula to write:
 * - every call to the add-in's functions in a workbook that has their short names
 *   (TAP, TAPROW, TAPROWS, TAPCOUNT, as the add-in wrote them), written under them, so
 *   a report or an older workbook reads =TAP... throughout, working cells included;
 * - every call in a form Excel read from a file before the add-in loaded (it shows
 *   #NAME?, or =@TAPESTRAI.X / _xldudf_ in the formula bar), which Recalculate alone does
 *   not fix but typing again does;
 * - every call under the old TAPESTRY namespace, which Excel no longer knows.
 *
 * `shortNames` is the set of short names the workbook has; true stands for TAP alone and
 * false for none (as the add-in answered before the table functions had short names).
 */
export function tapCellsToReenter(
  formulas: unknown[][],
  values: unknown[][],
  shortNames: ReadonlySet<string> | boolean,
): Array<{ row: number; column: number; formula: string }> {
  const names = typeof shortNames === 'boolean' ? new Set(shortNames ? [SHORT_NAME] : []) : shortNames;
  const out: Array<{ row: number; column: number; formula: string }> = [];
  formulas.forEach((row, r) => row.forEach((formula, c) => {
    if (typeof formula !== 'string' || !formula.startsWith('=') || !callsTapFunction(formula)) return;
    const value = values[r]?.[c];
    const unread = typeof value === 'string' && value.startsWith('#NAME');
    const shortened = withShortNames(formula, names);
    const next = unread ? withoutMissingShortNames(shortened, names) : shortened;
    if (next !== formula || unread) out.push({ row: r, column: c, formula: next });
  }));
  return out;
}

/**
 * A table function (TAPESTRAI.ALLROWS, ROWFIELD, ROWCOUNT) as Excel read it from a file written
 * outside Excel: the stored _xldudf_ name back to TAPESTRAI.X, and no implicit "@" before it.
 * The old TAPESTRY namespace becomes TAPESTRAI. Null when the formula calls none of them.
 */
export function reenteredTableFormula(formula: string): string | null {
  if (!/(_xldudf_TAPESTR(?:AI|Y)_|TAPESTR(?:AI|Y)\.)(ALLROWS|ROWFIELD|ROWCOUNT)\s*\(/i.test(formula)) return null;
  return withCurrentNamespace(formula)
    .replace(/_xldudf_TAPESTRAI_(ALLROWS|ROWFIELD|ROWCOUNT)\b/gi, (_, name: string) => `TAPESTRAI.${name.toUpperCase()}`)
    .replace(/@\s*(?=TAPESTRAI\.(ALLROWS|ROWFIELD|ROWCOUNT)\b)/gi, '');
}
