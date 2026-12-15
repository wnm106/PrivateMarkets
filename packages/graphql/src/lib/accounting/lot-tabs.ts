/**
 * One tax lot, chosen under its position on the Accounting page: everything applied to it over its
 * life, what it earned in the period, and how it is relieved. Built from the same position read the
 * position's tabs use (accounting_activity), so a lot always agrees with its position's Tax lots tab.
 * read_surface reads lots through that tab, which publishes every lot. No React.
 * See docs/INVESTMENT_ACCOUNTING.md, "The ledger views".
 */

import { dayBefore } from './days';
import { amortizedBy } from './lots-as-of';
import { reliefMethod, reliefOrder, type ReliefMethod } from './lots';
import { money } from './money';
import { policiesInForce } from './policy-info';
import { amortizationInside, rateText, segmentInside, type AccountingPositionView } from './position-tabs';
import { lotLabel, lotRow, reliefRow } from './tax-lots';
import type { Lot } from './types';

export const LOT_TAB_INFO = {
  activity: {
    label: 'Activity',
    purpose: "Everything applied to the lot over its life, in date order: the purchase or opening balance that opened it, PIK capitalized into it, each month's discount accreted or premium amortized, and each sale or paydown that relieved it, with its face, cost, amortization and amortized cost after each.",
    howToRead:
      'Face and cost go up with a purchase or PIK and down with a relief; amortization moves amortized cost towards face each month and comes out in proportion with the face relieved. Proceeds and gain show on reliefs: the gain is proceeds less the amortized cost relieved. Everything is as of the end day: a relief, PIK or amortization after it is not in the lot.',
  },
  income: {
    label: 'Income',
    purpose: "What the lot earned in the period: each stretch of interest and PIK accrued on its face at the rate in force, and each stretch of discount accreted or premium amortized at its yield, with the totals.",
    howToRead:
      'Accrued is face x all-in rate x the day-count fraction for the days inside the period, measured from the start of the interest period so a period adds up to its own fraction (on 30/360 a quarter is 90 days). Amortized is the change in amortized cost over the stretch: at one yield on amortized cost less the coupon accrued, cash and PIK (effective interest), or equal amounts a day (straight line). A premium amortizes as negative income.',
  },
  relief: {
    label: 'Relief',
    purpose: "How the lot is relieved: the sale and paydown methods in force for its position and where this lot falls in the order a sale would take lots, its holding period and term, and every relief already taken from it with the method used, proceeds and gain.",
    howToRead:
      "First in, first out takes the oldest lot first; lowest tax takes lots at a loss first, then long-term gains before short-term. Pro rata and average cost take from every lot at once, so there is no order. The order shown is today's, by amortized cost per unit of face where the method looks at cost; a sale's own price can change the lowest tax order. Long-term means held more than 365 days.",
  },
} as const;

export type LotTabKey = keyof typeof LOT_TAB_INFO;
export const LOT_TAB_KEYS = Object.keys(LOT_TAB_INFO) as LotTabKey[];

/** The lot's own tabs, or every tab with data null while it loads or when the lot is not in the view. */
/** What each kind of face move is called on a lot's activity. */
const MOVE_WHAT: Record<string, string> = {
  OPENING: 'Opening balance', PURCHASE: 'Purchase', PIK: 'PIK capitalized', SALE: 'Sale', PAYDOWN: 'Paydown', FEE: 'Up-front fee into cost',
  TRANSFER_OUT: 'Carried out (transfer or restructuring)', TRANSFER_IN: 'Carried in (transfer or restructuring)',
};

