/**
 * What a financial package or a compliance certificate is read against: the
 * statement record's fields and aliases, the borrower's statements on file,
 * the covenants on its deals (inactive ones too, since a certificate can
 * restate them), and each statement line's value at a test date.
 *
 * Everything is read as the caller, through the shared readers, so a run sees
 * what the pages see. Statement values come from the statement book, the same
 * projection the borrower's pages use; covenant values from the covenant test.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { readStatementRegister, readStatementSeries } from './borrower-financials-store';
import { mapCovenantTest } from './covenant-test';
import { asOfDate, knowledgeInstant, links, loadEntities, loadEntityStates, numeric, text, valuesFor } from './fund-surface';
import { projectStatementBook, statementAttributesFromRegister, type RegisterAttribute } from './statement-book';
import type { CatalogLine } from './financial-package/statement-reading';
import type { LineValue, OnFileCovenant, OnFileLine } from './financial-package/covenant-check';
import type { Measure } from './financial-package/certificate-reading';
import type { PeriodBasis } from './financial-package/periods';
import { BASIS_FIELD, PERIOD_TYPE_FIELD, PLAN_LINK, REPORTED_LINK, type StatementPeriodType } from './financial-package/load-table';

const STATEMENT_PERIOD_TYPES: StatementPeriodType[] = ['MONTH', 'QUARTER', 'YTD', 'LTM', 'YEAR'];

const DEAL_OF_BORROWER = 'DEAL_ISSUER';
const COVENANT_OF_DEAL = 'COVENANT_DEAL';
const COMPONENT_OF_COVENANT = 'COMPONENT_COVENANT';

export interface StatementCatalog {
  catalog: CatalogLine[];
  register: RegisterAttribute[];
}

/** The statement record's fields, each with its stored aliases. */
export async function statementCatalog(supabase: SupabaseClient): Promise<StatementCatalog> {
  const register = (await readStatementRegister(supabase)) as Array<RegisterAttribute & { id?: string }>;
  const ids = register.map((row) => row.id).filter((id): id is string => Boolean(id));
  const aliases = new Map<string, string[]>();
  if (ids.length) {
    const { data, error } = await supabase.from('attribute_aliases').select('attribute_id, alias_label, is_active').in('attribute_id', ids);
    if (!error) {
      for (const row of (data || []) as Array<{ attribute_id: string; alias_label: string; is_active: boolean }>) {
        if (row.is_active === false) continue;
        aliases.set(row.attribute_id, [...(aliases.get(row.attribute_id) || []), row.alias_label]);
      }
    }
  }
  const catalog: CatalogLine[] = register.map((row) => ({
    code: row.attributeCode,
    name: row.attributeName,
    section: row.displaySection ?? null,
    derived: Boolean(row.derivationFormula),
    rollup: row.periodRollup ?? null,
    dataType: row.dataType ?? null,
    displayFormat: row.displayFormat ?? null,
    aliases: row.id ? aliases.get(row.id) || [] : [],
  }));
  return { catalog, register };
}

export interface StatementOnFile {
  id: string;
  code: string;
  name: string;
  end: string;
  basis: PeriodBasis;
  /** How long a period it covers. Quarter when the statement does not say. */
  periodType: StatementPeriodType;
  /** What the statement holds now, by field code: figures and dates as stored. */
  stored?: Record<string, number | string>;
}

