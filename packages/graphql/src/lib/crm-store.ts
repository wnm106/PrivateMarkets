/**
 * The CRM (surfaces/crm, docs/CRM.md): companies, contacts and their affiliations, which are
 * records, and the activity with them, which lives in the crm schema.
 *
 * loadCrmBook reads every fact the CRM surface shows at the caller's As Of and Knowledge dates.
 * Nothing is worked out here beyond reading and linking: last touch, staleness, coverage and the
 * KPIs are worked out by the surface's own view module (surfaces/crm/src/lib/view.ts), which the
 * page and read_surface both run on this book.
 *
 * The writers that need more than one step live here too, so the surface, the Outlook add-in and
 * the assistant share them: publishing an email (match its addresses, stage the unknown ones,
 * keep its files), approving a staged address as a contact, and making one company per firm for
 * role records that have none.
 *
 * Records are read through the shared readers (links, valuesFor, loadEntities) and written
 * through createEntity, never the attribute tables directly.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Context } from '../context';
import { asOfDate, knowledgeInstant, links, loadEntities, loadEntitiesOfDomain, read, text, valuesFor, type Def, type ValueRow } from './fund-surface';
import { defsFor } from './performance-store';
import { entityResolvers } from '../resolvers/entity';
import { applyRaiseChange, changedValues, stagesFromList } from './crm-raise';
import { lineageResolvers } from '../resolvers/lineage';

export const CRM_BUCKET = 'crm-mail';
/** How far back the book reads activity: a year and a month, so a year's KPIs and the 90 days before them are whole. */
export const ACTIVITY_DAYS = 400;
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const COMPANY_CODES = [
  'COMPANY_ROLES', 'COMPANY_STATUS', 'COMPANY_WEBSITE', 'COMPANY_EMAIL_DOMAINS', 'COMPANY_PHONE', 'COMPANY_ADDRESS',
  'COMPANY_CITY', 'COMPANY_COUNTRY', 'COMPANY_COVERAGE_TIER', 'COMPANY_CONTACT_CADENCE_DAYS', 'COMPANY_COVERAGE_OWNER',
  'COMPANY_LENSES', 'COMPANY_EXPOSURE',
] as const;
const CONTACT_CODES = [
  'CONTACT_FIRST_NAME', 'CONTACT_LAST_NAME', 'CONTACT_EMAIL', 'CONTACT_OTHER_EMAILS', 'CONTACT_PHONE_WORK', 'CONTACT_PHONE_MOBILE',
  'CONTACT_ADDRESS', 'CONTACT_CITY', 'CONTACT_COUNTRY', 'CONTACT_LINKEDIN', 'CONTACT_STATUS', 'CONTACT_COVERAGE_OWNER',
] as const;
const AFFILIATION_CODES = ['CRM_AFF_ROLE', 'CRM_AFF_TITLE', 'CRM_AFF_IS_PRIMARY', 'CRM_AFF_START', 'CRM_AFF_END', 'CRM_AFF_PRIMARY_CONTACT'] as const;
const DEAL_CODES = ['DEAL_STAGE', 'DEAL_FACILITY_SIZE', 'DEAL_TEAM', 'DEAL_NEXT_STEP', 'DEAL_NEXT_STEP_DUE', 'DEAL_TARGET_CLOSE_DATE', 'DEAL_STRATEGY', 'DEAL_TYPE', 'SYNDICATE_STATUS'] as const;
const SEAT_CODES = ['SEAT_ROLE', 'SEAT_IS_HOUSE', 'ASSIGNMENT_STATUS', 'SEAT_DISPLAY_ORDER'] as const;
const LENDER_CODES = ['LENDER_TYPE'] as const;
const RAISE_CODES = ['RAISE_TARGET', 'RAISE_HARD_CAP', 'RAISE_FIRST_CLOSE', 'RAISE_STATUS', 'RAISE_OWNER'] as const;
const RAISE_INVESTOR_CODES = ['RAISE_INV_STAGE', 'RAISE_INV_ASK', 'RAISE_INV_AMOUNT', 'RAISE_INV_NOTE'] as const;
const LISTS = [
  'CRM_COMPANY_ROLE', 'CRM_COMPANY_STATUS', 'CRM_COVERAGE_TIER', 'CRM_CONTACT_STATUS', 'CRM_CONTACT_ROLE',
  'CRM_LENS', 'CRM_KEY_SEAT', 'CRM_RAISE_STAGE', 'CRM_RAISE_STATUS', 'CRM_SIGNAL_TYPE', 'DEAL_STAGE',
  'SYNDICATE_ROLE', 'LENDER_TYPE', 'SYNDICATE_STATUS',
] as const;
/** Company values the CRM changes in place (tier, owner, lenses, exposure, status). */
export const COMPANY_EDITABLE = ['COMPANY_COVERAGE_TIER', 'COMPANY_COVERAGE_OWNER', 'COMPANY_LENSES', 'COMPANY_EXPOSURE', 'COMPANY_STATUS'] as const;

export interface CrmListValue { code: string; label: string; order: number; metadata: Record<string, unknown>; synonyms?: string[] }
export interface CrmRecord { id: string; code: string; name: string; values: Record<string, string> }
export interface CrmRoleLink { roleCode: string; linkCode: string; recordId: string; recordCode: string; recordName: string; recordDomain: string; companyId: string }
export interface CrmAffiliation extends CrmRecord { contactId: string | null; companyId: string | null }
export interface CrmParty { entityId: string | null; address: string | null; name: string | null; role: string; internal: boolean }
export interface CrmInteraction {
  id: string; kind: string; subject: string; occurredAt: string; endsAt: string | null; direction: string | null; source: string;
  location: string | null; private: boolean; dueOn: string | null; doneAt: string | null; createdBy: string | null; createdAt: string;
  hasBody: boolean; snippet: string; attachments: number; documentId: string | null; parties: CrmParty[];
}
export interface CrmStaged {
  id: string; address: string; name: string | null; firstName: string | null; lastName: string | null; domain: string | null;
  companyId: string | null; companyName: string | null; status: string; contactId: string | null; seen: number;
  firstSeenAt: string; lastSeenAt: string; lastInteractionId: string | null; lastSubject: string | null; decidedAt: string | null; note: string | null;
}
/** One of our people: owners and touches name them by email (or name). */
export interface CrmTeamMember { userId: string | null; name: string; email: string | null; initials: string; active: boolean }
/** A deal (the platform's DEAL record) with the companies it is with, through its borrower, sponsor and lender records. */
export interface CrmDeal {
  id: string; code: string; name: string; values: Record<string, string>;
  companyIds: string[];
  borrowerCompanyIds: string[];
  sponsorCompanyIds: string[];
  lenderCompanyIds: string[];
}
/** One outside lender's syndicate seat on a deal (or our own funds, which has no lender company). */
export interface CrmDealSeat {
  id: string; code: string; name: string; dealId: string | null;
  lenderId: string | null; lenderCompanyId: string | null; lenderName: string | null;
  role: string | null; isHouse: boolean; assignmentStatus: string | null;
}
export interface CrmRaise { id: string; code: string; name: string; values: Record<string, string>; fundId: string | null; fundName: string | null }
export interface CrmRaiseInvestor { id: string; code: string; name: string; values: Record<string, string>; raiseId: string | null; companyId: string | null }
export interface CrmSignalDecision { interactionId: string; signalType: string; status: string; taskId: string | null; decidedAt: string }
export interface CrmBook {
  asOf: string;
  knowledge: string;
  activityFrom: string;
  lists: Record<string, CrmListValue[]>;
  attributes: Record<string, string>;
  companies: CrmRecord[];
  contacts: CrmRecord[];
  affiliations: CrmAffiliation[];
  roleLinks: CrmRoleLink[];
  /** Role records (an Issuer, a Sponsor...) no company is linked to yet, by role. */
  unlinked: Record<string, Array<{ id: string; code: string; name: string; domain: string }>>;
  interactions: CrmInteraction[];
  lastTouches: Array<{ entityId: string; at: string; kind: string; interactionId: string }>;
  staged: CrmStaged[];
  internalDomains: string[];
  /** Our side: the client's people. */
  team: CrmTeamMember[];
  deals: CrmDeal[];
  dealSeats: CrmDealSeat[];
  raises: CrmRaise[];
  raiseInvestors: CrmRaiseInvestor[];
  signalDecisions: CrmSignalDecision[];
  /** Role records kept out of company mapping (placeholders), with their names. */
  excluded: Array<{ id: string; code: string; name: string; domain: string; reason: string | null }>;
  /** Whether the caller may change CRM records and activity. */
  canWrite: boolean;
  userId: string | null;
}

