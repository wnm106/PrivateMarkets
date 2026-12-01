/** The stored values the data quality dashboard shows, with the attribute each one belongs to. */
import type { StoredValue } from './attribute-display';
import type { Dashboard, StaleReport } from './dq-model';

/**
 * How many of each list are formatted ahead of being drawn: what the assistant is told
 * and what a right-click panel lists. A grid formats its own rows as it shows them.
 */
const AHEAD = 80;
const RULE_EXAMPLES = 25;

export function dashboardValues(dashboard: Dashboard | null, stale: StaleReport | null): StoredValue[] {
  const values: StoredValue[] = [];
  const add = (attributeCode: string | null | undefined, value: string | null) => {
    if (attributeCode) values.push({ attributeCode, value });
  };
  for (const row of stale?.attributes ?? []) add(row.attributeCode, row.value);
  for (const rule of dashboard?.quality ?? []) {
    for (const row of rule.failingEntities.slice(0, RULE_EXAMPLES)) add(row.attributeCode || rule.attributeCode, row.actualValue);
    for (const row of [...rule.resolvedEntities.slice(0, RULE_EXAMPLES), ...rule.introducedEntities.slice(0, RULE_EXAMPLES)]) {
      add(rule.attributeCode, row.previousValue);
      add(rule.attributeCode, row.currentValue);
    }
  }
  for (const row of dashboard?.trajectory ?? []) {
    for (const change of row.changes.slice(0, RULE_EXAMPLES)) {
      add(row.attributeCode, change.previousValue);
      add(row.attributeCode, change.currentValue);
    }
  }
  for (const row of (dashboard?.overrideMatches ?? []).slice(0, AHEAD)) {
    add(row.attributeCode, row.overrideValue);
    add(row.attributeCode, row.priorityValue);
  }
  for (const row of (dashboard?.consensusConflicts ?? []).slice(0, AHEAD)) {
    add(row.attributeCode, row.goldenValue);
    add(row.attributeCode, row.value);
  }
  return values;
}
