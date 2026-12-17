/**
 * One note of a structured vehicle, as the ABS security surface shows it: the vehicle's collateral
 * projected (collateral.ts), stepped down its note stack (waterfall.ts), and the class this security
 * is, with every fund's position in it. Pure: the loader (abs-structure-store.ts) reads the records
 * at the user's As Of and Knowledge dates and hands them here.
 *
 * Our share of a class is the position's par (current face held) over the class's balance at the
 * note balance date; each projected payment to the class is shared the same way, so a position's
 * projected cash flows are its share of its class's. For the equity (residual) class the share is
 * par over the class's notional.
 *
 * Conventions: amounts in the vehicle's currency; rates percent; prices per 100 of the class's
 * current balance (the residual's notional); years are Actual/365 from the As Of date.
 */
import { xirr } from '../calc-engine';
import { daysBetween } from '../cashflow-engine/dates';
import {
  COLLATERAL_LABEL, poolMonths, projectLine, resolveAssumptions,
  type AssumptionFrom, type Assumptions, type CollateralMonth, type CollateralType, type IndexAt, type LineAssumptions, type PoolLine,
} from './collateral';
import { runNoteWaterfall, type NoteClass, type PaymentPeriod, type PrincipalPay, type VehicleTerms } from './waterfall';

export interface VehicleInput {
  id: string;
  code: string;
  name: string;
  /** SPV, RMBS, CMBS, CRE_CLO, ABS, ... as the record holds it. */
  kind: string | null;
  currency: string | null;
  closingDate: string | null;
  frequencyMonths: number;
  paymentDay: number;
  servicingFeeBps: number;
  trusteeFeeBps: number;
  principalPay: PrincipalPay;
  ocTriggerPct: number | null;
  cleanupCallPct: number | null;
  originalPoolBalance: number | null;
  assumptions: Assumptions;
  /** Which value each term came from: the record, or the platform's default. */
  termsFrom: Record<string, 'RECORD' | 'DEFAULT'>;
}

export interface HolderInput {
  positionId: string;
  positionName: string;
  fundId: string | null;
  fundName: string;
  securityId: string;
  par: number | null;
  price: number | null;
  fairValue: number | null;
  hypothetical: boolean;
}

export interface NoteInput extends NoteClass {
  /** The security's mark, per 100 of balance (notional for the residual). */
  price: number | null;
}

/** What a person changed on the page; null keeps the record's or the default. */
export interface AbsPageInputs extends Assumptions {
  /** Added to the index (SOFR) on every date, bp: collateral and notes move together. */
  rateShiftBps: number | null;
  /** Take the clean-up call as exercised when it is first allowed. Default true. */
  exerciseCall: boolean | null;
}

export const NO_PAGE_INPUTS: AbsPageInputs = { cprPct: null, cdrPct: null, severityPct: null, recoveryLagMonths: null, rateShiftBps: null, exerciseCall: null };

export interface IndexInfo { from: 'CURVE' | 'FLAT' | 'NONE'; label: string; nowPct: number | null }

export interface AbsInputs {
  asOfDate: string;
  securityId: string;
  vehicle: VehicleInput | null;
  lines: PoolLine[];
  notes: NoteInput[];
  holders: HolderInput[];
  index: IndexInfo;
  indexAt: IndexAt;
  page: AbsPageInputs;
}

export interface LineSummary {
  id: string;
  name: string;
  type: CollateralType;
  typeLabel: string;
  balance: number;
  originalBalance: number | null;
  factor: number | null;
  sharePct: number;
  balanceDate: string;
  rateLabel: string;
  ratePctNow: number;
  remainingTermMonths: number;
  amortTermMonths: number | null;
  ioMonthsRemaining: number;
  lockoutMonthsRemaining: number;
  balloonPct: number | null;
  loanCount: number | null;
  ltvPct: number | null;
  fico: number | null;
  dscr: number | null;
  propertyType: string | null;
  delinquent60Pct: number | null;
  assumptions: { cprPct: number; cdrPct: number; severityPct: number; recoveryLagMonths: number; from: Record<keyof Assumptions, AssumptionFrom> };
  projected: { interest: number; principal: number; defaulted: number; loss: number; lossPct: number; walYears: number | null; lastDate: string | null };
}

export interface FlowRow { date: string; interest: number; principal: number; writedown: number; total: number; balance: number; ratePct: number | null }