/** The borrower's statements on file: its reported quarters, and its budgets and forecasts. */
export async function issuerStatements(supabase: SupabaseClient, issuerId: string): Promise<StatementOnFile[]> {
  const asOf = asOfDate(null);
  const knowledge = knowledgeInstant(null);
  const [reported, planned] = await Promise.all([
    readStatementSeries(supabase, issuerId, asOf, knowledge, REPORTED_LINK),
    readStatementSeries(supabase, issuerId, asOf, knowledge, PLAN_LINK).catch(() => ({ periods: [] as Awaited<ReturnType<typeof readStatementSeries>>['periods'], storedOf: new Map<string, Record<string, number | string>>() })),
  ]);
  const ids = [...reported.periods, ...planned.periods].map((period) => period.entityId).filter((id): id is string => Boolean(id));
  const codes = new Map((await loadEntities(supabase, ids)).map((row) => [row.id, row.entity_code]));
  // Each statement's key beyond its issuer and end: whether a plan is a budget, a forecast or our underwritten case, and how long a period
  // each covers. A reported statement is Actual by its link.
  const basisOf = new Map<string, PeriodBasis>();
  const typeOf = new Map<string, StatementPeriodType>();
  const { data: fields } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', [BASIS_FIELD, PERIOD_TYPE_FIELD]);
  const fieldOf = new Map(((fields || []) as Array<{ id: string; attribute_code: string }>).map((row) => [row.attribute_code, { id: row.id, code: row.attribute_code }]));
  if (ids.length && fieldOf.size) {
    const values = await valuesFor(supabase, ids, fieldOf, asOf, knowledge);
    const basisId = fieldOf.get(BASIS_FIELD)?.id;
    const typeId = fieldOf.get(PERIOD_TYPE_FIELD)?.id;
    for (const id of ids) {
      const basis = basisId ? text(values.get(`${id}|${basisId}`)).toUpperCase() : '';
      if (basis === 'BUDGET' || basis === 'FORECAST' || basis === 'UNDERWRITTEN' || basis === 'ACTUAL') basisOf.set(id, basis);
      const type = typeId ? text(values.get(`${id}|${typeId}`)).toUpperCase() : '';
      if (STATEMENT_PERIOD_TYPES.includes(type as StatementPeriodType)) typeOf.set(id, type as StatementPeriodType);
    }
  }
  const onFile = (period: { entityId?: string; entityName?: string; end: string }, basis: PeriodBasis, stored?: Record<string, number | string>): StatementOnFile => ({
    id: period.entityId!, code: codes.get(period.entityId!) || '', name: period.entityName || '', end: period.end.slice(0, 10),
    basis, periodType: typeOf.get(period.entityId!) || 'QUARTER', stored,
  });
  return [
    ...reported.periods.map((period) => onFile(period, 'ACTUAL', reported.storedOf.get(period.entityId!))),
    ...planned.periods.map((period) => onFile(period, basisOf.get(period.entityId!) === 'BUDGET' || basisOf.get(period.entityId!) === 'UNDERWRITTEN' ? basisOf.get(period.entityId!)! : 'FORECAST', planned.storedOf?.get(period.entityId!))),
  ];
}

export interface DealOnFile {
  id: string;
  code: string;
  name: string;
}

const entityRows = loadEntityStates;

async function attributeIds(supabase: SupabaseClient, codes: string[]): Promise<Map<string, { id: string; code: string }>> {
  const { data, error } = await supabase.from('attribute_register').select('id, attribute_code').in('attribute_code', codes);
  if (error) throw new Error(error.message);
  return new Map(((data || []) as Array<{ id: string; attribute_code: string }>).map((row) => [row.attribute_code, { id: row.id, code: row.attribute_code }]));
}

const COVENANT_FIELDS = ['COVENANT_METRIC', 'COVENANT_DIRECTION', 'COVENANT_LEVEL', 'COVENANT_FIRST_TEST'];
const COMPONENT_FIELDS = ['COMPONENT_SIDE', 'COMPONENT_LINE', 'COMPONENT_SIGN', 'COMPONENT_MEASURE', 'COMPONENT_CAP_TYPE', 'COMPONENT_CAP_VALUE'];

/**
 * The borrower's deals and every covenant on them, active or not, with the lines
 * of each definition. An active covenant carries the platform's value at the
 * test date; an inactive one is not tested, so it has none.
 */
