/**
 * What the CRM works out from its book, server-safe (no React), so the page and read_surface
 * work it out the same way (docs/CRM.md). The rules themselves are in metrics.ts; this module
 * feeds them from the book and keeps what each company, deal and raise comes to.
 *
 * Coverage. A company is under the lens of each of its roles (the `lens` on the role in
 * CRM_COMPANY_ROLE) and any Lenses set on it. With no lens it is reference data: listed, never
 * scored. A tiered company in a lens is scored against its tier's cadence (or its Contact Every):
 * past cadence, due soon, on cadence. An untiered one is awaiting a tier and is never stale.
 * Its last touch is the latest email, meeting, call or note, on or before the As Of date and
 * known at the Knowledge date, with the company or anyone who is or was at it.
 */
import type { CrmAffiliation, CrmBook, CrmDeal, CrmDealSeat, CrmInteraction, CrmListValue, CrmRaise, CrmRaiseInvestor, CrmRecord, CrmRoleLink, CrmStaged } from './data';
import { addDays, dayOf } from './format';
import { domainsOfCompany } from './company-match';
import {
  attentionQueue, cadenceView, clusterRecords, daysBetween, daysSinceTouch, detectSignals, lensesOf, missingSeats, peopleTouched, raiseTotals, sinceTone,
  stageInfos, stagedSuggestion, suggestTag, TOUCH_KINDS, UNTIERED_DISPLAY_DAYS, withinDays,
  type AttentionReason, type CadenceView, type Cluster, type PersonAtCompany, type RaiseTotals, type Seat, type StageInfo, type StagedSuggestion,
} from './metrics';

export { TOUCH_KINDS } from './metrics';
/** The gap shown beside a company with no tier (it is never scored). */
export const DEFAULT_CADENCE = UNTIERED_DISPLAY_DAYS;
/** The lens filter that stands for reference data. */
export const REFERENCE = 'REFERENCE';
/** The tree group for issuer/borrower companies (the Borrower role), listed and not scored unless given a lens. */
export const BORROWERS = 'BORROWERS';
export const SPONSORS = 'SPONSORS';
export const INVESTORS = 'INVESTORS';
export const LENDERS = 'LENDERS';
/** The owner filter that stands for no owner. */
export const NO_OWNER = '-';
/** Lenses that name a source tag for activity, not a group of companies we track for coverage. */
const NON_TREE_LENSES = new Set(['DEAL_SOURCES']);

/** Staleness as the Outlook pane and older readers name it. UNSCORED: untiered or reference data, touched. */
export type Staleness = 'CURRENT' | 'DUE' | 'STALE' | 'NEVER' | 'UNSCORED';
export type Scope =
  | { kind: 'firm' }
  | { kind: 'company'; id: string }
  | { kind: 'contact'; id: string }
  | { kind: 'deal'; id: string }
  | { kind: 'raise'; id: string };
export interface Filters { lens: string | null; owner: string | null }

export const scopeKey = (scope: Scope): string | null => (scope.kind === 'firm' ? null : `${scope.kind}:${scope.id}`);

export function parseScope(book: CrmBook, item: string | null): Scope {
  const m = /^(company|contact|deal|raise):(.+)$/.exec(item || '');
  if (!m) return { kind: 'firm' };
  const id = m[2];
  if (m[1] === 'company' && book.companies.some((c) => c.id === id)) return { kind: 'company', id };
  if (m[1] === 'contact' && book.contacts.some((c) => c.id === id)) return { kind: 'contact', id };
  if (m[1] === 'deal' && (book.deals || []).some((d) => d.id === id)) return { kind: 'deal', id };
  if (m[1] === 'raise' && (book.raises || []).some((r) => r.id === id)) return { kind: 'raise', id };
  return { kind: 'firm' };
}

export interface Cadence { days: number; from: 'COMPANY' | 'TIER' | 'DEFAULT'; tier: string | null }
export interface Touch { at: string; kind: string; interactionId: string; viaId: string }
export interface StaleView { status: Staleness; days: number | null; cadence: Cadence; last: Touch | null }

export interface Kpis {
  last90: Record<string, number>;
  total90: number;
  prior90: number;
  trend: number;
  total365: number;
  meetings365: number;
  inbound90: number;
  outbound90: number;
  peopleTouched90: number;
  activePeople: number;
  coverage: number | null;
  ourPeople90: number;
  openTasks: number;
  nextTaskDue: string | null;
}

/** One of our people, as owners and touches name them. `key` is their email, else their name, lower case. */
export interface TeamRef { key: string; name: string; initials: string; email: string | null; member: boolean }

export interface SignalView {
  interactionId: string; type: string; label: string; chip: string; at: string; subject: string; companyIds: string[]; status: 'NEW' | 'TASK_CREATED' | 'DISMISSED';
}

export interface CompanyRow {
  company: CrmRecord;
  roles: string[];
  lenses: string[];
  reference: boolean;
  /** Do not contact or archived: kept out of scoring and suggestions. */
  unscored: boolean;
  tier: string | null;
  tierRank: number | null;
  owner: TeamRef | null;
  exposure: number | null;
  cadence: CadenceView;
  last: Touch | null;
  people: PersonAtCompany[];
  touched: { touched: number; of: number; ids: string[] };
  missing: Seat[];
  signals: SignalView[];
  liveDeals: CrmDeal[];
  primary: { id: string; name: string } | null;
  touches90: number;
}

export interface DealRow {
  deal: CrmDeal; stage: string | null; stageLabel: string; open: boolean; size: number | null; owner: string | null;
  comms: CrmInteraction[]; lastComm: string | null; nextStep: string | null; nextStepDue: string | null;
  type: string | null; syndicateStatus: string | null;
}
export type RelationshipKind = 'borrower' | 'sponsor' | 'lender' | 'investor';
export interface DealSeatRow { seat: CrmDealSeat; row: DealRow; roleLabel: string; assignmentLabel: string }
export interface DealDashboard {
  role: 'borrower' | 'sponsor' | 'lender' | 'general';
  deals: DealRow[];
  seats: DealSeatRow[];
  dealCount: number;
  openCount: number;
  totalSize: number;
  commsCount: number;
  agentRoles: number;
  lastComm: string | null;
}

export interface InvestorLine { inv: CrmRaiseInvestor; company: CrmRecord | null; stage: string | null; ask: number; amount: number; probability: number }
export interface RaiseRow {
  raise: CrmRaise; target: number | null; hardCap: number | null; firstClose: string | null; owner: string | null; status: string | null;
  lines: InvestorLine[]; totals: RaiseTotals; comms: CrmInteraction[];
}
export interface RaisePipeline {
  open: RaiseRow[]; done: RaiseRow[]; next: RaiseRow | null;
  target: number; indicated: number; weighted: number;
}