export function lotTabs(view: AccountingPositionView | null, lotId: string | null) {
  const lot = view && lotId ? view.activity.lots.find((row) => row.id === lotId && row.positionId === view.position.id) : null;
  if (!view || !lot) {
    return Object.fromEntries(LOT_TAB_KEYS.map((key) => [key, { ...LOT_TAB_INFO[key], data: null }])) as Record<LotTabKey, { label: string; purpose: string; howToRead: string; data: null }>;
  }
  const label = lotLabel(lot);
  const reliefs = view.activity.reliefs.filter((relief) => relief.lotId === lot.id && relief.positionId === lot.positionId);
  const moves = view.activity.faceMoves.filter((move) => move.lotId === lot.id && move.positionId === lot.positionId);
  const amortization = (view.activity.amortization || []).filter((row) => row.lotId === lot.id && row.positionId === lot.positionId);
  const accruals = view.activity.segments.filter((segment) => segment.lotId === lot.id && segment.positionId === lot.positionId);
  const summary = lotRow(lot, view.activity.reliefs, view.to);

  // Activity: face moves (open, PIK, relief) and amortization by month, with the lot after each.
  type Row = { date: string; what: string; face: number; cost: number; amortization: number; proceeds: number | null; gain: number | null; method: string | null };
  const rows: Row[] = [];
  const reliefFor = (eventId: string) => reliefs.find((relief) => relief.eventId === eventId) || null;
  for (const move of moves) {
    const relief = move.face < 0 ? reliefFor(move.eventId) : null;
    const what = MOVE_WHAT[move.cause] || 'Paydown';
    // A lot carried in brought its amortization with it: what it holds now, less what it amortized since and gave up.
    const carriedIn = move.cause === 'TRANSFER_IN'
      ? Number(lot.amortized || 0) - amortization.reduce((sum, row) => sum + amortizedBy(row, view.to), 0)
        + reliefs.filter((item) => item.lotId === lot.id).reduce((sum, item) => sum + Number(item.amortization || 0), 0)
      : 0;
    rows.push({
      date: move.date, what,
      face: Number(move.face),
      // Before amortization, face moves kept no cost: fall back to the lot's opening cost and the relief's.
      cost: move.cost != null && Number(move.cost) !== 0 ? Number(move.cost) : move.cause === 'OPENING' || move.cause === 'PURCHASE' ? Number(lot.originalCost) : relief ? -Number(relief.cost) : 0,
      amortization: relief ? -Number(relief.amortization || 0) : carriedIn,
      proceeds: relief ? Number(relief.proceeds) : null,
      gain: relief ? Number(relief.gain) : null,
      method: relief ? reliefRow(relief).method : null,
    });
  }
  // Amortization a month at a time, cut where a purchase, PIK or relief changes the lot.
  const byMonth = new Map<string, Row>();
  for (const row of amortization) {
    const month = `${row.startsOn.slice(0, 7)}|${moves.filter((move) => move.date <= row.startsOn).length}`;
    const held = byMonth.get(month) || { date: row.startsOn, what: Number(row.amount) >= 0 ? 'Discount accreted' : 'Premium amortized', face: 0, cost: 0, amortization: 0, proceeds: null, gain: null, method: null };
    // Up to the end day, as the lot is: a stretch that runs past it counts by its days.
    held.amortization = money(held.amortization + amortizedBy(row, view.to));
    if (row.startsOn < held.date) held.date = row.startsOn;
    byMonth.set(month, held);
  }
  rows.push(...byMonth.values());
  // A day's amortization belongs to the lot after that day's events.
  const order = (what: string) => (what === 'Opening balance' || what === 'Purchase' ? 0 : what === 'PIK capitalized' ? 1 : what === 'Sale' || what === 'Paydown' ? 2 : 3);
  rows.sort((a, b) => a.date.localeCompare(b.date) || order(a.what) - order(b.what));
  let face = 0;
  let cost = 0;
  let amortized = 0;
  const life = rows.map((row) => {
    face = money(face + row.face);
    cost = money(cost + row.cost);
    amortized = money(amortized + row.amortization);
    return { ...row, faceAfter: face, costAfter: cost, amortizedAfter: amortized, amortizedCostAfter: money(cost + amortized) };
  });

  const activity = {
    lot: label,
    position: view.position.name,
    opened: lot.tradeDate,
    rows: life,
    now: { face: summary.face, cost: summary.cost, amortized: summary.amortized, amortizedCost: summary.amortizedCost },
    /** The lot as the ledger holds it, less the activity added up: zero when every move is shown. */
    unexplained: {
      face: money(summary.face - face),
      cost: money(summary.cost - cost),
      amortized: money(summary.amortized - amortized),
    },
  };

  const accrualRows = accruals
    .map((segment) => ({ segment, inside: segmentInside(segment, view.from, view.to) }))
    .filter((row) => row.inside.days > 0)
    .map(({ segment, inside }) => ({ from: segment.startsOn, through: dayBefore(segment.endsOn), days: inside.days, face: Number(segment.face), rate: rateText(segment), accrued: inside.cash, pik: inside.pik, note: segment.note }));
  const amortizationRows = amortization
    .map((row) => ({ row, amount: amortizationInside(row, view.from, view.to) }))
    .filter(({ row }) => row.startsOn <= view.to && row.endsOn > view.from)
    .map(({ row, amount }) => ({
      from: row.startsOn, through: dayBefore(row.endsOn), days: Number(row.days), face: Number(row.face), method: row.method === 'STRAIGHT_LINE' ? 'Straight line' : 'Effective interest',
      yieldPct: row.yield == null ? null : Math.round(Number(row.yield) * 1e8) / 1e6, couponPct: row.couponRate == null ? null : Math.round(Number(row.couponRate) * 1e8) / 1e6,
      carryingStart: Number(row.carryingStart), carryingEnd: Number(row.carryingEnd), amortized: amount, note: row.note,
    }));
  const income = {
    lot: label,
    period: { from: view.from, to: view.to },
    interestAccrued: money(accrualRows.reduce((sum, row) => sum + row.accrued, 0)),
    pikAccrued: money(accrualRows.reduce((sum, row) => sum + row.pik, 0)),
    amortized: money(amortizationRows.reduce((sum, row) => sum + row.amortized, 0)),
    total: money(accrualRows.reduce((sum, row) => sum + row.accrued + row.pik, 0) + amortizationRows.reduce((sum, row) => sum + row.amortized, 0)),
    method: summary.amortizationMethod,
    yieldPct: summary.yieldPct,
    maturity: summary.maturity,
    accruals: accrualRows,
    amortization: amortizationRows,
  };

  const basisRow = (view.setup.bases || []).find((basis) => basis.code === view.basis) || { code: view.basis, kind: (view.basis === 'CASH' ? 'CASH' : 'OTHER') as 'CASH' | 'OTHER' };
  const inForce = policiesInForce(view.setup.policies || [], basisRow, { bookId: view.bookId, positionId: view.position.id, date: view.to });
  const openLots = view.activity.lots.filter((row) => row.positionId === view.position.id && Number(row.face) > 0) as unknown as Lot[];
  const placeUnder = (key: string) => {
    const item = inForce.find((row) => row.key === key)!;
    const method = reliefMethod(item.value, key === 'PAYDOWN_RELIEF' ? 'PRO_RATA' : 'FIFO') as ReliefMethod;
    const ids = Number(lot.face) > 0 ? reliefOrder(openLots.map((row) => ({ ...row, face: Number(row.face), cost: Number(row.cost), amortized: Number(row.amortized || 0) })), method, null) : null;
    const place = ids ? ids.indexOf(lot.id) + 1 : null;
    return {
      policy: item.policy, choice: item.choice, description: item.description, setFor: item.scope, from: item.validFrom,
      place: place || null, of: ids ? ids.length : openLots.length,
      reads: Number(lot.face) <= 0 ? 'The lot is closed: nothing is left to relieve.'
        : !ids ? `Every open lot gives up the same share of its face (${openLots.length} open).`
          : `This lot goes ${ordinal(place!)} of ${ids.length} open lots.`,
    };
  };
  const relief = {
    lot: label,
    asOf: view.to,
    holdingDays: summary.holdingDays,
    term: summary.term,
    open: summary.open,
    onSale: placeUnder('LOT_RELIEF'),
    onPaydown: placeUnder('PAYDOWN_RELIEF'),
    reliefs: reliefs.map(reliefRow),
    relievedFace: summary.relievedFace,
    proceeds: summary.proceeds,
    realizedGain: summary.realizedGain,
  };

  return {
    activity: { ...LOT_TAB_INFO.activity, data: activity },
    income: { ...LOT_TAB_INFO.income, data: income },
    relief: { ...LOT_TAB_INFO.relief, data: relief },
  };
}

function ordinal(value: number): string {
  const tens = value % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[value % 10] || 'th';
  return `${value}${suffix}`;
}
