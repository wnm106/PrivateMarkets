/**
 * The deal's collateral tab: its query, load and story, shared by the tab
 * (DealCollateral.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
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

export const POOL = `
  query DealCollateralPool($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
    domainTypes { domainCode domainName }
  }
`;

export const RECORDS = `
  query DealCollateralRecords($domainCode: String!, $asOfDate: Date, $knowledgeDate: DateTime) {
    attributeRegister(domainCode: $domainCode) {
      attributeCode attributeName dataType description displaySection displayGroup aggregationType weightAttributeCode listValues isVisible
    }
    entities(filter: { domainCode: $domainCode, isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityCode entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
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
  isVisible: boolean;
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
    const head = await run<{ deal: { attributes: Record<string, unknown> } | null; domainTypes: Array<{ domainCode: string; domainName: string }> }>(POOL, { dealId, ...dates });
    if (!current(head)) return null;
    if (head.error?.message) return { error: head.error.message };
    const domainCode = attributeText(head.data?.deal?.attributes?.DEAL_COLLATERAL_TYPE).trim();
    if (!domainCode) return { value: { noType: true, pool: null } };
    const body = await run<{
      attributeRegister: AttrRow[];
      entities: { edges: Array<{ node: { id: string; entityCode: string; entityName: string; attributes: Record<string, unknown>; childRelationships: Array<{ childEntityId: string; relationshipCode: string }> } }> };
    }>(RECORDS, { domainCode, ...dates });
    if (!current(body)) return null;
    if (body.error?.message) return { error: body.error.message };
    const attrs: CollateralAttr[] = (body.data?.attributeRegister || [])
      .filter((row) => row.isVisible)
      .map((row) => ({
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
    const records: CollateralRecord[] = (body.data?.entities.edges || [])
      .map((edge) => edge.node)
      .filter((node) => (node.childRelationships || []).some((rel) => rel.childEntityId === dealId))
      .map((node) => ({
        id: node.id,
        code: node.entityCode,
        name: node.entityName,
        values: Object.fromEntries(attrs.map((attr) => [attr.code, attributeText(node.attributes?.[attr.code]).trim()])),
      }));
    return { value: { noType: false, pool: {
      domainCode,
      domainName: head.data?.domainTypes.find((type) => type.domainCode === domainCode)?.domainName || domainCode,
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
