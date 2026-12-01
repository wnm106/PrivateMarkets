'use client';

import { useMemo, type ReactNode } from 'react';
import { CapacityRuleList } from '@tapestrai/ui';
import { standingsForFund, type CapacityReading, type CapacityStanding } from '@/lib/capacity-view';
import { Derived } from '@/components/detail/DerivedValue';
import { formatReading, money } from '@/lib/deal-tabs/allocation';

export { formatReading, money };

interface FundRow {
  fundId: string;
  fundName: string;
  parentFundId?: string | null;
  cells: Array<{ trancheId: string; amount: number }>;
}

export function useCapacityStandings(fundId: string, readings: CapacityReading[], rows: FundRow[]): CapacityStanding[] {
  return useMemo(() => standingsForFund(fundId, readings, rows), [fundId, readings, rows]);
}

/**
 * The rules this deal would worsen for one fund. The list itself is shared
 * with surfaces (CapacityRuleList in @tapestrai/ui); here its figures open the
 * platform's derived-value drawer.
 */
export function CapacityRules({ fundId, readings, rows, tranches = [], onOpenHypo, children }: {
  fundId: string;
  readings: CapacityReading[];
  rows: FundRow[];
  /** The deal's tranches, to name the ones a limit counts when it does not count them all. */
  tranches?: Array<{ id: string; name: string }>;
  onOpenHypo?: () => void;
  /** Rules the allocation moves that have no room to size, drawn after the sized ones. */
  children?: ReactNode;
}) {
  return (
    <CapacityRuleList fundId={fundId} readings={readings} rows={rows} tranches={tranches} Figure={Derived} onOpenHypo={onOpenHypo}>
      {children}
    </CapacityRuleList>
  );
}