function fail(error: { message: string } | null | undefined, what: string): never {
  throw new Error(`${what}${error?.message ? ` ${error.message}` : ''}`);
}

export async function loadLists(supabase: SupabaseClient): Promise<Record<string, CrmListValue[]>> {
  const meta = supabase.schema('metadata_register');
  const lists = await meta.from('reference_lists').select('id, list_code').in('list_code', [...LISTS]);
  if (lists.error) fail(lists.error, 'The CRM lists could not be read.');
  const codeOf = new Map((lists.data || []).map((row: { id: string; list_code: string }) => [row.id, row.list_code]));
  const out: Record<string, CrmListValue[]> = Object.fromEntries(LISTS.map((code) => [code, [] as CrmListValue[]]));
  if (!codeOf.size) return out;
  const values = await meta.from('reference_list_values')
    .select('list_id, value_code, value_label, display_order, metadata, synonyms, is_active')
    .in('list_id', [...codeOf.keys()]).limit(1000);
  if (values.error) fail(values.error, 'The CRM list values could not be read.');
  for (const row of values.data || []) {
    if (row.is_active === false) continue;
    const code = codeOf.get(row.list_id as string);
    if (!code) continue;
    out[code].push({
      code: row.value_code, label: row.value_label, order: Number(row.display_order) || 0, metadata: (row.metadata || {}) as Record<string, unknown>,
      synonyms: Array.isArray(row.synonyms) ? (row.synonyms as unknown[]).map(String) : [],
    });
  }
  for (const code of LISTS) out[code].sort((a, b) => a.order - b.order);
  return out;
}

/** The role each role link gives, from the role's `link` in CRM_COMPANY_ROLE: the one place a role is tied to a record type. */
export function roleLinkCodes(roles: CrmListValue[]): Array<{ roleCode: string; linkCode: string }> {
  return roles
    .map((role) => ({ roleCode: role.code, linkCode: String(role.metadata.link || '') }))
    .filter((role) => role.linkCode);
}

async function linkDomains(supabase: SupabaseClient, codes: string[]): Promise<Map<string, string>> {
  if (!codes.length) return new Map();
  const { data, error } = await supabase.schema('metadata_register').from('relationship_types')
    .select('relationship_code, parent_domain_code').in('relationship_code', codes);
  if (error) fail(error, 'The role links could not be read.');
  return new Map((data || []).map((row: { relationship_code: string; parent_domain_code: string }) => [row.relationship_code, row.parent_domain_code]));
}

function valuesOf(values: Map<string, ValueRow>, id: string, defs: Map<string, Def>, codes: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const code of codes) {
    const value = text(read(values, id, defs.get(code)));
    if (value) out[code] = value;
  }
  return out;
}

