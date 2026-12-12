/**
 * A borrower's financial review for one quarter: every file it sent, each read
 * through its extraction map, set side by side, and loaded file by file so
 * each value keeps the file it came from. docs/FINANCIAL_PACKAGES.md,
 * "Financial review".
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import {
  combineFiles,
  roleOf,
  ROLE_WORDS,
  type CatalogLine,
  type CombinedFiles,
  type ReviewFigure,
  type ReviewFileRole,
} from '@tapestrai/graphql/src/lib/financial-package';
import type { RegisterAttribute } from '@tapestrai/graphql/src/lib/statement-book';
import type { StatementOnFile } from '@tapestrai/graphql/src/lib/financial-package-store';
import { readCertificateFile, readFinancialPackage } from './financial-package';
import { confirmImportWhenSure, indexImportFile } from './import-document';
import { discardBatch, getBatch, promoteBatch, stageImportInstance } from './load-batches';

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

export type ReviewStatus = 'READ' | 'STAGED' | 'LOADED' | 'DISCARDED' | 'ABANDONED';

export interface ReviewFile {
  instanceId: string;
  fileName: string;
  order: number;
  role: ReviewFileRole;
  roleWords: string;
  headline: string;
  map: { id: string | null; mapCode: string | null; name: string | null; version: number | null; created: boolean; similarity: number; overrides: number } | null;
  counts: { lines: number; placed: number; leftOut: number; unplaced: number; figures: number; notInModel: number; renamed: number; checks: number; checksFailing: number; restated: number; rounded: number };
  quarters: Array<{ periodEnd: string; basis: string; statement: string; onFile: boolean; lines: number }>;
  /** Settled as a financial statement of the borrower without asking a person. */
  settled: boolean;
  settleNote: string | null;
  certificate: { covenants: number; testDate: string | null } | null;
  batch: { id: string; status: string; added: number; changed: number; unchanged: number; blocking: number; failing: number } | null;
  /** Why the file did not stage, when it did not. */
  problem: string | null;
  /** Lines the borrower names differently from the platform, for an alias. */
  aliasProposals: Array<{ attributeCode: string; attributeName?: string; aliasLabel: string }>;
  /** Lines the data model has no field for. They are not loaded. */
  fieldProposals: Array<{ label: string; figures: unknown[]; pages: Array<number | null> }>;
}

export interface FinancialReview {
  id: string;
  issuerId: string;
  periodEnd: string;
  status: ReviewStatus;
  files: ReviewFile[];
  combined: CombinedFiles & { names: Record<string, string> };
  certificateInstanceId: string | null;
  createdAt: string;
  updatedAt: string;
  loadedAt: string | null;
}

interface ReviewRow {
  id: string;
  issuer_id: string;
  period_end: string;
  status: ReviewStatus;
  files: ReviewFile[];
  combined: FinancialReview['combined'];
  certificate_instance_id: string | null;
  created_at: string;
  updated_at: string;
  loaded_at: string | null;
}

const COLUMNS = 'id, issuer_id, period_end, status, files, combined, certificate_instance_id, created_at, updated_at, loaded_at';

function toReview(row: ReviewRow): FinancialReview {
  return {
    id: row.id,
    issuerId: row.issuer_id,
    periodEnd: String(row.period_end).slice(0, 10),
    status: row.status,
    files: row.files || [],
    combined: { ...{ quarters: [], conflicts: [], agreeing: 0, single: 0, names: {} }, ...(row.combined || {}) } as FinancialReview['combined'],
    certificateInstanceId: row.certificate_instance_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    loadedAt: row.loaded_at,
  };
}

export async function getFinancialReview(clientId: string, find: { reviewId?: string | null; issuerId?: string | null; periodEnd?: string | null }, client?: SupabaseClient): Promise<FinancialReview | null> {
  const db = useClient(client);
  let query = db.schema('entity_instances').from('financial_reviews').select(COLUMNS).eq('client_id', clientId);
  if (find.reviewId) query = query.eq('id', find.reviewId);
  else if (find.issuerId) {
    query = query.eq('issuer_id', find.issuerId);
    if (find.periodEnd) query = query.eq('period_end', find.periodEnd);
  } else return null;
  const found = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (found.error) throw new Error(found.error.message);
  return found.data ? toReview(found.data as ReviewRow) : null;
}

