/**
 * Each owner's capital account (docs/FUND_ACCOUNTING.md, section 6): what it put in and took out,
 * and its share of every period's result. Pure. Periods kept at the close are read as kept; the
 * stretch after the last one kept is worked out by the one allocation interpreter (allocate.ts)
 * and marked as not kept. The records and rules are in
 * supabase/migrations/20270110190000_accounting_owner_allocations.sql.
 */
import { allocatePeriod, share, timeWeightedCapital, type FundClassTerms, type FundInterest } from './allocate';
import { ownersLedger, type CapitalRead } from './capital';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100 + 0;
const num = (value: unknown) => Number(value) || 0;

export const FEE_CAUSE = 'Management fee';
export const CARRY_CAUSE = 'Carried interest';

export interface AllocationLine { interest: string; cause: string; amount: number }
export interface OwnerAllocationsRead {
  lockedThrough: string | null; keptThrough: string | null; openFrom: string;
  openFigures: CapitalRead['figures'];
  kept: Array<{ from: string; periodEnd: string; version: number; total: number; lines: AllocationLine[]; keptAt: string; by: string | null }>;
}

type Parts = { fee: number; carry: number; other: number };
const none = (): Parts => ({ fee: 0, carry: 0, other: 0 });
const partOf = (cause: string): keyof Parts => (cause === FEE_CAUSE ? 'fee' : cause === CARRY_CAUSE ? 'carry' : 'other');
const sumParts = (parts: Parts) => round(parts.fee + parts.carry + parts.other);

/**
 * Each interest's allocated results to a day, from the kept periods and the transfers between
 * owners in the order they happened: a transfer moves its part of what was allocated so far.
 */
function allocatedTo(read: CapitalRead, kept: OwnerAllocationsRead['kept'], through: string | null, before?: string): Map<string, Parts> {
  const out = new Map<string, Parts>();
  const of = (code: string) => { if (!out.has(code)) out.set(code, none()); return out.get(code)!; };
  const inRange = (day: string) => (through ? day <= through : true) && (before ? day < before : true);
  const steps: Array<{ day: string; order: number; run: () => void }> = [];
  for (const period of kept) {
    if (!inRange(period.periodEnd)) continue;
    steps.push({ day: period.periodEnd, order: 1, run: () => { for (const line of period.lines) { const row = of(line.interest); const key = partOf(line.cause); row[key] = round(row[key] + num(line.amount)); } } });
  }
  for (const event of read.events) {
    if (event.status !== 'ACTIVE' || event.kind !== 'TRANSFER' || !inRange(event.date)) continue;
    steps.push({ day: event.date, order: 0, run: () => {
      const from = of(String(event.detail.from));
      const target = of(String(event.detail.to));
      const fraction = Math.min(1, Math.max(0, num(event.detail.fraction)));
      for (const key of ['fee', 'carry', 'other'] as const) { const moved = round(from[key] * fraction); from[key] = round(from[key] - moved); target[key] = round(target[key] + moved); }
    } });
  }
  steps.sort((a, b) => a.day.localeCompare(b.day) || a.order - b.order).forEach((step) => step.run());
  return out;
}

/**
 * The result of a stretch of days shared among the owners, to the cent, adding to what the ledger
 * holds: the management fee in the ledger among those who bear it in proportion to their own
 * terms, carried interest among the owners whose class pays it, and every other class of income
 * by capital weighted for the days it was in (by commitment until capital is called).
 */
