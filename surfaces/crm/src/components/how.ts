/**
 * How each figure the CRM works out is worked out, for right-click (host.inspectDerived): the
 * rule in a sentence or two, and the interactions or values behind it, each bound row opening
 * its own sources.
 */
import type { CrmInteraction } from '../lib/data';
import { dayOf, fmtDay, fmtDays, KIND_LABEL, STATUS_LABEL } from '../lib/format';
import { DUE_SOON_DAYS } from '../lib/metrics';
import { cadenceText, Ctx, type CompanyRow, type StaleView } from '../lib/view';
import { bind, type Derivation } from './common';

const rowOf = (ctx: Ctx, i: CrmInteraction) => ({
  label: i.subject || KIND_LABEL[i.kind] || i.kind,
  sub: `${fmtDay(dayOf(i.occurredAt))} · ${KIND_LABEL[i.kind] ?? i.kind}${ctx.withWhom(i).length ? ` · ${ctx.withWhom(i).slice(0, 3).join(', ')}` : ''}`,
  value: i.direction ? i.direction.toLowerCase() : i.source.toLowerCase(),
});

/** The values a company's cadence comes from, as bound rows. */
function cadenceRows(ctx: Ctx, companyId: string) {
  const c = ctx.company.get(companyId);
  const v = c?.values || {};
  const name = c?.name;
  return [
    { label: 'Coverage Tier', value: v.COMPANY_COVERAGE_TIER ? ctx.listLabel('CRM_COVERAGE_TIER', v.COMPANY_COVERAGE_TIER) : 'none', bind: bind(companyId, 'COMPANY', 'COMPANY_COVERAGE_TIER', 'Coverage Tier', name) },
    ...(v.COMPANY_CONTACT_CADENCE_DAYS ? [{ label: 'Contact Every (days)', value: `${v.COMPANY_CONTACT_CADENCE_DAYS} days`, bind: bind(companyId, 'COMPANY', 'COMPANY_CONTACT_CADENCE_DAYS', 'Contact Every (days)', name) }] : []),
  ];
}

/** Last touch, days since and past cadence of one company. */
export function cadenceHow(ctx: Ctx, r: CompanyRow): Derivation {
  const c = r.cadence;
  const touch = r.last ? ctx.book.interactions.find((i) => i.id === r.last?.interactionId) : null;
  const state = r.unscored ? 'Not scored: do not contact or archived'
    : r.reference ? 'Not scored: reference data (no coverage lens)'
      : !c.tiered ? 'Not scored: awaiting a tier'
        : c.neverContacted ? 'Never contacted'
          : c.pastCadence ? `${c.daysPast} days past cadence` : c.dueSoon ? `Due in ${c.cadence - (c.daysSince ?? 0)} days` : 'On cadence';
  return {
    title: `${r.company.name}: cadence`,
    value: state,
    formula: `Days since the last touch (${r.last ? fmtDay(dayOf(r.last.at)) : 'none'}) to the As Of date (${fmtDay(ctx.asOf)}): ${c.daysSince == null ? 'none' : fmtDays(c.daysSince)}. ${c.tiered ? `Cadence ${c.cadence} days; past cadence when longer, due soon within ${DUE_SOON_DAYS} days of it.` : 'No tier, so it is never past cadence.'} A touch is an email, meeting, call or note with the company or anyone who is or was at it.`,
    rows: [
      ...(r.last ? [{ label: 'Last touch', sub: `${KIND_LABEL[r.last.kind] ?? r.last.kind} with ${ctx.nameOf(r.last.viaId) || 'them'}${touch ? ` · ${touch.subject}` : ''}`, value: fmtDay(dayOf(r.last.at)) }] : []),
      ...cadenceRows(ctx, r.company.id),
      { label: 'Lenses', value: r.lenses.map((l) => ctx.listLabel('CRM_LENS', l)).join(', ') || 'none (reference data)' },
    ],
  };
}

