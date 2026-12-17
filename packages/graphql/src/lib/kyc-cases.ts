/**
 * KYC cases, AML alerts and administrator reports (docs/INVESTOR_KYC_AML.md 4.1, 4.3, 4.5, 4.6):
 * what the workflows' tool steps and agents call. Every write goes through one database
 * function (20270450140000_kyc_cases_and_hold.sql), which checks kyc.manage; these only shape
 * arguments and answers. Reads for agents never carry identity values (birth dates, identity
 * and tax numbers, addresses) or SAR fields.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, links, loadEntities } from './fund-surface';
import { loadInvestorKyc, type KycBook } from './kyc';
import { loadKycQueue } from './kyc-screening';
import { KYC_REVIEW_CODE } from './workflow-templates';

type Row = Record<string, unknown>;

export const CASE_TYPES = ['ONBOARDING', 'PERIODIC_REFRESH', 'TRIGGER_EVENT', 'NEW_SUBSCRIPTION'] as const;
export const CASE_OUTCOMES = ['APPROVED', 'APPROVED_WITH_CONDITIONS', 'REJECTED', 'WITHDRAWN'] as const;
export const REQUIREMENT_STATUSES = ['OUTSTANDING', 'RECEIVED', 'VERIFIED', 'WAIVED', 'REJECTED'] as const;
export const ALERT_DECISIONS = ['CLEARED', 'ESCALATED', 'REPORTED'] as const;

const day = (value: unknown): string | null => {
  const text = String(value ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
};
const text = (value: unknown): string | null => {
  const out = String(value ?? '').trim();
  return out ? out : null;
};
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], what: string): T => {
  const code = String(value ?? '').trim().toUpperCase() as T;
  if (!allowed.includes(code)) throw new Error(`${what} is one of ${allowed.join(', ')}.`);
  return code;
};

async function call(supabase: SupabaseClient, fn: string, args: Row): Promise<Row> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return (data || {}) as Row;
}

/** The client's published workflow of a template code, if it has one. */
export async function publishedWorkflow(supabase: SupabaseClient, clientId: string, code: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await supabase.rpc('workflow_list', {});
  if (error) throw new Error(error.message);
  const row = ((data as Row[] | null) || []).find((one) => one.workflow_code === code && one.client_id === clientId);
  if (!row || !row.published_version) return null;
  return { id: String(row.id), name: String(row.workflow_name || row.name || '') };
}

/* ------------------------------------------------------------------ writes */

export async function openCase(supabase: SupabaseClient, args: { investorId: unknown; caseType: string; trigger?: unknown; fundId?: unknown; commitmentId?: unknown; openedOn?: unknown; runId?: unknown }) {
  // A selection step hands a list: a case is on one investor.
  const ids = (Array.isArray(args.investorId) ? args.investorId : [args.investorId]).map((id) => String(id || '')).filter(Boolean);
  if (ids.length !== 1) throw new Error(`A KYC case is opened on one investor; ${ids.length} were given.`);
  const [investor] = await loadEntities(supabase, ids);
  if (!investor || investor.domain_code !== 'INVESTOR') throw new Error('A KYC case is opened on an investor.');
  return call(supabase, 'kyc_open_case', {
    p_investor: investor.id, p_type: oneOf(args.caseType, CASE_TYPES, 'caseType'), p_trigger: text(args.trigger)?.toUpperCase() || null,
    p_fund: text(args.fundId), p_commitment: text(args.commitmentId), p_opened_on: day(args.openedOn) || asOfDate(null), p_run_id: text(args.runId),
  });
}

export function addRequirements(supabase: SupabaseClient, caseId: string) {
  return call(supabase, 'kyc_add_requirements', { p_case: caseId, p_on: asOfDate(null) });
}

export function setRequirement(supabase: SupabaseClient, args: { requirementId: string; status: string; note?: unknown; verifiedBy?: unknown; expiresOn?: unknown }) {
  return call(supabase, 'kyc_set_requirement', {
    p_requirement: args.requirementId, p_status: oneOf(args.status, REQUIREMENT_STATUSES, 'status'), p_note: text(args.note),
    p_by: text(args.verifiedBy), p_expires_on: day(args.expiresOn), p_on: asOfDate(null),
  });
}

