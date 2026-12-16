/**
 * The one interpreter for a fund's owners' subledger (docs/FUND_ACCOUNTING.md, section 4): what
 * each interest has committed, been called for, paid in, been distributed and is still owed, from
 * the capital events alone. Pure. The records and rules are in
 * supabase/migrations/20270110160000_accounting_capital.sql; sharing among owners is allocate.ts.
 *
 *   COMMITMENT    a change in what an interest has committed (signed).
 *   CALL          capital called: a receivable from the owner and contributed capital from that day.
 *                 A call outside commitment (fees called on top) leaves the unfunded commitment alone.
 *   RECEIPT       cash received against calls.
 *   DISTRIBUTION  declared to owners: a payable. A recallable one restores unfunded commitment.
 *   PAYMENT       cash paid against distributions.
 *   EQUALISATION  what later owners pay earlier ones at an investor close: owed by the payers and
 *                 to the receivers through the fund, cleared by receipts and payments. Not capital.
 *   TRANSFER      a fraction of one interest moves to another at carrying value: every balance moves.
 */
import { allocatePeriod, share, type FundClassTerms, type FundInterest } from './allocate';

export const CAPITAL_EVENT_KINDS = ['COMMITMENT', 'CALL', 'RECEIPT', 'DISTRIBUTION', 'PAYMENT', 'TRANSFER', 'EQUALISATION'] as const;
export type CapitalEventKind = (typeof CAPITAL_EVENT_KINDS)[number];
export const CAPITAL_EVENT_LABELS: Record<CapitalEventKind, string> = {
  COMMITMENT: 'Commitment', CALL: 'Capital call', RECEIPT: 'Call received', DISTRIBUTION: 'Distribution', PAYMENT: 'Distribution paid', TRANSFER: 'Transfer', EQUALISATION: 'Equalisation interest',
};
export const OWNER_KIND_LABELS: Record<string, string> = { INVESTOR: 'Investor', FEEDER: 'Feeder fund', GENERAL_PARTNER: 'General partner', AFFILIATE: 'Affiliate', CO_INVEST: 'Co-invest vehicle', EMPLOYEE: 'Employee co-invest', SPONSOR: 'Sponsor', MANAGEMENT: 'Management', OTHER: 'Other' };
export const CARRY_LABELS: Record<string, string> = { PAYS: 'Pays carry', NONE: 'No carry', RECEIVES: 'Receives carry' };

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;
const num = (value: unknown) => Number(value) || 0;

export interface CapitalClassRead { code: string; name: string; measure: 'CAPITAL' | 'UNITS'; feeRate: number | null; feeBase: 'COMMITMENT' | 'CAPITAL'; carry: 'PAYS' | 'NONE' | 'RECEIVES'; investments: string[] | null; status: string }
export interface CapitalInterestRead { code: string; ownerId: string | null; ownerName: string; ownerKind: string; classCode: string; feeOverride: boolean; feeRate: number | null; excused: string[]; admittedOn: string | null; note: string | null; status: string }
export interface CapitalEventRead {
  key: string; version: number; kind: CapitalEventKind; date: string; amount: number;
  lines: Array<{ interest: string; amount: number }>;
  detail: { note?: string | null; purpose?: string | null; dueDate?: string | null; outsideCommitment?: boolean; recallable?: boolean; character?: string | null; from?: string; to?: string; fraction?: number; /** Units issued (a call) or redeemed (a distribution) by interest, and the price a unit they were dealt at. */ units?: Record<string, number> | null; unitPrice?: number | null; recordedByName?: string | null; cancelReason?: string | null; cancelledByName?: string | null };
  posts: boolean; status: 'ACTIVE' | 'CANCELLED'; recordedAt: string;
}
export interface CapitalRead {
  from: string; to: string; canManage: boolean; keptBy: 'OURS' | 'ADMINISTRATOR' | 'OFF' | string | null;
  classes: CapitalClassRead[]; interests: CapitalInterestRead[]; events: CapitalEventRead[];
  ledger: Array<{ role: string; account: string | null; balance: number }>;
  figures: { openingNetAssets: number; closingNetAssets: number; capital: number; result: Array<{ account: string; name: string; type: string; amount: number }>; lockedThrough: string | null } | null;
}

