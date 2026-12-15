/**
 * Commitments: what a borrower may still draw on a position, and the unfunded fee it pays on that.
 * docs/INVESTMENT_ACCOUNTING.md, "Commitments, unfunded fees and loan-funded interest".
 *
 * - The commitment is the face drawn plus the undrawn. It starts from the position's unfunded
 *   commitment on file the day before the books begin (UNFUNDED_COMMITMENT_AMOUNT), plus its face.
 * - A draw (a purchase, a funding, a loan-funded interest payment) takes face out of the undrawn first;
 *   anything beyond it raises the commitment, which a purchase of a fully funded loan always does.
 *   Loan-funded interest is the exception: the ledger cuts it to the undrawn before it draws, so it
 *   never raises the commitment.
 * - PIK adds face and commitment together: it never uses the undrawn.
 * - A paydown of a revolver can be drawn again, so the commitment stays and the undrawn goes up. A
 *   paydown of a term or delayed draw loan takes the commitment down with the face.
 * - A sale sells its share of the undrawn with the face.
 * - A commitment increase or decrease (an amendment, a termination) changes the commitment alone.
 * - The commitment is a memo balance: it posts nothing. On a basis that accrues, the unfunded fee
 *   accrues every day on the undrawn at the rate of the contract in force, and posts to a fee
 *   receivable that a commitment fee received settles.
 *
 * Pure and deterministic.
 */

import { DAY_COUNTS, numberOf, text, yearFraction, type DayCount, type TermRecord } from '../cashflow-engine';
import { nextDay } from './days';
import { money } from './money';
import type { AccountingEvent, CommitmentMove, CommitmentSegment, LedgerFlag } from './types';

/** An unfunded fee rate in force over [from, to). */
export interface FeeTerm {
  from: string;
  to: string;
  /** A year, as a fraction: 0.005 is 50 basis points. */
  rate: number;
  dayCount: DayCount | null;
  contractId: string | null;
  label: string;
}

/** What the store reads for one position's commitment. */
export interface CommitmentRecords {
  positionId: string;
  /** The day before accounting starts: the opening undrawn is as of the end of it. */
  openingDate: string;
  undrawnAtOpening: number | null;
  /** Undrawn on file at the last day, to check the engine's against. */
  undrawnOnFile: number | null;
  security: TermRecord | null;
  contracts: TermRecord[];
  maturity: string | null;
  nonAccrual: boolean;
  /** The facility's day count, for a fee contract that states none; Actual/360 when not given. */
  dayCount?: DayCount;
}

/** A position's commitment, as the engine reads it. */
export interface PositionCommitment {
  positionId: string;
  openingDate: string;
  undrawnAtOpening: number | null;
  undrawnOnFile: number | null;
  /** A revolver: what is repaid can be drawn again. */
  revolving: boolean;
  feeTerms: FeeTerm[];
  dayCount: DayCount;
  nonAccrual: boolean;
}

/** Contract kinds that carry the undrawn piece of a facility. */
const UNDRAWN_KINDS = new Set(['UNFUNDED', 'DELAYED_DRAW']);

const dayOf = (raw: unknown) => { const value = text(raw).slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null; };
const dayCountOf = (raw: unknown): DayCount | null => {
  const value = text(raw).toUpperCase().replace(/[\s/-]+/g, '_');
  return (DAY_COUNTS as readonly string[]).includes(value) ? (value as DayCount) : null;
};

/**
 * The unfunded fee terms on file: the facility's unfunded (or delayed draw) contracts, each from its
 * effective date to its end or the next one's start; when none is kept apart, any contract that
 * states an unfunded rate. The rate is a percent a year on file.
 */
