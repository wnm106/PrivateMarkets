// Rules about one record (surface tabs and layouts, template applicability) are stored as
// { logic, conditions: [{ attributeCode, operator, value, group, join }] }.
// The shared condition builder edits rows of ComplianceCondition. These helpers turn one into the other.
//
// Rows in a group join top to bottom by their own and / or. Groups are joined by or.
// A rule saved before groups existed has no group: its logic joins every row.

import {
  normalizeOperator,
  type ApplicabilityCondition,
  type ApplicabilityRules,
} from '@tapestrai/graphql/src/lib/surface-composition/resolve';
import type { ComplianceCondition } from '@/components/forms/ComplianceRuleForm';
import type { ConditionOperator } from '@/components/forms/ConditionBuilder';
import { emptyReadSettings, type OperandContext, type OperandField } from './condition-expression';

export const RECORD_CONDITION_OPERATORS: ConditionOperator[] = [
  { value: 'equals', label: 'equals' },
  { value: 'not_equals', label: 'does not equal' },
  { value: 'gt', label: 'is greater than' },
  { value: 'gte', label: 'is at least' },
  { value: 'lt', label: 'is less than' },
  { value: 'lte', label: 'is at most' },
  { value: 'in', label: 'is one of' },
  { value: 'not_in', label: 'is not one of' },
  { value: 'is_null', label: 'is blank' },
  { value: 'is_not_null', label: 'is present' },
];

const NO_VALUE = new Set(['is_null', 'is_not_null']);
const LIST = new Set(['in', 'not_in']);
const ORDERED = new Set(['gt', 'gte', 'lt', 'lte']);
const NUMBER = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface RecordAttribute {
  attributeCode: string;
  attributeName: string;
  dataType?: string | null;
}

export interface RecordRelationshipType {
  relationshipCode: string;
  relationshipName: string;
  parentDomainCode: string;
  childDomainCode: string;
}

/** Facts every record has that are not in the attribute register. */
const RECORD_FACTS: RecordAttribute[] = [
  { attributeCode: 'ENTITY_NAME', attributeName: 'Record name', dataType: 'STRING' },
  { attributeCode: 'TEMPLATE_CODE', attributeName: 'Template', dataType: 'STRING' },
];

const titleOf = (code: string) => code.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (letter) => letter.toUpperCase());

/**
 * What a rule can test: the record's own attributes, and for a surface also its
 * name, template and relationships. Codes a saved rule already uses are always
 * listed, so they show.
 */
export function recordOperandContext(
  domainCode: string,
  domainName: string,
  attributes: RecordAttribute[],
  usedCodes: string[],
  surface?: { relationshipTypes: RecordRelationshipType[] },
): { ctx: OperandContext; relationships: Set<string> } {
  const fields: OperandField[] = [];
  const seen = new Set<string>();
  const relationships = new Set<string>();
  const add = (attribute: RecordAttribute, groupLabel: string) => {
    if (seen.has(attribute.attributeCode)) return;
    seen.add(attribute.attributeCode);
    fields.push({
      attributeCode: attribute.attributeCode,
      attributeName: attribute.attributeName,
      dataType: attribute.dataType || '',
      domainCode,
      groupLabel,
      path: [],
      valueKey: attribute.attributeCode,
    });
  };
  for (const attribute of attributes) add(attribute, domainName);
  for (const fact of surface ? RECORD_FACTS : []) add(fact, 'Record');
  for (const type of surface?.relationshipTypes || []) {
    if (type.parentDomainCode !== domainCode && type.childDomainCode !== domainCode) continue;
    if (!seen.has(type.relationshipCode)) relationships.add(type.relationshipCode);
    add({ attributeCode: type.relationshipCode, attributeName: type.relationshipName, dataType: 'RELATIONSHIP' }, 'Relationships');
  }
  for (const code of usedCodes) add({ attributeCode: code, attributeName: titleOf(code) }, 'Not registered');
  return { ctx: { fields, relationshipTypes: [] }, relationships };
}

const quote = (value: string) => {
  if (!value) return '';
  if (NUMBER.test(value) || value === 'true' || value === 'false') return value;
  return `'${value.replace(/'/g, "''")}'`;
};

const unquote = (text: string) => {
  const match = /^'(.*)'$/s.exec(text.trim());
  return match ? match[1].replace(/''/g, "'") : text.trim();
};

