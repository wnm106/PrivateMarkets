/**
 * One class of the company at the plan's exit, read off the same run: what the exit pays it and,
 * at each multiple the exit is run again at, what it is paid then. Shared by the class's Valuation
 * tab and what that tab tells the assistant (pe-publish.ts), so both read it the same way.
 */
import type { PeInvestment } from './pe';

export interface ClassExit {
  date: string; enterpriseValue: number | null; paid: number; perUnit: number | null; toUs: number;
  /** What the exit pays the class over what it is worth now. */
  multipleOfNow: number | null;
  sensitivity: Array<{ multiple: number; enterpriseValue: number; paid: number; multipleOfNow: number | null }>;
}

export function classExit(pe: PeInvestment, classId: string): ClassExit | null {
  const x = pe.exit;
  const step = x?.waterfall?.steps.find((s) => s.classId === classId);
  if (!x || !step) return null;
  const now = pe.classes.find((c) => c.id === classId)?.valueNow ?? null;
  const over = (paid: number) => (now ? paid / now : null);
  return {
    date: x.date, enterpriseValue: x.enterpriseValue, paid: step.paid, perUnit: step.perUnit, toUs: step.toUs, multipleOfNow: over(step.paid),
    sensitivity: x.sensitivity.map((s) => {
      const paid = s.byClass.find((c) => c.classId === classId)?.paid ?? 0;
      return { multiple: s.multiple, enterpriseValue: s.enterpriseValue, paid, multipleOfNow: over(paid) };
    }),
  };
}

/**
 * Leverage through a debt class, as the capital structure reads it: every debt class ranked at or above
 * it (pari passu classes together) over LTM EBITDA. Equity is never in leverage; null for equity.
 */
export function leverageThrough(pe: PeInvestment, classId: string): { debt: number; turns: number | null } | null {
  const c = pe.classes.find((x) => x.id === classId);
  if (!c || !c.debt) return null;
  const debt = pe.classes.filter((x) => x.debt && x.rank <= c.rank).reduce((total, x) => total + (x.principal ?? 0), 0);
  const ebitda = pe.company?.ltmEbitda ?? null;
  return { debt, turns: ebitda && ebitda > 0 ? debt / ebitda : null };
}
