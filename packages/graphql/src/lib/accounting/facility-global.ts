/**
 * The global facility and what we hold of it: the story from the whole facility, as the agent sees it
 * for every lender, down to our books' positions, with the share held outside the platform.
 *
 * The facility's global figures are values on file on the security, read at the end day as known on
 * the Knowledge date (CURRENT_OUTSTANDING_AMOUNT, GLOBAL_COMMITMENT_AMOUNT, FACILITY_ROLE). Our share is
 * never stored: it is our holders' funded par over the global outstanding on the same day. When no
 * outstanding is on file, the Amount on the contract in force stands in and says so. Pure: no React,
 * no database. See docs/INVESTMENT_ACCOUNTING.md, section 4, "Global and positional".
 */

import { dayBefore } from './days';
import { cents, money } from './money';

export const FACILITY_ROLE_LABELS: Record<string, string> = {
  LENDER: 'Lender',
  ADMINISTRATIVE_AGENT: 'Administrative agent',
  LENDER_AND_AGENT: 'Lender and administrative agent',
};

/** One global value on file, with the day it took effect. */
export interface GlobalValue<T> {
  value: T;
  from: string | null;
}

/** The facility's global values on file, read at each day asked for (as known on the Knowledge date). */
export interface GlobalOnFile {
  outstanding: GlobalValue<number> | null;
  commitment: GlobalValue<number> | null;
  role: GlobalValue<string> | null;
  /** The outstanding and commitment on each day read, oldest first. */
  history: Array<{ date: string; outstanding: number | null; commitment: number | null }>;
}

export interface FacilityGlobalInput {
  facility: string;
  securityId: string;
  from: string;
  to: string;
  holders: Array<{ book: string; bookId: string; position: string; positionId: string; par: number; unfunded: number | null }>;
  /** The contract in force at the end day and the Amount it states, when it states one. */
  contract: { id: string; name: string; amount: number | null } | null;
  /** The values on file; null while they have not been read. */
  onFile: GlobalOnFile | null;
  /** Our holders' face moves (lots bought, PIK, paydowns, sales), each signed, to work our par back by day. */
  parMoves: Array<{ date: string; face: number; what: string }>;
}

export interface GlobalIssue {
  key: string;
  tab: 'global';
  title: string;
  detail: string;
}

const shown = (value: number) => Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (num: number, den: number | null) => (den ? Math.round((num / den) * 1e4) / 1e2 : null);
const SERIES_CAP = 40;