export function allocateStretch(read: CapitalRead, from: string, to: string, figures: CapitalRead['figures'], allocatedBefore: Map<string, Parts>) {
  const result = (figures?.result || []).map((row) => ({ ...row, amount: num(row.amount) })).filter((row) => round(row.amount) !== 0);
  const account = (role: string) => read.ledger.find((row) => row.role === role)?.account || null;
  const feeAccount = account('MANAGEMENT_FEE_EXPENSE');
  const carryAccount = account('CARRY_EXPENSE');
  const balances = ownersLedger(read.events, to);
  const before = ownersLedger(read.events.filter((event) => event.date < from));
  const classOf = new Map(read.classes.map((row) => [row.code, row]));
  const active = read.interests.filter((row) => (row.status === 'ACTIVE' || balances.has(row.code)) && classOf.has(row.classCode));
  const interests: FundInterest[] = active.map((row) => {
    const opening = before.get(row.code);
    const now = balances.get(row.code);
    return {
      id: row.code, owner: row.ownerName, classId: row.classCode, commitment: Math.max(0, now?.commitment || 0),
      openingCapital: round((opening ? opening.called - opening.distributed : 0) + sumParts(allocatedBefore.get(row.code) || none())),
      capitalFlows: (now?.flows || []).filter((flow) => flow.date >= from && flow.date <= to),
      ...(row.feeOverride ? { feeRate: row.feeRate === null ? null : num(row.feeRate) } : {}),
      excused: row.excused || [],
    };
  });
  const anyCapital = interests.some((row) => row.openingCapital > 0 || (row.capitalFlows || []).some((flow) => flow.amount > 0));
  const key = anyCapital ? 'CAPITAL' as const : 'COMMITMENT' as const;
  const terms: FundClassTerms[] = read.classes.map((row) => ({ id: row.code, name: row.name, key: 'CAPITAL', feeRate: row.feeRate === null || row.feeRate === undefined ? null : num(row.feeRate), feeBase: row.feeBase, investments: row.investments }));
  const general = result.filter((row) => row.account !== feeAccount && row.account !== carryAccount);
  const worked = allocatePeriod({ from, to, entityKey: key, classes: terms, interests, items: general.map((row) => ({ cause: `${row.account} ${row.name}`, amount: row.amount })) });
  const weight = (row: FundInterest) => (key === 'COMMITMENT' ? row.commitment : timeWeightedCapital(row.openingCapital, row.capitalFlows || [], from, to));

  const lines: AllocationLine[] = [];
  const problems = [...worked.problems];
  for (const owner of worked.interests) for (const line of owner.lines) if (line.cause !== 'MANAGEMENT_FEE' && round(line.amount) !== 0) lines.push({ interest: owner.interestId, cause: line.cause, amount: round(line.amount) });
  const special = (accountCode: string | null, cause: string, weights: Array<{ id: string; weight: number }>, nobody: string) => {
    const amount = round(result.filter((row) => row.account === accountCode).reduce((sum, row) => sum + row.amount, 0));
    if (!accountCode || amount === 0) return;
    const takers = weights.some((row) => row.weight > 0) ? weights : interests.map((row) => ({ id: row.id, weight: weight(row) }));
    if (!weights.some((row) => row.weight > 0)) problems.push(nobody);
    const shares = share(amount, takers);
    let placed = 0;
    for (const [id, part] of shares) if (round(part) !== 0) { lines.push({ interest: id, cause, amount: round(part) }); placed = round(placed + part); }
    if (placed !== amount) problems.push(`${cause}: ${amount.toFixed(2)} is in the ledger and no owner takes it.`);
  };
  special(feeAccount, FEE_CAUSE, worked.fees.map((row) => ({ id: row.interestId, weight: row.amount })), 'The ledger holds a management fee and no owner bears one by its terms, so it is shared like other income.');
  special(carryAccount, CARRY_CAUSE, interests.filter((row) => classOf.get(row.classId)?.carry === 'PAYS').map((row) => ({ id: row.id, weight: weight(row) })), 'The ledger holds carried interest and no owner is in a class that pays it, so it is shared like other income.');
  const total = round(lines.reduce((sum, line) => sum + line.amount, 0));
  const ledgerResult = round(result.reduce((sum, row) => sum + row.amount, 0));
  return { from, to, key: anyCapital ? 'Capital, weighted for the days it was in' : 'Commitment in force', lines, total, ledgerResult, exact: total === ledgerResult, feeByTerms: worked.totals.fees, problems };
}

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** The owners' capital accounts for a period and since the fund began, the periods kept, and what can be kept next. */
export function capitalAccountsStory(read: CapitalRead | null | undefined, allocations: OwnerAllocationsRead | null | undefined) {
  if (!read || !allocations) return null;
  const kept = allocations.kept.map((row) => ({ ...row, total: num(row.total), lines: (row.lines || []).map((line) => ({ ...line, amount: num(line.amount) })) }));
  const openFrom = allocations.openFrom || read.from;
  const open = allocations.openFigures && openFrom <= read.to
    ? allocateStretch(read, openFrom, read.to, allocations.openFigures, allocatedTo(read, kept, null, openFrom))
    : null;
  const openParts = new Map<string, Parts>();
  for (const line of open?.lines || []) { if (!openParts.has(line.interest)) openParts.set(line.interest, none()); const row = openParts.get(line.interest)!; const key = partOf(line.cause); row[key] = round(row[key] + line.amount); }

  const allocatedOpening = allocatedTo(read, kept, null, read.from);
  const allocatedClosing = allocatedTo(read, kept, read.to);
  const ledgerOpening = ownersLedger(read.events.filter((event) => event.date < read.from));
  const ledgerClosing = ownersLedger(read.events, read.to);
  const className = new Map(read.classes.map((row) => [row.code, row.name]));
  const paid = (code: string, kind: 'CALL' | 'DISTRIBUTION', from: string | null) => round(read.events
    .filter((event) => event.status === 'ACTIVE' && event.kind === kind && event.date <= read.to && (!from || event.date >= from))
    .reduce((sum, event) => sum + (event.lines || []).filter((line) => line.interest === code).reduce((part, line) => part + num(line.amount), 0), 0));
  const keptIn = (code: string, from: string | null) => {
    const parts = none();
    for (const period of kept) if (period.periodEnd <= read.to && (!from || period.periodEnd >= from)) for (const line of period.lines) if (line.interest === code) { const key = partOf(line.cause); parts[key] = round(parts[key] + line.amount); }
    return parts;
  };
  const causes = (code: string) => {
    const by = new Map<string, number>();
    const add = (line: AllocationLine) => { if (line.interest === code) by.set(line.cause, round((by.get(line.cause) || 0) + line.amount)); };
    for (const period of kept) if (period.periodEnd >= read.from && period.periodEnd <= read.to) period.lines.forEach(add);
    (open?.lines || []).forEach(add);
    return [...by].filter(([, amount]) => amount !== 0).map(([cause, amount]) => ({ cause, amount })).sort((a, b) => a.cause.localeCompare(b.cause));
  };

  const unitClass = new Set(read.classes.filter((row) => row.measure === 'UNITS').map((row) => row.code));
  const codes = read.interests.filter((row) => row.status === 'ACTIVE' || ledgerClosing.has(row.code) || allocatedClosing.has(row.code) || openParts.has(row.code));
  const accounts = codes.map((row) => {
    const start = ledgerOpening.get(row.code);
    const end = ledgerClosing.get(row.code);
    const provisional = openParts.get(row.code) || none();
    const opening = round((start ? start.called - start.distributed : 0) + sumParts(allocatedOpening.get(row.code) || none()));
    const closing = round((end ? end.called - end.distributed : 0) + sumParts(allocatedClosing.get(row.code) || none()) + sumParts(provisional));
    const column = (from: string | null, openingBalance: number) => {
      const keptParts = keptIn(row.code, from);
      const contributions = paid(row.code, 'CALL', from);
      const distributions = paid(row.code, 'DISTRIBUTION', from);
      const fee = round(keptParts.fee + provisional.fee);
      const carry = round(keptParts.carry + provisional.carry);
      const result = round(keptParts.other + provisional.other);
      return { opening: openingBalance, contributions, distributions, result, fee, carry, transfers: round(closing - openingBalance - contributions + distributions - result - fee - carry), closing };
    };
    return {
      code: row.code, owner: row.ownerName, classCode: row.classCode, className: className.get(row.classCode) || row.classCode, status: row.status,
      commitment: end?.commitment || 0,
      units: unitClass.has(row.classCode) ? end?.units || 0 : null as number | null,
      navPerUnit: unitClass.has(row.classCode) && (end?.units || 0) > 0 ? Math.round((closing / end!.units) * 1e4) / 1e4 : null as number | null,
      unfunded: end ? round(end.commitment - (end.called - end.calledOutside) + end.recallable) : 0,
      period: column(read.from, opening),
      inception: column(null, 0),
      causes: causes(row.code),
      share: 0,
    };
  });
  const totalClosing = round(accounts.reduce((sum, row) => sum + row.period.closing, 0));
  for (const row of accounts) row.share = totalClosing > 0 ? round((row.period.closing / totalClosing) * 100) : 0;
  const fields = ['opening', 'contributions', 'distributions', 'result', 'fee', 'carry', 'transfers', 'closing'] as const;
  const total = (pick: 'period' | 'inception') => Object.fromEntries(fields.map((field) => [field, round(accounts.reduce((sum, row) => sum + row[pick][field], 0))])) as Record<(typeof fields)[number], number>;
  const totals = { period: total('period'), inception: total('inception'), commitment: round(accounts.reduce((sum, row) => sum + row.commitment, 0)), unfunded: round(accounts.reduce((sum, row) => sum + row.unfunded, 0)) };

  const netAssets = read.figures ? round(num(read.figures.closingNetAssets)) : null;
  const tie = netAssets === null || !accounts.length ? null : { owners: totalClosing, ledger: netAssets, difference: round(totalClosing - netAssets), agrees: round(totalClosing - netAssets) === 0 };

  // What can be kept next: the stretch after the last period kept, once its days are locked.
  const locked = allocations.lockedThrough;
  const waitingOn = !open ? null
    : !accounts.length ? 'Add the owners under Capital first.'
    : !open.lines.length ? 'The ledger holds no result for these days.'
    : !open.exact ? 'Part of the result reaches no owner. See the flags.'
    : !locked || locked < read.to ? `The book is locked through ${locked || 'no day'}. Lock it through ${read.to} first: an allocation is kept on figures that can no longer move.`
    : null;
  const toKeep = open ? { from: open.from, to: open.to, key: open.key, total: open.total, ledgerResult: open.ledgerResult, lines: open.lines, waitingOn, canKeep: Boolean(read.canManage && !waitingOn) } : null;
  const standing = !open || !open.lines.length ? (kept.length ? 'Kept' : 'Nothing to allocate') : allocations.keptThrough && allocations.keptThrough >= read.from ? `Kept through ${allocations.keptThrough}; later days worked out` : 'Worked out, not kept';

  const newest = kept.length ? kept[kept.length - 1].periodEnd : null;
  const flags: string[] = [];
  if (open) flags.push(...open.problems);
  if (tie && !tie.agrees && accounts.length) flags.push(`The owners' capital accounts add to ${tie.owners.toFixed(2)} and the ledger's net assets are ${tie.ledger.toFixed(2)}.${kept.length || open?.lines.length ? '' : ' No result has been allocated yet.'}`);
  const straddles = kept.find((row) => row.from < read.from && row.periodEnd >= read.from);
  if (straddles) flags.push(`The period shown starts inside the kept period ${straddles.from} to ${straddles.periodEnd}, which is counted whole.`);

  return {
    period: { from: read.from, to: read.to },
    canManage: Boolean(read.canManage),
    standing,
    keptThrough: allocations.keptThrough, lockedThrough: locked,
    accounts, totals, tie, toKeep,
    /** Each class measured by units: units outstanding, the class's net assets (its owners' closing balances) and the value of a unit. */
    unitClasses: read.classes.filter((row) => row.measure === 'UNITS').map((row) => {
      const members = accounts.filter((item) => item.classCode === row.code);
      const units = Math.round(members.reduce((sum, item) => sum + (item.units || 0), 0) * 1e6) / 1e6;
      const netAssets = round(members.reduce((sum, item) => sum + item.period.closing, 0));
      return { code: row.code, name: row.name, owners: members.length, units, netAssets, navPerUnit: units > 0 ? Math.round((netAssets / units) * 1e4) / 1e4 : null };
    }),
    kept: [...kept].reverse().map((row) => ({ from: row.from, periodEnd: row.periodEnd, version: row.version, total: row.total, owners: new Set(row.lines.map((line) => line.interest)).size, keptAt: row.keptAt, by: row.by, canTakeBack: Boolean(read.canManage && row.periodEnd === newest) })),
    flags,
  };
}
export type CapitalAccountsStory = NonNullable<ReturnType<typeof capitalAccountsStory>>;

