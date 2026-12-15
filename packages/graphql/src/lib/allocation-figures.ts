/**
 * The key figures of a deal's allocation: what each tranche and each portfolio holds. Sub-portfolios
 * sum to their portfolio, so they are not listed. One builder, used when the allocation is certified,
 * on every later read that is compared with it, and when a commit is recorded as a saved version
 * (golden_master.certification_changes), so the three always compare like with like.
 */
import type { Figures } from './certification-core';

/** The certification process a deal's allocation is certified under (golden_master.certification_processes). */
export const ALLOCATION_PROCESS = 'DEAL_ALLOCATION';

export interface AllocationFigureSource {
  allocated: number;
  unallocated: number;
  targetHold: number;
  tranches: Array<{ id: string; name: string; label?: string | null; allocated: number }>;
  rows: Array<{ fundId: string; fundName: string; level: string; total: number }>;
}

export function allocationFigures(preview: AllocationFigureSource): Figures {
  const figures: Figures = {
    allocated: { label: 'Allocated', value: preview.allocated },
    unallocated: { label: 'Unallocated', value: preview.unallocated },
    targetHold: { label: 'Target hold', value: preview.targetHold },
  };
  for (const tranche of preview.tranches) {
    figures[`tranche:${tranche.id}`] = { label: `${tranche.label || tranche.name} allocated`, value: tranche.allocated };
  }
  for (const row of preview.rows.filter((item) => item.level === 'PORTFOLIO').slice(0, 80)) {
    figures[`fund:${row.fundId}`] = { label: row.fundName, value: row.total };
  }
  return figures;
}
