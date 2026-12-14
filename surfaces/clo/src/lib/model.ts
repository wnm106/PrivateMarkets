/**
 * The CLO's model portfolio while it warehouses, as the `cloModel` query returns it
 * (packages/graphql/src/lib/clo-model.ts and clo-model-store.ts), and the two writes that
 * reshape it (`cloReshapeModel`, `cloSaveModelBaseline`). Every test value is the compliance
 * engine's; every other figure is worked out on the server. The surface only arranges them.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { Metric } from './data';
import { knowledgeArg } from './data';

export type SetKey = 'model' | 'blended' | 'filled';
export const SET_KEYS: SetKey[] = ['model', 'blended', 'filled'];
export const SET_LABEL: Record<SetKey, string> = { model: 'Model', blended: 'Blended', filled: 'Filled' };
export const SET_MEANING: Record<SetKey, string> = {
  model: 'The active targets alone, each at its target par and target price.',
  blended: 'What is filled, plus the rest of each active target bought at today’s price.',
  filled: 'What is booked: the CLO’s positions and its warehouse fund’s.',
};

export type RowState = 'OPEN' | 'PARTIAL' | 'FILLED' | 'OVER' | 'UNPLANNED' | 'DROPPED';

export interface SecurityFacts {
  securityId: string; name: string; issuerId: string | null; issuer: string; industry: string | null; obligorGroup: string | null;
  ratingMoodys: string | null; factor: number | null; ccc: boolean; spreadBps: number | null; fixedRate: boolean;
  maturity: string | null; lien: string | null; currentPrice: number | null; priceSource: 'CURRENT_PRICE' | 'CLO_OFFER_PRICE' | null;
}

export interface FillRef { positionId: string; fundId: string; par: number; cost: number | null; tradeDate: string | null; unsettled: boolean; inWarehouseFund: boolean }

export interface TargetRow {
  key: string; targetId: string | null; securityId: string; state: RowState;
  targetPar: number; targetPrice: number | null; maxPrice: number | null; priority: number | null; reason: string | null; note: string | null;
  filledPar: number; fillPrice: number | null; fills: number; unsettledPar: number; inWarehouseFundPar: number; remainingPar: number;
  currentPrice: number | null; costDrift: number | null; priceDrift: number | null; aboveMax: boolean; progressPct: number | null;
  fillList: FillRef[];
}

export interface SetPosition { securityId: string; par: number; price: number | null; source: 'FILL' | 'REMAINING' | 'TARGET' }
export type BucketedPosition = SetPosition & { buckets: Record<SplitDimension, string> };
export type SplitDimension = 'industry' | 'rating' | 'maturity' | 'price' | 'spread';
export interface Bucket { key: string; label: string; par: number; pct: number }
export interface SetFigures {
  par: number; cost: number; count: number; obligors: number; weightedPrice: number | null; weightedSpreadBps: number | null; parBuild: number;
  splits: Array<{ dimension: SplitDimension; buckets: Bucket[] }>;
}

export interface SetTest { value: number | null; limit: number | null; status: string; cushion: number | null; cushionPct: number | null; numerator: number | null; denominator: number | null }
export interface EngineTest { ruleCode: string; ruleName: string; group: string | null; value: number | null; limit: number | null; status: string }
export interface TestAcross {
  ruleCode: string; ruleName: string; category: string; metric: Metric | null; rank: number | null; group: string | null;
  direction: 'MAX' | 'MIN'; unit: string | null; model: SetTest | null; blended: SetTest | null; filled: SetTest | null;
  drift: number | null; slipping: boolean; filledInformational: boolean;
}
export interface KpiAcross {
  metric: Metric; rank: number | null; ruleCode: string; ruleName: string; direction: 'MAX' | 'MIN'; limit: number | null;
  model: number | null; blended: number | null; filled: number | null; drift: number | null; blendedCushion: number | null;
  status: Record<SetKey, string | null>;
}
export interface SplitDrift { dimension: SplitDimension; buckets: Array<{ key: string; label: string; modelPct: number; blendedPct: number; filledPct: number; driftPts: number }> }
export interface ModelBaseline { id: string; label: string; knownAt: string | null; asOf: string | null }

export interface CloModel {
  fundId: string; fundName: string | null; asOfDate: string; knowledgeDate: string; phase: string | null;
  beforeClosing: boolean; readOnly: boolean;
  model: { id: string; code: string; name: string; status: string | null; targetPar: number | null; opened: string | null; note: string | null } | null;
  baselines: ModelBaseline[]; baseline: ModelBaseline | null;
  warehouseFunds: Array<{ id: string; name: string }>;
  securities: SecurityFacts[];
  rows: TargetRow[];
  totals: {
    modelPar: number; targetPar: number | null; filledPar: number; unplannedPar: number; remainingPar: number; progressPct: number | null;
    costDrift: number; priceDrift: number; activeTargets: number; droppedTargets: number; openTargets: number; unsettledPar: number; unpriced: number;
  };
  sets: Record<SetKey, { key: SetKey; tests: EngineTest[]; figures: SetFigures; legs: number; error: string | null; positions: BucketedPosition[] }>;
  tests: TestAcross[];
  kpis: KpiAcross[];
  drift: SplitDrift[];
  errors: string[];
}

/** Attributes the Model tab binds values to: right-click opens their sources. */
export const MODEL_ATTR = {
  targetPar: 'TARGET_PAR', targetPrice: 'TARGET_PRICE', maxPrice: 'TARGET_MAX_PRICE', status: 'TARGET_STATUS', reason: 'TARGET_CHANGE_REASON',
  note: 'TARGET_NOTE', priority: 'TARGET_PRIORITY', modelName: 'MODEL_NAME', modelPar: 'MODEL_TARGET_PAR', modelStatus: 'MODEL_STATUS',
  baselineLabel: 'BASELINE_LABEL', baselineKnown: 'BASELINE_KNOWN_AT', currentPrice: 'CURRENT_PRICE', offerPrice: 'CLO_OFFER_PRICE',
  cost: 'COST_BASIS_PRICE', par: 'FUNDED_PAR_AMOUNT', tradeDate: 'TRADE_DATE',
} as const;

