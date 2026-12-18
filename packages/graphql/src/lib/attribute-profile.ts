/**
 * The shape of one attribute's values across every record of a type, for
 * deriving data quality rules from the data rather than from a sample. Pure:
 * the analyze_attribute_values tool reads the values and passes them in.
 */

export interface ProfiledValue {
  entityId: string;
  entityCode: string;
  entityName: string;
  value: string | null;
  numeric: number | null;
  date: string | null;
  /** The value of the group-by attribute, when one was asked for. */
  group?: string | null;
  /** The value at the comparison date, when one was asked for. */
  previousNumeric?: number | null;
  previousValue?: string | null;
}

export interface Example {
  entityId: string;
  entityCode: string;
  entityName: string;
  value: string;
  previous?: string;
}

function round(value: number, places = 6): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** The value at a share (0 to 1) of the way through sorted numbers, interpolated. */
export function quantile(sorted: number[], share: number): number | null {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * share;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return round(sorted[low] + (sorted[high] - sorted[low]) * (position - low));
}

/** A value's shape: letters become A, digits 9, everything else stays. "XS0123456789" is "AA9999999999". */
export function shapeOf(value: string): string {
  return value.slice(0, 24).replace(/[A-Za-z]/g, 'A').replace(/[0-9]/g, '9');
}

function example(row: ProfiledValue, previous?: string | null): Example {
  return { entityId: row.entityId, entityCode: row.entityCode, entityName: row.entityName, value: String(row.value ?? row.numeric ?? ''), ...(previous != null ? { previous } : {}) };
}

export function numericProfile(rows: ProfiledValue[]) {
  const values = rows.filter((row) => row.numeric !== null && Number.isFinite(row.numeric)) as Array<ProfiledValue & { numeric: number }>;
  const sorted = values.map((row) => row.numeric).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  const variance = sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / sorted.length;
  const q1 = quantile(sorted, 0.25)!;
  const q3 = quantile(sorted, 0.75)!;
  const iqr = q3 - q1;
  const low = round(q1 - 3 * iqr);
  const high = round(q3 + 3 * iqr);
  const outliers = values.filter((row) => row.numeric < low || row.numeric > high).sort((a, b) => Math.abs(b.numeric - mean) - Math.abs(a.numeric - mean));
  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: round(mean),
    stdDev: round(Math.sqrt(variance)),
    percentiles: {
      p1: quantile(sorted, 0.01), p5: quantile(sorted, 0.05), p25: q1, p50: quantile(sorted, 0.5),
      p75: q3, p95: quantile(sorted, 0.95), p99: quantile(sorted, 0.99),
    },
    negative: sorted.filter((value) => value < 0).length,
    zero: sorted.filter((value) => value === 0).length,
    /** Beyond three interquartile ranges of the middle half: far enough out to be worth a rule. */
    outlierFences: { low, high },
    outliers: outliers.length,
    outlierExamples: outliers.slice(0, 10).map((row) => example(row)),
  };
}

export function textProfile(rows: ProfiledValue[]) {
  const values = rows.filter((row) => row.value !== null && row.value.trim() !== '');
  if (values.length === 0) return null;
  const counts = new Map<string, number>();
  const shapes = new Map<string, { count: number; example: string }>();
  let shortest = Infinity;
  let longest = 0;
  for (const row of values) {
    const value = row.value!.trim();
    counts.set(value, (counts.get(value) || 0) + 1);
    const shape = shapeOf(value);
    const seen = shapes.get(shape);
    shapes.set(shape, { count: (seen?.count || 0) + 1, example: seen?.example || value });
    shortest = Math.min(shortest, value.length);
    longest = Math.max(longest, value.length);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const topShapes = [...shapes.entries()].sort((a, b) => b[1].count - a[1].count);
  const dominant = topShapes[0];
  const dominantShare = dominant ? dominant[1].count / values.length : 0;
  const offShape = dominant && dominantShare >= 0.9 && dominantShare < 1
    ? values.filter((row) => shapeOf(row.value!.trim()) !== dominant[0]).slice(0, 10).map((row) => example(row))
    : [];
  return {
    count: values.length,
    distinct: counts.size,
    shortest,
    longest,
    topValues: top.slice(0, 15).map(([value, count]) => ({ value, count, share: round(count / values.length, 4) })),
    /** Every value is one of a few: a list the attribute could be held to. */
    looksLikeAList: counts.size <= 30 && values.length >= counts.size * 3,
    shapes: topShapes.slice(0, 8).map(([shape, seen]) => ({ shape, count: seen.count, share: round(seen.count / values.length, 4), example: seen.example })),
    /** Most values share one shape; these do not, and are worth a look. */
    offShapeExamples: offShape,
  };
}

export function dateProfile(rows: ProfiledValue[], asOf: string) {
  const values = rows.filter((row) => row.date) as Array<ProfiledValue & { date: string }>;
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a.date.localeCompare(b.date));
  const future = values.filter((row) => row.date > asOf);
  const ancient = values.filter((row) => row.date < '1900-01-01');
  return {
    count: values.length,
    earliest: sorted[0].date,
    latest: sorted[sorted.length - 1].date,
    afterAsOf: future.length,
    afterAsOfExamples: future.slice(0, 10).map((row) => example({ ...row, value: row.date })),
    before1900: ancient.length,
    before1900Examples: ancient.slice(0, 10).map((row) => example({ ...row, value: row.date })),
  };
}

