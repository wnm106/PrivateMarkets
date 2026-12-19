/**
 * The deal's capital-structure tab: its query, load and story, shared by the tab
 * (DealCapitalStructure.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import {
  periodEndValue, periodTypeOf, projectStatementBook, readStatementAmounts, statementAttributesFromRegister,
  type RegisterAttribute, type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import {
  baseName,
  debtBreaks,
  defaultPeriod,
  stackSeries,
  trancheHistory,
  trancheKey,
  type StackBasis,
  type StackPeriodInput,
  type StackTrancheInput,
  type StackView,
} from '../capital-structure';
import type { PeInvestment } from '../../../../surfaces/security/src/lib/pe';
import { type DealDates, type Loaded as TabLoaded, type Run, type SurfaceTab } from './common';

export type CapStackLens = 'credit' | 'equity';

/** What the Capital structure tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const CAP_STRUCTURE_TAB = {
  label: 'Capital structure',
  purpose: 'The borrower\'s whole capital stack at each statement period for every deal, credit or private equity: the KPI strip and stacked history, each class in seniority order with attach/detach and cushion, leverage by level, and over time. A lens shows the credit columns (commitment, outstanding, cushion) or the ownership columns (units, fully diluted, cost, value at the mark with holders); ownership and the waterfall at the mark show when our funds hold equity.',
};

export const HOW_TO_READ = 'One capital structure per statement period of the borrower, struck at the period end. subordinationLevel is the level the tranches carry, 1 most senior, and position is the order in this stack; tranches at one level are pari passu and attach and detach together. attach is the sum of every level senior to the tranche; detach is attach plus its level. Each point is given in dollars, in turns of LTM EBITDA (Turns) and as a share of the valueBase (Share), which is the enterprise value when the structure has one, else debt plus equity. cushion is the value left below the level once it is paid: how much must be lost before the tranche loses anything. basis drawn counts what is outstanding; committed counts every debt commitment fully drawn. Leverage is debt only, never equity: through a level is the debt down to and including that level over LTM EBITDA, net is total debt less the period\'s cash. The credit lens shows commitment, outstanding, attach/detach, cushion and terms; the equity lens shows units or balance, fully diluted share, attach/detach, cost and value at the mark, with expandable holder rows. kind is the class kind (SENIOR_DEBT, BOND, BRIDGE, PREFERRED, COMMON, INCENTIVE or OTHER). ownershipByKind and waterfallNow come from the same waterfall the class page uses, when the deal has equity or private equity data. thisDeal marks the tranches that are this deal\'s securities. debtTiesToStatement compares the stack\'s drawn debt with the statement period\'s debt. A period after the As Of date is projected. LTM EBITDA is blank until four quarters are reported.';

export const LTM_EBITDA = 'STATEMENT_LTM_EBITDA';
export const QUARTER_EBITDA = 'STATEMENT_EBITDA';
export const CASH = 'STATEMENT_CASH';
export const DEBT = 'STATEMENT_DEBT';
export const OF_STATEMENT = 'CAPSTRUCT_STATEMENT';
export const OF_STRUCTURE = 'CAPSTACK_TRANCHE_STRUCTURE';
export const IS_SECURITY = 'CAPSTACK_TRANCHE_SECURITY';
export const PAGE = 1000;
export const MAX_PAGES = 10;

/**
 * Tranche colors from the logo's navy and azure. Debt alternates navy and azure shades, most senior darkest;
 * equity takes pale blue-greys so the residual reads apart from the debt. A tranche keeps its color in every period.
 */
export const DEBT_SERIES = ['#0b1f4f', '#1a90f0', '#3d5d99', '#6db6f6', '#22407c', '#a3d1f9'];
export const EQUITY_SERIES = ['#c5d6ea', '#94a9c4', '#e1eaf5'];
export const SERIES = DEBT_SERIES;

// Only the borrower's statements: the periods linked to it as their issuer.
export const STATEMENTS = `
  query CapStatements($borrowerId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    periods: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_ISSUER" } }, pagination: { first: 800 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    attributeRegister(domainCode: "STATEMENT_PERIOD") {
      attributeCode attributeName dataType displaySection displayGroup isVisible derivationFormula derivationDependencies displayFormat validationRules
    }
  }
`;

