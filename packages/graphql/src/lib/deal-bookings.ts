/**
 * A deal's allocation booked into its funds' positions.
 *
 * The deal page saves its allocation as proposal positions: hypothetical, one per fund
 * and tranche, tagged with the deal's code. While the deal is at Closing or Funded its
 * allocation is confirmed, and each proposal's amount is booked into its fund's real
 * position in the tranche's security: the position is created when the fund holds none,
 * and the amount is added to it when it does. When the deal steps back to Allocation or
 * earlier, or is cancelled, what was booked is taken back out.
 *
 * syncDealPositions makes the book match the deal's stage and its saved allocation, and
 * is safe to run again: each proposal keeps what it has booked (POSITION_BOOKED_AMOUNT),
 * so a change to a confirmed allocation books only the difference, and a step back takes
 * out exactly what was put in. It runs whichever way the stage changes (the deal page's
 * Confirm allocation, a record edit, the assistant) and after every allocation save.
 *
 * A booked proposal is tagged <deal>#BOOKED. A tagged scenario code counts only in a run
 * of that exact scenario, and no run uses this one, so the proposal stops counting in
 * every book: its amount is in the real position now (20261203120000).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { links, loadEntities, numeric, read, text, valuesFor, type Def, type ValueRow } from './fund-surface';
import { neighbours } from './performance-store';
import { writeGoldenValues, type GoldenListItem } from './golden-write';
import { clearCapacityCache } from './capacity-cache';

/** Stages at which a deal's allocation is confirmed and booked into positions. */
export const BOOKED_STAGES: ReadonlySet<string> = new Set(['CLOSING', 'CLOSED']);
/** The stage the deal page's Step back returns a confirmed deal to. */
export const ALLOCATION_STAGE = 'ALLOCATION';
/** The stage the deal page's Confirm allocation moves a deal to. */
export const CONFIRMED_STAGE = 'CLOSING';
const BOOKED_SUFFIX = '#BOOKED';

export const isBookedStage = (stage: string | null | undefined) => BOOKED_STAGES.has(String(stage || '').trim().toUpperCase());
/** The scenario code of a proposal whose amount is booked into a real position. */
export const bookedScenario = (dealCode: string) => `${dealCode}${BOOKED_SUFFIX}`;
/** A proposal of this deal's saved allocation, booked or not. A Hypo run's positions carry their own code. */
export const isDealProposalScenario = (code: string, dealCode: string) => !code || code === dealCode || code === bookedScenario(dealCode);
export const isBookedScenario = (code: string, dealCode: string) => code === bookedScenario(dealCode);
/** The code of the real position a booking creates: one per fund and security. */
export const bookedPositionCode = (fundCode: string, securityCode: string) => `POS-${fundCode}-${securityCode}`.toUpperCase().replace(/[^A-Z0-9_-]+/g, '-').slice(0, 120);

/** A knowledge instant after anything recorded: reads the rows still open. */
const LATEST_KNOWLEDGE = '9999-12-30T00:00:00.000Z';
const cents = (value: number) => Math.round(value * 100) / 100;
const SAME = 0.005;

/** One proposal as the sync reads it. */
export interface ProposalState {
  id: string;
  fundId: string;
  trancheId: string;
  securityId: string | null;
  unfunded: boolean;
  /** The proposal's saved amount (MARKET_VALUE: funded plus unfunded exposure). */
  amount: number;
  /** What it has booked into a real position so far. */
  booked: number;
  /** The date its booked amount was last set. */
  bookedSince: string | null;
  /** The real position it booked into, when it has. */
  bookedInto: string | null;
  scenario: string;
}

/** What one proposal must change. delta goes into (or, negative, out of) its fund's position. */
export interface BookingStep {
  proposalId: string;
  fundId: string;
  trancheId: string;
  securityId: string;
  unfunded: boolean;
  delta: number;
  /** The proposal's booked amount once the step is written. */
  want: number;
  /** The proposal's scenario code once the step is written. */
  tag: string;
  bookedInto: string | null;
}

