/**
 * Golden-source gating on the data quality dashboard: what gating rules hold out
 * of the golden record, how each figure is worked out, and what the Quality tab
 * publishes about it. The database decides and keeps the log
 * (golden_master.preference_decision, data_quality.golden_gate_holds); this reads
 * what the dashboard drew. See docs/DATA_QUALITY_RULES.md, "Gating the golden source".
 */
import type { Derivation } from '@/components/detail/DerivedValue';
import { displayValue, formatDay } from './dq-model';

export interface GateSource { sourceCode: string; sourceName: string; priority: number | null; held: number }
export interface GateWinner { sourceCode: string | null; sourceName: string; records: number }
export interface GateRule {
  ruleId: string;
  ruleCode: string;
  ruleName: string;
  ruleDescription: string | null;
  severity: string;
  domainCode: string | null;
  attributeCode: string | null;
  attributeName: string | null;
  shared: boolean;
  held: number;
  raised: number;
  records: number;
  opened: number;
  cleared: number;
  sources: GateSource[];
  wonInstead: GateWinner[];
}
export interface GateSummary {
  held: number;
  records: number;
  sources: number;
  raised: number;
  opened: number;
  cleared: number;
  gatingRules: number;
  rules: GateRule[];
}
export interface GateHold {
  id: string;
  entityId: string;
  entityCode: string;
  entityName: string;
  domainCode: string;
  attributeCode: string;
  attributeName: string;
  sourceCode: string;
  sourceName: string;
  priority: number | null;
  pinned: boolean;
  heldValue: string | null;
  message: string | null;
  wonSourceCode: string | null;
  wonSourceName: string | null;
  wonValue: string | null;
  status: string;
  open: boolean;
  openedAt: string;
  closedAt: string | null;
  raisedAt: string | null;
  note: string | null;
  openedInPeriod: boolean;
  closedInPeriod: boolean;
}

export const GATE_SUMMARY_FIELDS = `held records sources raised opened cleared gatingRules
  rules { ruleId ruleCode ruleName ruleDescription severity domainCode attributeCode attributeName shared held raised records opened cleared
    sources { sourceCode sourceName priority held } wonInstead { sourceCode sourceName records } }`;

export const DQ_GATE_SUMMARY_QUERY = `
  query DqGateSummary($domainCode: String, $fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean) {
    dqGateSummary(domainCode: $domainCode, fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine) { ${GATE_SUMMARY_FIELDS} }
  }
`;

export const DQ_GATE_HOLDS_QUERY = `
  query DqGateHolds($ruleId: ID!, $domainCode: String, $fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean, $limit: Int, $offset: Int) {
    dqGateHolds(ruleId: $ruleId, domainCode: $domainCode, fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine, limit: $limit, offset: $offset) {
      total
      holds { id entityId entityCode entityName domainCode attributeCode attributeName sourceCode sourceName priority pinned heldValue message
        wonSourceCode wonSourceName wonValue status open openedAt closedAt raisedAt note openedInPeriod closedInPeriod }
    }
  }
`;

export const DECIDE_GATE_HOLD_MUTATION = `
  mutation DecideGateHold($holdId: ID!, $action: String!, $note: String) {
    decideGateHold(holdId: $holdId, action: $action, note: $note) { success status errors { message } }
  }
`;

export const SET_DQ_RULE_GATING_MUTATION = `
  mutation SetDqRuleGating($ruleId: ID!, $gates: Boolean!) {
    setDQRuleGating(ruleId: $ruleId, gates: $gates) { rule { id gatesGolden } errors { message } }
  }
`;

export const GATE_READING = 'A gating rule checks each source value of its attribute as the golden-source waterfall reaches it, before the value can become golden. A value that fails is held at the gate: it is not golden, and the next source in order wins instead. held counts the source values held now; a held value does not lower the quality score, because the golden value it would have replaced passes. When every source is held the field is left blank, and the blank counts as missing under availability. opened and cleared count holds that began or ended in the period: a hold clears when the source sends a value that passes, or a person keeps the golden value or accepts the held one as a manual value. raised are holds someone has taken up with the source.';

const n = (value: number) => value.toLocaleString();
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;

/** "12 values held at the gate · 3 sources", the Quality card's line. */
export function gateLine(summary: GateSummary) {
  return `${plural(summary.held, 'value')} held at the gate · ${plural(summary.sources, 'source')}`;
}

/** A source as the Gated list names it: "Bloomberg (rank 1)". */
export function sourceLabel(source: { sourceName: string; priority: number | null }) {
  return source.priority === null || source.priority === undefined ? source.sourceName : `${source.sourceName} (rank ${source.priority})`;
}

/** What won instead, in a few words. */
export function wonLabel(rule: GateRule) {
  if (!rule.wonInstead.length) return '—';
  const [first, ...rest] = rule.wonInstead;
  const firstLabel = first.sourceCode ? first.sourceName : 'None, left blank';
  return rest.length ? `${firstLabel} +${rest.length}` : firstLabel;
}

/** Gating rules first, then by entity type; held ones before quiet ones. */
export function sortGateRules(rules: readonly GateRule[]) {
  return [...rules].sort((a, b) => (b.held - a.held) || a.ruleName.localeCompare(b.ruleName));
}

