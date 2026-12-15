/**
 * The fund list's headline figures: one row per fund with the same measures for every fund type,
 * and a total for each group and for the firm.
 *
 * Nothing is worked out here that the fund page works out differently. Live positions and market
 * value go through `liveBook`, capital called through `capitalToDate`, facility availability
 * through `facilityAvailable` and dry powder through `dryPowder` (fund-surface.ts). A CLO's cash is
 * its principal collection balance (`loadCloPrincipalCash`, the CLO book's own rule). Tests in breach
 * are the compliance engine's latest stored results for the rules each fund is scored on
 * (`compliance.latest_fund_board_results`, enrolment from `compliance.deal_score_plans`), the same
 * read the compliance board makes, so the list does not run the engine once per fund.
 *
 * A fund is grouped by its Structure (FUND_STRUCTURE). A fund without one is grouped by the fund
 * surface handoff it qualifies for (a CLO fund opens on the CLO surface), else as "Structure not
 * set". A child fund (FUND_PARENT) carries its parent's id and sits in the group of the fund at
 * the top of its family, so the list can nest it under its parent. Reads are batched across funds
 * and use the caller's As Of and Knowledge dates.
 *
 * The caller's view scope narrows which funds are listed (`inScope`, docs/VIEW_SCOPES.md), and so the
 * group and firm totals, which add the funds listed. A listed fund's own figures are not narrowed: its
 * NAV, positions and tests are all of its own. A child whose parent the scope leaves out is listed at
 * the top of its own family.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  asOfDate, capitalToDate, dryPowder, facilityAvailable, knowledgeInstant, links, liveBook, loadEntities, loadEntitiesOfDomain, numeric, read, text,
  type Def, type ValueRow,
} from './fund-surface';
import { defsFor, neighbours, values } from './performance-store';
import { valuesFor } from './fund-surface';
import { loadCloPrincipalCash } from './clo-book-store';
import { normalizeFacts, resolveHandoffs, type CatalogHandoff, type FactValue } from './surface-composition/resolve';
import { selectLatestFundResults, type FundBoardResultRow } from './fund-board-results';
import { attributeListLabels } from './industry';

/** Records linked to the fund, read through the shared link reader. Both link directions are in use (the performance book reads both). */
const REL = { position: 'POSITION_FUND', activity: 'ACTIVITY_FUND', facility: 'FACILITY_FUND' } as const;

const FUND_CODES = ['NAV', 'FUND_CASH_BALANCE', 'FUND_TOTAL_COMMITMENTS', 'FUND_STRUCTURE'] as const;
const POSITION_CODES = ['MARKET_VALUE', 'POSITION_IS_HYPOTHETICAL'] as const;
const ACTIVITY_CODES = ['ACTIVITY_DATE', 'ACTIVITY_KIND', 'ACTIVITY_AMOUNT', 'ACTIVITY_STATUS'] as const;
const FACILITY_CODES = ['FACILITY_COMMITMENT', 'FACILITY_DRAWN', 'FACILITY_BORROWING_BASE'] as const;

const NOT_SET = 'Structure not set';

export interface FundSummaryFigures {
  funds: number;
  nav: number | null;
  marketValue: number;
  positions: number;
  cash: number | null;
  commitments: number | null;
  called: number;
  uncalled: number | null;
  calledPct: number | null;
  facilityAvailability: number | null;
  dryPowder: number;
  breaches: number;
  warnings: number;
  testsScored: number;
}

export interface FundSummaryRow extends FundSummaryFigures {
  fundId: string;
  fundCode: string;
  fundName: string;
  description: string | null;
  /** The fund this one rolls up to (FUND_PARENT), when that fund is in the list. */
  parentFundId: string | null;
  groupKey: string;
  groupLabel: string;
  /** STRUCTURE (from FUND_STRUCTURE), HANDOFF (from the fund surface handoff) or NONE. */
  groupSource: 'STRUCTURE' | 'HANDOFF' | 'NONE';
  /** FUND (FUND_CASH_BALANCE), CLO_ACCOUNTS (principal collection balance) or NONE. */
  cashSource: 'FUND' | 'CLO_ACCOUNTS' | 'NONE';
  /** The 12 largest live positions: id, name and market value, for the right-click working. */
  livePositions: Array<{ id: string; name: string; marketValue: number }>;
  /** Each failing test, latest stored result. */
  breachTests: Array<{ ruleCode: string; ruleName: string; status: string; group: string | null; evaluatedAt: string | null }>;
}