export interface NoteSummary {
  id: string;
  code: string;
  name: string;
  priority: number;
  residual: boolean;
  isThis: boolean;
  rateLabel: string;
  ratePctNow: number | null;
  originalBalance: number | null;
  balance: number;
  factor: number | null;
  rating: string | null;
  legalFinal: string | null;
  deferrable: boolean;
  /** Subordination below the class (classes junior to it and the equity) over the pool, percent. */
  creditEnhancementPct: number | null;
  /** The class's share of the capital stack (notes and equity notional at the balance date), percent. */
  stackPct: number | null;
  price: number | null;
  nextPayment: FlowRow | null;
  totals: { interest: number; principal: number; writedown: number; deferred: number };
  walYears: number | null;
  finalDate: string | null;
  yieldAtMarkPct: number | null;
  /** The class's projected payments after the As Of date. */
  flows: FlowRow[];
}

export interface HeldPosition {
  positionId: string;
  positionName: string;
  fundId: string | null;
  fundName: string;
  par: number | null;
  sharePct: number | null;
  fairValue: number | null;
  hypothetical: boolean;
  nextPayment: FlowRow | null;
  totals: { interest: number; principal: number; total: number };
}

export type AbsFlagArea = 'overview' | 'collateral' | 'structure' | 'cashflows';
export interface AbsFlag { severity: 'HIGH' | 'WARN' | 'INFO'; area: AbsFlagArea; text: string }

export interface AbsStructure {
  ok: boolean;
  reason: string | null;
  asOfDate: string;
  vehicle: (Omit<VehicleInput, 'assumptions'> & { collateralTypes: string[] }) | null;
  inputs: AbsPageInputs;
  index: IndexInfo;
  pool: {
    balance: number;
    originalBalance: number | null;
    factor: number | null;
    balanceDate: string | null;
    waRatePct: number | null;
    waRemainingTermMonths: number | null;
    loanCount: number | null;
    waLtvPct: number | null;
    waFico: number | null;
    waDscr: number | null;
    delinquent60Pct: number | null;
    projected: { interest: number; principal: number; defaulted: number; loss: number; lossPct: number | null; walYears: number | null };
  };
  lines: LineSummary[];
  /** The pool's collection months, for the chart and the grid; capped at 480. */
  months: CollateralMonth[];
  /** Every payment period of the run, past the As Of date or not. */
  periods: PaymentPeriod[];
  notes: NoteSummary[];
  equity: { id: string | null; name: string | null; notional: number | null; total: number; nextPayment: number | null };
  /** This security's class. */
  thisNote: NoteSummary | null;
  /** Every fund's position in this security: its share of the class and so of each payment. */
  held: {
    par: number;
    sharePct: number | null;
    fairValue: number;
    flows: FlowRow[];
    nextPayment: FlowRow | null;
    totals: { interest: number; principal: number; writedown: number; total: number };
    positions: HeldPosition[];
  };
  calledOn: string | null;
  /** First projected payment date, and how many fell on or before the As Of date. */
  firstPayment: string | null;
  pastPayments: number;
  assumptions: string[];
  flags: AbsFlag[];
}

const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const years = (from: string, to: string) => daysBetween(from, to) / 365;
const wavg = (pairs: Array<[number | null, number]>) => {
  const w = pairs.filter(([v]) => v != null);
  const total = sum(w.map(([, b]) => b));
  return total > 0 ? sum(w.map(([v, b]) => (v as number) * b)) / total : null;
};

export function rateLabelOfNote(n: Pick<NoteClass, 'residual' | 'fixed' | 'couponPct' | 'spreadBps'>): string {
  if (n.residual) return 'Residual';
  if (n.fixed) return n.couponPct != null ? `${n.couponPct.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}% fixed` : 'Fixed';
  return `SOFR + ${n.spreadBps ?? 0} bp`;
}

export function rateLabelOfLine(l: PoolLine): string {
  if (l.floating) return `SOFR + ${l.marginBps ?? 0} bp${l.indexFloorPct != null ? `, floor ${l.indexFloorPct}%` : ''}`;
  return `${(l.couponPct ?? 0).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}% fixed`;
}

/** WAL of principal payments, years from a date. */
function walOf(rows: Array<{ date: string; principal: number }>, from: string): number | null {
  const total = sum(rows.map((r) => r.principal));
  if (total <= 0.005) return null;
  return sum(rows.map((r) => r.principal * years(from, r.date))) / total;
}

