/**
 * The data quality gate on a staged batch: the checks public.load_batch_quality runs, a chunk of
 * records at a time, and what stops a promote. Shared by a staged file load
 * (packages/mcp-server/src/feeds/load-batches.ts) and a bundle draft (bundle-store.ts), so both
 * are stopped by the same rule.
 */

export type BatchStatus = 'STAGED' | 'PROMOTING' | 'PROMOTED' | 'REVERTED' | 'DISCARDED' | 'FAILED';

export interface QualityFailure {
  recordId: string;
  entityId: string | null;
  domainCode: string;
  fileCode: string;
  entityName: string;
  recordAction: 'CREATE' | 'MATCH';
  ruleCode: string;
  ruleName: string;
  severity: string;
  attributeCode: string | null;
  attributeName: string | null;
  message: string | null;
  actualValue: string | null;
  /** NEW: the batch brings this failure. EXISTING: the record fails it today. */
  state: 'NEW' | 'EXISTING';
  valueId: string | null;
  editable: boolean;
  stagedValue: string | null;
  /** Where the value sits in the file: the row and column it was read from. Absent when it came from no one cell. */
  originRow?: number | null;
  originColumn?: string | null;
}

export interface BatchQuality {
  batchId: string;
  asOf: string;
  /** The records checked: those the batch adds, or changes a value of. */
  recordCount: number;
  /** Matched records whose staged values are all unchanged. They stand as they are, so they are not checked again. */
  unchangedRecords?: number;
  ruleCount: number;
  summary: { newFailures: number; existingFailures: number; cleared: number; missingRequired: number; blocking: number; outranked: number };
  failures: QualityFailure[];
  cleared: { recordId: string; domainCode: string; fileCode: string; entityName: string; ruleCode: string; ruleName: string; attributeCode: string | null }[];
  missing: { recordId: string; domainCode: string; fileCode: string; entityName: string; recordAction: string; attributeCode: string; attributeName: string; state: 'NEW' | 'EXISTING' }[];
  outranked: { valueId: string; recordId: string; fileCode: string; entityName: string; attributeCode: string; attributeName: string; proposed: string | null; winning: string | null }[];
}

/** Why a staged batch may not be promoted yet. A reason given by a person lifts the quality block. */
export function promoteBlockers(status: BatchStatus, quality: BatchQuality | null, overrideReason?: string | null): string[] {
  const reasons: string[] = [];
  if (status !== 'STAGED') reasons.push(`This batch is ${status.toLowerCase()}. Only a staged batch can be promoted.`);
  const blocking = quality?.summary.blocking || 0;
  if (blocking > 0 && !overrideReason?.trim()) {
    reasons.push(`${blocking} critical ${blocking === 1 ? 'check fails' : 'checks fail'} because of this batch. Correct the values, or give a reason to promote anyway.`);
  }
  return reasons;
}

/**
 * Records per call to load_batch_quality. Each call must finish inside the API's 8 second
 * statement limit. The hosted database's speed swings several times over, so a call that is
 * cut off is tried again with half as many records, down to QUALITY_CHUNK_LEAST.
 */
const QUALITY_CHUNK = 200;
const QUALITY_CHUNK_LEAST = 25;
const STATEMENT_TIMEOUT = '57014';
/**
 * Right after a large batch is staged the hosted database is busy writing and vacuuming, and for a
 * few minutes any query can pass the limit, however small. Measured on a 30,000-row first load:
 * every call failed for about two minutes, then the same calls took 0.1 to 0.8 s. So once even the
 * smallest chunk is cut off, the same chunk is tried again after these pauses, then the check fails.
 */
export const QUALITY_PAUSES_MS = [5000, 10000, 20000, 40000, 60000];
const SEVERITY_ORDER = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

export type QualityPart = BatchQuality & { lastRecordId: string | null };

