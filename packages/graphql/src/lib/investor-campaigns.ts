/**
 * The fundraising campaigns one investor is in, for the investor surface's Campaigns tab
 * (surfaces/investors). A campaign is the CRM's raise (a FUNDRAISE record, docs/CRM.md,
 * "Fundraising"); the investor's place in it is a RAISE_INVESTOR record on the investor's company
 * (INVESTOR_COMPANY). Nothing new is stored: this reads the same records the CRM's Fundraising
 * tabs read, at the caller's As Of and Knowledge dates, and tells them from the investor's side.
 *
 * For each campaign: its terms (target, hard cap, first close, status, owner, the fund it raises
 * for), the investor's stage, the target we set for it (Our Ask) and what it has indicated or
 * committed, where the campaign stands overall, and a timeline. The timeline is every interaction
 * that is both tagged to the campaign (or to the investor's place in it) and with the investor
 * (its investor record, its company or a person at the company), plus each recorded change of its
 * stage, target and amount, newest first.
 *
 * campaignsStory is pure; loadInvestorCampaigns reads through the shared readers.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities, read as readValue, text as valueText, valuesFor } from './fund-surface';
import { defsFor } from './performance-store';
import { loadLists, type CrmInteraction, type CrmListValue } from './crm-store';
import { attributeVersionRows } from '../resolvers/lineage';

export const CAMPAIGN_CODES = ['RAISE_TARGET', 'RAISE_HARD_CAP', 'RAISE_FIRST_CLOSE', 'RAISE_STATUS', 'RAISE_OWNER'] as const;
export const PLACE_CODES = ['RAISE_INV_STAGE', 'RAISE_INV_ASK', 'RAISE_INV_AMOUNT', 'RAISE_INV_NOTE'] as const;
/** The values whose changes are events on the timeline. */
const TRACKED = ['RAISE_INV_STAGE', 'RAISE_INV_ASK', 'RAISE_INV_AMOUNT'] as const;
const TOUCH_KINDS = ['EMAIL', 'MEETING', 'CALL', 'NOTE'];

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export interface CampaignRecord { id: string; code: string; name: string; values: Record<string, string>; fundId: string | null; fundName: string | null }
export interface PlaceRecord { id: string; code: string; name: string; values: Record<string, string>; raiseId: string | null; companyId: string | null; companyName: string | null }
export interface ValueChange { entityId: string; code: string; value: string | null; validFrom: string; recordedAt: string; by: string | null; reason: string | null }

export interface CampaignsRead {
  asOf: string;
  knowledge: string;
  investorId: string;
  investorName: string;
  /** The investor's companies (INVESTOR_COMPANY), with the people at each. */
  companies: Array<{ id: string; name: string }>;
  people: Array<{ id: string; name: string; companyId: string }>;
  campaigns: CampaignRecord[];
  /** Every place in those campaigns, the investor's and everyone else's, for where each campaign stands. */
  places: PlaceRecord[];
  interactions: CrmInteraction[];
  changes: ValueChange[];
  stages: CrmListValue[];
  statuses: CrmListValue[];
}

export interface StageInfo { code: string; label: string; order: number; probability: number; holdsAmount: boolean; committed: boolean }

export function stageInfos(values: CrmListValue[]): StageInfo[] {
  return [...values].sort((a, b) => a.order - b.order).map((value) => ({
    code: value.code, label: value.label, order: value.order,
    probability: num(value.metadata.probability), holdsAmount: value.metadata.holds_amount === true, committed: value.metadata.committed === true,
  }));
}

export interface TimelineEvent {
  /** The day, or the instant for an interaction. */
  at: string;
  kind: 'EMAIL' | 'MEETING' | 'CALL' | 'NOTE' | 'TASK' | 'STAGE' | 'TARGET' | 'AMOUNT' | 'JOINED';
  title: string;
  detail: string | null;
  direction: string | null;
  /** Who was on it: their side first, then ours. */
  with: string[];
  ours: string[];
  by: string | null;
  interactionId: string | null;
  /** True for a task still open at the As Of date. */
  open: boolean;
}

const CHANGE_KIND: Record<(typeof TRACKED)[number], TimelineEvent['kind']> = { RAISE_INV_STAGE: 'STAGE', RAISE_INV_ASK: 'TARGET', RAISE_INV_AMOUNT: 'AMOUNT' };

