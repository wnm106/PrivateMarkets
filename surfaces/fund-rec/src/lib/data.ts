/**
 * Reads and writes the fund close through the public GraphQL schema, with the dates the page
 * reads at. Every figure, stage and break comes back worked out by the platform (`fundRecBoard`,
 * `fundRecClose`); the writes record the person's decisions on the close's own records.
 */
import type { SurfaceFigures, SurfaceHost } from '@tapestrai/surface-sdk';
import type { FundRec, FundRecBoardView, FundRecClose, PackIntake, RecItem, StoredFileView, SubmitPackResult } from './types';

export const FUND_REC_BOARD_QUERY = `
  query FundRecBoard($asOfDate: Date, $knowledgeDate: DateTime) {
    fundRecBoard(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
  }
`;

export const FUND_REC_CLOSE_QUERY = `
  query FundRecClose($fundId: ID!, $periodEnd: Date, $asOfDate: Date, $knowledgeDate: DateTime, $driftThresholdPct: Float) {
    fundRecClose(fundId: $fundId, periodEnd: $periodEnd, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, driftThresholdPct: $driftThresholdPct)
  }
`;

const CREATE_ENTITY = `
  mutation CreateEntity($input: CreateEntityInput!) {
    createEntity(input: $input) { entity { id } errors { field message code } }
  }
`;

const UPDATE_ENTITY = `
  mutation UpdateEntity($input: UpdateEntityInput!) {
    updateEntity(input: $input) { entity { id } errors { field message code } }
  }
`;

/** The certification process a NAV close is certified under (golden_master.certification_processes). */
export const CLOSE_PROCESS = 'FUND_CLOSE';

/** The drift threshold the page opens with, in percent. */
export const DEFAULT_DRIFT_THRESHOLD = 10;

export async function loadBoard(host: SurfaceHost, dates: { asOfDate: string; knowledgeDate?: string | null }): Promise<{ board: FundRecBoardView | null; error: string | null }> {
  const result = await host.query<{ fundRecBoard: FundRecBoardView }>(
    FUND_REC_BOARD_QUERY,
    { asOfDate: dates.asOfDate, knowledgeDate: dates.knowledgeDate || null },
    'network-only',
  );
  if (result.error) return { board: null, error: result.error.message || 'Could not load the close board' };
  return { board: result.data?.fundRecBoard ?? null, error: null };
}

export async function loadClose(
  host: SurfaceHost,
  input: { fundId: string; periodEnd?: string | null; asOfDate: string; knowledgeDate?: string | null; driftThresholdPct?: number },
): Promise<{ close: FundRecClose | null; error: string | null }> {
  const result = await host.query<{ fundRecClose: FundRecClose }>(
    FUND_REC_CLOSE_QUERY,
    {
      fundId: input.fundId,
      periodEnd: input.periodEnd ?? null,
      asOfDate: input.asOfDate,
      knowledgeDate: input.knowledgeDate || null,
      driftThresholdPct: input.driftThresholdPct ?? DEFAULT_DRIFT_THRESHOLD,
    },
    'network-only',
  );
  if (result.error) return { close: null, error: result.error.message || 'Could not load the close' };
  return { close: result.data?.fundRecClose ?? null, error: null };
}

/**
 * The key figures of a close, as certified and as read again later. Status
 * that certifying itself changes (certified, health, steps done) is left out,
 * so a replay at the certified instant matches what the person saw.
 */
export function recFigures(rec: FundRec): SurfaceFigures {
  const undecided = rec.items.filter((item) => item.decision == null).length;
  const figures: SurfaceFigures = {
    navReported: { label: 'NAV as reported', value: rec.navReported },
    navProposed: { label: 'Proposed NAV', value: rec.navProposed },
    navCertified: { label: 'Certified NAV', value: rec.navProposed ?? rec.navReported },
    navPrior: { label: 'Prior NAV', value: rec.navPrior },
    adjustments: { label: 'Adjustments', value: rec.adjustments },
    breaks: { label: 'Statement breaks', value: rec.breaks },
    itemsDecided: { label: 'Review items decided', value: rec.itemsDecided },
    itemsOpen: { label: 'Review items open', value: undecided },
    rollTied: { label: 'Roll-forward ties', value: rec.roll.present ? rec.roll.tied : null },
  };
  return figures;
}

