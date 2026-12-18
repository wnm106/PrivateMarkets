/**
 * What every tab tells the assistant, open or not (docs/SURFACE_TABS.md). Built by the view
 * module's own functions from the same book the tabs draw, with totals first and long lists
 * capped. No ids. read_surface runs this too, on the book the crmBook query returns.
 */
import type { SurfaceTabPayload } from '@tapestrai/surface-sdk';
import type { CrmBook, CrmInteraction } from './data';
import { ALL_TABS, TAB_INFO, type TabKey } from './tab-info';
import {
  attentionRows, cadenceText, companyDealDashboards, contactRows, coverageTotals, coverMatrix, Ctx, fmtMoneyShort, groupDealDashboard, lensRows, searchAll, setupView, stagedViews, statusOf,
  teamLoad, untagged, type CompanyRow, type DealDashboard, type Filters, type Kpis, type Scope, type StaleView,
} from './view';
import { coverageHeadline, companyStory, nextActions, seatHolders, touchesByMonth } from './metrics';
import { dayOf, KIND_LABEL } from './format';

export { TAB_INFO, ALL_TABS } from './tab-info';

const cap = <T,>(list: readonly T[], n: number) => ({ shown: list.slice(0, n), more: Math.max(0, list.length - n) });
const NO_FILTERS: Filters = { lens: null, owner: null };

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

/** One company's coverage as a row of a table. */
export function rowData(ctx: Ctx, r: CompanyRow) {
  return {
    company: r.company.name, lenses: r.lenses.map((l) => ctx.listLabel('CRM_LENS', l)), roles: r.roles.map((x) => ctx.listLabel('CRM_COMPANY_ROLE', x)),
    reference: r.reference || undefined, doNotContactOrArchived: r.unscored || undefined,
    tier: r.tier ? ctx.listLabel('CRM_COVERAGE_TIER', r.tier) : null, owner: r.owner?.name ?? null, exposure: r.exposure,
    lastTouch: r.last ? dayOf(r.last.at) : null, daysSince: r.cadence.daysSince, cadenceDays: r.cadence.tiered ? r.cadence.cadence : null,
    daysPastCadence: r.cadence.pastCadence ? r.cadence.daysPast : null, dueSoon: r.cadence.dueSoon || undefined, awaitingTier: r.cadence.awaitingTier || undefined,
    peopleTouched90: `${r.touched.touched} of ${r.touched.of}`, missingSeats: r.missing.map((s) => s.label),
    openSignals: r.signals.map((s) => s.label), liveDeals: r.liveDeals.map((d) => d.name), primaryContact: r.primary?.name ?? null,
  };
}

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
    untagged: list.filter((i) => i.kind !== 'TASK' && !ctx.tagsOf(i).length).length,
    recent: recent.shown.map((i) => ({
      when: dayOf(i.occurredAt), kind: KIND_LABEL[i.kind] ?? i.kind, subject: i.subject, with: ctx.withWhom(i).slice(0, 6),
      tags: ctx.tagsOf(i).map((t) => t.name), suggestedTag: ctx.suggestedTag(i)?.name, ourSide: ctx.ourPerson(i)?.name,
      direction: i.direction, source: i.source, private: i.private || undefined, attachments: i.attachments || undefined, extract: i.snippet || undefined,
    })),
    moreRecent: recent.more,
    signals: ctx.signals().filter((s) => s.status === 'NEW' && list.some((i) => i.id === s.interactionId)).slice(0, 10)
      .map((s) => ({ signal: s.label, when: dayOf(s.at), subject: s.subject, companies: s.companyIds.map((id) => ctx.nameOf(id)) })),
  };
}