export async function listFinancialReviews(clientId: string, issuerId: string, client?: SupabaseClient): Promise<FinancialReview[]> {
  const db = useClient(client);
  const found = await db.schema('entity_instances').from('financial_reviews').select(COLUMNS).eq('client_id', clientId).eq('issuer_id', issuerId).order('period_end', { ascending: false }).order('created_at', { ascending: false }).limit(20);
  if (found.error) throw new Error(found.error.message);
  return ((found.data || []) as ReviewRow[]).map(toReview);
}

async function save(db: SupabaseClient, clientId: string, id: string, patch: Record<string, unknown>): Promise<FinancialReview> {
  const saved = await db.schema('entity_instances').from('financial_reviews').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('client_id', clientId).select(COLUMNS).single();
  if (saved.error || !saved.data) throw new Error(saved.error?.message || 'The review could not be saved');
  return toReview(saved.data as ReviewRow);
}

export interface ReadReviewInput {
  issuer: { id: string; code: string; name: string };
  periodEnd: string;
  instanceIds: string[];
  catalog: CatalogLine[];
  register: RegisterAttribute[];
  statements: StatementOnFile[];
  actorId: string | null;
  /** A review to read again (the files may have changed, or a map was fixed). */
  reviewId?: string | null;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Read every file of the quarter through its extraction map. Statement files
 * are settled as the borrower's financial statements when that can be done
 * surely; a certificate is kept for the certificate step; anything else is
 * indexed and kept for reference. Nothing is staged or loaded.
 */
export async function readFinancialReview(clientId: string, input: ReadReviewInput, client?: SupabaseClient): Promise<FinancialReview> {
  const db = useClient(client);
  const ids = [...new Set(input.instanceIds.filter(Boolean))];
  if (!ids.length) throw new Error('Choose at least one file for the review.');
  const files: ReviewFile[] = [];
  const figures: Array<{ instanceId: string; fileName: string; order: number; figures: ReviewFigure[] }> = [];
  let certificateId: string | null = null;

  for (const [index, instanceId] of ids.entries()) {
    const order = index + 1;
    await indexImportFile(instanceId, clientId, {}, db).catch(() => null);
    let read: Awaited<ReturnType<typeof readFinancialPackage>> | null = null;
    let problem: string | null = null;
    try {
      read = await readFinancialPackage(instanceId, clientId, { catalog: input.catalog, register: input.register, issuer: input.issuer, statements: input.statements, periodEnd: input.periodEnd, actorId: input.actorId, withFigures: true }, db);
    } catch (error) {
      problem = message(error);
    }
    const statementCount = read?.statements.length ?? 0;
    let certificate: ReviewFile['certificate'] = null;
    if (!statementCount) {
      const cert = await readCertificateFile(instanceId, clientId, input.catalog, input.periodEnd, db).catch(() => null);
      if (cert?.reading.isCertificate) {
        certificate = { covenants: cert.reading.covenants.length, testDate: cert.reading.testDate };
        certificateId = certificateId || instanceId;
      }
    }
    const role = roleOf({ statements: statementCount, isCertificate: Boolean(certificate) });
    let settled = false;
    let settleNote: string | null = null;
    if (role === 'STATEMENTS' && read) {
      try {
        const sure = await confirmImportWhenSure(instanceId, clientId, { documentTypeCode: read.documentTypeCode, entityId: input.issuer.id }, db);
        settled = Boolean(sure.confirmed);
        settleNote = settled ? null : sure.headline;
      } catch (error) {
        settleNote = message(error);
      }
      figures.push({ instanceId, fileName: read.fileName, order, figures: read.figures || [] });
    }
    const counts = read?.extractionMap?.counts;
    const map = read?.extractionMap;
    files.push({
      instanceId,
      fileName: read?.fileName || (await fileNameOf(db, clientId, instanceId)),
      order,
      role,
      roleWords: ROLE_WORDS[role],
      headline: read?.headline || problem || 'It could not be read.',
      map: map && map.id
        ? { id: map.id, mapCode: (map as { mapCode?: string }).mapCode ?? null, name: (map as { name?: string }).name ?? null, version: (map as { version?: number }).version ?? null, created: Boolean(map.created), similarity: (map as { similarity?: number }).similarity ?? 0, overrides: (map as { overrides?: number }).overrides ?? 0 }
        : null,
      counts: {
        lines: counts?.lines ?? 0,
        placed: counts?.placed ?? 0,
        leftOut: counts?.leftOut ?? 0,
        unplaced: counts?.unplaced ?? 0,
        figures: read?.counts.figures ?? 0,
        notInModel: read?.counts.notInModel ?? 0,
        renamed: read?.counts.renamed ?? 0,
        checks: read?.counts.checks ?? 0,
        checksFailing: read?.counts.checksFailing ?? 0,
        restated: read?.counts.restated ?? 0,
        rounded: read?.counts.roundedOnFile ?? 0,
      },
      quarters: (read?.statements || []).map((one) => ({ periodEnd: one.periodEnd, basis: one.basis, statement: one.statement, onFile: one.onFile, lines: one.lines })),
      settled,
      settleNote,
      certificate,
      batch: null,
      problem: role === 'STATEMENTS' ? problem : null,
      aliasProposals: (read?.aliasProposals || []).slice(0, 20),
      fieldProposals: (read?.fieldProposals || []).slice(0, 20).map((one) => ({ label: one.label, figures: (one.figures || []).slice(0, 4), pages: one.pages })),
    });
  }

  const names = Object.fromEntries(input.catalog.map((line) => [line.code, line.name]));
  const combined = { ...combineFiles(figures), names };
  const row = { issuer_id: input.issuer.id, period_end: input.periodEnd, status: 'READ', files, combined, certificate_instance_id: certificateId, loaded_at: null };
  if (input.reviewId) {
    const existing = await getFinancialReview(clientId, { reviewId: input.reviewId }, db);
    if (!existing) throw new Error('That review was not found.');
    if (existing.status === 'LOADED') throw new Error('That review is loaded. Start a new review to read the files again.');
    // Batches staged from the earlier reading are dropped: the files are read again, so they would load the old reading.
    for (const file of existing.files) if (file.batch?.status === 'STAGED') await discardBatch(file.batch.id, clientId, db).catch(() => null);
    return save(db, clientId, input.reviewId, row);
  }
  const inserted = await db.schema('entity_instances').from('financial_reviews').insert({ client_id: clientId, created_by: input.actorId, ...row }).select(COLUMNS).single();
  if (inserted.error || !inserted.data) throw new Error(inserted.error?.message || 'The review could not be kept');
  return toReview(inserted.data as ReviewRow);
}

async function fileNameOf(db: SupabaseClient, clientId: string, id: string): Promise<string> {
  const found = await db.schema('entity_instances').from('import_instances').select('file_name').eq('id', id).eq('client_id', clientId).maybeSingle();
  return (found.data as { file_name?: string } | null)?.file_name || 'A stored file';
}

function batchSummary(batch: Awaited<ReturnType<typeof getBatch>>): NonNullable<ReviewFile['batch']> {
  return {
    id: batch.id,
    status: batch.status,
    added: batch.values.added,
    changed: batch.values.changed,
    unchanged: batch.values.unchanged,
    blocking: batch.quality?.summary.blocking ?? 0,
    failing: (batch.quality?.summary.newFailures ?? 0) + (batch.quality?.summary.missingRequired ?? 0),
  };
}

/** Stage each statement file as its own batch, in load order, with the quarter end as the date its values are as of. */
export async function stageFinancialReview(clientId: string, reviewId: string, actorId: string | null, client?: SupabaseClient): Promise<FinancialReview> {
  const db = useClient(client);
  const review = await getFinancialReview(clientId, { reviewId }, db);
  if (!review) throw new Error('That review was not found.');
  if (review.status === 'LOADED') throw new Error('That review is already loaded.');
  const files: ReviewFile[] = [];
  for (const file of review.files) {
    if (file.role !== 'STATEMENTS') {
      files.push(file);
      continue;
    }
    try {
      const outcome = await stageImportInstance(file.instanceId, clientId, { asOfDate: review.periodEnd, userId: actorId }, db);
      if (outcome.kind === 'staged') files.push({ ...file, batch: batchSummary(outcome.batch), problem: null });
      else files.push({ ...file, batch: null, problem: `${outcome.resolutions.length} record${outcome.resolutions.length === 1 ? '' : 's'} in it match more than one stored record. Open the file in Load data to choose.` });
    } catch (error) {
      files.push({ ...file, batch: null, problem: message(error) });
    }
  }
  return save(db, clientId, reviewId, { files, status: 'STAGED' });
}

/** Refresh each staged batch's counts and checks, after a person corrects a value. */
export async function refreshReviewBatches(clientId: string, review: FinancialReview, client?: SupabaseClient): Promise<FinancialReview> {
  const db = useClient(client);
  const files = await Promise.all(review.files.map(async (file) => (file.batch ? { ...file, batch: batchSummary(await getBatch(file.batch.id, clientId, db)) } : file)));
  return { ...review, files };
}

/** Promote every staged batch, in load order. A batch refused stops the rest, and the review says which. */
export async function promoteFinancialReview(clientId: string, reviewId: string, input: { actorId: string | null; overrideReason?: string | null }, client?: SupabaseClient): Promise<FinancialReview & { refused: string | null }> {
  const db = useClient(client);
  const review = await getFinancialReview(clientId, { reviewId }, db);
  if (!review) throw new Error('That review was not found.');
  const unstaged = review.files.filter((file) => file.role === 'STATEMENTS' && !file.batch);
  if (unstaged.length) throw new Error(`${unstaged.map((file) => file.fileName).join(', ')} did not stage. Fix ${unstaged.length === 1 ? 'it' : 'them'} or take ${unstaged.length === 1 ? 'it' : 'them'} out of the review first.`);
  const files: ReviewFile[] = [];
  let refused: string | null = null;
  for (const file of review.files) {
    if (!file.batch || file.batch.status !== 'STAGED' || refused) {
      files.push(file);
      continue;
    }
    try {
      const promoted = await promoteBatch(file.batch.id, clientId, { userId: input.actorId, overrideReason: input.overrideReason || null }, db);
      files.push({ ...file, batch: batchSummary(promoted) });
    } catch (error) {
      refused = `${file.fileName}: ${message(error)}`;
      files.push({ ...file, problem: message(error) });
    }
  }
  const saved = await save(db, clientId, reviewId, refused ? { files } : { files, status: 'LOADED', loaded_at: new Date().toISOString() });
  return { ...saved, refused };
}

export async function discardFinancialReview(clientId: string, reviewId: string, client?: SupabaseClient): Promise<FinancialReview> {
  const db = useClient(client);
  const review = await getFinancialReview(clientId, { reviewId }, db);
  if (!review) throw new Error('That review was not found.');
  const files = await Promise.all(review.files.map(async (file) => (file.batch?.status === 'STAGED' ? { ...file, batch: batchSummary(await discardBatch(file.batch.id, clientId, db)) } : file)));
  return save(db, clientId, reviewId, { files, status: 'DISCARDED' });
}

/** The review in words, for a run's page and the assistant. */
export function reviewHeadline(review: FinancialReview): string {
  const statements = review.files.filter((file) => file.role === 'STATEMENTS');
  const certificates = review.files.filter((file) => file.role === 'CERTIFICATE');
  const newMaps = statements.filter((file) => file.map?.created).length;
  const unplaced = statements.reduce((total, file) => total + file.counts.unplaced, 0);
  const parts = [
    `${review.files.length} file${review.files.length === 1 ? '' : 's'} for the quarter to ${review.periodEnd}: ${statements.length} with statements${certificates.length ? `, ${certificates.length} compliance certificate${certificates.length === 1 ? '' : 's'}` : ''}.`,
    newMaps ? `${newMaps} file${newMaps === 1 ? ' was' : 's were'} read with a new extraction map.` : 'Every statement file was read with an existing extraction map.',
    unplaced ? `${unplaced} line${unplaced === 1 ? ' has' : 's have'} no field yet.` : '',
    review.combined.conflicts.length
      ? `${review.combined.conflicts.length} line${review.combined.conflicts.length === 1 ? '' : 's'} differ between files; the file loaded last gives the latest figure.`
      : review.combined.agreeing ? `The files agree on the ${review.combined.agreeing} line${review.combined.agreeing === 1 ? '' : 's'} they share.` : '',
  ];
  return parts.filter(Boolean).join(' ');
}
