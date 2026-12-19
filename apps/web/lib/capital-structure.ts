/**
 * The deal record's Capital structure tab, as figures.
 *
 * A CAPITAL_STRUCTURE record is a borrower's whole stack at the end of one statement period
 * (it is linked to that STATEMENT_PERIOD). Its CAPITAL_STACK_TRANCHE records each carry a
 * subordination level (1 is most senior; tranches at the same level are pari passu), whether
 * they are equity, a commitment and an amount outstanding. Everything else is worked out here:
 *
 * - The amount of a tranche is what is outstanding (basis "drawn") or, for debt, the larger of
 *   the commitment and what is outstanding (basis "committed": every commitment fully drawn).
 *   Equity is the same on both bases.
 * - A level attaches at the sum of every level senior to it and detaches at that plus its own
 *   amount. Every tranche at a level attaches and detaches with the level.
 * - Points are given in dollars, in turns of LTM EBITDA, and as a share of the value base: the
 *   enterprise value when the structure has one, else the total of debt and equity.
 * - The cushion below a level is the value base left once its detachment is paid: what must be
 *   lost before the level loses anything.
 * - Leverage through a level is the debt down to and including that level over LTM EBITDA.
 *   Equity is never in leverage. Net leverage takes the period's cash off total debt.
 * - The stack's drawn debt is checked against the statement period's debt.
 *
 * Nothing here names a lien, instrument or holder: levels and the equity flag come from the
 * records.
 */

export type StackBasis = 'drawn' | 'committed';

export interface StackTrancheInput {
  id: string;
  name: string;
  priority: number | null;
  lien: string | null;
  isEquity: boolean;
  holder: string | null;
  commitment: number | null;
  outstanding: number | null;
  coupon: string | null;
  securityId: string | null;
  /** Shared equity-class details, used by the ownership/equity lens. */
  kind?: string | null;
  units?: number | null;
  issuePrice?: number | null;
  prefRatePct?: number | null;
  accrualStart?: string | null;
  liqPrefMultiple?: number | null;
  participating?: boolean | null;
  conversionRatio?: number | null;
  strikePrice?: number | null;
  vestedPct?: number | null;
}

export interface StackPeriodInput {
  structureId: string;
  structureName: string;
  statementId: string | null;
  end: string;
  enterpriseValue: number | null;
  valuationBasis: string | null;
  /** LTM EBITDA from the statement period, null when fewer than four quarters are reported. */
  ltmEbitda: number | null;
  cash: number | null;
  /** The statement period's debt, to check the stack against. */
  statementDebt: number | null;
  tranches: StackTrancheInput[];
}

export interface StackPoints {
  attach: number;
  detach: number;
  attachTurns: number | null;
  detachTurns: number | null;
  attachShare: number | null;
  detachShare: number | null;
  /** Value base left below the level once its detachment is paid. Never negative. */
  cushion: number | null;
  cushionShare: number | null;
}

export interface StackTrancheView extends StackTrancheInput, StackPoints {
  amount: number;
  /** Committed but not drawn. Zero for equity. */
  undrawn: number;
  /** This tranche's share of its level. */
  shareOfLevel: number;
  level: number;
}

export interface StackLevel extends StackPoints {
  /** Position in this stack, 1 first. */
  level: number;
  /** The subordination level its tranches carry, or null for unranked tranches. */
  priority: number | null;
  /** The levels' liens, in the order their tranches list. */
  label: string;
  isEquity: boolean;
  amount: number;
  tranches: StackTrancheView[];
  /** Debt through and including this level over LTM EBITDA. Null for equity or without EBITDA. */
  leverageThrough: number | null;
  /** Debt through this level, in dollars. */
  debtThrough: number;
}

export interface StackLeverage {
  label: string;
  level: number | null;
  debt: number;
  turns: number | null;
}

