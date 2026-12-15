/**
 * An investing entity's cap table (docs/FUND_ACCOUNTING.md, section 3): what it has raised to hold
 * its assets, most senior first, and who holds each piece. Pure.
 *
 * Nothing is captured for it. It reads what the book already keeps:
 *   - its borrowings, facility by facility, from Financing;
 *   - its owners and their capital accounts, from Capital and Capital accounts;
 *   - the entities that hold it, with their share and method, from Structure;
 *   - the planned sell-downs of an owner's interest (accounting.sell_down_plans).
 * So a holding company that borrows against a deal and is owned by a fund, a co-invest vehicle and
 * an employee plan reads as one statement: the loan, then the equity, then each owner's share of
 * the equity, of the debt in front of it and of the assets behind both.
 */
export const OWNER_KIND_ORDER = ['FEEDER', 'AFFILIATE', 'CO_INVEST', 'EMPLOYEE', 'GENERAL_PARTNER', 'SPONSOR', 'MANAGEMENT', 'INVESTOR', 'OTHER'] as const;

const round = (amount: number) => Math.round((Number(amount) || 0) * 100 + Number.EPSILON) / 100 + 0;
const pct = (fraction: number) => Math.round((Number(fraction) || 0) * 1e6) / 1e4 + 0;

/** The entity's balance sheet as the Overview tab works it out. Liabilities are positive amounts owed. */
export interface CapTableSheet { assets: number; borrowings: number; payables: number; nav: number }
export interface CapTableFacility { facilityId: string; facility: string | null; closing: number; commitment: number | null; rate?: { allIn: number | null } | null }
/** One owner's capital account, from Capital accounts, with who the owner is, from Capital. */
export interface CapTableOwner {
  code: string; owner: string; ownerId: string | null; ownerKind: string; ownerKindLabel: string;
  classCode: string; className: string; units: number | null; commitment: number; unfunded: number; capital: number;
}
/** An entity that holds this one, from Structure. */
export interface CapTableHolder { holderId: string; holder: string; sharePercent: number; methodLabel: string }
/** A plan to sell part of an interest on: the rest of a bridge, or equity warehoused for co-investors. */
export interface SellDownPlanRead { interest: string; fraction: number; dueOn: string | null; toName: string | null; bridge: boolean; note: string | null; setAt: string; setByName: string | null }
export interface SellDownRead { canManage: boolean; plans: SellDownPlanRead[] }

export interface CapTableInput {
  to: string;
  sheet: CapTableSheet | null;
  facilities: ReadonlyArray<CapTableFacility>;
  owners: ReadonlyArray<CapTableOwner>;
  heldBy: ReadonlyArray<CapTableHolder>;
  sellDowns: SellDownRead | null | undefined;
}

export interface CapTableEquityLine {
  key: string;
  /** The interest's code, when the line is an owner on file under Capital. */
  interest: string | null;
  holder: string;
  holderId: string | null;
  kind: string;
  kindLabel: string;
  className: string | null;
  units: number | null;
  commitment: number | null;
  unfunded: number | null;
  /** The owner's capital account, or its share of net assets when only a holding is on file. */
  equity: number;
  sharePercent: number;
  /** Where the share comes from. */
  basis: 'CAPITAL_ACCOUNT' | 'HOLDING' | 'REMAINDER';
  /** How the holder accounts for it, when it is an entity with a holding on file. */
  methodLabel: string | null;
  /** The share its holding says, when that differs from its capital account's. */
  holdingSharePercent: number | null;
  /** The owner's share of what the entity owns and owes: its look-through to the assets. */
  attributable: { assets: number; debt: number; netAssets: number };
  sellDown: null | {
    bridge: boolean; fractionPercent: number; amount: number; dueOn: string | null; toName: string | null; note: string | null;
    overdue: boolean; sharePercentAfter: number;
  };
}

