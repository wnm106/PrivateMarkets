/**
 * Agent notices on file (docs/AGENT_NOTICES.md): receiving one (read, matched, checked for repeats and
 * revisions, kept), the queue, one notice opened with its facility, checks and proposed workflow, and
 * the steps a person takes on it. Everything runs as the caller, so row security and accounting.manage
 * hold; the database functions are in supabase/migrations/20270390100000_agent_notices.sql.
 *
 * A notice is read and checked as of its own day (the effective date) and as known on the Knowledge
 * date: the holdings it is allocated to, the global outstanding on file and the contracts are those the
 * books had then.
 */
import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { links, loadEntityStates, numeric, read, text, valuesFor } from '../fund-surface';
import { loadAccountingBooks, loadAccountingFacilities } from './read';
import { attributeTypes, loadContractsOnFile, loadHoldings, loadWorkflowBatches, planWorkflow, saveWorkflowDraft, type WorkflowBatch } from './workflow-store';
import { numberField, readNotice, textField, type NoticeKind } from './notice-reader';
import { matchFacility, type FacilityCandidate, type LearnedMatch, type NoticeMatch } from './notice-match';
import { allocationOf, checkNotice, noticeAmount, noticeDay, noticeKey, proposeFromNotice, type NoticeFacility } from './notice-plan';
import { effectiveNotice, noticeDeskTabs, type NoticeBatch, type NoticeCorrections, type NoticeDeskView, type NoticeRow, type NoticeView } from './notice-desk';
import type { NoticeText } from './notice-text';
import type { WorkflowInput, WorkflowPlan } from './workflows';

const LATEST = '9999-12-30T00:00:00.000Z';
const ISSUER_LINKS = [{ code: 'SECURITY_ISSUER', column: 'parent_entity_id' as const, other: 'child_entity_id' as const }, { code: 'ISSUER_SECURITY', column: 'child_entity_id' as const, other: 'parent_entity_id' as const }];
const today = () => new Date().toISOString().slice(0, 10);
const fail = (error: { message: string; code?: string }) => Object.assign(new Error(error.message), { code: error.code });

async function rpc<T>(supabase: SupabaseClient, name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw fail(error);
  return data as T;
}

// ---------------------------------------------------------------------------------------------------
// The facilities a notice can be about

/** Every facility our books hold, with its issuer and identifiers, as of a day and as known then. */
export async function loadFacilityCandidates(supabase: SupabaseClient, asOf: string, knowledge: string | null): Promise<FacilityCandidate[]> {
  const known = knowledge || LATEST;
  const facilities = await loadAccountingFacilities(supabase, asOf, knowledge);
  if (!facilities.length) return [];
  const ids = facilities.map((row) => row.securityId);
  const [defs, ...linkRows] = await Promise.all([
    attributeTypes(supabase, ['CUSIP', 'ISIN', 'LOANX_ID']),
    ...ISSUER_LINKS.map((link) => links(supabase, link.code, link.column, ids, asOf, known)),
  ]);
  const values = await valuesFor(supabase, ids, defs, asOf, known, { concurrency: 4 });
  const issuerOf = new Map<string, string>();
  ISSUER_LINKS.forEach((link, index) => {
    for (const row of linkRows[index]) if (!issuerOf.has(row[link.column])) issuerOf.set(row[link.column], row[link.other]);
  });
  const issuers = new Map((await loadEntityStates(supabase, [...new Set(issuerOf.values())])).map((row) => [row.id, row.entity_name || row.entity_code]));
  const id = (securityId: string, code: string) => text(read(values, securityId, defs.get(code))) || null;
  return facilities.map((facility) => ({
    securityId: facility.securityId, code: facility.code, name: facility.name,
    issuerName: issuers.get(issuerOf.get(facility.securityId) || '') || null,
    cusip: id(facility.securityId, 'CUSIP'), isin: id(facility.securityId, 'ISIN'), loanxId: id(facility.securityId, 'LOANX_ID'),
    books: new Set(facility.holders.map((holder) => holder.bookId)).size,
  }));
}

/** Matches a person confirmed on earlier notices, to match the same words again. */
function learnedFrom(rows: readonly NoticeRow[]): LearnedMatch[] {
  return rows.filter((row) => row.securityId && row.match?.method === 'PERSON' && row.status !== 'REJECTED').map((row) => {
    const { reading } = effectiveNotice(row);
    return { agent: textField(reading, 'agent'), borrower: textField(reading, 'borrower'), facility: textField(reading, 'facility'), securityId: row.securityId!, noticeId: row.id };
  });
}