export async function loadCrmBook(
  supabase: SupabaseClient,
  args: { asOfDate?: string | null; knowledgeDate?: string | null },
  userId: string | null = null,
): Promise<CrmBook> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const from = new Date(`${asOf}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - ACTIVITY_DAYS);
  const activityFrom = from.toISOString().slice(0, 10);

  const [lists, companiesRaw, contactsRaw, affiliationsRaw, dealsRaw, seatsRaw, lendersRaw, raisesRaw, raiseInvestorsRaw, defs, activity, touches, staged, domains, team, decisions, excludedRows, canWrite] = await Promise.all([
    loadLists(supabase),
    loadEntitiesOfDomain(supabase, 'COMPANY'),
    loadEntitiesOfDomain(supabase, 'CONTACT'),
    loadEntitiesOfDomain(supabase, 'CONTACT_AFFILIATION'),
    loadEntitiesOfDomain(supabase, 'DEAL'),
    loadEntitiesOfDomain(supabase, 'SYNDICATE_SEAT'),
    loadEntitiesOfDomain(supabase, 'LENDER'),
    loadEntitiesOfDomain(supabase, 'FUNDRAISE'),
    loadEntitiesOfDomain(supabase, 'RAISE_INVESTOR'),
    defsFor(supabase, [...COMPANY_CODES, ...CONTACT_CODES, ...AFFILIATION_CODES, ...DEAL_CODES, ...SEAT_CODES, ...LENDER_CODES, ...RAISE_CODES, ...RAISE_INVESTOR_CODES]),
    supabase.rpc('crm_activity', { p_from: activityFrom, p_to: asOf, p_known: knowledge, p_entity_ids: null, p_limit: 5000 }),
    supabase.rpc('crm_last_touches', { p_to: asOf, p_known: knowledge }),
    supabase.rpc('crm_staged', { p_include_decided: true }),
    supabase.rpc('crm_internal_domains'),
    supabase.rpc('crm_team'),
    supabase.rpc('crm_signal_decisions'),
    supabase.rpc('crm_excluded_records'),
    callerCanWrite(supabase),
  ]);
  for (const [result, what] of [[activity, 'activity'], [touches, 'last touches'], [staged, 'staged contacts'], [domains, 'own domains'], [team, 'team'], [decisions, 'signal decisions'], [excludedRows, 'excluded records']] as const) {
    if (result.error) fail(result.error, `The CRM ${what} could not be read.`);
  }

  const companyIds = companiesRaw.map((row) => row.id);
  const contactIds = contactsRaw.map((row) => row.id);
  const affiliationIds = affiliationsRaw.map((row) => row.id);
  const dealIds = dealsRaw.map((row) => row.id);
  const seatIds = seatsRaw.map((row) => row.id);
  const lenderIds = lendersRaw.map((row) => row.id);
  const raiseIds = raisesRaw.map((row) => row.id);
  const raiseInvestorIds = raiseInvestorsRaw.map((row) => row.id);
  const pairs = roleLinkCodes(lists.CRM_COMPANY_ROLE);
  const linkCodes = [...new Set(pairs.map((pair) => pair.linkCode))];

  const [values, affContact, affCompany, roleRows, domainOf, dealIssuers, dealSponsors, seatDeals, seatLenders, raiseFunds, investorRaise, investorCompany] = await Promise.all([
    valuesFor(supabase, [...companyIds, ...contactIds, ...affiliationIds, ...dealIds, ...seatIds, ...lenderIds, ...raiseIds, ...raiseInvestorIds], defs, asOf, knowledge, { concurrency: 4 }),
    links(supabase, 'AFFILIATION_CONTACT', 'parent_entity_id', affiliationIds, asOf, knowledge),
    links(supabase, 'AFFILIATION_COMPANY', 'parent_entity_id', affiliationIds, asOf, knowledge),
    Promise.all(linkCodes.map(async (code) => ({ code, rows: await links(supabase, code, 'child_entity_id', companyIds, asOf, knowledge) }))),
    linkDomains(supabase, linkCodes),
    links(supabase, 'DEAL_ISSUER', 'parent_entity_id', dealIds, asOf, knowledge),
    links(supabase, 'DEAL_SPONSOR', 'parent_entity_id', dealIds, asOf, knowledge),
    links(supabase, 'SEAT_DEAL', 'parent_entity_id', seatIds, asOf, knowledge),
    links(supabase, 'SEAT_LENDER', 'parent_entity_id', seatIds, asOf, knowledge),
    links(supabase, 'FUNDRAISE_FUND', 'parent_entity_id', raiseIds, asOf, knowledge),
    links(supabase, 'RAISE_INVESTOR_RAISE', 'parent_entity_id', raiseInvestorIds, asOf, knowledge),
    links(supabase, 'RAISE_INVESTOR_COMPANY', 'parent_entity_id', raiseInvestorIds, asOf, knowledge),
  ]);

  const roleRecordIds = [...new Set(roleRows.flatMap((group) => group.rows.map((row) => row.parent_entity_id)))];
  const roleRecords = new Map((await loadEntities(supabase, roleRecordIds)).map((row) => [row.id, row]));
  const roleOfLink = new Map<string, string>();
  for (const pair of pairs) if (!roleOfLink.has(pair.linkCode)) roleOfLink.set(pair.linkCode, pair.roleCode);
  const roleLinks: CrmRoleLink[] = [];
  for (const group of roleRows) {
    for (const row of group.rows) {
      const record = roleRecords.get(row.parent_entity_id);
      if (!record) continue;
      roleLinks.push({
        roleCode: roleOfLink.get(group.code) || '', linkCode: group.code,
        recordId: record.id, recordCode: record.entity_code, recordName: record.entity_name, recordDomain: String(record.domain_code || ''), companyId: row.child_entity_id,
      });
    }
  }

  // Role records with no company yet, for "Make companies". Every record of each role type the caller reads,
  // less those kept out of mapping (placeholders).
  const unlinked: CrmBook['unlinked'] = {};
  const excludedReason = new Map(((excludedRows.data || []) as Array<{ entityId: string; reason: string | null }>).map((row) => [row.entityId, row.reason]));
  const excluded: CrmBook['excluded'] = [];
  const linkedIds = new Set(roleLinks.map((link) => link.recordId));
  await Promise.all(pairs.map(async (pair) => {
    const domain = domainOf.get(pair.linkCode);
    if (!domain) return;
    const records = await loadEntitiesOfDomain(supabase, domain);
    const ids = records.map((row) => row.id);
    // A link known now but not in force at the As Of date still means the record has its company.
    const anyLink = await links(supabase, pair.linkCode, 'parent_entity_id', ids, '9999-12-30', new Date().toISOString());
    const withCompany = new Set([...anyLink.map((row) => row.parent_entity_id), ...linkedIds]);
    const open = records.filter((row) => !withCompany.has(row.id));
    for (const row of open) if (excludedReason.has(row.id)) excluded.push({ id: row.id, code: row.entity_code, name: row.entity_name, domain, reason: excludedReason.get(row.id) ?? null });
    unlinked[pair.roleCode] = open.filter((row) => !excludedReason.has(row.id))
      .map((row) => ({ id: row.id, code: row.entity_code, name: row.entity_name, domain }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }));

  // A deal is with the companies its borrower, sponsor and lender records are roles of.
  const companyOfRecord = new Map(roleLinks.map((link) => [link.recordId, link.companyId]));
  const companyByName = new Map(companiesRaw.map((row) => [row.entity_name.toLowerCase(), row.id]));
  const addDealCompany = (map: Map<string, Set<string>>, dealId: string, companyId: string | null | undefined) => {
    if (companyId) map.set(dealId, new Set([...(map.get(dealId) || []), companyId]));
  };
  const dealBorrowers = new Map<string, Set<string>>();
  for (const row of dealIssuers) addDealCompany(dealBorrowers, row.parent_entity_id, companyOfRecord.get(row.child_entity_id));
  const dealSponsorCompanies = new Map<string, Set<string>>();
  for (const row of dealSponsors) addDealCompany(dealSponsorCompanies, row.parent_entity_id, companyOfRecord.get(row.child_entity_id));
  const seatDealOf = new Map(seatDeals.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const seatLenderOf = new Map(seatLenders.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const lenderById = new Map(lendersRaw.map((row) => [row.id, row]));
  const dealSeats: CrmDealSeat[] = seatsRaw.map((seat) => {
    const v = valuesOf(values, seat.id, defs, SEAT_CODES);
    const dealId = seatDealOf.get(seat.id) || null;
    const lenderId = seatLenderOf.get(seat.id) || null;
    const lender = lenderId ? lenderById.get(lenderId) : undefined;
    const lenderName = lender?.entity_name ?? null;
    const lenderCompanyId = lenderId ? (companyOfRecord.get(lenderId) ?? (lenderName ? companyByName.get(lenderName.toLowerCase()) ?? null : null)) : null;
    return {
      id: seat.id, code: seat.entity_code, name: seat.entity_name, dealId, lenderId, lenderCompanyId, lenderName,
      role: v.SEAT_ROLE || null, isHouse: v.SEAT_IS_HOUSE === 'true', assignmentStatus: v.ASSIGNMENT_STATUS || null,
    };
  });
  const dealLenders = new Map<string, Set<string>>();
  for (const seat of dealSeats) if (seat.dealId) addDealCompany(dealLenders, seat.dealId, seat.lenderCompanyId);
  const dealCompanies = new Map<string, Set<string>>();
  for (const map of [dealBorrowers, dealSponsorCompanies, dealLenders]) for (const [dealId, companies] of map) for (const companyId of companies) addDealCompany(dealCompanies, dealId, companyId);
  const fundOfRaise = new Map(raiseFunds.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const fundNames = new Map((await loadEntities(supabase, [...new Set(fundOfRaise.values())])).map((row) => [row.id, row.entity_name]));
  const raiseOf = new Map(investorRaise.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const companyOfInvestor = new Map(investorCompany.map((row) => [row.parent_entity_id, row.child_entity_id]));

  const contactOf = new Map(affContact.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const companyOf = new Map(affCompany.map((row) => [row.parent_entity_id, row.child_entity_id]));
  const attributes: Record<string, string> = {};
  for (const [code, def] of defs) attributes[code] = def.id;

  return {
    asOf,
    knowledge,
    activityFrom,
    lists,
    attributes,
    companies: companiesRaw.map((row) => ({ id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, COMPANY_CODES) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    contacts: contactsRaw.map((row) => ({ id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, CONTACT_CODES) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    affiliations: affiliationsRaw.map((row) => ({
      id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, AFFILIATION_CODES),
      contactId: contactOf.get(row.id) || null, companyId: companyOf.get(row.id) || null,
    })),
    roleLinks,
    unlinked,
    interactions: (activity.data || []) as CrmInteraction[],
    lastTouches: (touches.data || []) as CrmBook['lastTouches'],
    staged: (staged.data || []) as CrmStaged[],
    internalDomains: (domains.data || []) as string[],
    team: (team.data || []) as CrmTeamMember[],
    deals: dealsRaw.map((row) => ({
      id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, DEAL_CODES),
      companyIds: [...(dealCompanies.get(row.id) || [])],
      borrowerCompanyIds: [...(dealBorrowers.get(row.id) || [])],
      sponsorCompanyIds: [...(dealSponsorCompanies.get(row.id) || [])],
      lenderCompanyIds: [...(dealLenders.get(row.id) || [])],
    })).sort((a, b) => a.name.localeCompare(b.name)),
    dealSeats: dealSeats.sort((a, b) => a.name.localeCompare(b.name)),
    raises: raisesRaw.map((row) => ({
      id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, RAISE_CODES),
      fundId: fundOfRaise.get(row.id) || null, fundName: fundNames.get(fundOfRaise.get(row.id) || '') || null,
    })).sort((a, b) => a.name.localeCompare(b.name)),
    raiseInvestors: raiseInvestorsRaw.map((row) => ({
      id: row.id, code: row.entity_code, name: row.entity_name, values: valuesOf(values, row.id, defs, RAISE_INVESTOR_CODES),
      raiseId: raiseOf.get(row.id) || null, companyId: companyOfInvestor.get(row.id) || null,
    })),
    signalDecisions: (decisions.data || []) as CrmSignalDecision[],
    excluded: excluded.sort((a, b) => a.name.localeCompare(b.name)),
    canWrite,
    userId,
  };
}

/** The company a role record (an Issuer, a Sponsor...) points at, or null when it points at none. */
export async function companyOfRoleRecord(supabase: SupabaseClient, entityId: string): Promise<string | null> {
  const lists = await loadLists(supabase);
  const codes = [...new Set(roleLinkCodes(lists.CRM_COMPANY_ROLE).map((pair) => pair.linkCode))];
  const now = new Date().toISOString();
  for (const code of codes) {
    const rows = await links(supabase, code, 'parent_entity_id', [entityId], now.slice(0, 10), now);
    if (rows[0]) return rows[0].child_entity_id;
  }
  return null;
}

async function callerCanWrite(supabase: SupabaseClient): Promise<boolean> {
  const { data, error } = await supabase.schema('tenancy').rpc('current_client_ids');
  if (error || !Array.isArray(data) || data.length !== 1) return false;
  const clientId = typeof data[0] === 'string' ? data[0] : (data[0] as Record<string, string>).current_client_ids;
  const check = await supabase.schema('tenancy').rpc('can_write_schema_row', { p_client_id: clientId });
  return !check.error && check.data === true;
}

// ---------------------------------------------------------------------------
// Addresses: who an email address is
// ---------------------------------------------------------------------------

export interface AddressMatch {
  address: string;
  contactId: string | null;
  contactName: string | null;
  companyId: string | null;
  companyName: string | null;
  internal: boolean;
  staged: boolean;
  dismissed: boolean;
}

export function normalAddress(value: string | null | undefined): string {
  const match = String(value || '').trim().toLowerCase().match(/[^\s<>"']+@[^\s<>"']+/);
  return match ? match[0] : '';
}

export function domainOf(address: string): string {
  return address.split('@')[1] || '';
}

function splitList(value: string | undefined): string[] {
  return String(value || '').split(/[,;\s]+/).map((part) => part.trim().toLowerCase().replace(/^.*@/, '')).filter(Boolean);
}

/**
 * Who each address is: the contact holding it (Email or Other Emails), else the company whose
 * Email Domains has its domain, and whether it is ours, staged or dismissed.
 */
export async function matchAddresses(context: Context, raw: string[], book?: CrmBook): Promise<AddressMatch[]> {
  const data = book ?? await loadCrmBook(context.supabase, {}, context.user?.id ?? null);
  const addresses = [...new Set(raw.map(normalAddress).filter(Boolean))];
  const byAddress = new Map<string, { id: string; name: string }>();
  for (const contact of data.contacts) {
    for (const address of [contact.values.CONTACT_EMAIL, ...String(contact.values.CONTACT_OTHER_EMAILS || '').split(/[,;\s]+/)]) {
      const key = normalAddress(address);
      if (key && !byAddress.has(key)) byAddress.set(key, { id: contact.id, name: contact.name });
    }
  }
  const byDomain = new Map<string, { id: string; name: string }>();
  for (const company of data.companies) {
    for (const domain of splitList(company.values.COMPANY_EMAIL_DOMAINS)) if (!byDomain.has(domain)) byDomain.set(domain, { id: company.id, name: company.name });
  }
  // A contact's company: their main affiliation, else any current one.
  const companyOfContact = new Map<string, string>();
  for (const aff of [...data.affiliations].sort((a, b) => Number(b.values.CRM_AFF_IS_PRIMARY === 'true') - Number(a.values.CRM_AFF_IS_PRIMARY === 'true'))) {
    if (aff.contactId && aff.companyId && !aff.values.CRM_AFF_END && !companyOfContact.has(aff.contactId)) companyOfContact.set(aff.contactId, aff.companyId);
  }
  const companyName = new Map(data.companies.map((company) => [company.id, company.name]));
  const staged = new Map(data.staged.map((row) => [row.address, row.status]));
  const ours = new Set(data.internalDomains);
  return addresses.map((address) => {
    const contact = byAddress.get(address) || null;
    const companyId = (contact && companyOfContact.get(contact.id)) || byDomain.get(domainOf(address))?.id || null;
    return {
      address,
      contactId: contact?.id || null,
      contactName: contact?.name || null,
      companyId,
      companyName: companyId ? companyName.get(companyId) || null : null,
      internal: ours.has(domainOf(address)),
      staged: staged.get(address) === 'OPEN',
      dismissed: staged.get(address) === 'DISMISSED',
    };
  });
}

// ---------------------------------------------------------------------------
// Saving activity
// ---------------------------------------------------------------------------

export interface PartyInput { entityId?: string | null; address?: string | null; name?: string | null; role?: string | null }
export interface InteractionInput {
  id?: string | null;
  kind: string;
  subject?: string | null;
  occurredAt?: string | null;
  endsAt?: string | null;
  direction?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  location?: string | null;
  source?: string | null;
  externalId?: string | null;
  conversationId?: string | null;
  private?: boolean | null;
  dueOn?: string | null;
  done?: boolean | null;
  /** Who on our side a touch is credited to, or a task is assigned to: one of our people's email (or name). */
  teamMember?: string | null;
  parties?: PartyInput[] | null;
}

function splitName(name: string | null | undefined, address: string): { first: string; last: string; full: string } {
  const clean = String(name || '').replace(/["']/g, '').trim();
  if (clean && !clean.includes('@')) {
    // "Last, First" as Outlook often gives it.
    const comma = clean.match(/^([^,]+),\s*(.+)$/);
    const full = comma ? `${comma[2]} ${comma[1]}` : clean;
    const parts = full.split(/\s+/);
    return { first: parts[0] || '', last: parts.slice(1).join(' '), full };
  }
  const local = address.split('@')[0].replace(/[._-]+/g, ' ').trim();
  const parts = local.split(' ').filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1));
  return parts.length > 1 ? { first: parts[0], last: parts.slice(1).join(' '), full: parts.join(' ') } : { first: '', last: '', full: '' };
}

/**
 * Save an interaction. Parties given by address are matched to contacts; an address no contact
 * holds is kept on the party and staged, unless it is ours or was dismissed.
 */
export async function saveInteraction(context: Context, input: InteractionInput, book?: CrmBook) {
  const parties = (input.parties || []).filter((party) => party.entityId || normalAddress(party.address));
  const addresses = parties.map((party) => normalAddress(party.address)).filter(Boolean);
  const matches = addresses.length ? await matchAddresses(context, addresses, book) : [];
  const matchOf = new Map(matches.map((match) => [match.address, match]));
  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  const companies = new Set<string>();
  const stage: Array<Record<string, unknown>> = [];
  for (const party of parties) {
    const address = normalAddress(party.address);
    const match = address ? matchOf.get(address) : undefined;
    const entityId = party.entityId || match?.contactId || null;
    const key = `${entityId || ''}|${address}|${party.role || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ entityId, address: address || null, name: party.name || match?.contactName || null, role: (party.role || 'TAGGED').toUpperCase(), internal: match?.internal || false });
    if (match?.companyId) companies.add(match.companyId);
    if (address && match && !match.contactId && !match.internal && !match.dismissed) {
      const name = splitName(party.name, address);
      stage.push({ address, name: name.full || null, firstName: name.first || null, lastName: name.last || null, companyId: match.companyId, companyName: match.companyName });
    }
  }
  // The company of each person matched is tagged too, so the email counts on the company.
  for (const companyId of companies) {
    if (!rows.some((row) => row.entityId === companyId)) rows.push({ entityId: companyId, address: null, name: null, role: 'TAGGED', internal: false });
  }
  const { data, error } = await context.supabase.rpc('crm_save_interaction', {
    p: { ...input, parties: rows, stage },
  });
  if (error) fail(error, 'The interaction could not be saved.');
  return data as { id: string; created: boolean; staged: number };
}