export async function covenantsOnFile(supabase: SupabaseClient, issuerId: string, testDate: string): Promise<{ deals: DealOnFile[]; covenants: Array<OnFileCovenant & { dealId: string }> }> {
  const asOf = asOfDate(null);
  const knowledge = knowledgeInstant(null);
  const dealLinks = await links(supabase, DEAL_OF_BORROWER, 'child_entity_id', [issuerId], asOf, knowledge);
  const dealIds = [...new Set(dealLinks.map((row) => row.parent_entity_id))];
  const deals = (await entityRows(supabase, dealIds)).filter((row) => row.is_active !== false).map((row) => ({ id: row.id, code: row.entity_code, name: row.entity_name }));
  const covenantLinks = await links(supabase, COVENANT_OF_DEAL, 'child_entity_id', deals.map((deal) => deal.id), asOf, knowledge);
  const dealOf = new Map(covenantLinks.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const covenantRows = await entityRows(supabase, [...dealOf.keys()]);
  const fields = await attributeIds(supabase, [...COVENANT_FIELDS, ...COMPONENT_FIELDS]);
  const covenantFields = new Map(COVENANT_FIELDS.filter((code) => fields.has(code)).map((code) => [code, fields.get(code)!]));
  const componentFields = new Map(COMPONENT_FIELDS.filter((code) => fields.has(code)).map((code) => [code, fields.get(code)!]));
  // The level and definition that apply to the quarter tested.
  const covenantValues = await valuesFor(supabase, covenantRows.map((row) => row.id), covenantFields, testDate, knowledge);
  const componentLinks = await links(supabase, COMPONENT_OF_COVENANT, 'child_entity_id', covenantRows.map((row) => row.id), testDate, knowledge);
  const componentRows = await entityRows(supabase, componentLinks.map((row) => row.parent_entity_id));
  const componentValues = await valuesFor(supabase, componentRows.map((row) => row.id), componentFields, testDate, knowledge);
  const valueOf = (map: typeof covenantValues, entityId: string, code: string, of: Map<string, { id: string }>) => map.get(`${entityId}|${of.get(code)?.id}`);

  const covenants: Array<OnFileCovenant & { dealId: string }> = [];
  for (const row of covenantRows) {
    const lines: OnFileLine[] = componentLinks
      .filter((link) => link.child_entity_id === row.id)
      .map((link) => componentRows.find((component) => component.id === link.parent_entity_id))
      .filter((component): component is NonNullable<typeof component> => Boolean(component))
      .map((component) => ({
        code: text(valueOf(componentValues, component.id, 'COMPONENT_LINE', componentFields)),
        name: component.entity_name,
        side: (text(valueOf(componentValues, component.id, 'COMPONENT_SIDE', componentFields)) || 'NUMERATOR') as OnFileLine['side'],
        sign: (text(valueOf(componentValues, component.id, 'COMPONENT_SIGN', componentFields)) || 'ADD') as OnFileLine['sign'],
        measure: text(valueOf(componentValues, component.id, 'COMPONENT_MEASURE', componentFields)) || 'LTM',
        capType: text(valueOf(componentValues, component.id, 'COMPONENT_CAP_TYPE', componentFields)) || 'NONE',
        capValue: numeric(valueOf(componentValues, component.id, 'COMPONENT_CAP_VALUE', componentFields)),
        active: component.is_active !== false,
      }))
      .filter((line) => line.code);
    let calculated: number | null = null;
    let numerator: number | null = null;
    let denominator: number | null = null;
    if (row.is_active !== false) {
      const { data } = await supabase.rpc('covenant_test', { p_covenant_id: row.id, p_quarter: testDate, p_history: 1 });
      if (data) {
        const test = mapCovenantTest(data as Record<string, unknown>);
        calculated = test.value;
        numerator = test.numerator;
        denominator = test.denominator;
      }
    }
    covenants.push({
      id: row.id,
      dealId: dealOf.get(row.id)!,
      name: row.entity_name,
      metric: text(valueOf(covenantValues, row.id, 'COVENANT_METRIC', covenantFields)) || null,
      direction: text(valueOf(covenantValues, row.id, 'COVENANT_DIRECTION', covenantFields)) || null,
      level: numeric(valueOf(covenantValues, row.id, 'COVENANT_LEVEL', covenantFields)),
      firstTest: text(valueOf(covenantValues, row.id, 'COVENANT_FIRST_TEST', covenantFields)).slice(0, 10) || null,
      active: row.is_active !== false,
      lines,
      calculated,
      numerator,
      denominator,
    });
  }
  return { deals, covenants };
}

/**
 * Each statement line's value at a test date, from the borrower's reported
 * statements as the statement book projects them: the balance at the date, the
 * quarter, or the sum of the four quarters to it.
 */
export async function statementLineValues(supabase: SupabaseClient, issuerId: string, testDate: string): Promise<LineValue> {
  const asOf = asOfDate(null);
  const knowledge = knowledgeInstant(null);
  const { register, periods } = await readStatementSeries(supabase, issuerId, asOf, knowledge, REPORTED_LINK);
  const attributes = statementAttributesFromRegister(register);
  const projection = projectStatementBook(periods, attributes, asOf, 'quarter');
  const rollup = new Map(register.map((row) => [row.attributeCode, String(row.periodRollup || '').toUpperCase()]));
  const month = (iso: string) => iso.slice(0, 7);
  const index = projection.columns.findIndex((column) => month(column.end) === month(testDate));
  // Lines kept beside the statement for covenants (add-backs, letters of credit, restricted cash) are not
  // projected by the statement book, so their stored figures are read as they are.
  const stored = new Map(
    (register as Array<RegisterAttribute & { id?: string }>)
      .filter((row) => row.id && !row.derivationFormula && !attributes.some((attribute) => attribute.code === row.attributeCode))
      .map((row) => [row.attributeCode, { id: row.id as string, code: row.attributeCode }]),
  );
  const ids = periods.map((period) => period.entityId).filter((id): id is string => Boolean(id));
  const raw = stored.size && ids.length ? await valuesFor(supabase, ids, stored, asOf, knowledge) : new Map();
  const rawAt = (offset: number, code: string): number | null => {
    const column = projection.columns[index - offset];
    const period = column ? periods.find((one) => month(one.end) === month(column.end)) : null;
    const def = stored.get(code);
    return period?.entityId && def ? numeric(raw.get(`${period.entityId}|${def.id}`)) : null;
  };
  // The book's twelve months at the test date: with fewer than four quarters on file, a reported LTM rolled forward (pro forma).
  const twelve = projection.pinned && month(projection.pinned.end) === month(testDate) ? projection.pinned : null;
  const fromTwelve = (code: string) => {
    const way = twelve?.twelve?.[code];
    return way && way.kind !== 'partial' ? twelve?.values[code] ?? null : null;
  };
  return (code: string, measure: Measure) => {
    const point = measure === 'POINT' || measure === 'QUARTER' || rollup.get(code) === 'PERIOD_END';
    if (index < 0) return measure === 'QUARTER' ? null : fromTwelve(code);
    const at = (offset: number) => projection.columns[index - offset]?.values[code] ?? rawAt(offset, code);
    if (point) return at(0);
    let total = 0;
    for (let offset = 0; offset < 4; offset += 1) {
      const value = at(offset);
      if (value == null) return fromTwelve(code);
      total += value;
    }
    return total;
  };
}

export { numeric };

/** The borrowers of a deal, as of today and known now. */
export async function borrowersOfDeal(supabase: SupabaseClient, dealId: string): Promise<string[]> {
  const rows = await links(supabase, DEAL_OF_BORROWER, 'parent_entity_id', [dealId], asOfDate(null), knowledgeInstant(null));
  return [...new Set(rows.map((row) => row.child_entity_id))];
}