const num = (v: string | undefined): number | null => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const splitCodes = (v: string | undefined) => String(v || '').split(/[,;]\s*/).map((x) => x.trim()).filter(Boolean);
const keyOf = (v: string) => v.trim().toLowerCase();
function initialsOf(name: string): string {
  const parts = name.replace(/@.*$/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

export class Ctx {
  readonly book: CrmBook;
  readonly asOf: string;
  readonly company = new Map<string, CrmRecord>();
  readonly contact = new Map<string, CrmRecord>();
  readonly affByCompany = new Map<string, CrmAffiliation[]>();
  readonly affByContact = new Map<string, CrmAffiliation[]>();
  readonly linksByCompany = new Map<string, CrmRoleLink[]>();
  readonly touch = new Map<string, Touch>();
  readonly byEntity = new Map<string, CrmInteraction[]>();
  readonly lists: Record<string, Map<string, CrmListValue>> = {};
  readonly lensOfRole = new Map<string, string>();
  readonly seats: Seat[];
  readonly stages: StageInfo[];
  readonly team: TeamRef[];
  readonly deal = new Map<string, CrmDeal>();
  readonly raise = new Map<string, CrmRaise>();
  private readonly rows = new Map<string, CompanyRow>();
  private dealRowCache = new Map<string, DealRow>();
  private raiseRowCache = new Map<string, RaiseRow>();
  private signalCache: SignalView[] | null = null;

  constructor(book: CrmBook) {
    this.book = book;
    this.asOf = book.asOf;
    for (const c of book.companies) this.company.set(c.id, c);
    for (const c of book.contacts) this.contact.set(c.id, c);
    for (const a of book.affiliations) {
      if (a.companyId) this.affByCompany.set(a.companyId, [...(this.affByCompany.get(a.companyId) || []), a]);
      if (a.contactId) this.affByContact.set(a.contactId, [...(this.affByContact.get(a.contactId) || []), a]);
    }
    for (const l of book.roleLinks) this.linksByCompany.set(l.companyId, [...(this.linksByCompany.get(l.companyId) || []), l]);
    for (const t of book.lastTouches) this.touch.set(t.entityId, { at: t.at, kind: t.kind, interactionId: t.interactionId, viaId: t.entityId });
    for (const i of book.interactions) {
      for (const id of new Set(i.parties.map((p) => p.entityId).filter((v): v is string => Boolean(v)))) {
        this.byEntity.set(id, [...(this.byEntity.get(id) || []), i]);
      }
    }
    for (const [code, values] of Object.entries(book.lists)) this.lists[code] = new Map(values.map((v) => [v.code, v]));
    for (const role of book.lists.CRM_COMPANY_ROLE || []) {
      const lens = role.metadata.lens ? String(role.metadata.lens) : null;
      if (lens && !NON_TREE_LENSES.has(lens)) this.lensOfRole.set(role.code, lens);
    }
    const roleList = this.lists.CRM_CONTACT_ROLE;
    this.seats = (book.lists.CRM_KEY_SEAT || []).map((s) => {
      const roles = Array.isArray(s.metadata.roles) ? (s.metadata.roles as unknown[]).map(String) : [];
      return { code: s.code, label: s.label, roles, words: [...(s.synonyms || []), ...roles.flatMap((r) => roleList?.get(r)?.synonyms || [])] };
    });
    this.stages = stageInfos(book.lists.CRM_RAISE_STAGE || []);
    for (const d of book.deals || []) this.deal.set(d.id, d);
    for (const r of book.raises || []) this.raise.set(r.id, r);
    // Our side: the client's people, then anyone named as an owner who is not one of them.
    const team = new Map<string, TeamRef>();
    for (const m of book.team || []) {
      const key = keyOf(m.email || m.name);
      team.set(key, { key, name: m.name, initials: m.initials || initialsOf(m.name), email: m.email, member: true });
    }
    for (const c of book.companies) {
      const v = c.values.COMPANY_COVERAGE_OWNER;
      if (v && !this.teamRef(v, team)) team.set(keyOf(v), { key: keyOf(v), name: v, initials: initialsOf(v), email: v.includes('@') ? v : null, member: false });
    }
    this.team = [...team.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  listLabel(list: string, code: string | null | undefined): string {
    if (!code) return '—';
    return this.lists[list]?.get(code)?.label ?? code;
  }

  nameOf(id: string | null | undefined): string {
    if (!id) return '';
    return this.company.get(id)?.name ?? this.contact.get(id)?.name ?? this.deal.get(id)?.name ?? this.raise.get(id)?.name
      ?? this.book.roleLinks.find((l) => l.recordId === id)?.recordName ?? '';
  }

  // ---------- our side ----------

  /** The team member a value (email or name) names. */
  private teamRef(value: string, team: Map<string, TeamRef>): TeamRef | null {
    const k = keyOf(value);
    if (team.has(k)) return team.get(k) ?? null;
    for (const t of team.values()) if (keyOf(t.name) === k || (t.email && keyOf(t.email) === k)) return t;
    return null;
  }

  member(value: string | null | undefined): TeamRef | null {
    if (!value) return null;
    return this.teamRef(value, new Map(this.team.map((t) => [t.key, t])));
  }

  /** Who on our side an interaction is credited to: its team member, else whoever saved it. */
  ourPerson(i: CrmInteraction): TeamRef | null {
    if (i.teamMember) return this.member(i.teamMember);
    if (i.createdBy) {
      const m = (this.book.team || []).find((t) => t.userId === i.createdBy);
      if (m) return this.member(m.email || m.name);
    }
    const internal = i.parties.find((p) => p.internal && p.address);
    return internal?.address ? this.member(internal.address) : null;
  }

  // ---------- roles, lenses ----------

  roles(companyId: string): string[] {
    const fromLinks = new Set((this.linksByCompany.get(companyId) || []).map((l) => l.roleCode));
    const listed = splitCodes(this.company.get(companyId)?.values.COMPANY_ROLES);
    const all = new Set([...fromLinks, ...listed]);
    const order = this.book.lists.CRM_COMPANY_ROLE || [];
    return [...all].sort((a, b) => (order.find((r) => r.code === a)?.order ?? 99) - (order.find((r) => r.code === b)?.order ?? 99));
  }

  roleLabels(companyId: string): string {
    return this.roles(companyId).map((r) => this.listLabel('CRM_COMPANY_ROLE', r)).join(', ');
  }

  lenses(companyId: string): string[] {
    const order = (this.book.lists.CRM_LENS || []).filter((l) => !NON_TREE_LENSES.has(l.code)).map((l) => l.code);
    return lensesOf(this.roles(companyId), this.lensOfRole, splitCodes(this.company.get(companyId)?.values.COMPANY_LENSES))
      .filter((code) => !NON_TREE_LENSES.has(code))
      .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }

  /** The role that puts a company under a lens, for "Tier 1 lender ...". */
  leadRole(companyId: string): string | null {
    const roles = this.roles(companyId);
    return roles.find((r) => this.lensOfRole.has(r)) ?? roles[0] ?? null;
  }

  /** Issuers and borrowers are companies with the Borrower role (linked from Issuer records or set on the company). */
  isBorrower(companyId: string): boolean {
    return this.roles(companyId).includes('BORROWER');
  }

  // ---------- people ----------

  current(a: CrmAffiliation): boolean {
    const start = a.values.CRM_AFF_START;
    const end = a.values.CRM_AFF_END;
    return (!start || start <= this.asOf) && (!end || end >= this.asOf);
  }

  people(companyId: string, onlyCurrent = false): CrmAffiliation[] {
    const all = this.affByCompany.get(companyId) || [];
    const shown = onlyCurrent ? all.filter((a) => this.current(a)) : all;
    return [...shown].sort((a, b) => Number(this.current(b)) - Number(this.current(a))
      || Number(b.values.CRM_AFF_PRIMARY_CONTACT === 'true') - Number(a.values.CRM_AFF_PRIMARY_CONTACT === 'true')
      || Number(b.values.CRM_AFF_IS_PRIMARY === 'true') - Number(a.values.CRM_AFF_IS_PRIMARY === 'true')
      || this.nameOf(a.contactId).localeCompare(this.nameOf(b.contactId)));
  }

  reachable(contactId: string | null): boolean {
    if (!contactId) return false;
    return (this.contact.get(contactId)?.values.CONTACT_STATUS || 'ACTIVE') === 'ACTIVE';
  }

  mainAffiliation(contactId: string): CrmAffiliation | null {
    const all = this.affByContact.get(contactId) || [];
    return all.find((a) => this.current(a) && a.values.CRM_AFF_IS_PRIMARY === 'true')
      ?? all.find((a) => this.current(a))
      ?? [...all].sort((a, b) => String(b.values.CRM_AFF_END || '').localeCompare(String(a.values.CRM_AFF_END || '')))[0]
      ?? null;
  }

  lastTouchOf(id: string): Touch | null { return this.touch.get(id) ?? null; }

  // ---------- cadence ----------

  cadence(companyId: string | null): Cadence {
    const values = companyId ? this.company.get(companyId)?.values || {} : {};
    const own = Number(values.COMPANY_CONTACT_CADENCE_DAYS);
    const tier = values.COMPANY_COVERAGE_TIER || null;
    const tierDays = Number(tier ? this.lists.CRM_COVERAGE_TIER?.get(tier)?.metadata.cadence_days : NaN);
    if (tier && Number.isFinite(tierDays) && tierDays > 0) {
      return Number.isFinite(own) && own > 0 ? { days: own, from: 'COMPANY', tier } : { days: tierDays, from: 'TIER', tier };
    }
    return { days: DEFAULT_CADENCE, from: 'DEFAULT', tier };
  }

  private latest(ids: string[]): Touch | null {
    let best: Touch | null = null;
    for (const id of ids) {
      const t = this.touch.get(id);
      if (t && (!best || t.at > best.at)) best = { ...t, viaId: id };
    }
    return best;
  }

  private circle(companyId: string): string[] {
    return [companyId, ...(this.affByCompany.get(companyId) || []).map((a) => a.contactId).filter((v): v is string => Boolean(v))];
  }

  /** The company's whole coverage picture, worked out once. */
  row(companyId: string): CompanyRow {
    const cached = this.rows.get(companyId);
    if (cached) return cached;
    const company = this.company.get(companyId) as CrmRecord;
    const v = company.values;
    const roles = this.roles(companyId);
    const lenses = this.lenses(companyId);
    const reference = lenses.length === 0;
    const statusMeta = this.lists.CRM_COMPANY_STATUS?.get(v.COMPANY_STATUS || '')?.metadata || {};
    const unscored = statusMeta.unscored === true;
    const tier = v.COMPANY_COVERAGE_TIER || null;
    const tierEntry = tier ? this.lists.CRM_COVERAGE_TIER?.get(tier) : undefined;
    const tierDays = Number(tierEntry?.metadata.cadence_days);
    const last = this.latest(this.circle(companyId));
    const cadence = cadenceView({
      tierCadence: tierEntry && Number.isFinite(tierDays) && tierDays > 0 ? tierDays : null,
      ownCadence: num(v.COMPANY_CONTACT_CADENCE_DAYS),
      reference, excluded: unscored, lastTouch: last ? dayOf(last.at) : null, asOf: this.asOf,
    });
    const affs = this.people(companyId, true).filter((a) => a.contactId && this.contact.has(a.contactId));
    const seen = new Set<string>();
    const people: PersonAtCompany[] = [];
    for (const a of affs) {
      if (seen.has(a.contactId as string)) continue;
      seen.add(a.contactId as string);
      const t = this.touch.get(a.contactId as string);
      people.push({ id: a.contactId as string, active: this.reachable(a.contactId), role: a.values.CRM_AFF_ROLE || null, title: a.values.CRM_AFF_TITLE || null, lastTouch: t ? dayOf(t.at) : null });
    }
    const primaryAff = affs.find((a) => a.values.CRM_AFF_PRIMARY_CONTACT === 'true' && this.reachable(a.contactId))
      ?? affs.find((a) => this.reachable(a.contactId));
    const list = this.companyActivity(companyId);
    const row: CompanyRow = {
      company, roles, lenses, reference, unscored, tier,
      tierRank: tierEntry ? tierEntry.order : null,
      owner: this.member(v.COMPANY_COVERAGE_OWNER),
      exposure: num(v.COMPANY_EXPOSURE),
      cadence, last, people,
      touched: peopleTouched(people, this.asOf),
      missing: missingSeats(people, this.seats),
      signals: this.signals().filter((s) => s.status === 'NEW' && s.companyIds.includes(companyId)),
      liveDeals: (this.book.deals || []).filter((d) => d.companyIds.includes(companyId) && this.dealOpen(d)),
      primary: primaryAff?.contactId ? { id: primaryAff.contactId, name: this.nameOf(primaryAff.contactId) } : null,
      touches90: this.within(list.filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind)), 90).length,
    };
    this.rows.set(companyId, row);
    return row;
  }

  allRows(): CompanyRow[] { return this.book.companies.map((c) => this.row(c.id)); }

  /** Companies passing the lens and owner filters. */
  filtered(filters: Filters): CompanyRow[] {
    return this.allRows().filter((r) => this.passes(r, filters));
  }

  passes(r: CompanyRow, filters: Filters): boolean {
    const borrower = this.isBorrower(r.company.id);
    if (filters.lens === REFERENCE && (!r.reference || borrower)) return false;
    if (filters.lens === BORROWERS && !borrower) return false;
    if (filters.lens && filters.lens !== REFERENCE && filters.lens !== BORROWERS && !r.lenses.includes(filters.lens)) return false;
    if (filters.owner === NO_OWNER && (r.owner || r.reference)) return false;
    if (filters.owner && filters.owner !== NO_OWNER && r.owner?.key !== filters.owner) return false;
    return true;
  }

  filterLabel(filters: Filters): string {
    const parts: string[] = [];
    if (filters.lens) parts.push(filters.lens === REFERENCE ? 'Reference data' : filters.lens === BORROWERS ? 'Issuers / borrowers' : this.listLabel('CRM_LENS', filters.lens));
    if (filters.owner) parts.push(filters.owner === NO_OWNER ? 'No owner' : `Owned by ${this.team.find((t) => t.key === filters.owner)?.name ?? filters.owner}`);
    return parts.join(' · ');
  }

  /** Staleness as older readers (the Outlook pane) name it. */
  companyStale(companyId: string): StaleView {
    const r = this.row(companyId);
    return { status: statusOf(r.cadence), days: r.cadence.daysSince, cadence: this.cadence(companyId), last: r.last };
  }

  contactStale(contactId: string): StaleView {
    const company = this.mainAffiliation(contactId)?.companyId ?? null;
    const last = this.latest([contactId]);
    const r = company ? this.row(company) : null;
    const c = cadenceView({
      tierCadence: r?.cadence.tiered ? r.cadence.cadence : null, reference: r?.reference ?? true, excluded: r?.unscored,
      lastTouch: last ? dayOf(last.at) : null, asOf: this.asOf,
    });
    return { status: statusOf(c), days: c.daysSince, cadence: this.cadence(company), last };
  }

  // ---------- activity ----------

  companyActivity(companyId: string): CrmInteraction[] {
    return uniqueNewest(this.circle(companyId).flatMap((id) => this.byEntity.get(id) || []));
  }

  contactActivity(contactId: string): CrmInteraction[] {
    return uniqueNewest(this.byEntity.get(contactId) || []);
  }

  activityFor(scope: Scope, filters: Filters = { lens: null, owner: null }): CrmInteraction[] {
    if (scope.kind === 'company') return this.companyActivity(scope.id);
    if (scope.kind === 'contact') return this.contactActivity(scope.id);
    if (scope.kind === 'deal') return uniqueNewest(this.byEntity.get(scope.id) || []);
    if (scope.kind === 'raise') return uniqueNewest(this.byEntity.get(scope.id) || []);
    const all = uniqueNewest(this.book.interactions);
    if (!filters.lens && !filters.owner) return all;
    const ids = new Set(this.filtered(filters).flatMap((r) => this.circle(r.company.id)));
    return all.filter((i) => i.parties.some((p) => p.entityId && ids.has(p.entityId)));
  }

  within(list: CrmInteraction[], days: number, offset = 0): CrmInteraction[] {
    const to = addDays(this.asOf, -offset);
    const from = addDays(to, -(days - 1));
    return list.filter((i) => { const d = dayOf(i.occurredAt); return d >= from && d <= to; });
  }

  /** The companies an interaction is with: companies on it and the companies of people on it. */
  companiesOf(i: CrmInteraction): string[] {
    const out = new Set<string>();
    for (const p of i.parties) {
      if (!p.entityId) continue;
      if (this.company.has(p.entityId)) out.add(p.entityId);
      else if (this.contact.has(p.entityId)) { const c = this.mainAffiliation(p.entityId)?.companyId; if (c) out.add(c); }
    }
    return [...out];
  }

  /** The deals and raises an interaction is tagged to. */
  tagsOf(i: CrmInteraction): Array<{ kind: 'DEAL' | 'RAISE'; id: string; name: string }> {
    const out: Array<{ kind: 'DEAL' | 'RAISE'; id: string; name: string }> = [];
    for (const p of i.parties) {
      if (!p.entityId) continue;
      if (this.deal.has(p.entityId)) out.push({ kind: 'DEAL', id: p.entityId, name: this.nameOf(p.entityId) });
      else if (this.raise.has(p.entityId)) out.push({ kind: 'RAISE', id: p.entityId, name: this.nameOf(p.entityId) });
    }
    return out;
  }

  /** The tag one tap adds to an untagged touch. */
  suggestedTag(i: CrmInteraction): { kind: 'DEAL' | 'RAISE'; id: string; name: string } | null {
    if (i.kind === 'TASK' || this.tagsOf(i).length) return null;
    const deals = new Map<string, string[]>();
    for (const d of this.book.deals || []) if (this.dealOpen(d)) for (const c of d.companyIds) deals.set(c, [...(deals.get(c) || []), d.id]);
    const raises = new Map<string, string[]>();
    for (const inv of this.book.raiseInvestors || []) {
      const raise = inv.raiseId ? this.raise.get(inv.raiseId) : undefined;
      if (inv.companyId && raise && !this.raiseDone(raise)) raises.set(inv.companyId, [...(raises.get(inv.companyId) || []), raise.id]);
    }
    const hit = suggestTag(this.companiesOf(i), deals, raises);
    return hit ? { ...hit, name: this.nameOf(hit.id) } : null;
  }

  kpis(list: CrmInteraction[], peopleIds: string[]): Kpis {
    const touches = list.filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind));
    const w90 = this.within(touches, 90);
    const p90 = this.within(touches, 90, 90);
    const y = this.within(touches, 365);
    const last90: Record<string, number> = { EMAIL: 0, MEETING: 0, CALL: 0, NOTE: 0 };
    for (const i of w90) last90[i.kind] = (last90[i.kind] || 0) + 1;
    const people = new Set(peopleIds);
    const touched = new Set<string>();
    const ours = new Set<string>();
    for (const i of w90) {
      for (const p of i.parties) if (p.entityId && people.has(p.entityId)) touched.add(p.entityId);
      const us = this.ourPerson(i);
      if (us) ours.add(us.key);
    }
    const tasks = list.filter((i) => i.kind === 'TASK' && !i.doneAt);
    const due = tasks.map((t) => t.dueOn).filter((d): d is string => Boolean(d)).sort();
    return {
      last90, total90: w90.length, prior90: p90.length, trend: w90.length - p90.length,
      total365: y.length, meetings365: y.filter((i) => i.kind === 'MEETING').length,
      inbound90: w90.filter((i) => i.kind === 'EMAIL' && i.direction === 'INBOUND').length,
      outbound90: w90.filter((i) => i.kind === 'EMAIL' && i.direction === 'OUTBOUND').length,
      peopleTouched90: touched.size, activePeople: people.size, coverage: people.size ? touched.size / people.size : null,
      ourPeople90: ours.size, openTasks: tasks.length, nextTaskDue: due[0] ?? null,
    };
  }

  activePeopleIds(companyId: string): string[] {
    return [...new Set(this.people(companyId, true).map((a) => a.contactId).filter((id): id is string => this.reachable(id)))];
  }

  companyKpis(companyId: string): Kpis {
    return this.kpis(this.companyActivity(companyId), this.activePeopleIds(companyId));
  }

  partyName(p: { entityId: string | null; name: string | null; address: string | null }): string {
    return (p.entityId && this.nameOf(p.entityId)) || p.name || p.address || 'Unknown';
  }

  /** Who an interaction was with: people first, without our side or the deals and raises it is tagged to. */
  withWhom(i: CrmInteraction): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of [...i.parties].sort((a, b) => Number(Boolean(this.contact.get(b.entityId || ''))) - Number(Boolean(this.contact.get(a.entityId || ''))))) {
      if (p.internal || (p.entityId && (this.deal.has(p.entityId) || this.raise.has(p.entityId)))) continue;
      const name = this.partyName(p);
      if (!seen.has(name)) { seen.add(name); out.push(name); }
    }
    return out;
  }

  // ---------- signals ----------

  /** Signals found in notes and emails by each signal type's phrases, with what was done about them. */
  signals(): SignalView[] {
    if (this.signalCache) return this.signalCache;
    const types = (this.book.lists.CRM_SIGNAL_TYPE || []).map((t) => ({
      code: t.code, label: t.label, chip: String(t.metadata.chip || 'Event'),
      phrases: Array.isArray(t.metadata.phrases) ? (t.metadata.phrases as unknown[]).map(String) : [],
    }));
    const decided = new Map((this.book.signalDecisions || []).map((d) => [`${d.interactionId}|${d.signalType}`, d.status]));
    const out: SignalView[] = [];
    for (const i of this.book.interactions) {
      if (i.kind === 'TASK') continue;
      for (const code of detectSignals(`${i.subject} ${i.snippet || ''}`, types)) {
        const t = types.find((x) => x.code === code);
        if (!t) continue;
        const status = (decided.get(`${i.id}|${code}`) as SignalView['status']) || 'NEW';
        out.push({ interactionId: i.id, type: code, label: t.label, chip: t.chip, at: i.occurredAt, subject: i.subject, companyIds: this.companiesOf(i), status });
      }
    }
    this.signalCache = out.sort((a, b) => b.at.localeCompare(a.at));
    return this.signalCache;
  }

  // ---------- deals ----------

  /** A deal is open until it reaches the last stage of DEAL_STAGE (funded or closed). */
  dealOpen(d: CrmDeal): boolean {
    const stages = this.book.lists.DEAL_STAGE || [];
    const last = stages[stages.length - 1]?.code;
    return !last || d.values.DEAL_STAGE !== last;
  }

  /** Deals with a company in the CRM, or with communications tagged to them. */
  crmDeals(): CrmDeal[] {
    return (this.book.deals || []).filter((d) => d.companyIds.length || (this.byEntity.get(d.id) || []).length);
  }

  dealRow(id: string): DealRow {
    const cached = this.dealRowCache.get(id);
    if (cached) return cached;
    const deal = this.deal.get(id) as CrmDeal;
    const comms = uniqueNewest(this.byEntity.get(id) || []).filter((i) => i.kind !== 'TASK');
    const row: DealRow = {
      deal, stage: deal.values.DEAL_STAGE || null, stageLabel: this.listLabel('DEAL_STAGE', deal.values.DEAL_STAGE), open: this.dealOpen(deal),
      size: num(deal.values.DEAL_FACILITY_SIZE), owner: deal.values.DEAL_TEAM || null, comms, lastComm: comms[0]?.occurredAt ?? null,
      nextStep: deal.values.DEAL_NEXT_STEP || null, nextStepDue: deal.values.DEAL_NEXT_STEP_DUE || null,
      type: deal.values.DEAL_TYPE || null, syndicateStatus: deal.values.SYNDICATE_STATUS || null,
    };
    this.dealRowCache.set(id, row);
    return row;
  }

  /** The relationship types a company has, in the order the CRM tailors its dashboards. */
  relationshipTypes(companyId: string): RelationshipKind[] {
    const roles = this.roles(companyId);
    const lenses = this.lenses(companyId);
    const out: RelationshipKind[] = [];
    if (roles.includes('BORROWER')) out.push('borrower');
    if (roles.includes('SPONSOR')) out.push('sponsor');
    if (roles.includes('LENDER') || roles.includes('CAPITAL_MARKETS') || lenses.includes(LENDERS)) out.push('lender');
    if (roles.includes('INVESTOR') || lenses.includes(INVESTORS)) out.push('investor');
    return out;
  }

  /** Deals where one of these companies is the issuer/borrower. */
  dealsAsBorrower(companyIds: readonly string[]): DealRow[] {
    const ids = new Set(companyIds);
    return (this.book.deals || [])
      .filter((d) => (d.borrowerCompanyIds ?? d.companyIds).some((id) => ids.has(id)))
      .map((d) => this.dealRow(d.id))
      .sort((a, b) => Number(b.open) - Number(a.open) || a.deal.name.localeCompare(b.deal.name));
  }

  /** Deals where one of these companies is the sponsor showing the deal. */
  dealsAsSponsor(companyIds: readonly string[]): DealRow[] {
    const ids = new Set(companyIds);
    return (this.book.deals || [])
      .filter((d) => (d.sponsorCompanyIds ?? d.companyIds).some((id) => ids.has(id)))
      .map((d) => this.dealRow(d.id))
      .sort((a, b) => Number(b.open) - Number(a.open) || a.deal.name.localeCompare(b.deal.name));
  }

  /** Syndicate seats where one of these companies is named as lender or agent bank. */
  lenderSeats(companyIds: readonly string[]): DealSeatRow[] {
    const ids = new Set(companyIds);
    const out: DealSeatRow[] = [];
    for (const seat of this.book.dealSeats || []) {
      if (!seat.dealId || !seat.lenderCompanyId || !ids.has(seat.lenderCompanyId) || !this.deal.has(seat.dealId)) continue;
      out.push({
        seat, row: this.dealRow(seat.dealId),
        roleLabel: seat.role ? this.listLabel('SYNDICATE_ROLE', seat.role) : 'Lender',
        assignmentLabel: seat.assignmentStatus ? this.listLabel('ASSIGNMENT_STATUS', seat.assignmentStatus) : '—',
      });
    }
    return out.sort((a, b) => Number(b.row.open) - Number(a.row.open) || a.row.deal.name.localeCompare(b.row.deal.name) || a.roleLabel.localeCompare(b.roleLabel));
  }

  /** All deals the company is the borrower, sponsor or named lender on. */
  dealsForCompany(companyId: string): DealRow[] {
    return (this.book.deals || []).filter((d) => d.companyIds.includes(companyId)).map((d) => this.dealRow(d.id))
      .sort((a, b) => Number(b.open) - Number(a.open) || a.deal.name.localeCompare(b.deal.name));
  }

  // ---------- fundraising ----------

  raiseDone(r: CrmRaise): boolean {
    return this.lists.CRM_RAISE_STATUS?.get(r.values.RAISE_STATUS || '')?.metadata.done === true;
  }

  raiseRow(id: string): RaiseRow {
    const cached = this.raiseRowCache.get(id);
    if (cached) return cached;
    const raise = this.raise.get(id) as CrmRaise;
    const stageOrder = new Map(this.stages.map((s, i) => [s.code, i]));
    const lines: InvestorLine[] = (this.book.raiseInvestors || []).filter((inv) => inv.raiseId === id).map((inv) => ({
      inv, company: inv.companyId ? this.company.get(inv.companyId) ?? null : null,
      stage: inv.values.RAISE_INV_STAGE || null, ask: num(inv.values.RAISE_INV_ASK) ?? 0, amount: num(inv.values.RAISE_INV_AMOUNT) ?? 0,
      probability: this.stages.find((s) => s.code === inv.values.RAISE_INV_STAGE)?.probability ?? 0,
    })).sort((a, b) => (stageOrder.get(b.stage || '') ?? -1) - (stageOrder.get(a.stage || '') ?? -1) || (b.amount || b.ask) - (a.amount || a.ask));
    const target = num(raise.values.RAISE_TARGET);
    const firstClose = raise.values.RAISE_FIRST_CLOSE || null;
    const row: RaiseRow = {
      raise, target, hardCap: num(raise.values.RAISE_HARD_CAP), firstClose, owner: raise.values.RAISE_OWNER || null, status: raise.values.RAISE_STATUS || null,
      lines, totals: raiseTotals(lines, this.stages, target, firstClose, this.asOf),
      comms: uniqueNewest(this.byEntity.get(id) || []).filter((i) => i.kind !== 'TASK'),
    };
    this.raiseRowCache.set(id, row);
    return row;
  }

  /** Open and done raises, with the next first close still ahead and the open pipeline added up. */
  raisePipeline(): RaisePipeline {
    const rows = (this.book.raises || []).map((r) => this.raiseRow(r.id));
    const open = rows.filter((r) => !this.raiseDone(r.raise)).sort((a, b) => String(a.firstClose || '9999').localeCompare(String(b.firstClose || '9999')));
    const done = rows.filter((r) => this.raiseDone(r.raise));
    const next = open.filter((r) => r.firstClose && r.firstClose >= this.asOf).sort((a, b) => String(a.firstClose).localeCompare(String(b.firstClose)))[0] ?? null;
    return {
      open, done, next,
      target: open.reduce((sum, r) => sum + (r.target ?? 0), 0),
      indicated: open.reduce((sum, r) => sum + r.totals.indicated, 0),
      weighted: open.reduce((sum, r) => sum + r.totals.weighted, 0),
    };
  }

  /** Investor companies the CRM has that are not in a raise, and may be asked (not do not contact or archived). */
  notInRaise(id: string): CompanyRow[] {
    const inIt = new Set(this.raiseRow(id).lines.map((l) => l.company?.id));
    return this.allRows().filter((r) => r.roles.includes('INVESTOR') || r.lenses.includes('INVESTORS'))
      .filter((r) => !inIt.has(r.company.id) && !r.unscored);
  }

  // ---------- labels ----------

  scopeLabel(scope: Scope): string {
    if (scope.kind === 'firm') return 'All relationships';
    return this.nameOf(scope.id) || (scope.kind === 'company' ? 'Company' : scope.kind === 'contact' ? 'Contact' : scope.kind === 'deal' ? 'Deal' : 'Campaign');
  }
}