export const REASONS: Array<{ code: string; label: string }> = [
  { code: 'PRICE_MOVED', label: 'Price moved' }, { code: 'FILLED', label: 'Filled' }, { code: 'SUBSTITUTION', label: 'Substitution' },
  { code: 'RATING_CHANGE', label: 'Rating change' }, { code: 'RISK_VIEW', label: 'Risk view' }, { code: 'REBALANCE', label: 'Rebalance' },
  { code: 'OTHER', label: 'Other' },
];
export const reasonLabel = (code: string | null) => REASONS.find((r) => r.code === code)?.label ?? (code === 'INITIAL' ? 'Initial model' : code);

const MODEL = `query CloModel($fundId: ID!, $baselineId: ID, $asOfDate: Date, $knowledgeDate: DateTime) { cloModel(fundId: $fundId, baselineId: $baselineId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const RESHAPE = `mutation CloReshapeModel($fundId: ID!, $changes: JSON!, $effectiveDate: Date!, $reason: String!, $reasonCode: String) {
  cloReshapeModel(fundId: $fundId, changes: $changes, effectiveDate: $effectiveDate, reason: $reason, reasonCode: $reasonCode)
}`;
const BASELINE = `mutation CloSaveModelBaseline($fundId: ID!, $label: String!, $asOfDate: Date!) { cloSaveModelBaseline(fundId: $fundId, label: $label, asOfDate: $asOfDate) }`;

export async function loadModel(host: SurfaceHost, fundId: string, baselineId: string | null): Promise<{ model: CloModel | null; error: string | null }> {
  const r = await host.query<{ cloModel: CloModel }>(MODEL, { fundId, baselineId, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { model: null, error: r.error.message };
  return r.data?.cloModel ? { model: r.data.cloModel, error: null } : { model: null, error: 'Nothing came back.' };
}

export interface TargetChange { targetId?: string; securityId?: string; name?: string; par?: number; price?: number; maxPrice?: number; status?: 'ACTIVE' | 'DROPPED' }

export async function reshapeModel(host: SurfaceHost, args: { fundId: string; changes: TargetChange[]; effectiveDate: string; reason: string; reasonCode: string }): Promise<{ error: string | null }> {
  const r = await host.mutate<{ cloReshapeModel: unknown }>(RESHAPE, args);
  return { error: r.error ? r.error.message : r.data?.cloReshapeModel ? null : 'Nothing came back.' };
}

export async function saveBaseline(host: SurfaceHost, args: { fundId: string; label: string; asOfDate: string }): Promise<{ error: string | null }> {
  const r = await host.mutate<{ cloSaveModelBaseline: unknown }>(BASELINE, args);
  return { error: r.error ? r.error.message : r.data?.cloSaveModelBaseline ? null : 'Nothing came back.' };
}

export const STATE_LABEL: Record<RowState, string> = { OPEN: 'Open', PARTIAL: 'Partly filled', FILLED: 'Filled', OVER: 'Over target', UNPLANNED: 'Not in model', DROPPED: 'Dropped' };

export const SPLIT_LABEL: Record<SplitDimension, string> = { industry: 'Industry', rating: 'Moody’s rating', maturity: 'Maturity year', price: 'Price', spread: 'Spread' };

/** The positions of one set in one bucket of one split, largest first, as the server bucketed them. */
export function bucketMembers(m: CloModel, set: SetKey, dimension: SplitDimension, key: string): BucketedPosition[] {
  return m.sets[set].positions.filter((p) => p.buckets[dimension] === key).sort((a, b) => b.par - a.par);
}
