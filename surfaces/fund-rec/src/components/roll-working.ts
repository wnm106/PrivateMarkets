/**
 * How a position's roll-forward figures are worked out, as the standard panel's table: the opening
 * value, each movement signed as it moves the value, the ending value as their total, and the check
 * it is held against. Every amount opens its own sources, or how it in turn is worked out.
 */
import type { SurfaceDerivation, SurfaceDerivationTable } from '@tapestrai/surface-sdk';
import { millions, shortDate } from '../lib/format';
import type { RecBind, RecRollPart, RecRollPartKey, RecRollParts } from '../lib/types';
import type { RecLink } from './RecInspect';

/** A position's roll-forward as one side works it: a figure per column, the sources of each, and the parts behind them. */
export interface RollSide {
  /** The position's name. */
  name: string;
  /** Which roll-forward, said once in each panel, e.g. "built from our transactions". */
  side: string;
  /** Column keys in order, as the grid shows them. */
  keys: string[];
  labels: string[];
  values: Array<number | null>;
  sources: RecBind[][];
  parts?: RecRollParts;
  /** The figure the ending value is held against, and the difference, when the side has one. */
  checks?: Array<{ label: string; value: number | null; sources?: RecBind[]; how?: () => SurfaceDerivation; difference?: boolean }>;
  /** Why the ending value could not be worked out, when it could not. */
  missing?: string | null;
}

const SIGNED: Record<string, Array<[RecRollPartKey, 1 | -1]>> = {
  open: [['begin', 1], ['beginAccrued', 1]],
  purchases: [['purchases', 1]],
  proceeds: [['repayments', -1], ['sales', -1], ['realized', -1]],
  received: [['beginAccrued', -1], ['interest', -1], ['fees', -1], ['endAccrued', 1]],
  interest: [['interest', 1]],
  fees: [['fees', 1]],
  pik: [['pik', 1]],
  amort: [['amort', 1]],
  realized: [['realized', 1]],
  unrealized: [['unrealizedChg', 1]],
  reported: [['endFv', 1], ['endAccrued', 1]],
};

const SAYS: Record<string, string> = {
  open: 'Fair value plus accrued interest at the prior certification.',
  purchases: 'What was bought in the period.',
  proceeds: 'Cash that came out of the position: repayments, sales at cost and the realized gain on them, each taken off the value.',
  received: 'Interest and fees paid in cash: what was owed at the start plus what was earned, less what is still owed at period end. Each is shown as it moves the value.',
  interest: 'Interest earned in the period.',
  fees: 'Fees and other income earned in the period.',
  pik: 'Interest paid in kind, added to the position.',
  amort: 'Discount or premium amortized in the period.',
  realized: 'Gain or loss realized on what was repaid or sold.',
  unrealized: 'The change in unrealized gain or loss over the period.',
  reported: 'Fair value plus accrued interest at period end, as reported.',
};

/** The roll-forward's own lines, in order: opening, cash flows, then P&L. Total P&L and the ending are worked from them. */
const LINES = ['open', 'purchases', 'proceeds', 'received', 'interest', 'fees', 'pik', 'amort', 'realized', 'unrealized'];
const PL = ['interest', 'fees', 'pik', 'amort', 'realized', 'unrealized'];
const ENDING = new Set(['work', 'ending']);

const text = (value: number | null | undefined) => (value == null ? '—' : millions(value));

function table(rows: SurfaceDerivationTable['rows']): SurfaceDerivationTable {
  return { label: 'Roll-forward', columns: ['$M'], rows };
}

function cell(value: number | null | undefined, opens: { source?: SurfaceDerivationTable['rows'][number]['cells'][number]['source']; how?: () => SurfaceDerivation }) {
  return { value: text(value), amount: value ?? null, ...opens };
}

/** A part's lines: itself, or its transactions under it when it sums more than one. */
function partRows(part: RecRollPart, sign: 1 | -1, link: RecLink): SurfaceDerivationTable['rows'] {
  const signed = part.value == null ? null : sign * part.value;
  const items = part.items ?? [];
  if (items.length > 1) {
    return [
      { label: part.label, cells: [cell(signed, link(part.sources, text(signed), part.label))] },
      ...items.map((item) => ({
        label: item.label, sub: shortDate(item.date), level: 1 as const,
        cells: [cell(sign * item.value, link(item.sources, text(sign * item.value), item.label))],
      })),
    ];
  }
  const sources = items.length === 1 ? items[0].sources : part.sources;
  return [{ label: part.label, sub: items.length === 1 ? shortDate(items[0].date) : undefined, plain: true, cells: [cell(signed, link(sources, text(signed), part.label))] }];
}