export function coverageData(ctx: Ctx, filters: Filters) {
  const rows = ctx.filtered(filters);
  const t = coverageTotals(ctx, rows, filters);
  const queue = attentionRows(ctx, rows);
  const top = queue.find((r) => r.cadence.pastCadence);
  const list = cap(queue, 40);
  return {
    headline: coverageHeadline({
      top: top ? { name: top.company.name, tierLabel: top.tier ? ctx.listLabel('CRM_COVERAGE_TIER', top.tier) : null, roleLabel: ctx.leadRole(top.company.id) ? ctx.listLabel('CRM_COMPANY_ROLE', ctx.leadRole(top.company.id)) : null, daysPast: top.cadence.daysPast ?? 0 } : null,
      awaitingTier: t.awaitingTier, scored: t.scored, companies: t.companies,
    }),
    totals: {
      companies: t.companies, tieredOnCadence: `${t.onCadence} of ${t.scored}`, pastCadence: t.past, dueIn14Days: t.dueSoon,
      touched90: t.touched90, touched90Share: t.companies ? Math.round((t.touched90 / t.companies) * 100) / 100 : null,
      awaitingTier: t.awaitingTier, neverContacted: t.never, referenceData: t.reference, interactions30: t.interactions30, interactions90: t.interactions90,
      everyPastCadenceHasNobodyTouched: t.allPastUntouched || undefined,
    },
    signalsThisWeek: ctx.signals().filter((s) => s.status === 'NEW' && s.companyIds.some((id) => rows.some((r) => r.company.id === id))).slice(0, 3)
      .map((s) => ({ signal: s.label, chip: s.chip, when: dayOf(s.at), subject: s.subject, companies: s.companyIds.map((id) => ctx.nameOf(id)) })),
    byLens: lensRows(ctx, filters.owner).map((l) => ({
      lens: l.label, companies: l.totals.companies, touched90: `${l.totals.touched90} of ${l.totals.companies}`, pastCadence: l.totals.past,
      awaitingTier: l.totals.awaitingTier, lastTouch: l.lastTouch ? dayOf(l.lastTouch) : null, story: l.story,
    })),
    needsAttention: list.shown.map((r) => ({ ...rowData(ctx, r), why: r.reasons })),
    moreNeedAttention: list.more,
  };
}

export function teamData(ctx: Ctx, filters: Filters) {
  const rows = ctx.filtered(filters).filter((r) => !r.reference);
  const m = coverMatrix(ctx, rows);
  const { load, unowned } = teamLoad(ctx, rows, filters);
  const list = cap(m.rows.filter((x) => x.cells.size || x.row.owner), 40);
  return {
    team: m.team.map((t) => t.name),
    whoCoversWhom: list.shown.map(({ row, cells }) => ({
      company: row.company.name, owner: row.owner?.name ?? null, peopleTouched90: `${row.touched.touched} of ${row.touched.of}`,
      daysSinceBy: Object.fromEntries(m.team.filter((t) => cells.has(t.key)).map((t) => [t.name, cells.get(t.key)?.days ?? null])),
    })),
    moreCompanies: list.more,
    load: load.map((l) => ({ person: l.who.name, accountsOwned: l.owned.length, touches30: l.touches30, ownedPastCadence: l.pastOwned })),
    unowned: unowned.length, unownedCompanies: unowned.slice(0, 20).map((r) => r.company.name),
  };
}

export function contactsData(ctx: Ctx, filters: Filters) {
  const rows = contactRows(ctx, filters);
  const list = cap(rows, 60);
  return {
    people: rows.length,
    noTouch90Plus: rows.filter((r) => r.daysSince != null && r.daysSince > 90).length,
    neverContacted: rows.filter((r) => r.daysSince == null).length,
    leftOrDoNotContact: rows.filter((r) => r.status !== 'ACTIVE').length,
    companyHasNoCfo: rows.filter((r) => r.noCfo).length,
    contacts: list.shown.map((r) => ({
      name: r.contact.name, company: ctx.nameOf(r.companyId) || null, role: r.aff ? ctx.listLabel('CRM_CONTACT_ROLE', r.aff.values.CRM_AFF_ROLE) : null,
      title: r.aff?.values.CRM_AFF_TITLE || null, owner: r.owner?.name ?? null, lastTouch: r.last ? dayOf(r.last.at) : null, daysSince: r.daysSince,
      status: r.status === 'ACTIVE' ? undefined : ctx.listLabel('CRM_CONTACT_STATUS', r.status),
    })),
    moreContacts: list.more,
  };
}