/** How each gating figure is worked out, from what the dashboard drew. */
export function gateFigures(summary: GateSummary, scope: { fromDate: string; toDate: string; knownAt: string | null }) {
  const at = scope.knownAt ? `as known at ${new Date(scope.knownAt).toLocaleString()}` : 'now';
  const period = `${formatDay(scope.fromDate)} to ${formatDay(scope.toDate)}`;
  const rulesRows = (pick: (rule: GateRule) => number) => sortGateRules(summary.rules)
    .filter((rule) => pick(rule) > 0)
    .slice(0, 25)
    .map((rule) => ({ label: rule.ruleName, sub: rule.ruleCode, value: n(pick(rule)) }));
  return {
    held: (): Derivation => ({
      title: 'Values held at the gate',
      value: n(summary.held),
      formula: `Source values a gating rule keeps out of the golden record ${at}, one per record, attribute, source and rule.`,
      rows: rulesRows((rule) => rule.held),
    }),
    sources: (): Derivation => {
      const bySource = new Map<string, { name: string; held: number }>();
      for (const rule of summary.rules) for (const source of rule.sources) {
        const entry = bySource.get(source.sourceCode) ?? { name: source.sourceName, held: 0 };
        entry.held += source.held;
        bySource.set(source.sourceCode, entry);
      }
      return {
        title: 'Sources held',
        value: n(summary.sources),
        formula: `Distinct sources with at least one value held ${at}.`,
        rows: [...bySource.values()].sort((a, b) => b.held - a.held).map((entry) => ({ label: entry.name, value: `${n(entry.held)} held` })),
      };
    },
    opened: (): Derivation => ({ title: 'Holds opened', value: n(summary.opened), formula: `Holds that began between ${period}.`, rows: rulesRows((rule) => rule.opened) }),
    cleared: (): Derivation => ({ title: 'Holds cleared', value: n(summary.cleared), formula: `Holds that ended between ${period}: the source sent a passing value, or a person kept the golden value or accepted the held one.`, rows: rulesRows((rule) => rule.cleared) }),
    ruleHeld: (rule: GateRule) => (): Derivation => ({
      title: `${rule.ruleName}: held`,
      value: n(rule.held),
      formula: `Values of ${rule.attributeName || rule.attributeCode || 'its attribute'} this rule holds ${at}, on ${plural(rule.records, 'record')}.`,
      rows: rule.sources.map((source) => ({ label: sourceLabel(source), value: `${n(source.held)} held` })),
    }),
    ruleSource: (rule: GateRule) => (): Derivation => ({
      title: `${rule.ruleName}: held source`,
      value: rule.sources[0] ? sourceLabel(rule.sources[0]) : '—',
      formula: 'The sources whose values this rule holds, most held first. The rank is the source\'s registry rank.',
      rows: rule.sources.map((source) => ({ label: sourceLabel(source), value: `${n(source.held)} held` })),
    }),
    ruleWon: (rule: GateRule) => (): Derivation => ({
      title: `${rule.ruleName}: won instead`,
      value: wonLabel(rule),
      formula: 'The source that became golden on each record while the higher source was held. "None, left blank" means every source was held.',
      rows: rule.wonInstead.map((won) => ({ label: won.sourceCode ? won.sourceName : 'None, left blank', value: plural(won.records, 'record') })),
    }),
    ruleChange: (rule: GateRule) => (): Derivation => ({
      title: `${rule.ruleName}: change`,
      value: `${n(rule.opened)} new, ${n(rule.cleared)} cleared`,
      formula: `Holds of this rule that began, and that ended, between ${period}.`,
    }),
    heldValue: (hold: GateHold) => (): Derivation => ({
      title: `${hold.entityName}: held value`,
      value: displayValue(hold.heldValue),
      formula: `${hold.sourceName} sent this value for ${hold.attributeName}. It fails ${hold.message || 'the rule'}, so it is held and not golden.`,
    }),
  };
}

/** What the Quality tab publishes about the gate: the same figures and rows it draws. */
export function gateTabData(summary: GateSummary | null) {
  if (!summary) return null;
  return {
    heldAtGate: summary.held,
    recordsWithHeldValues: summary.records,
    sourcesHeld: summary.sources,
    raisedWithSource: summary.raised,
    holdsOpenedInPeriod: summary.opened,
    holdsClearedInPeriod: summary.cleared,
    gatingRules: sortGateRules(summary.rules).slice(0, 40).map((rule) => ({
      rule: rule.ruleName,
      code: rule.ruleCode,
      domain: rule.domainCode,
      attribute: rule.attributeName || rule.attributeCode,
      held: rule.held,
      records: rule.records,
      raised: rule.raised,
      opened: rule.opened,
      cleared: rule.cleared,
      heldSources: rule.sources.map((source) => ({ source: source.sourceName, rank: source.priority, held: source.held })),
      wonInstead: rule.wonInstead.map((won) => ({ source: won.sourceCode ? won.sourceName : 'None, left blank', records: won.records })),
    })),
  };
}