export function statusOf(c: CadenceView): Staleness {
  if (c.neverContacted) return 'NEVER';
  if (!c.scored) return 'UNSCORED';
  return c.pastCadence ? 'STALE' : c.dueSoon ? 'DUE' : 'CURRENT';
}

export function uniqueNewest(list: CrmInteraction[]): CrmInteraction[] {
  const byId = new Map(list.map((i) => [i.id, i]));
  return [...byId.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export const cadenceText = (c: Cadence, ctx: Ctx): string =>
  (c.from === 'COMPANY' ? `every ${c.days} days (Contact Every on the company)` : c.from === 'TIER' ? `every ${c.days} days (${ctx.listLabel('CRM_COVERAGE_TIER', c.tier)})` : `no tier, so not scored (${c.days} days shown)`);

// ---------------------------------------------------------------------------
// Coverage over a set of companies
// ---------------------------------------------------------------------------

export interface CoverageTotals {
  companies: number; scored: number; onCadence: number; past: number; dueSoon: number; touched90: number; awaitingTier: number;
  never: number; reference: number; interactions30: number; interactions90: number; allPastUntouched: boolean;
}

export function coverageTotals(ctx: Ctx, rows: CompanyRow[], filters: Filters = { lens: null, owner: null }): CoverageTotals {
  const scored = rows.filter((r) => r.cadence.scored);
  const past = scored.filter((r) => r.cadence.pastCadence);
  const touches = ctx.activityFor({ kind: 'firm' }, filters).filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind));
  return {
    companies: rows.length, scored: scored.length, onCadence: scored.length - past.length, past: past.length,
    dueSoon: scored.filter((r) => r.cadence.dueSoon).length,
    touched90: rows.filter((r) => r.touches90 > 0).length,
    awaitingTier: rows.filter((r) => r.cadence.awaitingTier).length,
    never: rows.filter((r) => r.cadence.neverContacted).length,
    reference: rows.filter((r) => r.reference).length,
    interactions30: ctx.within(touches, 30).length, interactions90: ctx.within(touches, 90).length,
    allPastUntouched: past.length > 0 && past.every((r) => r.touched.touched === 0),
  };
}

