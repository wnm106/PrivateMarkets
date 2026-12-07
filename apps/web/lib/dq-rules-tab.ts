import type { TabPayload } from './view-context';

/**
 * The Rules tab of the Data quality page: the rules that check this client's records.
 * The tab draws from these functions and publishes dqRulesTab, so the screen and the
 * assistant read the same story. No React here.
 */

export interface DqRuleRow {
  id: string;
  ruleCode: string;
  ruleName: string;
  domainCode: string | null;
  attributeCode: string | null;
  ruleType: string;
  severity: string;
  ruleExpression: string;
  ruleDescription: string | null;
  isActive: boolean;
  updatedAt: string;
  scope: 'SHARED' | 'CLIENT';
  offForClient: boolean;
  offReason: string | null;
  canChange: boolean;
  canSwitch?: boolean;
  canFork?: boolean;
  ownCopyCode?: string | null;
  forkedFromCode?: string | null;
  forkedFromName?: string | null;
  forkedAt?: string | null;
  sharedChangedSinceFork?: boolean;
  /** Holds a failing source value of its attribute out of the golden record. */
  gatesGolden?: boolean;
}

export interface DqRuleFilters {
  type: string;
  severity: string;
  status: string;
  owner: string;
  search: string;
}

export const NO_DQ_RULE_FILTERS: DqRuleFilters = { type: 'all', severity: 'all', status: 'all', owner: 'all', search: '' };

export const DQ_RULES_TAB_INFO = {
  label: 'Rules',
  purpose: "The rules that check this client's records: the shared rules every client uses and the client's own, who owns each, and which shared rules this client has switched off or copied.",
  howToRead:
    "A rule's expression is TRUE for a failing record. Shared rules check every client's records and only a tenant admin changes them. A client can switch a shared rule off for its own records, with a reason, or make its own copy (code ending _OWN), which switches the shared rule off for the client and does not follow later changes to it: sharedChangedSinceCopy says the shared rule has changed since the copy was made. inForce counts active rules that check this client's records: active own rules and active shared rules not switched off here. gatesGoldenValues marks a rule that also gates the golden source: a source value of its attribute that fails it is held and the next source wins; the held values are on Data quality, Quality, Gated.",
} as const;

/** Whether a rule checks this client's records now. */
export function inForce(rule: DqRuleRow) {
  return rule.isActive && !(rule.scope === 'SHARED' && rule.offForClient);
}

export function ownerLabel(rule: DqRuleRow) {
  if (rule.scope === 'CLIENT') return rule.forkedFromCode ? `This client, copy of ${rule.forkedFromCode}` : 'This client';
  return rule.offForClient ? 'Shared, off here' : 'Shared';
}

export function filterDqRules(rules: readonly DqRuleRow[], filters: DqRuleFilters) {
  const query = filters.search.trim().toLowerCase();
  return rules.filter((rule) => {
    if (filters.type !== 'all' && rule.ruleType !== filters.type) return false;
    if (filters.severity !== 'all' && rule.severity !== filters.severity) return false;
    if (filters.status === 'enabled' && !rule.isActive) return false;
    if (filters.status === 'disabled' && rule.isActive) return false;
    if (filters.owner === 'own' && rule.scope !== 'CLIENT') return false;
    if (filters.owner === 'shared' && rule.scope !== 'SHARED') return false;
    if (filters.owner === 'off' && !(rule.scope === 'SHARED' && rule.offForClient)) return false;
    if (filters.owner === 'changed' && !rule.sharedChangedSinceFork) return false;
    if (!query) return true;
    return [rule.ruleCode, rule.ruleName, rule.ruleDescription, rule.domainCode, rule.attributeCode, rule.ruleExpression]
      .some((value) => String(value || '').toLowerCase().includes(query));
  });
}

/** The counts the tab heads with. Each names the rules it counts, for "how it is worked out". */
export function dqRuleCounts(rules: readonly DqRuleRow[]) {
  const own = rules.filter((rule) => rule.scope === 'CLIENT');
  return {
    total: rules,
    inForce: rules.filter(inForce),
    own,
    offHere: rules.filter((rule) => rule.scope === 'SHARED' && rule.offForClient),
    copies: own.filter((rule) => rule.forkedFromCode),
    changedSinceCopy: own.filter((rule) => rule.sharedChangedSinceFork),
  };
}

const FILTER_WORDS: Record<keyof DqRuleFilters, string> = { type: 'type', severity: 'severity', status: 'status', owner: 'owner', search: 'search' };

export function dqRulesTab(rules: readonly DqRuleRow[] | null, filters: DqRuleFilters = NO_DQ_RULE_FILTERS): TabPayload {
  if (!rules) return { ...DQ_RULES_TAB_INFO, data: null };
  const counts = dqRuleCounts(rules);
  const shown = filterDqRules(rules, filters);
  const applied = Object.fromEntries(
    (Object.keys(filters) as Array<keyof DqRuleFilters>)
      .filter((key) => filters[key] && filters[key] !== 'all')
      .map((key) => [FILTER_WORDS[key], filters[key]]),
  );
  return {
    ...DQ_RULES_TAB_INFO,
    data: {
      rules: counts.total.length,
      inForce: counts.inForce.length,
      clientOwn: counts.own.length,
      sharedSwitchedOffHere: counts.offHere.map((rule) => ({ code: rule.ruleCode, reason: rule.offReason, ownCopy: rule.ownCopyCode || null })),
      copiesWhoseSharedRuleChanged: counts.changedSinceCopy.map((rule) => ({ code: rule.ruleCode, copiedFrom: rule.forkedFromCode })),
      ...(Object.keys(applied).length ? { filters: applied, shown: shown.length } : {}),
      list: shown.slice(0, 100).map((rule) => ({
        code: rule.ruleCode,
        rule: rule.ruleName,
        type: rule.ruleType,
        severity: rule.severity,
        checks: rule.domainCode || 'Every type of record',
        attribute: rule.attributeCode,
        failsWhen: rule.ruleExpression,
        owner: ownerLabel(rule),
        active: rule.isActive,
        inForce: inForce(rule),
        ...(rule.sharedChangedSinceFork ? { sharedChangedSinceCopy: true } : {}),
        ...(rule.gatesGolden ? { gatesGoldenValues: true } : {}),
      })),
    },
  };
}
