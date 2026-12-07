/** The =TAP formula lives with the web app's copy button, in one place. */
export * from '@tapestrai/graphql/src/lib/tap-formula';
import { reenteredTapFormula } from '@tapestrai/graphql/src/lib/tap-formula';

/**
 * TAP cells Excel could not tie to the add-in: it read them before the add-in
 * loaded (a file written outside Excel, or opened before the add-in started), so
 * they show #NAME? and Recalculate alone does not fix them. Typing them again
 * does, so these are the cells to write again, with the formula to write.
 */
export function tapCellsToReenter(
  formulas: unknown[][],
  values: unknown[][],
  useShortName: boolean,
): Array<{ row: number; column: number; formula: string }> {
  const out: Array<{ row: number; column: number; formula: string }> = [];
  formulas.forEach((row, r) => row.forEach((formula, c) => {
    if (typeof formula !== 'string' || !formula.startsWith('=')) return;
    const next = reenteredTapFormula(formula, useShortName);
    if (!next) return;
    const value = values[r]?.[c];
    const unread = typeof value === 'string' && value.startsWith('#NAME');
    const storedForm = /^=\s*@|_xldudf_|!\s*_?xldudf/i.test(formula);
    if (unread || storedForm) out.push({ row: r, column: c, formula: next });
  }));
  return out;
}