export type AttentionRow = CompanyRow & { id: string; openSignals: number; reasons: AttentionReason[] };

export function attentionRows(ctx: Ctx, rows: CompanyRow[]): AttentionRow[] {
  const byId = new Map(rows.map((r) => [r.company.id, r]));
  const ranked = attentionQueue(rows.map((r) => ({
    id: r.company.id, cadence: r.cadence, reference: r.reference, tierRank: r.tierRank, exposure: r.exposure,
    openSignals: r.signals.length, liveDeals: r.liveDeals.length,
  })));
  // Ranked on counts; the row keeps its own signals and live deals.
  return ranked.map((q) => ({ ...(byId.get(q.id) as CompanyRow), id: q.id, openSignals: q.openSignals, reasons: q.reasons }));
}

export interface LensRow { code: string; label: string; rows: CompanyRow[]; totals: CoverageTotals; lastTouch: string | null; story: string }

/** Coverage by lens. Each lens leads with its own number (spec 7.8), from what the CRM holds. Lenses with no companies in view are left out. */
export function lensRows(ctx: Ctx, owner: string | null = null): LensRow[] {
  const borrowers = ctx.filtered({ lens: BORROWERS, owner });
  const borrowerRow: LensRow[] = borrowers.length ? [{
    code: BORROWERS, label: 'Issuers / borrowers', rows: borrowers,
    totals: coverageTotals(ctx, borrowers, { lens: BORROWERS, owner }),
    lastTouch: borrowers.map((r) => r.last?.at ?? '').sort().pop() || null,
    story: lensStory(ctx, 'deals', borrowers),
  }] : [];
  return [...borrowerRow, ...(ctx.book.lists.CRM_LENS || []).flatMap((lens) => {
    if (lens.metadata.tree === false || NON_TREE_LENSES.has(lens.code)) return [];
    const filters = { lens: lens.code, owner };
    const rows = ctx.filtered(filters);
    if (!rows.length) return [];
    const last = rows.map((r) => r.last?.at ?? '').sort().pop() || null;
    return [{ code: lens.code, label: lens.label, rows, totals: coverageTotals(ctx, rows, filters), lastTouch: last, story: lensStory(ctx, String(lens.metadata.story || ''), rows) }];
  })];
}

