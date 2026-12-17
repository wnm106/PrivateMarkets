/**
 * Loads one note of a structured vehicle for `absStructure` (see abs/structure.ts for what is worked
 * out from it), at the caller's As Of and Knowledge dates, through the shared readers only.
 *
 *   the note (SECURITY) -> its vehicle (SECURITY_ISSUER) -> the vehicle's other classes (the same link)
 *                                                        -> its collateral pool lines (ACP_ISSUER)
 *   each class -> its positions (POSITION_SECURITY) -> their funds (POSITION_FUND)
 *   the SOFR forward curve (FORWARD_CURVE / CURVE_FORWARD_RATE), as the cashflow engine reads it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadSecurityTermRecords } from './cashflow-engine-store';
import { findCurve, forwardAt } from './cashflow-engine/rates';
import { asOfDate, knowledgeInstant, links, loadEntities, numeric, read, text, type ValueRow } from './fund-surface';
import { defsFor, inChunks, values } from './performance-store';
import { COLLATERAL_TYPES, type CollateralType, type PoolLine } from './abs/collateral';
import { buildAbsStructure, NO_PAGE_INPUTS, type AbsPageInputs, type AbsStructure, type HolderInput, type IndexInfo, type NoteInput, type VehicleInput } from './abs/structure';
import type { PrincipalPay } from './abs/waterfall';

const REL = { issuer: 'SECURITY_ISSUER', pool: 'ACP_ISSUER', position: 'POSITION_SECURITY', positionFund: 'POSITION_FUND' } as const;

/** The attribute each field is read from. The surface binds each value it shows to the same code. */
export const ABS_ATTR = {
  vehicle: {
    kind: 'ABS_VEHICLE_TYPE', closing: 'ABS_CLOSING_DATE', frequency: 'ABS_PAYMENT_FREQUENCY', paymentDay: 'ABS_PAYMENT_DAY', principalPay: 'ABS_PRINCIPAL_PAY',
    servicingFee: 'ABS_SERVICING_FEE_BPS', trusteeFee: 'ABS_TRUSTEE_FEE_BPS', ocTrigger: 'ABS_OC_TRIGGER_PCT', cleanupCall: 'ABS_CLEANUP_CALL_PCT',
    originalPool: 'ABS_ORIGINAL_POOL_BALANCE', cpr: 'ABS_CPR_PCT', cdr: 'ABS_CDR_PCT', severity: 'ABS_SEVERITY_PCT', lag: 'ABS_RECOVERY_LAG_MONTHS',
    servicer: 'ABS_SERVICER', trustee: 'ABS_TRUSTEE', currency: 'CURRENCY',
  },
  note: {
    priority: 'ABS_CLASS_PRIORITY', residual: 'ABS_IS_RESIDUAL', deferrable: 'ABS_INTEREST_DEFERRABLE', floor: 'ABS_INDEX_FLOOR_PCT', balanceDate: 'ABS_BALANCE_DATE',
    balance: 'CURRENT_OUTSTANDING_AMOUNT', original: 'ORIGINAL_PRINCIPAL_AMOUNT', coupon: 'COUPON_RATE', spread: 'SPREAD_BPS', fixed: 'IS_FIXED_RATE',
    maturity: 'MATURITY_DATE', price: 'PRICE', sp: 'CLO_SP_FACILITY_RATING', moodys: 'CLO_MOODYS_FACILITY_RATING', fitch: 'CLO_FITCH_FACILITY_RATING',
  },
  line: {
    type: 'ACP_COLLATERAL_TYPE', propertyType: 'ACP_PROPERTY_TYPE', loans: 'ACP_LOAN_COUNT', balanceDate: 'ACP_BALANCE_DATE', balance: 'ACP_CURRENT_BALANCE',
    original: 'ACP_ORIGINAL_BALANCE', floating: 'ACP_IS_FLOATING', coupon: 'ACP_GROSS_COUPON_PCT', margin: 'ACP_MARGIN_BPS', floor: 'ACP_INDEX_FLOOR_PCT',
    term: 'ACP_REMAINING_TERM_MONTHS', amort: 'ACP_AMORT_TERM_MONTHS', io: 'ACP_IO_MONTHS_REMAINING', lockout: 'ACP_LOCKOUT_MONTHS_REMAINING',
    ltv: 'ACP_WA_LTV_PCT', fico: 'ACP_WA_FICO', dscr: 'ACP_WA_DSCR', dq60: 'ACP_DELINQUENT_60_PCT', cpr: 'ACP_CPR_PCT', cdr: 'ACP_CDR_PCT', severity: 'ACP_SEVERITY_PCT', lag: 'ACP_RECOVERY_LAG_MONTHS',
  },
  position: { par: 'FUNDED_PAR_AMOUNT', price: ['FAIR_MARKET_PRICE', 'POSITION_MARK'], fairValue: ['MARKET_VALUE', 'CURRENT_VALUE'], hypothetical: 'POSITION_IS_HYPOTHETICAL' },
} as const;

