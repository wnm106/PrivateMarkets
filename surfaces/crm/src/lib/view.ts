/**
 * What the CRM works out from its book: each company's roles, people, activity, last touch,
 * staleness and interaction KPIs, and the tree. Server-safe (no React), so the page and
 * read_surface work them out the same way (docs/CRM.md).
 *
 * Staleness. A company should be contacted every N days: its Contact Every (days), else its
 * coverage tier's cadence (`cadence_days` on the tier in CRM_COVERAGE_TIER), else DEFAULT_CADENCE.
 * Its last touch is the latest email, meeting, call or note, on or before the As Of date, with
 * the company itself or anyone who is or was affiliated with it. Days since is As Of minus that day.
 *   CURRENT  days since below three quarters of the cadence
 *   DUE      from three quarters of the cadence up to the cadence: contact them soon
 *   STALE    past the cadence
 *   NEVER    no interaction on record
 */
import type { CrmAffiliation, CrmBook, CrmInteraction, CrmListValue, CrmRecord, CrmRoleLink } from './data';
import { addDays, dayOf, daysBetween, fmtDays, STATUS_LABEL } from './format';

/** Days between contacts for a company with no tier and no Contact Every. */
export const DEFAULT_CADENCE = 180;
/** The share of the cadence after which a company is due. */
export const DUE_SHARE = 0.75;
/** Activity kinds that count as a touch. A task is a plan, not a touch. */
export const TOUCH_KINDS = ['EMAIL', 'MEETING', 'CALL', 'NOTE'] as const;

export type Staleness = 'CURRENT' | 'DUE' | 'STALE' | 'NEVER';
export type Scope = { kind: 'firm' } | { kind: 'company'; id: string } | { kind: 'contact'; id: string };

export const scopeKey = (scope: Scope): string | null => (scope.kind === 'firm' ? null : `${scope.kind}:${scope.id}`);

export function parseScope(book: CrmBook, item: string | null): Scope {
  const m = /^(company|contact):(.+)$/.exec(item || '');
  if (!m) return { kind: 'firm' };
  const id = m[2];
  if (m[1] === 'company' && book.companies.some((c) => c.id === id)) return { kind: 'company', id };
  if (m[1] === 'contact' && book.contacts.some((c) => c.id === id)) return { kind: 'contact', id };
  return { kind: 'firm' };
}

export interface Cadence { days: number; from: 'COMPANY' | 'TIER' | 'DEFAULT'; tier: string | null }
export interface Touch { at: string; kind: string; interactionId: string; viaId: string }
export interface StaleView { status: Staleness; days: number | null; cadence: Cadence; last: Touch | null }