function lensStory(ctx: Ctx, kind: string, rows: CompanyRow[]): string {
  const ids = new Set(rows.map((r) => r.company.id));
  if (kind === 'deals') {
    const deals = (ctx.book.deals || []).filter((d) => d.companyIds.some((c) => ids.has(c)));
    if (!deals.length) return 'No deal is linked to these companies yet';
    const open = deals.filter((d) => ctx.dealOpen(d)).length;
    return `${deals.length} deal${deals.length === 1 ? '' : 's'} with them, ${open} open`;
  }
  if (kind === 'raises') {
    const open = (ctx.book.raises || []).filter((r) => !ctx.raiseDone(r)).map((r) => ctx.raiseRow(r.id))
      .sort((a, b) => String(a.firstClose || '9999').localeCompare(String(b.firstClose || '9999')));
    if (!open.length) return 'No open campaign';
    const next = open[0];
    const inRaise = next.lines.filter((l) => l.company && ids.has(l.company.id));
    const touched = inRaise.filter((l) => l.company && ctx.row(l.company.id).touches90 > 0).length;
    return `${next.raise.name}${next.totals.daysLeft != null ? `: first close in ${next.totals.daysLeft} days` : ''}, ${touched} of ${inRaise.length} investors in it touched in 90 days`;
  }
  if (kind === 'exposure') {
    const withExposure = rows.filter((r) => r.exposure);
    if (!withExposure.length) return 'No exposure recorded';
    const past = withExposure.filter((r) => r.cadence.pastCadence).length;
    const total = withExposure.reduce((s, r) => s + (r.exposure ?? 0), 0);
    return `${fmtMoneyShort(total)} exposure across ${withExposure.length}, ${past} past cadence`;
  }
  return '';
}