/** How values moved between the comparison date and the as-of date, record by record. */
export function changeProfile(rows: ProfiledValue[]) {
  const pairs = rows.filter((row) => row.numeric !== null && row.previousNumeric !== null && row.previousNumeric !== undefined) as Array<
    ProfiledValue & { numeric: number; previousNumeric: number }
  >;
  const textPairs = rows.filter((row) => row.previousValue !== undefined);
  const changedText = textPairs.filter((row) => (row.previousValue ?? null) !== (row.value ?? null));
  if (pairs.length === 0) {
    return textPairs.length === 0
      ? null
      : { compared: textPairs.length, changed: changedText.length, changedExamples: changedText.slice(0, 10).map((row) => example(row, row.previousValue ?? '')) };
  }
  const moves = pairs
    .filter((row) => row.previousNumeric !== 0)
    .map((row) => ({ row, change: (row.numeric - row.previousNumeric) / Math.abs(row.previousNumeric) }));
  const sorted = moves.map((move) => Math.abs(move.change)).sort((a, b) => a - b);
  const over = (share: number) => moves.filter((move) => Math.abs(move.change) > share).length;
  return {
    compared: pairs.length,
    changed: pairs.filter((row) => row.numeric !== row.previousNumeric).length,
    signFlips: pairs.filter((row) => Math.sign(row.numeric) !== Math.sign(row.previousNumeric) && row.numeric !== 0 && row.previousNumeric !== 0).length,
    fromZero: pairs.filter((row) => row.previousNumeric === 0 && row.numeric !== 0).length,
    absoluteChangeShare: { p50: quantile(sorted, 0.5), p90: quantile(sorted, 0.9), p95: quantile(sorted, 0.95), p99: quantile(sorted, 0.99) },
    movedMoreThan: { '10%': over(0.1), '25%': over(0.25), '50%': over(0.5), '100%': over(1) },
    largestMoves: moves
      .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
      .slice(0, 10)
      .map((move) => ({ ...example(move.row, String(move.row.previousNumeric)), changeShare: round(move.change, 4) })),
  };
}

/** The same attribute group by group, so a rule can differ where the data does (by strategy, currency, vintage). */
export function groupProfile(rows: ProfiledValue[]) {
  const groups = new Map<string, ProfiledValue[]>();
  for (const row of rows) {
    const key = row.group == null || row.group === '' ? '(none)' : row.group;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 25)
    .map(([group, members]) => {
      const populated = members.filter((row) => row.numeric !== null || (row.value !== null && row.value.trim() !== '') || row.date);
      const numbers = members.map((row) => row.numeric).filter((value): value is number => value !== null).sort((a, b) => a - b);
      return {
        group,
        records: members.length,
        populated: populated.length,
        ...(numbers.length > 0 ? { min: numbers[0], p50: quantile(numbers, 0.5), max: numbers[numbers.length - 1] } : {}),
      };
    });
}

/** The whole profile, with missing values counted against every record of the type. */
export function profileAttribute(input: {
  rows: ProfiledValue[];
  totalRecords: number;
  dataType: string;
  asOf: string;
  compared: boolean;
  grouped: boolean;
}) {
  const { rows, totalRecords, dataType, asOf } = input;
  const populated = rows.filter((row) => row.numeric !== null || row.date !== null || (row.value !== null && row.value.trim() !== ''));
  const missing = rows.filter((row) => !populated.includes(row));
  const type = dataType.toUpperCase();
  return {
    records: totalRecords,
    profiled: rows.length,
    populated: populated.length,
    missing: totalRecords - populated.length,
    populatedShare: totalRecords ? round(populated.length / totalRecords, 4) : null,
    missingExamples: missing.slice(0, 10).map((row) => ({ entityId: row.entityId, entityCode: row.entityCode, entityName: row.entityName })),
    ...(type === 'NUMBER' ? { numeric: numericProfile(populated) } : {}),
    ...(type === 'DATE' || type === 'TIMESTAMP' ? { dates: dateProfile(populated, asOf) } : {}),
    ...(type !== 'NUMBER' && type !== 'DATE' && type !== 'TIMESTAMP' ? { text: textProfile(populated) } : {}),
    ...(input.compared ? { change: changeProfile(rows) } : {}),
    ...(input.grouped ? { groups: groupProfile(rows) } : {}),
  };
}