export interface Kpis {
  /** Touches in the last 90 days, by kind, and in all. */
  last90: Record<string, number>;
  total90: number;
  /** Touches in the 90 days before those. */
  prior90: number;
  trend: number;
  total365: number;
  meetings365: number;
  inbound90: number;
  outbound90: number;
  /** Of the company's people now there (not left, not do-not-contact), how many were in a touch in the last 90 days. */
  peopleTouched90: number;
  activePeople: number;
  coverage: number | null;
  /** Our own people in its touches in the last 90 days: who saved them and our addresses on them. */
  ourPeople90: number;
  openTasks: number;
  nextTaskDue: string | null;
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
  }

  listLabel(list: string, code: string | null | undefined): string {
    if (!code) return '—';
    return this.lists[list]?.get(code)?.label ?? code;
  }

  /** A record's name, whether it is a company, a contact or a role record linked to a company. */
  nameOf(id: string | null | undefined): string {
    if (!id) return '';
    return this.company.get(id)?.name ?? this.contact.get(id)?.name ?? this.book.roleLinks.find((l) => l.recordId === id)?.recordName ?? '';
  }

  /** The roles a company has, in the list's order: from its linked role records, then from its Roles. */
  roles(companyId: string): string[] {
    const fromLinks = new Set((this.linksByCompany.get(companyId) || []).map((l) => l.roleCode));
    const listed = String(this.company.get(companyId)?.values.COMPANY_ROLES || '').split(/[,;]\s*/).map((v) => v.trim()).filter(Boolean);
    const all = new Set([...fromLinks, ...listed]);
    const order = this.book.lists.CRM_COMPANY_ROLE || [];
    return [...all].sort((a, b) => (order.find((r) => r.code === a)?.order ?? 99) - (order.find((r) => r.code === b)?.order ?? 99));
  }

  roleLabels(companyId: string): string {
    return this.roles(companyId).map((r) => this.listLabel('CRM_COMPANY_ROLE', r)).join(', ');
  }

  /** An affiliation that holds at the As Of date: started by then (or no start) and not ended before it. */
  current(a: CrmAffiliation): boolean {
    const start = a.values.CRM_AFF_START;
    const end = a.values.CRM_AFF_END;
    return (!start || start <= this.asOf) && (!end || end >= this.asOf);
  }

  /** The company's affiliations, those that hold first. */
  people(companyId: string, onlyCurrent = false): CrmAffiliation[] {
    const all = this.affByCompany.get(companyId) || [];
    const shown = onlyCurrent ? all.filter((a) => this.current(a)) : all;
    return [...shown].sort((a, b) => Number(this.current(b)) - Number(this.current(a))
      || Number(b.values.CRM_AFF_IS_PRIMARY === 'true') - Number(a.values.CRM_AFF_IS_PRIMARY === 'true')
      || this.nameOf(a.contactId).localeCompare(this.nameOf(b.contactId)));
  }

  /** A person who can be contacted: not left, not do not contact. */
  reachable(contactId: string | null): boolean {
    if (!contactId) return false;
    const status = this.contact.get(contactId)?.values.CONTACT_STATUS || 'ACTIVE';
    return status === 'ACTIVE';
  }

  /** The person's main affiliation that holds, else any that holds, else their latest. */
  mainAffiliation(contactId: string): CrmAffiliation | null {
    const all = this.affByContact.get(contactId) || [];
    return all.find((a) => this.current(a) && a.values.CRM_AFF_IS_PRIMARY === 'true')
      ?? all.find((a) => this.current(a))
      ?? [...all].sort((a, b) => String(b.values.CRM_AFF_END || '').localeCompare(String(a.values.CRM_AFF_END || '')))[0]
      ?? null;
  }

  cadence(companyId: string | null): Cadence {
    const values = companyId ? this.company.get(companyId)?.values || {} : {};
    const own = Number(values.COMPANY_CONTACT_CADENCE_DAYS);
    const tier = values.COMPANY_COVERAGE_TIER || null;
    if (Number.isFinite(own) && own > 0) return { days: own, from: 'COMPANY', tier };
    const tierDays = Number(tier ? this.lists.CRM_COVERAGE_TIER?.get(tier)?.metadata.cadence_days : NaN);
    if (Number.isFinite(tierDays) && tierDays > 0) return { days: tierDays, from: 'TIER', tier };
    return { days: DEFAULT_CADENCE, from: 'DEFAULT', tier };
  }

  /** The latest touch with any of these records, on or before the As Of date. */
  private latest(ids: string[]): Touch | null {
    let best: Touch | null = null;
    for (const id of ids) {
      const t = this.touch.get(id);
      if (t && (!best || t.at > best.at)) best = { ...t, viaId: id };
    }
    return best;
  }

  /** The company and everyone who is or was affiliated with it. */
  private circle(companyId: string): string[] {
    return [companyId, ...(this.affByCompany.get(companyId) || []).map((a) => a.contactId).filter((v): v is string => Boolean(v))];
  }

  stale(last: Touch | null, cadence: Cadence): StaleView {
    if (!last) return { status: 'NEVER', days: null, cadence, last: null };
    const days = Math.max(0, daysBetween(dayOf(last.at), this.asOf));
    const status: Staleness = days > cadence.days ? 'STALE' : days >= Math.round(cadence.days * DUE_SHARE) ? 'DUE' : 'CURRENT';
    return { status, days, cadence, last };
  }

  companyStale(companyId: string): StaleView {
    return this.stale(this.latest(this.circle(companyId)), this.cadence(companyId));
  }

  /** A person, against their main company's cadence. */
  contactStale(contactId: string): StaleView {
    const company = this.mainAffiliation(contactId)?.companyId ?? null;
    return this.stale(this.latest([contactId]), this.cadence(company));
  }

  /** Interactions in the book's window with the company or anyone who is or was at it, newest first. */
  companyActivity(companyId: string): CrmInteraction[] {
    return uniqueNewest(this.circle(companyId).flatMap((id) => this.byEntity.get(id) || []));
  }

  contactActivity(contactId: string): CrmInteraction[] {
    return uniqueNewest(this.byEntity.get(contactId) || []);
  }

  activityFor(scope: Scope): CrmInteraction[] {
    if (scope.kind === 'company') return this.companyActivity(scope.id);
    if (scope.kind === 'contact') return this.contactActivity(scope.id);
    return uniqueNewest(this.book.interactions);
  }

  /** Interactions dated from `from` to the As Of date, both days counted. */
  within(list: CrmInteraction[], days: number, offset = 0): CrmInteraction[] {
    const to = addDays(this.asOf, -offset);
    const from = addDays(to, -(days - 1));
    return list.filter((i) => { const d = dayOf(i.occurredAt); return d >= from && d <= to; });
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
      for (const p of i.parties) {
        if (p.entityId && people.has(p.entityId)) touched.add(p.entityId);
        if (p.internal && p.address) ours.add(p.address);
      }
      if (i.createdBy) ours.add(i.createdBy);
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

  /** The people now at a company who can be contacted. */
  activePeopleIds(companyId: string): string[] {
    return [...new Set(this.people(companyId, true).map((a) => a.contactId).filter((id): id is string => this.reachable(id)))];
  }

  companyKpis(companyId: string): Kpis {
    return this.kpis(this.companyActivity(companyId), this.activePeopleIds(companyId));
  }

  /** A party's name as the screen shows it. */
  partyName(p: { entityId: string | null; name: string | null; address: string | null }): string {
    return (p.entityId && this.nameOf(p.entityId)) || p.name || p.address || 'Unknown';
  }

  /** Who an interaction was with: our counterparts first, without our own side. */
  withWhom(i: CrmInteraction): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of [...i.parties].sort((a, b) => Number(Boolean(this.contact.get(b.entityId || ''))) - Number(Boolean(this.contact.get(a.entityId || ''))))) {
      if (p.internal) continue;
      const name = this.partyName(p);
      if (!seen.has(name)) { seen.add(name); out.push(name); }
    }
    return out;
  }

  scopeLabel(scope: Scope): string {
    if (scope.kind === 'company') return this.company.get(scope.id)?.name ?? 'Company';
    if (scope.kind === 'contact') return this.contact.get(scope.id)?.name ?? 'Contact';
    return 'All companies';
  }
}