/** Yield of flows bought at a price per 100 of a balance, settling on a date, with accrued from the last payment. */
export function yieldAtPrice(price: number | null, balance: number, settle: string, flows: Array<{ date: string; total: number }>, accrued = 0): number | null {
  if (price == null || balance <= 0 || !flows.length) return null;
  const dates = [settle, ...flows.map((f) => f.date)];
  const amounts = [-(price / 100 * balance + accrued), ...flows.map((f) => f.total)];
  const y = xirr(dates, amounts);
  return y == null ? null : y * 100;
}

/** The whole story for one security of a vehicle. */
export function buildAbsStructure(input: AbsInputs): AbsStructure {
  const { asOfDate, vehicle, page } = input;
  const empty = (reason: string): AbsStructure => ({
    ok: false, reason, asOfDate, vehicle: null, inputs: page, index: input.index,
    pool: { balance: 0, originalBalance: null, factor: null, balanceDate: null, waRatePct: null, waRemainingTermMonths: null, loanCount: null, waLtvPct: null, waFico: null, waDscr: null, delinquent60Pct: null, projected: { interest: 0, principal: 0, defaulted: 0, loss: 0, lossPct: null, walYears: null } },
    lines: [], months: [], periods: [], notes: [], equity: { id: null, name: null, notional: null, total: 0, nextPayment: null }, thisNote: null,
    held: { par: 0, sharePct: null, fairValue: 0, flows: [], nextPayment: null, totals: { interest: 0, principal: 0, writedown: 0, total: 0 }, positions: [] },
    calledOn: null, firstPayment: null, pastPayments: 0, assumptions: [], flags: [],
  });
  if (!vehicle) return empty('This security is not linked to a vehicle (SECURITY_ISSUER) that holds collateral.');
  if (!input.lines.length) return empty(`${vehicle.name} has no collateral pool lines on file at the As Of date.`);
  const shift = page.rateShiftBps ?? 0;
  const exerciseCall = page.exerciseCall ?? true;

  // ---------- collateral ----------
  const projections = input.lines.map((l) => projectLine(l, resolveAssumptions(l, vehicle.assumptions, page), input.indexAt, shift));
  const months = poolMonths(projections);
  const poolBalance = sum(input.lines.map((l) => l.balance));
  const poolOriginal = vehicle.originalPoolBalance ?? (input.lines.every((l) => l.originalBalance != null) ? sum(input.lines.map((l) => l.originalBalance as number)) : null);
  const balanceDate = input.lines.map((l) => l.balanceDate).sort()[0] ?? null;
  const lines: LineSummary[] = projections.map((p) => {
    const l = p.line;
    const a: LineAssumptions = p.assumptions;
    const balloon = sum(p.months.map((m) => m.balloon));
    const defaulted = sum(p.months.map((m) => m.defaulted));
    const loss = sum(p.months.map((m) => m.loss));
    return {
      id: l.id, name: l.name, type: l.type, typeLabel: COLLATERAL_LABEL[l.type], balance: l.balance, originalBalance: l.originalBalance,
      factor: l.originalBalance ? l.balance / l.originalBalance : null, sharePct: poolBalance > 0 ? (l.balance / poolBalance) * 100 : 0, balanceDate: l.balanceDate,
      rateLabel: rateLabelOfLine(l), ratePctNow: p.months[0]?.ratePct ?? (l.couponPct ?? 0), remainingTermMonths: l.remainingTermMonths, amortTermMonths: l.amortTermMonths,
      ioMonthsRemaining: l.ioMonthsRemaining, lockoutMonthsRemaining: l.lockoutMonthsRemaining, balloonPct: l.balance > 0 ? (balloon / l.balance) * 100 : null,
      loanCount: l.loanCount, ltvPct: l.ltvPct, fico: l.fico, dscr: l.dscr, propertyType: l.propertyType, delinquent60Pct: l.delinquent60Pct,
      assumptions: {
        cprPct: a.cprPct.value, cdrPct: a.cdrPct.value, severityPct: a.severityPct.value, recoveryLagMonths: a.recoveryLagMonths.value,
        from: { cprPct: a.cprPct.from, cdrPct: a.cdrPct.from, severityPct: a.severityPct.from, recoveryLagMonths: a.recoveryLagMonths.from },
      },
      projected: {
        interest: sum(p.months.map((m) => m.interest)), principal: sum(p.months.map((m) => m.scheduled + m.prepaid + m.recovered)), defaulted, loss,
        lossPct: l.balance > 0 ? (loss / l.balance) * 100 : 0,
        walYears: walOf(p.months.map((m) => ({ date: m.date, principal: m.scheduled + m.prepaid + m.recovered })), l.balanceDate),
        lastDate: p.months[p.months.length - 1]?.date ?? null,
      },
    };
  });

  // ---------- notes ----------
  const severity = wavg(lines.map((l) => [l.assumptions.severityPct, l.balance])) ?? 30;
  const terms: VehicleTerms = {
    frequencyMonths: vehicle.frequencyMonths, paymentDay: vehicle.paymentDay, servicingFeeBps: vehicle.servicingFeeBps, trusteeFeeBps: vehicle.trusteeFeeBps,
    principalPay: vehicle.principalPay, ocTriggerPct: vehicle.ocTriggerPct, cleanupCallPct: vehicle.cleanupCallPct, originalPoolBalance: poolOriginal,
    exerciseCall, poolSeverityPct: severity,
  };
  const run = runNoteWaterfall({ months, notes: input.notes, terms, indexAt: input.indexAt, shiftBps: shift });
  const periods = run.periods;
  const future = periods.filter((p) => p.date > asOfDate);
  const pastPayments = periods.length - future.length;
  const debt = input.notes.filter((n) => !n.residual).sort((a, b) => a.priority - b.priority);
  const residual = input.notes.find((n) => n.residual) ?? null;
  const notesTotal = sum(debt.map((n) => n.balance));
  const stackTotal = notesTotal + (residual ? Math.max(residual.balance, 0) : Math.max(0, poolBalance - notesTotal));

  const flowsOf = (n: NoteInput): FlowRow[] => {
    if (n.residual) {
      // The equity's notional does not amortize: it stands until the last payment.
      return future.map((p, i) => ({ date: p.date, interest: p.equity.interest, principal: p.equity.principal + p.equity.callProceeds, writedown: 0, total: p.equity.total, balance: i === future.length - 1 ? 0 : n.balance, ratePct: null }));
    }
    return future.map((p) => {
      const row = p.notes.find((x) => x.id === n.id);
      const interest = row?.interestPaid ?? 0;
      const principal = row?.principal ?? 0;
      return { date: p.date, interest, principal, writedown: row?.writedown ?? 0, total: interest + principal, balance: row?.end ?? 0, ratePct: row?.ratePct ?? null };
    });
  };
  const lastPaymentDate = (n: NoteInput) => n.balanceDate ?? null;
  const notes: NoteSummary[] = [...debt, ...(residual ? [residual] : [])].map((n) => {
    const flows = flowsOf(n);
    const paying = flows.filter((f) => f.total > 0.005);
    const junior = n.residual ? 0 : poolBalance - sum(debt.filter((x) => x.priority <= n.priority).map((x) => x.balance));
    const accrued = n.residual || !lastPaymentDate(n) || !flows[0] ? 0 : n.balance * (flows[0].ratePct ?? 0) / 100 * (n.fixed ? Math.max(0, daysBetween(lastPaymentDate(n) as string, asOfDate)) / 360 : Math.max(0, daysBetween(lastPaymentDate(n) as string, asOfDate)) / 360);
    return {
      id: n.id, code: n.code, name: n.name, priority: n.priority, residual: n.residual, isThis: n.id === input.securityId, rateLabel: rateLabelOfNote(n),
      ratePctNow: n.residual ? null : flows[0]?.ratePct ?? null, originalBalance: n.originalBalance, balance: n.balance,
      factor: n.originalBalance ? n.balance / n.originalBalance : null, rating: n.rating, legalFinal: n.legalFinal, deferrable: n.deferrable,
      creditEnhancementPct: n.residual || poolBalance <= 0 ? null : (junior / poolBalance) * 100,
      stackPct: stackTotal > 0 ? ((n.residual ? Math.max(n.balance, 0) : n.balance) / stackTotal) * 100 : null,
      price: n.price, nextPayment: flows[0] ?? null,
      totals: {
        interest: sum(flows.map((f) => f.interest)), principal: sum(flows.map((f) => f.principal)), writedown: sum(flows.map((f) => f.writedown)),
        deferred: n.residual ? 0 : sum(future.map((p) => p.notes.find((x) => x.id === n.id)?.deferred ?? 0)),
      },
      walYears: walOf(flows, asOfDate),
      finalDate: paying.length ? paying[paying.length - 1].date : null,
      yieldAtMarkPct: yieldAtPrice(n.price, n.balance, asOfDate, flows, accrued),
      flows,
    };
  });
  const thisNote = notes.find((n) => n.isThis) ?? null;

  // ---------- our holdings ----------
  const mine = input.holders.filter((h) => h.securityId === input.securityId);
  const classBalance = thisNote?.balance ?? 0;
  const shareOf = (par: number | null) => (par != null && classBalance > 0 ? par / classBalance : null);
  const scale = (rows: FlowRow[], s: number | null): FlowRow[] => rows.map((f) => ({ ...f, interest: f.interest * (s ?? 0), principal: f.principal * (s ?? 0), writedown: f.writedown * (s ?? 0), total: f.total * (s ?? 0), balance: f.balance * (s ?? 0) }));
  const live = mine.filter((h) => !h.hypothetical);
  const heldPar = sum(live.map((h) => h.par ?? 0));
  const heldShare = shareOf(heldPar);
  const heldFlows = thisNote ? scale(thisNote.flows, heldShare) : [];
  const positions: HeldPosition[] = mine.map((h) => {
    const s = shareOf(h.par);
    const flows = thisNote ? scale(thisNote.flows, s) : [];
    return {
      positionId: h.positionId, positionName: h.positionName, fundId: h.fundId, fundName: h.fundName, par: h.par, sharePct: s == null ? null : s * 100,
      fairValue: h.fairValue, hypothetical: h.hypothetical, nextPayment: flows[0] ?? null,
      totals: { interest: sum(flows.map((f) => f.interest)), principal: sum(flows.map((f) => f.principal)), total: sum(flows.map((f) => f.total)) },
    };
  });

  // ---------- pool summary ----------
  const allPrincipal = months.map((m) => ({ date: m.date, principal: m.scheduled + m.prepaid + m.recovered }));
  const projectedLoss = sum(months.map((m) => m.loss));
  const pool: AbsStructure['pool'] = {
    balance: poolBalance, originalBalance: poolOriginal, factor: poolOriginal ? poolBalance / poolOriginal : null, balanceDate,
    waRatePct: wavg(lines.map((l) => [l.ratePctNow, l.balance])), waRemainingTermMonths: wavg(lines.map((l) => [l.remainingTermMonths, l.balance])),
    loanCount: lines.some((l) => l.loanCount != null) ? sum(lines.map((l) => l.loanCount ?? 0)) : null,
    waLtvPct: wavg(lines.map((l) => [l.ltvPct, l.balance])), waFico: wavg(lines.map((l) => [l.fico, l.balance])), waDscr: wavg(lines.map((l) => [l.dscr, l.balance])),
    delinquent60Pct: wavg(lines.map((l) => [l.delinquent60Pct, l.balance])),
    projected: {
      interest: sum(months.map((m) => m.interest)), principal: sum(allPrincipal.map((m) => m.principal)), defaulted: sum(months.map((m) => m.defaulted)), loss: projectedLoss,
      lossPct: poolBalance > 0 ? (projectedLoss / poolBalance) * 100 : null, walYears: balanceDate ? walOf(allPrincipal, balanceDate) : null,
    },
  };

  // ---------- what the run assumed, and what to look at ----------
  const assumptions: string[] = [];
  assumptions.push(`Collateral projected monthly from its balance date (${balanceDate}); payments on day ${vehicle.paymentDay} of the month after each ${vehicle.frequencyMonths === 1 ? 'monthly' : `${vehicle.frequencyMonths}-month`} collection period, moved to the next business day (weekends only).`);
  if (input.lines.some((l) => l.floating) || input.notes.some((n) => !n.fixed && !n.residual)) {
    assumptions.push(input.index.from === 'CURVE' ? `SOFR from the forward curve ${input.index.label}${shift ? `, moved ${shift} bp` : ''}.` : input.index.from === 'FLAT' ? `SOFR held flat at ${input.index.nowPct?.toFixed(2)}% (${input.index.label})${shift ? `, moved ${shift} bp` : ''}.` : 'No SOFR curve or level on file: floating rates are the margin alone.');
  }
  for (const [k, word] of [['cprPct', 'CPR'], ['cdrPct', 'CDR'], ['severityPct', 'severity'], ['recoveryLagMonths', 'recovery lag']] as const) {
    const from = new Set(lines.map((l) => l.assumptions.from[k]));
    if (from.has('DEFAULT')) assumptions.push(`${word}: the collateral type's default where neither the page, the pool line nor the vehicle gives one (residential 10 CPR, 1 CDR, 30% severity, 12 months; commercial 5 CPR after lockout, 1.5 CDR, 35%, 18 months).`);
  }
  if (Object.values(vehicle.termsFrom).includes('DEFAULT')) {
    assumptions.push(`Vehicle terms not on file took defaults: ${Object.entries(vehicle.termsFrom).filter(([, v]) => v === 'DEFAULT').map(([k]) => k).join(', ')}.`);
  }
  if (vehicle.cleanupCallPct != null) assumptions.push(exerciseCall ? `Clean-up call taken as exercised when the pool is at or below ${vehicle.cleanupCallPct}% of its original balance${run.calledOn ? ` (${run.calledOn})` : ''}: performing loans sold at par, defaults at ${(100 - severity).toFixed(0)}%.` : 'Clean-up call not exercised: the pool runs off.');
  if (!residual && debt.length) assumptions.push('No equity class on file: what is left after the notes is shown as the equity line but belongs to no security.');

  const flags: AbsFlag[] = [];
  if (pastPayments > 0) flags.push({ severity: 'WARN', area: 'overview', text: `${pastPayments} projected ${pastPayments === 1 ? 'payment falls' : 'payments fall'} on or before the As Of date: the collateral balances on file (${balanceDate}) are older than the last payment. Load the latest remittance report.` });
  const firstFail = periods.find((p) => p.ocPass === false);
  if (firstFail) flags.push({ severity: firstFail.date <= (future[2]?.date ?? firstFail.date) ? 'HIGH' : 'WARN', area: 'structure', text: `The overcollateralization test fails on ${firstFail.date} in this run (${firstFail.ocRatioPct?.toFixed(1)}% against ${vehicle.ocTriggerPct}%): excess interest pays down the senior notes and principal turns sequential.` });
  for (const n of notes) {
    if (n.totals.writedown > 0.5) flags.push({ severity: n.isThis ? 'HIGH' : 'WARN', area: 'structure', text: `${n.name} is written down ${Math.round(n.totals.writedown).toLocaleString('en-US')} in this run: the losses reach it.` });
    if (n.totals.deferred > 0.5) flags.push({ severity: n.isThis ? 'WARN' : 'INFO', area: 'structure', text: `${n.name} defers ${Math.round(n.totals.deferred).toLocaleString('en-US')} of interest in this run (capitalized).` });
  }
  if ((pool.delinquent60Pct ?? 0) >= 3) flags.push({ severity: 'WARN', area: 'collateral', text: `${pool.delinquent60Pct?.toFixed(1)}% of the pool is 60+ days delinquent.` });
  if (thisNote && !mine.length) flags.push({ severity: 'INFO', area: 'cashflows', text: 'No fund holds this class at the As Of date: the cash flows are the whole class\'s.' });
  if (thisNote && heldShare != null && heldShare > 1.0001) flags.push({ severity: 'HIGH', area: 'cashflows', text: `Positions hold ${(heldShare * 100).toFixed(1)}% of the class's balance: the par held or the class balance on file is wrong.` });

  const order = { HIGH: 0, WARN: 1, INFO: 2 } as const;
  flags.sort((a, b) => order[a.severity] - order[b.severity]);
  const { assumptions: _a, ...vehicleOut } = vehicle;
  void _a;
  return {
    ok: true, reason: null, asOfDate,
    vehicle: { ...vehicleOut, collateralTypes: [...new Set(lines.map((l) => l.typeLabel))] },
    inputs: { ...page, exerciseCall }, index: input.index, pool, lines, months: months.slice(0, 480), periods, notes,
    equity: {
      id: residual?.id ?? null, name: residual?.name ?? null, notional: residual?.balance ?? null,
      total: sum(future.map((p) => p.equity.total)), nextPayment: future[0]?.equity.total ?? null,
    },
    thisNote,
    held: {
      par: heldPar, sharePct: heldShare == null ? null : heldShare * 100, fairValue: sum(live.map((h) => h.fairValue ?? 0)), flows: heldFlows, nextPayment: heldFlows[0] ?? null,
      totals: { interest: sum(heldFlows.map((f) => f.interest)), principal: sum(heldFlows.map((f) => f.principal)), writedown: sum(heldFlows.map((f) => f.writedown)), total: sum(heldFlows.map((f) => f.total)) },
      positions,
    },
    calledOn: run.calledOn, firstPayment: periods[0]?.date ?? null, pastPayments, assumptions, flags,
  };
}