export const RECORDS = `
  query CapRecords($domainCode: String!, $linkedTo: EntityRelationshipFilter, $first: Int!, $after: String, $asOfDate: Date, $knowledgeDate: DateTime) {
    entities(filter: { domainCode: $domainCode, isActive: true, hasChild: $linkedTo }, pagination: { first: $first, after: $after }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

export interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Array<{ childEntityId: string; relationshipCode: string }>;
}

export interface DealTranche {
  id: string;
  name: string;
  label?: string | null;
  holdPct: number;
  securityId?: string | null;
}

export interface Loaded {
  periods: StackPeriodInput[];
  /** Quarter EBITDA by statement id, for showing how LTM EBITDA adds up. */
  quarters: Array<{ statementId: string; end: string; ebitda: number | null }>;
  projectedAfter: string;
}

export function text(raw: unknown): string {
  return attributeText(raw).trim();
}

export function amount(raw: unknown): number | null {
  const body = text(raw).replace(/[$,]/g, '');
  if (!body) return null;
  const value = Number(body);
  return Number.isFinite(value) ? value : null;
}

export function longDay(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export interface RecordPage {
  entities: { edges: Array<{ node: Node }>; pageInfo: { hasNextPage: boolean; endCursor?: string | null } };
}

/** Every record of a type linked to one of `linkedIds` by `relationshipCode`, a page at a time. */
export async function allRecords(run: Run, domainCode: string, relationshipCode: string, linkedIds: string[], dates: Record<string, string | undefined>, current: (result: { aborted?: boolean }) => boolean): Promise<Node[] | string | null> {
  const nodes: Node[] = [];
  if (!linkedIds.length) return nodes;
  const linkedTo = { entityIds: linkedIds, relationshipCode };
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result: Awaited<ReturnType<Run>> & { data?: RecordPage } = await run<RecordPage>(RECORDS, { domainCode, linkedTo, first: PAGE, after, ...dates });
    if (!current(result)) return null;
    if (result.error?.message) return result.error.message;
    nodes.push(...(result.data?.entities.edges || []).map((edge) => edge.node));
    const info: RecordPage['entities']['pageInfo'] | undefined = result.data?.entities.pageInfo;
    if (!info?.hasNextPage || !info.endCursor) break;
    after = info.endCursor;
  }
  return nodes;
}

/**
 * The borrower's capital structure at each statement period, with LTM EBITDA, cash and debt
 * read from the statement book the way the Financials tab reads them. `current` says whether
 * a page still wants the answer; null means it no longer does.
 */
export async function loadCapitalStructure(
  run: Run,
  input: { borrowerId: string } & DealDates,
  current: (result: { aborted?: boolean }) => boolean = (result) => !result.aborted,
): Promise<TabLoaded<Loaded> | null> {
  const { borrowerId } = input;
  const asOfDate = input.asOfDate || '';
  const knowledgeDate = input.knowledgeDate;
    const dates = { asOfDate: asOfDate || undefined, knowledgeDate: knowledgeDate || undefined };
    const book = await run<{ periods: { edges: Array<{ node: Node }> }; attributeRegister: RegisterAttribute[] }>(STATEMENTS, { borrowerId, ...dates });
    if (!current(book)) return null;
    if (book.error?.message) return { error: book.error.message };
    const catalog = statementAttributesFromRegister(book.data?.attributeRegister || []);
    const statements: StatementPeriod[] = (book.data?.periods.edges || [])
      .map((edge) => edge.node)
      .filter((node) => node.childRelationships.some((rel) => rel.childEntityId === borrowerId))
      .map((node): StatementPeriod | null => {
        const end = periodEndValue(catalog, node.attributes, text);
        return end ? { end, values: readStatementAmounts(catalog, node.attributes, (raw) => amount(raw) ?? 0), entityId: node.id, entityName: node.entityName, periodType: periodTypeOf(node.attributes, text) } : null;
      })
      .filter((period): period is StatementPeriod => period != null);
    // The statement book works out EBITDA and LTM EBITDA the way the Financials tab does.
    const columns = projectStatementBook(statements, catalog, asOfDate, 'quarter').columns;
    const byStatement = new Map(columns.filter((column) => column.entityId).map((column) => [column.entityId as string, column]));

    // Only the structures of these statements, then only those structures' tranches.
    const structureNodes = await allRecords(run, 'CAPITAL_STRUCTURE', OF_STATEMENT, [...byStatement.keys()], dates, current);
    if (structureNodes == null) return null;
    if (typeof structureNodes === 'string') return { error: structureNodes };
    const structures = structureNodes
      .map((node) => ({ node, statementId: node.childRelationships.find((rel) => rel.relationshipCode === OF_STATEMENT)?.childEntityId || null }))
      .filter((item) => item.statementId && byStatement.has(item.statementId));
    const structureIds = new Set(structures.map((item) => item.node.id));

    const trancheNodes = structures.length ? await allRecords(run, 'CAPITAL_STACK_TRANCHE', OF_STRUCTURE, [...structureIds], dates, current) : [];
    if (trancheNodes == null) return null;
    if (typeof trancheNodes === 'string') return { error: trancheNodes };
    const byStructure = new Map<string, StackTrancheInput[]>();
    for (const node of trancheNodes) {
      const structureId = node.childRelationships.find((rel) => rel.relationshipCode === OF_STRUCTURE && structureIds.has(rel.childEntityId))?.childEntityId;
      if (!structureId) continue;
      const priority = amount(node.attributes.CAPSTACK_PRIORITY);
      const boolAttr = (code: string) => text(node.attributes[code]).toLowerCase() === 'true';
      const dateAttr = (code: string) => text(node.attributes[code]).slice(0, 10) || null;
      byStructure.set(structureId, [...(byStructure.get(structureId) || []), {
        id: node.id,
        name: node.entityName,
        priority: priority == null ? null : Math.round(priority),
        lien: text(node.attributes.CAPSTACK_LIEN) || null,
        isEquity: boolAttr('CAPSTACK_IS_EQUITY'),
        holder: text(node.attributes.CAPSTACK_HOLDER) || null,
        commitment: amount(node.attributes.CAPSTACK_COMMITMENT),
        outstanding: amount(node.attributes.CAPSTACK_OUTSTANDING),
        coupon: text(node.attributes.CAPSTACK_COUPON) || null,
        securityId: node.childRelationships.find((rel) => rel.relationshipCode === IS_SECURITY)?.childEntityId || null,
        kind: text(node.attributes.CAPSTACK_KIND) || null,
        units: amount(node.attributes.CAPSTACK_UNITS),
        issuePrice: amount(node.attributes.CAPSTACK_ISSUE_PRICE),
        prefRatePct: amount(node.attributes.CAPSTACK_PREF_RATE_PCT),
        accrualStart: dateAttr('CAPSTACK_PREF_ACCRUAL_START'),
        liqPrefMultiple: amount(node.attributes.CAPSTACK_LIQ_PREF_MULTIPLE),
        participating: text(node.attributes.CAPSTACK_PARTICIPATING) ? boolAttr('CAPSTACK_PARTICIPATING') : null,
        conversionRatio: amount(node.attributes.CAPSTACK_CONVERSION_RATIO),
        strikePrice: amount(node.attributes.CAPSTACK_STRIKE_PRICE),
        vestedPct: amount(node.attributes.CAPSTACK_VESTED_PCT),
      }]);
    }

    const periods: StackPeriodInput[] = structures.map(({ node, statementId }) => {
      const column = byStatement.get(statementId as string)!;
      return {
        structureId: node.id,
        structureName: node.entityName,
        statementId,
        end: column.end,
        enterpriseValue: amount(node.attributes.CAPSTRUCT_ENTERPRISE_VALUE),
        valuationBasis: text(node.attributes.CAPSTRUCT_VALUATION_BASIS) || null,
        ltmEbitda: amount(node.attributes.CAPSTRUCT_LTM_EBITDA) ?? column.values[LTM_EBITDA] ?? null,
        cash: amount(node.attributes.CAPSTRUCT_CASH) ?? column.values[CASH] ?? null,
        statementDebt: column.values[DEBT] ?? null,
        tranches: byStructure.get(node.id) || [],
      };
    });
    return { value: {
      periods,
      quarters: columns.filter((column) => column.entityId).map((column) => ({ statementId: column.entityId as string, end: column.end, ebitda: column.values[QUARTER_EBITDA] ?? null })),
      projectedAfter: (asOfDate || '9999-12-31').slice(0, 10),
    } };
}

/** Whether a period is after the As Of date the structure was read at, so projected. */
export function isProjected(loaded: Loaded | null, end: string): boolean {
  return Boolean(loaded && end.slice(0, 10) > loaded.projectedAfter);
}

/** A tranche of one period's stack, by its key across periods. */
export function findTranche(item: StackView, key: string) {
  return item.levels.flatMap((level) => level.tranches).find((tranche) => trancheKey(tranche) === key) || null;
}

/** The stack the tab shows: every period on the chosen basis, the period picked (or the default), and this deal's tranches in it. */
export function capStructureView(loaded: Loaded | null, input: { basis: StackBasis; picked: string | null; asOfDate: string; tranches: DealTranche[] }) {
  const { basis, picked, asOfDate, tranches } = input;
  const series = loaded ? stackSeries(loaded.periods, basis) : [];
  const view = series.length ? (series.find((item) => item.end === picked) || defaultPeriod(series, asOfDate)) : null;
  const history = trancheHistory(series);
  const dealBySecurity = new Map(tranches.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche]));
  const ourKeys = history.filter((row) => row.securityId && dealBySecurity.has(row.securityId));
  return { series, view, history, dealBySecurity, ourKeys };
}

/** The tab as the assistant reads it. */
export function capStructureTab(input: {
  borrowerId?: string | null; borrowerName?: string | null; loading: boolean; loaded: Loaded | null;
  basis: StackBasis; holds: Record<string, number>; view: ReturnType<typeof capStructureView>;
  pe?: PeInvestment | null; lens?: CapStackLens;
}): SurfaceTab {
  const { borrowerId, borrowerName, loading, loaded, basis, holds } = input;
  const { series, view, dealBySecurity, ourKeys } = input.view;
  const pe = input.pe?.ok ? input.pe : null;
  const lens: CapStackLens = input.lens ?? (pe ? 'equity' : 'credit');
  const projected = (end: string) => isProjected(loaded, end);
  const classOfSecurity = new Map((pe?.classes ?? []).map((c) => [c.id, c]));
  const holdersOfClass = (classId: string | null | undefined) => (pe?.holders ?? []).filter((h) => h.classId === classId);
  const valueAtMark = (securityId: string | null, isEquity: boolean, amount: number) => classOfSecurity.get(securityId || '')?.valueNow ?? (isEquity ? amount : null);
  return {
  ...CAP_STRUCTURE_TAB,
  howToRead: HOW_TO_READ,
  data: !borrowerId ? { note: 'This deal names no borrower, so it has no capital structure.' }
    : loading && !loaded ? null
    : !view ? { note: `No capital structure is recorded for ${borrowerName || 'the borrower'} at any statement period.` }
    : {
      borrower: borrowerName || null,
      period: view.end,
      projected: projected(view.end),
      basis,
      lens,
      hasEquity: view.levels.some((level) => level.isEquity),
      valueBase: view.valueBaseLabel,
      enterpriseValue: view.enterpriseValue,
      valuationBasis: view.valuationBasis,
      ltmEbitda: view.ltmEbitda,
      evMultiple: view.evMultiple,
      totalDebt: view.totalDebt,
      totalEquity: view.totalEquity,
      undrawn: view.undrawn,
      netDebt: view.netDebt,
      ourFdPct: pe?.ownership.ourFdPct ?? null,
      leverage: view.leverage.map((row) => ({ label: row.label, debt: row.debt, turns: row.turns == null ? null : Number(row.turns.toFixed(2)) })),
      debtTiesToStatement: view.statementDebt == null ? null : { statementDebt: view.statementDebt, stackDebt: view.statementDebt + (view.debtDifference || 0), ties: !debtBreaks(view) },
      levels: view.levels.map((level) => ({
        subordinationLevel: level.priority,
        position: level.level,
        lien: level.label,
        equity: level.isEquity,
        amount: level.amount,
        attach: level.attach,
        detach: level.detach,
        attachTurns: level.attachTurns == null ? null : Number(level.attachTurns.toFixed(2)),
        detachTurns: level.detachTurns == null ? null : Number(level.detachTurns.toFixed(2)),
        attachShare: level.attachShare == null ? null : Number((level.attachShare * 100).toFixed(1)),
        detachShare: level.detachShare == null ? null : Number((level.detachShare * 100).toFixed(1)),
        cushion: level.cushion,
        cushionShare: level.cushionShare == null ? null : Number((level.cushionShare * 100).toFixed(1)),
        leverageThrough: level.leverageThrough == null ? null : Number(level.leverageThrough.toFixed(2)),
        tranches: level.tranches.map((tranche) => {
          const cls = classOfSecurity.get(tranche.securityId || '');
          const holders = holdersOfClass(tranche.securityId);
          return {
            name: baseName(tranche.name),
            kind: tranche.kind ?? null,
            holder: tranche.holder,
            coupon: tranche.coupon,
            commitment: tranche.commitment,
            outstanding: tranche.outstanding,
            units: tranche.units ?? null,
            issuePrice: tranche.issuePrice ?? null,
            prefRatePct: tranche.prefRatePct ?? null,
            liqPrefMultiple: tranche.liqPrefMultiple ?? null,
            conversionRatio: tranche.conversionRatio ?? null,
            strikePrice: tranche.strikePrice ?? null,
            vestedPct: tranche.vestedPct ?? null,
            fullyDilutedPct: cls?.fdPct == null ? null : Number(cls.fdPct.toFixed(2)),
            cost: holders.reduce((total, h) => total + (h.cost ?? 0), 0) || null,
            valueAtMark: valueAtMark(tranche.securityId, tranche.isEquity, tranche.amount),
            holders: holders.map((h) => ({ holder: h.ours ? h.fundName ?? h.name : h.name, kind: h.kindLabel, ours: h.ours, units: h.units, pctOfClass: h.pctOfClass == null ? null : Number(h.pctOfClass.toFixed(2)), fullyDilutedPct: h.fdPct == null ? null : Number(h.fdPct.toFixed(2)), cost: h.cost, valueAtMark: h.valueNow, proposal: h.hypothetical })),
            thisDeal: tranche.securityId && dealBySecurity.has(tranche.securityId)
              ? { tranche: dealBySecurity.get(tranche.securityId)!.name, ourHoldPct: holds[dealBySecurity.get(tranche.securityId)!.id] ?? dealBySecurity.get(tranche.securityId)!.holdPct }
              : null,
          };
        }),
      })),
      ownershipByKind: (pe?.ownership.byKind ?? []).map((k) => ({ kind: k.label, fdPct: Number(k.fdPct.toFixed(2)), valueNow: k.valueNow, holders: k.holders })),
      waterfallNow: pe?.valueNow ? {
        date: pe.valueNow.date, enterpriseValue: pe.valueNow.enterpriseValue, cash: pe.valueNow.cash, equityValue: pe.valueNow.equityValue, commonPerUnit: pe.valueNow.commonPerUnit, toUs: pe.valueNow.toUs,
        steps: pe.valueNow.steps.map((s) => ({ class: s.name, kind: s.kindLabel, rank: s.rank, claim: s.claim, paid: s.paid, shortfall: s.shortfall, perUnit: s.perUnit, converted: s.converted, toUs: s.toUs })),
      } : null,
      overTime: series.slice(-16).map((item) => ({
        period: item.end,
        projected: projected(item.end),
        ltmEbitda: item.ltmEbitda,
        enterpriseValue: item.enterpriseValue,
        totalDebt: item.totalDebt,
        totalEquity: item.totalEquity,
        totalCapitalization: item.totalDebt + item.totalEquity,
        cash: item.cash,
        netDebt: item.netDebt,
        evMultiple: item.evMultiple == null ? null : Number(item.evMultiple.toFixed(2)),
        equityCushionPct: (() => { const last = [...item.levels].reverse().find((level) => !level.isEquity); return last?.cushionShare == null ? null : Number((last.cushionShare * 100).toFixed(1)); })(),
        totalLeverage: item.totalLeverage == null ? null : Number(item.totalLeverage.toFixed(2)),
        netLeverage: item.netLeverage == null ? null : Number(item.netLeverage.toFixed(2)),
        thisDealsTranches: ourKeys.map((row) => {
          const found = findTranche(item, row.key);
          return {
            tranche: row.name,
            attachTurns: found?.attachTurns == null ? null : Number(found.attachTurns.toFixed(2)),
            detachTurns: found?.detachTurns == null ? null : Number(found.detachTurns.toFixed(2)),
            detachShare: found?.detachShare == null ? null : Number((found.detachShare * 100).toFixed(1)),
          };
        }),
      })),
    },
};
}
