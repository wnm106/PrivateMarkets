/**
 * How each figure the CRM works out is worked out, for right-click (host.inspectDerived): the
 * rule in a sentence or two, and the interactions or values behind it, each bound row opening
 * its own sources.
 */
import type { CrmInteraction } from '../lib/data';
import { dayOf, fmtDay, fmtDays, KIND_LABEL, STATUS_LABEL } from '../lib/format';
import { cadenceText, Ctx, DEFAULT_CADENCE, DUE_SHARE, type StaleView } from '../lib/view';
import { bind, type Derivation } from './common';

const rowOf = (ctx: Ctx, i: CrmInteraction) => ({
  label: i.subject || KIND_LABEL[i.kind] || i.kind,
  sub: `${fmtDay(dayOf(i.occurredAt))} · ${KIND_LABEL[i.kind] ?? i.kind}${ctx.withWhom(i).length ? ` · ${ctx.withWhom(i).slice(0, 3).join(', ')}` : ''}`,
  value: i.direction ? i.direction.toLowerCase() : i.source.toLowerCase(),
});

/** Where a company's cadence comes from, as a bound row when a value sets it. */
function cadenceRow(ctx: Ctx, companyId: string | null, s: StaleView) {
  const c = s.cadence;
  if (c.from === 'COMPANY' && companyId) return { label: 'Contact Every (days)', value: `${c.days} days`, bind: bind(companyId, 'COMPANY', 'COMPANY_CONTACT_CADENCE_DAYS', 'Contact Every (days)', ctx.nameOf(companyId)) };
  if (c.from === 'TIER' && companyId) return { label: `Coverage Tier: ${ctx.listLabel('CRM_COVERAGE_TIER', c.tier)}`, sub: 'the tier\'s cadence', value: `${c.days} days`, bind: bind(companyId, 'COMPANY', 'COMPANY_COVERAGE_TIER', 'Coverage Tier', ctx.nameOf(companyId)) };
  return { label: 'No tier or Contact Every set', sub: 'the default cadence', value: `${DEFAULT_CADENCE} days` };
}

export function staleHow(ctx: Ctx, s: StaleView, companyId: string | null, whose: string): Derivation {
  const touch = s.last ? ctx.book.interactions.find((i) => i.id === s.last?.interactionId) : null;
  return {
    title: `Staleness of ${whose}`,
    value: s.status === 'NEVER' ? STATUS_LABEL.NEVER : `${STATUS_LABEL[s.status]}, ${fmtDays(s.days)} since the last touch`,
    formula: `Days since the last touch (${s.last ? fmtDay(dayOf(s.last.at)) : 'none'}) to the As Of date (${fmtDay(ctx.asOf)}), against the cadence: ${cadenceText(s.cadence, ctx)}. Current below ${Math.round(s.cadence.days * DUE_SHARE)} days, due soon from ${Math.round(s.cadence.days * DUE_SHARE)} to ${s.cadence.days}, stale past ${s.cadence.days}. A touch is an email, meeting, call or note with the company or anyone who is or was at it.`,
    rows: [
      ...(s.last ? [{ label: 'Last touch', sub: `${KIND_LABEL[s.last.kind] ?? s.last.kind} with ${ctx.nameOf(s.last.viaId) || 'them'}${touch ? ` · ${touch.subject}` : ''}`, value: fmtDay(dayOf(s.last.at)) }] : []),
      cadenceRow(ctx, companyId, s),
    ],
  };
}

export function listHow(ctx: Ctx, title: string, value: string, formula: string, list: CrmInteraction[]): Derivation {
  return { title, value, formula, rows: list.slice(0, 40).map((i) => rowOf(ctx, i)), more: Math.max(0, list.length - 40) };
}

export function interactionHow(ctx: Ctx, i: CrmInteraction): Derivation {
  return {
    title: i.subject || KIND_LABEL[i.kind] || 'Interaction',
    value: fmtDay(dayOf(i.occurredAt)),
    formula: `${KIND_LABEL[i.kind] ?? i.kind} recorded in the CRM${i.source === 'OUTLOOK' ? ', published from Outlook' : ''} on ${fmtDay(dayOf(i.createdAt))}. It counts for every person and company on it.${i.private ? ' Private: only the person who saved it sees it.' : ''}`,
    rows: i.parties.map((p) => ({
      label: ctx.partyName(p),
      sub: `${p.role.toLowerCase()}${p.internal ? ' · our side' : ''}${p.address && p.entityId ? ` · ${p.address}` : ''}`,
      value: p.entityId ? (ctx.company.has(p.entityId) ? 'company' : ctx.contact.has(p.entityId) ? 'contact' : 'record') : 'not a contact',
    })),
  };
}
