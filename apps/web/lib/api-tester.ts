/**
 * The admin API tester: the request each test sends and how its response is
 * read back. The capacity test calls `securityCapacity`, which runs
 * `investmentCapacity` once per fund; nothing here works out headroom.
 */

export const SECURITY_CAPACITY_QUERY = `query SecurityCapacity($security: String!, $asOfDate: Date!, $knowledgeDate: DateTime, $limitKind: String) {
  securityCapacity(security: $security, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, limitKind: $limitKind) {
    query
    security { id entityCode entityName domainCode }
    otherMatches { id entityCode entityName domainCode }
    asOfDate
    knowledgeDate
    limitKind
    method
    elapsedMs
    funds {
      fundId
      fundCode
      fundName
      parentFundId
      scored
      ruleCodes
      capacityPar
      bindingRuleCode
      bindingGroup
      elapsedMs
      lines {
        ruleCode
        ruleName
        groupByValue
        limitDirection
        impact
        baselineValue
        limitValue
        nativeHeadroom
        capacityPar
        binding
      }
      errors { field message code }
    }
    errors { field message code }
  }
}`;

export interface ApiError {
  field?: string | null;
  message: string;
  code?: string | null;
}

export interface CapacitySecurity {
  id: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
}

export interface CapacityLine {
  ruleCode: string;
  ruleName: string;
  groupByValue: string | null;
  limitDirection: string | null;
  impact: string;
  baselineValue: number | null;
  limitValue: number | null;
  nativeHeadroom: number | null;
  capacityPar: number | null;
  binding: boolean;
}

export interface CapacityFund {
  fundId: string;
  fundCode: string;
  fundName: string;
  parentFundId: string | null;
  scored: boolean;
  ruleCodes: string[];
  capacityPar: number | null;
  bindingRuleCode: string | null;
  bindingGroup: string | null;
  /** Null when every fund was read in one batched call. */
  elapsedMs: number | null;
  lines: CapacityLine[];
  errors: ApiError[];
}

export interface CapacityReport {
  query: string;
  security: CapacitySecurity | null;
  otherMatches: CapacitySecurity[];
  asOfDate: string;
  knowledgeDate: string;
  limitKind: string;
  /** BATCHED: every fund read together, as the deal page reads it. PER_FUND: investmentCapacity for each fund. */
  method: 'BATCHED' | 'PER_FUND';
  elapsedMs: number;
  funds: CapacityFund[];
  errors: ApiError[];
}

export function money(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '—';
  return `$${(value / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
}

/** A rule's own reading: a share, an amount or a count, shown as the evaluator returns it. */
export function reading(value: number | null | undefined): string {
  if (value == null || Number.isNaN(value)) return '—';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s`;
}

/** What a fund's headline capacity says in words. */
export function capacityWords(fund: CapacityFund): string {
  if (fund.errors.length) return 'Failed';
  if (!fund.scored) return 'No rules scored';
  if (fund.capacityPar == null) return 'Uncapped';
  if (fund.capacityPar <= 0) return 'Blocked';
  return money(fund.capacityPar);
}

export type Tone = 'ok' | 'warn' | 'bad' | 'mute';

export function capacityTone(fund: CapacityFund): Tone {
  if (fund.errors.length) return 'bad';
  if (!fund.scored || fund.capacityPar == null) return 'mute';
  if (fund.capacityPar <= 0) return 'bad';
  return 'ok';
}

export const IMPACT_LABEL: Record<string, string> = {
  worsens: 'Worsens',
  blocks: 'Blocks',
  unbounded: 'No cap',
  improves: 'Improves',
  neutral: 'No effect',
  no_data: 'No data',
};

export interface Derivation {
  title: string;
  value?: string;
  formula: string;
  rows?: Array<{ label: string; sub?: string; value: string }>;
  more?: number;
}

const ruleTitle = (line: CapacityLine) => `${line.ruleName}${line.groupByValue ? `, ${line.groupByValue}` : ''}`;

export function fundCapacityHow(fund: CapacityFund, report: CapacityReport): Derivation {
  const security = report.security?.entityName || report.query;
  const binding = fund.lines.find((line) => line.binding);
  const rows = [...fund.lines]
    .sort((a, b) => (a.capacityPar ?? Infinity) - (b.capacityPar ?? Infinity))
    .slice(0, 12)
    .map((line) => ({ label: ruleTitle(line), sub: line.binding ? 'binding' : IMPACT_LABEL[line.impact] || line.impact, value: line.capacityPar == null ? 'No cap' : money(line.capacityPar) }));
  return {
    title: `${fund.fundName} capacity`,
    value: capacityWords(fund),
    formula: `The most par of ${security} ${fund.fundName} can add before any of its ${fund.ruleCodes.length} scored rules crosses its ${report.limitKind.toLowerCase()} limit: the smallest capacity among the rules the buy worsens${binding ? `, set by ${ruleTitle(binding)}` : ''}. ${report.method === 'BATCHED' ? 'Read with every fund together from compliance.deal_capacity_observations and solved by compliance-capacity.ts, as the deal page reads it' : 'Worked out by investmentCapacity for this fund'}, at ${report.asOfDate}.`,
    rows,
    more: Math.max(0, fund.lines.length - rows.length),
  };
}

