/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Built by the view
 * module's own functions from the same book the tabs draw, with totals first and long lists
 * capped. No ids. read_surface runs this too, on the book the crmBook query returns.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { CrmBook, CrmInteraction } from './data';
import { ALL_TABS, TAB_INFO, type TabKey } from './tab-info';
import { cadenceText, coverageRows, coverageTotals, Ctx, type Kpis, type Scope, type StaleView } from './view';
import { dayOf, KIND_LABEL } from './format';

export { TAB_INFO, ALL_TABS } from './tab-info';

const cap = <T,>(list: readonly T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });

function tab(key: TabKey, data: Record<string, unknown> | null): SurfaceTabPayload {
  const info = TAB_INFO[key];
  return { label: info.label, purpose: info.purpose, howToRead: info.howToRead, data };
}

const staleData = (ctx: Ctx, s: StaleView) => ({
  status: s.status, lastTouch: s.last ? dayOf(s.last.at) : null, lastTouchKind: s.last ? KIND_LABEL[s.last.kind] ?? s.last.kind : null,
  lastTouchWith: s.last ? ctx.nameOf(s.last.viaId) : null, daysSince: s.days, cadenceDays: s.cadence.days, cadence: cadenceText(s.cadence, ctx),
});

const kpiData = (k: Kpis) => ({
  last90: { ...k.last90, total: k.total90 }, prior90: k.prior90, trend: k.trend, last365: k.total365, meetings365: k.meetings365,
  inbound90: k.inbound90, outbound90: k.outbound90, peopleTouched90: k.peopleTouched90, activePeople: k.activePeople,
  coverage: k.coverage == null ? null : Math.round(k.coverage * 100) / 100, ourPeople90: k.ourPeople90, openTasks: k.openTasks, nextTaskDue: k.nextTaskDue,
});

export function activityData(ctx: Ctx, list: CrmInteraction[], limit = 40) {
  const recent = cap(list, limit);
  const count = (days: number) => {
    const out: Record<string, number> = {};
    for (const i of ctx.within(list, days)) out[KIND_LABEL[i.kind] ?? i.kind] = (out[KIND_LABEL[i.kind] ?? i.kind] ?? 0) + 1;
    return out;
  };
  return {
    readFrom: ctx.book.activityFrom,
    last30: count(30), last90: count(90), last365: count(365),
    openTasks: list.filter((i) => i.kind === 'TASK' && !i.doneAt).map((i) => ({ task: i.subject, due: i.dueOn, with: ctx.withWhom(i).slice(0, 4) })),
    recent: recent.shown.map((i) => ({
      when: dayOf(i.occurredAt), kind: KIND_LABEL[i.kind] ?? i.kind, subject: i.subject, with: ctx.withWhom(i).slice(0, 6),
      direction: i.direction, source: i.source, private: i.private || undefined, attachments: i.attachments || undefined, extract: i.snippet || undefined,
    })),
    moreRecent: recent.more,
  };
}

export function firmData(ctx: Ctx) {
  const rows = coverageRows(ctx);
  const totals = coverageTotals(ctx, rows);
  const list = cap(rows, 60);
  return {
    ...totals,
    byRole: Object.fromEntries((ctx.book.lists.CRM_COMPANY_ROLE || []).map((r) => [r.label, rows.filter((row) => row.roles.includes(r.code)).length]).filter(([, n]) => n)),
    companies: list.shown.map((r) => ({
      company: r.company.name, roles: r.roles.map((code) => ctx.listLabel('CRM_COMPANY_ROLE', code)),
      tier: ctx.listLabel('CRM_COVERAGE_TIER', r.company.values.COMPANY_COVERAGE_TIER), owner: r.company.values.COMPANY_COVERAGE_OWNER || null,
      ...staleData(ctx, r.stale), interactions90: r.kpis.total90, trend: r.kpis.trend, peopleTouched90: r.kpis.peopleTouched90, activePeople: r.kpis.activePeople,
    })),
    moreCompanies: list.more,
  };
}