export interface BookingPlan {
  steps: BookingStep[];
  /** Proposals whose amount stands but whose tag is out of step, such as after a re-save. */
  retags: Array<{ proposalId: string; tag: string }>;
  /** Proposals that could not be booked, and why. */
  skipped: Array<{ proposalId: string; reason: string }>;
}

/**
 * What each proposal must book or take back out. Confirmed: each proposal books its
 * saved amount. Not confirmed: each takes out what it booked.
 */
export function planBookings(proposals: ProposalState[], options: { confirmed: boolean; dealCode: string }): BookingPlan {
  const plan: BookingPlan = { steps: [], retags: [], skipped: [] };
  for (const proposal of proposals) {
    let want = options.confirmed ? cents(proposal.amount) : 0;
    if (want !== 0 && !proposal.securityId) {
      plan.skipped.push({ proposalId: proposal.id, reason: 'its tranche has no security to hold a position in' });
      want = 0;
    }
    // A position cannot hold less than nothing: a negative proposal (a sale) books nothing here.
    if (want < 0) {
      plan.skipped.push({ proposalId: proposal.id, reason: 'a negative amount is a sale, which is booked from the position itself' });
      want = 0;
    }
    const tag = want !== 0 ? bookedScenario(options.dealCode) : options.dealCode;
    const delta = cents(want - proposal.booked);
    if (Math.abs(delta) >= SAME && proposal.securityId) {
      plan.steps.push({
        proposalId: proposal.id,
        fundId: proposal.fundId,
        trancheId: proposal.trancheId,
        securityId: proposal.securityId,
        unfunded: proposal.unfunded,
        delta,
        want,
        tag,
        bookedInto: proposal.bookedInto,
      });
    } else if (proposal.scenario !== tag) {
      plan.retags.push({ proposalId: proposal.id, tag });
    }
  }
  return plan;
}

/**
 * Booked par to back out of each fund's capacity for this deal, by fund and security.
 * A portfolio's book holds its sleeves' positions, so each sleeve's amount counts for its
 * portfolio too.
 */
export function bookedParByFund(
  booked: Array<{ fundId: string; securityId: string | null; amount: number }>,
  parentOf: ReadonlyMap<string, string>,
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (fundId: string, securityId: string, amount: number) => {
    const key = `${fundId}|${securityId}`;
    out.set(key, (out.get(key) || 0) + amount);
  };
  for (const row of booked) {
    if (!row.securityId || !(row.amount > SAME)) continue;
    add(row.fundId, row.securityId, row.amount);
    const seen = new Set([row.fundId]);
    for (let parent = parentOf.get(row.fundId); parent && !seen.has(parent); parent = parentOf.get(parent)) {
      seen.add(parent);
      add(parent, row.securityId, row.amount);
    }
  }
  return out;
}

export interface DealBookingChange {
  fundId: string;
  fundName: string;
  securityId: string;
  positionId: string;
  positionCode: string;
  created: boolean;
  delta: number;
  amountBefore: number;
  amountAfter: number;
}

export interface DealBookingResult {
  dealId: string;
  dealCode: string;
  stage: string;
  confirmed: boolean;
  /** The date the changes were written from. */
  asOf: string;
  changes: DealBookingChange[];
  notes: string[];
}

const AMOUNT_CODES = ['MARKET_VALUE', 'FUNDED_PAR_AMOUNT', 'UNFUNDED_COMMITMENT_AMOUNT'] as const;
const READ_CODES = [
  'DEAL_STAGE', 'TRANCHE_IS_UNFUNDED', 'POSITION_ALLOCATION_ROLE', 'POSITION_SCENARIO_CODE', 'POSITION_IS_HYPOTHETICAL',
  'POSITION_BOOKED_AMOUNT', 'TRADE_DATE', ...AMOUNT_CODES,
] as const;

type AttributeRow = { id: string; attribute_code: string; client_id: string | null; domain_code: string | null; metadata: Record<string, unknown> | null };

