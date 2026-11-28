'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { graphqlQuery } from '@/lib/graphql';
import { attributeText } from '@/lib/experience';
import { domainHref } from '@/lib/domain-routes';
import { attrBind, type AttrBind } from '@/components/detail/InspectValue';
import { Bound, Derived, type Derivation } from '@/components/detail/DerivedValue';
import { useSurfaceDates } from '@/components/certification/CertificationScope';
import { usePublishTab } from '@/lib/view-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  periodEndValue, projectStatementBook, readStatementAmounts, statementAttributesFromRegister,
  type RegisterAttribute, type StatementPeriod,
} from '@tapestrai/graphql/src/lib/statement-book';
import {
  baseName, debtBreaks, defaultPeriod, money, multiple, percent, periodLabel, stackSeries, trancheHistory, trancheKey,
  type StackBasis, type StackLevel, type StackPeriodInput, type StackTrancheInput, type StackTrancheView, type StackView,
} from '@/lib/capital-structure';

/** What the Capital structure tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const CAP_STRUCTURE_TAB = {
  label: 'Capital structure',
  purpose: 'The borrower\'s whole cap stack at each statement period: every tranche of debt and equity, leverage through each level, and where each tranche attaches and detaches.',
};

const HOW_TO_READ = 'One capital structure per statement period of the borrower, struck at the period end. subordinationLevel is the level the tranches carry, 1 most senior, and position is the order in this stack; tranches at one level are pari passu and attach and detach together. attach is the sum of every level senior to the tranche; detach is attach plus its level. Each point is given in dollars, in turns of LTM EBITDA (Turns) and as a share of the valueBase (Share), which is the enterprise value when the structure has one, else debt plus equity. cushion is the value left below the level once it is paid: how much must be lost before the tranche loses anything. basis drawn counts what is outstanding; committed counts every debt commitment fully drawn. Leverage is debt only, never equity: through a level is the debt down to and including that level over LTM EBITDA, net is total debt less the period\'s cash. thisDeal marks the tranches that are this deal\'s securities. debtTiesToStatement compares the stack\'s drawn debt with the statement period\'s debt. A period after the As Of date is projected. LTM EBITDA is blank until four quarters are reported.';

const LTM_EBITDA = 'STATEMENT_LTM_EBITDA';
const QUARTER_EBITDA = 'STATEMENT_EBITDA';
const CASH = 'STATEMENT_CASH';
const DEBT = 'STATEMENT_DEBT';
const OF_STATEMENT = 'CAPSTRUCT_STATEMENT';
const OF_STRUCTURE = 'CAPSTACK_TRANCHE_STRUCTURE';
const IS_SECURITY = 'CAPSTACK_TRANCHE_SECURITY';
const PAGE = 1000;
const MAX_PAGES = 10;

/**
 * Tranche colors from the logo's navy and azure. Debt alternates navy and azure shades, most senior darkest;
 * equity takes pale blue-greys so the residual reads apart from the debt. A tranche keeps its color in every period.
 */
const DEBT_SERIES = ['#0b1f4f', '#1a90f0', '#3d5d99', '#6db6f6', '#22407c', '#a3d1f9'];
const EQUITY_SERIES = ['#c5d6ea', '#94a9c4', '#e1eaf5'];
const SERIES = DEBT_SERIES;

// Only the borrower's statements: the periods linked to it as their issuer.
const STATEMENTS = `
  query CapStatements($borrowerId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    periods: entities(filter: { domainCode: "STATEMENT_PERIOD", isActive: true, hasChild: { entityId: $borrowerId, relationshipCode: "STATEMENT_ISSUER" } }, pagination: { first: 800 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
    }
    attributeRegister(domainCode: "STATEMENT_PERIOD") {
      attributeCode attributeName dataType displaySection displayGroup isVisible derivationFormula derivationDependencies displayFormat validationRules
    }
  }
`;