/** A facility's global figures on a day, as known then. */
async function globalOnFile(supabase: SupabaseClient, securityId: string, date: string, knowledge: string | null) {
  const defs = await attributeTypes(supabase, ['CURRENT_OUTSTANDING_AMOUNT', 'GLOBAL_COMMITMENT_AMOUNT']);
  const values = await valuesFor(supabase, [securityId], defs, date, knowledge || LATEST);
  return { outstanding: numeric(read(values, securityId, defs.get('CURRENT_OUTSTANDING_AMOUNT'))), commitment: numeric(read(values, securityId, defs.get('GLOBAL_COMMITMENT_AMOUNT'))) };
}

/** What a notice is checked against: the facility on its day, as known then. */
export async function loadNoticeFacility(supabase: SupabaseClient, securityId: string, date: string, knowledge: string | null): Promise<NoticeFacility | null> {
  const [[state], holdings, contracts, global, books, candidates] = await Promise.all([
    loadEntityStates(supabase, [securityId]),
    loadHoldings(supabase, { securityIds: [securityId] }, date),
    loadContractsOnFile(supabase, date, [securityId]),
    globalOnFile(supabase, securityId, date, knowledge),
    loadAccountingBooks(supabase),
    loadFacilityCandidates(supabase, date, knowledge),
  ]);
  if (!state) return null;
  const held = new Set(holdings.map((row) => row.bookId));
  const locks = books.filter((book) => held.has(book.bookId) && book.lockedThrough).map((book) => book.lockedThrough!).sort();
  return {
    securityId, name: state.entity_name || state.entity_code, code: state.entity_code,
    issuerName: candidates.find((row) => row.securityId === securityId)?.issuerName || null,
    outstandingOnFile: global.outstanding, commitmentOnFile: global.commitment,
    holdings: holdings.map((row) => ({ bookId: row.bookId, bookName: row.bookName, positionId: row.positionId, positionName: row.positionName, face: row.face, currency: row.currency })),
    contracts, lockedThrough: locks.pop() || null,
  };
}

// ---------------------------------------------------------------------------------------------------
// The queue

export async function loadNoticeRows(supabase: SupabaseClient, knowledge: string | null): Promise<NoticeRow[]> {
  return (await rpc<NoticeRow[] | null>(supabase, 'accounting_agent_notices', { p_known: knowledge || null })) || [];
}

const batchOf = (batch: WorkflowBatch): NoticeBatch => ({ id: batch.id, kind: batch.kind, title: batch.title, status: batch.status, effectiveDate: batch.effectiveDate, approvedByName: batch.approvedByName || null, createdByName: batch.createdByName || null });

export async function loadNoticeDesk(supabase: SupabaseClient, dates: { asOfDate?: string | null; knowledgeDate?: string | null }): Promise<NoticeDeskView> {
  const date = (dates.asOfDate || today()).slice(0, 10);
  const knowledge = dates.knowledgeDate || null;
  const [notices, batches, facilities, documentType, books] = await Promise.all([
    loadNoticeRows(supabase, knowledge),
    loadWorkflowBatches(supabase, null, 500).catch(() => [] as WorkflowBatch[]),
    loadAccountingFacilities(supabase, date, knowledge).catch(() => []),
    noticeDocumentType(supabase).catch(() => null),
    loadAccountingBooks(supabase).catch(() => []),
  ]);
  const wanted = new Set(notices.flatMap((row) => row.batchIds));
  const names: Record<string, string> = Object.fromEntries(facilities.map((row) => [row.securityId, row.name]));
  const missing = [...new Set(notices.map((row) => row.securityId).filter((id): id is string => Boolean(id) && !names[id!]))];
  for (const row of await loadEntityStates(supabase, missing).catch(() => [])) names[row.id] = row.entity_name || row.entity_code;
  return {
    date, knowledge, notices,
    batches: Object.fromEntries(batches.filter((batch) => wanted.has(batch.id)).map((batch) => [batch.id, batchOf(batch)])),
    facilities: names,
    canReceive: notices.some((row) => row.canManage) || books.some((book) => book.canManage),
    documentType: Boolean(documentType),
  };
}

// ---------------------------------------------------------------------------------------------------
// Receiving