/** What the vehicle pays on when its record does not say. */
export const VEHICLE_DEFAULTS = { frequencyMonths: 1, paymentDay: 25, servicingFeeBps: 25, trusteeFeeBps: 2, principalPay: 'SEQUENTIAL' as PrincipalPay };
/** SOFR held flat when no curve is loaded, percent. */
export const FLAT_SOFR_PCT = 4.3;

const day = (row: ValueRow | undefined) => { const t = text(row); return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null; };
const bool = (row: ValueRow | undefined) => { const t = text(row).toLowerCase(); return t ? /^(true|t|1|yes|y)$/.test(t) : null; };
const str = (row: ValueRow | undefined) => text(row) || null;

/** Page inputs from the query's JSON: numbers only, anything else ignored. */
export function pageInputs(raw: Record<string, unknown> | null | undefined): AbsPageInputs {
  const n = (k: string) => { const v = raw?.[k]; const x = typeof v === 'string' ? Number(v) : v; return typeof x === 'number' && Number.isFinite(x) ? x : null; };
  const call = raw?.exerciseCall;
  return {
    cprPct: n('cprPct'), cdrPct: n('cdrPct'), severityPct: n('severityPct'), recoveryLagMonths: n('recoveryLagMonths'), rateShiftBps: n('rateShiftBps'),
    exerciseCall: typeof call === 'boolean' ? call : call === 'false' ? false : call === 'true' ? true : null,
  };
}

