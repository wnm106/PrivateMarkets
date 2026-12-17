/**
 * A fund's management fee and carried interest for a period (docs/FUND_ACCOUNTING.md, sections 7
 * and 8), told from the owners' records and the fund's terms. Pure. The fee is the allocation
 * interpreter's (each owner's own rate on its own base); the carry is the waterfall interpreter's
 * (a liquidation at net assets). The records and rules are in
 * supabase/migrations/20270110180000_accounting_fees_and_carry.sql.
 */
import { capitalStory, type CapitalRead } from './capital';
import type { CapitalAccountsStory } from './capital-accounts';
import type { CarryTerms } from './waterfall';
import { waterfallStory } from './waterfall-story';

const round = (amount: number) => Math.round((amount + Number.EPSILON) * 100) / 100;
const num = (value: unknown) => Number(value) || 0;

export interface FeesCarryRead {
  from: string; to: string; canManage: boolean; feesKeptBy: string | null; carryKeptBy: string | null;
  terms: { carryRate: number; preferredRate: number; compounding: 'SIMPLE' | 'COMPOUND'; catchUpShare: number; note: string | null; setAt: string } | null;
  accruals: Array<{ kind: 'MANAGEMENT_FEE' | 'CARRY'; periodEnd: string; from: string | null; amount: number; version: number; bookedAt: string }>;
  ledger: Array<{ role: string; account: string | null; balance: number; period: number }>;
}

const KEEPER_NOTE: Record<string, string> = {
  OURS: 'Kept here: the accrual books an expense and a payable.',
  ADMINISTRATOR: "The administrator keeps this part: it is worked out here as a check and nothing is booked. The ledger side comes from the administrator's entries.",
  OFF: "Not part of this fund's books: it is worked out here and nothing is booked. Change it under Fund book.",
};