export interface OwnerBalance {
  commitment: number; called: number; calledOutside: number; received: number; distributed: number; recallable: number; paid: number;
  /** Units held, for an interest in a class measured by units. */
  units: number;
  /** Equalisation the owner owes other owners, and is owed by them. */
  equalisationOwed: number; equalisationDue: number;
  /** Calls and distributions by day, for weighting capital by the days it was in. */
  flows: Array<{ date: string; amount: number }>;
}
const units6 = (value: number) => Math.round((value + Number.EPSILON) * 1e6) / 1e6 + 0;
const empty = (): OwnerBalance => ({ units: 0, commitment: 0, called: 0, calledOutside: 0, received: 0, distributed: 0, recallable: 0, paid: 0, equalisationOwed: 0, equalisationDue: 0, flows: [] });

/** Each interest's balances from the live events to a day, in the order they happened. */
export function ownersLedger(events: ReadonlyArray<CapitalEventRead>, to?: string): Map<string, OwnerBalance> {
  const out = new Map<string, OwnerBalance>();
  const of = (code: string) => { if (!out.has(code)) out.set(code, empty()); return out.get(code)!; };
  const live = events.filter((event) => event.status === 'ACTIVE' && (!to || event.date <= to))
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.recordedAt).localeCompare(String(b.recordedAt)) || a.key.localeCompare(b.key));
  for (const event of live) {
    if (event.kind === 'TRANSFER') {
      const from = of(String(event.detail.from));
      const target = of(String(event.detail.to));
      const fraction = Math.min(1, Math.max(0, num(event.detail.fraction)));
      for (const field of ['commitment', 'called', 'calledOutside', 'received', 'distributed', 'recallable', 'paid', 'equalisationOwed', 'equalisationDue'] as const) {
        const moved = round(from[field] * fraction);
        from[field] = round(from[field] - moved);
        target[field] = round(target[field] + moved);
      }
      const unitsMoved = units6(from.units * fraction);
      from.units = units6(from.units - unitsMoved);
      target.units = units6(target.units + unitsMoved);
      // The capital that moves joins the new owner on the day of the transfer.
      const capital = round(from.flows.reduce((sum, flow) => sum + flow.amount, 0) * fraction);
      if (capital !== 0) { from.flows.push({ date: event.date, amount: -capital }); target.flows.push({ date: event.date, amount: capital }); }
      continue;
    }
    for (const line of event.lines || []) {
      const row = of(line.interest);
      const amount = round(num(line.amount));
      if (event.kind === 'COMMITMENT') row.commitment = round(row.commitment + amount);
      else if (event.kind === 'CALL') {
        row.called = round(row.called + amount);
        row.units = units6(row.units + num(event.detail.units?.[line.interest]));
        if (event.detail.outsideCommitment) row.calledOutside = round(row.calledOutside + amount);
        row.flows.push({ date: event.date, amount });
      } else if (event.kind === 'RECEIPT') row.received = round(row.received + amount);
      else if (event.kind === 'DISTRIBUTION') {
        row.distributed = round(row.distributed + amount);
        row.units = units6(row.units - num(event.detail.units?.[line.interest]));
        if (event.detail.recallable) row.recallable = round(row.recallable + amount);
        row.flows.push({ date: event.date, amount: -amount });
      } else if (event.kind === 'PAYMENT') row.paid = round(row.paid + amount);
      else if (event.kind === 'EQUALISATION') {
        if (amount > 0) row.equalisationOwed = round(row.equalisationOwed + amount);
        else row.equalisationDue = round(row.equalisationDue - amount);
      }
    }
  }
  return out;
}

const unfundedOf = (row: OwnerBalance) => round(row.commitment - (row.called - row.calledOutside) + row.recallable);

/**
 * What a live call or distribution tells each owner it touches: its amount, and its commitment and
 * unfunded commitment just before and just after the event. Null for any other event.
 */