const RECORDS = `
  query CapRecords($domainCode: String!, $linkedTo: EntityRelationshipFilter, $first: Int!, $after: String, $asOfDate: Date, $knowledgeDate: DateTime) {
    entities(filter: { domainCode: $domainCode, isActive: true, hasChild: $linkedTo }, pagination: { first: $first, after: $after }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId relationshipCode } } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Array<{ childEntityId: string; relationshipCode: string }>;
}

interface DealTranche {
  id: string;
  name: string;
  label?: string | null;
  holdPct: number;
  securityId?: string | null;
}

interface Loaded {
  periods: StackPeriodInput[];
  /** Quarter EBITDA by statement id, for showing how LTM EBITDA adds up. */
  quarters: Array<{ statementId: string; end: string; ebitda: number | null }>;
  projectedAfter: string;
}

function text(raw: unknown): string {
  return attributeText(raw).trim();
}

function amount(raw: unknown): number | null {
  const body = text(raw).replace(/[$,]/g, '');
  if (!body) return null;
  const value = Number(body);
  return Number.isFinite(value) ? value : null;
}

function longDay(iso: string): string {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year || 1970, (month || 1) - 1, day || 1)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

interface RecordPage {
  entities: { edges: Array<{ node: Node }>; pageInfo: { hasNextPage: boolean; endCursor?: string | null } };
}

/** Every record of a type linked to one of `linkedIds` by `relationshipCode`, a page at a time. */
async function allRecords(domainCode: string, relationshipCode: string, linkedIds: string[], dates: Record<string, string | undefined>, signal: AbortSignal | undefined, current: (result: { aborted?: boolean }) => boolean): Promise<Node[] | string | null> {
  const nodes: Node[] = [];
  if (!linkedIds.length) return nodes;
  const linkedTo = { entityIds: linkedIds, relationshipCode };
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result: Awaited<ReturnType<typeof graphqlQuery<RecordPage>>> = await graphqlQuery<RecordPage>(
      RECORDS, { domainCode, linkedTo, first: PAGE, after, ...dates }, 'network-only', signal,
    );
    if (!current(result)) return null;
    if (result.error?.message) return result.error.message;
    nodes.push(...(result.data?.entities.edges || []).map((edge) => edge.node));
    const info: RecordPage['entities']['pageInfo'] | undefined = result.data?.entities.pageInfo;
    if (!info?.hasNextPage || !info.endCursor) break;
    after = info.endCursor;
  }
  return nodes;
}

export function DealCapitalStructure({
  dealId,
  dealName,
  borrowerId,
  borrowerName,
  tranches,
  holds,
}: {
  dealId: string;
  dealName: string;
  borrowerId?: string | null;
  borrowerName?: string | null;
  tranches: DealTranche[];
  holds: Record<string, number>;
}) {
  const { asOfDate, knowledgeDate } = useSurfaceDates();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [basis, setBasis] = useState<StackBasis>('drawn');
  const [picked, setPicked] = useState<string | null>(null);
  const latest = useLatestRequest();

  const load = useCallback(async () => {
    const request = latest.begin();
    setLoading(true);
    setError(null);
    if (!borrowerId) { setLoaded(null); setLoading(false); return; }
    const dates = { asOfDate: asOfDate || undefined, knowledgeDate: knowledgeDate || undefined };
    const book = await graphqlQuery<{ periods: { edges: Array<{ node: Node }> }; attributeRegister: RegisterAttribute[] }>(
      STATEMENTS, { borrowerId, ...dates }, 'network-only', request.signal,
    );
    if (!request.current(book)) return;
    if (book.error?.message) { setError(book.error.message); setLoading(false); return; }
    const catalog = statementAttributesFromRegister(book.data?.attributeRegister || []);
    const statements: StatementPeriod[] = (book.data?.periods.edges || [])
      .map((edge) => edge.node)
      .filter((node) => node.childRelationships.some((rel) => rel.childEntityId === borrowerId))
      .map((node): StatementPeriod | null => {
        const end = periodEndValue(catalog, node.attributes, text);
        return end ? { end, values: readStatementAmounts(catalog, node.attributes, (raw) => amount(raw) ?? 0), entityId: node.id, entityName: node.entityName } : null;
      })
      .filter((period): period is StatementPeriod => period != null);
    // The statement book works out EBITDA and LTM EBITDA the way the Financials tab does.
    const columns = projectStatementBook(statements, catalog, asOfDate, 'quarter').columns;
    const byStatement = new Map(columns.filter((column) => column.entityId).map((column) => [column.entityId as string, column]));

    // Only the structures of these statements, then only those structures' tranches.
    const structureNodes = await allRecords('CAPITAL_STRUCTURE', OF_STATEMENT, [...byStatement.keys()], dates, request.signal, request.current);
    if (structureNodes == null) return;
    if (typeof structureNodes === 'string') { setError(structureNodes); setLoading(false); return; }
    const structures = structureNodes
      .map((node) => ({ node, statementId: node.childRelationships.find((rel) => rel.relationshipCode === OF_STATEMENT)?.childEntityId || null }))
      .filter((item) => item.statementId && byStatement.has(item.statementId));
    const structureIds = new Set(structures.map((item) => item.node.id));

    const trancheNodes = structures.length ? await allRecords('CAPITAL_STACK_TRANCHE', OF_STRUCTURE, [...structureIds], dates, request.signal, request.current) : [];
    if (trancheNodes == null) return;
    if (typeof trancheNodes === 'string') { setError(trancheNodes); setLoading(false); return; }
    const byStructure = new Map<string, StackTrancheInput[]>();
    for (const node of trancheNodes) {
      const structureId = node.childRelationships.find((rel) => rel.relationshipCode === OF_STRUCTURE && structureIds.has(rel.childEntityId))?.childEntityId;
      if (!structureId) continue;
      const priority = amount(node.attributes.CAPSTACK_PRIORITY);
      byStructure.set(structureId, [...(byStructure.get(structureId) || []), {
        id: node.id,
        name: node.entityName,
        priority: priority == null ? null : Math.round(priority),
        lien: text(node.attributes.CAPSTACK_LIEN) || null,
        isEquity: text(node.attributes.CAPSTACK_IS_EQUITY).toLowerCase() === 'true',
        holder: text(node.attributes.CAPSTACK_HOLDER) || null,
        commitment: amount(node.attributes.CAPSTACK_COMMITMENT),
        outstanding: amount(node.attributes.CAPSTACK_OUTSTANDING),
        coupon: text(node.attributes.CAPSTACK_COUPON) || null,
        securityId: node.childRelationships.find((rel) => rel.relationshipCode === IS_SECURITY)?.childEntityId || null,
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
        ltmEbitda: column.values[LTM_EBITDA] ?? null,
        cash: column.values[CASH] ?? null,
        statementDebt: column.values[DEBT] ?? null,
        tranches: byStructure.get(node.id) || [],
      };
    });
    setLoaded({
      periods,
      quarters: columns.filter((column) => column.entityId).map((column) => ({ statementId: column.entityId as string, end: column.end, ebitda: column.values[QUARTER_EBITDA] ?? null })),
      projectedAfter: (asOfDate || '9999-12-31').slice(0, 10),
    });
    setLoading(false);
  }, [asOfDate, borrowerId, knowledgeDate, latest]);

  useEffect(() => { void load(); }, [load]);

  const series = useMemo(() => (loaded ? stackSeries(loaded.periods, basis) : []), [basis, loaded]);
  const view = useMemo(() => {
    if (!series.length) return null;
    return series.find((item) => item.end === picked) || defaultPeriod(series, asOfDate);
  }, [asOfDate, picked, series]);
  const history = useMemo(() => trancheHistory(series), [series]);
  const colorOf = useMemo(() => {
    let debt = 0;
    let equity = 0;
    return new Map(history.map((row) => [row.key, row.isEquity ? EQUITY_SERIES[equity++ % EQUITY_SERIES.length] : DEBT_SERIES[debt++ % DEBT_SERIES.length]]));
  }, [history]);
  const dealBySecurity = useMemo(() => new Map(tranches.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche])), [tranches]);
  const projected = (end: string) => Boolean(loaded && end.slice(0, 10) > loaded.projectedAfter);
  const leverageLabels = useMemo(() => {
    const labels: string[] = [];
    for (const item of series) for (const row of item.leverage) if (!labels.includes(row.label)) labels.push(row.label);
    const fixed = ['Total debt', 'Net of cash'];
    return [...labels.filter((label) => !fixed.includes(label)), ...fixed.filter((label) => labels.includes(label))];
  }, [series]);
  const ourKeys = useMemo(() => history.filter((row) => row.securityId && dealBySecurity.has(row.securityId)), [dealBySecurity, history]);

  const findTranche = (item: StackView, key: string) => item.levels.flatMap((level) => level.tranches).find((tranche) => trancheKey(tranche) === key) || null;

  usePublishTab('capStructure', {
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
        valueBase: view.valueBaseLabel,
        enterpriseValue: view.enterpriseValue,
        valuationBasis: view.valuationBasis,
        ltmEbitda: view.ltmEbitda,
        evMultiple: view.evMultiple,
        totalDebt: view.totalDebt,
        totalEquity: view.totalEquity,
        undrawn: view.undrawn,
        netDebt: view.netDebt,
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
          tranches: level.tranches.map((tranche) => ({
            name: baseName(tranche.name),
            holder: tranche.holder,
            coupon: tranche.coupon,
            commitment: tranche.commitment,
            outstanding: tranche.outstanding,
            thisDeal: tranche.securityId && dealBySecurity.has(tranche.securityId)
              ? { tranche: dealBySecurity.get(tranche.securityId)!.name, ourHoldPct: holds[dealBySecurity.get(tranche.securityId)!.id] ?? dealBySecurity.get(tranche.securityId)!.holdPct }
              : null,
          })),
        })),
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
  });

  if (!borrowerId) return <div className="xp-empty">This deal names no borrower, so it has no capital structure.</div>;
  if (loading && !loaded) return <div className="xp-empty">Loading capital structure…</div>;
  if (error) return <div className="xp-error">{error}</div>;
  if (!view || !loaded) {
    return <div className="xp-empty">No capital structure is recorded for {borrowerName || 'the borrower'} at any statement period. Add a Capital Structure record linked to a statement period to see the stack.</div>;
  }

  const structureBind = (code: string, name: string): AttrBind | null => attrBind(view.structureId, 'CAPITAL_STRUCTURE', code, name, view.structureName);
  const statementBind = (item: StackView, code: string, name: string): AttrBind | null => attrBind(item.statementId, 'STATEMENT_PERIOD', code, name, `${borrowerName || 'Borrower'} ${periodLabel(item.end)}`);
  const trancheBind = (tranche: StackTrancheInput, code: string, name: string): AttrBind | null => attrBind(tranche.id, 'CAPITAL_STACK_TRANCHE', code, name, tranche.name);
  const basisWord = basis === 'drawn' ? 'outstanding' : 'committed, every commitment fully drawn';
  const counted = (tranche: StackTrancheView) => ({
    label: baseName(tranche.name),
    sub: tranche.lien || undefined,
    value: money(tranche.amount),
    bind: basis === 'drawn' || tranche.isEquity ? trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding') : trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment'),
  });
  const ebitdaRows = (item: StackView): Derivation['rows'] => {
    const at = loaded.quarters.findIndex((quarter) => quarter.statementId === item.statementId);
    return loaded.quarters.slice(Math.max(0, at - 3), at + 1).map((quarter) => ({
      label: periodLabel(quarter.end),
      value: money(quarter.ebitda),
      bind: attrBind(quarter.statementId, 'STATEMENT_PERIOD', QUARTER_EBITDA, 'EBITDA', `${borrowerName || 'Borrower'} ${periodLabel(quarter.end)}`),
    }));
  };
  const senior = (item: StackView, level: StackLevel) => item.levels.filter((other) => other.level < level.level);
  const pointHow = (item: StackView, level: StackLevel, what: 'attach' | 'detach' | 'attachTurns' | 'detachTurns' | 'attachShare' | 'detachShare' | 'cushion', shown: string): Derivation => {
    const ahead = senior(item, level);
    const through = what.startsWith('detach') || what === 'cushion' ? [...ahead, level] : ahead;
    const sum = through.reduce((total, other) => total + other.amount, 0);
    const base = what.endsWith('Turns') ? `, over LTM EBITDA of ${money(item.ltmEbitda)}` : what.endsWith('Share') ? `, over the ${item.valueBaseLabel} of ${money(item.valueBase)}` : '';
    const formula = what === 'cushion'
      ? `The ${item.valueBaseLabel} of ${money(item.valueBase)} less ${money(sum)}, the ${basisWord} amounts of level ${level.priority ?? level.level} and every level senior to it. It is what must be lost before level ${level.priority ?? level.level} loses anything.`
      : through.length === 0
        ? `Level ${level.priority ?? level.level} is the most senior: nothing ranks ahead of it, so it attaches at zero.`
        : `${what.startsWith('attach') ? 'Attaches' : 'Detaches'} at ${money(sum)}: the ${basisWord} amounts of ${through.map((other) => `level ${other.priority ?? other.level}`).join(', ')}${base}.`;
    return {
      title: `Level ${level.priority ?? level.level} ${what.replace(/(Turns|Share)$/, '').replace('attach', 'attachment').replace('detach', 'detachment')}${what.endsWith('Turns') ? ' (turns)' : what.endsWith('Share') ? ` (share of ${item.valueBaseLabel})` : ''}`,
      value: shown,
      formula,
      rows: [
        ...through.flatMap((other) => other.tranches.map(counted)),
        ...(what.endsWith('Turns') ? (ebitdaRows(item) || []) : []),
        ...(what.endsWith('Share') || what === 'cushion' ? (item.enterpriseValue != null ? [{ label: 'Enterprise value', value: money(item.enterpriseValue), bind: attrBind(item.structureId, 'CAPITAL_STRUCTURE', 'CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value', item.structureName) }] : []) : []),
      ],
    };
  };
  const levelTotalHow = (item: StackView, level: StackLevel): Derivation => ({
    title: `Level ${level.priority ?? level.level} (${level.label})`,
    value: money(level.amount),
    formula: `The ${basisWord} amounts of the ${level.tranches.length} tranche${level.tranches.length === 1 ? '' : 's'} at level ${level.priority ?? level.level}, added up.`,
    rows: level.tranches.map(counted),
  });
  const leverageHow = (item: StackView, label: string, debt: number, turnsValue: number | null): Derivation => {
    const row = item.leverage.find((entry) => entry.label === label);
    const net = label === 'Net of cash';
    const levels = net || label === 'Total debt' ? item.levels.filter((level) => !level.isEquity) : item.levels.filter((level) => !level.isEquity && row?.level != null && level.level <= row.level);
    return {
      title: `${label} leverage, ${periodLabel(item.end)}`,
      value: multiple(turnsValue),
      formula: `${money(debt)} of debt${net ? `, which is total debt less cash of ${money(item.cash)}` : label === 'Total debt' ? ', every debt level' : ` ${label.charAt(0).toLowerCase()}${label.slice(1)}`}, over LTM EBITDA of ${money(item.ltmEbitda)}. Equity is not counted.`,
      rows: [
        ...levels.flatMap((level) => level.tranches.map(counted)),
        ...(net ? [{ label: 'Cash', value: money(item.cash), bind: statementBind(item, CASH, 'Cash') }] : []),
        ...(ebitdaRows(item) || []),
      ],
    };
  };
  const totalHow = (item: StackView, equity: boolean): Derivation => ({
    title: equity ? 'Total equity' : 'Total debt',
    value: money(equity ? item.totalEquity : item.totalDebt),
    formula: `The ${basisWord} amounts of every ${equity ? 'equity' : 'debt'} tranche, added up.`,
    rows: item.levels.filter((level) => level.isEquity === equity).flatMap((level) => level.tranches.map(counted)),
  });
  const ltmHow = (item: StackView): Derivation => ({
    title: `LTM EBITDA, ${periodLabel(item.end)}`,
    value: money(item.ltmEbitda),
    formula: item.ltmEbitda == null ? 'Fewer than four quarters are reported through this period, so there is no LTM EBITDA and no leverage.' : 'EBITDA of the four quarters through this period, added up, as the Financials tab works it out.',
    rows: ebitdaRows(item),
  });

  const firstProjected = series.findIndex((item) => projected(item.end));
  const cellClass = (item: StackView, index: number) => `num${projected(item.end) ? '' : ' actual'}${index === firstProjected && index > 0 ? ' cut' : ''}`;
  const trancheCell = (row: (typeof history)[number], item: StackView) => {
    const found = findTranche(item, row.key);
    if (!found) return <span className="cb-nil">—</span>;
    if (basis === 'drawn' || found.isEquity) {
      return <Bound bind={trancheBind(found, 'CAPSTACK_OUTSTANDING', 'Outstanding')} value={String(found.outstanding ?? '')}>{money(found.amount)}</Bound>;
    }
    return (
      <Derived name={`${row.name} fully drawn`} how={() => ({
        title: `${row.name}, fully drawn`,
        value: money(found.amount),
        formula: 'The larger of the commitment and what is outstanding.',
        rows: [
          { label: 'Commitment', value: money(found.commitment), bind: trancheBind(found, 'CAPSTACK_COMMITMENT', 'Commitment') },
          { label: 'Outstanding', value: money(found.outstanding), bind: trancheBind(found, 'CAPSTACK_OUTSTANDING', 'Outstanding') },
        ],
      })}>{money(found.amount)}</Derived>
    );
  };
  const leverageCell = (item: StackView, index: number, label: string) => {
    const row = item.leverage.find((entry) => entry.label === label);
    return (
      <td key={item.end} className={cellClass(item, index)}>{row
        ? <Derived name={`${label} leverage`} how={() => leverageHow(item, label, row.debt, row.turns)}>{multiple(row.turns)}</Derived>
        : <span className="cb-nil">—</span>}</td>
    );
  };
  const lastDebt = [...view.levels].reverse().find((level) => !level.isEquity) || null;
  const breaks = debtBreaks(view);

  return (
    <>
      <div className="da cb cs">
        <section className="da-sec">
          <div className="da-sechead">
            <div>
              <h2>{borrowerName || 'Borrower'} capital structure</h2>
              <p>
                Struck at the end of each statement period. {projected(view.end) ? 'This period is after the As Of date, so it is projected.' : 'Reported period.'}
                {' '}<Link href={`${domainHref('CAPITAL_STRUCTURE')}/${view.structureId}`}>Open the record</Link>
              </p>
            </div>
            <div className="cs-controls">
              <label className="cs-pick">
                <span>Period</span>
                <select value={view.end} onChange={(event) => setPicked(event.target.value)} aria-label="Statement period">
                  {series.map((item) => (
                    <option key={item.end} value={item.end}>{periodLabel(item.end)}, {longDay(item.end)}{projected(item.end) ? ' (projected)' : ''}</option>
                  ))}
                </select>
              </label>
              <div className="da-seg2 cs-basis" role="group" aria-label="Amounts counted">
                <button type="button" aria-pressed={basis === 'drawn'} onClick={() => setBasis('drawn')}>Drawn</button>
                <button type="button" aria-pressed={basis === 'committed'} onClick={() => setBasis('committed')}>Fully drawn</button>
              </div>
            </div>
          </div>
          <div className="cb-tiles">
            <div className="cb-tile big">
              <span>Enterprise value</span>
              <strong>{view.enterpriseValue != null
                ? <Bound bind={structureBind('CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value')} value={String(view.enterpriseValue)}>{money(view.enterpriseValue)}</Bound>
                : <span className="cb-nil">None recorded</span>}</strong>
              {view.valuationBasis && <small className="cs-tilenote"><Bound bind={structureBind('CAPSTRUCT_VALUATION_BASIS', 'Valuation Basis')} value={view.valuationBasis}>{view.valuationBasis}</Bound></small>}
            </div>
            <div className="cb-tile">
              <span>LTM EBITDA</span>
              <strong><Derived name="LTM EBITDA" how={() => ltmHow(view)}>{money(view.ltmEbitda)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Total debt</span>
              <strong><Derived name="Total debt" how={() => totalHow(view, false)}>{money(view.totalDebt)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Total leverage</span>
              <strong><Derived name="Total leverage" how={() => leverageHow(view, 'Total debt', view.totalDebt, view.totalLeverage)}>{multiple(view.totalLeverage)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Net leverage</span>
              <strong><Derived name="Net leverage" how={() => leverageHow(view, 'Net of cash', view.netDebt ?? 0, view.netLeverage)}>{multiple(view.netLeverage)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>EV / LTM EBITDA</span>
              <strong><Derived name="EV multiple" how={() => ({
                title: 'Enterprise value over LTM EBITDA',
                value: multiple(view.evMultiple),
                formula: `Enterprise value of ${money(view.enterpriseValue)} over LTM EBITDA of ${money(view.ltmEbitda)}.`,
                rows: [{ label: 'Enterprise value', value: money(view.enterpriseValue), bind: structureBind('CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value') }, ...(ebitdaRows(view) || [])],
              })}>{multiple(view.evMultiple)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Equity cushion below debt</span>
              <strong>{lastDebt
                ? <Derived name="Equity cushion" how={() => pointHow(view, lastDebt, 'cushion', money(lastDebt.cushion))}>{money(lastDebt.cushion)} <small className="cs-tilenote">{percent(lastDebt.cushionShare)}</small></Derived>
                : '—'}</strong>
            </div>
            <div className="cb-tile">
              <span>Undrawn commitments</span>
              <strong><Derived name="Undrawn" how={() => ({
                title: 'Undrawn commitments',
                value: money(view.undrawn),
                formula: 'Commitment less outstanding on every debt tranche. Fully drawn counts them in the stack.',
                rows: view.levels.flatMap((level) => level.tranches).filter((tranche) => tranche.undrawn > 0).map((tranche) => ({ label: baseName(tranche.name), value: money(tranche.undrawn), bind: trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment') })),
              })}>{money(view.undrawn)}</Derived></strong>
            </div>
            <div className="cb-tile">
              <span>Debt against the statement</span>
              <strong className={breaks ? 'dn' : ''}>{view.statementDebt == null ? '—' : (
                <Derived name="Debt tie-out" how={() => ({
                  title: 'Stack debt against the statement period',
                  value: money(view.debtDifference),
                  formula: `Drawn debt in the stack less the statement period's debt of ${money(view.statementDebt)}. ${breaks ? 'It is off by more than half a percent: check the stack or the statement.' : 'It ties within half a percent.'}`,
                  rows: [
                    { label: 'Statement debt', value: money(view.statementDebt), bind: statementBind(view, DEBT, 'Debt') },
                    ...view.levels.filter((level) => !level.isEquity).flatMap((level) => level.tranches).map((tranche) => ({ label: baseName(tranche.name), value: money(tranche.outstanding), bind: trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding') })),
                  ],
                })}>{breaks ? `Off ${money(view.debtDifference)}` : 'Ties'}</Derived>
              )}</strong>
            </div>
          </div>

          <div className="cs-bar" role="img" aria-label={`The stack as a share of the ${view.valueBaseLabel}`}>
            {view.levels.flatMap((level) => level.tranches).map((tranche) => {
              const width = view.valueBase ? (tranche.amount / view.valueBase) * 100 : 0;
              if (width <= 0) return null;
              return (
                <i key={tranche.id} style={{ width: `${Math.min(100, width)}%`, background: colorOf.get(trancheKey(tranche)) }} title={`${baseName(tranche.name)}: ${money(tranche.amount)}, ${percent(width / 100)} of ${view.valueBaseLabel}`} />
              );
            })}
          </div>
          <div className="cs-legend">
            {view.levels.flatMap((level) => level.tranches).filter((tranche) => tranche.amount > 0).map((tranche) => (
              <span key={tranche.id}><i style={{ background: colorOf.get(trancheKey(tranche)) }} />{baseName(tranche.name)}</span>
            ))}
            <span className="cs-axisnote">Bar width is the {view.valueBaseLabel}, {money(view.valueBase)}.</span>
          </div>
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Cap stack, {periodLabel(view.end)}</h2>
            <p>Most senior first. Tranches at one level are pari passu. Points are {basis === 'drawn' ? 'on what is outstanding' : 'with every commitment fully drawn'}.</p>
          </div>
          <div className="cb-frame">
            <table className="cb-tape cs-stack">
              <thead>
                <tr>
                  <th>Level</th>
                  <th>Tranche</th>
                  <th className="num">Commitment</th>
                  <th className="num">Outstanding</th>
                  <th className="num">Attaches</th>
                  <th className="num">Detaches</th>
                  <th className="num">Attach, share</th>
                  <th className="num">Detach, share</th>
                  <th className="num">Cushion below</th>
                </tr>
              </thead>
              <tbody>
                {view.levels.map((level) => (
                  <LevelRows
                    key={level.level}
                    level={level}
                    view={view}
                    color={(tranche) => colorOf.get(trancheKey(tranche)) || SERIES[0]}
                    deal={(tranche) => (tranche.securityId ? dealBySecurity.get(tranche.securityId) || null : null)}
                    holds={holds}
                    dealName={dealName}
                    trancheBind={trancheBind}
                    pointHow={pointHow}
                    levelTotalHow={levelTotalHow}
                  />
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>Total debt</td>
                  <td colSpan={2} className="num"><Derived name="Total debt" how={() => totalHow(view, false)}>{money(view.totalDebt)}</Derived></td>
                  <td colSpan={5} />
                </tr>
                <tr>
                  <td colSpan={2}>Total equity</td>
                  <td colSpan={2} className="num"><Derived name="Total equity" how={() => totalHow(view, true)}>{money(view.totalEquity)}</Derived></td>
                  <td colSpan={5} />
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Leverage by level</h2>
            <p>Debt down to and including each level, over LTM EBITDA. Equity is not leverage.</p>
          </div>
          <table className="cb-fall cs-lev">
            <tbody>
              {view.leverage.map((row) => (
                <tr key={row.label} className={row.label === 'Total debt' ? 'sum' : row.label === 'Net of cash' ? 'memo' : ''}>
                  <td>{row.label}</td>
                  <td className="num"><Derived name={`${row.label} debt`} how={() => leverageHow(view, row.label, row.debt, row.turns)}>{money(row.debt)}</Derived></td>
                  <td className="num"><Derived name={`${row.label} leverage`} how={() => leverageHow(view, row.label, row.debt, row.turns)}>{multiple(row.turns)}</Derived></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="da-sec">
          <div className="da-sechead">
            <h2>Over time</h2>
            <p>Each statement period&apos;s stack, {basis === 'drawn' ? 'outstanding' : 'fully drawn'}. Select a period to open its stack. Projected periods are shaded.</p>
          </div>
          <StackChart series={series} history={history} colorOf={colorOf} selected={view.end} projected={projected} onPick={setPicked} />
          <div className="da-gridwrap cs-statement">
            <table className="da-grid da-roll">
              <thead>
                <tr>
                  <th>$ millions</th>
                  {series.map((item, index) => (
                    <th key={item.end} className={`${cellClass(item, index)} ${item.end === view.end ? 'cs-on' : ''}`}>
                      <button type="button" className="cb-toggle" onClick={() => setPicked(item.end)}>{periodLabel(item.end)}</button>
                      <span>{projected(item.end) ? 'Projected' : 'Actual'}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="band"><td colSpan={series.length + 1}>Capitalization</td></tr>
                {history.filter((row) => !row.isEquity).map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}>{trancheCell(row, item)}</td>)}
                  </tr>
                ))}
                <tr className="total">
                  <td>Total debt</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="Total debt" how={() => totalHow(item, false)}>{money(item.totalDebt)}</Derived></td>)}
                </tr>
                {history.filter((row) => row.isEquity).map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}>{trancheCell(row, item)}</td>)}
                  </tr>
                ))}
                <tr className="sub">
                  <td>Total equity</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="Total equity" how={() => totalHow(item, true)}>{money(item.totalEquity)}</Derived></td>)}
                </tr>
                <tr className="net">
                  <td>Total capitalization</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>
                      <Derived name="Total capitalization" how={() => ({
                        title: `Total capitalization, ${periodLabel(item.end)}`,
                        value: money(item.totalDebt + item.totalEquity),
                        formula: `Total debt plus total equity, ${basisWord}.`,
                        rows: [{ label: 'Total debt', value: money(item.totalDebt) }, { label: 'Total equity', value: money(item.totalEquity) }],
                      })}>{money(item.totalDebt + item.totalEquity)}</Derived>
                    </td>
                  ))}
                </tr>
                <tr className="indent">
                  <td>Less cash</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.cash == null
                      ? <span className="cb-nil">—</span>
                      : <Bound bind={statementBind(item, CASH, 'Cash')} value={String(item.cash)}>{money(-item.cash)}</Bound>}</td>
                  ))}
                </tr>
                <tr className="sub">
                  <td>Net debt</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.netDebt == null
                      ? <span className="cb-nil">—</span>
                      : <Derived name="Net debt" how={() => ({
                        title: `Net debt, ${periodLabel(item.end)}`,
                        value: money(item.netDebt),
                        formula: 'Total debt less the period\'s cash.',
                        rows: [{ label: 'Total debt', value: money(item.totalDebt) }, { label: 'Cash', value: money(item.cash), bind: statementBind(item, CASH, 'Cash') }],
                      })}>{money(item.netDebt)}</Derived>}</td>
                  ))}
                </tr>

                <tr className="band"><td colSpan={series.length + 1}>Valuation and credit metrics</td></tr>
                <tr>
                  <td>LTM EBITDA</td>
                  {series.map((item, index) => <td key={item.end} className={cellClass(item, index)}><Derived name="LTM EBITDA" how={() => ltmHow(item)}>{money(item.ltmEbitda)}</Derived></td>)}
                </tr>
                <tr>
                  <td>Enterprise value</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}>{item.enterpriseValue != null
                      ? <Bound bind={attrBind(item.structureId, 'CAPITAL_STRUCTURE', 'CAPSTRUCT_ENTERPRISE_VALUE', 'Enterprise Value', item.structureName)} value={String(item.enterpriseValue)}>{money(item.enterpriseValue)}</Bound>
                      : <span className="cb-nil">—</span>}</td>
                  ))}
                </tr>
                <tr className="ratio">
                  <td>EV / LTM EBITDA</td>
                  {series.map((item, index) => (
                    <td key={item.end} className={cellClass(item, index)}><Derived name="EV multiple" how={() => ({
                      title: `EV / LTM EBITDA, ${periodLabel(item.end)}`,
                      value: multiple(item.evMultiple),
                      formula: `Enterprise value of ${money(item.enterpriseValue)} over LTM EBITDA of ${money(item.ltmEbitda)}.`,
                      rows: ebitdaRows(item),
                    })}>{multiple(item.evMultiple)}</Derived></td>
                  ))}
                </tr>
                {leverageLabels.filter((label) => label !== 'Total debt' && label !== 'Net of cash').map((label) => (
                  <tr key={label} className="ratio indent">
                    <td>{`Leverage ${label.charAt(0).toLowerCase()}${label.slice(1)}`}</td>
                    {series.map((item, index) => leverageCell(item, index, label))}
                  </tr>
                ))}
                <tr className="total">
                  <td>Total leverage</td>
                  {series.map((item, index) => leverageCell(item, index, 'Total debt'))}
                </tr>
                <tr className="ratio">
                  <td>Net leverage</td>
                  {series.map((item, index) => leverageCell(item, index, 'Net of cash'))}
                </tr>
                <tr className="ratio">
                  <td>Equity cushion, share of {view.valueBaseLabel}</td>
                  {series.map((item, index) => {
                    const last = [...item.levels].reverse().find((level) => !level.isEquity);
                    return (
                      <td key={item.end} className={cellClass(item, index)}>{last && last.cushionShare != null
                        ? <Derived name="Equity cushion" how={() => pointHow(item, last, 'cushion', `${money(last.cushion)} (${percent(last.cushionShare)})`)}>{percent(last.cushionShare)}</Derived>
                        : <span className="cb-nil">—</span>}</td>
                    );
                  })}
                </tr>

                {ourKeys.length > 0 && <tr className="band"><td colSpan={series.length + 1}>Where {dealName}&apos;s tranches attach and detach, in turns</td></tr>}
                {ourKeys.map((row) => (
                  <tr key={row.key} className="indent">
                    <td><i className="cs-key" style={{ background: colorOf.get(row.key) }} />{row.name}</td>
                    {series.map((item, index) => {
                      const found = findTranche(item, row.key);
                      const level = found ? item.levels.find((entry) => entry.level === found.level) : null;
                      if (!found || !level) return <td key={item.end} className={cellClass(item, index)}><span className="cb-nil">Not yet</span></td>;
                      return (
                        <td key={item.end} className={cellClass(item, index)}>
                          <Derived name={`${row.name} attachment`} how={() => pointHow(item, level, 'attachTurns', multiple(found.attachTurns))}>{multiple(found.attachTurns)}</Derived>
                          {' to '}
                          <Derived name={`${row.name} detachment`} how={() => pointHow(item, level, 'detachTurns', multiple(found.detachTurns))}>{multiple(found.detachTurns)}</Derived>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

function LevelRows({
  level, view, color, deal, holds, dealName, trancheBind, pointHow, levelTotalHow,
}: {
  level: StackLevel;
  view: StackView;
  color: (tranche: StackTrancheView) => string;
  deal: (tranche: StackTrancheView) => DealTranche | null;
  holds: Record<string, number>;
  dealName: string;
  trancheBind: (tranche: StackTrancheInput, code: string, name: string) => AttrBind | null;
  pointHow: (item: StackView, level: StackLevel, what: 'attach' | 'detach' | 'attachTurns' | 'detachTurns' | 'attachShare' | 'detachShare' | 'cushion', shown: string) => Derivation;
  levelTotalHow: (item: StackView, level: StackLevel) => Derivation;
}) {
  const points = (
    <>
      <td className="num">
        <Derived name="Attachment" how={() => pointHow(view, level, 'attachTurns', multiple(level.attachTurns))}>{multiple(level.attachTurns)}</Derived>
        <small><Derived name="Attachment, dollars" how={() => pointHow(view, level, 'attach', money(level.attach))}>{money(level.attach)}</Derived></small>
      </td>
      <td className="num">
        <Derived name="Detachment" how={() => pointHow(view, level, 'detachTurns', multiple(level.detachTurns))}>{multiple(level.detachTurns)}</Derived>
        <small><Derived name="Detachment, dollars" how={() => pointHow(view, level, 'detach', money(level.detach))}>{money(level.detach)}</Derived></small>
      </td>
      <td className="num"><Derived name="Attachment share" how={() => pointHow(view, level, 'attachShare', percent(level.attachShare))}>{percent(level.attachShare)}</Derived></td>
      <td className="num"><Derived name="Detachment share" how={() => pointHow(view, level, 'detachShare', percent(level.detachShare))}>{percent(level.detachShare)}</Derived></td>
      <td className="num"><Derived name="Cushion below" how={() => pointHow(view, level, 'cushion', money(level.cushion))}>{money(level.cushion)}</Derived></td>
    </>
  );
  const many = level.tranches.length > 1;
  return (
    <>
      {level.tranches.map((tranche, index) => {
        const ours = deal(tranche);
        const hold = ours ? holds[ours.id] ?? ours.holdPct : null;
        return (
          <tr key={tranche.id} className={level.isEquity ? 'cs-equity' : ''}>
            {index === 0 && (
              <td rowSpan={level.tranches.length + (many ? 1 : 0)} className="cs-level">
                <b>{level.priority == null ? 'Unranked' : (
                  <Bound bind={trancheBind(level.tranches[0], 'CAPSTACK_PRIORITY', 'Subordination Level')} value={String(level.priority)}>{level.priority}</Bound>
                )}</b>
                <small><Derived name={`Level ${level.priority ?? level.level} lien`} how={() => ({
                  title: `Level ${level.priority ?? level.level}`,
                  value: level.label,
                  formula: `The lien of each tranche ranked at level ${level.priority ?? level.level}${many ? '. They are pari passu.' : '.'}`,
                  rows: level.tranches.map((item) => ({ label: baseName(item.name), value: item.lien || '—', bind: trancheBind(item, 'CAPSTACK_LIEN', 'Lien') })),
                })}>{level.label}</Derived></small>
              </td>
            )}
            <td className="cs-name">
              <span className="cs-namerow">
                <i className="cs-key" style={{ background: color(tranche) }} />
                <Link href={`${domainHref('CAPITAL_STACK_TRANCHE')}/${tranche.id}`}>{baseName(tranche.name)}</Link>
                {tranche.securityId && <Link className="cs-sec" href={`${domainHref('SECURITY')}/${tranche.securityId}`}>Security</Link>}
                {ours && <span className="cb-st ok">{dealName}</span>}
              </span>
              <small>
                {tranche.holder && <Bound bind={trancheBind(tranche, 'CAPSTACK_HOLDER', 'Holder')} value={tranche.holder}>{tranche.holder}</Bound>}
                {tranche.coupon && <>{tranche.holder ? ', ' : ''}<Bound bind={trancheBind(tranche, 'CAPSTACK_COUPON', 'Coupon')} value={tranche.coupon}>{tranche.coupon}</Bound></>}
                {hold != null && ours && <>, our hold <Derived name="Our hold" how={() => ({
                  title: `Our hold of ${ours.name}`,
                  value: `${hold.toFixed(0)}%`,
                  formula: 'Our share of the tranche as set on the Allocation tab, including any change not yet committed.',
                  rows: [{ label: ours.name, value: `${hold.toFixed(1)}%`, bind: attrBind(ours.id, 'DEAL_TRANCHE', 'TRANCHE_HOLD_PCT', 'Our Hold', ours.name) }],
                })}>{hold.toFixed(0)}%</Derived></>}
              </small>
            </td>
            <td className="num">{tranche.isEquity ? <span className="cb-nil">—</span> : <Bound bind={trancheBind(tranche, 'CAPSTACK_COMMITMENT', 'Commitment')} value={String(tranche.commitment ?? '')}>{money(tranche.commitment)}</Bound>}</td>
            <td className="num"><Bound bind={trancheBind(tranche, 'CAPSTACK_OUTSTANDING', 'Outstanding')} value={String(tranche.outstanding ?? '')}>{money(tranche.outstanding)}</Bound></td>
            {!many ? points : index === 0 ? <td colSpan={5} className="cs-pari">Pari passu: see the level total</td> : <td colSpan={5} />}
          </tr>
        );
      })}
      {many && (
        <tr className="cs-levelsum">
          <td>Level {level.priority ?? level.level} total</td>
          <td className="num" colSpan={2}><Derived name={`Level ${level.priority ?? level.level} total`} how={() => levelTotalHow(view, level)}>{money(level.amount)}</Derived></td>
          {points}
        </tr>
      )}
    </>
  );
}

function StackChart({
  series, history, colorOf, selected, projected, onPick,
}: {
  series: StackView[];
  history: ReturnType<typeof trancheHistory>;
  colorOf: Map<string, string>;
  selected: string;
  projected: (end: string) => boolean;
  onPick: (end: string) => void;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const height = 220;
  const top = Math.max(1, ...series.map((item) => item.levels.reduce((total, level) => total + level.amount, 0)));
  const shown = series.find((item) => item.end === hover) || null;
  return (
    <div className="cs-chart">
      <div className="cs-cols" style={{ height }}>
        {series.map((item) => {
          const total = item.levels.reduce((sum, level) => sum + level.amount, 0);
          return (
            <button
              key={item.end}
              type="button"
              className={`cs-col ${item.end === selected ? 'on' : ''} ${projected(item.end) ? 'proj' : ''}`}
              onClick={() => onPick(item.end)}
              onMouseEnter={() => setHover(item.end)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(item.end)}
              onBlur={() => setHover(null)}
              aria-label={`${periodLabel(item.end)}: ${money(total)}, total leverage ${multiple(item.totalLeverage)}`}
            >
              <span className="cs-stackcol" style={{ height: `${(total / top) * 100}%` }}>
                {history.map((row) => {
                  const found = item.levels.flatMap((level) => level.tranches).find((tranche) => trancheKey(tranche) === row.key);
                  if (!found || found.amount <= 0) return null;
                  return <i key={row.key} style={{ flexGrow: found.amount, background: colorOf.get(row.key) }} />;
                }).reverse()}
              </span>
              <small>{periodLabel(item.end)}</small>
            </button>
          );
        })}
      </div>
      <div className="cs-tip" aria-live="polite">
        {shown ? (
          <>
            <b>{periodLabel(shown.end)}{projected(shown.end) ? ', projected' : ''}</b>
            <span>Debt {money(shown.totalDebt)}, equity {money(shown.totalEquity)}, total leverage {multiple(shown.totalLeverage)}</span>
          </>
        ) : <span>Hover a period for its totals. Each column is debt and equity together, senior at the bottom.</span>}
      </div>
      <div className="cs-legend">
        {history.map((row) => <span key={row.key}><i style={{ background: colorOf.get(row.key) }} />{row.name}</span>)}
      </div>
    </div>
  );
}