// ---------------------------------------------------------------------------
// Publishing an email (the Outlook add-in)
// ---------------------------------------------------------------------------

export interface EmailAttachmentInput { name: string; contentType?: string | null; base64: string }
export interface PublishEmailInput {
  internetMessageId: string;
  conversationId?: string | null;
  subject?: string | null;
  sentAt?: string | null;
  from?: { address: string; name?: string | null } | null;
  to?: Array<{ address: string; name?: string | null }> | null;
  cc?: Array<{ address: string; name?: string | null }> | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  /** Further records to tag the email to: people, companies, deals, funds. */
  tags?: string[] | null;
  private?: boolean | null;
  attachments?: EmailAttachmentInput[] | null;
  /** File the email and its attachments as documents on the tagged records too. Default on when the caller may add documents. */
  fileAsDocuments?: boolean | null;
}

function safeName(name: string): string {
  return (name || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 180) || 'file';
}

export async function publishEmail(context: Context, input: PublishEmailInput) {
  if (!String(input.internetMessageId || '').trim()) throw new Error('The email has no message id: open it in Outlook and try again.');
  const book = await loadCrmBook(context.supabase, {}, context.user?.id ?? null);
  if (!book.canWrite) throw new Error('You cannot add to the CRM in this client.');
  const from = input.from ? [{ ...input.from, role: 'FROM' }] : [];
  const parties: PartyInput[] = [
    ...from,
    ...(input.to || []).map((party) => ({ ...party, role: 'TO' })),
    ...(input.cc || []).map((party) => ({ ...party, role: 'CC' })),
    ...(input.tags || []).map((entityId) => ({ entityId, role: 'TAGGED' })),
  ];
  const fromAddress = normalAddress(input.from?.address);
  const ours = new Set(book.internalDomains);
  const direction = fromAddress && ours.has(domainOf(fromAddress)) ? 'OUTBOUND' : 'INBOUND';
  const saved = await saveInteraction(context, {
    kind: 'EMAIL',
    subject: input.subject || '(no subject)',
    occurredAt: input.sentAt || new Date().toISOString(),
    direction,
    bodyText: input.bodyText || null,
    bodyHtml: input.bodyHtml || null,
    source: 'OUTLOOK',
    externalId: input.internetMessageId.trim(),
    conversationId: input.conversationId || null,
    private: input.private === true,
    parties,
  }, book);

  // Files: kept with the email in crm-mail, and filed as documents when the caller may add documents.
  const clientId = await writeClientId(context);
  const files: Array<{ name: string; documentId: string | null }> = [];
  const problems: string[] = [];
  const docType = input.fileAsDocuments === false ? null : await emailDocumentType(context);
  const tagged = await taggedRecords(context, saved.id);
  const entityLinks = tagged.map((entityId) => ({ entityId, role: 'SUBJECT' }));
  for (const attachment of input.attachments || []) {
    const bytes = Buffer.from(String(attachment.base64 || ''), 'base64');
    if (!bytes.length) continue;
    if (bytes.length > MAX_ATTACHMENT_BYTES) { problems.push(`${attachment.name} is over 25 MB and was not kept.`); continue; }
    const path = `${clientId}/${saved.id}/${safeName(attachment.name)}`;
    const mediaType = attachment.contentType || 'application/octet-stream';
    const up = await context.supabase.storage.from(CRM_BUCKET).upload(path, bytes, { contentType: mediaType, upsert: true });
    if (up.error) { problems.push(`${attachment.name} could not be stored: ${up.error.message}`); continue; }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let documentId: string | null = null;
    if (docType && !input.private) documentId = await fileDocument(context, { clientId, typeId: docType, title: attachment.name, fileName: attachment.name, mediaType, bytes, sha256, date: input.sentAt, entityLinks }).catch(() => null);
    const add = await context.supabase.rpc('crm_add_attachment', {
      p_interaction_id: saved.id, p_file_name: attachment.name, p_media_type: mediaType, p_size_bytes: bytes.length,
      p_sha256: sha256, p_storage_path: path, p_document_id: documentId,
    });
    if (add.error) problems.push(`${attachment.name} could not be recorded: ${add.error.message}`);
    files.push({ name: attachment.name, documentId });
  }
  // The email itself as a document, so it is searched by meaning with the rest of the record's papers.
  let emailDocumentId: string | null = null;
  if (docType && !input.private && (input.bodyHtml || input.bodyText)) {
    const html = input.bodyHtml || `<pre>${String(input.bodyText).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string))}</pre>`;
    const header = `<p><b>From:</b> ${escapeHtml(input.from?.name || input.from?.address || '')}<br><b>Subject:</b> ${escapeHtml(input.subject || '')}<br><b>Sent:</b> ${escapeHtml(input.sentAt || '')}</p>`;
    const bytes = Buffer.from(`<html><body>${header}${html}</body></html>`, 'utf8');
    emailDocumentId = await fileDocument(context, {
      clientId, typeId: docType, title: input.subject || 'Email', fileName: `${safeName(input.subject || 'email')}.html`, mediaType: 'text/html',
      bytes, sha256: createHash('sha256').update(bytes).digest('hex'), date: input.sentAt, entityLinks,
    }).catch(() => null);
    if (emailDocumentId) await context.supabase.rpc('crm_set_interaction_document', { p_id: saved.id, p_document_id: emailDocumentId });
  }
  return { ...saved, files, emailDocumentId, filed: Boolean(emailDocumentId), problems };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

async function writeClientId(context: Context): Promise<string> {
  const { data, error } = await context.supabase.schema('tenancy').rpc('current_client_ids');
  if (error) fail(error, 'Your client could not be read.');
  const ids = (Array.isArray(data) ? data : []).map((row: unknown) => (typeof row === 'string' ? row : (row as Record<string, string>).current_client_ids));
  if (ids.length !== 1) throw new Error('Choose the client you are working in first.');
  return ids[0];
}

async function emailDocumentType(context: Context): Promise<string | null> {
  // document_create says no to a caller who may not add documents; the email is kept in the CRM either way.
  const { data } = await context.supabase.rpc('document_types_list');
  const types = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
  const email = types.find((type) => String(type.typeCode ?? type.type_code ?? type.code ?? '') === 'EMAIL');
  return email ? String(email.id) : null;
}

async function taggedRecords(context: Context, interactionId: string): Promise<string[]> {
  const { data } = await context.supabase.rpc('crm_interaction', { p_id: interactionId });
  const parties = ((data as { parties?: CrmParty[] } | null)?.parties || []);
  return [...new Set(parties.map((party) => party.entityId).filter((id): id is string => Boolean(id)))];
}

async function fileDocument(context: Context, doc: {
  clientId: string; typeId: string; title: string; fileName: string; mediaType: string; bytes: Buffer; sha256: string;
  date?: string | null; entityLinks: Array<{ entityId: string; role: string }>;
}): Promise<string | null> {
  const id = randomUUID();
  const path = `${doc.clientId}/${id}/${safeName(doc.fileName)}`;
  const up = await context.supabase.storage.from('documents').upload(path, doc.bytes, { contentType: doc.mediaType, upsert: false });
  if (up.error) return null;
  const { data, error } = await context.supabase.rpc('document_create', {
    p_id: id, p_client_id: doc.clientId, p_type_id: doc.typeId, p_title: doc.title, p_file_name: doc.fileName,
    p_media_type: doc.mediaType, p_size_bytes: doc.bytes.length, p_sha256: doc.sha256, p_storage_path: path,
    p_document_date: doc.date ? String(doc.date).slice(0, 10) : null, p_tags: ['email'], p_entity_links: doc.entityLinks,
  });
  const row = data as { id: string; duplicate?: boolean } | null;
  if (error || !row || row.duplicate) await context.supabase.storage.from('documents').remove([path]);
  if (error || !row) return null;
  return row.id;
}

// ---------------------------------------------------------------------------
// Records: contacts, affiliations, companies
// ---------------------------------------------------------------------------

const CODE_PREFIX = { COMPANY: 'CO', CONTACT: 'CT', CONTACT_AFFILIATION: 'AF', FUNDRAISE: 'FR', RAISE_INVESTOR: 'RI' } as const;

async function createRecord(context: Context, input: {
  domainCode: keyof typeof CODE_PREFIX;
  name: string;
  attributes: Record<string, string>;
  childLinks?: Array<{ childEntityId: string; relationshipCode: string }>;
}): Promise<string> {
  const code = `${CODE_PREFIX[input.domainCode]}-${randomUUID().slice(0, 8).toUpperCase()}`;
  const attributes = Object.fromEntries(Object.entries(input.attributes).filter(([, value]) => String(value ?? '').trim() !== ''));
  const result = await entityResolvers.Mutation.createEntity(null, {
    input: {
      entityCode: code,
      entityName: input.name,
      domainCode: input.domainCode,
      templateCode: `${input.domainCode}_STANDARD`,
      attributes,
      childRelationships: (input.childLinks || []).map((link) => ({ ...link, relationshipType: link.relationshipCode, isPrimary: true })),
    },
  }, context) as { entity: { id?: string; entityId?: string } | null; errors: Array<{ message: string }> };
  const id = result.entity?.id || result.entity?.entityId;
  if (!id) throw new Error(result.errors?.[0]?.message || `The ${input.domainCode.toLowerCase()} could not be created.`);
  return id;
}

export interface NewContactInput {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phoneWork?: string | null;
  phoneMobile?: string | null;
  companyId?: string | null;
  role?: string | null;
  title?: string | null;
}

/** A new contact, and their affiliation with a company when one is given. */
export async function createContact(context: Context, input: NewContactInput): Promise<{ contactId: string; affiliationId: string | null }> {
  const name = [input.firstName, input.lastName].map((part) => String(part || '').trim()).filter(Boolean).join(' ') || normalAddress(input.email) || 'New contact';
  const contactId = await createRecord(context, {
    domainCode: 'CONTACT',
    name,
    attributes: {
      CONTACT_FIRST_NAME: input.firstName || '', CONTACT_LAST_NAME: input.lastName || '', CONTACT_EMAIL: normalAddress(input.email),
      CONTACT_PHONE_WORK: input.phoneWork || '', CONTACT_PHONE_MOBILE: input.phoneMobile || '', CONTACT_STATUS: 'ACTIVE',
    },
  });
  let affiliationId: string | null = null;
  if (input.companyId) affiliationId = await createAffiliation(context, { contactId, companyId: input.companyId, role: input.role, title: input.title, primary: true, contactName: name });
  return { contactId, affiliationId };
}

export async function createAffiliation(context: Context, input: {
  contactId: string; companyId: string; role?: string | null; title?: string | null; primary?: boolean | null; start?: string | null; contactName?: string | null;
}): Promise<string> {
  const names = new Map((await loadEntities(context.supabase, [input.contactId, input.companyId])).map((row) => [row.id, row.entity_name]));
  return createRecord(context, {
    domainCode: 'CONTACT_AFFILIATION',
    name: `${input.contactName || names.get(input.contactId) || 'Contact'} at ${names.get(input.companyId) || 'company'}`,
    attributes: {
      CRM_AFF_ROLE: input.role || '', CRM_AFF_TITLE: input.title || '', CRM_AFF_IS_PRIMARY: input.primary ? 'true' : 'false',
      CRM_AFF_START: input.start || '',
    },
    childLinks: [
      { childEntityId: input.contactId, relationshipCode: 'AFFILIATION_CONTACT' },
      { childEntityId: input.companyId, relationshipCode: 'AFFILIATION_COMPANY' },
    ],
  });
}

export async function createCompany(context: Context, input: { name: string; values?: Record<string, string> | null; roleRecordIds?: string[] | null }): Promise<string> {
  const companyId = await createRecord(context, { domainCode: 'COMPANY', name: input.name.trim(), attributes: { COMPANY_STATUS: 'ACTIVE', ...(input.values || {}) } });
  if (input.roleRecordIds?.length) await linkRoleRecords(context, companyId, input.roleRecordIds);
  return companyId;
}

/** Point role records (an Issuer, a Sponsor...) at a company, by the link their record type takes. */
export async function linkRoleRecords(context: Context, companyId: string, recordIds: string[]): Promise<number> {
  const lists = await loadLists(context.supabase);
  const pairs = roleLinkCodes(lists.CRM_COMPANY_ROLE);
  const domainOfLink = await linkDomains(context.supabase, pairs.map((pair) => pair.linkCode));
  const linkOfDomain = new Map([...domainOfLink].map(([code, domain]) => [domain, code]));
  const records = await loadEntities(context.supabase, recordIds);
  let made = 0;
  for (const record of records) {
    const code = linkOfDomain.get(String(record.domain_code));
    if (!code) throw new Error(`${record.entity_name} is not a record type a company has a role through.`);
    const result = await entityResolvers.Mutation.createRelationship(null, {
      input: { parentEntityId: record.id, childEntityId: companyId, relationshipCode: code, relationshipType: code, isPrimary: true },
    }, context) as { relationship?: unknown; errors?: Array<{ message: string }> } | null;
    const problem = result?.errors?.[0]?.message;
    if (problem) throw new Error(problem);
    made += 1;
  }
  return made;
}

/** The firm a name is, for "one company per firm": case, punctuation and a legal suffix aside. */
export function firmKey(name: string): string {
  return String(name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\s+(llc|lp|l p|llp|lllp|inc|ltd|limited|plc|corp|corporation|co|company|holdings|group|sarl|gmbh|ag|sa|n a)$/, '').trim();
}

/**
 * One company per firm for role records with none: records with the same firm name share one,
 * and a firm that already has a company of that name is linked to it.
 */
export async function makeCompaniesForRoleRecords(context: Context, recordIds: string[]) {
  const book = await loadCrmBook(context.supabase, {}, context.user?.id ?? null);
  if (!book.canWrite) throw new Error('You cannot add to the CRM in this client.');
  const records = await loadEntities(context.supabase, [...new Set(recordIds)].slice(0, 500));
  const existing = new Map(book.companies.map((company) => [firmKey(company.name), company.id]));
  const groups = new Map<string, typeof records>();
  for (const record of records) {
    const key = firmKey(record.entity_name);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) || []), record]);
  }
  let created = 0;
  let linked = 0;
  for (const [key, group] of groups) {
    let companyId = existing.get(key);
    if (!companyId) {
      companyId = await createCompany(context, { name: group[0].entity_name });
      existing.set(key, companyId);
      created += 1;
    }
    linked += await linkRoleRecords(context, companyId, group.map((record) => record.id));
  }
  return { created, linked };
}