export async function loadAbsStructure(
  supabase: SupabaseClient,
  args: { securityId: string; asOfDate?: string | null; knowledgeDate?: string | null; assumptions?: Record<string, unknown> | null },
): Promise<AbsStructure> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const page = args.assumptions ? pageInputs(args.assumptions) : NO_PAGE_INPUTS;
  const none: IndexInfo = { from: 'NONE', label: 'none', nowPct: null };

  // ---------- the vehicle, its classes and its collateral ----------
  const issuerRels = await links(supabase, REL.issuer, 'parent_entity_id', [args.securityId], ...tie);
  const vehicleId = issuerRels[0]?.child_entity_id ?? null;
  if (!vehicleId) return buildAbsStructure({ asOfDate: asOf, securityId: args.securityId, vehicle: null, lines: [], notes: [], holders: [], index: none, indexAt: () => 0, page });
  const [classRels, poolRels] = await Promise.all([
    links(supabase, REL.issuer, 'child_entity_id', [vehicleId], ...tie),
    links(supabase, REL.pool, 'child_entity_id', [vehicleId], ...tie),
  ]);
  const classIds = [...new Set([args.securityId, ...classRels.map((r) => r.parent_entity_id)])];
  const lineIds = [...new Set(poolRels.map((r) => r.parent_entity_id))];
  const V = ABS_ATTR.vehicle;
  const N = ABS_ATTR.note;
  const L = ABS_ATTR.line;
  const P = ABS_ATTR.position;
  const defs = await defsFor(supabase, [...new Set([...Object.values(V), ...Object.values(N), ...Object.values(L), P.par, ...P.price, ...P.fairValue, P.hypothetical])]);
  const pick = (codes: readonly string[]) => new Map([...defs].filter(([code]) => codes.includes(code)));

  const [named, vehicleValues, classValues, lineValues, positionRels, curveRecords] = await Promise.all([
    loadEntities(supabase, [vehicleId, ...classIds, ...lineIds]),
    values(supabase, [vehicleId], pick(Object.values(V)), ...tie),
    values(supabase, classIds, pick(Object.values(N)), ...tie),
    values(supabase, lineIds, pick(Object.values(L)), ...tie),
    inChunks(classIds, 200, (chunk) => links(supabase, REL.position, 'child_entity_id', chunk, ...tie)),
    loadSecurityTermRecords(supabase, { securityIds: [], asOf, knowledge: args.knowledgeDate ? knowledge : null }).catch(() => ({ curves: [] })),
  ]);
  const nameOf = new Map(named.map((e) => [e.id, e]));
  // A class or pool line is named after its vehicle on the record ("Trust 2025-1 Class A", "Trust 2025-1: Office loans"); inside the vehicle the short name reads.
  const vehicleName = nameOf.get(vehicleId)?.entity_name ?? '';
  const within = (id: string) => {
    const full = nameOf.get(id)?.entity_name ?? id;
    if (!vehicleName || !full.startsWith(vehicleName)) return full;
    const rest = full.slice(vehicleName.length).replace(/^[\s:,-]+/, '');
    return rest || full;
  };
  const vv = (code: string) => read(vehicleValues, vehicleId, defs.get(code));

  // A class is one of the vehicle's notes only when it says where it is paid (a priority) or that it is the residual.
  const isClass = (id: string) => numeric(read(classValues, id, defs.get(N.priority))) != null || bool(read(classValues, id, defs.get(N.residual))) === true;
  const notes: NoteInput[] = classIds.filter(isClass).map((id) => {
    const cv = (code: string) => read(classValues, id, defs.get(code));
    const residual = bool(cv(N.residual)) === true;
    const spread = numeric(cv(N.spread));
    const fixedFlag = bool(cv(N.fixed));
    const balance = numeric(cv(N.balance)) ?? numeric(cv(N.original)) ?? 0;
    return {
      id, code: nameOf.get(id)?.entity_code ?? id, name: within(id), priority: numeric(cv(N.priority)) ?? (residual ? 99 : 50), residual,
      fixed: residual ? true : fixedFlag ?? spread == null, couponPct: numeric(cv(N.coupon)), spreadBps: spread, indexFloorPct: numeric(cv(N.floor)),
      originalBalance: numeric(cv(N.original)), balance, balanceDate: day(cv(N.balanceDate)), deferrable: bool(cv(N.deferrable)) === true,
      legalFinal: day(cv(N.maturity)), rating: str(cv(N.sp)) ?? str(cv(N.moodys)) ?? str(cv(N.fitch)), price: numeric(cv(N.price)),
    };
  });

  const lines: PoolLine[] = lineIds.map((id) => {
    const lv = (code: string) => read(lineValues, id, defs.get(code));
    const typeRaw = text(lv(L.type)).toUpperCase();
    const type: CollateralType = (COLLATERAL_TYPES as readonly string[]).includes(typeRaw) ? (typeRaw as CollateralType) : /COMM|CRE|CMBS/.test(typeRaw) ? 'COMMERCIAL_MORTGAGE' : 'RESIDENTIAL_MORTGAGE';
    return {
      id, name: within(id), type, balance: numeric(lv(L.balance)) ?? 0, originalBalance: numeric(lv(L.original)), balanceDate: day(lv(L.balanceDate)) ?? asOf,
      couponPct: numeric(lv(L.coupon)), floating: bool(lv(L.floating)) === true, marginBps: numeric(lv(L.margin)), indexFloorPct: numeric(lv(L.floor)),
      remainingTermMonths: numeric(lv(L.term)) ?? (type === 'COMMERCIAL_MORTGAGE' ? 84 : 300), amortTermMonths: numeric(lv(L.amort)),
      ioMonthsRemaining: numeric(lv(L.io)) ?? 0, lockoutMonthsRemaining: numeric(lv(L.lockout)) ?? 0, loanCount: numeric(lv(L.loans)),
      ltvPct: numeric(lv(L.ltv)), fico: numeric(lv(L.fico)), dscr: numeric(lv(L.dscr)), propertyType: str(lv(L.propertyType)), delinquent60Pct: numeric(lv(L.dq60)),
      cprPct: numeric(lv(L.cpr)), cdrPct: numeric(lv(L.cdr)), severityPct: numeric(lv(L.severity)), recoveryLagMonths: numeric(lv(L.lag)),
    };
  }).filter((l) => l.balance > 0);

  const termsFrom: Record<string, 'RECORD' | 'DEFAULT'> = {};
  const termOr = <T>(label: string, readIt: () => T | null, fallback: T): T => {
    const got = readIt();
    termsFrom[label] = got == null ? 'DEFAULT' : 'RECORD';
    return got ?? fallback;
  };
  const freq = text(vv(V.frequency)).toUpperCase();
  const vehicle: VehicleInput = {
    id: vehicleId, code: nameOf.get(vehicleId)?.entity_code ?? vehicleId, name: nameOf.get(vehicleId)?.entity_name ?? 'Vehicle', kind: str(vv(V.kind)),
    currency: str(vv(V.currency)), closingDate: day(vv(V.closing)),
    frequencyMonths: termOr('payment frequency', () => (freq ? (freq.startsWith('Q') ? 3 : freq.startsWith('S') ? 6 : 1) : null), VEHICLE_DEFAULTS.frequencyMonths),
    paymentDay: termOr('payment day', () => numeric(vv(V.paymentDay)), VEHICLE_DEFAULTS.paymentDay),
    servicingFeeBps: termOr('servicing fee', () => numeric(vv(V.servicingFee)), VEHICLE_DEFAULTS.servicingFeeBps),
    trusteeFeeBps: termOr('trustee fee', () => numeric(vv(V.trusteeFee)), VEHICLE_DEFAULTS.trusteeFeeBps),
    principalPay: termOr('principal paid', () => { const t = text(vv(V.principalPay)).toUpperCase(); return t ? (t.startsWith('PRO') ? 'PRO_RATA' : 'SEQUENTIAL') : null; }, VEHICLE_DEFAULTS.principalPay),
    ocTriggerPct: numeric(vv(V.ocTrigger)), cleanupCallPct: numeric(vv(V.cleanupCall)), originalPoolBalance: numeric(vv(V.originalPool)),
    assumptions: { cprPct: numeric(vv(V.cpr)), cdrPct: numeric(vv(V.cdr)), severityPct: numeric(vv(V.severity)), recoveryLagMonths: numeric(vv(V.lag)) },
    termsFrom,
  };

  // ---------- who holds each class ----------
  const positionIds = [...new Set(positionRels.map((r) => r.parent_entity_id))];
  const [fundRels, positionValues] = await Promise.all([
    inChunks(positionIds, 500, (chunk) => links(supabase, REL.positionFund, 'parent_entity_id', chunk, ...tie)),
    values(supabase, positionIds, pick([P.par, ...P.price, ...P.fairValue, P.hypothetical]), ...tie),
  ]);
  const fundOf = new Map(fundRels.map((r) => [r.parent_entity_id, r.child_entity_id]));
  const fundsNamed = await loadEntities(supabase, [...new Set([...fundOf.values(), ...positionIds])]);
  const named2 = new Map(fundsNamed.map((e) => [e.id, e]));
  const first = (id: string, codes: readonly string[]) => { for (const c of codes) { const n = numeric(read(positionValues, id, defs.get(c))); if (n != null) return n; } return null; };
  const holders: HolderInput[] = positionRels.map((r) => {
    const id = r.parent_entity_id;
    const fundId = fundOf.get(id) ?? null;
    return {
      positionId: id, positionName: named2.get(id)?.entity_name ?? id, fundId, fundName: fundId ? named2.get(fundId)?.entity_name ?? 'Fund' : 'No fund', securityId: r.child_entity_id,
      par: numeric(read(positionValues, id, defs.get(P.par))), price: first(id, P.price), fairValue: first(id, P.fairValue),
      hypothetical: bool(read(positionValues, id, defs.get(P.hypothetical))) === true,
    };
  });

  // ---------- SOFR ----------
  const currency = vehicle.currency || 'USD';
  const curve = findCurve(curveRecords.curves, 'TERM_SOFR_1M', currency) ?? findCurve(curveRecords.curves, 'SOFR', currency);
  const index: IndexInfo = curve ? { from: 'CURVE', label: curve.name, nowPct: forwardAt(curve, asOf).rate * 100 } : { from: 'FLAT', label: 'no SOFR curve on file; the platform\'s flat level', nowPct: FLAT_SOFR_PCT };
  const indexAt = curve ? (date: string) => forwardAt(curve, date).rate : () => FLAT_SOFR_PCT / 100;

  return buildAbsStructure({ asOfDate: asOf, securityId: args.securityId, vehicle, lines, notes, holders, index, indexAt, page });
}