function dashboardData(ctx: Ctx, d: DealDashboard) {
  return {
    relationshipType: d.role,
    deals: d.dealCount, openDeals: d.openCount, facilitySize: d.totalSize, communicationsTagged: d.commsCount,
    ...(d.role === 'lender' ? { agentBankRoles: d.agentRoles } : {}),
    lastCommunication: d.lastComm ? dayOf(d.lastComm) : null,
    dealList: d.deals.map((r) => ({
      deal: r.deal.name, borrower: (r.deal.borrowerCompanyIds ?? r.deal.companyIds).map((id) => ctx.nameOf(id)),
      sponsor: (r.deal.sponsorCompanyIds ?? r.deal.companyIds).map((id) => ctx.nameOf(id)),
      stage: r.stageLabel, open: r.open, size: r.size, type: r.type, owner: r.owner,
      comms: r.comms.length, lastComm: r.lastComm ? dayOf(r.lastComm) : null, nextStep: r.nextStep, nextStepDue: r.nextStepDue,
    })),
    seats: d.seats.map((s) => ({
      deal: s.row.deal.name, lender: s.seat.lenderName ?? (s.seat.lenderCompanyId ? ctx.nameOf(s.seat.lenderCompanyId) : null),
      role: s.roleLabel, assignmentDocuments: s.assignmentLabel,
      borrower: (s.row.deal.borrowerCompanyIds ?? s.row.deal.companyIds).map((id) => ctx.nameOf(id)),
      stage: s.row.stageLabel, open: s.row.open, size: s.row.size,
      syndicateStatus: s.row.syndicateStatus ? ctx.listLabel('SYNDICATE_STATUS', s.row.syndicateStatus) : null,
      comms: s.row.comms.length, lastComm: s.row.lastComm ? dayOf(s.row.lastComm) : null,
    })),
  };
}

export function dealsData(ctx: Ctx, filters: Filters = NO_FILTERS) {
  const dash = groupDealDashboard(ctx, filters);
  if (dash) return { ...dashboardData(ctx, dash), untaggedLast30: untagged(ctx, 30).length };
  const rows = ctx.crmDeals().map((d) => ctx.dealRow(d.id));
  const open = rows.filter((r) => r.open);
  return {
    openDeals: open.length, openSize: open.reduce((s, r) => s + (r.size ?? 0), 0),
    commsTagged: rows.reduce((s, r) => s + r.comms.length, 0), untaggedLast30: untagged(ctx, 30).length,
    deals: rows.map((r) => ({
      deal: r.deal.name, counterparties: r.deal.companyIds.map((id) => ctx.nameOf(id)), borrower: (r.deal.borrowerCompanyIds ?? r.deal.companyIds).map((id) => ctx.nameOf(id)),
      sponsor: (r.deal.sponsorCompanyIds ?? r.deal.companyIds).map((id) => ctx.nameOf(id)),
      stage: r.stageLabel, open: r.open, size: r.size, type: r.type,
      owner: r.owner, comms: r.comms.length, lastComm: r.lastComm ? dayOf(r.lastComm) : null, nextStep: r.nextStep, nextStepDue: r.nextStepDue,
    })),
  };
}

