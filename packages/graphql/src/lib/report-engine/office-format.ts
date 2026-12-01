/**
 * The report's display formats (format.ts) as Office number formats, for the
 * PowerPoint and Excel writers: a cell keeps its raw value (dollars, a ratio, a date)
 * and Office shows it the way the report prints it. Pure.
 */
import { parseFormat } from './format';

/** An Excel and PowerPoint number format for one of the report's formats. */
export function officeNumberFormat(spec: string | undefined, opts: { axis?: boolean; hideZero?: boolean } = {}): string {
  const code = numberFormat(spec, opts.axis);
  // A format's third section is for zero: empty, a zero segment of a stack prints nothing.
  return opts.hideZero ? `${code.includes(';') ? code : `${code};-${code}`};` : code;
}

function numberFormat(spec: string | undefined, axis = false): string {
  let name = 'num';
  let d: number | null = null;
  try {
    const f = parseFormat(spec);
    name = f.name;
    d = f.decimals ?? (axis && ['usd_m', 'm', 'k', 'usd', 'num'].includes(f.name) ? 0 : null);
  } catch {
    /* fall through to a plain number */
  }
  const dec = (n: number) => (n > 0 ? `.${'0'.repeat(n)}` : '');
  switch (name) {
    case 'usd_m':
      return `"$"#,##0${dec(d ?? 1)},,"M";("$"#,##0${dec(d ?? 1)},,"M")`;
    case 'm':
      return `#,##0${dec(d ?? 1)},,;(#,##0${dec(d ?? 1)},,)`;
    case 'k':
      return `#,##0${dec(d ?? 0)},;(#,##0${dec(d ?? 0)},)`;
    case 'usd':
      return `"$"#,##0${dec(d ?? 0)};("$"#,##0${dec(d ?? 0)})`;
    case 'int':
      return '#,##0';
    case 'pct':
      return `0${dec(d ?? 1)}"%"`;
    case 'ratio_pct':
      return `0${dec(d ?? 1)}%`;
    case 'x':
      return `0${dec(d ?? 2)}"x"`;
    case 'bps':
      return `#,##0${dec(d ?? 0)}" bps"`;
    default:
      return `#,##0${dec(d ?? 1)}`;
  }
}

/** The Excel format for a report format, dates included; undefined when Excel should show text as it is. */
export function excelNumberFormat(spec: string | undefined): string | undefined {
  if (!spec) return undefined;
  const name = spec.split(':')[0];
  if (name === 'date') return 'd mmm yyyy';
  if (name === 'month') return 'mmm yyyy';
  if (['text', 'words', 'quarter', 'spread'].includes(name)) return undefined;
  return officeNumberFormat(spec);
}

/** Whether a report format is shown as a number (or date) in Excel rather than as its printed text. */
export const excelKeepsValue = (spec: string | undefined) => !spec || !['words', 'quarter', 'spread'].includes(spec.split(':')[0]);