const cell = (value: string | number | null) => (typeof value === 'number' ? value.toFixed(2) : `"${String(value ?? '').replace(/"/g, '""')}"`);

/** One owner's capital account statement as CSV: the period beside since inception. */
export function capitalAccountCsv(story: CapitalAccountsStory, code: string, fund: string): string {
  const account = story.accounts.find((row) => row.code === code);
  if (!account) return '';
  const rows: Array<[string, number | string | null, number | string | null]> = [
    ['Capital account statement', fund, null], ['Owner', account.owner, null], ['Class', account.className, null], ['Period', `${story.period.from} to ${story.period.to}`, null], ['Allocation', story.standing, null],
    ['', 'Period', 'Since inception'],
    ['Opening balance', account.period.opening, account.inception.opening],
    ['Contributions', account.period.contributions, account.inception.contributions],
    ['Distributions', -account.period.distributions, -account.inception.distributions],
    ['Net income and gains', account.period.result, account.inception.result],
    ['Management fee', account.period.fee, account.inception.fee],
    ['Carried interest', account.period.carry, account.inception.carry],
    ['Transfers', account.period.transfers, account.inception.transfers],
    ['Closing balance', account.period.closing, account.inception.closing],
    ['Commitment', account.commitment, null], ['Unfunded commitment', account.unfunded, null], ['Share of the fund (%)', account.share, null],
    ['', null, null], ['The period by class of income', null, null],
    ...account.causes.map((row): [string, number, null] => [row.cause, row.amount, null]),
  ];
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}