/**
 * Decide a staged address. APPROVE makes the contact (and their affiliation with the company
 * guessed or chosen), MERGE adds the address to an existing contact's Other Emails; both point
 * the emails that involved the address at the contact.
 */
export async function decideStaged(context: Context, input: {
  id: string; action: string; contactId?: string | null; note?: string | null; contact?: NewContactInput | null;
}) {
  const action = String(input.action || '').toUpperCase();
  const { data: rows, error } = await context.supabase.rpc('crm_staged', { p_include_decided: true });
  if (error) fail(error, 'The staged contact could not be read.');
  const found = ((rows || []) as CrmStaged[]).find((staged) => staged.id === input.id);
  if (!found) throw new Error('No such staged contact.');
  const row = { address: found.address, first_name: found.firstName, last_name: found.lastName, company_id: found.companyId };
  let contactId = input.contactId || null;
  if (action === 'APPROVE') {
    const made = await createContact(context, {
      firstName: input.contact?.firstName ?? row.first_name,
      lastName: input.contact?.lastName ?? row.last_name,
      email: row.address,
      companyId: input.contact?.companyId ?? row.company_id,
      role: input.contact?.role || null,
      title: input.contact?.title || null,
      phoneWork: input.contact?.phoneWork || null,
    });
    contactId = made.contactId;
  } else if (action === 'MERGE') {
    if (!contactId) throw new Error('Choose the contact to merge into.');
    const defs = await defsFor(context.supabase, ['CONTACT_EMAIL', 'CONTACT_OTHER_EMAILS']);
    const values = await valuesFor(context.supabase, [contactId], defs, asOfDate(null), knowledgeInstant(null));
    const primary = normalAddress(text(read(values, contactId, defs.get('CONTACT_EMAIL'))));
    const others = text(read(values, contactId, defs.get('CONTACT_OTHER_EMAILS')));
    const all = new Set(others.split(/[,;\s]+/).map(normalAddress).filter(Boolean));
    if (primary !== row.address && !all.has(row.address)) {
      all.add(row.address);
      const result = await lineageResolvers.Mutation.submitManualOverride(null, {
        input: { entityId: contactId, attributeCode: primary ? 'CONTACT_OTHER_EMAILS' : 'CONTACT_EMAIL', value: primary ? [...all].join(', ') : row.address, overrideReason: 'Staged address merged in the CRM' },
      }, context) as { errors?: Array<{ message: string }> } | null;
      const problem = result?.errors?.[0]?.message;
      if (problem) throw new Error(problem);
    }
  }
  const { data, error: decideError } = await context.supabase.rpc('crm_decide_staged', {
    p_id: input.id, p_action: action, p_contact_id: contactId, p_note: input.note || null,
  });
  if (decideError) fail(decideError, 'The decision could not be saved.');
  return { ...(data as Record<string, unknown>), contactId };
}

