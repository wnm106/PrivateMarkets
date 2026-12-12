/**
 * A deal's tranches through the engine: resolve each tranche's terms from its own records,
 * project the facility, and take the position's share. The Servicing tab, the Performance tab
 * and the stored performance model all call this one function, so they cannot disagree.
 */

import { aalPieceOf, aalRulesOf, distribute, PIECE_LABELS } from './distribute';
import { monthlySchedule, type PositionPart, type Schedule, type ScheduleInput } from './monthly';
import { projectInstrument, type Projection } from './project';
import { numberOf, resolveTerms, text, type TermRecord } from './terms';
import type { Curve, CurvePoint, InstrumentTerms, MarketData } from './types';

/** A record with the id of the record it sits under (the security for a contract, the curve for a rate). */
export interface ChildRecord extends TermRecord {
  parentId: string | null;
}

export interface DealCashflowRecords {
  deal: TermRecord | null;
  /** DEAL_TRANCHE records, for terms the allocation face does not carry. */
  tranches: TermRecord[];
  securities: TermRecord[];
  contracts: ChildRecord[];
  schedule: ChildRecord[];
  curves: TermRecord[];
  forwardRates: ChildRecord[];
}

export const EMPTY_RECORDS: DealCashflowRecords = {
  deal: null, tranches: [], securities: [], contracts: [], schedule: [], curves: [], forwardRates: [],
};

export interface DealTrancheFace {
  id: string;
  name: string;
  size: number;
  holdPct: number;
  pricing?: string | null;
  unfunded: boolean;
  securityId?: string | null;
}

export interface TrancheProjection {
  tranche: DealTrancheFace;
  terms: InstrumentTerms | null;
  projection: Projection | null;
  /** Our share of the facility. */
  share: number;
  /** Our par: share times the facility size. */
  held: number;
}

/** The position's share of a facility: its allocation over the size, else the hold percent. */
export function positionShare(input: { size: number; held: number; holdPct: number }): number {
  if (input.size > 0 && input.held > 0) return input.held / input.size;
  if (input.holdPct > 0) return input.holdPct / 100;
  return 0;
}

/** Forward curves from their records: each FORWARD_RATE under its FORWARD_CURVE. */
export function curvesFrom(curves: TermRecord[], rates: ChildRecord[]): Curve[] {
  return curves.map((curve) => {
    const points: CurvePoint[] = rates
      .filter((rate) => rate.parentId === curve.id)
      .map((rate): CurvePoint | null => {
        const value = numberOf(rate.attributes.FORWARD_RATE_VALUE);
        const start = text(rate.attributes.FORWARD_START_DATE).slice(0, 10);
        return value == null || !start ? null : {
          id: rate.id,
          start,
          end: text(rate.attributes.FORWARD_MATURITY_DATE).slice(0, 10) || null,
          tenor: text(rate.attributes.FORWARD_TENOR),
          rate: value / 100,
        };
      })
      .filter((point): point is CurvePoint => Boolean(point));
    return {
      id: curve.id,
      name: text(curve.attributes.CURVE_NAME) || curve.name || 'Forward curve',
      index: text(curve.attributes.CURVE_INDEX),
      currency: text(curve.attributes.CURVE_CURRENCY),
      asOf: text(curve.attributes.CURVE_AS_OF_DATE).slice(0, 10) || null,
      points,
    };
  });
}

/** Project every tranche of a deal at facility level and take the position's share of each. */
export function projectDealTranches(input: {
  closeDate: string | null | undefined;
  tranches: DealTrancheFace[];
  /** Our allocation in each tranche, by tranche id. */
  held: (trancheId: string) => number;
  records: DealCashflowRecords;
}): TrancheProjection[] {
  const { records } = input;
  const curves = curvesFrom(records.curves, records.forwardRates);
  return input.tranches.map((tranche) => {
    const own = records.tranches.find((row) => row.id === tranche.id);
    // The allocation's face wins for size, pricing and funding: it is what the grid edits.
    const trancheRecord: TermRecord = {
      id: tranche.id,
      name: tranche.name,
      attributes: {
        ...(own?.attributes || {}),
        TRANCHE_SIZE: tranche.size,
        TRANCHE_PRICING: tranche.pricing ?? own?.attributes.TRANCHE_PRICING ?? '',
        TRANCHE_IS_UNFUNDED: tranche.unfunded,
      },
    };
    const security = tranche.securityId ? records.securities.find((row) => row.id === tranche.securityId) || null : null;
    const { terms, flat } = resolveTerms({
      instrumentId: tranche.id,
      name: tranche.name,
      startDate: input.closeDate || null,
      tranche: trancheRecord,
      security,
      contracts: tranche.securityId ? records.contracts.filter((row) => row.parentId === tranche.securityId) : [],
      schedule: tranche.securityId ? records.schedule.filter((row) => row.parentId === tranche.securityId) : [],
      deal: records.deal,
    });
    const heldAmount = input.held(tranche.id);
    const market: MarketData = { curves, flat };
    const whole = terms ? projectInstrument(terms, market) : null;
    // A tranche that is one piece of a loan split by an agreement among lenders: the loan is projected
    // once and split, and the tranche is its piece. The share is of the piece.
    const piece = aalPieceOf(own?.attributes.TRANCHE_AAL_PIECE);
    const rules = piece ? aalRulesOf(security) : null;
    const split = whole && piece && rules ? distribute(whole, rules) : null;
    const projection = split && piece ? { ...split[piece === 'FIRST_OUT' ? 'firstOut' : 'lastOut'], checks: [...split[piece === 'FIRST_OUT' ? 'firstOut' : 'lastOut'].checks, ...split.checks] } : whole;
    const size = projection?.terms.commitment || tranche.size;
    const share = positionShare({ size, held: heldAmount, holdPct: tranche.holdPct });
    if (piece && !rules && projection) projection.assumptions.push(`The tranche is the ${PIECE_LABELS[piece]}, but its security has no first-out share on file: projected as the whole loan.`);
    return { tranche, terms: projection?.terms || terms, projection, share, held: size * share };
  });
}

/** The monthly roll-forward of the picked tranches at our share. */
export function positionSchedule(
  projections: TrancheProjection[],
  input: { closeDate: string | null | undefined; asOfDate: string; funded: boolean; months?: number } & Pick<ScheduleInput, 'recorded' | 'showFrom'>,
): Schedule | null {
  if (!input.closeDate) return null;
  const parts: PositionPart[] = projections
    .filter((row) => row.projection && row.share > 0)
    .map((row) => ({ projection: row.projection as Projection, share: row.share, label: row.tranche.name, key: row.tranche.id }));
  if (!parts.length) return null;
  return monthlySchedule(parts, { start: input.closeDate, asOfDate: input.asOfDate, funded: input.funded, months: input.months, recorded: input.recorded, showFrom: input.showFrom });
}
