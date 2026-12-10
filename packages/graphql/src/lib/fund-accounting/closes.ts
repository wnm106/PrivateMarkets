/**
 * The one interpreter for an investor close after the first (docs/FUND_ACCOUNTING.md, section 6):
 * what puts an owner admitted or increased later where it would have been had it come in at the
 * first close. Pure; it returns the capital events the close books.
 *
 *   Rebalance      every owner's called capital is reset to its new share of commitments. Later
 *                  owners are called for the difference; earlier owners get theirs back as a
 *                  recallable return of capital, which restores their unfunded commitment.
 *   Equalisation   interest at the terms' rate on what the later owner would have paid at each
 *                  earlier call, from that call's day to the close. It goes to the earlier owners
 *                  in proportion to what they are paid back (it is not fund income), or to the
 *                  fund.
 *   Fee catch-up   the management fee the later owner would have borne on its new commitment from
 *                  the first close, at its own rate, called on top of commitment.
 *
 * Results to date stay where they are: the later owner buys in at cost. Reallocating results from
 * inception and buying in at NAV are not here yet.
 */
import { daysInclusive, share } from './allocate';
import type { CapitalEventRead } from './capital';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;

export interface CloseOwner {
  code: string; owner: string; commitment: number;
  /** Called inside commitment, less recallable returns: what the owner has in against its commitment. */
  calledInside: number;
  /** The yearly fee rate the owner bears, or null. */
  feeRate: number | null;
}
export interface InvestorCloseInput {
  date: string;
  owners: CloseOwner[];
  /** Each admitted or increased owner with the commitment it adds. */
  admissions: Array<{ interest: string; amount: number }>;
  /** The fund's earlier calls inside commitment, each a total on its day. */
  calls: Array<{ date: string; amount: number }>;
  /** The first close's day, from which the fee is caught up. */
  firstClose: string | null;
  /** The yearly equalisation rate as a fraction, or 0 for none. */
  rate: number;
  interestTo: 'EARLIER_OWNERS' | 'FUND';
  feeCatchUp: boolean;
  yearDays?: number;
}

export type CloseEvent = { kind: CapitalEventRead['kind']; label: string; lines: Array<{ interest: string; amount: number }>; detail: Record<string, unknown> };