// ---------------------------------------------------------------------------
// Coverage: tier, owner, lenses, exposure; signals; Setup exclusions
// ---------------------------------------------------------------------------

/** Write one value as a manual entry with a reason, through the platform's one writer. */
async function writeValue(context: Context, entityId: string, attributeCode: string, value: string, reason: string): Promise<void> {
  const result = await lineageResolvers.Mutation.submitManualOverride(null, {
    input: { entityId, attributeCode, value, overrideReason: reason },
  }, context) as { errors?: Array<{ message: string }> } | null;
  const problem = result?.errors?.[0]?.message;
  if (problem) throw new Error(problem);
}

async function mustWrite(context: Context): Promise<void> {
  if (!(await callerCanWrite(context.supabase))) throw new Error('You cannot change CRM records in this client.');
}

/**
 * Change a company's coverage in place: its tier, owner, lenses, exposure or status. Each is a
 * manual entry with the reason, so the value's sources show who changed it and when.
 */
export async function setCompanyValues(context: Context, input: { companyId: string; values: Record<string, string | null>; reason?: string | null }) {
  await mustWrite(context);
  const record = (await loadEntities(context.supabase, [input.companyId]))[0];
  if (!record || record.domain_code !== 'COMPANY') throw new Error('No such company.');
  const reason = String(input.reason || '').trim() || 'Changed in the CRM';
  const written: string[] = [];
  for (const [code, value] of Object.entries(input.values || {})) {
    if (!(COMPANY_EDITABLE as readonly string[]).includes(code)) throw new Error(`${code} is not changed from the CRM.`);
    if (value == null || String(value).trim() === '') throw new Error('Choose a value.');
    await writeValue(context, input.companyId, code, String(value).trim(), reason);
    written.push(code);
  }
  return { companyId: input.companyId, written };
}