/** The AGENT_NOTICE document type's id, when it is set up (supabase/seed/agent_notice_document_type.sql). */
export async function noticeDocumentType(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase.rpc('document_types_list');
  if (error) return null;
  const rows = (Array.isArray(data) ? data : (data as { types?: unknown[] } | null)?.types || []) as Array<{ id: string; typeCode?: string; type_code?: string; clientId?: string | null; client_id?: string | null }>;
  return rows.find((row) => (row.typeCode || row.type_code) === 'AGENT_NOTICE')?.id || null;
}

export interface ReceiveInput {
  /** The client the notice is received into: the caller's write client. */
  clientId: string;
  fileName: string;
  mediaType: string | null;
  bytes: Uint8Array;
  source: 'UPLOAD' | 'PASTE' | 'EMAIL';
  read: NoticeText;
  /** The file kept as a document, when it could be. */
  documentId?: string | null;
  storagePath?: string | null;
}

export const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * Receive a notice: read it, match its facility among those we hold (as of today, as known now: a notice
 * arrives now), tell a repeat or a revision from the notices already received, and keep it. The same
 * file again comes back as the notice it already is, with duplicate true.
 */
export async function receiveNotice(supabase: SupabaseClient, input: ReceiveInput): Promise<NoticeRow> {
  const clientId = input.clientId;
  const reading = readNotice(input.read.text, { subject: input.read.subject, from: input.read.from });
  const kind: NoticeKind = reading.kind;
  const day = today();
  const [candidates, existing] = await Promise.all([loadFacilityCandidates(supabase, day, null), loadNoticeRows(supabase, null)]);
  const match = matchFacility({
    agent: textField(reading, 'agent'), borrower: textField(reading, 'borrower'), facility: textField(reading, 'facility'),
    cusip: textField(reading, 'cusip'), isin: textField(reading, 'isin'), loanxId: textField(reading, 'loanxId'),
  }, candidates, learnedFrom(existing.filter((row) => row.clientId === clientId)));
  const key = noticeKey(kind, match.securityId, reading);
  const sameClient = existing.filter((row) => row.clientId === clientId && row.status !== 'REJECTED' && row.status !== 'SUPERSEDED');
  // A revision replaces the earlier notice it names, else the latest of the same kind on the same facility and day.
  let supersedes: string | null = null;
  if (reading.revises.yes) {
    const reference = reading.revises.reference;
    const named = reference ? sameClient.find((row) => row.agentReference === reference) : null;
    const sameEvent = sameClient.find((row) => row.securityId === match.securityId && effectiveNotice(row).kind === kind && noticeDay(effectiveNotice(row).kind, effectiveNotice(row).reading) === noticeDay(kind, reading));
    supersedes = (named || sameEvent)?.id || null;
  }
  const repeatOf = !supersedes && key ? sameClient.find((row) => row.noticeKey === key && row.status !== 'REPEAT')?.id || null : null;
  const notice = await rpc<NoticeRow>(supabase, 'accounting_agent_notice_receive', {
    p_client_id: clientId,
    p_notice: {
      sha256: sha256Of(input.bytes), fileName: input.fileName, mediaType: input.mediaType, sizeBytes: input.bytes.length, source: input.source,
      documentId: input.documentId || null, storagePath: input.storagePath || null,
      body: input.read.text, subject: input.read.subject, sender: input.read.from,
      kind, reading, securityId: match.securityId, match, effectiveDate: noticeDay(kind, reading), agentReference: textField(reading, 'agentReference'),
      noticeKey: key, repeatOf, supersedes,
    },
  });
  if (notice.documentId && match.securityId && !notice.duplicate) await linkNoticeDocument(supabase, notice.documentId, match.securityId).catch(() => undefined);
  return notice;
}

/** Link the notice's document to its facility and the facility's borrower, keeping the links it has. */
async function linkNoticeDocument(supabase: SupabaseClient, documentId: string, securityId: string): Promise<void> {
  const issuers = (await Promise.all(ISSUER_LINKS.map((link) => links(supabase, link.code, link.column, [securityId], today(), LATEST)))).flatMap((rows, index) => rows.map((row) => row[ISSUER_LINKS[index].other]));
  const { data } = await supabase.rpc('document_get', { p_id: documentId });
  const had = ((data as { entities?: Array<{ entityId?: string; entity_id?: string; role?: string }> } | null)?.entities || [])
    .map((row) => ({ entityId: row.entityId || row.entity_id, role: row.role || 'SUBJECT' }))
    .filter((row) => row.entityId);
  const wanted = [{ entityId: securityId, role: 'FACILITY' }, ...[...new Set(issuers)].map((id) => ({ entityId: id, role: 'BORROWER' }))];
  const all = [...had, ...wanted.filter((row) => !had.some((kept) => kept.entityId === row.entityId))];
  await supabase.rpc('document_update', { p_id: documentId, p_title: null, p_type_id: null, p_document_date: null, p_clear_date: false, p_tags: null, p_entity_links: all });
}