export function contactsData(ctx: Ctx) {
  const rows = ctx.book.contacts.map((c) => {
    const aff = ctx.mainAffiliation(c.id);
    const s = ctx.contactStale(c.id);
    return {
      name: c.name, company: aff?.companyId ? ctx.nameOf(aff.companyId) : null, role: aff ? ctx.listLabel('CRM_CONTACT_ROLE', aff.values.CRM_AFF_ROLE) : null,
      title: aff?.values.CRM_AFF_TITLE || null, email: c.values.CONTACT_EMAIL || null, phone: c.values.CONTACT_PHONE_WORK || c.values.CONTACT_PHONE_MOBILE || null,
      status: c.values.CONTACT_STATUS || 'ACTIVE', lastTouch: s.last ? dayOf(s.last.at) : null, daysSince: s.days,
    };
  });
  const list = cap(rows, 80);
  const byStatus: Record<string, number> = {};
  for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  return { people: rows.length, byStatus, withNoCompany: rows.filter((r) => !r.company).length, contacts: list.shown, moreContacts: list.more };
}

export function stagedData(ctx: Ctx) {
  const open = ctx.book.staged.filter((s) => s.status === 'OPEN');
  const decided = ctx.book.staged.filter((s) => s.status !== 'OPEN');
  return {
    open: open.length,
    staged: open.slice(0, 50).map((s) => ({ address: s.address, name: s.name, companyGuess: s.companyId ? ctx.nameOf(s.companyId) : s.companyName, seen: s.seen, firstSeen: dayOf(s.firstSeenAt), lastSeen: dayOf(s.lastSeenAt), lastSubject: s.lastSubject })),
    recentDecisions: decided.slice(0, 20).map((s) => ({ address: s.address, decision: s.status, contact: s.contactId ? ctx.nameOf(s.contactId) : null, when: dayOf(s.decidedAt), note: s.note })),
  };
}

export function setupData(ctx: Ctx) {
  const unlinked: Record<string, unknown> = {};
  for (const [role, list] of Object.entries(ctx.book.unlinked)) {
    if (!list.length) continue;
    unlinked[ctx.listLabel('CRM_COMPANY_ROLE', role)] = { count: list.length, firstFew: list.slice(0, 15).map((r) => r.name) };
  }
  return { ownDomains: ctx.book.internalDomains, unlinked, companies: ctx.book.companies.length, canWrite: ctx.book.canWrite };
}

export function companyData(ctx: Ctx, id: string) {
  const c = ctx.company.get(id);
  if (!c) return null;
  const v = c.values;
  return {
    company: c.name, roles: ctx.roles(id).map((r) => ctx.listLabel('CRM_COMPANY_ROLE', r)),
    roleRecords: (ctx.linksByCompany.get(id) || []).map((l) => ({ role: ctx.listLabel('CRM_COMPANY_ROLE', l.roleCode), record: l.recordName })),
    companyStatus: v.COMPANY_STATUS || null, tier: ctx.listLabel('CRM_COVERAGE_TIER', v.COMPANY_COVERAGE_TIER), owner: v.COMPANY_COVERAGE_OWNER || null,
    ...staleData(ctx, ctx.companyStale(id)),
    kpis: kpiData(ctx.companyKpis(id)),
    profile: { website: v.COMPANY_WEBSITE || null, emailDomains: v.COMPANY_EMAIL_DOMAINS || null, phone: v.COMPANY_PHONE || null, address: [v.COMPANY_ADDRESS, v.COMPANY_CITY, v.COMPANY_COUNTRY].filter(Boolean).join(', ') || null },
  };
}

export function peopleData(ctx: Ctx, id: string) {
  const people = ctx.people(id);
  return {
    company: ctx.nameOf(id),
    current: people.filter((a) => ctx.current(a)).length,
    past: people.filter((a) => !ctx.current(a)).length,
    people: people.map((a) => {
      const s = a.contactId ? ctx.contactStale(a.contactId) : null;
      const contact = a.contactId ? ctx.contact.get(a.contactId) : null;
      return {
        name: ctx.nameOf(a.contactId), role: ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE), title: a.values.CRM_AFF_TITLE || null,
        main: a.values.CRM_AFF_IS_PRIMARY === 'true', from: a.values.CRM_AFF_START || null, to: a.values.CRM_AFF_END || null, current: ctx.current(a),
        email: contact?.values.CONTACT_EMAIL || null, status: contact?.values.CONTACT_STATUS || 'ACTIVE',
        lastTouch: s?.last ? dayOf(s.last.at) : null, daysSince: s?.days ?? null,
      };
    }),
  };
}

