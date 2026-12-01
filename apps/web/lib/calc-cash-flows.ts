/**
 * The cash flows behind an XIRR or MOIC attribute, as the cash flow array lists them.
 */
import type { CashFlowLine } from '@/components/detail/CashFlowArray';

export const CALC_CASH_FLOWS_QUERY = `
  query CalcCashFlows($entityId: ID!, $attributeCode: String!, $startDate: Date, $asOfDate: Date, $knowledgeDate: DateTime) {
    calcCashFlows(entityId: $entityId, attributeCode: $attributeCode, startDate: $startDate, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      function
      flows { date amount kind recordId recordName recordDomainCode attributeCode attributeName dateAttributeCode dateAttributeName }
    }
  }
`;

export interface CalcCashFlowsVariables {
  entityId: string;
  attributeCode: string;
  startDate: string | null;
  asOfDate: string | null;
  knowledgeDate: string | null;
}

export interface ListedCashFlow {
  date: string;
  amount: number;
  kind: 'OPENING' | 'FLOW' | 'CLOSING';
  recordId: string;
  recordName: string;
  recordDomainCode: string;
  attributeCode: string;
  attributeName: string;
  dateAttributeCode: string | null;
  dateAttributeName: string | null;
}

export type CashFlowFunction = 'XIRR' | 'MOIC';

/** The function a formula solves its cash flows with, when it is one that lists them. */
export function cashFlowFunction(expression: unknown): CashFlowFunction | null {
  const parsed = typeof expression === 'string' ? safeJson(expression) : expression;
  const fn = String((parsed as { fn?: unknown } | null)?.fn || '').toUpperCase();
  return fn === 'XIRR' || fn === 'MOIC' ? fn : null;
}

/** An XIRR result is a yearly fraction and a MOIC a multiple. Empty for any other figure. */
export function formatReturn(value: string, solve: CashFlowFunction | null): string {
  const number = Number(value);
  if (!solve || !Number.isFinite(number)) return '';
  return solve === 'XIRR' ? `${(number * 100).toFixed(1)}%` : `${number.toFixed(2)}x`;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Each listed flow as a line of the array, tied to the attributes it is read from. A flow is read
 * at the period's end; an opening or closing value on its own date.
 */
export function cashFlowLines(flows: readonly ListedCashFlow[], endDate: string | null): CashFlowLine[] {
  return flows.map((flow) => {
    const record = { entityId: flow.recordId, entityName: flow.recordName, domainCode: flow.recordDomainCode };
    const asOfDate = (flow.kind === 'FLOW' ? endDate : flow.date) || undefined;
    const period = flow.kind === 'OPENING' ? 'Opening ' : flow.kind === 'CLOSING' ? 'Closing ' : '';
    return {
      date: flow.date,
      amount: flow.amount,
      label: period ? `${period}${flow.attributeName.toLowerCase()}` : flow.attributeName,
      sub: flow.recordName,
      source: { ...record, attributeCode: flow.attributeCode, attributeName: flow.attributeName, asOfDate },
      dateSource: flow.dateAttributeCode
        ? { ...record, attributeCode: flow.dateAttributeCode, attributeName: flow.dateAttributeName || flow.dateAttributeCode, asOfDate }
        : undefined,
    };
  });
}