/** What an investor close books, owner by owner, with the events that book it and why it cannot be booked. */
export function investorClose(input: InvestorCloseInput) {
  const yearDays = input.yearDays || 365;
  const problems: string[] = [];
  const added = new Map<string, number>();
  for (const row of input.admissions) {
    if (!(row.amount > 0)) { problems.push('Each owner in the close needs a commitment above zero.'); continue; }
    if (!input.owners.some((owner) => owner.code === row.interest)) { problems.push(`The fund has no interest ${row.interest}.`); continue; }
    added.set(row.interest, round((added.get(row.interest) || 0) + row.amount));
  }
  if (!added.size && !problems.length) problems.push('Add at least one owner to the close.');
  const before = round(input.owners.reduce((sum, row) => sum + Math.max(0, row.commitment), 0));
  const after = round(before + [...added.values()].reduce((sum, value) => sum + value, 0));
  const calledBefore = round(input.owners.reduce((sum, row) => sum + row.calledInside, 0));

  // 1. Rebalance: the same capital, shared on the new commitments, to the cent.
  const target = share(calledBefore, input.owners.map((row) => ({ id: row.code, weight: Math.max(0, row.commitment) + (added.get(row.code) || 0) })));
  // 2. Interest: for each earlier call, the later owner's share of it on the new commitments, for the days since.
  const days = (from: string) => Math.max(0, daysInclusive(from, input.date) - 1);
  const owners = input.owners.map((row) => {
    const add = added.get(row.code) || 0;
    const commitment = round(Math.max(0, row.commitment) + add);
    const move = round((target.get(row.code) || 0) - row.calledInside);
    let interest = 0;
    if (add > 0 && input.rate > 0 && after > 0) {
      // Only the commitment added now is late: its share of each earlier call.
      for (const call of input.calls) if (call.date < input.date) interest += call.amount * (add / after) * input.rate * (days(call.date) / yearDays);
    }
    const fee = add > 0 && input.feeCatchUp && row.feeRate && input.firstClose && input.firstClose < input.date ? round(add * row.feeRate * (days(input.firstClose) / yearDays)) : 0;
    return {
      code: row.code, owner: row.owner, admitted: add > 0, commitmentBefore: Math.max(0, row.commitment), commitmentAdded: add, commitment,
      shareBefore: before > 0 ? round((Math.max(0, row.commitment) / before) * 100) : 0, shareAfter: after > 0 ? round((commitment / after) * 100) : 0,
      calledBefore: row.calledInside, calledAfter: round(target.get(row.code) || 0),
      paysIn: move > 0 ? move : 0, paidBack: move < 0 ? -move : 0,
      interestPaid: round(interest), interestReceived: 0, feeCatchUp: fee,
    };
  });
  const interestTotal = round(owners.reduce((sum, row) => sum + row.interestPaid, 0));
  if (interestTotal > 0 && input.interestTo === 'EARLIER_OWNERS') {
    const receivers = owners.filter((row) => row.paidBack > 0).map((row) => ({ id: row.code, weight: row.paidBack }));
    if (!receivers.length) problems.push('No earlier owner is paid back, so there is nobody to receive the equalisation interest.');
    const parts = share(interestTotal, receivers);
    for (const row of owners) row.interestReceived = parts.get(row.code) || 0;
  }
  const paysIn = round(owners.reduce((sum, row) => sum + row.paysIn, 0));
  const paidBack = round(owners.reduce((sum, row) => sum + row.paidBack, 0));
  if (paysIn !== paidBack) problems.push(`The rebalancing does not net to zero: ${paysIn.toFixed(2)} paid in against ${paidBack.toFixed(2)} paid back.`);
  for (const row of owners) if (row.calledAfter > row.commitment) problems.push(`${row.owner} would hold more called capital than its commitment.`);

  const events: CloseEvent[] = [];
  const lines = (pick: (row: (typeof owners)[number]) => number) => owners.map((row) => ({ interest: row.code, amount: pick(row) })).filter((line) => line.amount !== 0);
  const push = (kind: CloseEvent['kind'], label: string, eventLines: CloseEvent['lines'], detail: Record<string, unknown>) => { if (eventLines.length) events.push({ kind, label, lines: eventLines, detail }); };
  push('COMMITMENT', 'Commitments admitted', lines((row) => row.commitmentAdded), { note: 'Investor close' });
  push('CALL', 'Rebalancing: later owners pay in', lines((row) => row.paysIn), { purpose: 'Rebalancing', note: 'Investor close' });
  push('DISTRIBUTION', 'Rebalancing: earlier owners paid back', lines((row) => row.paidBack), { character: 'Return of capital', recallable: true, note: 'Investor close' });
  if (interestTotal > 0 && input.interestTo === 'EARLIER_OWNERS') push('EQUALISATION', 'Equalisation interest, later owners to earlier', lines((row) => round(row.interestPaid - row.interestReceived)), { rate: input.rate, note: 'Investor close' });
  if (interestTotal > 0 && input.interestTo === 'FUND') push('CALL', 'Equalisation interest, to the fund', lines((row) => row.interestPaid), { purpose: 'Equalisation interest', outsideCommitment: true, rate: input.rate, note: 'Investor close' });
  push('CALL', 'Management fee catch-up', lines((row) => row.feeCatchUp), { purpose: 'Management fee catch-up', outsideCommitment: true, note: 'Investor close' });

  return {
    date: input.date, rate: input.rate, interestTo: input.interestTo,
    owners,
    totals: { commitmentBefore: before, commitmentAfter: after, called: calledBefore, calledPercentBefore: before > 0 ? round((calledBefore / before) * 100) : 0, calledPercentAfter: after > 0 ? round((calledBefore / after) * 100) : 0, paysIn, paidBack, interest: interestTotal, feeCatchUp: round(owners.reduce((sum, row) => sum + row.feeCatchUp, 0)) },
    events,
    problems,
    canBook: problems.length === 0 && events.length > 0,
  };
}
export type InvestorClose = ReturnType<typeof investorClose>;