export function unfundedFeeTerms(contracts: readonly TermRecord[], maturity: string | null): FeeTerm[] {
  const live = contracts.filter((row) => text(row.attributes.CONTRACT_STATUS).toUpperCase() !== 'CANCELLED')
    .filter((row) => numberOf(row.attributes.CONTRACT_UNFUNDED_RATE) != null && dayOf(row.attributes.CONTRACT_EFFECTIVE_DATE));
  const own = live.filter((row) => UNDRAWN_KINDS.has(text(row.attributes.CONTRACT_KIND).toUpperCase()));
  const chosen = (own.length ? own : live)
    .sort((a, b) => (dayOf(a.attributes.CONTRACT_EFFECTIVE_DATE) as string).localeCompare(dayOf(b.attributes.CONTRACT_EFFECTIVE_DATE) as string)
      || (numberOf(a.attributes.CONTRACT_SEQUENCE) ?? 0) - (numberOf(b.attributes.CONTRACT_SEQUENCE) ?? 0));
  const last = maturity || '9999-12-31';
  return chosen.map((row, index) => {
    const from = dayOf(row.attributes.CONTRACT_EFFECTIVE_DATE) as string;
    const next = chosen[index + 1] ? dayOf(chosen[index + 1].attributes.CONTRACT_EFFECTIVE_DATE) : null;
    const own = dayOf(row.attributes.CONTRACT_END_DATE);
    // A contract runs to its end, or to the next one's start; the last one with no end runs to maturity.
    const to = [own, next].filter((day): day is string => !!day).sort()[0] || last;
    const label = text(row.attributes.CONTRACT_LABEL) || text(row.name) || 'Unfunded contract';
    return { from, to, rate: (numberOf(row.attributes.CONTRACT_UNFUNDED_RATE) as number) / 100, dayCount: dayCountOf(row.attributes.CONTRACT_DAY_COUNT), contractId: row.id, label };
  }).filter((term) => term.to > term.from);
}

export function positionCommitment(records: CommitmentRecords): PositionCommitment {
  return {
    positionId: records.positionId,
    openingDate: records.openingDate,
    undrawnAtOpening: records.undrawnAtOpening,
    undrawnOnFile: records.undrawnOnFile,
    revolving: text(records.security?.attributes.IS_REVOLVER).toLowerCase() === 'true',
    feeTerms: unfundedFeeTerms(records.contracts, records.maturity),
    dayCount: records.dayCount || 'ACT_360',
    nonAccrual: records.nonAccrual,
  };
}