/** The facility from global to held: its size, who holds it (ours by book, the rest outside), and our share over time. */
export function facilityGlobal(input: FacilityGlobalInput) {
  const onFile = input.onFile;
  const ourPar = money(input.holders.reduce((sum, holder) => sum + holder.par, 0));
  const ourUnfunded = money(input.holders.reduce((sum, holder) => sum + (holder.unfunded || 0), 0));
  const ourCommitment = money(ourPar + ourUnfunded);

  // Global means the funded outstanding across every lender. The contract's Amount stands in only when no outstanding is on file.
  const fromContract = !onFile?.outstanding && input.contract?.amount != null;
  const source: 'ON_FILE' | 'CONTRACT' | 'NONE' = onFile?.outstanding ? 'ON_FILE' : fromContract ? 'CONTRACT' : 'NONE';
  const outstanding = onFile?.outstanding ? onFile.outstanding.value : fromContract ? input.contract!.amount : null;
  // The global outstanding the day before the period starts, for the roll from opening to closing.
  const openingDay = dayBefore(input.from);
  const openingOutstanding = source === 'CONTRACT' ? outstanding
    : source === 'ON_FILE' ? [...(onFile?.history || [])].sort((a, b) => b.date.localeCompare(a.date)).find((item) => item.date <= openingDay)?.outstanding ?? null
    : null;
  const commitment = onFile?.commitment ? onFile.commitment.value : null;
  const undrawn = commitment != null && outstanding != null ? money(commitment - outstanding) : null;
  const outside = outstanding != null ? money(outstanding - ourPar) : null;
  const outsideCommitment = commitment != null ? money(commitment - ourCommitment) : null;
  const roleCode = onFile?.role?.value ? onFile.role.value.toUpperCase() : null;
  const role = roleCode ? { code: roleCode, label: FACILITY_ROLE_LABELS[roleCode] || onFile!.role!.value, from: onFile!.role!.from } : null;
  const weAreAgent = roleCode === 'ADMINISTRATIVE_AGENT' || roleCode === 'LENDER_AND_AGENT';

  const measures = {
    commitment,
    outstanding,
    undrawn,
    ourPar,
    ourUnfunded,
    ourCommitment,
    outside,
    outsideCommitment,
    ourSharePct: outstanding ? pct(ourPar, outstanding) : null,
    outsideSharePct: outstanding && outside != null ? pct(outside, outstanding) : null,
    ourCommitmentSharePct: commitment ? pct(ourCommitment, commitment) : null,
  };

  // Who holds it: each of our books, then everyone else as one line (the lender register is a later step).
  const holders = input.holders
    .map((holder) => ({
      book: holder.book, bookId: holder.bookId, position: holder.position, positionId: holder.positionId,
      par: holder.par, unfunded: holder.unfunded,
      sharePct: outstanding ? pct(holder.par, outstanding) : null,
      shareOfOursPct: ourPar ? pct(holder.par, ourPar) : null,
    }))
    .sort((a, b) => b.par - a.par || a.book.localeCompare(b.book));
  const outsideRow = outside != null ? {
    label: weAreAgent ? 'Other lenders (we are agent)' : 'Other lenders',
    par: outside,
    commitment: outsideCommitment,
    sharePct: measures.outsideSharePct,
  } : null;

  // Checks: ours can never be more than the whole, and the facility can never have drawn more than it committed.
  const checks = [
    {
      key: 'oursWithinGlobal', label: 'Our par is within the global outstanding',
      ok: outstanding == null ? null : cents(ourPar) <= cents(outstanding),
      detail: outstanding == null ? 'No global outstanding on file.' : `Ours ${shown(ourPar)} against ${shown(outstanding)} global.`,
    },
    {
      key: 'drawnWithinCommitment', label: 'The outstanding is within the commitment',
      ok: commitment == null || outstanding == null ? null : cents(outstanding) <= cents(commitment),
      detail: commitment == null ? 'No global commitment on file.' : `Outstanding ${outstanding == null ? '—' : shown(outstanding)} against ${shown(commitment)} committed.`,
    },
    {
      key: 'oursWithinCommitment', label: 'Our commitment is within the global commitment',
      ok: commitment == null ? null : cents(ourCommitment) <= cents(commitment),
      detail: commitment == null ? 'No global commitment on file.' : `Ours ${shown(ourCommitment)} against ${shown(commitment)} committed.`,
    },
  ];

  const issues: GlobalIssue[] = [];
  if (onFile && source === 'NONE') {
    issues.push({ key: 'global:none', tab: 'global', title: 'No global facility on file.', detail: 'Set Current Outstanding Amount (and Global Commitment Amount) on the facility from the agent\'s register, so our share and the share held outside can be shown.' });
  } else if (source === 'CONTRACT') {
    issues.push({ key: 'global:contract', tab: 'global', title: 'Global facility taken from the contract\'s Amount.', detail: `No Current Outstanding Amount is on file, so the Amount on "${input.contract!.name}" stands in. That is the size when the contract started; it does not move with paydowns or PIK.` });
  }
  for (const check of checks) {
    if (check.ok === false) issues.push({ key: `global:${check.key}`, tab: 'global', title: `${check.label}: it is not.`, detail: check.detail });
  }

  // Our share over time: the global outstanding on each day read, against our par worked back from the end day by our face moves.
  const movesIn = input.parMoves.filter((item) => item.date > input.from && item.date <= input.to && cents(item.face) !== 0);
  const ourParOn = (date: string) => money(ourPar - movesIn.filter((item) => item.date > date).reduce((sum, item) => sum + item.face, 0));
  const history = [...(onFile?.history || [])].sort((a, b) => a.date.localeCompare(b.date));
  const globalOn = (date: string) => {
    if (source === 'CONTRACT') return outstanding;
    const row = [...history].reverse().find((item) => item.date <= date);
    return row?.outstanding ?? null;
  };
  const days = [...new Set([input.from, ...history.map((item) => item.date), ...movesIn.map((item) => item.date), input.to])]
    .filter((date) => date >= input.from && date <= input.to)
    .sort();
  const kept = days.length > SERIES_CAP ? [days[0], ...days.slice(-(SERIES_CAP - 1))] : days;
  let previous: { global: number | null; ours: number } | null = null;
  const series = kept.map((date) => {
    const global = globalOn(date);
    const ours = ourParOn(date);
    const ourMoves = movesIn.filter((item) => item.date === date);
    const what: string[] = [];
    if (date === input.from) what.push('Start of the period');
    if (previous && previous.global != null && global != null && cents(global) !== cents(previous.global)) what.push(`Global ${global > previous.global ? 'up' : 'down'} ${shown(money(global - previous.global))}`);
    for (const item of ourMoves) what.push(`${item.what} ${item.face < 0 ? '-' : ''}${shown(item.face)}`);
    if (date === input.to) what.push('End day');
    previous = { global, ours };
    return { date, global, ours, outside: global != null ? money(global - ours) : null, sharePct: global ? pct(ours, global) : null, what: what.join(' · ') };
  });
  const shares = series.map((point) => point.sharePct).filter((value): value is number => value != null);

  return {
    facility: input.facility,
    asOf: input.to,
    period: { from: input.from, to: input.to },
    read: Boolean(onFile),
    source,
    contract: source === 'CONTRACT' ? input.contract : null,
    role,
    weAreAgent,
    measures,
    opening: { day: openingDay, outstanding: openingOutstanding },
    valuesFrom: {
      outstanding: onFile?.outstanding?.from ?? null,
      commitment: onFile?.commitment?.from ?? null,
    },
    holders,
    outside: outsideRow,
    checks,
    issues,
    series,
    shareRange: shares.length ? { low: Math.min(...shares), high: Math.max(...shares) } : null,
    seriesLeftOut: Math.max(0, days.length - kept.length),
  };
}