/**
 * Act on a signal found in an interaction. TASK makes a task from it (with the company on it,
 * due when given, assigned to whoever is given) and records that; DISMISS hides it; CLEAR
 * takes either back. A task is never made without this call.
 */
export async function decideSignal(context: Context, input: {
  interactionId: string; signalType: string; action: string;
  task?: { subject?: string | null; dueOn?: string | null; companyId?: string | null; teamMember?: string | null } | null;
}) {
  const action = String(input.action || '').toUpperCase();
  let taskId: string | null = null;
  if (action === 'TASK') {
    const saved = await saveInteraction(context, {
      kind: 'TASK',
      subject: input.task?.subject || 'Follow up on a signal',
      occurredAt: new Date().toISOString(),
      dueOn: input.task?.dueOn || null,
      teamMember: input.task?.teamMember || null,
      parties: input.task?.companyId ? [{ entityId: input.task.companyId, role: 'TAGGED' }] : [],
    }) as { id: string };
    taskId = saved.id;
  }
  const status = action === 'TASK' ? 'TASK_CREATED' : action === 'DISMISS' ? 'DISMISSED' : action === 'CLEAR' ? 'CLEAR' : '';
  if (!status) throw new Error(`Unknown signal action ${input.action}.`);
  const { data, error } = await context.supabase.rpc('crm_decide_signal', {
    p_interaction_id: input.interactionId, p_signal_type: input.signalType, p_status: status, p_task_id: taskId,
  });
  if (error) fail(error, 'The signal could not be saved.');
  return { ...(data as Record<string, unknown>), taskId };
}