export function lineHow(line: CapacityLine, fund: CapacityFund, report: CapacityReport, field: 'baselineValue' | 'limitValue' | 'nativeHeadroom' | 'capacityPar'): Derivation {
  const direction = line.limitDirection === 'MIN' ? 'at least' : 'at most';
  const formulas: Record<typeof field, string> = {
    baselineValue: `The rule's reading for ${fund.fundName} on the booked book at ${report.asOfDate}, as the evaluator computes it.`,
    limitValue: `The ${report.limitKind.toLowerCase()} limit that applies to ${fund.fundName}${line.groupByValue ? ` for ${line.groupByValue}` : ''}: the reading must be ${direction} this.`,
    nativeHeadroom: line.limitDirection === 'MIN'
      ? 'Reading now minus the limit, in the rule\'s own unit.'
      : 'Limit minus the reading now, in the rule\'s own unit.',
    capacityPar: report.method === 'BATCHED'
      ? 'The par of this security at which the rule reaches its hard limit, solved from the evaluator\'s figures with and without a $1 probe, and walked step by step where a rank band moves the limit. No cap means buying more never reaches the limit.'
      : 'The par of this security at which the rule reaches its limit, solved from probe buys and checked against the evaluator. No cap means buying more never reaches the limit.',
  };
  const shown = field === 'capacityPar' ? (line.capacityPar == null ? 'No cap' : money(line.capacityPar)) : reading(line[field]);
  return {
    title: ruleTitle(line),
    value: shown,
    formula: formulas[field],
    rows: [
      { label: 'Now (booked)', value: reading(line.baselineValue) },
      { label: `Limit (${line.limitDirection || 'MAX'})`, value: reading(line.limitValue) },
      { label: 'Headroom', value: reading(line.nativeHeadroom) },
      { label: 'Capacity in par', value: line.capacityPar == null ? 'No cap' : money(line.capacityPar) },
    ],
  };
}

export interface ReportSummary {
  fundCount: number;
  scoredCount: number;
  cappedCount: number;
  blockedCount: number;
  failedCount: number;
  ruleLineCount: number;
}

export function summarize(report: CapacityReport): ReportSummary {
  const scored = report.funds.filter((fund) => fund.scored);
  return {
    fundCount: report.funds.length,
    scoredCount: scored.length,
    cappedCount: scored.filter((fund) => !fund.errors.length && fund.capacityPar != null && fund.capacityPar > 0).length,
    blockedCount: scored.filter((fund) => !fund.errors.length && fund.capacityPar != null && fund.capacityPar <= 0).length,
    failedCount: scored.filter((fund) => fund.errors.length > 0).length,
    ruleLineCount: scored.reduce((sum, fund) => sum + fund.lines.length, 0),
  };
}

/** What the capacity tab tells the assistant: the request, the security found, then each scored fund's capacity and its rules. */
export function capacityTabData(request: { security: string; asOfDate: string; knowledgeDate: string; limitKind: string }, report: CapacityReport | null) {
  if (!report) return { request, response: null };
  const summary = summarize(report);
  return {
    request,
    security: report.security ? { code: report.security.entityCode, name: report.security.entityName } : null,
    otherMatches: report.otherMatches.slice(0, 10).map((row) => `${row.entityCode} (${row.entityName})`),
    errors: report.errors.map((error) => error.message),
    summary,
    method: report.method,
    elapsed: seconds(report.elapsedMs),
    funds: report.funds.filter((fund) => fund.scored).slice(0, 60).map((fund) => ({
      fund: fund.fundName,
      capacity: capacityWords(fund),
      bindingRule: fund.bindingRuleCode,
      bindingGroup: fund.bindingGroup,
      errors: fund.errors.map((error) => error.message),
      rules: fund.lines.slice(0, 20).map((line) => ({
        rule: line.ruleName,
        group: line.groupByValue,
        impact: IMPACT_LABEL[line.impact] || line.impact,
        now: line.baselineValue,
        limit: line.limitValue,
        direction: line.limitDirection,
        headroom: line.nativeHeadroom,
        capacity: line.capacityPar == null ? 'No cap' : money(line.capacityPar),
        binding: line.binding,
      })),
    })),
    unscoredFunds: report.funds.filter((fund) => !fund.scored).length,
  };
}
