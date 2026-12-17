/** The =TAP formula lives with the web app's copy button, in one place. */
export * from '@tapestrai/graphql/src/lib/tap-formula';
import { reenteredTapFormula, withCurrentNamespace } from '@tapestrai/graphql/src/lib/tap-formula';

/**
 * TAP cells Excel could not tie to the add-in: it read them before the add-in
 * loaded (a file written outside Excel, or opened before the add-in started), so
 * they show #NAME? and Recalculate alone does not fix them. Typing them again
 * does, so these are the cells to write again, with the formula to write.
 *
 * Also every cell that still calls the old TAPESTRY namespace, which Excel no longer
 * knows: it is written again under TAPESTRAI, whatever it shows.
 */
export function tapCellsToReenter(
  formulas: unknown[][],
  values: unknown[][],
  useShortName: boolean,
): Array<{ row: number; column: number; formula: string }> {
  const out: Array<{ row: number; column: number; formula: string }> = [];
  formulas.forEach((row, r) => row.forEach((formula, c) => {
    if (typeof formula !== 'string' || !formula.startsWith('=')) return;
    const renamed = withCurrentNamespace(formula);
    const legacy = renamed !== formula;
    const next = reenteredTapFormula(renamed, useShortName) ?? reenteredTableFormula(renamed) ?? (legacy ? renamed : null);
    if (!next) return;
    const value = values[r]?.[c];
    const unread = typeof value === 'string' && value.startsWith('#NAME');
    const storedForm = /^=\s*@|_xldudf_|!\s*_?xldudf/i.test(formula);
    if (unread || storedForm || legacy) out.push({ row: r, column: c, formula: next });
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