export interface StackView {
  structureId: string;
  structureName: string;
  statementId: string | null;
  end: string;
  basis: StackBasis;
  levels: StackLevel[];
  totalDebt: number;
  totalEquity: number;
  undrawn: number;
  netDebt: number | null;
  cash: number | null;
  ltmEbitda: number | null;
  enterpriseValue: number | null;
  valuationBasis: string | null;
  /** What shares are of: the enterprise value, or debt plus equity when there is none. */
  valueBase: number | null;
  valueBaseLabel: 'enterprise value' | 'total capitalization';
  evMultiple: number | null;
  totalLeverage: number | null;
  netLeverage: number | null;
  /** Leverage through each debt level, then total and net. */
  leverage: StackLeverage[];
  /** Drawn debt in the stack less the statement period's debt. Null when the period has none. */
  debtDifference: number | null;
  statementDebt: number | null;
}

/** Drawn debt more than this far from the statement's debt is flagged. */
export const RECONCILE_TOLERANCE = 0.005;

function finite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

function turns(amount: number, ebitda: number | null): number | null {
  return finite(ebitda) && ebitda > 0 ? amount / ebitda : null;
}

function share(amount: number, base: number | null): number | null {
  return finite(base) && base > 0 ? amount / base : null;
}

/** The amount a tranche counts for on a basis. */
export function trancheAmount(tranche: StackTrancheInput, basis: StackBasis): number {
  const outstanding = finite(tranche.outstanding) ? Math.max(0, tranche.outstanding) : 0;
  if (basis === 'drawn' || tranche.isEquity) return outstanding;
  const commitment = finite(tranche.commitment) ? Math.max(0, tranche.commitment) : 0;
  return Math.max(outstanding, commitment);
}

/**
 * Levels in order of seniority. A tranche with no level ranks after every ranked tranche of its
 * kind: unranked debt after ranked debt, unranked equity last. Debt always ranks ahead of equity.
 */
function rankKey(tranche: StackTrancheInput, maxDebt: number, maxAll: number): number {
  if (finite(tranche.priority)) return tranche.priority;
  return tranche.isEquity ? maxAll + 2 : maxDebt + 0.5;
}

function uniqueJoin(values: Array<string | null>): string {
  const seen: string[] = [];
  for (const value of values) {
    const text = (value || '').trim();
    if (text && !seen.includes(text)) seen.push(text);
  }
  return seen.join(' / ');
}