export function profileData(ctx: Ctx, id: string) {
  const c = ctx.contact.get(id);
  if (!c) return null;
  const v = c.values;
  const s = ctx.contactStale(id);
  const main = ctx.mainAffiliation(id);
  return {
    name: c.name, contactStatus: v.CONTACT_STATUS || 'ACTIVE', email: v.CONTACT_EMAIL || null, otherEmails: v.CONTACT_OTHER_EMAILS || null,
    workPhone: v.CONTACT_PHONE_WORK || null, mobile: v.CONTACT_PHONE_MOBILE || null, linkedIn: v.CONTACT_LINKEDIN || null,
    address: [v.CONTACT_ADDRESS, v.CONTACT_CITY, v.CONTACT_COUNTRY].filter(Boolean).join(', ') || null, coverageOwner: v.CONTACT_COVERAGE_OWNER || null,
    mainCompany: main?.companyId ? ctx.nameOf(main.companyId) : null,
    affiliations: (ctx.affByContact.get(id) || []).map((a) => ({
      company: ctx.nameOf(a.companyId), role: ctx.listLabel('CRM_CONTACT_ROLE', a.values.CRM_AFF_ROLE), title: a.values.CRM_AFF_TITLE || null,
      main: a.values.CRM_AFF_IS_PRIMARY === 'true', from: a.values.CRM_AFF_START || null, to: a.values.CRM_AFF_END || null, current: ctx.current(a),
    })),
    ...staleData(ctx, s),
    kpis: kpiData(ctx.kpis(ctx.contactActivity(id), [id])),
  };
}

const CHOOSE_COMPANY = { note: 'This tab is for one company. Choose a company in the tree.' };
const CHOOSE_PERSON = { note: 'This tab is for one person. Choose a person in the tree.' };

export function buildTabs(input: { book: CrmBook | null; scope: Scope }): Record<string, SurfaceTabPayload> {
  const out: Record<string, SurfaceTabPayload> = {};
  if (!input.book) {
    for (const key of ALL_TABS) out[key] = tab(key, null);
    return out;
  }
  const ctx = new Ctx(input.book);
  const scope = input.scope;
  const base = { asOf: ctx.asOf, inView: ctx.scopeLabel(scope) };
  // The firm's tabs show every company whatever is chosen: the page shows them with All companies chosen.
  const firm = { asOf: ctx.asOf, inView: 'All companies' };
  out.coverage = tab('coverage', { ...firm, ...firmData(ctx) });
  out.contacts = tab('contacts', { ...firm, ...contactsData(ctx) });
  out.activity = tab('activity', { ...base, ...activityData(ctx, ctx.activityFor(scope)) });
  out.staged = tab('staged', { ...firm, ...stagedData(ctx) });
  out.setup = tab('setup', { ...firm, ...setupData(ctx) });
  out.overview = tab('overview', scope.kind === 'company' ? { ...base, ...companyData(ctx, scope.id) } : { ...base, ...CHOOSE_COMPANY });
  out.people = tab('people', scope.kind === 'company' ? { ...base, ...peopleData(ctx, scope.id) } : { ...base, ...CHOOSE_COMPANY });
  out.profile = tab('profile', scope.kind === 'contact' ? { ...base, ...profileData(ctx, scope.id) } : { ...base, ...CHOOSE_PERSON });
  return out;
}

/**
 * One company or person as the Outlook pane shows it beside an email: the same story the
 * Overview, People and Profile tabs publish, with the latest few interactions. Built from
 * the same pieces as those tabs, so the pane and the surface never disagree.
 */
export function recordCard(ctx: Ctx, id: string, recent = 5): Record<string, unknown> | null {
  if (ctx.company.has(id)) {
    const people = peopleData(ctx, id);
    return {
      kind: 'company',
      ...companyData(ctx, id),
      people: people.people.filter((p) => p.current).slice(0, 8),
      morePeople: Math.max(0, people.current - 8),
      activity: activityData(ctx, ctx.companyActivity(id), recent),
    };
  }
  if (ctx.contact.has(id)) {
    const main = ctx.mainAffiliation(id);
    return {
      kind: 'contact',
      ...profileData(ctx, id),
      mainCompanyId: main?.companyId ?? null,
      role: main ? ctx.listLabel('CRM_CONTACT_ROLE', main.values.CRM_AFF_ROLE) : null,
      title: main?.values.CRM_AFF_TITLE || null,
      activity: activityData(ctx, ctx.contactActivity(id), recent),
    };
  }
  return null;
}