// ---- Writes ----

type MutationErrors = { entity?: { id: string } | null; errors?: Array<{ message: string }> };

async function create(host: SurfaceHost, input: Record<string, unknown>): Promise<string> {
  const result = await host.mutate<{ createEntity: MutationErrors }>(CREATE_ENTITY, { input });
  const message = result.error?.message || result.data?.createEntity?.errors?.[0]?.message;
  const id = result.data?.createEntity?.entity?.id;
  if (message || !id) throw new Error(message || 'Could not save');
  return id;
}

async function update(host: SurfaceHost, id: string, attributes: Record<string, string>, asOfDate: string, isActive?: boolean): Promise<void> {
  const input: Record<string, unknown> = { id, asOfDate };
  if (Object.keys(attributes).length) input.attributes = attributes;
  if (typeof isActive === 'boolean') input.isActive = isActive;
  const result = await host.mutate<{ updateEntity: MutationErrors }>(UPDATE_ENTITY, { input });
  const message = result.error?.message || result.data?.updateEntity?.errors?.[0]?.message;
  if (message) throw new Error(message);
}

const periodStamp = (periodEnd: string) => periodEnd.replace(/-/g, '');

export interface WriteContext {
  host: SurfaceHost;
  rec: FundRec;
  asOfDate: string;
}

/** The close record for this period. Created the first time anything is decided or signed off. */
export async function ensureClose({ host, rec, asOfDate }: WriteContext): Promise<string> {
  if (rec.closeEntityId) return rec.closeEntityId;
  return create(host, {
    entityCode: `${rec.fundCode}-CLOSE-${periodStamp(rec.periodEnd)}`,
    entityName: `${rec.periodLabel} close`,
    domainCode: 'FUND_CLOSE',
    templateCode: 'FUND_CLOSE_STANDARD',
    description: `Close of ${rec.fundName} for the period ended ${rec.periodEnd}.`,
    attributes: { CLOSE_PERIOD_END: rec.periodEnd, CLOSE_SIGNOFF: 'NOT_STARTED' },
    childRelationships: [{
      parentEntityId: rec.fundId,
      childEntityId: rec.fundId,
      relationshipType: 'Close of fund',
      relationshipCode: 'CLOSE_FUND',
      isPrimary: true,
      validFrom: asOfDate,
    }],
  });
}

/** What a decision is kept on: a review item, or a break (key check:<check id>). */
export interface DecisionSubject {
  key: string;
  title: string;
  /** NAV effect for an item; the difference for a break, which an explanation holds to. */
  effect: number | null;
  dispositionId: string | null;
}

export const itemSubject = (item: RecItem): DecisionSubject => ({ key: item.id, title: item.title, effect: item.effect, dispositionId: item.dispositionId });

const RECORD_REC_DECISION = `
  mutation RecordRecDecision($fundId: ID!, $periodEnd: Date!, $itemId: String!, $decision: String!, $note: String, $asOfDate: Date) {
    recordRecDecision(fundId: $fundId, periodEnd: $periodEnd, itemId: $itemId, decision: $decision, note: $note, asOfDate: $asOfDate)
  }
`;

/**
 * Records a decision on a review item (accept, adjust, query) or an explanation on a break, through the same action
 * the assistant's record_rec_decision takes (packages/graphql/src/lib/rec-actions.ts). An empty decision clears the
 * one on file. A suggestion kept on the same record stays as it was.
 */
export async function recordSubjectDecision(
  ctx: WriteContext,
  subject: DecisionSubject,
  decision: 'ACCEPT' | 'ADJUST' | 'QUERY' | 'EXPLAIN' | '',
  note: string,
): Promise<void> {
  const result = await ctx.host.mutate<{ recordRecDecision: unknown }>(RECORD_REC_DECISION, {
    fundId: ctx.rec.fundId,
    periodEnd: ctx.rec.periodEnd,
    itemId: subject.key,
    decision,
    note,
    asOfDate: ctx.asOfDate,
  });
  if (result.error) throw new Error(result.error.message || 'The decision could not be recorded.');
}