async function attributeRows(supabase: SupabaseClient, clientId: string | null): Promise<{ defs: Map<string, Def>; amountCodes: string[] }> {
  const { data, error } = await supabase
    .from('attribute_register')
    .select('id, attribute_code, client_id, domain_code, metadata')
    .or(`attribute_code.in.(${READ_CODES.join(',')}),metadata->>proforma_amount.eq.true`);
  if (error) throw new Error(error.message);
  const defs = new Map<string, Def>();
  // The position attributes a buy fills (20261201110000): a rule summing one of them sees the
  // booked amount, as it sees a pro forma buy. One in units (divide_by) is not an amount.
  const amountCodes: string[] = [...AMOUNT_CODES];
  for (const row of (data || []) as AttributeRow[]) {
    if (row.client_id && row.client_id !== clientId) continue;
    defs.set(row.attribute_code, { id: row.id, code: row.attribute_code });
    if (row.domain_code === 'POSITION' && row.metadata?.proforma_amount === true && !amountCodes.includes(row.attribute_code)) amountCodes.push(row.attribute_code);
  }
  for (const code of ['DEAL_STAGE', 'MARKET_VALUE', 'POSITION_SCENARIO_CODE', 'POSITION_BOOKED_AMOUNT']) {
    if (!defs.has(code)) throw new Error(`${code} is not registered`);
  }
  return { defs, amountCodes: amountCodes.filter((code) => defs.has(code)) };
}

async function sourceIds(supabase: SupabaseClient): Promise<{ engine: string; manual: string }> {
  const { data, error } = await supabase
    .schema('entity_instances')
    .from('source_registry')
    .select('id, source_code')
    .in('source_code', ['ALLOCATION_ENGINE', 'MANUAL']);
  if (error) throw new Error(error.message);
  const byCode = new Map((data || []).map((row: { id: string; source_code: string }) => [row.source_code, row.id]));
  const engine = byCode.get('ALLOCATION_ENGINE');
  const manual = byCode.get('MANUAL');
  if (!engine || !manual) throw new Error('The ALLOCATION_ENGINE and MANUAL sources must be registered to book positions.');
  return { engine, manual };
}

const textValue = (value: string): GoldenListItem['value'] => ({ golden_value: value, golden_value_numeric: null });
const amountValue = (value: number, reason: string | null): GoldenListItem['value'] => ({
  golden_value: String(value),
  golden_value_numeric: value,
  ...(reason ? { precedence_rank: 1, is_manual_override: true, override_reason: reason.slice(0, 900) } : {}),
});