function noticeLines(events: ReadonlyArray<CapitalEventRead>, event: CapitalEventRead, ownerName: Map<string, string>) {
  if (event.status !== 'ACTIVE' || (event.kind !== 'CALL' && event.kind !== 'DISTRIBUTION')) return null;
  const earlier = events.filter((other) => other.key !== event.key && (other.date < event.date || (other.date === event.date && String(other.recordedAt) < String(event.recordedAt))));
  const before = ownersLedger(earlier);
  const after = ownersLedger([...earlier, event]);
  return (event.lines || []).filter((line) => round(num(line.amount)) !== 0).map((line) => {
    const was = before.get(line.interest) || empty();
    const now = after.get(line.interest) || empty();
    return {
      interest: line.interest, owner: ownerName.get(line.interest) || line.interest, amount: round(num(line.amount)),
      commitment: now.commitment, unfundedBefore: unfundedOf(was), unfundedAfter: unfundedOf(now),
      calledToDate: now.called, distributedToDate: now.distributed,
    };
  });
}

/** A book's owners: classes, each interest's capital account, the tie to the ledger, the period's result shared, and the events. */
export function capitalStory(read: CapitalRead | null | undefined) {
  if (!read) return null;
  const classes = read.classes.map((row) => ({ ...row, feeRate: row.feeRate === null || row.feeRate === undefined ? null : num(row.feeRate) }));
  const classOf = new Map(classes.map((row) => [row.code, row]));
  const balances = ownersLedger(read.events, read.to);
  const before = ownersLedger(read.events.filter((event) => event.date < read.from));
  const totalCommitment = round([...balances.values()].reduce((sum, row) => sum + Math.max(0, row.commitment), 0));

  // The period's result, shared by the one allocation interpreter. The management fee is charged to
  // those who bear it at their own rates; every other class of income is shared by capital, or by
  // commitment until capital is called.
  const feeAccount = read.ledger.find((row) => row.role === 'MANAGEMENT_FEE_EXPENSE')?.account || null;
  const result = (read.figures?.result || []).map((row) => ({ ...row, amount: num(row.amount) }));
  const feeBooked = round(-result.filter((row) => row.account === feeAccount).reduce((sum, row) => sum + row.amount, 0));
  const active = read.interests.filter((row) => row.status === 'ACTIVE' || balances.has(row.code));
  const allocationInterests: FundInterest[] = active.map((row) => {
    const opening = before.get(row.code) || empty();
    const now = balances.get(row.code) || empty();
    return {
      id: row.code, owner: row.ownerName, classId: row.classCode, commitment: Math.max(0, now.commitment),
      openingCapital: round(opening.called - opening.distributed),
      capitalFlows: now.flows.filter((flow) => flow.date >= read.from && flow.date <= read.to),
      ...(row.feeOverride ? { feeRate: row.feeRate === null ? null : num(row.feeRate) } : {}),
      excused: row.excused || [],
    };
  });
  const anyCapital = allocationInterests.some((row) => row.openingCapital > 0 || (row.capitalFlows || []).some((flow) => flow.amount > 0));
  const terms: FundClassTerms[] = classes.map((row) => ({ id: row.code, name: row.name, key: 'CAPITAL', feeRate: row.feeRate, feeBase: row.feeBase, investments: row.investments }));
  const allocation = allocatePeriod({
    from: read.from, to: read.to, entityKey: anyCapital ? 'CAPITAL' : 'COMMITMENT', classes: terms, interests: allocationInterests,
    items: result.filter((row) => row.account !== feeAccount && row.amount !== 0).map((row) => ({ cause: `${row.account} ${row.name}`, amount: row.amount })),
  });
  const allocated = new Map(allocation.interests.map((row) => [row.interestId, row]));

  const interests = active.map((row) => {
    const now = balances.get(row.code) || empty();
    const terms = classOf.get(row.classCode);
    const feeRate = row.feeOverride ? (row.feeRate === null ? null : num(row.feeRate)) : terms?.feeRate ?? null;
    const share = allocated.get(row.code);
    return {
      code: row.code, owner: row.ownerName, ownerId: row.ownerId, ownerKind: row.ownerKind, ownerKindLabel: OWNER_KIND_LABELS[row.ownerKind] || row.ownerKind,
      classCode: row.classCode, className: terms?.name || row.classCode, measure: terms?.measure || 'CAPITAL', units: now.units, status: row.status, admittedOn: row.admittedOn, note: row.note,
      feeRate, feePercent: feeRate === null ? null : round(feeRate * 100), feeFromSideLetter: Boolean(row.feeOverride), excused: (row.excused || []).length,
      commitment: now.commitment,
      commitmentShare: totalCommitment > 0 ? round((Math.max(0, now.commitment) / totalCommitment) * 100) : 0,
      called: now.called, calledOutsideCommitment: now.calledOutside,
      unfunded: unfundedOf(now),
      received: now.received, receivable: round(now.called + now.equalisationOwed - now.received),
      equalisationOwed: now.equalisationOwed, equalisationDue: now.equalisationDue,
      /** Called inside commitment less recallable returns: what stands against the commitment. */
      calledInside: round(now.called - now.calledOutside - now.recallable),
      distributed: now.distributed, recallable: now.recallable, paid: now.paid, payable: round(now.distributed + now.equalisationDue - now.paid),
      /** Capital put in less taken out, before any share of results. */
      netContributed: round(now.called - now.distributed),
      periodFee: share ? share.fee + 0 : 0,
      periodResult: share ? round(share.total + share.fee) : 0,
      periodTotal: share ? share.total : 0,
    };
  });
  const sum = (pick: (row: (typeof interests)[number]) => number) => round(interests.reduce((total, row) => total + pick(row), 0));
  const totals = {
    interests: interests.filter((row) => row.status === 'ACTIVE').length, commitment: sum((row) => row.commitment), called: sum((row) => row.called), unfunded: sum((row) => row.unfunded),
    received: sum((row) => row.received), receivable: sum((row) => row.receivable), distributed: sum((row) => row.distributed), paid: sum((row) => row.paid),
    payable: sum((row) => row.payable), netContributed: sum((row) => row.netContributed), periodFee: sum((row) => row.periodFee), periodResult: sum((row) => row.periodResult), periodTotal: sum((row) => row.periodTotal),
  };
  const calledPercent = totals.commitment > 0 ? round(((totals.called - sum((row) => row.calledOutsideCommitment)) / totals.commitment) * 100) : 0;

  // The subledger against the ledger. Assets are debits; capital and payables are credits, so their ledger balance is turned.
  const balanceOf = (role: string) => read.ledger.find((row) => row.role === role);
  const tie = (label: string, role: string, owners: number, credit: boolean) => {
    const row = balanceOf(role);
    const ledger = row ? round(credit ? -num(row.balance) : num(row.balance)) : 0;
    return { label, role, account: row?.account || null, owners, ledger, difference: round(owners - ledger), agrees: round(owners - ledger) === 0 };
  };
  const ties = [
    tie('Capital contributions', 'CONTRIBUTED_CAPITAL', totals.called, true),
    tie('Capital contributions receivable', 'CALL_RECEIVABLE', totals.receivable, false),
    tie('Distributions', 'CAPITAL_DISTRIBUTIONS', totals.distributed, false),
    tie('Distributions payable', 'DISTRIBUTION_PAYABLE', totals.payable, true),
  ];
  const keptBy = read.keptBy || 'OFF';
  const keeper = keptBy === 'OURS'
    ? 'Capital is kept here: each call, receipt, distribution and payment books its ledger event.'
    : keptBy === 'ADMINISTRATOR'
      ? "The administrator keeps capital: events here are the owners' record only, and the ledger side comes from the administrator's entries."
      : "Capital is not part of this fund's books yet: events here are the owners' record only and book nothing. Change it under Fund book.";

  const flags: string[] = [];
  for (const row of interests) {
    if (row.unfunded < 0) flags.push(`${row.owner} has been called ${Math.abs(row.unfunded).toFixed(2)} past its commitment.`);
    if (row.receivable < 0) flags.push(`${row.owner} has paid in ${Math.abs(row.receivable).toFixed(2)} more than was called.`);
    if (row.payable < 0) flags.push(`${row.owner} has been paid ${Math.abs(row.payable).toFixed(2)} more than was distributed.`);
    if (!classOf.has(row.classCode)) flags.push(`${row.owner} is in class ${row.classCode}, which the fund does not have.`);
  }
  if (keptBy !== 'OFF') for (const row of ties) if (!row.agrees) flags.push(`${row.label}: the owners' records say ${row.owners.toFixed(2)} and the ledger${row.account ? ` (${row.account})` : ''} says ${row.ledger.toFixed(2)}.`);
  if (interests.length) flags.push(...allocation.problems);
  const feeByTerms = allocation.totals.fees;
  if (feeBooked !== 0 && round(feeBooked - feeByTerms) !== 0) flags.push(`The ledger holds a management fee of ${feeBooked.toFixed(2)} for the period; the classes' terms come to ${feeByTerms.toFixed(2)}.`);

  const ownerName = new Map(read.interests.map((row) => [row.code, row.ownerName]));
  const events = [...read.events].sort((a, b) => b.date.localeCompare(a.date) || String(b.recordedAt).localeCompare(String(a.recordedAt))).map((event) => ({
    key: event.key, kind: event.kind, kindLabel: CAPITAL_EVENT_LABELS[event.kind] || event.kind, date: event.date, status: event.status, version: event.version, posts: event.posts,
    amount: event.kind === 'TRANSFER' ? null : num(event.amount),
    what: event.kind === 'TRANSFER'
      ? `${round(num(event.detail.fraction) * 100)}% of ${ownerName.get(String(event.detail.from)) || event.detail.from} to ${ownerName.get(String(event.detail.to)) || event.detail.to}`
      : [event.detail.purpose, event.detail.character, event.detail.outsideCommitment ? 'outside commitment' : null, event.detail.recallable ? 'recallable' : null, event.detail.note].filter(Boolean).join(' · ') || null,
    dueDate: event.detail.dueDate || null, by: event.detail.recordedByName || null, cancelReason: event.detail.cancelReason || null,
    lines: (event.lines || []).map((line) => ({ interest: line.interest, owner: ownerName.get(line.interest) || line.interest, amount: num(line.amount) })),
    notice: noticeLines(read.events, event, ownerName),
  }));

  return {
    period: { from: read.from, to: read.to },
    canManage: Boolean(read.canManage),
    keptBy, keeper,
    classes: classes.map((row) => {
      const members = interests.filter((item) => item.classCode === row.code);
      return {
        code: row.code, name: row.name, measure: row.measure, status: row.status, carry: row.carry, carryLabel: CARRY_LABELS[row.carry] || row.carry,
        feeRate: row.feeRate, feePercent: row.feeRate === null ? null : round(row.feeRate * 100), feeBase: row.feeBase,
        fee: row.feeRate ? `${round(row.feeRate * 100)}% a year on ${row.feeBase === 'COMMITMENT' ? 'commitment' : 'capital'}` : 'No management fee',
        tracks: row.investments ? row.investments.length : null,
        units: units6(members.reduce((total, item) => total + item.units, 0)),
        interests: members.length, commitment: round(members.reduce((total, item) => total + item.commitment, 0)), called: round(members.reduce((total, item) => total + item.called, 0)),
      };
    }),
    interests,
    totals: { ...totals, calledPercent },
    ties,
    tiesAgree: ties.every((row) => row.agrees),
    allocation: {
      key: anyCapital ? 'Capital, weighted for the days it was in' : 'Commitment in force',
      result: allocation.totals.result, feeByTerms, feeBooked, exact: allocation.exact, days: allocation.period.days,
      note: 'Capital here is what each owner put in less took out. Shares of earlier results join the weights once allocations are kept at each close.',
    },
    /** What an investor close needs: the fund's calls inside commitment by day, and the first close's day. */
    calls: read.events.filter((event) => event.status === 'ACTIVE' && event.kind === 'CALL' && !event.detail.outsideCommitment && event.detail.purpose !== 'Rebalancing').map((event) => ({ date: event.date, amount: num(event.amount) })),
    firstClose: read.events.filter((event) => event.status === 'ACTIVE' && event.kind === 'COMMITMENT').map((event) => event.date).sort()[0] || null,
    netAssets: read.figures ? num(read.figures.closingNetAssets) : null,
    events,
    eventCount: events.filter((event) => event.status === 'ACTIVE').length,
    flags,
  };
}
export type CapitalStory = NonNullable<ReturnType<typeof capitalStory>>;