export function assessCase(supabase: SupabaseClient, caseId: string) {
  return call(supabase, 'kyc_assess_case', { p_case: caseId, p_on: asOfDate(null) });
}

export function decideCase(supabase: SupabaseClient, args: { caseId: string; outcome: string; rationale: string; rating?: unknown; overrideReason?: unknown; conditions?: unknown; decidedBy?: unknown }) {
  if (!text(args.rationale)) throw new Error('Give the rationale for the decision.');
  return call(supabase, 'kyc_decide_case', {
    p_case: args.caseId, p_outcome: oneOf(args.outcome, CASE_OUTCOMES, 'outcome'), p_rationale: text(args.rationale),
    p_rating: text(args.rating)?.toUpperCase() || null, p_override_reason: text(args.overrideReason), p_conditions: text(args.conditions),
    p_decided_by: text(args.decidedBy), p_decided_on: asOfDate(null),
  });
}

export function decideAmlAlert(supabase: SupabaseClient, args: { alertId: string; status: string; reason: string; sarFiledOn?: unknown; sarRef?: unknown }) {
  if (!text(args.reason)) throw new Error('Say why the alert is decided as it is.');
  return call(supabase, 'kyc_decide_aml_alert', {
    p_alert: args.alertId, p_status: oneOf(args.status, ALERT_DECISIONS, 'status'), p_reason: text(args.reason),
    p_sar_filed_on: day(args.sarFiledOn), p_sar_ref: text(args.sarRef), p_on: asOfDate(null),
  });
}

export interface AdminReportLine { investorId: string; fundId: string; status?: string | null; rating?: string | null; approvedOn?: string | null; nextReview?: string | null; reportRef?: string | null; reportedOn?: string | null; note?: string | null }

/** Each line of an administrator's report as an Administrator report case awaiting acceptance. A line that fails says why; the others are kept. */
export async function recordAdminReport(supabase: SupabaseClient, lines: AdminReportLine[]): Promise<{ caseIds: string[]; recorded: Row[]; refused: Array<{ line: number; reason: string }> }> {
  const recorded: Row[] = [];
  const refused: Array<{ line: number; reason: string }> = [];
  for (const [index, line] of lines.entries()) {
    try {
      recorded.push(await call(supabase, 'kyc_record_admin_case', { p_line: { ...line, approvedOn: day(line.approvedOn), nextReview: day(line.nextReview), reportedOn: day(line.reportedOn) } }));
    } catch (error) {
      refused.push({ line: index + 1, reason: error instanceof Error ? error.message : 'Not recorded' });
    }
  }
  return { caseIds: recorded.map((row) => String(row.caseId)), recorded, refused };
}

/* ------------------------------------------------------------ agent reads */

/** A party without its identity values: what an agent may see. */
function partyBrief(book: KycBook) {
  return book.parties.map((party) => ({
    partyId: party.id, name: party.name, kind: party.kind.label, naturalPerson: party.naturalPerson,
    country: party.country.label, nationalities: party.nationalities.map((one) => one.label), pep: party.pep.label, pepPosition: party.pepPosition,
    identityVerified: party.verified.label, idType: party.idType.label, idExpiresOn: party.idExpiresOn,
    effectivePct: party.effectivePct, beneficialOwner: party.beneficialOwner, beneficialBecause: party.beneficialBecause,
    roles: party.roles.filter((role) => !role.end).map((role) => ({ role: role.type.label, ownershipPct: role.ownershipPct, through: role.throughName })),
    latestScreening: party.latestScreening ? { on: party.latestScreening.runAt, outcome: party.latestScreening.outcome.label, provider: party.latestScreening.provider.label } : null,
    openMatches: party.openHits,
  }));
}

/** The investor a KYC record (case, alert) belongs to, by its link to the investor. */
async function investorOf(supabase: SupabaseClient, id: string, code: string, asOf: string, knowledge: string): Promise<string | null> {
  const rels = await links(supabase, code, 'parent_entity_id', [id], asOf, knowledge);
  return rels[0]?.child_entity_id || null;
}

/**
 * One case as its reviewer sees it: the investor's standing and risk now, the case with each
 * requirement and its status, the documents filed against it, the parties without identity
 * values, and what still blocks approval.
 */