export interface FundSummaryGroup extends FundSummaryFigures {
  key: string;
  label: string;
  source: 'STRUCTURE' | 'HANDOFF' | 'NONE';
}

export interface FundSummaryBook {
  asOfDate: string;
  knowledgeDate: string;
  funds: FundSummaryRow[];
  groups: FundSummaryGroup[];
  totals: FundSummaryFigures;
  /** When the breach counts were last scored: the newest stored result among them. */
  resultsAsOf: string | null;
  /** The view scope that narrowed the list, or null when every fund is listed. */
  scope: FundSummaryScope | null;
  errors: string[];
}

export interface FundSummaryScope {
  /** The scope's name as the top bar shows it (scopes in force joined with " + "). */
  name: string;
  /** Funds the scope leaves out of the list and the totals. */
  outside: number;
}

/**
 * Which of the funds the caller's view scope keeps, and its name, or null when it narrows nothing.
 * The resolver passes it; the matcher is compliance.entity_matches_condition_set, through idsInViewScope.
 */
export type FundScopeCheck = (fundIds: string[], dates: { asOfDate: string; knowledgeDate: string }) => Promise<{ name: string; kept: Set<string> } | null>;

const sumOrNull = (items: Array<number | null>) => (items.some((x) => x != null) ? items.reduce<number>((t, x) => t + (x ?? 0), 0) : null);

/** Totals over a set of funds. Commitments and called are added only over funds that hold commitments. */
export function totalFigures(rows: readonly FundSummaryFigures[]): FundSummaryFigures {
  const commitments = sumOrNull(rows.map((r) => r.commitments));
  const called = rows.filter((r) => r.commitments != null).reduce((t, r) => t + r.called, 0);
  return {
    funds: rows.reduce((t, r) => t + r.funds, 0),
    nav: sumOrNull(rows.map((r) => r.nav)),
    marketValue: rows.reduce((t, r) => t + r.marketValue, 0),
    positions: rows.reduce((t, r) => t + r.positions, 0),
    cash: sumOrNull(rows.map((r) => r.cash)),
    commitments,
    called,
    uncalled: sumOrNull(rows.map((r) => r.uncalled)),
    calledPct: commitments ? (called / commitments) * 100 : null,
    facilityAvailability: sumOrNull(rows.map((r) => r.facilityAvailability)),
    dryPowder: rows.reduce((t, r) => t + r.dryPowder, 0),
    breaches: rows.reduce((t, r) => t + r.breaches, 0),
    warnings: rows.reduce((t, r) => t + r.warnings, 0),
    testsScored: rows.reduce((t, r) => t + r.testsScored, 0),
  };
}

const groupOf = (pairs: Array<{ from: string; to: string }>) => {
  const out = new Map<string, string[]>();
  for (const pair of pairs) out.set(pair.from, [...(out.get(pair.from) || []), pair.to]);
  return out;
};

const structureLabels = (supabase: SupabaseClient) => attributeListLabels(supabase, 'FUND_STRUCTURE');

/** The group a fund is listed under, and where that group sorts. */
export interface FundGroup { groupKey: string; groupLabel: string; groupSource: 'STRUCTURE' | 'HANDOFF' | 'NONE'; order: number }

/**
 * The one rule for which group each fund sits in, shared by every list of funds (the Funds list,
 * the Operations tree): its Structure, else the fund surface handoff it qualifies for, else
 * "Structure not set". A child fund sits in the group of the fund at the top of its family.
 */