/** The period's fee by owner and the carry accrued at the end day, each against what is booked. */
export function feesAndCarryStory(read: FeesCarryRead | null | undefined, capitalRead: CapitalRead | null | undefined, accounts?: CapitalAccountsStory | null) {
  const capital = capitalStory(capitalRead);
  if (!read || !capital || !capitalRead) return null;
  const ledger = (role: string) => read.ledger.find((row) => row.role === role);
  const accruals = read.accruals.map((row) => ({ ...row, amount: num(row.amount) }));

  // The management fee: each owner's own rate, for the period above the tabs.
  const feeBooked = accruals.find((row) => row.kind === 'MANAGEMENT_FEE' && row.periodEnd === read.to) || null;
  const feeByTerms = capital.allocation.feeByTerms;
  const feeKept = read.feesKeptBy || 'OFF';
  const fee = {
    keptBy: feeKept, keeper: KEEPER_NOTE[feeKept] || KEEPER_NOTE.OFF,
    days: capital.allocation.days,
    owners: capital.interests.filter((row) => row.periodFee !== 0 || row.feePercent !== null).map((row) => ({
      code: row.code, owner: row.owner, className: row.className, feePercent: row.feePercent, fromSideLetter: row.feeFromSideLetter, commitment: row.commitment, fee: row.periodFee,
    })),
    exempt: capital.interests.filter((row) => row.feePercent === null).map((row) => row.owner),
    byTerms: feeByTerms,
    booked: feeBooked ? feeBooked.amount : null,
    inLedger: round(num(ledger('MANAGEMENT_FEE_EXPENSE')?.period)),
    payable: round(-num(ledger('MANAGEMENT_FEE_PAYABLE')?.balance)),
    toBook: round(feeByTerms - (feeBooked ? feeBooked.amount : 0)),
    canBook: Boolean(read.canManage && feeKept === 'OURS' && round(feeByTerms - (feeBooked ? feeBooked.amount : 0)) !== 0),
  };

  // Carry: each owner whose class pays it runs its own dated capital through the waterfall, on its share of a liquidation at net assets (waterfall-story.ts).
  const paying = new Set(capital.interests.filter((row) => capital.classes.find((item) => item.code === row.classCode)?.carry === 'PAYS').map((row) => row.code));
  const receivers = capital.interests.filter((row) => capital.classes.find((item) => item.code === row.classCode)?.carry === 'RECEIVES').map((row) => row.owner);
  const carryAccrued = round(-num(ledger('CARRY_PAYABLE')?.balance));
  const earlier = round(accruals.filter((row) => row.kind === 'CARRY' && row.periodEnd < read.to).reduce((sum, row) => sum + row.amount, 0));
  const carryBooked = accruals.find((row) => row.kind === 'CARRY' && row.periodEnd === read.to) || null;
  // Net assets before carry: the ledger's net assets with the carry already accrued added back.
  const netAssetsBeforeCarry = round(num(capital.netAssets) + carryAccrued);
  const terms: CarryTerms | null = read.terms ? { carryRate: num(read.terms.carryRate), preferredRate: num(read.terms.preferredRate), compounding: read.terms.compounding, catchUpShare: num(read.terms.catchUpShare) } : null;
  const waterfall = waterfallStory({ read: capitalRead, story: capital, to: read.to, terms: read.terms, carryAccrued, accounts });
  const payingNetAssets = waterfall && terms ? waterfall.fund.distributable : 0;
  const share = netAssetsBeforeCarry > 0 ? Math.min(1, Math.max(0, payingNetAssets / netAssetsBeforeCarry)) : 0;
  const worked = waterfall && waterfall.owners.length && !waterfall.waitingOn ? {
    asOf: read.to, netAssets: waterfall.fund.distributable, unreturnedCapital: waterfall.fund.unreturnedCapital, preferredOutstanding: waterfall.fund.preferredOutstanding,
    tiers: waterfall.fund.tiers, earned: waterfall.fund.earned, paid: 0, accrued: waterfall.fund.earned, clawback: 0, toOwners: waterfall.fund.toOwners,
  } : null;
  const carryKept = read.carryKeptBy || 'OFF';
  const change = worked ? round(worked.earned - earlier) : 0;
  const carry = {
    keptBy: carryKept, keeper: KEEPER_NOTE[carryKept] || KEEPER_NOTE.OFF,
    terms: terms ? { ...terms, carryPercent: round(terms.carryRate * 100), preferredPercent: round(terms.preferredRate * 100), catchUpPercent: round(terms.catchUpShare * 100), note: read.terms!.note } : null,
    payingOwners: paying.size, receivers,
    netAssets: num(capital.netAssets), netAssetsBeforeCarry, payingShare: round(share * 100), payingNetAssets,
    worked,
    accruedBefore: earlier,
    change,
    booked: carryBooked ? carryBooked.amount : null,
    accruedInLedger: carryAccrued,
    toBook: round(change - (carryBooked ? carryBooked.amount : 0)),
    canBook: Boolean(read.canManage && carryKept === 'OURS' && worked && round(change - (carryBooked ? carryBooked.amount : 0)) !== 0),
    waitingOn: !terms ? 'Set the carry terms below.' : !paying.size ? 'No owner is in a class that pays carry.' : null,
  };

  const flags: string[] = [];
  if (feeKept !== 'OFF' && round(fee.inLedger - fee.byTerms) !== 0 && (fee.inLedger !== 0 || feeKept === 'ADMINISTRATOR')) flags.push(`Management fee: the terms come to ${fee.byTerms.toFixed(2)} for the period and the ledger holds ${fee.inLedger.toFixed(2)}.`);
  if (worked && carryKept !== 'OFF' && round(carryAccrued - worked.earned) !== 0 && (carryAccrued !== 0 || carryKept === 'ADMINISTRATOR')) flags.push(`Carried interest: a liquidation at net assets gives ${worked.earned.toFixed(2)} and the ledger has ${carryAccrued.toFixed(2)} accrued.`);
  if (worked && worked.clawback > 0) flags.push(`Carry paid is ${worked.clawback.toFixed(2)} more than a liquidation today would give: a clawback.`);

  return {
    period: { from: read.from, to: read.to },
    canManage: Boolean(read.canManage),
    fee, carry,
    /** The waterfall by owner and in total, which the carry above is the total of. The Waterfall tabs draw it. */
    waterfall,
    accruals: accruals.map((row) => ({ ...row, kindLabel: row.kind === 'CARRY' ? 'Carried interest' : 'Management fee' })),
    flags,
    note: "The paying owners' share of net assets is taken by capital put in less taken out, until each period's allocation to owners is kept at the close.",
  };
}
export type FeesCarryStory = NonNullable<ReturnType<typeof feesAndCarryStory>>;