const shown = (value: number) => money(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Each position's commitment and face drawn as the ledger's events move them, in event order. */
export class CommitmentTracker {
  readonly moves: CommitmentMove[] = [];
  readonly flags: LedgerFlag[] = [];
  private readonly state = new Map<string, { commitment: number; funded: number }>();

  constructor(private readonly commitments: ReadonlyMap<string, PositionCommitment>) {
    for (const item of commitments.values()) {
      const undrawn = item.undrawnAtOpening;
      if (undrawn == null || undrawn <= 0) continue;
      this.of(item.positionId).commitment = money(undrawn);
      this.moves.push({ positionId: item.positionId, eventId: `commitment-opening:${item.positionId}`, date: item.openingDate, commitment: money(undrawn), funded: 0, cause: 'OPENING' });
    }
  }

  private of(positionId: string) {
    let held = this.state.get(positionId);
    if (!held) { held = { commitment: 0, funded: 0 }; this.state.set(positionId, held); }
    return held;
  }

  private move(event: AccountingEvent, date: string, commitment: number, funded: number, cause: CommitmentMove['cause']) {
    if (!commitment && !funded) return;
    const held = this.of(event.positionId);
    held.commitment = money(held.commitment + commitment);
    held.funded = money(held.funded + funded);
    this.moves.push({ positionId: event.positionId, eventId: event.id, date, commitment: money(commitment), funded: money(funded), cause });
  }

  /** What the position may still draw now: its commitment less the face drawn; nothing when it keeps no commitment. */
  undrawn(positionId: string): number {
    const held = this.state.get(positionId);
    return held ? Math.max(0, money(held.commitment - held.funded)) : 0;
  }

  /** Face brought in at the opening, drawn or bought, or added by PIK. */
  add(event: AccountingEvent, date: string, face: number, how: 'OPENING' | 'BUY' | 'PIK') {
    if (!(face > 0)) return;
    if (how !== 'BUY') { this.move(event, date, face, face, how); return; }
    const held = this.of(event.positionId);
    const undrawn = Math.max(0, money(held.commitment - held.funded));
    const drawn = Math.min(face, undrawn);
    const beyond = money(face - drawn);
    this.move(event, date, 0, drawn, 'DRAW');
    this.move(event, date, beyond, beyond, 'PURCHASE');
    if (drawn > 0 && beyond > 0) {
      this.flags.push({ eventId: event.id, positionId: event.positionId, kind: 'DRAW_OVER_COMMITMENT', message: `${shown(face)} drawn on ${date} is more than the ${shown(undrawn)} undrawn; the commitment was raised by ${shown(beyond)}. Book a commitment increase if the facility was upsized.` });
    }
  }

  /** Face repaid or sold. A revolver's repayment can be drawn again; a sale takes its share of the undrawn. */
  remove(event: AccountingEvent, date: string, face: number, how: 'PAYDOWN' | 'SELL') {
    if (!(face > 0)) return;
    const held = this.of(event.positionId);
    if (how === 'PAYDOWN') {
      const revolving = this.commitments.get(event.positionId)?.revolving ?? false;
      this.move(event, date, revolving ? 0 : -face, -face, 'REPAYMENT');
      return;
    }
    const share = held.funded > 0 ? Math.min(1, face / held.funded) : 1;
    this.move(event, date, -Math.max(face, money(held.commitment * share)), -face, 'SALE');
  }

  /** An amendment or termination: the commitment changes and nothing is drawn. It never goes below the face drawn. */
  change(event: AccountingEvent, date: string, amount: number, up: boolean) {
    if (!(amount > 0)) return;
    if (up) { this.move(event, date, amount, 0, 'INCREASE'); return; }
    const held = this.of(event.positionId);
    const room = Math.max(0, money(held.commitment - held.funded));
    if (amount > room + 0.005) {
      this.flags.push({ eventId: event.id, positionId: event.positionId, kind: 'COMMITMENT_BELOW_FUNDED', message: `The commitment decrease of ${shown(amount)} on ${date} is more than the ${shown(room)} undrawn; only the undrawn was taken off.` });
    }
    this.move(event, date, -Math.min(amount, room), 0, 'DECREASE');
  }
}

export interface FeeDay {
  date: string;
  positionId: string;
  fee: number;
}

function monthStartsBetween(from: string, endExclusive: string): string[] {
  const out: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  for (;;) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
    const day = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
    if (day >= endExclusive) return out;
    out.push(day);
  }
}

const daysBetween = (start: string, end: string) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);

/**
 * Each position's undrawn over the books, in stretches that never cross a month end, a draw or
 * repayment, or a change of fee terms; and, on a basis that accrues, the unfunded fee for each day.
 * Only positions that have something undrawn at some point, or an undrawn on file, are kept.
 */