export function assignFundGroups(args: {
  fundIds: readonly string[];
  structureOf: (fundId: string) => string;
  parentOf: ReadonlyMap<string, string>;
  labels: ReadonlyMap<string, { label: string; order: number }>;
  handoffs: readonly CatalogHandoff[];
  facts: ReadonlyMap<string, Record<string, FactValue>>;
}): Map<string, FundGroup> {
  const own = new Map<string, FundGroup>();
  for (const id of args.fundIds) {
    const structure = args.structureOf(id);
    const handoff = !structure && args.handoffs.length ? resolveHandoffs(args.handoffs, args.facts.get(id) || {}).winner : null;
    own.set(id, structure
      ? { groupKey: `STRUCTURE:${structure}`, groupLabel: args.labels.get(structure)?.label || structure, groupSource: 'STRUCTURE', order: args.labels.get(structure)?.order ?? 50 }
      : handoff
        ? { groupKey: `HANDOFF:${handoff.code}`, groupLabel: handoff.name, groupSource: 'HANDOFF', order: 100 }
        : { groupKey: 'NONE', groupLabel: NOT_SET, groupSource: 'NONE', order: 1000 });
  }
  const out = new Map<string, FundGroup>();
  for (const id of args.fundIds) {
    const seen = new Set([id]);
    let top = id;
    for (let up = args.parentOf.get(top); up && own.has(up) && !seen.has(up); up = args.parentOf.get(top)) {
      seen.add(up);
      top = up;
    }
    out.set(id, own.get(top)!);
  }
  return out;
}

/** The groups in use, in list order: by the Structure list's order, then handoffs, then "Structure not set". */
export function orderedFundGroups(assigned: ReadonlyMap<string, FundGroup>): FundGroup[] {
  const byKey = new Map([...assigned.values()].map((g) => [g.groupKey, g]));
  return [...byKey.values()].sort((a, b) => a.order - b.order || a.groupLabel.localeCompare(b.groupLabel));
}

/** The group of each fund, for a caller that has the funds' Structure and parents but not the labels and handoff facts. */
export async function loadFundGroups(
  supabase: SupabaseClient,
  args: { fundIds: string[]; structureOf: (fundId: string) => string; parentOf: ReadonlyMap<string, string>; handoffs?: readonly CatalogHandoff[] | Promise<readonly CatalogHandoff[]>; asOf: string; knowledge: string },
): Promise<Map<string, FundGroup>> {
  const handoffs = await Promise.resolve(args.handoffs ?? []).catch(() => [] as readonly CatalogHandoff[]);
  // Only a fund with no Structure is tested against the handoffs.
  const unset = args.fundIds.filter((id) => !args.structureOf(id));
  const [labels, facts] = await Promise.all([
    structureLabels(supabase).catch(() => new Map<string, { label: string; order: number }>()),
    handoffs.length && unset.length
      ? handoffFacts(supabase, unset, handoffs, args.asOf, args.knowledge).catch(() => new Map<string, Record<string, FactValue>>())
      : Promise.resolve(new Map<string, Record<string, FactValue>>()),
  ]);
  return assignFundGroups({ fundIds: args.fundIds, structureOf: args.structureOf, parentOf: args.parentOf, labels, handoffs, facts });
}

/**
 * The facts each handoff rule tests, for many funds at once: the attributes and relationships its
 * conditions name, and nothing else.
 */
async function handoffFacts(
  supabase: SupabaseClient, fundIds: string[], handoffs: readonly CatalogHandoff[], asOf: string, knowledge: string,
): Promise<Map<string, Record<string, FactValue>>> {
  const conditions = handoffs.flatMap((h) => h.rules.conditions ?? []);
  const isRel = (op: string) => op === 'relationship_present' || op === 'relationship_absent';
  const relCodes = [...new Set(conditions.filter((c) => isRel(c.operator)).map((c) => c.attributeCode))];
  const attrCodes = [...new Set(conditions.filter((c) => !isRel(c.operator)).map((c) => c.attributeCode))];
  const relsOf = new Map<string, string[]>();
  for (const code of relCodes) {
    for (const pair of await neighbours(supabase, [code], fundIds, asOf, knowledge)) {
      relsOf.set(pair.from, [...(relsOf.get(pair.from) || []), code]);
    }
  }
  const defs = attrCodes.length ? await defsFor(supabase, attrCodes) : new Map<string, Def>();
  const rows = defs.size ? await values(supabase, fundIds, defs, asOf, knowledge) : new Map<string, ValueRow>();
  const out = new Map<string, Record<string, FactValue>>();
  for (const id of fundIds) {
    const attributes: Record<string, string | number | boolean> = {};
    for (const code of attrCodes) {
      const row = read(rows, id, defs.get(code));
      const value = numeric(row) ?? (text(row) || null);
      if (value != null) attributes[code] = value;
    }
    out.set(id, normalizeFacts({ attributes, relationships: relsOf.get(id) || [] }).map);
  }
  return out;
}