export type FacilityGlobal = ReturnType<typeof facilityGlobal>;

/** The days the global values are read on: the period's ends, each month end inside it and each day our par moves. */
export function globalReadDays(from: string, to: string, moveDays: readonly string[], cap = SERIES_CAP): string[] {
  // The day before the period too: the global outstanding the par roll opens on.
  const days = new Set<string>([dayBefore(from), from, to]);
  let cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
  for (let step = 0; step < 240; step += 1) {
    const end = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    if (end >= to) break;
    if (end > from) days.add(end);
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  for (const day of moveDays) if (day > from && day <= to) days.add(day);
  const sorted = [...days].sort();
  return sorted.length > cap ? [sorted[0], sorted[1], ...sorted.slice(-(cap - 2))] : sorted;
}

/** One holder's par from opening to closing, by movement, as its roll has it. */
export interface HolderParRoll {
  book: string;
  bookId: string;
  position: string;
  positionId: string;
  opening: number;
  broughtIn: number;
  purchases: number;
  pik: number;
  paydowns: number;
  other: number;
  closing: number;
}

export type ParColumnKey = 'global' | 'ours' | 'outside' | `holder:${string}`;

/**
 * Par from the whole facility down to what we hold, over the period: the global outstanding, ours, each
 * of our books when more than one holds it, and the share held outside, each a column that rolls on its
 * own from opening to closing. Our movements are our books' own; the global outstanding moves only by
 * what is on file for it (the agent's figure), so its change is one line, and the share held outside
 * moves by that change less ours. Ours plus outside is the global outstanding at both ends.
 */
export function parFromGlobalToHeld(global: FacilityGlobal, holders: readonly HolderParRoll[]) {
  const many = holders.length > 1;
  // With no global on file at all, only our side can roll: the global and outside columns are left out, not drawn empty.
  const known = global.source !== 'NONE';
  const columns: Array<{ key: ParColumnKey; label: string; bookId?: string; positionId?: string; position?: string }> = [
    ...(known ? [{ key: 'global' as ParColumnKey, label: global.source === 'CONTRACT' ? 'Global (contract)' : 'Global outstanding' }] : []),
    { key: 'ours', label: many ? 'Ours' : holders.length === 1 ? `Ours · ${holders[0].book}` : 'Ours' },
    ...(many ? holders.map((holder) => ({ key: `holder:${holder.bookId}:${holder.positionId}` as ParColumnKey, label: holder.book, bookId: holder.bookId, positionId: holder.positionId, position: holder.position })) : []),
    ...(known ? [{ key: 'outside' as ParColumnKey, label: global.weAreAgent ? 'Other lenders (we are agent)' : 'Held outside' }] : []),
  ];
  const add = (pick: (holder: HolderParRoll) => number) => money(holders.reduce((acc, holder) => acc + pick(holder), 0));
  const oursOpen = add((holder) => holder.opening);
  const oursClose = add((holder) => holder.closing);
  const globalOpen = global.opening.outstanding;
  const globalClose = global.measures.outstanding;
  const globalMove = globalOpen != null && globalClose != null ? money(globalClose - globalOpen) : null;
  type Values = Partial<Record<ParColumnKey, number | null>>;
  const ourMove = (key: Exclude<keyof HolderParRoll, 'book' | 'bookId' | 'position' | 'positionId'>): Values => ({
    ours: add((holder) => holder[key]),
    ...(many ? Object.fromEntries(holders.map((holder) => [`holder:${holder.bookId}:${holder.positionId}`, holder[key]])) : {}),
  });
  const balance = (key: 'opening' | 'closing', globalValue: number | null): Values => {
    const ours = key === 'opening' ? oursOpen : oursClose;
    return { global: globalValue, ...ourMove(key), outside: globalValue != null ? money(globalValue - ours) : null };
  };
  const moves: Array<{ key: string; movement: string; values: Values }> = [
    { key: 'broughtIn', movement: 'Brought in (opening balances)', values: ourMove('broughtIn') },
    { key: 'purchases', movement: 'Purchases and draws', values: ourMove('purchases') },
    { key: 'pik', movement: 'PIK capitalized to par', values: ourMove('pik') },
    { key: 'paydowns', movement: 'Paydowns and sales', values: ourMove('paydowns') },
    { key: 'other', movement: 'Other', values: ourMove('other') },
  ].filter((row) => ['purchases', 'pik', 'paydowns'].includes(row.key) || cents(row.values.ours || 0) !== 0);
  const globalRow = {
    key: 'globalChange',
    movement: 'Change in the global outstanding on file',
    values: { global: globalMove, outside: globalMove != null ? money(globalMove - (oursClose - oursOpen)) : null } as Values,
  };
  const openingRow = { key: 'opening', movement: `Opening · ${global.opening.day}`, values: balance('opening', globalOpen) };
  const closingRow = { key: 'closing', movement: `Closing · ${global.asOf}`, values: balance('closing', globalClose) };
  const body = known ? [...moves, globalRow] : moves;
  const check: Values = Object.fromEntries(columns.map(({ key }) => {
    const open = openingRow.values[key];
    const close = closingRow.values[key];
    if (open == null || close == null) return [key, null];
    return [key, money(close - open - body.reduce((acc, row) => acc + (row.values[key] || 0), 0))];
  }));
  const share = (values: Values, globalValue: number | null): Values => Object.fromEntries(columns.map(({ key }) => [key, globalValue && values[key] != null ? pct(values[key]!, globalValue) : null]));
  return {
    source: global.source,
    contract: global.contract?.name ?? null,
    period: global.period,
    columns,
    rows: [
      { ...openingRow, kind: 'balance' as const },
      ...body.map((row) => ({ ...row, kind: 'move' as const })),
      { ...closingRow, kind: 'balance' as const },
      { key: 'check', movement: 'Check', values: check, kind: 'check' as const },
      ...(known ? [
        { key: 'shareOpening', movement: `Share of global · ${global.opening.day}`, values: share(openingRow.values, globalOpen), kind: 'share' as const },
        { key: 'shareClosing', movement: `Share of global · ${global.asOf}`, values: share(closingRow.values, globalClose), kind: 'share' as const },
      ] : []),
    ],
    holds: Object.values(check).every((value) => value == null || cents(value) === 0),
    openingKnown: globalOpen != null,
  };
}

export type ParFromGlobalToHeld = ReturnType<typeof parFromGlobalToHeld>;