export function raiseData(ctx: Ctx, id: string) {
  const r = ctx.raiseRow(id);
  const t = r.totals;
  return {
    raise: r.raise.name, fund: r.raise.fundName, status: ctx.listLabel('CRM_RAISE_STATUS', r.status), owner: r.owner,
    target: r.target, hardCap: r.hardCap, firstClose: r.firstClose, daysLeft: t.daysLeft,
    committed: t.committed, softCircled: t.soft, indicated: t.indicated, pipeline: t.pipeline, weighted: t.weighted,
    indicatedShareOfTarget: t.pct, weightedShareOfTarget: t.wpct, gapToTarget: t.gap, paceNeededPerWeek: t.paceNeeded,
    byStage: t.byStage.map((s) => ({ stage: ctx.listLabel('CRM_RAISE_STAGE', s.code), investors: s.count, amount: s.amount })),
    investors: r.lines.length, crmInvestorsNotInIt: ctx.notInRaise(id).length,
  };
}

export function raiseInvestorsData(ctx: Ctx, id: string) {
  const r = ctx.raiseRow(id);
  return {
    raise: r.raise.name,
    investors: r.lines.map((l) => {
      const row = l.company ? ctx.row(l.company.id) : null;
      return {
        investor: l.company?.name ?? l.inv.name, note: l.inv.values.RAISE_INV_NOTE || null, stage: ctx.listLabel('CRM_RAISE_STAGE', l.stage),
        ask: l.ask, indicatedOrCommitted: l.amount, weight: l.probability, lastTouch: row?.last ? dayOf(row.last.at) : null,
        comms: l.company ? r.comms.filter((i) => ctx.companiesOf(i).includes(l.company?.id ?? '')).length : 0, owner: row?.owner?.name ?? null,
      };
    }),
    notInRaiseYet: ctx.notInRaise(id).slice(0, 20).map((x) => x.company.name),
  };
}

export function fundraisingData(ctx: Ctx) {
  const p = ctx.raisePipeline();
  return {
    openCloses: p.open.length, doneCloses: p.done.length,
    nextFirstClose: p.next ? { raise: p.next.raise.name, firstClose: p.next.firstClose, daysLeft: p.next.totals.daysLeft } : null,
    openPipeline: { target: p.target, indicated: p.indicated, weighted: p.weighted },
    raises: (ctx.book.raises || []).map((x) => {
      const r = ctx.raiseRow(x.id);
      return {
        raise: x.name, status: ctx.listLabel('CRM_RAISE_STATUS', r.status), done: ctx.raiseDone(x), investors: r.lines.length, firstClose: r.firstClose, daysLeft: r.totals.daysLeft,
        committed: r.totals.committed, softCircled: r.totals.soft, indicated: r.totals.indicated, target: r.target,
        indicatedShareOfTarget: r.totals.pct, weightedShareOfTarget: r.totals.wpct,
      };
    }),
  };
}

export function inboxData(ctx: Ctx, companyId: string | null = null) {
  const open = stagedViews(ctx).filter((v) => !companyId || v.companyId === companyId);
  const decided = ctx.book.staged.filter((s) => s.status !== 'OPEN' && (!companyId || s.companyId === companyId));
  return {
    toReview: open.length, withCompanyGuess: open.filter((v) => v.suggestion.kind === 'COMPANY').length, decided: decided.length,
    open: open.slice(0, 40).map((v) => ({
      address: v.staged.address, name: v.staged.name, seen: v.staged.seen, lastSeen: dayOf(v.staged.lastSeenAt), lastSubject: v.staged.lastSubject,
      suggestion: v.suggestion.kind === 'COMPANY' ? `Add to ${ctx.nameOf(v.suggestion.companyId)}` : v.suggestion.kind === 'INTERNAL' ? 'This is us' : `Create company from ${v.suggestion.domain}`,
      reason: v.suggestion.reason,
    })),
    decidedList: decided.slice(0, 20).map((s) => ({ address: s.address, decision: s.status, contact: ctx.nameOf(s.contactId) || null, when: dayOf(s.decidedAt) })),
  };
}