/** Staleness of a person or company as the older readers name it. */
export function staleHow(ctx: Ctx, s: StaleView, companyId: string | null, whose: string): Derivation {
  const touch = s.last ? ctx.book.interactions.find((i) => i.id === s.last?.interactionId) : null;
  return {
    title: `${whose}: last touch`,
    value: s.status === 'NEVER' ? STATUS_LABEL.NEVER : `${STATUS_LABEL[s.status]}, ${fmtDays(s.days)} since the last touch`,
    formula: `Days since the last touch to the As Of date (${fmtDay(ctx.asOf)}), against the cadence: ${cadenceText(s.cadence, ctx)}.`,
    rows: [
      ...(s.last ? [{ label: 'Last touch', sub: `${KIND_LABEL[s.last.kind] ?? s.last.kind} with ${ctx.nameOf(s.last.viaId) || 'them'}${touch ? ` · ${touch.subject}` : ''}`, value: fmtDay(dayOf(s.last.at)) }] : []),
      ...(companyId ? cadenceRows(ctx, companyId) : []),
    ],
  };
}

export function listHow(ctx: Ctx, title: string, value: string, formula: string, list: CrmInteraction[]): Derivation {
  return { title, value, formula, rows: list.slice(0, 40).map((i) => rowOf(ctx, i)), more: Math.max(0, list.length - 40) };
}

export function companiesHow(ctx: Ctx, title: string, formula: string, rows: CompanyRow[], value?: (r: CompanyRow) => string): Derivation {
  return {
    title, value: rows.length.toLocaleString('en-US'), formula,
    rows: rows.slice(0, 60).map((r) => ({ label: r.company.name, sub: r.lenses.map((l) => ctx.listLabel('CRM_LENS', l)).join(', ') || 'reference data', value: value ? value(r) : r.cadence.daysSince == null ? 'never' : `${r.cadence.daysSince} days` })),
    more: Math.max(0, rows.length - 60),
  };
}

export function peopleHow(ctx: Ctx, r: CompanyRow): Derivation {
  const recent = ctx.within(ctx.companyActivity(r.company.id), 90);
  return {
    title: `${r.company.name}: people touched in 90 days`, value: `${r.touched.touched} of ${r.touched.of}`,
    formula: 'Of the people now at the company who can be contacted (not left, not do not contact), those whose last touch is in the 90 days to the As Of date.',
    rows: r.people.filter((p) => p.active).map((p) => {
      const on = recent.filter((i) => i.parties.some((x) => x.entityId === p.id));
      return { label: ctx.nameOf(p.id), sub: p.title || undefined, value: on.length ? `${on.length} touches` : p.lastTouch ? `last ${fmtDay(p.lastTouch)}` : 'never', bind: bind(p.id, 'CONTACT', 'CONTACT_STATUS', 'Status', ctx.nameOf(p.id)) };
    }),
  };
}

export function interactionHow(ctx: Ctx, i: CrmInteraction): Derivation {
  return {
    title: i.subject || KIND_LABEL[i.kind] || 'Interaction',
    value: fmtDay(dayOf(i.occurredAt)),
    formula: `${KIND_LABEL[i.kind] ?? i.kind} recorded in the CRM${i.source === 'OUTLOOK' ? ', published from Outlook' : ''} on ${fmtDay(dayOf(i.createdAt))}. It counts for every person and company on it.${i.private ? ' Private: only the person who saved it sees it.' : ''}`,
    rows: i.parties.map((p) => ({
      label: ctx.partyName(p),
      sub: `${p.role.toLowerCase()}${p.internal ? ' · our side' : ''}${p.address && p.entityId ? ` · ${p.address}` : ''}`,
      value: p.entityId ? (ctx.company.has(p.entityId) ? 'company' : ctx.contact.has(p.entityId) ? 'contact' : ctx.deal.has(p.entityId) ? 'deal' : ctx.raise.has(p.entityId) ? 'raise' : 'record') : 'not a contact',
    })),
  };
}