/**
 * A call or a distribution of one amount shared among the interests, to the cent: by commitment in
 * force, among the classes named (all when none is). A call inside commitment is capped at each
 * interest's unfunded commitment; what cannot be placed is returned as `short`.
 */
export function shareCapitalEvent(kind: 'CALL' | 'DISTRIBUTION', amount: number, story: Pick<CapitalStory, 'interests'>, options: { classCodes?: string[] | null; outsideCommitment?: boolean } = {}) {
  const takers = story.interests.filter((row) => row.status === 'ACTIVE' && row.commitment > 0 && (!options.classCodes?.length || options.classCodes.includes(row.classCode)));
  const shares = share(amount, takers.map((row) => ({ id: row.code, weight: row.commitment })));
  let short = 0;
  const lines = takers.map((row) => {
    let part = shares.get(row.code) || 0;
    if (kind === 'CALL' && !options.outsideCommitment && part > row.unfunded) { short = round(short + part - Math.max(0, row.unfunded)); part = Math.max(0, row.unfunded); }
    return { interest: row.code, owner: row.owner, amount: round(part) };
  }).filter((line) => line.amount !== 0);
  return { lines, total: round(lines.reduce((sum, line) => sum + line.amount, 0)), short };
}

/** The units a call issues or a distribution redeems at a price a unit, for the lines whose interest is in a class measured by units. Null when there are none. */
export function unitsDealt(lines: ReadonlyArray<{ interest: string; amount: number }>, story: Pick<CapitalStory, 'interests'>, unitPrice: number): Record<string, number> | null {
  if (!(unitPrice > 0)) return null;
  const of = new Map(story.interests.map((row) => [row.code, row]));
  const out: Record<string, number> = {};
  for (const line of lines) if (of.get(line.interest)?.measure === 'UNITS' && line.amount > 0) out[line.interest] = units6(line.amount / unitPrice);
  return Object.keys(out).length ? out : null;
}

