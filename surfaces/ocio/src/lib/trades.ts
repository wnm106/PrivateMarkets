/**
 * A funding plan's life after it is staged: approve, commit, withdraw, cancel, and cancelling a
 * whole deal. Nothing is deleted. A plan's status changes, and a position's amount changes from
 * a trade date, so the record keeps what was believed and when.
 *
 * - Approve: a draft whose attestations are all cleared.
 * - Commit: an approved plan becomes a trade on the sleeve's position in the deal's investment.
 *   The first trade opens the position (a buy); later ones increase, decrease or sell it. The
 *   position's code is made from the sleeve's and the investment's codes, so the accounting
 *   system's overnight file finds the same record when its mapping builds the code the same way.
 *   Its values then outrank ours, and the trade reads as booked.
 * - Withdraw: a draft or approved plan is dropped. Nothing was traded.
 * - Cancel: a traded plan the books have not taken is busted. The position's amount is put back
 *   as it was, from the trade date, so the trade never happened. A booked trade cannot be
 *   cancelled; it is reversed with a sale or decrease of its own.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { Commitment, Deal, Fund, FundingPlan } from './types';
import { ATTEST, ATTR, DEAL_CANCELLED, PLAN, REL, isPendingPlan, isTradePlan, valueSources, writeAttribute } from './data';
import { attestState } from './eligibility';

const CREATE_POSITION = `mutation OcioOpenPosition($input: CreateEntityInput!) {
  createEntity(input: $input) { entity { id } errors { message } }
}`;
const LINK = `mutation OcioLinkTrade($input: EntityRelationshipInput!) {
  createRelationship(input: $input) { relationship { id } errors { message } }
}`;

/** The code of a sleeve's position in an investment: the key the overnight file matches on. */
export const positionCode = (fund: Pick<Fund, 'code'>, securityCode: string) => `OCIO-POS-${fund.code}-${securityCode}`.toUpperCase();

/** The sleeve's position in the deal's investment, if it has one. */
export const holdingFor = (holdings: Commitment[], fundId: string, securityId: string) =>
  holdings.find((h) => h.sleeveId === fundId && h.securityId === securityId) || null;

export type Direction = 'Buy' | 'Increase' | 'Decrease' | 'Sale';
export function directionOf(held: number, amount: number): Direction {
  if (held <= 0.5) return 'Buy';
  if (amount >= 0) return 'Increase';
  return held + amount <= 0.5 ? 'Sale' : 'Decrease';
}

/**
 * What a sleeve's trades on this deal (traded or booked plans) have put into its position.
 * The position's amount holds it, so capacity for the same deal backs it out rather than
 * counting it twice, and a pre-trade check adds only what is not traded yet.
 */
export const committedOn = (plans: FundingPlan[], fundId: string) =>
  plans.filter((p) => p.fundId === fundId && isTradePlan(p.status)).reduce((sum, p) => sum + (p.amount || 0), 0);

/** Why a plan cannot be approved yet, or null when it can. */
export function cannotApprove(plan: FundingPlan): string | null {
  if (!isPendingPlan(plan.status) || plan.status === PLAN.approved) return 'Only a draft can be approved.';
  if (!plan.amount) return 'Stage an amount first.';
  const open = ATTEST.filter((a) => attestState(a.key, plan[a.key]) !== 'ok');
  if (open.length) return `Attestations not cleared: ${open.map((a) => a.label).join(', ')}.`;
  return null;
}

async function setStatus(host: SurfaceHost, plan: FundingPlan, status: string, reason: string): Promise<string | null> {
  return writeAttribute(host, plan.id, ATTR.planStatus, status, reason.slice(0, 900));
}

export async function approvePlan(host: SurfaceHost, plan: FundingPlan, dealName: string): Promise<string | null> {
  return cannotApprove(plan) ?? setStatus(host, plan, PLAN.approved, `OCIO: ${dealName} plan for ${plan.name} approved`);
}

export const withdrawPlan = (host: SurfaceHost, plan: FundingPlan, dealName: string) =>
  setStatus(host, plan, PLAN.withdrawn, `OCIO: ${dealName} plan for ${plan.name} withdrawn before it was committed`);