export function buildStack(period: StackPeriodInput, basis: StackBasis = 'drawn'): StackView {
  const ranked = period.tranches.filter((tranche) => finite(tranche.priority));
  const maxDebt = Math.max(0, ...ranked.filter((tranche) => !tranche.isEquity).map((tranche) => tranche.priority as number));
  const maxAll = Math.max(0, ...ranked.map((tranche) => tranche.priority as number));
  const groups = new Map<number, StackTrancheInput[]>();
  for (const tranche of period.tranches) {
    const key = rankKey(tranche, maxDebt, maxAll);
    groups.set(key, [...(groups.get(key) || []), tranche]);
  }
  const ebitda = finite(period.ltmEbitda) ? period.ltmEbitda : null;
  const totalDebt = period.tranches.filter((tranche) => !tranche.isEquity).reduce((total, tranche) => total + trancheAmount(tranche, basis), 0);
  const totalEquity = period.tranches.filter((tranche) => tranche.isEquity).reduce((total, tranche) => total + trancheAmount(tranche, basis), 0);
  const enterpriseValue = finite(period.enterpriseValue) && period.enterpriseValue > 0 ? period.enterpriseValue : null;
  const valueBase = enterpriseValue ?? (totalDebt + totalEquity > 0 ? totalDebt + totalEquity : null);

  // Debt ranks ahead of equity whatever its level says, so a level is debt or equity, never both.
  const keys = [...groups.keys()].sort((a, b) => a - b);
  const ordered: Array<{ key: number; equity: boolean; tranches: StackTrancheInput[] }> = [];
  for (const equity of [false, true]) {
    for (const key of keys) {
      const members = (groups.get(key) || []).filter((tranche) => tranche.isEquity === equity);
      if (members.length) ordered.push({ key, equity, tranches: members });
    }
  }

  let cumulative = 0;
  let debtSoFar = 0;
  const levels: StackLevel[] = ordered.map((group, index) => {
    const amount = group.tranches.reduce((total, tranche) => total + trancheAmount(tranche, basis), 0);
    const attach = cumulative;
    const detach = cumulative + amount;
    cumulative = detach;
    if (!group.equity) debtSoFar += amount;
    const cushion = finite(valueBase) ? Math.max(0, valueBase - detach) : null;
    const points: StackPoints = {
      attach,
      detach,
      attachTurns: turns(attach, ebitda),
      detachTurns: turns(detach, ebitda),
      attachShare: share(attach, valueBase),
      detachShare: share(detach, valueBase),
      cushion,
      cushionShare: cushion == null ? null : share(cushion, valueBase),
    };
    const level = index + 1;
    return {
      ...points,
      level,
      priority: Number.isInteger(group.key) ? group.key : null,
      label: uniqueJoin(group.tranches.map((tranche) => tranche.lien)) || (group.equity ? 'Equity' : 'Debt'),
      isEquity: group.equity,
      amount,
      debtThrough: debtSoFar,
      leverageThrough: group.equity ? null : turns(debtSoFar, ebitda),
      tranches: group.tranches
        .map((tranche): StackTrancheView => {
          const own = trancheAmount(tranche, basis);
          const outstanding = finite(tranche.outstanding) ? Math.max(0, tranche.outstanding) : 0;
          const commitment = finite(tranche.commitment) ? Math.max(0, tranche.commitment) : outstanding;
          return {
            ...tranche,
            ...points,
            amount: own,
            undrawn: tranche.isEquity ? 0 : Math.max(0, commitment - outstanding),
            shareOfLevel: amount > 0 ? own / amount : 0,
            level,
          };
        })
        .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name)),
    };
  });

  const cash = finite(period.cash) ? period.cash : null;
  const netDebt = cash == null ? null : totalDebt - cash;
  const debtLevels = levels.filter((level) => !level.isEquity);
  const leverage: StackLeverage[] = debtLevels.slice(0, -1).map((level) => ({
    label: `Through level ${level.priority ?? 'unranked'} (${level.label})`,
    level: level.level,
    debt: level.debtThrough,
    turns: level.leverageThrough,
  }));
  leverage.push({ label: 'Total debt', level: debtLevels.length ? debtLevels[debtLevels.length - 1].level : null, debt: totalDebt, turns: turns(totalDebt, ebitda) });
  if (netDebt != null) leverage.push({ label: 'Net of cash', level: null, debt: netDebt, turns: turns(netDebt, ebitda) });

  const drawnDebt = period.tranches.filter((tranche) => !tranche.isEquity).reduce((total, tranche) => total + trancheAmount(tranche, 'drawn'), 0);
  const statementDebt = finite(period.statementDebt) ? period.statementDebt : null;

  return {
    structureId: period.structureId,
    structureName: period.structureName,
    statementId: period.statementId,
    end: period.end,
    basis,
    levels,
    totalDebt,
    totalEquity,
    undrawn: levels.reduce((total, level) => total + level.tranches.reduce((sum, tranche) => sum + tranche.undrawn, 0), 0),
    netDebt,
    cash,
    ltmEbitda: ebitda,
    enterpriseValue,
    valuationBasis: period.valuationBasis,
    valueBase,
    valueBaseLabel: enterpriseValue != null ? 'enterprise value' : 'total capitalization',
    evMultiple: enterpriseValue != null ? turns(enterpriseValue, ebitda) : null,
    totalLeverage: turns(totalDebt, ebitda),
    netLeverage: netDebt == null ? null : turns(netDebt, ebitda),
    leverage,
    debtDifference: statementDebt == null ? null : drawnDebt - statementDebt,
    statementDebt,
  };
}