// ---------------------------------------------------------------------------------------------------
// One notice

export async function loadNoticeView(supabase: SupabaseClient, id: string, dates: { asOfDate?: string | null; knowledgeDate?: string | null }): Promise<NoticeView | null> {
  const asOf = (dates.asOfDate || today()).slice(0, 10);
  const knowledge = dates.knowledgeDate || null;
  const notice = await rpc<NoticeRow | null>(supabase, 'accounting_agent_notice', { p_id: id });
  if (!notice || (knowledge && notice.receivedAt > knowledge)) return null;
  const { kind, reading } = effectiveNotice(notice);
  const day = noticeDay(kind, reading) || asOf;
  const [candidates, facility, batches, rows] = await Promise.all([
    loadFacilityCandidates(supabase, asOf, knowledge),
    notice.securityId ? loadNoticeFacility(supabase, notice.securityId, day, knowledge) : Promise.resolve(null),
    loadWorkflowBatches(supabase, null, 500).catch(() => [] as WorkflowBatch[]),
    loadNoticeRows(supabase, knowledge),
  ]);
  const scored = matchFacility({
    agent: textField(reading, 'agent'), borrower: textField(reading, 'borrower'), facility: textField(reading, 'facility'),
    cusip: textField(reading, 'cusip'), isin: textField(reading, 'isin'), loanxId: textField(reading, 'loanxId'),
  }, candidates);
  const scoreOf = new Map(scored.candidates.map((row) => [row.securityId, row.score]));
  const proposal = proposeFromNotice(kind, reading, facility, notice.body || '');
  let plan: WorkflowPlan | null = null;
  let planError: string | null = null;
  if (proposal.workflow && proposal.input) {
    try {
      plan = await planWorkflow(supabase, { kind: proposal.workflow, input: proposal.input } as WorkflowInput, today());
    } catch (caught) {
      planError = caught instanceof Error ? caught.message : String(caught);
    }
  }
  const sure = Boolean(notice.securityId) && (notice.match?.sure === true || notice.match?.method === 'PERSON' || notice.match?.method === 'LEARNED');
  const checks = checkNotice(kind, reading, facility, {
    sure, matchWhy: notice.match?.why || (notice.match?.method === 'PERSON' ? 'Picked by a person.' : 'Not matched.'), asOf,
    repeatOf: notice.repeatOf, supersedes: notice.supersedes, supersededBy: notice.supersededBy, copies: notice.copies,
  });
  const amount = kind === 'INTEREST' ? numberField(reading, 'interestAmount') : kind === 'PIK' ? numberField(reading, 'pikAmount') : kind === 'FEE' ? numberField(reading, 'feeAmount') : numberField(reading, 'amount');
  const byId = new Map(rows.map((row) => [row.id, row]));
  const related: NoticeView['related'] = [];
  const relate = (relatedId: string | null, relation: NoticeView['related'][number]['relation']) => {
    const row = relatedId ? byId.get(relatedId) : null;
    if (row) related.push({ id: row.id, relation, fileName: row.fileName, receivedAt: row.receivedAt });
  };
  relate(notice.repeatOf, 'repeats');
  relate(notice.supersedes, 'revises');
  relate(notice.supersededBy, 'replaced by');
  return {
    date: asOf, notice, kind, reading, facility,
    candidates: candidates.map((row) => ({ ...row, score: scoreOf.get(row.securityId) ?? null })).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name)),
    proposal, plan, planError, checks,
    allocation: facility ? allocationOf(amount ?? noticeAmount(kind, reading), reading, facility) : null,
    batches: batches.filter((batch) => notice.batchIds.includes(batch.id)).map(batchOf),
    related,
  };
}

// ---------------------------------------------------------------------------------------------------
// A person's steps