export async function recordDecision(
  ctx: WriteContext,
  item: RecItem,
  decision: 'ACCEPT' | 'ADJUST' | 'QUERY' | '',
  note: string,
): Promise<void> {
  await recordSubjectDecision(ctx, itemSubject(item), decision, note);
}

const SUBMIT_REC_REVIEW = `
  mutation SubmitRecReview($fundId: ID!, $periodEnd: Date!, $asOfDate: Date) {
    submitRecReview(fundId: $fundId, periodEnd: $periodEnd, asOfDate: $asOfDate)
  }
`;
const WITHDRAW_REC_REVIEW = `
  mutation WithdrawRecReview($fundId: ID!, $periodEnd: Date!, $asOfDate: Date) {
    withdrawRecReview(fundId: $fundId, periodEnd: $periodEnd, asOfDate: $asOfDate)
  }
`;
const CERTIFY_REC_CLOSE = `
  mutation CertifyRecClose($fundId: ID!, $periodEnd: Date!, $asOfDate: Date) {
    certifyRecClose(fundId: $fundId, periodEnd: $periodEnd, asOfDate: $asOfDate)
  }
`;

const periodOf = (ctx: WriteContext) => ({ fundId: ctx.rec.fundId, periodEnd: ctx.rec.periodEnd, asOfDate: ctx.asOfDate });

/** Submits the review for certification, as the signed-in person. Refused by the server while anything is left to settle. */
export async function submitReview(ctx: WriteContext): Promise<void> {
  const result = await ctx.host.mutate<{ submitRecReview: unknown }>(SUBMIT_REC_REVIEW, periodOf(ctx));
  if (result.error) throw new Error(result.error.message || 'The review could not be submitted.');
}

/** Takes a submitted review back so it can be changed. */
export async function withdrawReview(ctx: WriteContext): Promise<void> {
  const result = await ctx.host.mutate<{ withdrawRecReview: unknown }>(WITHDRAW_REC_REVIEW, periodOf(ctx));
  if (result.error) throw new Error(result.error.message || 'The submission could not be taken back.');
}

/**
 * Marks the close certified on its records and returns the close record's id. The server reads the reconciliation
 * again and refuses unless the gate is met (and a second person certifies, where the fund asks). The caller then
 * records the certification.
 */
export async function certify(ctx: WriteContext): Promise<string> {
  const result = await ctx.host.mutate<{ certifyRecClose: { closeId?: string } }>(CERTIFY_REC_CLOSE, periodOf(ctx));
  const closeId = result.data?.certifyRecClose?.closeId;
  if (result.error || !closeId) throw new Error(result.error?.message || 'The close could not be certified.');
  return closeId;
}

export async function reopen(ctx: WriteContext): Promise<void> {
  if (ctx.rec.closeEntityId) await update(ctx.host, ctx.rec.closeEntityId, { CLOSE_CERTIFIED_AT: '' }, ctx.asOfDate);
  if (ctx.rec.statementId) await update(ctx.host, ctx.rec.statementId, { STATEMENT_CERTIFIED: 'false' }, ctx.asOfDate);
  // A reopened close is reviewed again: the old submission does not carry over.
  if (ctx.rec.gate.submitted) await withdrawReview(ctx);
}

/* ------------------------------------------------ submitting a pack here */

const PACK_INTAKE = /* GraphQL */ `query FundRecPackIntake($fundId: ID!, $fileIds: [ID!]) { fundRecPackIntake(fundId: $fundId, fileIds: $fileIds) }`;
const SUBMIT_NAV_PACK = /* GraphQL */ `mutation SubmitNavPack($fundId: ID!, $fileId: ID!, $periodEnd: Date, $fileName: String, $startNow: Boolean) {
  submitNavPack(fundId: $fundId, fileId: $fileId, periodEnd: $periodEnd, fileName: $fileName, startNow: $startNow)
}`;

/** The largest pack the loader takes. */
export const PACK_LIMIT_BYTES = 20 * 1024 * 1024;