/** The deal's saved allocation proposals, with what each has booked. */
export async function loadDealProposals(supabase: SupabaseClient, args: {
  dealId: string;
  dealCode: string;
  asOf: string;
  knowledge: string;
  defs: Map<string, Def>;
}): Promise<{ proposals: ProposalState[]; values: Map<string, ValueRow>; trancheIds: string[] }> {
  const { dealId, dealCode, asOf, knowledge, defs } = args;
  const def = (code: string) => defs.get(code);
  const trancheIds = (await links(supabase, 'TRANCHE_DEAL', 'child_entity_id', [dealId], asOf, knowledge)).map((row) => row.parent_entity_id);
  if (!trancheIds.length) return { proposals: [], values: new Map(), trancheIds };
  const [securityRels, positionRels] = await Promise.all([
    links(supabase, 'TRANCHE_SECURITY', 'parent_entity_id', trancheIds, asOf, knowledge),
    links(supabase, 'POSITION_TRANCHE', 'child_entity_id', trancheIds, asOf, knowledge),
  ]);
  const securityOf = new Map(securityRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const trancheOf = new Map(positionRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const positionIds = [...trancheOf.keys()];
  if (!positionIds.length) return { proposals: [], values: new Map(), trancheIds };
  const [values, fundPairs, bookedRels] = await Promise.all([
    valuesFor(supabase, [...trancheIds, ...positionIds], defs, asOf, knowledge),
    neighbours(supabase, ['POSITION_FUND'], positionIds, asOf, knowledge),
    links(supabase, 'POSITION_BOOKED_INTO', 'parent_entity_id', positionIds, asOf, knowledge),
  ]);
  const fundOf = new Map<string, string>();
  for (const pair of fundPairs) if (!fundOf.has(pair.from)) fundOf.set(pair.from, pair.to);
  const bookedInto = new Map(bookedRels.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const proposals: ProposalState[] = [];
  for (const id of positionIds) {
    const scenario = text(read(values, id, def('POSITION_SCENARIO_CODE')));
    // A real position in the tranche, or another scenario's, is not this deal's proposal.
    if (!scenario || !isDealProposalScenario(scenario, dealCode)) continue;
    if (text(read(values, id, def('POSITION_ALLOCATION_ROLE'))).toUpperCase() === 'LOCK') continue;
    const fundId = fundOf.get(id);
    const trancheId = trancheOf.get(id)!;
    if (!fundId) continue;
    const bookedRow = read(values, id, def('POSITION_BOOKED_AMOUNT'));
    // A real position tagged with the deal's code is the funded book itself (a seed or the
    // accounting feed records it that way): it already holds its amount, so it books nothing.
    // One that has booked keeps its place, so a step back still takes out what it put in.
    const hypothetical = ['true', 't', '1'].includes(text(read(values, id, def('POSITION_IS_HYPOTHETICAL'))).toLowerCase());
    if (!hypothetical && !(Math.abs(numeric(bookedRow) || 0) >= SAME)) continue;
    proposals.push({
      id,
      fundId,
      trancheId,
      securityId: securityOf.get(trancheId) || null,
      unfunded: ['true', 't', '1'].includes(text(read(values, trancheId, def('TRANCHE_IS_UNFUNDED'))).toLowerCase()),
      amount: numeric(read(values, id, def('MARKET_VALUE'))) || 0,
      booked: numeric(bookedRow) || 0,
      bookedSince: bookedRow?.valid_from ? String(bookedRow.valid_from).slice(0, 10) : null,
      bookedInto: bookedInto.get(id) || null,
      scenario,
    });
  }
  return { proposals, values, trancheIds };
}

/** The fund's real position in the security: not a proposal, a lock or a scenario's. */
async function findRealPosition(
  supabase: SupabaseClient,
  fundId: string,
  securityId: string,
  asOf: string,
  knowledge: string,
  defs: Map<string, Def>,
): Promise<string | null> {
  const inSecurity = (await neighbours(supabase, ['POSITION_SECURITY'], [securityId], asOf, knowledge)).map((pair) => pair.to);
  if (!inSecurity.length) return null;
  const ofFund = (await neighbours(supabase, ['POSITION_FUND'], inSecurity, asOf, knowledge)).filter((pair) => pair.to === fundId).map((pair) => pair.from);
  if (!ofFund.length) return null;
  const [rows, values] = await Promise.all([
    loadEntities(supabase, ofFund),
    valuesFor(supabase, ofFund, new Map(['POSITION_IS_HYPOTHETICAL', 'POSITION_SCENARIO_CODE', 'POSITION_ALLOCATION_ROLE'].flatMap((code) => (defs.has(code) ? [[code, defs.get(code)!]] : []))), asOf, knowledge),
  ]);
  const real = rows.filter((row) => (row.domain_code || 'POSITION') === 'POSITION'
    && !['true', 't', '1'].includes(text(read(values, row.id, defs.get('POSITION_IS_HYPOTHETICAL'))).toLowerCase())
    && !text(read(values, row.id, defs.get('POSITION_SCENARIO_CODE')))
    && text(read(values, row.id, defs.get('POSITION_ALLOCATION_ROLE'))).toUpperCase() !== 'LOCK');
  real.sort((left, right) => left.entity_code.localeCompare(right.entity_code));
  return real[0]?.id ?? null;
}

async function relationshipNames(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  const { data, error } = await supabase.from('relationship_types').select('relationship_code, relationship_name').in('relationship_code', codes);
  if (error) throw new Error(error.message);
  return new Map((data || []).map((row: { relationship_code: string; relationship_name: string }) => [row.relationship_code, row.relationship_name]));
}

async function link(supabase: SupabaseClient, names: Map<string, string>, code: string, parentId: string, childId: string, validFrom: string) {
  const { error } = await supabase.from('entity_relationships').insert({
    parent_entity_id: parentId,
    child_entity_id: childId,
    relationship_type: names.get(code) || code,
    relationship_code: code,
    is_primary: true,
    valid_from: validFrom,
  });
  if (error && error.code !== '23505' && !/duplicate key/.test(error.message || '')) throw new Error(error.message);
}

/**
 * Make the deal's funds' positions match its stage and saved allocation: book each
 * proposal's amount while the deal is at Closing or Funded, and take it back out when it
 * is not. Writes from the As Of date given, or from the date an amount was booked when
 * that is later, so a step back never leaves the booking standing after it.
 */
export async function syncDealPositions(supabase: SupabaseClient, args: {
  dealId: string;
  asOf: string;
  userId?: string | null;
}): Promise<DealBookingResult> {
  // The latest of what is known. The sync runs straight after a stage write, which the database
  // stamps with its own clock; this server's clock can be behind it, and a read as of "now"
  // would then miss that write. Nothing is recorded in the future, so this reads every open row.
  const knowledge = LATEST_KNOWLEDGE;
  const [deal] = await loadEntities(supabase, [args.dealId]);
  if (!deal) throw new Error('Deal not found');
  const { defs, amountCodes } = await attributeRows(supabase, deal.client_id ?? null);
  const stageValues = await valuesFor(supabase, [deal.id], new Map([['DEAL_STAGE', defs.get('DEAL_STAGE')!]]), args.asOf, knowledge);
  const stage = text(read(stageValues, deal.id, defs.get('DEAL_STAGE'))).toUpperCase();
  const confirmed = isBookedStage(stage);
  const result: DealBookingResult = { dealId: deal.id, dealCode: deal.entity_code, stage, confirmed, asOf: args.asOf, changes: [], notes: [] };

  const { proposals } = await loadDealProposals(supabase, { dealId: deal.id, dealCode: deal.entity_code, asOf: args.asOf, knowledge, defs });
  const plan = planBookings(proposals, { confirmed, dealCode: deal.entity_code });
  for (const skip of plan.skipped) result.notes.push(`A proposal was not booked: ${skip.reason}.`);
  if (!plan.steps.length && !plan.retags.length) return result;

  // Never write before a booking being taken out: from that date on it would still stand.
  const since = plan.steps.map((step) => proposals.find((item) => item.id === step.proposalId)?.bookedSince || '').filter(Boolean).sort().at(-1);
  const writeFrom = since && since > args.asOf ? since : args.asOf;
  if (writeFrom !== args.asOf) {
    result.notes.push(`Written from ${writeFrom}, the date the amounts were booked, which is after your As Of date of ${args.asOf}.`);
  }
  result.asOf = writeFrom;

  const sources = await sourceIds(supabase);
  const reason = `${confirmed ? 'Booked from' : 'Taken back out of'} the ${deal.entity_name} allocation (deal ${stage ? `at ${stage.toLowerCase()}` : 'not staged'})`;

  // One real position per fund and security; proposals for two tranches of one security share it.
  const groups = new Map<string, BookingStep[]>();
  for (const step of plan.steps) {
    const key = `${step.fundId}|${step.securityId}`;
    groups.set(key, [...(groups.get(key) || []), step]);
  }
  const fundIds = [...new Set(plan.steps.map((step) => step.fundId))];
  const securityIds = [...new Set(plan.steps.map((step) => step.securityId))];
  const named = new Map((await loadEntities(supabase, [...fundIds, ...securityIds])).map((row) => [row.id, row]));
  const relNames = await relationshipNames(supabase, ['POSITION_FUND', 'POSITION_SECURITY', 'POSITION_TRANCHE', 'POSITION_BOOKED_INTO']);

  const targets = new Map<string, { positionId: string; code: string; created: boolean }>();
  for (const [key, steps] of groups) {
    const [fundId, securityId] = key.split('|');
    let positionId = steps.find((step) => step.bookedInto)?.bookedInto
      || await findRealPosition(supabase, fundId, securityId, writeFrom, knowledge, defs);
    let created = false;
    const fund = named.get(fundId);
    const security = named.get(securityId);
    const code = bookedPositionCode(fund?.entity_code || fundId.slice(0, 8), security?.entity_code || securityId.slice(0, 8));
    if (!positionId) {
      const adds = steps.reduce((total, step) => total + step.delta, 0);
      if (adds <= 0) {
        result.notes.push(`${fund?.entity_name || 'A fund'} has no position in ${security?.entity_name || 'the security'} to take ${Math.round(-adds).toLocaleString('en-US')} out of.`);
        continue;
      }
      if (!deal.client_id) throw new Error('This deal has no client, so its positions cannot be booked.');
      const { data: template } = await supabase.from('domain_templates').select('id').eq('template_code', 'POSITION_STANDARD').maybeSingle();
      // Codes are unique within a client, so the upsert can only find this client's own record.
      const { data: made, error } = await supabase.from('master_entities').upsert({
        entity_code: code,
        entity_name: `${fund?.entity_name || 'Fund'}: ${security?.entity_name || 'Security'}`,
        domain_code: 'POSITION',
        template_id: (template as { id: string } | null)?.id ?? null,
        description: `Booked from the ${deal.entity_name} allocation`,
        client_id: deal.client_id,
        created_by: args.userId ?? null,
      }, { onConflict: 'client_id,entity_code' }).select('id').single();
      if (error || !made) throw new Error(error?.message || 'The position could not be created.');
      positionId = (made as { id: string }).id;
      created = true;
      await link(supabase, relNames, 'POSITION_FUND', positionId, fundId, writeFrom);
      await link(supabase, relNames, 'POSITION_SECURITY', positionId, securityId, writeFrom);
      await link(supabase, relNames, 'POSITION_TRANCHE', positionId, steps[0].trancheId, writeFrom);
    }
    targets.set(key, { positionId, code, created });
    for (const step of steps) {
      if (!step.bookedInto && step.delta > 0) await link(supabase, relNames, 'POSITION_BOOKED_INTO', step.proposalId, positionId, writeFrom);
    }
  }

  // The positions' amounts on the date written from, so each takes its change on top.
  const positionIds = [...targets.values()].map((target) => target.positionId);
  const amountDefs = new Map(amountCodes.map((code) => [code, defs.get(code)!]));
  const current = positionIds.length ? await valuesFor(supabase, positionIds, amountDefs, writeFrom, knowledge) : new Map<string, ValueRow>();
  const positionCodes = new Map((await loadEntities(supabase, positionIds)).map((row) => [row.id, row.entity_code]));

  const items: GoldenListItem[] = [];
  const write = (entityId: string, code: string, sourceId: string, value: GoldenListItem['value']) => {
    const def = defs.get(code);
    if (def) items.push({ entityId, attributeId: def.id, sourceId, validFrom: writeFrom, value });
  };
  const written = new Set<string>();
  for (const [key, steps] of groups) {
    const target = targets.get(key);
    if (!target) continue;
    const [fundId, securityId] = key.split('|');
    const funded = steps.filter((step) => !step.unfunded).reduce((total, step) => total + step.delta, 0);
    const unfunded = steps.filter((step) => step.unfunded).reduce((total, step) => total + step.delta, 0);
    const change: Record<string, number> = {
      MARKET_VALUE: funded + unfunded,
      FUNDED_PAR_AMOUNT: funded,
      UNFUNDED_COMMITMENT_AMOUNT: unfunded,
    };
    for (const code of amountCodes) if (!(code in change)) change[code] = funded + unfunded;
    let before = 0;
    let after = 0;
    for (const code of amountCodes) {
      const delta = cents(change[code] || 0);
      if (Math.abs(delta) < SAME) continue;
      const row = read(current, target.positionId, defs.get(code));
      if (!row && delta < 0) continue;
      const held = numeric(row) || 0;
      let next = cents(held + delta);
      if (next < 0) {
        result.notes.push(`${named.get(fundId)?.entity_name || 'A fund'} holds ${Math.round(held).toLocaleString('en-US')} of ${code}, less than the ${Math.round(-delta).toLocaleString('en-US')} booked; it was set to 0.`);
        next = 0;
      }
      if (code === 'MARKET_VALUE') { before = held; after = next; }
      write(target.positionId, code, sources.manual, amountValue(next, reason));
    }
    if (target.created && defs.has('TRADE_DATE')) {
      write(target.positionId, 'TRADE_DATE', sources.manual, { golden_value: writeFrom, golden_value_date: writeFrom, precedence_rank: 1, is_manual_override: true, override_reason: reason });
    }
    for (const step of steps) {
      write(step.proposalId, 'POSITION_BOOKED_AMOUNT', sources.engine, amountValue(step.want, null));
      write(step.proposalId, 'POSITION_SCENARIO_CODE', sources.engine, textValue(step.tag));
      written.add(step.proposalId);
    }
    result.changes.push({
      fundId,
      fundName: named.get(fundId)?.entity_name || fundId,
      securityId,
      positionId: target.positionId,
      positionCode: positionCodes.get(target.positionId) || target.code,
      created: target.created,
      delta: cents(funded + unfunded),
      amountBefore: before,
      amountAfter: after,
    });
  }
  for (const retag of plan.retags) {
    if (!written.has(retag.proposalId)) write(retag.proposalId, 'POSITION_SCENARIO_CODE', sources.engine, textValue(retag.tag));
  }
  // The positions and what each proposal booked go in one call, so they change together.
  if (items.length) await writeGoldenValues(supabase, items);

  // Every book these funds are in changed, this deal's own included.
  if (result.changes.length) clearCapacityCache();
  return result;
}

/**
 * After a value is written: a deal's new stage books or takes back out its allocation.
 * Returns null for any other attribute or record.
 */
export async function afterDealValueWrite(supabase: SupabaseClient, args: {
  entityId: string;
  attributeCode: string;
  asOf: string | null | undefined;
  userId?: string | null;
}): Promise<DealBookingResult | null> {
  if (args.attributeCode !== 'DEAL_STAGE') return null;
  const [entity] = await loadEntities(supabase, [args.entityId]);
  if (!entity || entity.domain_code !== 'DEAL') return null;
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(args.asOf || '')) ? String(args.asOf) : new Date().toISOString().slice(0, 10);
  return syncDealPositions(supabase, { dealId: args.entityId, asOf, userId: args.userId });
}

/** A sentence for the user on what a sync did. */
export function bookingSummary(result: DealBookingResult): string {
  if (!result.changes.length) {
    const none = result.confirmed
      ? 'Nothing more to book: the positions already hold this allocation.'
      : 'Nothing to take out: no amount from this deal is booked in a position.';
    return [none, ...result.notes].join(' ');
  }
  const total = result.changes.reduce((sum, change) => sum + change.delta, 0);
  const made = result.changes.filter((change) => change.created).length;
  const amount = Math.abs(total).toLocaleString('en-US', { maximumFractionDigits: 0 });
  const what = total >= 0
    ? `Booked ${amount} into ${result.changes.length} position${result.changes.length === 1 ? '' : 's'}${made ? ` (${made} new)` : ''}`
    : `Took ${amount} back out of ${result.changes.length} position${result.changes.length === 1 ? '' : 's'}`;
  return [`${what}, from ${result.asOf}.`, ...result.notes].join(' ');
}