/** Commit an approved plan as a trade dated the user's As Of date. */
export async function commitPlan(host: SurfaceHost, args: { plan: FundingPlan; deal: Deal; fund: Fund; holding: Commitment | null }): Promise<string | null> {
  const { plan, deal, fund, holding } = args;
  if (plan.status !== PLAN.approved) return 'Only an approved plan can be committed.';
  const amount = plan.amount || 0;
  if (Math.abs(amount) < 0.5) return 'The plan has no amount.';
  const tradeDate = host.asOfDate;
  const held = holding?.amount ?? 0;
  if (held + amount < -0.5) return `The sleeve holds ${Math.round(held)}; it cannot sell ${Math.round(-amount)}.`;
  const direction = directionOf(held, amount);
  const reason = `OCIO: ${deal.name} committed for ${fund.name} (${direction.toLowerCase()})`;

  let positionId = holding?.id ?? null;
  if (!positionId) {
    if (amount <= 0) return 'The sleeve holds none of this investment to sell.';
    const r = await host.mutate<{ createEntity: { entity: { id: string } | null; errors: Array<{ message: string }> } }>(CREATE_POSITION, {
      input: {
        entityCode: positionCode(fund, deal.securityCode),
        entityName: deal.asset || deal.name,
        domainCode: 'POSITION',
        templateCode: 'POSITION_STANDARD',
        description: `OCIO commitment of ${fund.name}, traded ${tradeDate}.`,
        attributes: {
          [ATTR.amount]: String(Math.round(amount)),
          [ATTR.tradeDate]: tradeDate,
          [ATTR.allocationYear]: `${tradeDate.slice(0, 4)} Allocation`,
          ...Object.fromEntries(ATTEST.filter((a) => plan[a.key]).map((a) => [a.position, plan[a.key]!])),
        },
        childRelationships: [
          { parentEntityId: fund.id, childEntityId: fund.id, relationshipType: 'Position of fund', relationshipCode: REL.positionFund, isPrimary: true, validFrom: tradeDate },
          { parentEntityId: deal.securityId, childEntityId: deal.securityId, relationshipType: 'Position in security', relationshipCode: REL.positionSecurity, isPrimary: true, validFrom: tradeDate },
        ],
      },
    });
    positionId = r.data?.createEntity.entity?.id ?? null;
    const failed = r.error?.message || r.data?.createEntity.errors?.[0]?.message;
    if (!positionId || failed) return failed || 'The position was not created.';
  } else {
    const failed = await writeAttribute(host, positionId, ATTR.amount, String(Math.round(held + amount)), reason, tradeDate);
    if (failed) return failed;
  }

  const link = await host.mutate<{ createRelationship: { relationship: { id: string } | null; errors: Array<{ message: string }> } }>(LINK, {
    input: { parentEntityId: plan.id, childEntityId: positionId, relationshipType: 'Trade on position', relationshipCode: REL.planPosition, isPrimary: true, validFrom: tradeDate },
  });
  const linkFailed = link.error?.message || link.data?.createRelationship.errors?.[0]?.message;
  if (linkFailed) return `The position changed, but the plan was not linked to it: ${linkFailed}`;
  for (const [code, value] of [[ATTR.planTradeDate, tradeDate], [ATTR.planDirection, direction], [ATTR.planStatus, PLAN.traded]] as const) {
    const failed = await writeAttribute(host, plan.id, code, value, reason, tradeDate);
    if (failed) return `The position changed, but the plan was not updated: ${failed}`;
  }
  return null;
}

export type BookState = { state: 'traded' | 'booked' | 'break'; ours: number | null; theirs: number | null; source: string | null };

/**
 * Whether the books have taken a trade. A trade is booked when its position's amount holds a
 * value from a source the surface did not write with (the plan's own amount shows which sources
 * those are), and it is a break when that value differs from ours.
 */
export async function bookState(host: SurfaceHost, plan: FundingPlan): Promise<BookState & { error: string | null }> {
  if (plan.status === PLAN.booked) return { state: 'booked', ours: null, theirs: null, source: null, error: null };
  if (!plan.positionId) return { state: 'traded', ours: null, theirs: null, source: null, error: null };
  const [position, own] = await Promise.all([valueSources(host, plan.positionId), valueSources(host, plan.id)]);
  const error = position.error || own.error;
  const ourSources = new Set((own.byAttribute.get(ATTR.planAmount) || []).map((v) => v.source));
  const values = position.byAttribute.get(ATTR.amount) || [];
  const theirs = values.find((v) => !ourSources.has(v.source)) || null;
  const ours = values.find((v) => ourSources.has(v.source)) || null;
  if (!theirs) return { state: 'traded', ours: ours ? Number(ours.value) : null, theirs: null, source: null, error };
  const differ = ours != null && Math.abs(Number(ours.value) - Number(theirs.value)) > 0.5;
  return { state: differ ? 'break' : 'booked', ours: ours ? Number(ours.value) : null, theirs: Number(theirs.value), source: theirs.source, error };
}

