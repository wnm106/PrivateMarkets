/**
 * Capacity for one security across every fund: which security a typed
 * query finds, the order funds are reported in, and running one capacity
 * quote per fund a few at a time. The room itself is solved by
 * compliance-capacity.ts; nothing here works out headroom.
 */

import { nativeHeadroom, type DealCapacityLine } from './compliance-capacity';

export interface SecurityRow {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

export interface FundRow {
  id: string;
  entityCode: string;
  entityName: string;
  parentFundId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function looksLikeId(text: string): boolean {
  return UUID.test(text.trim());
}

/**
 * The security a query names: the record with that id, else the one whose
 * code matches, else whose name matches, else the first whose code or name
 * contains it. The rest are returned so a caller can see what else matched.
 */
export function pickSecurity(query: string, rows: SecurityRow[]): { found: SecurityRow | null; others: SecurityRow[] } {
  const text = query.trim().toLowerCase();
  if (!text || !rows.length) return { found: null, others: [] };
  const rank = (row: SecurityRow) => {
    if (row.id.toLowerCase() === text) return 0;
    if (row.entityCode.toLowerCase() === text) return 1;
    if (row.entityName.toLowerCase() === text) return 2;
    if (row.entityCode.toLowerCase().startsWith(text)) return 3;
    if (row.entityName.toLowerCase().startsWith(text)) return 4;
    return 5;
  };
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b) || a.entityCode.localeCompare(b.entityCode));
  return { found: sorted[0], others: sorted.slice(1) };
}

/** Each top-level fund followed by its sub-funds, so a parent is read before the funds it adds up. */
export function fundsInTreeOrder<T extends FundRow>(funds: T[]): T[] {
  const ids = new Set(funds.map((fund) => fund.id));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const fund of funds) {
    if (fund.parentFundId && ids.has(fund.parentFundId) && fund.parentFundId !== fund.id) {
      const list = children.get(fund.parentFundId) || [];
      list.push(fund);
      children.set(fund.parentFundId, list);
    } else {
      roots.push(fund);
    }
  }
  const byName = (a: T, b: T) => a.entityName.localeCompare(b.entityName);
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (fund: T) => {
    if (seen.has(fund.id)) return;
    seen.add(fund.id);
    out.push(fund);
    for (const child of (children.get(fund.id) || []).sort(byName)) visit(child);
  };
  for (const root of roots.sort(byName)) visit(root);
  // A cycle leaves funds unvisited; report them last rather than drop them.
  for (const fund of funds) visit(fund);
  return out;
}

/** Run `work` over every item with at most `limit` running at once, keeping the input order. */
export async function mapWithLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return results;
}

/** One rule and group a buy moves, as securityCapacity reports it. */
export interface QuoteLine {
  ruleCode: string;
  ruleName: string;
  groupByValue: string | null;
  limitDirection: 'MAX' | 'MIN';
  impact: string;
  baselineValue: number | null;
  limitValue: number | null;
  nativeHeadroom: number | null;
  capacityPar: number | null;
  binding: boolean;
}

export interface FundQuote {
  capacityPar: number | null;
  bindingRuleCode: string | null;
  bindingGroup: string | null;
  lines: QuoteLine[];
}

/**
 * One fund's quote from the lines compliance-capacity.ts solved for it: the
 * capacity is the smallest room any line leaves, and that line binds. No
 * capped line means no rule caps the buy.
 */
export function fundQuoteFromLines(lines: DealCapacityLine[]): FundQuote {
  let binding: DealCapacityLine | null = null;
  for (const line of lines) {
    if (line.capacity == null) continue;
    if (!binding || line.capacity < (binding.capacity as number)) binding = line;
  }
  const out = [...lines]
    .sort((a, b) => (a.capacity ?? Infinity) - (b.capacity ?? Infinity) || a.ruleName.localeCompare(b.ruleName))
    .map((line) => ({
      ruleCode: line.ruleCode,
      ruleName: line.ruleName,
      groupByValue: line.groupValue,
      limitDirection: line.direction,
      impact: line.impact,
      baselineValue: line.baseValue ?? null,
      limitValue: line.hardLimit,
      nativeHeadroom: nativeHeadroom(line.baseValue ?? null, line.hardLimit, line.direction),
      capacityPar: line.capacity,
      binding: line === binding,
    }));
  return {
    capacityPar: binding ? binding.capacity : null,
    bindingRuleCode: binding ? binding.ruleCode : null,
    bindingGroup: binding ? binding.groupValue : null,
    lines: out,
  };
}
