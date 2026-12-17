/**
 * One class of an asset-backed vehicle through the public GraphQL schema (`absStructure`), with the
 * user's As Of and Knowledge dates and the assumptions changed on the page. Every figure is worked
 * out by the platform (packages/graphql/src/lib/abs/): the vehicle's collateral projected month by
 * month and stepped down its note stack. The surface only arranges what comes back. The types
 * mirror that module's JSON.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';

export type CollateralType = 'RESIDENTIAL_MORTGAGE' | 'COMMERCIAL_MORTGAGE';
export type AssumptionFrom = 'PAGE' | 'LINE' | 'VEHICLE' | 'DEFAULT';
export type AssumptionKey = 'cprPct' | 'cdrPct' | 'severityPct' | 'recoveryLagMonths';

export interface AbsInputs {
  cprPct: number | null;
  cdrPct: number | null;
  severityPct: number | null;
  recoveryLagMonths: number | null;
  rateShiftBps: number | null;
  exerciseCall: boolean | null;
}

export interface CollateralMonth {
  date: string; month: number; begin: number; defaulted: number; interest: number; scheduled: number; prepaid: number; balloon: number;
  recovered: number; loss: number; end: number; ratePct: number;
}

export interface LineSummary {
  id: string; name: string; type: CollateralType; typeLabel: string; balance: number; originalBalance: number | null; factor: number | null; sharePct: number;
  balanceDate: string; rateLabel: string; ratePctNow: number; remainingTermMonths: number; amortTermMonths: number | null; ioMonthsRemaining: number;
  lockoutMonthsRemaining: number; balloonPct: number | null; loanCount: number | null; ltvPct: number | null; fico: number | null; dscr: number | null;
  propertyType: string | null; delinquent60Pct: number | null;
  assumptions: { cprPct: number; cdrPct: number; severityPct: number; recoveryLagMonths: number; from: Record<AssumptionKey, AssumptionFrom> };
  projected: { interest: number; principal: number; defaulted: number; loss: number; lossPct: number; walYears: number | null; lastDate: string | null };
}

export interface NotePeriod {
  id: string; begin: number; ratePct: number; interestDue: number; interestPaid: number; interestFromPrincipal: number; deferred: number; principal: number; writedown: number; end: number;
}

export interface PaymentPeriod {
  index: number; date: string; collectionStart: string; collectionEnd: string; accrualDays: number;
  pool: { begin: number; interest: number; scheduled: number; prepaid: number; balloon: number; recovered: number; defaulted: number; loss: number; end: number; pendingDefaults: number; ratePct: number };
  fees: { servicing: number; trustee: number; shortfall: number };
  interestAvailable: number; principalAvailable: number; notes: NotePeriod[]; ocCure: number; lossCure: number;
  equity: { interest: number; principal: number; callProceeds: number; total: number };
  ocRatioPct: number | null; ocPass: boolean | null; sequential: boolean; called: boolean;
}

export interface FlowRow { date: string; interest: number; principal: number; writedown: number; total: number; balance: number; ratePct: number | null }

export interface NoteSummary {
  id: string; code: string; name: string; priority: number; residual: boolean; isThis: boolean; rateLabel: string; ratePctNow: number | null;
  originalBalance: number | null; balance: number; factor: number | null; rating: string | null; legalFinal: string | null; deferrable: boolean;
  creditEnhancementPct: number | null; stackPct: number | null; price: number | null; nextPayment: FlowRow | null;
  totals: { interest: number; principal: number; writedown: number; deferred: number }; walYears: number | null; finalDate: string | null; yieldAtMarkPct: number | null;
  flows: FlowRow[];
}

export interface HeldPosition {
  positionId: string; positionName: string; fundId: string | null; fundName: string; par: number | null; sharePct: number | null; fairValue: number | null;
  hypothetical: boolean; nextPayment: FlowRow | null; totals: { interest: number; principal: number; total: number };
}

export interface AbsFlag { severity: 'HIGH' | 'WARN' | 'INFO'; area: 'overview' | 'collateral' | 'structure' | 'cashflows'; text: string }

export interface AbsVehicle {
  id: string; code: string; name: string; kind: string | null; currency: string | null; closingDate: string | null; frequencyMonths: number; paymentDay: number;
  servicingFeeBps: number; trusteeFeeBps: number; principalPay: 'SEQUENTIAL' | 'PRO_RATA'; ocTriggerPct: number | null; cleanupCallPct: number | null;
  originalPoolBalance: number | null; termsFrom: Record<string, 'RECORD' | 'DEFAULT'>; collateralTypes: string[];
}

export interface AbsStructure {
  ok: boolean;
  reason: string | null;
  asOfDate: string;
  vehicle: AbsVehicle | null;
  inputs: AbsInputs;
  index: { from: 'CURVE' | 'FLAT' | 'NONE'; label: string; nowPct: number | null };
  pool: {
    balance: number; originalBalance: number | null; factor: number | null; balanceDate: string | null; waRatePct: number | null; waRemainingTermMonths: number | null;
    loanCount: number | null; waLtvPct: number | null; waFico: number | null; waDscr: number | null; delinquent60Pct: number | null;
    projected: { interest: number; principal: number; defaulted: number; loss: number; lossPct: number | null; walYears: number | null };
  };
  lines: LineSummary[];
  months: CollateralMonth[];
  periods: PaymentPeriod[];
  notes: NoteSummary[];
  equity: { id: string | null; name: string | null; notional: number | null; total: number; nextPayment: number | null };
  thisNote: NoteSummary | null;
  held: {
    par: number; sharePct: number | null; fairValue: number; flows: FlowRow[]; nextPayment: FlowRow | null;
    totals: { interest: number; principal: number; writedown: number; total: number }; positions: HeldPosition[];
  };
  calledOn: string | null;
  firstPayment: string | null;
  pastPayments: number;
  assumptions: string[];
  flags: AbsFlag[];
}

/** The attribute each field is read from (packages/graphql/src/lib/abs-structure-store.ts ABS_ATTR). */
export const ABS_ATTR = {
  vehicle: {
    kind: 'ABS_VEHICLE_TYPE', closing: 'ABS_CLOSING_DATE', frequency: 'ABS_PAYMENT_FREQUENCY', paymentDay: 'ABS_PAYMENT_DAY', principalPay: 'ABS_PRINCIPAL_PAY',
    servicingFee: 'ABS_SERVICING_FEE_BPS', trusteeFee: 'ABS_TRUSTEE_FEE_BPS', ocTrigger: 'ABS_OC_TRIGGER_PCT', cleanupCall: 'ABS_CLEANUP_CALL_PCT',
    originalPool: 'ABS_ORIGINAL_POOL_BALANCE', cpr: 'ABS_CPR_PCT', cdr: 'ABS_CDR_PCT', severity: 'ABS_SEVERITY_PCT', lag: 'ABS_RECOVERY_LAG_MONTHS',
  },
  note: {
    priority: 'ABS_CLASS_PRIORITY', residual: 'ABS_IS_RESIDUAL', deferrable: 'ABS_INTEREST_DEFERRABLE', floor: 'ABS_INDEX_FLOOR_PCT', balanceDate: 'ABS_BALANCE_DATE',
    balance: 'CURRENT_OUTSTANDING_AMOUNT', original: 'ORIGINAL_PRINCIPAL_AMOUNT', coupon: 'COUPON_RATE', spread: 'SPREAD_BPS', maturity: 'MATURITY_DATE', price: 'PRICE', rating: 'CLO_SP_FACILITY_RATING',
  },
  line: {
    type: 'ACP_COLLATERAL_TYPE', propertyType: 'ACP_PROPERTY_TYPE', loans: 'ACP_LOAN_COUNT', balanceDate: 'ACP_BALANCE_DATE', balance: 'ACP_CURRENT_BALANCE',
    original: 'ACP_ORIGINAL_BALANCE', coupon: 'ACP_GROSS_COUPON_PCT', margin: 'ACP_MARGIN_BPS', floor: 'ACP_INDEX_FLOOR_PCT', term: 'ACP_REMAINING_TERM_MONTHS',
    amort: 'ACP_AMORT_TERM_MONTHS', io: 'ACP_IO_MONTHS_REMAINING', lockout: 'ACP_LOCKOUT_MONTHS_REMAINING', ltv: 'ACP_WA_LTV_PCT', fico: 'ACP_WA_FICO',
    dscr: 'ACP_WA_DSCR', dq60: 'ACP_DELINQUENT_60_PCT', cpr: 'ACP_CPR_PCT', cdr: 'ACP_CDR_PCT', severity: 'ACP_SEVERITY_PCT', lag: 'ACP_RECOVERY_LAG_MONTHS',
  },
  position: { par: 'FUNDED_PAR_AMOUNT' },
} as const;

const ABS = `query AbsStructure($securityId: ID!, $asOfDate: Date, $knowledgeDate: DateTime, $assumptions: JSON) {
  absStructure(securityId: $securityId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, assumptions: $assumptions)
}`;

/** Project the vehicle and step it down the notes, at the user's dates and with the inputs given. Nothing is saved. */
export async function loadAbs(
  host: Pick<SurfaceHost, 'query' | 'asOfDate' | 'knowledgeDate'>,
  securityId: string,
  inputs: Partial<AbsInputs> | null,
): Promise<{ abs: AbsStructure | null; error: string | null }> {
  const r = await host.query<{ absStructure: AbsStructure }>(ABS, { securityId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate), assumptions: inputs && Object.keys(inputs).length ? inputs : null }, 'network-only');
  if (r.error) return { abs: null, error: r.error.message };
  return r.data?.absStructure ? { abs: r.data.absStructure, error: null } : { abs: null, error: 'Nothing came back.' };
}