function uniqueNewest(list: CrmInteraction[]): CrmInteraction[] {
  const byId = new Map(list.map((i) => [i.id, i]));
  return [...byId.values()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export const STATUS_RANK: Record<Staleness, number> = { STALE: 0, NEVER: 1, DUE: 2, CURRENT: 3 };
export const STATUS_TONE: Record<Staleness, string> = { STALE: 'breach', NEVER: 'na', DUE: 'near', CURRENT: 'ok' };

export const staleText = (v: StaleView): string =>
  (v.status === 'NEVER' ? STATUS_LABEL.NEVER : `${STATUS_LABEL[v.status]} · ${fmtDays(v.days)}`);

export const cadenceText = (c: Cadence, ctx: Ctx): string =>
  (c.from === 'COMPANY' ? `every ${c.days} days (set on the company)` : c.from === 'TIER' ? `every ${c.days} days (${ctx.listLabel('CRM_COVERAGE_TIER', c.tier)})` : `every ${c.days} days (no tier set)`);

// ---------------------------------------------------------------------------
// The coverage rows: one per company, worked out once for the Coverage tab and the assistant
// ---------------------------------------------------------------------------

export interface CoverageRow { company: CrmRecord; roles: string[]; stale: StaleView; kpis: Kpis }

export function coverageRows(ctx: Ctx, role: string | null = null): CoverageRow[] {
  return ctx.book.companies
    .map((company) => ({ company, roles: ctx.roles(company.id), stale: ctx.companyStale(company.id), kpis: ctx.companyKpis(company.id) }))
    .filter((row) => !role || (role === '-' ? row.roles.length === 0 : row.roles.includes(role)))
    .sort((a, b) => STATUS_RANK[a.stale.status] - STATUS_RANK[b.stale.status]
      || (b.stale.days ?? 0) / b.stale.cadence.days - (a.stale.days ?? 0) / a.stale.cadence.days
      || a.company.name.localeCompare(b.company.name));
}

export interface CoverageTotals { companies: number; stale: number; due: number; never: number; current: number; touched90: number; interactions90: number; staleTier1: number }

export function coverageTotals(ctx: Ctx, rows: CoverageRow[]): CoverageTotals {
  const count = (s: Staleness) => rows.filter((r) => r.stale.status === s).length;
  const firstTier = (ctx.book.lists.CRM_COVERAGE_TIER || [])[0]?.code;
  return {
    companies: rows.length, stale: count('STALE'), due: count('DUE'), never: count('NEVER'), current: count('CURRENT'),
    touched90: rows.filter((r) => r.kpis.total90 > 0).length,
    interactions90: ctx.within(uniqueNewest(ctx.book.interactions).filter((i) => (TOUCH_KINDS as readonly string[]).includes(i.kind)), 90).length,
    staleTier1: rows.filter((r) => r.stale.status === 'STALE' && firstTier && r.company.values.COMPANY_COVERAGE_TIER === firstTier).length,
  };
}

// ---------------------------------------------------------------------------
// The tree: the firm, its companies by role, and the people at each
// ---------------------------------------------------------------------------

export interface TreeNode {
  /** The selection it stands for, in the URL; null for the firm. A group has its own id and is a heading. */
  key: string | null;
  id: string;
  kind: 'firm' | 'group' | 'company' | 'contact';
  label: string;
  sub: string;
  alert: 'breach' | 'watch' | null;
  children: TreeNode[];
}

export function buildTree(ctx: Ctx): TreeNode {
  const contactNode = (a: CrmAffiliation, under: string): TreeNode | null => {
    if (!a.contactId || !ctx.contact.has(a.contactId)) return null;
    const title = a.values.CRM_AFF_TITLE || ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE);
    return { key: `contact:${a.contactId}`, id: `${under}/${a.contactId}`, kind: 'contact', label: ctx.nameOf(a.contactId), sub: title === '—' ? '' : title, alert: null, children: [] };
  };
  const companyNode = (c: CrmRecord, group: string): TreeNode => {
    const s = ctx.companyStale(c.id);
    const kids = ctx.people(c.id, true).map((a) => contactNode(a, `${group}/${c.id}`)).filter((n): n is TreeNode => Boolean(n));
    return {
      key: `company:${c.id}`, id: `${group}/${c.id}`, kind: 'company', label: c.name, sub: staleText(s),
      alert: s.status === 'STALE' ? 'breach' : s.status === 'DUE' ? 'watch' : null, children: kids,
    };
  };
  const groups: TreeNode[] = [];
  for (const role of ctx.book.lists.CRM_COMPANY_ROLE || []) {
    const companies = ctx.book.companies.filter((c) => ctx.roles(c.id).includes(role.code));
    if (!companies.length) continue;
    groups.push({ key: null, id: `role:${role.code}`, kind: 'group', label: plural(role.label), sub: `${companies.length}`, alert: null, children: companies.map((c) => companyNode(c, role.code)) });
  }
  const none = ctx.book.companies.filter((c) => !ctx.roles(c.id).length);
  if (none.length) groups.push({ key: null, id: 'role:-', kind: 'group', label: 'No role yet', sub: `${none.length}`, alert: null, children: none.map((c) => companyNode(c, '-')) });
  const loose = ctx.book.contacts.filter((c) => !(ctx.affByContact.get(c.id) || []).some((a) => ctx.current(a)));
  if (loose.length) {
    groups.push({
      key: null, id: 'people:loose', kind: 'group', label: 'People with no company', sub: `${loose.length}`, alert: null,
      children: loose.map((c) => ({ key: `contact:${c.id}`, id: `loose/${c.id}`, kind: 'contact' as const, label: c.name, sub: c.values.CONTACT_EMAIL || '', alert: null, children: [] })),
    });
  }
  return { key: null, id: 'firm', kind: 'firm', label: 'All companies', sub: `${ctx.book.companies.length} companies · ${ctx.book.contacts.length} people`, alert: null, children: groups };
}

function plural(label: string): string {
  if (/y$/i.test(label) && !/[aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  if (/s$/i.test(label)) return label;
  return `${label}s`;
}
