/**
 * Writing and reading =TAP formulas.
 *
 * Excel custom functions always carry a namespace, so the function itself is
 * TAPESTRAI.TAP. The add-in also defines a workbook name TAP, a LAMBDA that calls it
 * with the same four arguments (as-of and Known optional), so a person can write
 * =TAP("NAV", "FUND-1"). Everything the add-in writes is =TAP when that name is in the
 * workbook and =TAPESTRAI.TAP when it is not (another TAP name, or an Excel without LAMBDA).
 *
 * Until December 2026 the namespace was TAPESTRY. An add-in has one namespace, so
 * TAPESTRY.* calls in older workbooks are rewritten to TAPESTRAI.* when the pane opens
 * (withCurrentNamespace), and every reader here accepts both.
 */

export const FUNCTION_NAMESPACE = 'TAPESTRAI';
/** The namespace before the rename. Excel no longer knows it; the add-in rewrites it. */
export const LEGACY_FUNCTION_NAMESPACE = 'TAPESTRY';
/** The add-in's functions, as named in functions.json. */
export const FUNCTION_NAMES = ['TAP', 'ALLROWS', 'ROWFIELD', 'ROWCOUNT'] as const;
export const FUNCTION_ID = 'TAP';
export const QUALIFIED_FUNCTION = `${FUNCTION_NAMESPACE}.${FUNCTION_ID}`;
export const SHORT_NAME = 'TAP';
/**
 * How Excel keeps TAPESTRAI.TAP inside the .xlsx file. A file written outside Excel
 * (the report builder's workbooks) stores the call under this name, as Excel does,
 * so Excel can tie it to the add-in's function when the file opens.
 */
export const STORED_FUNCTION = `_xldudf_${FUNCTION_NAMESPACE}_${FUNCTION_ID}`;

/**
 * The workbook name that makes =TAP(...) work. ISOMITTED keeps the as-of and the Known
 * optional; either left out, or blank, reads today / what Tapestrai knows now, as the
 * function itself does.
 */
export const SHORT_NAME_FORMULA =
  `=LAMBDA(attribute, entity, [as_of], [known], ${QUALIFIED_FUNCTION}(attribute, entity, IF(ISOMITTED(as_of), "", as_of), IF(ISOMITTED(known), "", known)))`;
export const SHORT_NAME_COMMENT = 'Tapestrai: =TAP(attribute, record, [as_of], [known]). Added by the Tapestrai add-in.';

/**
 * What a workbook's TAP name is, read from its formula as Excel gives it back:
 * - 'current': the add-in's name as it is now (takes the Known);
 * - 'older': a TAP name an earlier add-in wrote (three arguments, or over the old
 *   TAPESTRY namespace), to be rewritten as SHORT_NAME_FORMULA;
 * - 'other': the workbook's own TAP name for something else, left alone.
 * Excel may return LAMBDA parameters as _xlpm.known and drop spaces, so this reads words, not text.
 */
export function shortNameState(formula: unknown): 'current' | 'older' | 'other' {
  const text = String(formula ?? '').toUpperCase().replace(/_XLFN\.|_XLPM\./g, '').replace(/\s+/g, '');
  if (!text.includes('LAMBDA(')) return 'other';
  const current = text.includes(`${QUALIFIED_FUNCTION}(`);
  const legacy = text.includes(`${LEGACY_FUNCTION_NAMESPACE}.${FUNCTION_ID}(`);
  if (!current && !legacy) return 'other';
  return current && /\[KNOWN\]|ISOMITTED\(KNOWN\)/.test(text) ? 'current' : 'older';
}

/** An argument is either a literal the builder quotes, or a cell reference or expression kept as written. */
export type FormulaArgument = { kind: 'text'; value: string } | { kind: 'expression'; value: string };

export interface TapFormula {
  attribute: FormulaArgument;
  entity: FormulaArgument;
  asOf: FormulaArgument | null;
  /** The Known date (a report's Known cell). Blank or absent reads what Tapestrai knows now. */
  known?: FormulaArgument | null;
}