export function setupData(ctx: Ctx) {
  const s = setupView(ctx);
  return {
    companies: ctx.book.companies.length, roleRecordsWithNoCompany: s.unmapped.length, mapped: `${s.mapped} of ${s.total}`, mappedShare: s.pct == null ? null : Math.round(s.pct * 100) / 100,
    excluded: (ctx.book.excluded || []).length,
    clusters: s.clusters.slice(0, 20).map((c) => ({ kind: c.kind === 'PARENT' ? 'Same parent' : 'Placeholders', label: c.label, records: c.records.length, range: c.range, names: c.records.slice(0, 6).map((r) => r.name) })),
    noObviousParent: s.rest.length,
    ourEmailDomains: ctx.book.internalDomains,
    cadenceByTier: (ctx.book.lists.CRM_COVERAGE_TIER || []).map((t) => ({ tier: t.label, cadenceDays: t.metadata.cadence_days ?? null })),
  };
}

export function companyData(ctx: Ctx, id: string) {
  const c = ctx.company.get(id);
  if (!c) return null;
  const v = c.values;
  const r = ctx.row(id);
  const signal = r.signals[0]?.label ?? null;
  const k = ctx.companyKpis(id);
  const year = ctx.asOf.slice(0, 4);
  return {
    ...rowData(ctx, r),
    roleRecords: (ctx.linksByCompany.get(id) || []).map((l) => ({ role: ctx.listLabel('CRM_COMPANY_ROLE', l.roleCode), record: l.recordName })),
    companyStatus: v.COMPANY_STATUS || null,
    story: companyStory({ name: c.name, cadence: r.cadence, peopleTouched: r.touched.touched, people: r.touched.of, signal }),
    nextActions: nextActions({ cadence: r.cadence, primary: r.primary, owner: r.owner?.name ?? null, reference: r.reference, missing: r.missing, signals: r.signals.map((s) => ({ interactionId: s.interactionId, signalType: s.type, label: s.label })) })
      .map((a) => (a.kind === 'CALL' ? `Call ${a.contactName}` : a.kind === 'OWNER' ? 'Assign an owner' : a.kind === 'TIER' ? 'Set a tier' : a.kind === 'SEAT' ? `Add a ${a.seatLabel} contact` : `Add a task: ${a.label}`)),
    ...staleData(ctx, ctx.companyStale(id)),
    interactionsThisYear: ctx.companyActivity(id).filter((i) => i.kind !== 'TASK' && dayOf(i.occurredAt).startsWith(year) && dayOf(i.occurredAt) <= ctx.asOf).length,
    kpis: kpiData(k),
    profile: { website: v.COMPANY_WEBSITE || null, emailDomains: v.COMPANY_EMAIL_DOMAINS || null, phone: v.COMPANY_PHONE || null, address: [v.COMPANY_ADDRESS, v.COMPANY_CITY, v.COMPANY_COUNTRY].filter(Boolean).join(', ') || null },
  };
}

export function companyCoverageData(ctx: Ctx, id: string) {
  const r = ctx.row(id);
  const m = coverMatrix(ctx, [r]);
  const people = r.people;
  const touches = ctx.companyActivity(id).filter((i) => i.kind !== 'TASK');
  return {
    cadence: r.cadence.tiered ? r.cadence.cadence : null, daysSince: r.cadence.daysSince, pastCadence: r.cadence.pastCadence, daysPast: r.cadence.daysPast,
    tier: r.tier ? ctx.listLabel('CRM_COVERAGE_TIER', r.tier) : null, owner: r.owner?.name ?? null, peopleTouched90: `${r.touched.touched} of ${r.touched.of}`,
    ourPeople: m.team.map((t) => ({ person: t.name, daysSince: m.rows[0]?.cells.get(t.key)?.days ?? null, touches90: m.rows[0]?.cells.get(t.key)?.touches90 ?? 0, owner: r.owner?.key === t.key || undefined })),
    theirPeople: people.map((p) => ({ name: ctx.nameOf(p.id), title: p.title, lastTouch: p.lastTouch })),
    keySeats: ctx.seats.map((s) => ({ seat: s.label, filledBy: seatHolders(people, s).map((p) => ctx.nameOf(p.id)) })),
    touchesByMonth: touchesByMonth(touches.map((i) => dayOf(i.occurredAt)), ctx.asOf),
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
        main: a.values.CRM_AFF_IS_PRIMARY === 'true', primaryContact: a.values.CRM_AFF_PRIMARY_CONTACT === 'true' || undefined,
        from: a.values.CRM_AFF_START || null, to: a.values.CRM_AFF_END || null, current: ctx.current(a),
        email: contact?.values.CONTACT_EMAIL || null, status: contact?.values.CONTACT_STATUS || 'ACTIVE',
        lastTouch: s?.last ? dayOf(s.last.at) : null, daysSince: s?.days ?? null,
      };
    }),
  };
}