interface BreachRead { byFund: Map<string, FundSummaryRow['breachTests']>; scored: Map<string, number>; warnings: Map<string, number>; latest: string | null; error: string | null }

/** Latest stored test results for the rules each fund is scored on. */
async function latestBreaches(supabase: SupabaseClient, fundIds: string[]): Promise<BreachRead> {
  const empty: BreachRead = { byFund: new Map(), scored: new Map(), warnings: new Map(), latest: null, error: null };
  const cx = supabase.schema('compliance');
  const rules = await cx.from('rules').select('id, rule_code, rule_name').eq('anchor_domain_code', 'FUND').eq('is_active', true);
  if (rules.error) return { ...empty, error: rules.error.message };
  const ruleById = new Map((rules.data || []).map((r) => [r.id as string, r as { id: string; rule_code: string; rule_name: string }]));
  if (!ruleById.size || !fundIds.length) return empty;
  const today = new Date().toISOString().slice(0, 10);
  const [latest, plans] = await Promise.all([
    cx.rpc('latest_fund_board_results', { p_rule_ids: [...ruleById.keys()] }),
    cx.rpc('deal_score_plans', { p_fund_ids: fundIds, p_as_of_date: today }),
  ]);
  if (latest.error) return { ...empty, error: latest.error.message };
  if (plans.error) return { ...empty, error: plans.error.message };
  const enrolled = new Set<string>();
  for (const row of (plans.data || []) as Array<{ rule_id: string; anchor_ids: string[] | null }>) {
    for (const id of row.anchor_ids || []) enrolled.add(`${row.rule_id}|${id}`);
  }
  const payload = Array.isArray(latest.data) ? latest.data : [];
  const rows = selectLatestFundResults(payload as Array<FundBoardResultRow & { group_by_value?: string | null }>);
  const out: BreachRead = { ...empty };
  const fundSet = new Set(fundIds);
  for (const row of rows) {
    if (!fundSet.has(row.anchor_entity_id) || !enrolled.has(`${row.rule_id}|${row.anchor_entity_id}`)) continue;
    const rule = ruleById.get(row.rule_id);
    if (!rule) continue;
    if (row.status !== 'NO_DATA') out.scored.set(row.anchor_entity_id, (out.scored.get(row.anchor_entity_id) || 0) + 1);
    if (row.evaluated_at && (!out.latest || row.evaluated_at > out.latest)) out.latest = row.evaluated_at;
    if (row.status === 'SOFT_BREACH') out.warnings.set(row.anchor_entity_id, (out.warnings.get(row.anchor_entity_id) || 0) + 1);
    if (row.status !== 'HARD_BREACH') continue;
    out.byFund.set(row.anchor_entity_id, [...(out.byFund.get(row.anchor_entity_id) || []), {
      ruleCode: rule.rule_code, ruleName: rule.rule_name, status: row.status, group: row.group_by_value ?? null, evaluatedAt: row.evaluated_at ?? null,
    }]);
  }
  return out;
}