export function quoteExcelString(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function render(argument: FormulaArgument): string {
  return argument.kind === 'text' ? quoteExcelString(argument.value) : argument.value;
}

/** A cell reference (B2, $B$2, Sheet1!B2, 'My sheet'!B2) or a defined name. */
export function looksLikeReference(value: string): boolean {
  const text = value.trim();
  return /^(?:(?:'[^']+'|[A-Za-z_][\w.]*)!)?\$?[A-Za-z]{1,3}\$?\d{1,7}$/.test(text);
}

/** The as-of a person typed in the builder: a date, a cell reference, or nothing. */
export function asOfArgument(input: string): FormulaArgument | null {
  const text = input.trim();
  if (!text) return null;
  if (looksLikeReference(text)) return { kind: 'expression', value: text.replace(/^=/, '') };
  return { kind: 'text', value: text };
}

export function buildTapFormula(formula: TapFormula, useShortName: boolean): string {
  const name = useShortName ? SHORT_NAME : QUALIFIED_FUNCTION;
  const args = [render(formula.attribute), render(formula.entity)];
  if (formula.asOf || formula.known) args.push(formula.asOf ? render(formula.asOf) : '""');
  if (formula.known) args.push(render(formula.known));
  return `=${name}(${args.join(', ')})`;
}

/**
 * The =TAP formula for one value shown in Tapestrai.
 *
 * The record is named by its code and the attribute by its code: names can
 * repeat or be renamed, which would make the cell #N/A. The as-of is written
 * as DATE(y,m,d), which reads the same whatever date format Excel uses, and
 * only when it is not today, so a plain formula keeps following today.
 */
export function tapFormulaForValue(
  value: { attributeCode: string; entityCode: string; asOfDate?: string | null },
  today: string,
  useShortName = true,
): string {
  const day = (value.asOfDate || '').slice(0, 10);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const asOf: FormulaArgument | null = match && day !== today.slice(0, 10)
    ? { kind: 'expression', value: `DATE(${Number(match[1])},${Number(match[2])},${Number(match[3])})` }
    : null;
  return buildTapFormula({
    attribute: { kind: 'text', value: value.attributeCode },
    entity: { kind: 'text', value: value.entityCode },
    asOf,
  }, useShortName);
}

/** Split a function's argument list at top-level commas. Quotes and brackets are respected. */
export function splitArguments(text: string): string[] | null {
  const args: string[] = [];
  let depth = 0;
  let inString = false;
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      current += char;
      if (char === '"') {
        if (text[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          inString = false;
        }
      }
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '(' || char === '{' || char === '[') depth += 1;
    else if (char === ')' || char === '}' || char === ']') depth -= 1;
    if (depth < 0) return null;
    if (char === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (inString || depth !== 0) return null;
  args.push(current.trim());
  return args;
}

function parseArgument(text: string): FormulaArgument | null {
  if (!text) return null;
  const quoted = text.match(/^"((?:[^"]|"")*)"$/);
  if (quoted) return { kind: 'text', value: quoted[1].replace(/""/g, '"') };
  return { kind: 'expression', value: text };
}

/** A cell formula that is exactly one TAP call, or null. */
export function parseTapFormula(formula: unknown): TapFormula | null {
  if (typeof formula !== 'string') return null;
  // Also the forms Excel shows when it read the call before the add-in loaded:
  // =@TAPESTRAI.TAP(...), =_xldudf_TAPESTRAI_TAP(...), ='FUNCRES.XLAM'!_xldudf_TAPESTRAI_TAP(...),
  // and the same under the old TAPESTRY namespace.
  const match = formula.trim().match(/^=\s*@?\s*(?:(?:'[^']*'|[\w.]+)!)?(?:TAPESTR(?:AI|Y)\.TAP|_xldudf_TAPESTR(?:AI|Y)_TAP|TAP)\s*\(([\s\S]*)\)\s*$/i);
  if (!match) return null;
  const args = splitArguments(match[1]);
  if (!args || args.length < 2 || args.length > 4) return null;
  const attribute = parseArgument(args[0]);
  const entity = parseArgument(args[1]);
  if (!attribute || !entity) return null;
  const parsed: TapFormula = { attribute, entity, asOf: args[2] ? parseArgument(args[2]) : null };
  if (args[3]) parsed.known = parseArgument(args[3]);
  return parsed;
}

/**
 * The formula to write back into a TAP cell so Excel reads it afresh: the same
 * arguments, as =TAP(...) when the workbook has the TAP name, else =TAPESTRAI.TAP(...).
 * Null when the cell is not one TAP call.
 */
export function reenteredTapFormula(formula: unknown, useShortName: boolean): string | null {
  const parsed = parseTapFormula(formula);
  return parsed ? buildTapFormula(parsed, useShortName) : null;
}

/** A call under the old namespace (no lookbehind: older Mac Excel web views lack it), as typed (TAPESTRY.ROWFIELD) or as Excel stores it (_xldudf_TAPESTRY_ROWFIELD). */
const LEGACY_CALL = new RegExp(
  `(^|[^\\w.])(?:${LEGACY_FUNCTION_NAMESPACE}\\.|_xldudf_${LEGACY_FUNCTION_NAMESPACE}_)(${FUNCTION_NAMES.join('|')})(?=\\s*\\()`,
  'gi',
);

/**
 * The formula with every call under the old TAPESTRY namespace renamed to TAPESTRAI,
 * keeping the form it was in (TAPESTRY.TAP to TAPESTRAI.TAP, _xldudf_TAPESTRY_TAP to
 * _xldudf_TAPESTRAI_TAP). Text inside quotes is left as it is. The same string when
 * there is nothing to rename.
 */
export function withCurrentNamespace(formula: string): string {
  if (!/TAPESTRY/i.test(formula)) return formula;
  // Split on string literals ("..." with "" inside) so only the formula's own words change.
  return formula.split(/("(?:[^"]|"")*")/).map((part, index) => (index % 2 === 1 ? part : part.replace(
    LEGACY_CALL,
    (whole: string, before: string, name: string) =>
      before + (whole.slice(before.length).startsWith('_') ? `_xldudf_${FUNCTION_NAMESPACE}_` : `${FUNCTION_NAMESPACE}.`) + name.toUpperCase(),
  ))).join('');
}
