/**
 * Reads and writes the fund close through the public GraphQL schema, with the dates the page
 * reads at. Every figure, stage and break comes back worked out by the platform (`fundRecBoard`,
 * `fundRecClose`); the writes record the person's decisions on the close's own records.
 */
import type { SurfaceFigures, SurfaceHost } from '@tapestrai/surface-sdk';
import type { AdjustmentSide, CashRec, CashRule, CashRuleKind, FundRec, FundRecBoardView, FundRecClose, RecItem } from './types';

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
export function recFigures(rec: FundRec, cash: CashRec | null): SurfaceFigures {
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
  if (cash) {
    figures.cashTied = { label: 'Cash ties', value: cash.summary.tied };
    figures.cashResidual = { label: 'Cash residual', value: cash.summary.residual };
    figures.cashOpenFlows = { label: 'Unmatched cash flows', value: cash.summary.openFlowCount };
    figures.cashOpenTxns = { label: 'Unmatched bank transactions', value: cash.summary.openTxnCount };
  }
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

export async function setSignoff(ctx: WriteContext, value: string): Promise<void> {
  const closeId = await ensureClose(ctx);
  await update(ctx.host, closeId, { CLOSE_SIGNOFF: value }, ctx.asOfDate);
}

/** Marks the close certified on its records and returns the close record's id. The caller then records the certification. */
export async function certify(ctx: WriteContext): Promise<string> {
  const closeId = await ensureClose(ctx);
  await update(ctx.host, closeId, {
    CLOSE_CERTIFIED_AT: ctx.asOfDate,
    CLOSE_CERTIFIED_NAV: String(ctx.rec.navProposed ?? ctx.rec.navReported ?? ''),
  }, ctx.asOfDate);
  if (ctx.rec.statementId) await update(ctx.host, ctx.rec.statementId, { STATEMENT_CERTIFIED: 'true' }, ctx.asOfDate);
  return closeId;
}

export async function reopen(ctx: WriteContext): Promise<void> {
  if (ctx.rec.closeEntityId) await update(ctx.host, ctx.rec.closeEntityId, { CLOSE_CERTIFIED_AT: '' }, ctx.asOfDate);
  if (ctx.rec.statementId) await update(ctx.host, ctx.rec.statementId, { STATEMENT_CERTIFIED: 'false' }, ctx.asOfDate);
}

// ---- Cash matching writes ----

function owned(rec: CashRec, input: Record<string, unknown>): Record<string, unknown> {
  if (!rec.clientId) throw new Error('This fund has no client, so the pair cannot be saved');
  return { ...input, clientId: rec.clientId };
}

/** Write the preference order. Default rules are saved onto the fund the first time they change. */
export async function saveCashRules(host: SurfaceHost, rec: CashRec, next: CashRule[], asOfDate: string): Promise<void> {
  const fresh = rec.rules.some((rule) => !rule.persisted);
  if (fresh) {
    for (const rule of next) {
      await create(host, owned(rec, {
        entityCode: `${rec.fundCode}-RULE-${rule.kind}`,
        entityName: rule.name,
        domainCode: 'CASH_MATCH_RULE',
        templateCode: 'CASH_MATCH_RULE_STANDARD',
        description: rule.name,
        attributes: {
          RULE_KIND: rule.kind,
          RULE_PRIORITY: String(rule.priority),
          RULE_ENABLED: rule.enabled ? 'true' : 'false',
          RULE_DATE_DAYS: String(rule.dateDays),
          RULE_AMOUNT_TOLERANCE: String(rule.amountTolerance),
          RULE_MAX_ITEMS: String(rule.maxItems),
        },
        parentRelationships: [{
          parentEntityId: rec.fundId,
          childEntityId: rec.fundId,
          relationshipType: 'Match rule of fund',
          relationshipCode: 'FUND_CASH_RULE',
          isPrimary: true,
          validFrom: asOfDate,
        }],
      }));
    }
    return;
  }
  for (const rule of next) {
    const prev = rec.rules.find((item) => item.id === rule.id);
    if (!prev) continue;
    const attributes: Record<string, string> = {};
    if (prev.enabled !== rule.enabled) attributes.RULE_ENABLED = rule.enabled ? 'true' : 'false';
    if (prev.priority !== rule.priority) attributes.RULE_PRIORITY = String(rule.priority);
    if (Object.keys(attributes).length) await update(host, rule.id, attributes, asOfDate);
  }
}

/** The rules with one moved up or down, renumbered by tens. */
export function moveCashRule(rules: CashRule[], ruleId: string, direction: -1 | 1): CashRule[] {
  const ordered = [...rules].sort((left, right) => left.priority - right.priority || left.name.localeCompare(right.name));
  const index = ordered.findIndex((rule) => rule.id === ruleId);
  const swap = index + direction;
  if (index < 0 || swap < 0 || swap >= ordered.length) return ordered;
  const next = ordered.slice();
  const [row] = next.splice(index, 1);
  next.splice(swap, 0, row);
  return next.map((rule, place) => ({ ...rule, priority: (place + 1) * 10 }));
}

/** Approve a proposed pair, or pair the selected cash flows to one bank transaction by hand. */
export async function saveCashMatch(
  host: SurfaceHost,
  rec: CashRec,
  bankTxnId: string,
  flowIds: string[],
  kind: CashRuleKind,
  confidence: number,
  variance: number,
  asOfDate: string,
): Promise<void> {
  const txn = rec.transactions.find((row) => row.id === bankTxnId);
  if (!txn || !flowIds.length) throw new Error('Choose a bank transaction and at least one cash flow');
  await create(host, owned(rec, {
    entityCode: `${rec.fundCode}-MATCH-${periodStamp(rec.periodEnd)}-${txn.code}-${Date.now().toString(36)}`,
    entityName: txn.description || txn.code,
    domainCode: 'CASH_MATCH',
    templateCode: 'CASH_MATCH_STANDARD',
    description: `${flowIds.length} positional cash flow${flowIds.length === 1 ? '' : 's'} paired to ${txn.description || 'a bank transaction'}.`,
    attributes: {
      MATCH_RULE: kind,
      MATCH_STATUS: 'APPROVED',
      MATCH_CONFIDENCE: String(confidence),
      MATCH_VARIANCE: String(variance),
      MATCH_PERIOD_END: rec.periodEnd,
    },
    childRelationships: [bankTxnId, ...flowIds].map((childId, index) => ({
      parentEntityId: rec.fundId,
      childEntityId: childId,
      relationshipType: index === 0 ? 'Match to bank transaction' : 'Match to cash flow',
      relationshipCode: index === 0 ? 'MATCH_BANK_TXN' : 'MATCH_CASHFLOW',
      isPrimary: true,
      validFrom: asOfDate,
    })),
  }));
}

export async function unmatchCash(host: SurfaceHost, matchId: string, asOfDate: string): Promise<void> {
  await update(host, matchId, {}, asOfDate, false);
}

export async function saveCashAdjustment(
  host: SurfaceHost,
  rec: CashRec,
  amount: number,
  side: AdjustmentSide,
  reason: string,
  asOfDate: string,
): Promise<void> {
  const trimmed = reason.trim();
  if (!Number.isFinite(amount) || amount === 0) throw new Error('Enter an adjustment amount');
  if (!trimmed) throw new Error('Enter a reason for the adjustment');
  await create(host, owned(rec, {
    entityCode: `${rec.fundCode}-CASH-ADJ-${periodStamp(rec.periodEnd)}-${Date.now().toString(36)}`,
    entityName: trimmed.slice(0, 80),
    domainCode: 'CASH_ADJUSTMENT',
    templateCode: 'CASH_ADJUSTMENT_STANDARD',
    description: trimmed,
    attributes: {
      ADJ_AMOUNT: String(amount),
      ADJ_SIDE: side,
      ADJ_REASON: trimmed,
      ADJ_PERIOD_END: rec.periodEnd,
      ADJ_STATUS: 'POSTED',
    },
    childRelationships: [{
      parentEntityId: rec.fundId,
      childEntityId: rec.fundId,
      relationshipType: 'Adjustment of fund',
      relationshipCode: 'ADJUSTMENT_FUND',
      isPrimary: true,
      validFrom: asOfDate,
    }],
  }));
}

// ---- The model's reading of a period ----

export type InsightSeverity = 'info' | 'watch' | 'break';
export interface RecInsight {
  title: string;
  detail: string;
  severity: InsightSeverity;
}

/**
 * The model's further points on one period, beyond the rules (POST /api/fund-rec/insights). The
 * route reads the close itself, at these dates, so the model sees what the page shows.
 */
export async function loadInsights(
  host: SurfaceHost,
  input: { fundId: string; periodEnd: string; asOfDate: string; knowledgeDate?: string | null; driftThresholdPct: number },
  signal?: AbortSignal,
): Promise<RecInsight[]> {
  const body = await host.post<{ points?: RecInsight[] }>('/api/fund-rec/insights', input, { signal });
  return Array.isArray(body.points) ? body.points : [];
}