const money = (value: number) => {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(abs >= 1e10 ? 1 : 2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(abs >= 1e8 ? 0 : 1)}M`;
  if (abs >= 1e3) return `$${Math.round(value / 1e3)}K`;
  return `$${Math.round(value)}`;
};

/** The investor's campaigns, newest first by first close, each with where it stands and its timeline. */
export function campaignsStory(read: CampaignsRead) {
  const stages = stageInfos(read.stages);
  const stageOf = new Map(stages.map((stage) => [stage.code, stage]));
  const statusOf = new Map(read.statuses.map((status) => [status.code, status]));
  const companyIds = new Set(read.companies.map((row) => row.id));
  const personIds = new Set(read.people.map((row) => row.id));
  const investorSide = new Set([read.investorId, ...companyIds, ...personIds]);
  const label = (code: string | null | undefined) => (code ? stageOf.get(code)?.label || code : null);

  const campaigns = read.campaigns.map((campaign) => {
    const everyone = read.places.filter((place) => place.raiseId === campaign.id);
    const mine = everyone.filter((place) => place.companyId && companyIds.has(place.companyId));
    // One place per company per raise; an investor with two companies in one raise adds them.
    const stageCode = mine.map((place) => place.values.RAISE_INV_STAGE || '').sort((a, b) => (stageOf.get(b)?.order ?? -1) - (stageOf.get(a)?.order ?? -1))[0] || null;
    const stage = stageCode ? stageOf.get(stageCode) || null : null;
    const target = mine.reduce((total, place) => total + num(place.values.RAISE_INV_ASK), 0);
    const amount = mine.reduce((total, place) => total + num(place.values.RAISE_INV_AMOUNT), 0);
    const probability = stage?.probability ?? 0;
    const weighted = (amount || target) * probability;

    const raiseTarget = campaign.values.RAISE_TARGET ? num(campaign.values.RAISE_TARGET) : null;
    const lines = everyone.map((place) => {
      const s = stageOf.get(place.values.RAISE_INV_STAGE || '');
      return { amount: num(place.values.RAISE_INV_AMOUNT), ask: num(place.values.RAISE_INV_ASK), stage: s };
    });
    const committed = lines.reduce((total, line) => total + (line.stage?.committed ? line.amount : 0), 0);
    const indicated = lines.reduce((total, line) => total + (line.stage?.holdsAmount ? line.amount : 0), 0);
    const targeted = lines.reduce((total, line) => total + line.ask, 0);
    const firstClose = campaign.values.RAISE_FIRST_CLOSE || null;
    const statusCode = campaign.values.RAISE_STATUS || null;
    const status = statusCode ? statusOf.get(statusCode) : undefined;

    // The timeline: activity tagged to this campaign (or the investor's place in it) and with the investor, and the recorded changes to its place.
    const tags = new Set([campaign.id, ...mine.map((place) => place.id)]);
    const placeIds = new Set(mine.map((place) => place.id));
    const nameOf = new Map([...read.companies, ...read.people].map((row) => [row.id, row.name]));
    const activity: TimelineEvent[] = read.interactions
      .filter((item) => item.parties.some((party) => party.entityId && tags.has(party.entityId)) && item.parties.some((party) => party.entityId && investorSide.has(party.entityId)))
      .map((item) => {
        const theirs = item.parties.filter((party) => !party.internal && party.role !== 'TAGGED' && (party.entityId ? personIds.has(party.entityId) : true)).map((party) => (party.entityId && nameOf.get(party.entityId)) || party.name || party.address || '').filter(Boolean);
        const ours = item.parties.filter((party) => party.internal).map((party) => party.name || party.address || '').filter(Boolean);
        return {
          at: item.occurredAt, kind: item.kind as TimelineEvent['kind'], title: item.subject || `${item.kind.toLowerCase()} with ${read.investorName}`,
          detail: item.snippet || null, direction: item.direction, with: [...new Set(theirs)], ours: [...new Set(ours)], by: null,
          interactionId: item.id, open: item.kind === 'TASK' && !item.doneAt,
        };
      });
    const changes: TimelineEvent[] = [];
    for (const place of mine) {
      const own = read.changes.filter((change) => change.entityId === place.id && placeIds.has(change.entityId) && change.validFrom <= read.asOf)
        .sort((a, b) => a.validFrom.localeCompare(b.validFrom) || a.recordedAt.localeCompare(b.recordedAt));
      const last = new Map<string, string | null>();
      let joined = false;
      for (const change of own) {
        const before = last.has(change.code) ? last.get(change.code)! : null;
        if (before === change.value) continue;
        last.set(change.code, change.value);
        if (!joined) {
          joined = true;
          changes.push({ at: change.validFrom, kind: 'JOINED', title: `Added to ${campaign.name}`, detail: null, direction: null, with: [], ours: [], by: change.by, interactionId: null, open: false });
        }
        const kind = CHANGE_KIND[change.code as (typeof TRACKED)[number]];
        const title = kind === 'STAGE' ? (before ? `Stage ${label(before)} to ${label(change.value)}` : `Stage set to ${label(change.value)}`)
          : kind === 'TARGET' ? (before && num(before) ? `Target ${money(num(before))} to ${money(num(change.value))}` : `Target set at ${money(num(change.value))}`)
          : num(change.value) > 0 ? (before && num(before) ? `Indicated or committed ${money(num(before))} to ${money(num(change.value))}` : `Indicated or committed ${money(num(change.value))}`)
          : 'Amount back to zero';
        // A zero amount entered with the place, before any indication, is not news.
        if (kind === 'AMOUNT' && !before && num(change.value) === 0) continue;
        if (kind === 'TARGET' && !before && num(change.value) === 0) continue;
        changes.push({ at: change.validFrom, kind, title, detail: change.reason, direction: null, with: [], ours: [], by: change.by, interactionId: null, open: false });
      }
    }
    const timeline = [...activity, ...changes].sort((a, b) => b.at.localeCompare(a.at));
    const touches = activity.filter((event) => TOUCH_KINDS.includes(event.kind));
    const lastTouch = touches.length ? touches.map((event) => event.at).sort().reverse()[0] : null;

    return {
      raiseId: campaign.id, code: campaign.code, name: campaign.name, fundId: campaign.fundId, fundName: campaign.fundName,
      status: statusCode ? { code: statusCode, label: status?.label || statusCode } : null, done: status?.metadata.done === true,
      owner: campaign.values.RAISE_OWNER || null,
      raiseTarget, hardCap: campaign.values.RAISE_HARD_CAP ? num(campaign.values.RAISE_HARD_CAP) : null,
      firstClose, daysToFirstClose: firstClose ? daysBetween(read.asOf, firstClose) : null,
      places: mine.map((place) => ({ id: place.id, name: place.name, companyId: place.companyId, companyName: place.companyName, values: place.values })),
      stage: stage ? { code: stage.code, label: stage.label, probability: stage.probability, holdsAmount: stage.holdsAmount, committed: stage.committed } : null,
      target, amount, weighted,
      note: mine.map((place) => place.values.RAISE_INV_NOTE).filter(Boolean).join(' ') || null,
      shareOfRaiseTarget: raiseTarget && raiseTarget > 0 ? (amount || target) / raiseTarget : null,
      campaign: { investors: everyone.length, targeted, indicated, committed, pctOfTarget: raiseTarget && raiseTarget > 0 ? indicated / raiseTarget : null },
      touches: touches.length, lastTouch, openTasks: activity.filter((event) => event.open).length,
      timeline,
    };
  }).filter((row) => row.places.length)
    .sort((a, b) => Number(a.done) - Number(b.done) || (b.firstClose || '').localeCompare(a.firstClose || '') || a.name.localeCompare(b.name));

  // Touches with the investor that are tagged to none of its campaigns: they show on no campaign's timeline.
  const allTags = new Set(campaigns.flatMap((row) => [row.raiseId, ...row.places.map((place) => place.id)]));
  const untagged = read.interactions.filter((item) => TOUCH_KINDS.includes(item.kind)
    && item.parties.some((party) => party.entityId && investorSide.has(party.entityId))
    && !item.parties.some((party) => party.entityId && allTags.has(party.entityId)));
  const sum = (pick: (row: (typeof campaigns)[number]) => number) => campaigns.reduce((total, row) => total + pick(row), 0);
  const live = campaigns.filter((row) => !row.done);
  return {
    asOf: read.asOf,
    investorId: read.investorId,
    investorName: read.investorName,
    companies: read.companies,
    stages: stages.map((stage) => ({ code: stage.code, label: stage.label, probability: stage.probability })),
    campaigns,
    totals: {
      campaigns: campaigns.length, open: live.length,
      target: live.reduce((total, row) => total + row.target, 0), amount: live.reduce((total, row) => total + row.amount, 0), weighted: live.reduce((total, row) => total + row.weighted, 0),
      touches: sum((row) => row.touches),
    },
    untagged: { count: untagged.length, last: untagged.map((item) => item.occurredAt).sort().reverse()[0] || null },
    noCompany: read.companies.length === 0,
  };
}
export type InvestorCampaigns = ReturnType<typeof campaignsStory>;

/** Read the investor's campaigns at As Of and Knowledge, through the shared record readers and the CRM's activity read. */
export async function loadInvestorCampaigns(supabase: SupabaseClient, investorId: string, asOfInput?: string | null, knowledgeInput?: string | null): Promise<InvestorCampaigns> {
  const asOf = asOfDate(asOfInput);
  const knowledge = knowledgeInstant(knowledgeInput);
  const [investor] = await loadEntities(supabase, [investorId]);
  if (!investor || investor.domain_code !== 'INVESTOR') throw new Error('No such investor.');

  const [companyLinks, lists, defs] = await Promise.all([
    links(supabase, 'INVESTOR_COMPANY', 'parent_entity_id', [investorId], asOf, knowledge),
    loadLists(supabase),
    defsFor(supabase, [...CAMPAIGN_CODES, ...PLACE_CODES]),
  ]);
  const companyIds = [...new Set(companyLinks.map((row) => row.child_entity_id))];
  const empty: CampaignsRead = {
    asOf, knowledge, investorId, investorName: investor.entity_name, companies: [], people: [], campaigns: [], places: [], interactions: [], changes: [],
    stages: lists.CRM_RAISE_STAGE || [], statuses: lists.CRM_RAISE_STATUS || [],
  };
  if (!companyIds.length) return campaignsStory(empty);

  const [companies, myPlaceLinks, affiliationLinks] = await Promise.all([
    loadEntities(supabase, companyIds),
    links(supabase, 'RAISE_INVESTOR_COMPANY', 'child_entity_id', companyIds, asOf, knowledge),
    links(supabase, 'AFFILIATION_COMPANY', 'child_entity_id', companyIds, asOf, knowledge),
  ]);
  const myPlaceIds = [...new Set(myPlaceLinks.map((row) => row.parent_entity_id))];
  const affiliationIds = [...new Set(affiliationLinks.map((row) => row.parent_entity_id))];
  const [myRaiseLinks, contactLinks] = await Promise.all([
    links(supabase, 'RAISE_INVESTOR_RAISE', 'parent_entity_id', myPlaceIds, asOf, knowledge),
    links(supabase, 'AFFILIATION_CONTACT', 'parent_entity_id', affiliationIds, asOf, knowledge),
  ]);
  const raiseIds = [...new Set(myRaiseLinks.map((row) => row.child_entity_id))];
  const companyOfAffiliation = new Map(affiliationLinks.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const contactIds = [...new Set(contactLinks.map((row) => row.child_entity_id))];

  // Everyone in those campaigns, for where each stands overall.
  const [allPlaceLinks, fundLinks] = await Promise.all([
    links(supabase, 'RAISE_INVESTOR_RAISE', 'child_entity_id', raiseIds, asOf, knowledge),
    links(supabase, 'FUNDRAISE_FUND', 'parent_entity_id', raiseIds, asOf, knowledge),
  ]);
  const allPlaceIds = [...new Set(allPlaceLinks.map((row) => row.parent_entity_id))];
  const [placeCompanyLinks, records, values] = await Promise.all([
    links(supabase, 'RAISE_INVESTOR_COMPANY', 'parent_entity_id', allPlaceIds, asOf, knowledge),
    loadEntities(supabase, [...raiseIds, ...allPlaceIds, ...contactIds, ...new Set(fundLinks.map((row) => row.child_entity_id))]),
    valuesFor(supabase, [...raiseIds, ...allPlaceIds], defs, asOf, knowledge, { concurrency: 4 }),
  ]);
  const recordOf = new Map(records.map((row) => [row.id, row]));
  const companyName = new Map(companies.map((row) => [row.id, row.entity_name]));
  const valuesOfRecord = (id: string, codes: readonly string[]) => {
    const out: Record<string, string> = {};
    for (const code of codes) {
      const value = valueText(readValue(values, id, defs.get(code)));
      if (value) out[code] = value;
    }
    return out;
  };
  const fundOf = new Map(fundLinks.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const raiseOf = new Map(allPlaceLinks.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const companyOfPlace = new Map(placeCompanyLinks.map((row) => [row.parent_entity_id, row.child_entity_id]));

  const campaigns: CampaignRecord[] = raiseIds.map((id) => recordOf.get(id)).filter(Boolean).map((row) => ({
    id: row!.id, code: row!.entity_code, name: row!.entity_name, values: valuesOfRecord(row!.id, CAMPAIGN_CODES),
    fundId: fundOf.get(row!.id) || null, fundName: recordOf.get(fundOf.get(row!.id) || '')?.entity_name || null,
  }));
  const places: PlaceRecord[] = allPlaceIds.map((id) => recordOf.get(id)).filter(Boolean).map((row) => ({
    id: row!.id, code: row!.entity_code, name: row!.entity_name, values: valuesOfRecord(row!.id, PLACE_CODES),
    raiseId: raiseOf.get(row!.id) || null, companyId: companyOfPlace.get(row!.id) || null, companyName: companyName.get(companyOfPlace.get(row!.id) || '') || null,
  }));
  const contactCompany = new Map(contactLinks.map((row) => [row.child_entity_id, companyOfAffiliation.get(row.parent_entity_id) || '']));
  const people = contactIds.map((id) => ({ id, name: recordOf.get(id)?.entity_name || 'Someone', companyId: contactCompany.get(id) || '' }));

  // Activity: everything with the investor or tagged to its places, over all time to the As Of date, as known at Knowledge.
  const tracked = [...TRACKED].map((code) => defs.get(code)?.id).filter(Boolean) as string[];
  const [activity, history] = await Promise.all([
    supabase.rpc('crm_activity', { p_from: '1990-01-01', p_to: asOf, p_known: knowledge, p_entity_ids: [investorId, ...companyIds, ...contactIds, ...raiseIds, ...myPlaceIds], p_limit: 2000 }),
    // Each recorded value of stage, target and amount on the investor's places, as believed at Knowledge: the lineage reader the deal stage history uses.
    Promise.all(myPlaceIds.flatMap((placeId) => tracked.map(async (attributeId) => (await attributeVersionRows(supabase as never, placeId, attributeId, knowledge, { current: true }))
      .map((row) => ({ ...row, entity_id: placeId, attribute_id: attributeId }))))).then((groups) => groups.flat()),
  ]);
  if (activity.error) throw new Error(`The activity could not be read. ${activity.error.message}`);
  const codeOfAttribute = new Map([...defs.values()].map((def) => [def.id, def.code]));
  const rows = history;
  const userIds = [...new Set(rows.map((row) => row.created_by).filter(Boolean))] as string[];
  const profiles = userIds.length ? await supabase.schema('tenancy').from('profiles').select('id, display_name').in('id', userIds) : { data: [] as Array<{ id: string; display_name: string | null }> };
  const person = new Map(((profiles.data || []) as Array<{ id: string; display_name: string | null }>).map((row) => [row.id, row.display_name]));

  return campaignsStory({
    ...empty,
    companies: companies.map((row) => ({ id: row.id, name: row.entity_name })),
    people,
    campaigns,
    places,
    interactions: (activity.data || []) as CrmInteraction[],
    changes: rows.map((row) => ({
      entityId: row.entity_id, code: codeOfAttribute.get(row.attribute_id) || '', value: row.golden_value,
      validFrom: String(row.valid_from).slice(0, 10), recordedAt: row.system_from,
      by: row.created_by ? person.get(row.created_by) || null : null, reason: row.override_reason,
    })),
  });
}