export function companyDealsData(ctx: Ctx, id: string) {
  return {
    relationshipTypes: ctx.relationshipTypes(id),
    dashboards: companyDealDashboards(ctx, id).map((d) => dashboardData(ctx, d)),
    deals: ctx.dealsForCompany(id).map((r) => ({ deal: r.deal.name, stage: r.stageLabel, open: r.open, size: r.size, comms: r.comms.length, nextStep: r.nextStep })),
    raises: (ctx.book.raiseInvestors || []).filter((i) => i.companyId === id && i.raiseId).map((i) => {
      const line = ctx.raiseRow(i.raiseId as string).lines.find((l) => l.inv.id === i.id);
      return { raise: ctx.nameOf(i.raiseId), stage: ctx.listLabel('CRM_RAISE_STAGE', line?.stage), ask: line?.ask ?? 0, indicated: line?.amount ?? 0 };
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

export function dealData(ctx: Ctx, id: string) {
  const r = ctx.dealRow(id);
  const people = [...new Set(r.comms.flatMap((i) => i.parties.filter((p) => p.entityId && ctx.contact.has(p.entityId)).map((p) => p.entityId as string)))];
  return {
    deal: r.deal.name, counterparties: r.deal.companyIds.map((x) => ctx.nameOf(x)), stage: r.stageLabel, open: r.open, size: r.size, owner: r.owner,
    commsTagged: r.comms.length, lastComm: r.lastComm ? dayOf(r.lastComm) : null, nextStep: r.nextStep, nextStepDue: r.nextStepDue,
    peopleInvolved: people.map((p) => ctx.nameOf(p)),
    stages: (ctx.book.lists.DEAL_STAGE || []).map((s) => s.label),
  };
}

export function dealCommsData(ctx: Ctx, id: string) {
  const r = ctx.dealRow(id);
  const ids = new Set(r.deal.companyIds);
  const loose = ctx.within(r.deal.companyIds.flatMap((c) => ctx.companyActivity(c)), 90).filter((i) => i.kind !== 'TASK' && !ctx.tagsOf(i).length);
  return { ...activityData(ctx, r.comms, 30), untaggedWithCounterparties: [...new Map(loose.map((i) => [i.id, i])).values()].filter((i) => ctx.companiesOf(i).some((c) => ids.has(c))).slice(0, 20).map((i) => ({ when: dayOf(i.occurredAt), kind: KIND_LABEL[i.kind] ?? i.kind, subject: i.subject })) };
}

const CHOOSE = (what: string, where: string) => ({ note: `This tab is for one ${what}. ${where}` });

export function buildTabs(input: { book: CrmBook | null; scope: Scope; filters?: Filters }): Record<string, SurfaceTabPayload> {
  const out: Record<string, SurfaceTabPayload> = {};
  if (!input.book) {
    for (const key of ALL_TABS) out[key] = tab(key, null);
    out.activity = tab('activity', null);
    return out;
  }
  const ctx = new Ctx(input.book);
  const scope = input.scope;
  const filters = input.filters ?? NO_FILTERS;
  const label = ctx.filterLabel(filters);
  const firm = { asOf: ctx.asOf, inView: label ? `All relationships · ${label}` : 'All relationships' };
  const base = { asOf: ctx.asOf, inView: scope.kind === 'firm' ? firm.inView : ctx.scopeLabel(scope) };
  out.coverage = tab('coverage', { ...firm, ...coverageData(ctx, filters) });
  out.team = tab('team', { ...firm, ...teamData(ctx, filters) });
  out.contacts = tab('contacts', { ...firm, ...contactsData(ctx, filters) });
  out.activity = tab('activity', { ...base, ...activityData(ctx, ctx.activityFor(scope, filters)) });
  out.deals = tab('deals', { ...firm, ...dealsData(ctx, filters) });
  out.fundraising = tab('fundraising', { ...firm, ...fundraisingData(ctx) });
  out.inbox = tab('inbox', { ...firm, ...inboxData(ctx) });
  out.setup = tab('setup', { ...firm, ...setupData(ctx) });
  const company = scope.kind === 'company' ? scope.id : null;
  out.overview = tab('overview', company ? { ...base, ...companyData(ctx, company) } : { ...base, ...CHOOSE('company', 'Choose a company in the tree.') });
  out.companyCoverage = tab('companyCoverage', company ? { ...base, ...companyCoverageData(ctx, company) } : { ...base, ...CHOOSE('company', 'Choose a company in the tree.') });
  out.companyContacts = tab('companyContacts', company ? { ...base, ...peopleData(ctx, company) } : { ...base, ...CHOOSE('company', 'Choose a company in the tree.') });
  out.companyDeals = tab('companyDeals', company ? { ...base, ...companyDealsData(ctx, company) } : { ...base, ...CHOOSE('company', 'Choose a company in the tree.') });
  out.companyInbox = tab('companyInbox', company ? { ...base, ...inboxData(ctx, company) } : { ...base, ...CHOOSE('company', 'Choose a company in the tree.') });
  out.profile = tab('profile', scope.kind === 'contact' ? { ...base, ...profileData(ctx, scope.id) } : { ...base, ...CHOOSE('person', "Choose a person in the tree or from a company's Contacts tab.") });
  out.deal = tab('deal', scope.kind === 'deal' ? { ...base, ...dealData(ctx, scope.id) } : { ...base, ...CHOOSE('deal', 'Open a deal from the Deals tab.') });
  out.dealComms = tab('dealComms', scope.kind === 'deal' ? { ...base, ...dealCommsData(ctx, scope.id) } : { ...base, ...CHOOSE('deal', 'Open a deal from the Deals tab.') });
  out.raise = tab('raise', scope.kind === 'raise' ? { ...base, ...raiseData(ctx, scope.id) } : { ...base, ...CHOOSE('campaign', 'Open a campaign from the Fundraising closes tab.') });
  out.raiseInvestors = tab('raiseInvestors', scope.kind === 'raise' ? { ...base, ...raiseInvestorsData(ctx, scope.id) } : { ...base, ...CHOOSE('campaign', 'Open a campaign from the Fundraising closes tab.') });
  out.raiseComms = tab('raiseComms', scope.kind === 'raise' ? { ...base, ...activityData(ctx, ctx.raiseRow(scope.id).comms, 30) } : { ...base, ...CHOOSE('campaign', 'Open a campaign from the Fundraising closes tab.') });
  return out;
}

/** What global search finds, for the assistant: the same matching as the search box. */
export function searchData(ctx: Ctx, query: string) {
  const r = searchAll(ctx, query);
  return { companies: r.companies.map((x) => x.company.name), people: r.people.map((p) => `${p.contact.name}${p.companyId ? `, ${ctx.nameOf(p.companyId)}` : ''}`), staged: r.staged.map((s) => s.address) };
}

/**
 * One company or person as the Outlook pane shows it beside an email: the same story the
 * Overview, Contacts and Profile tabs publish, with the latest few interactions. Built from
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

/** Money as the CRM shows it ($55M), re-exported for the pane. */
export { fmtMoneyShort, statusOf };
