/**
 * Loads one fund for `fundHome` (see fund-home.ts for what is worked out from it).
 *
 * Reads go through the shared helpers (links, values, loadEntities) with the caller's As Of and
 * Knowledge dates. The book is the fund's own positions and its sleeves' (FUND_PARENT down), as the
 * compliance engine consolidates it; a position's deal is the deal of its tranche. Hypothetical
 * (pro forma) positions are left out. The fund's shape facts come from public.shape_facts, the
 * same facts its surface rules test.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, descendantFunds, flag, isMissingFunction, knowledgeInstant, links, loadEntities, numeric, read, text } from './fund-surface';
import { defsFor, values } from './performance-store';
import { buildFundHome, FIGURE_ATTRIBUTES, type FundHome, type HomeDealInput, type HomePositionInput } from './fund-home';

/** The attribute each figure is read from. The surface binds each value it shows to the same code. */
export const HOME_ATTR = {
  fund: { nav: 'NAV', cash: 'FUND_CASH_BALANCE' },
  position: {
    marketValue: 'MARKET_VALUE', cost: 'POSITION_COST', income: 'POSITION_INCOME', grossIrr: 'POSITION_GROSS_IRR',
    coupon: 'POSITION_COUPON', mark: 'POSITION_MARK', instrument: 'POSITION_STRATEGY', hypothetical: 'POSITION_IS_HYPOTHETICAL',
  },
  deal: { strategy: 'DEAL_STRATEGY', sector: 'DEAL_SECTOR' },
} as const;

const REL = { positionFund: 'POSITION_FUND', positionTranche: 'POSITION_TRANCHE', trancheDeal: 'TRANCHE_DEAL' } as const;

async function shapeFacts(supabase: SupabaseClient, fundId: string, asOf: string, knowledge: string): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('shape_facts', { p_entity_id: fundId, p_domain_code: 'FUND', p_as_of_date: asOf, p_knowledge_date: knowledge });
  if (error) {
    if (isMissingFunction(error)) return {};
    throw new Error(error.message);
  }
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

export async function loadFundHome(
  supabase: SupabaseClient,
  args: { fundId: string; asOfDate?: string | null; knowledgeDate?: string | null },
): Promise<FundHome> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const [fund] = await loadEntities(supabase, [args.fundId]);
  if (!fund || fund.domain_code !== 'FUND') throw new Error('Fund not found');

  const tie = [asOf, knowledge] as const;
  const [sleeveIds, defs, shape] = await Promise.all([
    descendantFunds(supabase, fund.id, ...tie),
    defsFor(supabase, [
      ...Object.values(HOME_ATTR.fund), ...Object.values(HOME_ATTR.position), ...Object.values(HOME_ATTR.deal), ...FIGURE_ATTRIBUTES,
    ]),
    shapeFacts(supabase, fund.id, ...tie),
  ]);
  const holders = [fund.id, ...sleeveIds];

  const positionRels = await links(supabase, REL.positionFund, 'child_entity_id', holders, ...tie);
  const holderOf = new Map<string, string>();
  for (const row of positionRels) if (!holderOf.has(row.parent_entity_id)) holderOf.set(row.parent_entity_id, row.child_entity_id);
  const positionIds = [...holderOf.keys()];

  const trancheRels = await links(supabase, REL.positionTranche, 'parent_entity_id', positionIds, ...tie);
  const trancheOf = new Map<string, string>();
  for (const row of trancheRels) if (!trancheOf.has(row.parent_entity_id)) trancheOf.set(row.parent_entity_id, row.child_entity_id);
  const dealRels = await links(supabase, REL.trancheDeal, 'parent_entity_id', [...new Set(trancheOf.values())], ...tie);
  const dealOfTranche = new Map<string, string>();
  for (const row of dealRels) if (!dealOfTranche.has(row.parent_entity_id)) dealOfTranche.set(row.parent_entity_id, row.child_entity_id);
  const dealIds = [...new Set(dealOfTranche.values())];

  const [entities, vals] = await Promise.all([
    loadEntities(supabase, [...holders, ...positionIds, ...dealIds]),
    values(supabase, [fund.id, ...positionIds, ...dealIds], defs, ...tie),
  ]);
  const entity = new Map(entities.map((row) => [row.id, row]));
  const n = (id: string, code: string) => numeric(read(vals, id, defs.get(code)));
  const t = (id: string, code: string) => text(read(vals, id, defs.get(code))) || null;

  const P = HOME_ATTR.position;
  const positions: HomePositionInput[] = positionIds
    .filter((id) => entity.has(id) && !flag(read(vals, id, defs.get(P.hypothetical))))
    .map((id) => {
      const tranche = trancheOf.get(id);
      return {
        id,
        code: entity.get(id)?.entity_code ?? '',
        name: entity.get(id)?.entity_name || entity.get(id)?.entity_code || '',
        holdingFundId: holderOf.get(id) as string,
        dealId: tranche ? dealOfTranche.get(tranche) ?? null : null,
        marketValue: n(id, P.marketValue),
        cost: n(id, P.cost),
        income: n(id, P.income),
        grossIrr: n(id, P.grossIrr),
        coupon: t(id, P.coupon),
        mark: n(id, P.mark),
        instrument: t(id, P.instrument),
      };
    });

  const deals: HomeDealInput[] = dealIds.filter((id) => entity.has(id)).map((id) => ({
    id,
    code: entity.get(id)?.entity_code ?? '',
    name: entity.get(id)?.entity_name || entity.get(id)?.entity_code || '',
    strategy: t(id, HOME_ATTR.deal.strategy),
    sector: t(id, HOME_ATTR.deal.sector),
    figures: Object.fromEntries(FIGURE_ATTRIBUTES.map((code) => [code, n(id, code)])),
  }));

  return buildFundHome({
    asOfDate: asOf,
    knowledgeDate: knowledge,
    fund: { id: fund.id, code: fund.entity_code, name: fund.entity_name || fund.entity_code, nav: n(fund.id, HOME_ATTR.fund.nav), cash: n(fund.id, HOME_ATTR.fund.cash) },
    sleeves: sleeveIds.filter((id) => entity.has(id)).map((id) => ({ id, code: entity.get(id)?.entity_code ?? '', name: entity.get(id)?.entity_name || '' })),
    positions,
    deals,
    shape,
  });
}