export async function loadFundSummaries(
  supabase: SupabaseClient,
  /** `handoffs` may be a promise, so the caller can read them while the funds are read. */
  args: {
    asOfDate?: string | null;
    knowledgeDate?: string | null;
    handoffs?: readonly CatalogHandoff[] | Promise<readonly CatalogHandoff[]>;
    /** The caller's view scope. Left out, every fund is listed. */
    inScope?: FundScopeCheck;
  },
): Promise<FundSummaryBook> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const errors: string[] = [];
  const failSoft = <T,>(label: string, fallback: T) => (e: unknown) => { errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`); return fallback; };
  // Reads that need only the dates start at once.
  const labelsRead = structureLabels(supabase).catch(failSoft('Structure labels', new Map<string, { label: string; order: number }>()));
  const defsRead = defsFor(supabase, [...FUND_CODES, ...POSITION_CODES, ...ACTIVITY_CODES, ...FACILITY_CODES]);
  const handoffsRead = Promise.resolve(args.handoffs ?? []).catch(failSoft('Fund types', [] as readonly CatalogHandoff[]));

  const everyFund = (await loadEntitiesOfDomain(supabase, 'FUND')).sort((a, b) => a.entity_name.localeCompare(b.entity_name));
  const scoped = args.inScope && everyFund.length
    ? await args.inScope(everyFund.map((f) => f.id), { asOfDate: asOf, knowledgeDate: knowledge }).catch(failSoft('View scope', null))
    : null;
  const funds = scoped ? everyFund.filter((f) => scoped.kept.has(f.id)) : everyFund;
  const scope: FundSummaryScope | null = scoped ? { name: scoped.name, outside: everyFund.length - funds.length } : null;
  const fundIds = funds.map((f) => f.id);
  if (scope && !funds.length) {
    return { asOfDate: asOf, knowledgeDate: knowledge, funds: [], groups: [], totals: totalFigures([]), resultsAsOf: null, scope, errors };
  }

  // Reads that need only the fund ids start now, alongside the links.
  const cloCashRead = loadCloPrincipalCash(supabase, fundIds, ...tie).catch(failSoft('CLO cash', new Map<string, number>()));
  const breachesRead = latestBreaches(supabase, fundIds);
  const handoffList = await handoffsRead;
  const factsRead = handoffList.length
    ? handoffFacts(supabase, fundIds, handoffList, ...tie).catch(failSoft('Fund types', new Map<string, Record<string, FactValue>>()))
    : Promise.resolve(new Map<string, Record<string, FactValue>>());
  const toFund = (code: string) => neighbours(supabase, [code], fundIds, ...tie);
  const [positionPairs, activityPairs, facilityPairs, parentLinks, defs] = await Promise.all([
    toFund(REL.position),
    toFund(REL.activity),
    toFund(REL.facility),
    links(supabase, 'FUND_PARENT', 'child_entity_id', fundIds, ...tie).catch(failSoft('Parent funds', [] as Awaited<ReturnType<typeof links>>)),
    defsRead,
  ]);
  const listed = new Set(fundIds);
  const parentOf = new Map<string, string>();
  for (const link of parentLinks) {
    if (link.parent_entity_id !== link.child_entity_id && listed.has(link.parent_entity_id) && !parentOf.has(link.child_entity_id)) parentOf.set(link.child_entity_id, link.parent_entity_id);
  }
  const positionsOf = groupOf(positionPairs);
  const activitiesOf = groupOf(activityPairs);
  const facilitiesOf = groupOf(facilityPairs);
  const positionIds = [...new Set(positionPairs.map((p) => p.to))];
  const activityIds = [...new Set(activityPairs.map((p) => p.to))];
  const facilityIds = [...new Set(facilityPairs.map((p) => p.to))];

  const pick = (codes: readonly string[]) => new Map(codes.map((c) => [c, defs.get(c)]).filter((e): e is [string, Def] => Boolean(e[1])));
  const [fundValues, positionValues, activityValues, facilityValues, cloCash, breaches, labels, facts] = await Promise.all([
    // Few attributes each, so large batches, four at a time.
    valuesFor(supabase, fundIds, pick(FUND_CODES), ...tie, { concurrency: 4 }),
    valuesFor(supabase, positionIds, pick(POSITION_CODES), ...tie, { concurrency: 4 }),
    valuesFor(supabase, activityIds, pick(ACTIVITY_CODES), ...tie, { concurrency: 4 }),
    valuesFor(supabase, facilityIds, pick(FACILITY_CODES), ...tie, { concurrency: 4 }),
    cloCashRead,
    breachesRead,
    labelsRead,
    factsRead,
  ]);
  if (breaches.error) errors.push(`Compliance results: ${breaches.error}`);
  const n = (map: Map<string, ValueRow>, id: string, code: string) => numeric(read(map, id, defs.get(code)));
  const t = (map: Map<string, ValueRow>, id: string, code: string) => text(read(map, id, defs.get(code)));

  const groupOfFund = assignFundGroups({ fundIds, structureOf: (id) => t(fundValues, id, 'FUND_STRUCTURE'), parentOf, labels, handoffs: handoffList, facts });

  const rows: FundSummaryRow[] = funds.map((fund) => {
    const book = liveBook((positionsOf.get(fund.id) || []).map((id) => ({
      id,
      fairValue: n(positionValues, id, 'MARKET_VALUE') ?? 0,
      hypothetical: ['true', 't', '1'].includes(t(positionValues, id, 'POSITION_IS_HYPOTHETICAL').toLowerCase()),
    })));
    const activities = (activitiesOf.get(fund.id) || []).map((id) => ({
      kind: t(activityValues, id, 'ACTIVITY_KIND'), status: t(activityValues, id, 'ACTIVITY_STATUS'),
      date: t(activityValues, id, 'ACTIVITY_DATE'), amount: n(activityValues, id, 'ACTIVITY_AMOUNT') ?? 0,
    }));
    const { called } = capitalToDate(activities, asOf);
    const commitments = n(fundValues, fund.id, 'FUND_TOTAL_COMMITMENTS');
    const uncalled = commitments != null ? commitments - called : null;
    const facilityId = (facilitiesOf.get(fund.id) || [])[0];
    const facility = facilityId
      ? facilityAvailable(n(facilityValues, facilityId, 'FACILITY_COMMITMENT') ?? 0, n(facilityValues, facilityId, 'FACILITY_BORROWING_BASE') ?? 0, n(facilityValues, facilityId, 'FACILITY_DRAWN') ?? 0)
      : null;
    const fundCash = n(fundValues, fund.id, 'FUND_CASH_BALANCE');
    const cash = fundCash ?? cloCash.get(fund.id) ?? null;
    const cashSource = fundCash != null ? 'FUND' : cloCash.has(fund.id) ? 'CLO_ACCOUNTS' : 'NONE';

    const { order: _order, ...group } = groupOfFund.get(fund.id)!;

    const failing = breaches.byFund.get(fund.id) || [];
    return {
      fundId: fund.id, fundCode: fund.entity_code, fundName: fund.entity_name, description: fund.description || null,
      parentFundId: parentOf.get(fund.id) ?? null,
      ...group,
      cashSource,
      funds: 1,
      nav: n(fundValues, fund.id, 'NAV'),
      marketValue: book.fairValue,
      positions: book.count,
      cash,
      commitments,
      called,
      uncalled,
      calledPct: commitments ? (called / commitments) * 100 : null,
      facilityAvailability: facility,
      dryPowder: dryPowder({ cash, uncalled, facilityAvailability: facility }),
      breaches: failing.length,
      warnings: breaches.warnings.get(fund.id) || 0,
      testsScored: breaches.scored.get(fund.id) || 0,
      // The largest few, for the right-click working. The count and total are over every one.
      livePositions: [...book.live].sort((a, b) => b.fairValue - a.fairValue).slice(0, 12).map((p) => ({ id: p.id, name: p.id, marketValue: p.fairValue })),
      breachTests: failing,
    };
  });

  // Names only for the positions listed in the working, not for every position.
  const shownPositions = [...new Set(rows.flatMap((r) => r.livePositions.map((p) => p.id)))];
  const chunks: string[][] = [];
  for (let i = 0; i < shownPositions.length; i += 100) chunks.push(shownPositions.slice(i, i + 100));
  const names = new Map((await Promise.all(chunks.map((chunk) => loadEntities(supabase, chunk)))).flat().map((r) => [r.id, r.entity_name]));
  for (const row of rows) for (const p of row.livePositions) p.name = names.get(p.id) || p.name;

  const keys = orderedFundGroups(groupOfFund).map((g) => g.groupKey);
  const groups: FundSummaryGroup[] = keys.map((key) => {
    const members = rows.filter((r) => r.groupKey === key);
    return { key, label: members[0].groupLabel, source: members[0].groupSource, ...totalFigures(members) };
  });

  return { asOfDate: asOf, knowledgeDate: knowledge, funds: rows, groups, totals: totalFigures(rows), resultsAsOf: breaches.latest, scope, errors };
}