export function commitmentSegments(input: {
  from: string;
  through: string;
  moves: readonly CommitmentMove[];
  commitments: ReadonlyMap<string, PositionCommitment>;
  accrues: boolean;
}): { segments: CommitmentSegment[]; days: FeeDay[]; flags: LedgerFlag[] } {
  const segments: CommitmentSegment[] = [];
  const days: FeeDay[] = [];
  const flags: LedgerFlag[] = [];
  const end = nextDay(input.through);
  if (input.from > input.through) return { segments, days, flags };
  const byPosition = new Map<string, CommitmentMove[]>();
  for (const move of input.moves) byPosition.set(move.positionId, [...(byPosition.get(move.positionId) || []), move]);
  const months = monthStartsBetween(input.from, end);

  for (const positionId of [...new Set([...byPosition.keys(), ...input.commitments.keys()])].sort()) {
    const moves = [...(byPosition.get(positionId) || [])].sort((a, b) => a.date.localeCompare(b.date));
    const terms = input.commitments.get(positionId) || null;
    const at = (day: string) => {
      const until = moves.filter((move) => move.date <= day);
      const commitment = money(until.reduce((sum, move) => sum + move.commitment, 0));
      const funded = money(until.reduce((sum, move) => sum + move.funded, 0));
      return { commitment, funded, undrawn: money(Math.max(0, commitment - funded)) };
    };
    const everUndrawn = at(input.from).undrawn > 0 || moves.some((move) => move.date >= input.from && move.date <= input.through && at(move.date).undrawn > 0);
    const onFile = terms?.undrawnOnFile ?? null;
    if (!everUndrawn && !(onFile != null && onFile > 0)) continue;

    const cuts = new Set<string>([input.from, end, ...months]);
    // A move counts for its own day, as face does: the stretch from that day is at the new undrawn.
    for (const move of moves) if (move.date > input.from && move.date < end) cuts.add(move.date);
    for (const term of terms?.feeTerms || []) for (const day of [term.from, term.to]) if (day > input.from && day < end) cuts.add(day);
    const stops = [...cuts].filter((day) => day >= input.from && day <= end).sort();
    let noRateFlagged = false;

    for (let index = 0; index < stops.length - 1; index += 1) {
      const startsOn = stops[index];
      const endsOn = stops[index + 1];
      const count = daysBetween(startsOn, endsOn);
      if (count <= 0) continue;
      const held = at(startsOn);
      const term = terms?.feeTerms.find((item) => item.from <= startsOn && startsOn < item.to) || null;
      const dayCount: DayCount = term?.dayCount || terms?.dayCount || 'ACT_360';
      const fraction = yearFraction(startsOn, endsOn, dayCount);
      let note: string | null = null;
      let fee = 0;
      if (held.undrawn > 0 && input.accrues) {
        if (!term) {
          note = 'No unfunded rate on file; no fee accrues.';
          if (!noRateFlagged) {
            flags.push({ eventId: null, positionId, kind: 'NO_FEE_RATE', message: `${shown(held.undrawn)} undrawn from ${startsOn} and no unfunded rate on file; no commitment fee accrues. Set the Unfunded rate on the facility's contract.` });
            noRateFlagged = true;
          }
        } else if (terms?.nonAccrual) {
          note = 'On non-accrual: earns nothing.';
        } else {
          // Each day is the change in the stretch's running total, rounded to the cent, so the days add up to the stretch.
          let exact = 0;
          let day = startsOn;
          for (let step = 1; step <= count; step += 1) {
            const next = nextDay(day);
            const before = money(exact);
            exact = held.undrawn * term.rate * yearFraction(startsOn, next, dayCount);
            const amount = money(money(exact) - before);
            if (amount) days.push({ date: day, positionId, fee: amount });
            fee = money(fee + amount);
            day = next;
          }
        }
      }
      segments.push({
        positionId, revolving: terms?.revolving ?? false, startsOn, endsOn, days: count, commitment: held.commitment, funded: held.funded, undrawn: held.undrawn,
        feeRate: term ? term.rate : null, dayCount, yearFraction: Math.round(fraction * 1e9) / 1e9, fee,
        contractId: term?.contractId ?? null, termLabel: term?.label || '', note,
      });
    }

    const last = at(input.through);
    if (onFile != null && Math.abs(onFile - last.undrawn) >= 0.01) {
      flags.push({ eventId: null, positionId, kind: 'UNDRAWN_DIFFERS', message: `Undrawn is ${shown(last.undrawn)} on ${input.through} by the books and ${shown(onFile)} on file. Book the draws, repayments or commitment changes that make the difference.` });
    }
  }
  return { segments, days: days.sort((a, b) => a.date.localeCompare(b.date) || a.positionId.localeCompare(b.positionId)), flags };
}
