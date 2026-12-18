/**
 * The deal's collateral tab: its query, load and story, shared by the tab
 * (DealCollateral.tsx) and the assistant's surface reader. Server-safe.
 */
import {
  byBalance,
  poolColumns,
  poolFigures,
  primaryBalance,
  strata,
  strataFields,
  type CollateralAttr,
  type CollateralRecord,
} from '../collateral-view';
import { type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

export const COLLATERAL_TAB = {
  label: 'Collateral',
  purpose: 'The pool of collateral the facility lends against: its size, its averages, how it breaks down, and every record in it.',
};

export const HOW_TO_READ = 'collateralType is the kind of collateral the deal lends against. totals add up each summed field over every record linked to the deal; averages are weighted by the field named in weightedBy. strata break the pool\'s balance (balanceField) down by each listed field, as a share of the whole pool, largest first. records lists the largest records first, capped at 60. Eligibility and advance rates are on the Borrowing base tab, not here.';

/** The deal's collateral, read on the server: only its own records, values as one array per record. */
export const POOL = `
  query DealCollateralPool($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    collateralPool(dealId: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;

export interface AttrRow {
  attributeCode: string;
  attributeName: string;
  dataType: string;
  description?: string | null;
  displaySection?: string | null;
  displayGroup?: number | null;
  aggregationType?: string | null;
  weightAttributeCode?: string | null;
  listValues?: string[] | null;
}

interface PoolAnswer {
  noType: boolean;
  domainCode: string | null;
  domainName: string | null;
  attrs: AttrRow[];
  records: Array<{ id: string; code: string; name: string; values: string[] }>;
}

export interface Pool {
  domainCode: string;
  domainName: string;
  attrs: CollateralAttr[];
  records: CollateralRecord[];
}

export const RECORD_CAP = 60;

/**
 * The deal's collateral pool: the records of the collateral type the deal names, linked to the
 * deal, with that type's visible attributes. `current` says whether a page still wants the
 * answer; null means it no longer does.
 */
export async function loadCollateral(
  run: Run,
  input: { dealId: string } & DealDates,
  current: (result: { aborted?: boolean }) => boolean = (result) => !result.aborted,
): Promise<Loaded<{ noType: boolean; pool: Pool | null }> | null> {
  const { dealId, asOfDate, knowledgeDate } = input;
  const dates = { asOfDate: asOfDate || undefined, knowledgeDate: knowledgeDate || undefined };
  const result = await run<{ collateralPool: PoolAnswer | null }>(POOL, { dealId, ...dates });
  if (!current(result)) return null;
  if (result.error?.message) return { error: result.error.message };
  const answer = result.data?.collateralPool;
  if (!answer || answer.noType || !answer.domainCode) return { value: { noType: true, pool: null } };
  const attrs: CollateralAttr[] = answer.attrs.map((row) => ({
    code: row.attributeCode,
    name: row.attributeName,
    dataType: row.dataType,
    description: row.description,
    section: row.displaySection,
    group: row.displayGroup,
    aggregation: row.aggregationType,
    weight: row.weightAttributeCode,
    listValues: row.listValues || [],
  }));
  const records: CollateralRecord[] = answer.records.map((record) => ({
    id: record.id,
    code: record.code,
    name: record.name,
    values: Object.fromEntries(attrs.map((attr, index) => [attr.code, (record.values[index] || '').trim()])),
  }));
  return { value: { noType: false, pool: {
    domainCode: answer.domainCode,
    domainName: answer.domainName || answer.domainCode,
    attrs,
    records,
  } } };
}

/** What the tab draws: the balance field, the pool's totals and averages, its strata and its records by balance. */
export function collateralView(pool: Pool | null) {
    if (!pool) return null;
    const balance = primaryBalance(pool.attrs);
    const figures = poolFigures(pool.attrs, pool.records);
    const fields = balance ? strataFields(pool.attrs) : [];
    const breakdowns = balance ? fields.map((field) => ({ field, rows: strata(field, balance, pool.records) })) : [];
    return { balance, figures, breakdowns, columns: poolColumns(pool.attrs), sorted: byBalance(pool.records, balance) };
}

/** The tab as the assistant reads it. */
export function collateralTab(input: {
  loading: boolean; pool: Pool | null; noType: boolean; view: ReturnType<typeof collateralView>; asOfDate: string;
}): SurfaceTab {
  const { loading, pool, noType, view, asOfDate } = input;
  return {
  ...COLLATERAL_TAB,
  howToRead: HOW_TO_READ,
  data: loading && !pool ? null : noType ? { note: 'This deal does not name a collateral type, so it has no collateral pool.' } : !pool || !view ? null : {
    collateralType: pool.domainName,
    asOfDate,
    recordCount: pool.records.length,
    balanceField: view.balance?.name ?? null,
    totals: view.figures.filter((f) => f.kind === 'SUM').map((f) => ({ field: f.attr.name, value: f.value })),
    averages: view.figures.filter((f) => f.kind === 'WEIGHTED_AVG').map((f) => ({ field: f.attr.name, value: f.value == null ? null : Number(f.value.toFixed(2)), weightedBy: f.weightName })),
    strata: view.breakdowns.map((b) => ({ field: b.field.name, rows: b.rows.slice(0, 12).map((r) => ({ value: r.value, records: r.count, balance: r.balance, sharePct: Number(r.share.toFixed(1)) })) })),
    records: view.sorted.slice(0, RECORD_CAP).map((record) => ({ name: record.name, ...Object.fromEntries(view.columns.map((c) => [c.name, record.values[c.code] || null])) })),
  },
};
}