export async function caseReviewPlan(supabase: SupabaseClient, args: { caseId: string; asOf?: unknown; knowledge?: unknown }) {
  const asOf = asOfDate(args.asOf);
  const knowledge = knowledgeInstant(args.knowledge);
  const investorId = await investorOf(supabase, args.caseId, 'KYCCASE_INVESTOR', asOf, knowledge);
  if (!investorId) throw new Error('The case was not found, or it is not yours to read.');
  const book = await loadInvestorKyc(supabase, investorId, asOf, knowledge);
  const record = book.cases.find((one) => one.id === args.caseId);
  if (!record) throw new Error('The case was not found on the investor.');
  const documentLists = await Promise.all([investorId, args.caseId].map((id) => supabase.rpc('documents_list', { p_type_id: null, p_entity_id: id, p_limit: 60 })));
  const seen = new Set<string>();
  const documentRows = documentLists.flatMap((list) => (list.error ? [] : ((list.data as Row[] | null) || []))).filter((doc) => !seen.has(String(doc.id)) && seen.add(String(doc.id)));
  return {
    asOf,
    investor: { id: investorId, name: book.investorName, standing: book.standing?.standing.label || null, rating: book.profile.rating.label, nextReview: book.profile.nextReview },
    risk: book.risk ? { score: book.risk.score, rating: book.risk.ratingLabel || book.risk.rating, prohibitedBy: book.risk.prohibitedBy, factors: book.risk.factors.map((f) => ({ factor: f.label, value: f.value, points: f.points, prohibits: f.prohibits })) } : null,
    case: {
      caseId: record.id, name: record.name, type: record.type.label, trigger: record.trigger.label, status: record.status.label, level: record.level.label,
      openedOn: record.openedOn, dueOn: record.dueOn, overdue: record.overdue, fund: record.fundName,
      proposedRating: record.proposedRating.code, score: record.score, approvalsNeeded: record.approvalsNeeded,
      requirements: record.requirements.map((one) => ({
        requirementId: one.id, requirement: one.type.label, for: one.partyName || 'the investor', status: one.status.code, rule: one.rule,
        receivedOn: one.receivedOn, verifiedOn: one.verifiedOn, expiresOn: one.expiresOn,
      })),
      coverage: record.coverage,
    },
    documents: documentRows.slice(0, 60).map((doc) => ({ documentId: doc.id, title: doc.title, type: doc.type_name || doc.type_code, date: doc.document_date })),
    parties: partyBrief(book),
    ownership: { identifiedPct: book.ownership.identifiedPct, gaps: book.ownership.gaps, beneficialOwners: book.ownership.beneficialOwners, beneficialOwnersVerified: book.ownership.beneficialOwnersVerified },
    openMatches: book.screenings.flatMap((screening) => screening.hits.filter((hit) => ['OPEN', 'ESCALATED'].includes(hit.disposition.code || '')).map((hit) => ({ subject: screening.subjectName, list: hit.listType.label, source: hit.listSource, disposition: hit.disposition.label }))),
    blocking: {
      requirements: record.requirements.filter((one) => !['VERIFIED', 'WAIVED'].includes(one.status.code || '')).length,
      openSanctionsMatches: book.screenings.reduce((n, s) => n + s.hits.filter((hit) => hit.listType.code === 'SANCTIONS' && ['OPEN', 'ESCALATED'].includes(hit.disposition.code || '')).length, 0),
    },
  };
}

/** Whether the investor and every party have been screened and no match waits: the case's screening step. */
export async function caseScreeningStatus(supabase: SupabaseClient, args: { caseId: string }) {
  const plan = await caseReviewPlan(supabase, { caseId: args.caseId });
  const book = await loadInvestorKyc(supabase, plan.investor.id, null, null);
  const investorScreened = book.screenings.some((screening) => screening.subjectId === plan.investor.id);
  const unscreened = book.parties.filter((party) => !party.latestScreening).map((party) => party.name);
  if (!investorScreened) unscreened.unshift(book.investorName);
  return {
    caseId: args.caseId,
    unscreened,
    openMatches: plan.openMatches.length,
    ready: unscreened.length === 0 && plan.openMatches.length === 0,
    note: unscreened.length
      ? 'Send these names to the screening provider. Results come back by its feed and record themselves; matches go to the Screening alert review.'
      : plan.openMatches.length ? 'Matches wait on the Screening alert review.' : 'Everyone is screened and no match is open.',
  };
}