/** Why an event cannot be recorded against the owners' records as they stand, or null. */
export function capitalEventRefusal(kind: CapitalEventKind, lines: ReadonlyArray<{ interest: string; amount: number }>, story: Pick<CapitalStory, 'interests'>, detail: { outsideCommitment?: boolean; from?: string; to?: string; fraction?: number; units?: Record<string, number> | null } = {}): string | null {
  const of = new Map(story.interests.map((row) => [row.code, row]));
  if (kind === 'EQUALISATION') return Math.round(lines.reduce((sum, line) => sum + line.amount, 0) * 100) === 0 && lines.every((line) => of.has(line.interest)) ? null : 'Equalisation moves between owners of the fund and must add to zero.';
  if (kind === 'TRANSFER') {
    if (!detail.from || !detail.to || detail.from === detail.to) return 'Choose the interest the transfer comes from and a different one it goes to.';
    if (!of.has(detail.from) || !of.has(detail.to)) return 'The fund has no such interest.';
    if (!(Number(detail.fraction) > 0) || Number(detail.fraction) > 1) return 'Give the part moved as a percentage above 0, up to 100.';
    return null;
  }
  if (!lines.length) return 'Give an amount for at least one owner.';
  for (const line of lines) {
    const row = of.get(line.interest);
    if (!row) return `The fund has no interest ${line.interest}.`;
    const amount = round(line.amount);
    if (kind !== 'COMMITMENT' && amount < 0) return 'Amounts are positive. To take an event back, cancel it.';
    const dealt = num(detail.units?.[line.interest]);
    if (dealt < 0) return 'Units are positive.';
    if (dealt > 0 && (row.measure !== 'UNITS' || (kind !== 'CALL' && kind !== 'DISTRIBUTION'))) return `${row.owner} is not in a class measured by units, or this event deals in none.`;
    if (kind === 'CALL' && row.measure === 'UNITS' && !(dealt > 0)) return `${row.owner} is in a class measured by units: give the price a unit, so the units issued can be worked out.`;
    if (kind === 'DISTRIBUTION' && dealt > row.units) return `${row.owner} holds ${row.units} units; this redeems ${dealt}.`;
    if (kind === 'COMMITMENT' && round(row.commitment + amount) < round(row.called - row.calledOutsideCommitment - row.recallable)) return `${row.owner} has already been called more than that commitment would leave.`;
    if (kind === 'CALL' && !detail.outsideCommitment && amount > row.unfunded) return `${row.owner} has ${row.unfunded.toFixed(2)} of commitment left to call; this calls ${amount.toFixed(2)}. Mark the call as outside commitment if it is on top.`;
    if (kind === 'RECEIPT' && amount > row.receivable) return `${row.owner} owes ${row.receivable.toFixed(2)} on calls; this receives ${amount.toFixed(2)}.`;
    if (kind === 'PAYMENT' && amount > row.payable) return `${row.owner} is owed ${row.payable.toFixed(2)} of distributions; this pays ${amount.toFixed(2)}.`;
  }
  return null;
}