/** The chunks of one check, as one answer: counts added up, lists in the order and to the length one call gives. */
export function mergeQuality(parts: QualityPart[]): BatchQuality {
  const [first] = parts;
  const sum = (pick: (part: QualityPart) => number) => parts.reduce((total, part) => total + (pick(part) || 0), 0);
  const severity = (value: string) => {
    const at = SEVERITY_ORDER.indexOf(value);
    return at < 0 ? SEVERITY_ORDER.length : at;
  };
  const failures = parts.flatMap((part) => part.failures).sort((a, b) =>
    Number(b.state === 'NEW') - Number(a.state === 'NEW')
    || severity(a.severity) - severity(b.severity)
    || a.entityName.localeCompare(b.entityName)
    || a.ruleCode.localeCompare(b.ruleCode));
  return {
    batchId: first.batchId,
    asOf: first.asOf,
    recordCount: sum((part) => part.recordCount),
    unchangedRecords: sum((part) => part.unchangedRecords || 0),
    ruleCount: Math.max(...parts.map((part) => part.ruleCount)),
    summary: {
      newFailures: sum((part) => part.summary.newFailures),
      existingFailures: sum((part) => part.summary.existingFailures),
      cleared: sum((part) => part.summary.cleared),
      missingRequired: sum((part) => part.summary.missingRequired),
      blocking: sum((part) => part.summary.blocking),
      outranked: sum((part) => part.summary.outranked),
    },
    failures: failures.slice(0, 500),
    cleared: parts.flatMap((part) => part.cleared).sort((a, b) => a.entityName.localeCompare(b.entityName) || a.ruleCode.localeCompare(b.ruleCode)).slice(0, 200),
    missing: parts.flatMap((part) => part.missing).sort((a, b) => a.entityName.localeCompare(b.entityName) || a.attributeCode.localeCompare(b.attributeCode)).slice(0, 500),
    outranked: parts.flatMap((part) => part.outranked).sort((a, b) => a.entityName.localeCompare(b.entityName) || a.attributeCode.localeCompare(b.attributeCode)).slice(0, 200),
  };
}

/** The part of a Supabase client the check uses. */
export interface QualityClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

/** A check that could not be run. `cause` is the database's error. */
export class BatchQualityError extends Error {
  constructor(message: string, readonly cause: { code?: string; message?: string } | null) {
    super(message);
    this.name = 'BatchQualityError';
  }
}

/**
 * Run the data quality checks on the records a staged batch changes, a chunk at a time.
 * public.load_batch_quality refuses a signed-in caller outside the batch's client, so the
 * caller's own client may run it.
 */
export async function checkBatchQuality(
  db: QualityClient,
  id: string,
  clientId: string,
  known: { unchangedRecords?: number } = {},
  pause: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
): Promise<BatchQuality> {
  const parts: QualityPart[] = [];
  let after: string | null = null;
  let limit = QUALITY_CHUNK;
  let pauses = 0;
  for (;;) {
    const checked = await db.rpc('load_batch_quality', {
      p_batch_id: id, p_client_id: clientId, p_after: after, p_limit: limit,
      p_count_unchanged: known.unchangedRecords === undefined,
    });
    if (checked.error?.code === STATEMENT_TIMEOUT && limit > QUALITY_CHUNK_LEAST) {
      limit = Math.max(QUALITY_CHUNK_LEAST, Math.floor(limit / 2));
      continue;
    }
    if (checked.error?.code === STATEMENT_TIMEOUT && pauses < QUALITY_PAUSES_MS.length) {
      await pause(QUALITY_PAUSES_MS[pauses++]);
      continue;
    }
    if (checked.error) throw new BatchQualityError(checked.error.message || 'The data quality checks could not be run', checked.error);
    const part = checked.data as QualityPart;
    parts.push(part);
    pauses = 0;
    if (part.recordCount < limit || !part.lastRecordId) break;
    after = part.lastRecordId;
  }
  const quality = mergeQuality(parts);
  if (known.unchangedRecords !== undefined) quality.unchangedRecords = known.unchangedRecords;
  return quality;
}