/**
 * How one column of a position's roll-forward is worked out, or null when it is one figure read from
 * one record (that figure opens its sources directly).
 */
export function rollWorking(side: RollSide, key: string, link: RecLink): SurfaceDerivation | null {
  const at = side.keys.indexOf(key);
  if (at < 0) return null;
  const label = side.labels[at];
  const value = side.values[at];
  const head = `${side.name}, ${side.side}.`;
  const lineOpens = (line: string) => {
    const index = side.keys.indexOf(line);
    const how = rollWorking(side, line, link);
    return how ? { how: () => how } : link(side.sources[index], text(side.values[index]), side.labels[index]);
  };

  if (ENDING.has(key)) {
    const rows: SurfaceDerivationTable['rows'] = LINES.filter((line) => side.keys.includes(line)).map((line) => {
      const index = side.keys.indexOf(line);
      return { label: side.labels[index], plain: true, cells: [cell(side.values[index], lineOpens(line))] };
    });
    rows.push({ label, total: true, cells: [cell(value, {})] });
    for (const check of side.checks ?? []) {
      const shown = check.difference && check.value != null && Math.abs(check.value) < 5000 ? 'Ties' : text(check.value);
      rows.push({
        label: check.label, plain: true,
        cells: [{ value: shown, amount: check.value ?? null, ...(check.how ? { how: check.how } : link(check.sources, shown, check.label)) }],
      });
    }
    return {
      title: label,
      value: text(value),
      formula: value == null
        ? `${head} ${side.missing || 'A figure the ending value needs is not on file'}, so the ending value cannot be worked out. The lines that are on file are below.`
        : `${head} The beginning value plus each movement in the period, signed as it moves the value, makes the ending value. The lines under the total are what it is held against.`,
      table: table(rows),
    };
  }

  if (key === 'pl') {
    const rows: SurfaceDerivationTable['rows'] = PL.filter((line) => side.keys.includes(line)).map((line) => {
      const index = side.keys.indexOf(line);
      return { label: side.labels[index], plain: true, cells: [cell(side.values[index], lineOpens(line))] };
    });
    rows.push({ label, total: true, cells: [cell(value, {})] });
    return { title: label, value: text(value), formula: `${head} Interest, fees, PIK, amortization, realized and unrealized added up.`, table: table(rows) };
  }

  if (key === 'diff') {
    const reported = side.keys.indexOf('reported');
    const work = side.keys.indexOf('work');
    return {
      title: label,
      value: text(value),
      formula: `${head} The reported ending value less the ending value the roll-forward works to.`,
      table: table([
        { label: side.labels[reported], plain: true, cells: [cell(side.values[reported], lineOpens('reported'))] },
        { label: `Less ${side.labels[work].toLowerCase()}`, plain: true, cells: [cell(side.values[work] == null ? null : -(side.values[work] as number), { how: () => rollWorking(side, 'work', link)! })] },
        { label, total: true, cells: [cell(value, {})] },
      ]),
    };
  }

  let signed = SIGNED[key];
  if (!signed || !side.parts) return null;
  // Unrealized taken from our book's balances, when no unrealized transaction is on file.
  if (key === 'unrealized' && side.parts.unrealizedNow) signed = [['unrealizedNow', 1], ['unrealizedPrior', -1]];
  const parts = signed.map(([part, sign]) => [side.parts![part], sign] as const).filter(([part]) => part);
  if (!parts.length) return null;
  if (parts.length === 1 && (parts[0][0]!.items?.length ?? 0) <= 1 && parts[0][0]!.sources.length <= 1) return null;
  const rows = parts.flatMap(([part, sign]) => partRows(part!, sign, link));
  rows.push({ label, total: true, cells: [cell(value, {})] });
  return { title: label, value: text(value), formula: `${head} ${SAYS[key] ?? ''}`.trim(), table: table(rows) };
}