/** The cap table: the layers of capital, the debt by facility, the equity by owner and what is still to sell down. */
export function capTableStory(input: CapTableInput) {
  const { sheet } = input;
  if (!sheet) return null;
  const nav = round(sheet.nav);
  const facilities = input.facilities
    .map((row) => ({ facilityId: row.facilityId, facility: row.facility || 'Facility', drawn: round(row.closing), commitment: row.commitment == null ? null : round(row.commitment), undrawn: row.commitment == null ? null : round(Math.max(row.commitment - row.closing, 0)), allInRate: row.rate?.allIn ?? null }))
    .filter((row) => row.drawn !== 0 || (row.commitment ?? 0) !== 0)
    .sort((a, b) => b.drawn - a.drawn || a.facility.localeCompare(b.facility));
  const onFacilities = round(facilities.reduce((sum, row) => sum + row.drawn, 0));
  const borrowings = round(sheet.borrowings);
  // Borrowings on the ledger that no facility on Financing explains.
  const otherBorrowings = round(borrowings - onFacilities);
  const capitalization = round(borrowings + nav);
  const of = (amount: number) => (capitalization > 0 ? pct(amount / capitalization) : 0);

  const layers = [
    ...facilities.map((row) => ({ key: `facility:${row.facilityId}`, label: row.facility, kind: 'DEBT' as const, amount: row.drawn, sharePercent: of(row.drawn) })),
    ...(otherBorrowings !== 0 ? [{ key: 'otherBorrowings', label: facilities.length ? 'Other borrowings' : 'Borrowings', kind: 'DEBT' as const, amount: otherBorrowings, sharePercent: of(otherBorrowings) }] : []),
    { key: 'equity', label: 'Equity (net assets)', kind: 'EQUITY' as const, amount: nav, sharePercent: of(nav) },
  ];

  // ---------- the equity, owner by owner ----------
  const plans = new Map((input.sellDowns?.plans || []).map((plan) => [plan.interest, plan]));
  const holderOf = new Map(input.heldBy.map((row) => [row.holderId, row]));
  const owners = input.owners.filter((row) => row.capital !== 0 || row.commitment !== 0 || (row.units ?? 0) !== 0);
  const capitalTotal = round(owners.reduce((sum, row) => sum + row.capital, 0));
  const attributable = (fraction: number) => ({ assets: round(sheet.assets * fraction), debt: round(borrowings * fraction), netAssets: round(nav * fraction) });
  const lines: CapTableEquityLine[] = [];
  const flags: Array<{ severity: 'warn' | 'note'; text: string; key: string | null }> = [];

  if (owners.length && capitalTotal > 0) {
    const matched = new Set<string>();
    for (const row of owners) {
      const fraction = row.capital / capitalTotal;
      const holding = row.ownerId ? holderOf.get(row.ownerId) : undefined;
      if (holding) matched.add(holding.holderId);
      const plan = plans.get(row.code);
      const sold = plan ? Math.min(Math.max(plan.fraction, 0), 1) : 0;
      lines.push({
        key: `interest:${row.code}`, interest: row.code, holder: row.owner, holderId: row.ownerId, kind: row.ownerKind, kindLabel: row.ownerKindLabel,
        className: row.className, units: row.units, commitment: row.commitment, unfunded: row.unfunded,
        equity: round(row.capital), sharePercent: pct(fraction), basis: 'CAPITAL_ACCOUNT',
        methodLabel: holding?.methodLabel ?? null,
        holdingSharePercent: holding && Math.abs(holding.sharePercent - pct(fraction)) > 0.01 ? holding.sharePercent : null,
        attributable: attributable(fraction),
        sellDown: plan && sold > 0 ? {
          bridge: plan.bridge, fractionPercent: pct(sold), amount: round(row.capital * sold), dueOn: plan.dueOn, toName: plan.toName, note: plan.note,
          overdue: Boolean(plan.dueOn && plan.dueOn < input.to), sharePercentAfter: pct(fraction * (1 - sold)),
        } : null,
      });
    }
    for (const holding of input.heldBy) {
      if (!matched.has(holding.holderId)) flags.push({ severity: 'warn', key: null, text: `${holding.holder} holds ${holding.sharePercent}% of this entity under Structure but has no interest under Capital, so it is not in the equity below.` });
    }
    if (round(capitalTotal - nav) !== 0) flags.push({ severity: 'note', key: 'equity', text: `The owners' capital accounts add to ${capitalTotal.toLocaleString()} and net assets are ${nav.toLocaleString()}. Capital accounts shows the difference.` });
  } else if (input.heldBy.length) {
    // No owners on file under Capital: the holdings on Structure are the register, and what they leave is not recorded.
    let held = 0;
    for (const holding of input.heldBy) {
      const fraction = holding.sharePercent / 100;
      held += fraction;
      lines.push({
        key: `holding:${holding.holderId}`, interest: null, holder: holding.holder, holderId: holding.holderId, kind: 'AFFILIATE', kindLabel: 'Entity in the structure',
        className: null, units: null, commitment: null, unfunded: null, equity: round(nav * fraction), sharePercent: holding.sharePercent, basis: 'HOLDING',
        methodLabel: holding.methodLabel, holdingSharePercent: null, attributable: attributable(fraction), sellDown: null,
      });
    }
    if (held < 0.999999) {
      const rest = 1 - held;
      lines.push({
        key: 'remainder', interest: null, holder: 'Owners not recorded here', holderId: null, kind: 'OTHER', kindLabel: 'Not recorded',
        className: null, units: null, commitment: null, unfunded: null, equity: round(nav * rest), sharePercent: pct(rest), basis: 'REMAINDER',
        methodLabel: null, holdingSharePercent: null, attributable: attributable(rest), sellDown: null,
      });
    }
    flags.push({ severity: 'note', key: null, text: 'No owners are on file under Capital, so the equity is split by the holdings under Structure. Add the owners under Capital to name co-investors and others.' });
  } else if (owners.length) {
    flags.push({ severity: 'note', key: null, text: 'The owners on file have no capital yet, so the equity cannot be split among them.' });
  } else {
    flags.push({ severity: 'note', key: null, text: 'No owner or holder is on file for this entity. Add its owners under Capital, or the entity that holds it under Structure.' });
  }
  for (const line of lines) {
    if (line.holdingSharePercent != null) flags.push({ severity: 'warn', key: line.key, text: `${line.holder}'s capital account is ${line.sharePercent}% of the equity, but its holding under Structure says ${line.holdingSharePercent}%. Its pickup uses the holding's share.` });
    if (line.sellDown?.overdue) flags.push({ severity: 'warn', key: line.key, text: `${line.holder} was due to sell down ${line.sellDown.fractionPercent}% of its interest${line.sellDown.toName ? ` to ${line.sellDown.toName}` : ''} by ${line.sellDown.dueOn}. Book the transfer under Capital, or change the plan.` });
  }
  for (const plan of input.sellDowns?.plans || []) {
    if (plan.fraction > 0 && !lines.some((line) => line.interest === plan.interest)) flags.push({ severity: 'note', key: null, text: `A sell-down is planned for interest ${plan.interest}, which holds no capital at ${input.to}.` });
  }
  if (otherBorrowings !== 0 && facilities.length) flags.push({ severity: 'note', key: 'otherBorrowings', text: `Borrowings on the ledger are ${borrowings.toLocaleString()} and the facilities on Financing explain ${onFacilities.toLocaleString()}.` });
  flags.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'warn' ? -1 : 1));

  const order = (kind: string) => { const at = (OWNER_KIND_ORDER as readonly string[]).indexOf(kind); return at < 0 ? OWNER_KIND_ORDER.length : at; };
  lines.sort((a, b) => (a.basis === 'REMAINDER' ? 1 : 0) - (b.basis === 'REMAINDER' ? 1 : 0) || order(a.kind) - order(b.kind) || b.equity - a.equity || a.holder.localeCompare(b.holder));

  // The equity by kind of owner, now and once every planned sell-down is done (what is sold leaves the seller's kind).
  const kinds = new Map<string, { kind: string; kindLabel: string; holders: number; equity: number; sharePercent: number; sharePercentAfter: number }>();
  for (const line of lines) {
    const row = kinds.get(line.kind) || { kind: line.kind, kindLabel: line.kindLabel, holders: 0, equity: 0, sharePercent: 0, sharePercentAfter: 0 };
    row.holders += 1;
    row.equity = round(row.equity + line.equity);
    row.sharePercent = Math.round((row.sharePercent + line.sharePercent) * 1e4) / 1e4;
    row.sharePercentAfter = Math.round((row.sharePercentAfter + (line.sellDown ? line.sellDown.sharePercentAfter : line.sharePercent)) * 1e4) / 1e4;
    kinds.set(line.kind, row);
  }
  const selling = lines.filter((line) => line.sellDown);
  return {
    at: input.to,
    canPlan: Boolean(input.sellDowns?.canManage),
    flags,
    layers,
    totals: {
      capitalization, borrowings, equity: nav, assets: round(sheet.assets),
      debtPercent: of(borrowings), equityPercent: of(nav),
      debtToEquity: nav > 0 ? Math.round((borrowings / nav) * 100) / 100 : null,
      holders: lines.filter((line) => line.basis !== 'REMAINDER').length,
      toSellDown: round(selling.reduce((sum, line) => sum + (line.sellDown?.amount || 0), 0)),
      bridge: round(selling.filter((line) => line.sellDown?.bridge).reduce((sum, line) => sum + (line.sellDown?.amount || 0), 0)),
      overdue: selling.filter((line) => line.sellDown?.overdue).length,
    },
    facilities,
    equity: lines,
    byKind: [...kinds.values()].sort((a, b) => order(a.kind) - order(b.kind)),
    /** The interests a sell-down can be planned on. */
    interests: lines.filter((line) => line.interest).map((line) => ({ code: line.interest as string, label: `${line.holder} · ${line.className || ''}`.replace(/ · $/, '') })),
  };
}
export type CapTableStory = NonNullable<ReturnType<typeof capTableStory>>;