/** AML alerts with their investor, what was seen, and the investor's parties and standing: for the AML reviewer. */
export async function amlAlertPlan(supabase: SupabaseClient, args: { alertIds: string[]; asOf?: unknown; knowledge?: unknown }) {
  const asOf = asOfDate(args.asOf);
  const knowledge = knowledgeInstant(args.knowledge);
  const out: Row[] = [];
  const books = new Map<string, KycBook>();
  for (const alertId of args.alertIds) {
    const investorId = await investorOf(supabase, alertId, 'AMLALERT_INVESTOR', asOf, knowledge);
    if (!investorId) continue;
    if (!books.has(investorId)) books.set(investorId, await loadInvestorKyc(supabase, investorId, asOf, knowledge));
    const book = books.get(investorId)!;
    const alert = book.alerts.find((one) => one.id === alertId);
    if (!alert) continue;
    const [activity, bank] = await Promise.all([
      links(supabase, 'AMLALERT_ACTIVITY', 'parent_entity_id', [alertId], asOf, knowledge),
      links(supabase, 'AMLALERT_BANK_TXN', 'parent_entity_id', [alertId], asOf, knowledge),
    ]);
    const named = await loadEntities(supabase, [...activity, ...bank].map((rel) => rel.child_entity_id));
    out.push({
      alertId, alert: alert.name, type: alert.type.label, raisedOn: alert.raisedOn, amount: alert.amount, seen: alert.detail, status: alert.status.code, open: alert.open,
      flagged: named.map((row) => ({ id: row.id, name: row.entity_name, type: row.domain_code })),
      investor: { id: investorId, name: book.investorName, standing: book.standing?.standing.label || null, rating: book.profile.rating.label },
      parties: partyBrief(book),
      earlierAlerts: book.alerts.filter((one) => one.id !== alertId).map((one) => ({ type: one.type.label, raisedOn: one.raisedOn, status: one.status.label, reason: one.reason })),
    });
  }
  return { asOf, alerts: out };
}

/**
 * The daily refresh (4.3): every investor whose review is past or within the policy's notice,
 * with no case open, gets a Periodic refresh case and a run of the client's Investor KYC review
 * that asks only for what is expired or new.
 */
export async function openRefreshCases(supabase: SupabaseClient, args: { limit?: unknown } = {}) {
  const queue = await loadKycQueue(supabase, null, null);
  const limit = Math.max(1, Math.min(200, Number(args.limit) || 50));
  const due = queue.items.filter((item) => item.kind === 'REFRESH').slice(0, limit);
  const opened: Row[] = [];
  const notes: string[] = [];
  const workflows = new Map<string, { id: string; name: string } | null>();
  for (const item of due) {
    const out = await openCase(supabase, { investorId: item.investorId, caseType: 'PERIODIC_REFRESH' });
    const [investor] = await loadEntities(supabase, [item.investorId]);
    const clientId = investor?.client_id || null;
    if (clientId && !workflows.has(clientId)) workflows.set(clientId, await publishedWorkflow(supabase, clientId, KYC_REVIEW_CODE));
    const workflow = clientId ? workflows.get(clientId) : null;
    let runId: string | null = null;
    if (workflow) {
      const started = await supabase.rpc('workflow_run_start', { p_workflow_id: workflow.id, p_client_id: clientId, p_input: { filters: { entityIds: [item.investorId] }, caseType: 'PERIODIC_REFRESH' }, p_version: null });
      if (started.error) notes.push(`${item.investor}: the case is open; its review did not start: ${started.error.message}`);
      else runId = String(started.data);
    } else {
      notes.push(`${item.investor}: the case is open; the client has no Investor KYC review to carry it yet.`);
    }
    opened.push({ investor: item.investor, investorId: item.investorId, caseId: out.caseId, already: out.already, runId });
  }
  return { opened, due: due.length, notes };
}