/** Why a traded plan cannot be cancelled, or null when it can. */
export function cannotCancel(plan: FundingPlan, plans: FundingPlan[]): string | null {
  if (plan.status === PLAN.booked) return 'The books have taken it. Reverse it with a sale or decrease instead.';
  if (plan.status !== PLAN.traded) return 'Only a traded plan can be cancelled.';
  const later = plans.filter((p) => p.id !== plan.id && p.positionId === plan.positionId && isTradePlan(p.status) && (p.tradeDate || '') > (plan.tradeDate || ''));
  if (later.length) return 'A later trade on the same position must be cancelled first.';
  return null;
}

/** Bust a traded plan: the position goes back to its amount before the trade, from the trade date. */
export async function cancelTrade(host: SurfaceHost, args: { plan: FundingPlan; plans: FundingPlan[]; holding: Commitment | null; dealName: string }): Promise<string | null> {
  const { plan, plans, holding, dealName } = args;
  const blocked = cannotCancel(plan, plans);
  if (blocked) return blocked;
  const book = await bookState(host, plan);
  if (book.error) return book.error;
  if (book.state !== 'traded') return `The books have taken it (${book.source}). Reverse it with a sale or decrease instead.`;
  if (!holding || !plan.tradeDate) return 'The position this trade changed was not found.';
  const reason = `OCIO: ${dealName} trade for ${plan.name} cancelled before it was booked`;
  const before = Math.max(0, holding.amount - (plan.amount || 0));
  const failed = await writeAttribute(host, holding.id, ATTR.amount, String(Math.round(before)), reason, plan.tradeDate);
  if (failed) return failed;
  return setStatus(host, plan, PLAN.cancelled, reason);
}

export type CancelDealResult = {
  withdrawn: number;
  /** Trades busted: their amounts are taken back out of the positions. */
  cancelled: number;
  /** Trades the books have taken, left in place: each needs a sale or decrease to reverse it. */
  kept: Array<{ name: string; why: string }>;
  error: string | null;
};

/**
 * Cancel a deal: its stage becomes Cancelled, every pending plan is withdrawn, and every trade
 * the books have not taken is busted, so its amount comes back out of the sleeve's position.
 * Trades on one position are busted latest first, each from the amount the one after it left.
 * A booked trade is kept and reported: it is reversed with a sale or decrease of its own.
 */
export async function cancelDeal(host: SurfaceHost, deal: Deal, holdings: Commitment[]): Promise<CancelDealResult> {
  const out: CancelDealResult = { withdrawn: 0, cancelled: 0, kept: [], error: null };
  const failed = await writeAttribute(host, deal.id, ATTR.dealStage, DEAL_CANCELLED, `OCIO: ${deal.name} cancelled`);
  if (failed) return { ...out, error: failed };
  for (const p of deal.plans.filter((x) => isPendingPlan(x.status))) {
    const e = await withdrawPlan(host, p, deal.name);
    if (e) return { ...out, error: `${p.name}: ${e}` };
    out.withdrawn += 1;
  }
  let plans = deal.plans;
  const latestFirst = deal.plans.filter((p) => isTradePlan(p.status)).sort((a, b) => (b.tradeDate || '').localeCompare(a.tradeDate || ''));
  const held = new Map<string, Commitment>();
  for (const plan of latestFirst) {
    if (plan.status === PLAN.booked) { out.kept.push({ name: plan.name, why: 'The books have taken it.' }); continue; }
    const base = plan.positionId ? holdings.find((h) => h.id === plan.positionId) : holdingFor(holdings, plan.fundId, deal.securityId);
    const holding = base ? held.get(base.id) ?? base : null;
    const e = await cancelTrade(host, { plan, plans, holding, dealName: deal.name });
    if (e) { out.kept.push({ name: plan.name, why: e }); continue; }
    out.cancelled += 1;
    plans = plans.map((p) => (p.id === plan.id ? { ...p, status: PLAN.cancelled } : p));
    if (holding) held.set(holding.id, { ...holding, amount: Math.max(0, holding.amount - (plan.amount || 0)) });
  }
  return out;
}