/** Whether the stack's drawn debt is off the statement's debt by more than the tolerance. */
export function debtBreaks(view: StackView): boolean {
  if (view.debtDifference == null || view.statementDebt == null) return false;
  const scale = Math.max(Math.abs(view.statementDebt), 1);
  return Math.abs(view.debtDifference) / scale > RECONCILE_TOLERANCE;
}

/** Every period's stack, oldest first. */
export function stackSeries(periods: StackPeriodInput[], basis: StackBasis = 'drawn'): StackView[] {
  return [...periods].sort((a, b) => a.end.localeCompare(b.end)).map((period) => buildStack(period, basis));
}

/** The period to open on: the latest one on or before the As Of date, else the earliest. */
export function defaultPeriod(series: StackView[], asOf: string): StackView | null {
  const day = (asOf || '9999-12-31').slice(0, 10);
  const past = series.filter((view) => view.end.slice(0, 10) <= day);
  return past[past.length - 1] || series[0] || null;
}

/**
 * The same tranche across periods. A tranche that is a security is followed by its security;
 * one that is not, by its name less the period date the records add to it.
 */
export function trancheKey(tranche: Pick<StackTrancheInput, 'securityId' | 'name'>): string {
  if (tranche.securityId) return `security:${tranche.securityId}`;
  return `name:${baseName(tranche.name).toLowerCase()}`;
}

/** A tranche's name without the trailing period date ("Term Loan, Sep 30, 2026" is "Term Loan"). */
export function baseName(name: string): string {
  return name.replace(/,\s+[A-Z][a-z]{2,8}\s+\d{1,2},\s+\d{4}$/, '').trim();
}

export interface TrancheHistoryRow {
  key: string;
  name: string;
  securityId: string | null;
  isEquity: boolean;
  /** Seniority the row sorts by: its lowest level in any period, debt first. */
  rank: number;
  /** By period end: the tranche's amount and level, or null when it is not in the stack then. */
  byPeriod: Record<string, { amount: number; level: number; trancheId: string } | null>;
}

/** Every tranche that appears in any period, most senior first, with its amount in each. */
export function trancheHistory(series: StackView[]): TrancheHistoryRow[] {
  const rows = new Map<string, TrancheHistoryRow>();
  for (const view of series) {
    for (const level of view.levels) {
      for (const tranche of level.tranches) {
        const key = trancheKey(tranche);
        const row = rows.get(key) || {
          key,
          name: baseName(tranche.name),
          securityId: tranche.securityId,
          isEquity: tranche.isEquity,
          rank: Number.POSITIVE_INFINITY,
          byPeriod: {},
        };
        row.rank = Math.min(row.rank, (tranche.isEquity ? 1000 : 0) + (finite(tranche.priority) ? tranche.priority : 500));
        row.byPeriod[view.end] = { amount: tranche.amount, level: tranche.level, trancheId: tranche.id };
        rows.set(key, row);
      }
    }
  }
  for (const row of rows.values()) {
    for (const view of series) if (!(view.end in row.byPeriod)) row.byPeriod[view.end] = null;
  }
  return [...rows.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

export function money(value: number | null | undefined): string {
  if (!finite(value)) return '—';
  const scaled = value / 1_000_000;
  const body = Math.abs(scaled).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return scaled < 0 ? `($${body}M)` : `$${body}M`;
}

export function multiple(value: number | null | undefined): string {
  return finite(value) ? `${value.toFixed(2)}x` : '—';
}

export function percent(value: number | null | undefined): string {
  return finite(value) ? `${(value * 100).toFixed(1)}%` : '—';
}

export function periodLabel(end: string): string {
  const month = Number(end.slice(5, 7));
  return `Q${Math.ceil((month || 1) / 3)} ${end.slice(0, 4)}`;
}