/** What a pack submitted on this fund would start, and how its review runs stand. */
export async function loadPackIntake(host: SurfaceHost, fundId: string, fileIds: string[] = []): Promise<PackIntake> {
  const result = await host.query<{ fundRecPackIntake: PackIntake }>(PACK_INTAKE, { fundId, fileIds }, 'network-only');
  if (result.error || !result.data) throw new Error(result.error?.message || 'The review runs could not be read.');
  return result.data.fundRecPackIntake;
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    // A data URL is "data:<type>;base64,<bytes>": the bytes are what is sent.
    reader.onload = () => resolve(String(reader.result).split(',').pop() || '');
    reader.readAsDataURL(file);
  });
}

/** Stores the file in Load data through the standard loader, and returns the stored file. */
export async function storePack(host: SurfaceHost, file: File): Promise<{ id: string; fileName: string }> {
  if (file.size > PACK_LIMIT_BYTES) throw new Error('Files need to be 20 MB or smaller.');
  const stored = await host.post<{ id: string; fileName?: string }>('/api/feeds/position-file/upload', {
    fileName: file.name, contentType: file.type || 'application/octet-stream', base64: await toBase64(file),
  });
  if (!stored?.id) throw new Error('The file could not be stored.');
  return { id: String(stored.id), fileName: stored.fileName || file.name };
}

/** Starts the review of a stored pack on the fund. */
export async function submitPack(
  host: SurfaceHost, input: { fundId: string; fileId: string; periodEnd?: string | null; fileName?: string | null; startNow?: boolean },
): Promise<SubmitPackResult> {
  const result = await host.mutate<{ submitNavPack: SubmitPackResult }>(SUBMIT_NAV_PACK, input);
  if (result.error || !result.data) throw new Error(result.error?.message || 'The review could not be started.');
  return result.data.submitNavPack;
}

/* ------------------------------------------------------------- the pack file */

/** Where the stored file itself is served: a PDF or picture opens in the browser, anything else downloads. */
export const storedFilePath = (fileId: string) => `/api/feeds/position-file/${encodeURIComponent(fileId)}/file`;

/** A stored file as the page shows it, with a window of the rows read from one of its tables. */
export async function viewStoredFile(host: SurfaceHost, fileId: string, input: { table?: string | null; from?: number } = {}): Promise<StoredFileView> {
  return host.post<StoredFileView>(`/api/feeds/position-file/${encodeURIComponent(fileId)}/view`, { table: input.table ?? null, from: input.from ?? 0, count: 50 });
}

/* ------------------------------------------------------- values entered by hand */

const FILL_REC_INPUT = `mutation FillRecInput($fundId: ID!, $periodEnd: Date!, $inputKey: String!, $entityId: ID!, $attributeCode: String!, $value: String!, $reason: String!) {
  fillRecInput(fundId: $fundId, periodEnd: $periodEnd, inputKey: $inputKey, entityId: $entityId, attributeCode: $attributeCode, value: $value, reason: $reason)
}`;

const WITHDRAW_REC_FILL = `mutation WithdrawRecFill($valueId: ID!) {
  withdrawRecFill(valueId: $valueId)
}`;

/** Enters by hand a value the close's input is missing. Saved as a Manual Entry value dated at the period end. */
export async function fillRecInput(
  host: SurfaceHost,
  input: { fundId: string; periodEnd: string; inputKey: string; entityId: string; attributeCode: string; value: string; reason: string },
): Promise<void> {
  const result = await host.mutate<{ fillRecInput: { valueId: string } }>(FILL_REC_INPUT, input);
  if (result.error || !result.data) throw new Error(result.error?.message || 'The value could not be saved.');
}

/** Withdraws a value entered by hand: it is no longer known from now, and the gap shows again. */
export async function withdrawRecFill(host: SurfaceHost, valueId: string): Promise<void> {
  const result = await host.mutate<{ withdrawRecFill: { withdrawn: boolean } }>(WITHDRAW_REC_FILL, { valueId });
  if (result.error || !result.data) throw new Error(result.error?.message || 'The entry could not be withdrawn.');
}