/** Keep role records out of company mapping (placeholders), or bring them back. */
export async function excludeRecords(context: Context, input: { recordIds: string[]; exclude: boolean; reason?: string | null }): Promise<number> {
  const { data, error } = await context.supabase.rpc('crm_exclude_records', {
    p_ids: [...new Set(input.recordIds)].slice(0, 2000), p_exclude: input.exclude, p_reason: input.reason || null,
  });
  if (error) fail(error, 'The records could not be changed.');
  return Number(data) || 0;
}

// ---------------------------------------------------------------------------
// Fundraising: raises and the investors in them
// ---------------------------------------------------------------------------

export async function createRaise(context: Context, input: {
  name: string; target?: number | null; hardCap?: number | null; firstClose?: string | null; owner?: string | null; fundId?: string | null;
}): Promise<string> {
  await mustWrite(context);
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Give the raise a name.');
  return createRecord(context, {
    domainCode: 'FUNDRAISE',
    name,
    attributes: {
      RAISE_TARGET: input.target ? String(input.target) : '', RAISE_HARD_CAP: input.hardCap ? String(input.hardCap) : '',
      RAISE_FIRST_CLOSE: input.firstClose || '', RAISE_OWNER: input.owner || '', RAISE_STATUS: 'OPEN',
    },
    childLinks: input.fundId ? [{ childEntityId: input.fundId, relationshipCode: 'FUNDRAISE_FUND' }] : [],
  });
}

/** Add an investor company to a raise, as a prospect unless a stage is given. One row per company per raise. */
export async function addRaiseInvestor(context: Context, input: { raiseId: string; companyId: string; stage?: string | null; ask?: number | null; note?: string | null }): Promise<string> {
  await mustWrite(context);
  const book = await loadCrmBook(context.supabase, {}, context.user?.id ?? null);
  const raise = book.raises.find((row) => row.id === input.raiseId);
  const company = book.companies.find((row) => row.id === input.companyId);
  if (!raise) throw new Error('No such raise.');
  if (!company) throw new Error('No such company.');
  if (['DO_NOT_CONTACT', 'ARCHIVED'].includes(company.values.COMPANY_STATUS || '')) throw new Error(`${company.name} is marked ${company.values.COMPANY_STATUS === 'ARCHIVED' ? 'archived' : 'do not contact'}.`);
  const already = book.raiseInvestors.find((row) => row.raiseId === input.raiseId && row.companyId === input.companyId);
  if (already) return already.id;
  const stages = stagesFromList(book.lists.CRM_RAISE_STAGE || []);
  const state = applyRaiseChange(stages, { stage: null, ask: 0, amount: 0 }, { stage: input.stage || stages[0]?.code || null, ask: input.ask ?? 0 });
  return createRecord(context, {
    domainCode: 'RAISE_INVESTOR',
    name: `${company.name} in ${raise.name}`,
    attributes: {
      RAISE_INV_STAGE: state.stage || '', RAISE_INV_ASK: String(state.ask), RAISE_INV_AMOUNT: String(state.amount), RAISE_INV_NOTE: input.note || '',
    },
    childLinks: [
      { childEntityId: input.raiseId, relationshipCode: 'RAISE_INVESTOR_RAISE' },
      { childEntityId: input.companyId, relationshipCode: 'RAISE_INVESTOR_COMPANY' },
    ],
  });
}

/**
 * Change an investor's stage, ask or amount in a raise, with the stage and amount rules applied
 * (crm-raise.ts). Each value that changes is a manual entry with the reason, so the value's
 * history is the investor's history in the raise.
 */
export async function setRaiseInvestor(context: Context, input: {
  id: string; stage?: string | null; ask?: number | null; amount?: number | null; note?: string | null; reason?: string | null;
}) {
  await mustWrite(context);
  const record = (await loadEntities(context.supabase, [input.id]))[0];
  if (!record || record.domain_code !== 'RAISE_INVESTOR') throw new Error('No such investor in a raise.');
  const [lists, defs] = await Promise.all([loadLists(context.supabase), defsFor(context.supabase, [...RAISE_INVESTOR_CODES])]);
  const values = await valuesFor(context.supabase, [input.id], defs, asOfDate(null), knowledgeInstant(null));
  const before = {
    stage: text(read(values, input.id, defs.get('RAISE_INV_STAGE'))) || null,
    ask: Number(text(read(values, input.id, defs.get('RAISE_INV_ASK')))) || 0,
    amount: Number(text(read(values, input.id, defs.get('RAISE_INV_AMOUNT')))) || 0,
  };
  const after = applyRaiseChange(stagesFromList(lists.CRM_RAISE_STAGE || []), before, { stage: input.stage, ask: input.ask, amount: input.amount });
  const reason = String(input.reason || '').trim() || 'Changed in the CRM';
  const changes = changedValues(before, after);
  for (const change of changes) await writeValue(context, input.id, change.code, change.value, reason);
  if (input.note != null && input.note !== text(read(values, input.id, defs.get('RAISE_INV_NOTE')))) {
    await writeValue(context, input.id, 'RAISE_INV_NOTE', input.note, reason);
  }
  return { id: input.id, before, after, written: changes.map((change) => change.code) };
}