/** Pick or confirm the facility: matched by a person, and the document linked to it. */
export async function confirmNoticeFacility(supabase: SupabaseClient, id: string, securityId: string | null): Promise<NoticeRow> {
  const notice = await rpc<NoticeRow>(supabase, 'accounting_agent_notice', { p_id: id });
  const { kind, reading } = effectiveNotice(notice);
  const match: Partial<NoticeMatch> = securityId
    ? { securityId, method: 'PERSON', score: 1, sure: true, why: notice.securityId === securityId ? 'Confirmed by a person.' : 'Picked by a person.', candidates: notice.match?.candidates || [], unknownIdentifiers: notice.match?.unknownIdentifiers || [] }
    : { securityId: null, method: 'NONE', score: 0, sure: false, why: 'The facility was cleared by a person.', candidates: notice.match?.candidates || [], unknownIdentifiers: [] };
  const row = await rpc<NoticeRow>(supabase, 'accounting_agent_notice_review', { p_id: id, p_review: { securityId, match, noticeKey: noticeKey(kind, securityId, reading) } });
  if (row.documentId && securityId) await linkNoticeDocument(supabase, row.documentId, securityId).catch(() => undefined);
  return row;
}

/** Correct what was read: fields and the kind. A null field value clears a correction... and the field. */
export async function correctNotice(supabase: SupabaseClient, id: string, corrections: NoticeCorrections, note?: string | null): Promise<NoticeRow> {
  const notice = await rpc<NoticeRow>(supabase, 'accounting_agent_notice', { p_id: id });
  const next: NoticeCorrections = { kind: corrections.kind ?? notice.corrections?.kind ?? null, fields: { ...(notice.corrections?.fields || {}), ...(corrections.fields || {}) } };
  const { kind, reading } = effectiveNotice({ ...notice, corrections: next });
  return rpc<NoticeRow>(supabase, 'accounting_agent_notice_review', {
    p_id: id,
    p_review: { corrections: next, kind, effectiveDate: noticeDay(kind, reading), noticeKey: noticeKey(kind, notice.securityId, reading), ...(note !== undefined ? { note } : {}) },
  });
}

/** File (nothing to book), reject (with why), or reopen. */
export async function decideNotice(supabase: SupabaseClient, id: string, status: 'FILED' | 'REJECTED' | 'RECEIVED', note?: string | null): Promise<NoticeRow> {
  return rpc<NoticeRow>(supabase, 'accounting_agent_notice_decide', { p_id: id, p_status: status, p_note: note || null });
}

/**
 * Make the workflow draft a notice proposes: the workflow's own draft, kept in Workflows, opened there to
 * check, ask for approval and book. Refused while the notice is not ready (no facility, something missing,
 * a check that stops).
 */
export async function draftFromNotice(supabase: SupabaseClient, id: string, dates: { asOfDate?: string | null; knowledgeDate?: string | null }): Promise<{ notice: NoticeRow; batch: WorkflowBatch }> {
  const view = await loadNoticeView(supabase, id, dates);
  if (!view) throw Object.assign(new Error('There is no such notice, or you cannot see it.'), { code: 'P0002' });
  const stops = view.checks.filter((check) => check.level === 'stop');
  if (stops.length) throw Object.assign(new Error(stops[0].text), { code: '22023' });
  if (!view.proposal.workflow || !view.proposal.input) throw Object.assign(new Error(view.proposal.missing.length ? `Give ${view.proposal.missing.join(', ')} first.` : view.proposal.why), { code: '22023' });
  const open = view.batches.find((batch) => batch.status === 'DRAFT' || batch.status === 'AWAITING_APPROVAL' || batch.status === 'BOOKED');
  if (open) throw Object.assign(new Error(`A ${open.status === 'BOOKED' ? 'booking' : 'draft'} was already made from this notice: ${open.title}.`), { code: '22023' });
  const batch = await saveWorkflowDraft(supabase, { kind: view.proposal.workflow, input: view.proposal.input } as WorkflowInput, { today: today() });
  const notice = await rpc<NoticeRow>(supabase, 'accounting_agent_notice_drafted', { p_id: id, p_batch_id: batch.id });
  return { notice, batch };
}

/** The queue as the assistant reads it off the page (read_surface). */
export async function readNoticeDeskTabs(supabase: SupabaseClient, asOfDate?: string | null, knowledgeDate?: string | null) {
  return noticeDeskTabs(await loadNoticeDesk(supabase, { asOfDate, knowledgeDate }));
}