const splitList = (text: string) => text
  .split(/[,;\n]/)
  .map((part) => part.trim().replace(/^['"]+|['"]+$/g, '').trim())
  .filter(Boolean);

function row(
  condition: Pick<ApplicabilityCondition, 'attributeCode' | 'operator' | 'value'>,
  group: number,
  order: number,
  join: 'AND' | 'OR',
): ComplianceCondition {
  const stored = normalizeOperator(condition.operator);
  const operator = stored === 'relationship_present' ? 'is_not_null'
    : stored === 'relationship_absent' ? 'is_null'
      : stored;
  const raw = condition.value;
  const text = NO_VALUE.has(operator) || raw === undefined || raw === null ? ''
    : LIST.has(operator) ? (Array.isArray(raw) ? raw.join(', ') : String(raw))
      : quote(String(raw));
  return {
    key: Math.random().toString(36).slice(2, 10),
    appliesTo: 'BASE',
    conditionGroup: group,
    conditionOrder: order,
    attributeCode: condition.attributeCode,
    attributePath: [],
    attributeDimension: emptyReadSettings(),
    operator,
    value: text,
    compareAttributeCode: '',
    compareAttributePath: [],
    compareDimension: emptyReadSettings(),
    leftExpression: null,
    rightExpression: null,
    leftText: condition.attributeCode,
    rightText: text,
    logicOperator: order > 1 ? join : 'AND',
  };
}

/** One saved rule as builder rows. */
export function rowsFromRules(rules: ApplicabilityRules | null | undefined): ComplianceCondition[] {
  const conditions = (rules?.conditions || []).filter((condition) => condition.attributeCode);
  const order = new Map<number, number>();
  return conditions.map((condition) => {
    const group = condition.group ?? 1;
    const position = (order.get(group) || 0) + 1;
    order.set(group, position);
    const join = condition.group === undefined ? rules?.logic : condition.join;
    return row(condition, group, position, join === 'OR' ? 'OR' : 'AND');
  });
}

/** Rows as a list of alternatives, each a list of rows that must all hold. */
function alternatives(rows: ComplianceCondition[]): ComplianceCondition[][] {
  const groups = new Map<number, ComplianceCondition[][]>();
  for (const item of rows) {
    const found = groups.get(item.conditionGroup || 1);
    if (!found) groups.set(item.conditionGroup || 1, [[item]]);
    else if (item.logicOperator === 'OR') found.push([item]);
    else found.forEach((all) => all.push(item));
  }
  return [...groups.values()].flat();
}

/**
 * Several rules that must all hold, as one set of rows. One rule keeps its own
 * shape. More than one is written out as groups that mean the same thing.
 */
export function rowsFromAllRules(rules: Array<ApplicabilityRules | null | undefined>): ComplianceCondition[] {
  const sets = rules.map(rowsFromRules).filter((rows) => rows.length > 0);
  if (sets.length <= 1) return sets[0] || [];
  const combined = sets.map(alternatives).reduce((left, right) =>
    left.flatMap((all) => right.map((more) => [...all, ...more])));
  return combined.flatMap((all, group) => all.map((item, index) => ({
    ...item,
    key: Math.random().toString(36).slice(2, 10),
    conditionGroup: group + 1,
    conditionOrder: index + 1,
    logicOperator: 'AND',
  })));
}

/** Builder rows as the conditions a save sends. */
export function conditionsFromRows(rows: ComplianceCondition[], relationships: Set<string> = new Set()): ApplicabilityCondition[] {
  return [...rows]
    .sort((a, b) => (a.conditionGroup || 1) - (b.conditionGroup || 1) || a.conditionOrder - b.conditionOrder)
    .map((item, index, ordered) => {
      let operator = item.operator as ApplicabilityCondition['operator'];
      if (relationships.has(item.attributeCode)) {
        if (operator === 'is_not_null') operator = 'relationship_present';
        if (operator === 'is_null') operator = 'relationship_absent';
      }
      const text = item.rightText ?? item.value ?? '';
      const takesValue = !NO_VALUE.has(item.operator);
      const first = index === 0 || ordered[index - 1].conditionGroup !== item.conditionGroup;
      return {
        attributeCode: item.attributeCode,
        operator,
        ...(takesValue ? { value: LIST.has(item.operator) ? splitList(text) : unquote(text) } : {}),
        group: item.conditionGroup || 1,
        join: !first && item.logicOperator === 'OR' ? 'OR' : 'AND',
      };
    });
}

/** A typed value, or why a surface rule cannot use it. */
export function recordPatchRight(text: string, operator: string): Partial<ComplianceCondition> {
  const cleared = { value: text, compareAttributeCode: '', compareAttributePath: [], rightExpression: null, rightError: undefined };
  const value = unquote(text);
  if (ORDERED.has(operator) && value && !NUMBER.test(value) && !DATE.test(value)) {
    return { ...cleared, rightError: 'Use a number, or a date such as 2026-01-31.' };
  }
  return cleared;
}

export function recordPatchLeft(text: string): Partial<ComplianceCondition> {
  return { attributeCode: text, attributePath: [], leftExpression: null, leftError: undefined };
}

/** The first thing that stops these rows being saved. */
export function rowsIssue(rows: ComplianceCondition[], relationships: Set<string> = new Set()): string | null {
  for (const item of rows) {
    if (!item.attributeCode) return 'Pick a field for every condition.';
    if (!RECORD_CONDITION_OPERATORS.some((entry) => entry.value === item.operator)) {
      return 'Pick an operator for every condition.';
    }
    if (relationships.has(item.attributeCode) && !NO_VALUE.has(item.operator)) {
      return 'A relationship can only be tested with "is present" or "is blank".';
    }
    if (NO_VALUE.has(item.operator)) continue;
    const text = item.rightText ?? item.value ?? '';
    const empty = LIST.has(item.operator) ? splitList(text).length === 0 : !unquote(text);
    if (empty) return 'Enter a value for every condition.';
    const checked = recordPatchRight(text, item.operator).rightError;
    if (checked) return checked;
  }
  return null;
}

/** The rule in one sentence, with field names instead of codes. */
export function rowsInWords(rows: ComplianceCondition[], nameFor: (code: string) => string): string {
  const groups = new Map<number, string>();
  for (const item of [...rows].sort((a, b) => a.conditionOrder - b.conditionOrder)) {
    const operator = RECORD_CONDITION_OPERATORS.find((entry) => entry.value === item.operator)?.label || item.operator;
    const text = item.rightText ?? item.value ?? '';
    const value = NO_VALUE.has(item.operator) ? '' : ` ${LIST.has(item.operator) ? splitList(text).join(', ') : unquote(text)}`;
    const line = `${nameFor(item.attributeCode) || '…'} ${operator}${value}`;
    const before = groups.get(item.conditionGroup || 1);
    groups.set(item.conditionGroup || 1, before ? `${before} ${item.logicOperator === 'OR' ? 'or' : 'and'} ${line}` : line);
  }
  const parts = [...groups.values()];
  if (parts.length === 0) return 'a condition';
  return parts.length === 1 ? parts[0] : parts.map((part) => `(${part})`).join(' or ');
}
