'use client';

import type { OperandContext } from '@/lib/condition-expression';
import {
  RECORD_CONDITION_OPERATORS,
  recordPatchLeft,
  recordPatchRight,
  rowsInWords,
} from '@/lib/record-conditions';
import type { ComplianceCondition } from './ComplianceRuleForm';
import { ConditionBuilder } from './ConditionBuilder';

/**
 * The condition builder compliance and data quality use, set to a rule about one
 * record: a surface's tabs and layouts, and which records a template applies to.
 */
export function RecordConditionBuilder({
  rows,
  ctx,
  loading,
  emptyText,
  leadText,
  onCommit,
}: {
  rows: ComplianceCondition[];
  ctx: OperandContext;
  loading?: boolean;
  emptyText: string;
  leadText: string;
  onCommit: (rows: ComplianceCondition[]) => void;
}) {
  const nameFor = (code: string) => ctx.fields.find((field) => field.attributeCode === code)?.attributeName || code;
  return (
    <div className="rb">
      <ConditionBuilder
        appliesTo="BASE"
        conditions={rows}
        ctx={ctx}
        loading={loading}
        operators={RECORD_CONDITION_OPERATORS}
        patchLeft={recordPatchLeft}
        patchRight={(text, operator) => recordPatchRight(text, operator)}
        fieldsAndValuesOnly
        emptyText={emptyText}
        leadText={leadText}
        onCommit={onCommit}
      />
      {rows.length > 0 && <p className="field-hint">In words: {rowsInWords(rows, nameFor)}</p>}
    </div>
  );
}
