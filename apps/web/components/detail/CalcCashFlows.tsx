'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { CALC_CASH_FLOWS_QUERY, cashFlowLines, type CalcCashFlowsVariables, type CashFlowFunction, type ListedCashFlow } from '@/lib/calc-cash-flows';
import { graphqlQuery } from '@/lib/graphql';
import { useDetailDrawer } from './AttributeInspect';
import { CashFlowArray } from './CashFlowArray';

/**
 * Every cash flow behind one record's XIRR or MOIC, in the calculation view. `fallback` shows
 * when the flows cannot be listed.
 */
export function CalcCashFlows({ entityId, attributeCode, asOfDate, knowledgeDate, refreshKey, fallback }: {
  entityId: string;
  attributeCode: string;
  asOfDate?: string;
  knowledgeDate?: string;
  refreshKey?: string;
  fallback: ReactNode;
}) {
  const drawer = useDetailDrawer();
  const wanted = `${entityId}|${attributeCode}|${asOfDate || ''}|${knowledgeDate || ''}|${refreshKey || ''}`;
  const [read, setRead] = useState<{ for: string; solve?: CashFlowFunction; flows?: ListedCashFlow[]; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void graphqlQuery<{ calcCashFlows: { function: CashFlowFunction; flows: ListedCashFlow[] } | null }, CalcCashFlowsVariables>(
      CALC_CASH_FLOWS_QUERY,
      { entityId, attributeCode, startDate: null, asOfDate: asOfDate || null, knowledgeDate: knowledgeDate || null },
      'network-only',
    ).then((result) => {
      if (cancelled) return;
      const listed = result.data?.calcCashFlows;
      setRead({ for: wanted, solve: listed?.function, flows: listed?.flows, error: result.error?.message });
    });
    return () => { cancelled = true; };
  }, [wanted, entityId, attributeCode, asOfDate, knowledgeDate]);

  const current = read?.for === wanted ? read : null;
  if (!current) return <div className="calc-break-note">Reading the cash flows…</div>;
  if (current.error) return <><div className="calc-break-note">Could not read the cash flows: {current.error}</div>{fallback}</>;
  if (!current.flows) return <>{fallback}</>;
  if (!current.flows.length) return <div className="calc-break-note">No cash flows or values were found for this date.</div>;
  return (
    <CashFlowArray
      flows={cashFlowLines(current.flows, asOfDate || null)}
      solve={current.solve}
      onOpen={(target) => drawer.push({ kind: 'attribute', target })}
      onOpenDerived={(derivation) => drawer.push({ kind: 'derived', derivation })}
    />
  );
}