export function fmtMoneyShort(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(a >= 1e8 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (a >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${Math.round(v)}`;
}

// ---------------------------------------------------------------------------
// Relationship-type dashboards
// ---------------------------------------------------------------------------

function dashboard(role: DealDashboard['role'], deals: DealRow[], seats: DealSeatRow[]): DealDashboard {
  const byDeal = new Map<string, DealRow>();
  for (const row of deals) byDeal.set(row.deal.id, row);
  for (const s of seats) byDeal.set(s.row.deal.id, s.row);
  const rows = [...byDeal.values()];
  const comms = new Map<string, CrmInteraction>();
  for (const row of rows) for (const i of row.comms) comms.set(i.id, i);
  const lastComm = rows.map((r) => r.lastComm ?? '').filter(Boolean).sort().pop() || null;
  return {
    role, deals, seats,
    dealCount: rows.length,
    openCount: rows.filter((r) => r.open).length,
    totalSize: rows.reduce((sum, r) => sum + (r.size ?? 0), 0),
    commsCount: comms.size,
    agentRoles: seats.filter((s) => s.seat.role === 'ADMINISTRATIVE_AGENT').length,
    lastComm,
  };
}

/** The dashboards a company sees on Deals, tailored to its relationship types. */
export function companyDealDashboards(ctx: Ctx, companyId: string): DealDashboard[] {
  const types = ctx.relationshipTypes(companyId);
  const out: DealDashboard[] = [];
  if (types.includes('borrower')) out.push(dashboard('borrower', ctx.dealsAsBorrower([companyId]), []));
  if (types.includes('sponsor')) out.push(dashboard('sponsor', ctx.dealsAsSponsor([companyId]), []));
  if (types.includes('lender')) out.push(dashboard('lender', [], ctx.lenderSeats([companyId])));
  if (!out.length && !types.includes('investor')) out.push(dashboard('general', ctx.dealsForCompany(companyId), []));
  return out;
}

/** The dashboard for a tree group (borrowers, sponsors, lenders), or null for a general Deals view. */
export function groupDealDashboard(ctx: Ctx, filters: Filters): DealDashboard | null {
  const role = filters.lens === BORROWERS ? 'borrower' : filters.lens === SPONSORS ? 'sponsor' : filters.lens === LENDERS ? 'lender' : null;
  if (!role) return null;
  const ids = ctx.filtered(filters).map((r) => r.company.id);
  if (role === 'borrower') return dashboard('borrower', ctx.dealsAsBorrower(ids), []);
  if (role === 'sponsor') return dashboard('sponsor', ctx.dealsAsSponsor(ids), []);
  return dashboard('lender', [], ctx.lenderSeats(ids));
}

// ---------------------------------------------------------------------------
// The tree: companies under the lenses that track them, and reference data
// ---------------------------------------------------------------------------

export interface TreeNode {
  /** What choosing it does: a company (company:…) or a lens filter (lens:…); null for All relationships. A heading has no key. */
  key: string | null;
  id: string;
  kind: 'firm' | 'group' | 'filter' | 'company';
  label: string;
  children: TreeNode[];
}

/**
 * The tree lists the companies we track in the CRM: each lens with the companies under it,
 * then reference data. A lens with no companies in it is left out (an unused Deal sources
 * lens is not a tracked relationship). Our people are a filter, not tree rows; deals and
 * campaigns are opened from their tabs or tags and are never tree rows.
 */
export function buildTree(ctx: Ctx): TreeNode {
  const companyNode = (r: CompanyRow, under: string): TreeNode => ({ key: `company:${r.company.id}`, id: `${under}/${r.company.id}`, kind: 'company', label: r.company.name, children: [] });
  const lender = (code: string, label: string, rows: CompanyRow[]): TreeNode[] => rows.length ? [{
    key: `lens:${code}`, id: `lens:${code}`, kind: 'filter' as const, label,
    children: rows.map((r) => companyNode(r, code)),
  }] : [];
  const borrowers = lender(BORROWERS, 'Issuers / borrowers', ctx.filtered({ lens: BORROWERS, owner: null }));
  const lenses: TreeNode[] = (ctx.book.lists.CRM_LENS || []).flatMap((lens) => {
    if (lens.metadata.tree === false || NON_TREE_LENSES.has(lens.code)) return [];
    return lender(lens.code, lens.label, ctx.filtered({ lens: lens.code, owner: null }));
  });
  const reference = lender(REFERENCE, 'Reference data', ctx.filtered({ lens: REFERENCE, owner: null }));
  return {
    key: null, id: 'firm', kind: 'firm', label: 'All relationships',
    children: [...borrowers, ...lenses, ...reference],
  };
}

// ---------------------------------------------------------------------------
// People, our team, the inbox, setup and search
// ---------------------------------------------------------------------------

export interface ContactRow {
  contact: CrmRecord; aff: CrmAffiliation | null; companyId: string | null; owner: TeamRef | null;
  last: Touch | null; daysSince: number | null; tone: 'ok' | 'warn' | 'bad' | 'never'; status: string; noCfo: boolean;
}

/** Everyone in the CRM under the filters (their main company passes), longest since a touch first, never first of all. */
export function contactRows(ctx: Ctx, filters: Filters = { lens: null, owner: null }): ContactRow[] {
  const finance = ctx.seats.find((s) => s.code === 'FINANCE');
  const out: ContactRow[] = [];
  for (const contact of ctx.book.contacts) {
    const aff = ctx.mainAffiliation(contact.id);
    const companyId = aff?.companyId ?? null;
    const row = companyId && ctx.company.has(companyId) ? ctx.row(companyId) : null;
    if ((filters.lens || filters.owner) && (!row || !ctx.passes(row, filters))) continue;
    const last = ctx.lastTouchOf(contact.id);
    const daysSince = last ? daysSinceTouch(dayOf(last.at), ctx.asOf) : null;
    out.push({
      contact, aff, companyId,
      owner: ctx.member(contact.values.CONTACT_COVERAGE_OWNER) ?? row?.owner ?? null,
      last, daysSince, tone: sinceTone(daysSince), status: contact.values.CONTACT_STATUS || 'ACTIVE',
      noCfo: Boolean(row && finance && row.missing.some((s) => s.code === finance.code)),
    });
  }
  return out.sort((a, b) => (b.daysSince ?? Infinity) - (a.daysSince ?? Infinity) || a.contact.name.localeCompare(b.contact.name));
}

/** Our people's touches with a set of companies: days since each of us last touched each company. */
export interface CoverCell { days: number | null; touches90: number }
export interface CoverMatrix { team: TeamRef[]; rows: Array<{ row: CompanyRow; cells: Map<string, CoverCell> }> }

export function coverMatrix(ctx: Ctx, rows: CompanyRow[]): CoverMatrix {
  const used = new Set<string>();
  const out: CoverMatrix['rows'] = [];
  for (const row of rows) {
    const cells = new Map<string, CoverCell>();
    for (const i of ctx.companyActivity(row.company.id)) {
      if (!(TOUCH_KINDS as readonly string[]).includes(i.kind)) continue;
      const us = ctx.ourPerson(i);
      if (!us) continue;
      const day = dayOf(i.occurredAt);
      const cell = cells.get(us.key) ?? { days: null, touches90: 0 };
      const days = daysSinceTouch(day, ctx.asOf);
      if (days != null && (cell.days == null || days < cell.days)) cell.days = days;
      if (withinDays(day, ctx.asOf, 90)) cell.touches90 += 1;
      cells.set(us.key, cell);
      used.add(us.key);
    }
    if (row.owner) used.add(row.owner.key);
    out.push({ row, cells });
  }
  return { team: ctx.team.filter((t) => used.has(t.key)), rows: out };
}

export interface LoadRow { who: TeamRef; owned: CompanyRow[]; touches30: number; pastOwned: number }

/** Each of our people: accounts owned and touches credited to them in the last 30 days, under the filters. */
export function teamLoad(ctx: Ctx, rows: CompanyRow[], filters: Filters = { lens: null, owner: null }): { load: LoadRow[]; unowned: CompanyRow[] } {
  const touches = ctx.within(ctx.activityFor({ kind: 'firm' }, filters).filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind)), 30);
  const credit = new Map<string, number>();
  for (const i of touches) { const us = ctx.ourPerson(i); if (us) credit.set(us.key, (credit.get(us.key) ?? 0) + 1); }
  const load = ctx.team.map((who) => {
    const owned = rows.filter((r) => r.owner?.key === who.key);
    return { who, owned, touches30: credit.get(who.key) ?? 0, pastOwned: owned.filter((r) => r.cadence.pastCadence).length };
  }).filter((l) => l.owned.length || l.touches30);
  return { load, unowned: rows.filter((r) => !r.owner && !r.reference && !r.unscored) };
}

export interface StagedView { staged: CrmStaged; suggestion: StagedSuggestion; companyId: string | null }

/** Open staged addresses, most seen first, each with its one-tap suggestion (spec 7.9). */
export function stagedViews(ctx: Ctx): StagedView[] {
  const byDomain = new Map<string, { id: string; name: string }>();
  for (const c of ctx.book.companies) for (const d of domainsOfCompany(c)) if (!byDomain.has(d)) byDomain.set(d, { id: c.id, name: c.name });
  const teamNames = ctx.team.filter((t) => t.member).map((t) => t.name);
  return ctx.book.staged.filter((s) => s.status === 'OPEN').map((staged) => {
    const suggestion = stagedSuggestion({
      address: staged.address, name: staged.name, internalDomains: ctx.book.internalDomains, teamNames,
      companyByDomain: byDomain, guessedCompanyId: staged.companyId, guessedCompanyName: staged.companyName,
    });
    return { staged, suggestion, companyId: suggestion.kind === 'COMPANY' ? suggestion.companyId : null };
  }).sort((a, b) => b.staged.seen - a.staged.seen || b.staged.lastSeenAt.localeCompare(a.staged.lastSeenAt));
}

export interface UnmappedRecord { id: string; code: string; name: string; domain: string; role: string }
export interface SetupView { unmapped: UnmappedRecord[]; mapped: number; total: number; pct: number | null; clusters: Cluster<UnmappedRecord>[]; rest: UnmappedRecord[] }

/** Role records with no company, the share mapped, and the clusters proposed for them (spec 7.10). */
export function setupView(ctx: Ctx): SetupView {
  const unmapped = Object.entries(ctx.book.unlinked).flatMap(([role, list]) => list.map((r) => ({ ...r, role })));
  const mapped = ctx.book.roleLinks.length;
  const total = mapped + unmapped.length;
  const { clusters, rest } = clusterRecords(unmapped);
  return { unmapped, mapped, total, pct: total ? mapped / total : null, clusters, rest };
}

export interface SearchResults { companies: CompanyRow[]; people: ContactRow[]; staged: CrmStaged[] }

/** Global search (spec 6.9): every word must match; names that start with the query first. Empty: companies needing attention. */
export function searchAll(ctx: Ctx, query: string): SearchResults {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { companies: attentionRows(ctx, ctx.allRows()).slice(0, 5), people: [], staged: [] };
  const all = (text: string) => { const t = text.toLowerCase(); return words.every((w) => t.includes(w)); };
  const starts = (name: string) => Number(!name.toLowerCase().startsWith(words[0]));
  const companies = ctx.allRows().filter((r) => all(`${r.company.name} ${r.primary?.name ?? ''}`))
    .sort((a, b) => starts(a.company.name) - starts(b.company.name) || a.company.name.localeCompare(b.company.name)).slice(0, 5);
  const people = contactRows(ctx).filter((p) => all(`${p.contact.name} ${p.aff?.values.CRM_AFF_TITLE ?? ''} ${ctx.nameOf(p.companyId)} ${p.contact.values.CONTACT_EMAIL ?? ''}`))
    .sort((a, b) => starts(a.contact.name) - starts(b.contact.name) || a.contact.name.localeCompare(b.contact.name)).slice(0, 6);
  const staged = ctx.book.staged.filter((s) => s.status === 'OPEN' && all(`${s.name ?? ''} ${s.address}`)).slice(0, 3);
  return { companies, people, staged };
}

/** Touches in the last `days` days with no deal or raise tag, under the filters. */
export function untagged(ctx: Ctx, days: number, filters: Filters = { lens: null, owner: null }): CrmInteraction[] {
  return ctx.within(ctx.activityFor({ kind: 'firm' }, filters).filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind) && !ctx.tagsOf(i).length), days);
}

/** The week group an item falls in, to the As Of date. */
export function weekOf(day: string, asOf: string): 'This week' | 'Last week' | 'Earlier' {
  const d = daysBetween(day.slice(0, 10), asOf);
  return d < 7 ? 'This week' : d < 14 ? 'Last week' : 'Earlier';
}
