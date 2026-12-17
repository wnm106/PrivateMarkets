/**
 * Loads a CLO's model portfolio for `cloModel`: the model's targets, the fills against them and
 * the three sets (Filled, Blended, Model), each scored by the compliance engine.
 *
 *   Filled   the CLO's booked book, plus fills booked in its warehouse fund (CLO_WAREHOUSE_FUND)
 *            as pro forma legs. With no warehouse fills it is the book's own snapshot.
 *   Blended  Filled, plus a buy of each active target's remaining par at today's price
 *            (ComplianceEngine.proformaSnapshot).
 *   Model    the active targets alone, at target par and target price, with the fund's holdings
 *            left out (ComplianceEngine.proformaSnapshotAlone).
 *
 * The book, its tests and its terms come from clo-book-store (bookAt), so the CLO tabs and the
 * Model tab read one result. Every read takes the caller's As Of and Knowledge dates. A baseline
 * reads the model's targets as they were known at the baseline's moment; fills and prices stay
 * at the caller's dates, so drift against a baseline is the plan then against the book now.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, loadEntities, numeric, read, text, type Def, type ValueRow } from './fund-surface';
import { defsFor, inChunks, neighbours, values } from './performance-store';
import { ComplianceEngine } from './compliance-engine';
import type { NormalizedProformaLeg } from './compliance-capacity';
import { industryLabel, industryLabels } from './industry';
import { ATTR, bookAt, ruleShapes, type Vehicle } from './clo-book-store';
import { toTests, type EngineLine, type Test } from './clo-book';
import {
  bucketedPositions, kpisAcross, modelSets, setFigures, splitDrift, testsAcross,
  type Fill, type KpiAcross, type Leg, type ModelSets, type ModelTarget, type SecurityFacts, type SetFigures, type SetKey,
  type SplitDrift, type TestAcross,
} from './clo-model';

const REL = {
  modelFund: ['MODEL_FUND'],
  targetModel: ['TARGET_MODEL'],
  targetSecurity: ['TARGET_SECURITY'],
  baselineModel: ['BASELINE_MODEL'],
  warehouseFund: ['CLO_WAREHOUSE_FUND'],
  positionFund: ['POSITION_FUND'],
  positionSecurity: ['POSITION_SECURITY', 'SECURITY_POSITION'],
  securityIssuer: ['SECURITY_ISSUER', 'ISSUER_SECURITY'],
} as const;

export const MODEL_ATTR = {
  model: { name: 'MODEL_NAME', targetPar: 'MODEL_TARGET_PAR', status: 'MODEL_STATUS', opened: 'MODEL_OPENED_DATE', note: 'MODEL_NOTE' },
  target: {
    par: 'TARGET_PAR', price: 'TARGET_PRICE', maxPrice: 'TARGET_MAX_PRICE', status: 'TARGET_STATUS', priority: 'TARGET_PRIORITY',
    reason: 'TARGET_CHANGE_REASON', note: 'TARGET_NOTE',
  },
  baseline: { label: 'BASELINE_LABEL', knownAt: 'BASELINE_KNOWN_AT', asOf: 'BASELINE_AS_OF' },
  position: { cost: 'COST_BASIS_PRICE', tradeDate: 'TRADE_DATE', unsettled: 'CLO_IS_UNSETTLED' },
  security: { currentPrice: 'CURRENT_PRICE' },
  transaction: { targetPar: 'CLO_TARGET_INITIAL_PAR' },
} as const;

const day = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const truthy = (row: ValueRow | undefined) => /^(true|t|1|yes)$/i.test(text(row));
const first = (pairs: Array<{ from: string; to: string }>) => {
  const map = new Map<string, string>();
  for (const pair of pairs) if (!map.has(pair.from)) map.set(pair.from, pair.to);
  return map;
};

export interface ModelBaseline { id: string; label: string; knownAt: string | null; asOf: string | null }

export interface SetScore { key: SetKey; tests: Test[]; figures: SetFigures; legs: number; error: string | null; positions: ReturnType<typeof bucketedPositions> }

export interface CloModel {
  fundId: string;
  fundName: string | null;
  asOfDate: string;
  knowledgeDate: string;
  phase: string | null;
  /** Before the closing date: coverage tests on Filled read a part-built book. */
  beforeClosing: boolean;
  /** After the effective date the model is history: shown, not reshaped. */
  readOnly: boolean;
  model: { id: string; code: string; name: string; status: string | null; targetPar: number | null; opened: string | null; note: string | null } | null;
  baselines: ModelBaseline[];
  /** The baseline the targets were read at, when one was asked for. */
  baseline: ModelBaseline | null;
  warehouseFunds: Array<{ id: string; name: string }>;
  securities: SecurityFacts[];
  rows: ModelSets['rows'];
  totals: ModelSets['totals'];
  sets: Record<SetKey, SetScore>;
  tests: TestAcross[];
  kpis: KpiAcross[];
  drift: SplitDrift[];
  errors: string[];
}

/** Every POSITION attribute: a warehouse fill's leg carries the position's own values. */
async function positionAttributeCodes(supabase: SupabaseClient): Promise<string[]> {
  const { data, error } = await supabase.from('attribute_register').select('attribute_code').eq('domain_code', 'POSITION');
  if (error) throw new Error(error.message);
  return ((data || []) as Array<{ attribute_code: string }>).map((r) => r.attribute_code);
}

const toEngineLegs = (legs: Leg[]): NormalizedProformaLeg[] => legs.map((l) => ({ security_id: l.security_id, security_code: null, par: l.par, attributes: l.attributes }));

async function score(run: () => Promise<unknown[]>): Promise<{ lines: EngineLine[]; error: string | null }> {
  try {
    return { lines: (await run()) as EngineLine[], error: null };
  } catch (error: any) {
    return { lines: [], error: error?.message || String(error) };
  }
}

export async function loadCloModel(
  supabase: SupabaseClient,
  args: { fundId: string; asOfDate?: string | null; knowledgeDate?: string | null; baselineId?: string | null },
): Promise<CloModel> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const errors: string[] = [];

  // The book the CLO tabs draw, scored at the same dates.
  const { vehicles } = await bookAt(supabase, [args.fundId], asOf, knowledge);
  const vehicle: Vehicle | undefined = vehicles[0];
  const empty = (key: SetKey): SetScore => ({ key, tests: [], figures: setFigures([], new Map()), legs: 0, error: null, positions: [] });
  const base: CloModel = {
    fundId: args.fundId, fundName: vehicle?.name ?? null, asOfDate: asOf, knowledgeDate: knowledge,
    phase: vehicle?.phase ?? null, beforeClosing: false, readOnly: false,
    model: null, baselines: [], baseline: null, warehouseFunds: [], securities: [],
    rows: [], totals: modelSets([], [], new Map(), { benchmarkPct: null, periodsPerYear: 4, targetPar: null }).totals,
    sets: { filled: empty('filled'), blended: empty('blended'), model: empty('model') },
    tests: [], kpis: [], drift: [], errors,
  };
  if (!vehicle) return { ...base, errors: ['This fund has no CLO transaction.'] };
  const termText = (code: string) => vehicle.terms.find((t) => t.code === code)?.value ?? null;
  const termNum = (code: string) => vehicle.terms.find((t) => t.code === code)?.numeric ?? null;
  const closing = day(termText('CLO_CLOSING_DATE'));
  const effective = day(termText('CLO_EFFECTIVE_DATE'));
  base.beforeClosing = Boolean(closing && asOf < closing);
  base.readOnly = Boolean(effective && asOf >= effective);

  // The live model: one per CLO. More than one is reported, and the newest opened is read.
  const modelIds = (await neighbours(supabase, REL.modelFund, [args.fundId], ...tie)).map((p) => p.to);
  if (!modelIds.length) return { ...base, errors: ['This CLO has no model portfolio.'] };
  const modelDefs = await defsFor(supabase, [...Object.values(MODEL_ATTR.model), ...Object.values(MODEL_ATTR.baseline)]);
  const modelValues = await values(supabase, modelIds, modelDefs, ...tie);
  const mv = (id: string, code: string) => read(modelValues, id, modelDefs.get(code));
  const models = modelIds.map((id) => ({ id, status: text(mv(id, MODEL_ATTR.model.status)) || null, opened: day(text(mv(id, MODEL_ATTR.model.opened))) }))
    .sort((a, b) => Number(b.status === 'LIVE') - Number(a.status === 'LIVE') || (b.opened || '').localeCompare(a.opened || ''));
  if (models.length > 1) errors.push(`This CLO has ${models.length} models; the ${models[0].status === 'LIVE' ? 'live' : 'newest'} one is shown.`);
  const modelId = models[0].id;

  // Baselines: a label on a moment the model was known at.
  const baselineIds = (await neighbours(supabase, REL.baselineModel, [modelId], ...tie)).map((p) => p.to);
  const baselineValues = await values(supabase, baselineIds, modelDefs, ...tie);
  const bv = (id: string, code: string) => read(baselineValues, id, modelDefs.get(code));
  const nameRows = await loadEntities(supabase, [args.fundId, modelId, ...baselineIds]);
  const names = new Map(nameRows.map((r) => [r.id, r]));
  const baselines: ModelBaseline[] = baselineIds.map((id) => ({
    id, label: text(bv(id, MODEL_ATTR.baseline.label)) || names.get(id)?.entity_name || id,
    knownAt: text(bv(id, MODEL_ATTR.baseline.knownAt)) || null, asOf: day(text(bv(id, MODEL_ATTR.baseline.asOf))),
  })).sort((a, b) => (a.knownAt || '').localeCompare(b.knownAt || ''));
  const baseline = args.baselineId ? baselines.find((b) => b.id === args.baselineId) ?? null : null;
  if (args.baselineId && !baseline) errors.push('That baseline is not on this model; the current model is shown.');
  if (baseline && !baseline.knownAt) errors.push(`Baseline "${baseline.label}" has no moment; the current model is shown.`);
  // The targets as they were known at the baseline's moment, else at the caller's.
  const targetTie = [baseline?.asOf ?? asOf, baseline?.knownAt ? knowledgeInstant(baseline.knownAt) : knowledge] as const;

  // Targets and their securities.
  const targetIds = (await neighbours(supabase, REL.targetModel, [modelId], ...targetTie)).map((p) => p.to);
  const targetSecurity = first(await neighbours(supabase, REL.targetSecurity, targetIds, ...targetTie));
  const targetDefs = await defsFor(supabase, Object.values(MODEL_ATTR.target));
  const targetValues = await values(supabase, targetIds, targetDefs, ...targetTie);
  const tv = (id: string, code: string) => read(targetValues, id, targetDefs.get(code));
  const targets: ModelTarget[] = targetIds.flatMap((id): ModelTarget[] => {
    const securityId = targetSecurity.get(id);
    if (!securityId) { errors.push(`Target ${names.get(id)?.entity_code || id} names no security.`); return []; }
    return [{
      targetId: id, securityId,
      par: numeric(tv(id, MODEL_ATTR.target.par)) ?? 0,
      price: numeric(tv(id, MODEL_ATTR.target.price)),
      maxPrice: numeric(tv(id, MODEL_ATTR.target.maxPrice)),
      status: text(tv(id, MODEL_ATTR.target.status)) === 'DROPPED' ? 'DROPPED' : 'ACTIVE',
      priority: numeric(tv(id, MODEL_ATTR.target.priority)),
      reason: text(tv(id, MODEL_ATTR.target.reason)) || null,
      note: text(tv(id, MODEL_ATTR.target.note)) || null,
    }];
  });

  // Fills: the CLO's own book, and the positions of its warehouse funds.
  const warehouseIds = (await neighbours(supabase, REL.warehouseFund, [args.fundId], ...tie)).map((p) => p.to);
  const whPositionPairs = await neighbours(supabase, REL.positionFund, warehouseIds, ...tie);
  const whFundOf = first(whPositionPairs.map((p) => ({ from: p.to, to: p.from })));
  const whPositionIds = [...whFundOf.keys()];
  const whSecurityOf = first(await neighbours(supabase, REL.positionSecurity, whPositionIds, ...tie));
  const bookPositionIds = vehicle.holdings.map((h) => h.positionId);
  const positionCodes = await positionAttributeCodes(supabase);
  const positionDefs = await defsFor(supabase, [...new Set([...positionCodes, ...Object.values(MODEL_ATTR.position)])]);
  const posValues = await values(supabase, [...bookPositionIds, ...whPositionIds], positionDefs, ...tie);
  const pv = (id: string, code: string) => read(posValues, id, positionDefs.get(code));
  const fillOf = (positionId: string, fundId: string, securityId: string | null, par: number, inWarehouseFund: boolean): Fill => {
    const attributes: Record<string, string> = {};
    if (inWarehouseFund) for (const code of positionCodes) { const t = text(pv(positionId, code)); if (t !== '') attributes[code] = t; }
    return {
      positionId, fundId, inWarehouseFund, securityId, par,
      cost: numeric(pv(positionId, MODEL_ATTR.position.cost)),
      mark: numeric(pv(positionId, ATTR.position.price)),
      tradeDate: day(text(pv(positionId, MODEL_ATTR.position.tradeDate))),
      unsettled: truthy(pv(positionId, MODEL_ATTR.position.unsettled)),
      attributes,
    };
  };
  const fills: Fill[] = [
    ...vehicle.holdings.map((h) => fillOf(h.positionId, args.fundId, h.securityId, h.par, false)),
    ...whPositionIds.flatMap((pid) => {
      // Hypothetical positions are pre-trade scenarios, not fills.
      if (truthy(pv(pid, ATTR.position.hypothetical))) return [];
      const par = numeric(pv(pid, ATTR.position.par)) ?? 0;
      return par > 0 ? [fillOf(pid, whFundOf.get(pid)!, whSecurityOf.get(pid) ?? null, par, true)] : [];
    }),
  ];

  // What each security looks like, for targets and fills alike.
  const securityIds = [...new Set([...targets.map((t) => t.securityId), ...fills.map((f) => f.securityId).filter((s): s is string => Boolean(s))])];
  const issuerOf = first(await neighbours(supabase, REL.securityIssuer, securityIds, ...tie));
  const issuerIds = [...new Set(issuerOf.values())];
  const secDefs = await defsFor(supabase, [...Object.values(ATTR.security), ...Object.values(ATTR.issuer), MODEL_ATTR.security.currentPrice]);
  const pick = (codes: readonly string[]) => new Map(codes.map((c) => [c, secDefs.get(c)]).filter((e): e is [string, Def] => Boolean(e[1])));
  const [secValues, issValues, secNames, industries] = await Promise.all([
    values(supabase, securityIds, pick([...Object.values(ATTR.security), MODEL_ATTR.security.currentPrice]), ...tie),
    values(supabase, issuerIds, pick(Object.values(ATTR.issuer)), ...tie),
    inChunks([...securityIds, ...issuerIds, ...warehouseIds], 500, (chunk) => loadEntities(supabase, chunk)),
    industryLabels(supabase),
  ]);
  const nameOf = new Map(secNames.map((r) => [r.id, r.entity_name]));
  const sv = (id: string, code: string) => read(secValues, id, secDefs.get(code));
  const iv = (id: string | null, code: string) => (id ? read(issValues, id, secDefs.get(code)) : undefined);
  const facts = new Map<string, SecurityFacts>(securityIds.map((sid) => {
    const iid = issuerOf.get(sid) ?? null;
    const current = numeric(sv(sid, MODEL_ATTR.security.currentPrice));
    const offer = numeric(sv(sid, ATTR.security.offerPrice));
    return [sid, {
      securityId: sid, name: nameOf.get(sid) || sid, issuerId: iid, issuer: iid ? nameOf.get(iid) || '' : '',
      industry: industryLabel(industries, text(iv(iid, ATTR.issuer.industry))), obligorGroup: text(iv(iid, ATTR.issuer.obligorGroup)) || null,
      ratingMoodys: text(sv(sid, ATTR.security.moodys)) || null, factor: numeric(sv(sid, ATTR.security.factor)),
      ccc: truthy(sv(sid, ATTR.security.ccc)), spreadBps: numeric(sv(sid, ATTR.security.spread)), fixedRate: truthy(sv(sid, ATTR.security.fixedRate)),
      maturity: day(text(sv(sid, ATTR.security.maturity))), lien: text(sv(sid, ATTR.security.lien)) || null,
      currentPrice: current ?? offer, priceSource: current != null ? 'CURRENT_PRICE' : offer != null ? 'CLO_OFFER_PRICE' : null,
    }];
  }));

  const terms = { benchmarkPct: vehicle.benchmarkPct, periodsPerYear: vehicle.periodsPerYear, targetPar: termNum(MODEL_ATTR.transaction.targetPar) };
  const built = modelSets(targets, fills, facts, terms);

  // Score the three sets at the caller's dates. Filled with no warehouse fills is the book itself.
  const engine = new ComplianceEngine(supabase);
  const ask = { anchorEntityId: args.fundId, asOfDate: asOf, knowledgeDate: knowledge };
  const [filled, blended, model] = await Promise.all([
    built.legs.filled.length
      ? score(() => engine.proformaSnapshot({ ...ask, legs: toEngineLegs(built.legs.filled) }))
      : Promise.resolve({ lines: [] as EngineLine[], error: null as string | null }),
    score(() => engine.proformaSnapshot({ ...ask, legs: toEngineLegs(built.legs.blended) })),
    built.legs.model.length
      ? score(() => engine.proformaSnapshotAlone({ ...ask, legs: toEngineLegs(built.legs.model) }))
      : Promise.resolve({ lines: [] as EngineLine[], error: 'The model has no active targets.' }),
  ]);
  const ruleCodes = [...new Set([...vehicle.tests.map((t) => t.ruleCode), ...[filled, blended, model].flatMap((s) => s.lines.map((l) => l.ruleCode))])];
  const shapes = await ruleShapes(supabase, ruleCodes, asOf);
  const testsOf: Record<SetKey, Test[]> = {
    filled: built.legs.filled.length ? toTests(filled.lines, shapes) : vehicle.tests,
    blended: toTests(blended.lines, shapes),
    model: toTests(model.lines, shapes),
  };
  const errorOf: Record<SetKey, string | null> = { filled: filled.error, blended: blended.error, model: model.error };
  for (const key of ['model', 'blended', 'filled'] as SetKey[]) if (errorOf[key]) errors.push(`${key[0].toUpperCase()}${key.slice(1)}: ${errorOf[key]}`);
  errors.push(...vehicle.errors);

  const figures: Record<SetKey, SetFigures> = {
    filled: setFigures(built.positions.filled, facts),
    blended: setFigures(built.positions.blended, facts),
    model: setFigures(built.positions.model, facts),
  };
  const across = testsAcross(testsOf, base.beforeClosing);
  const modelName = names.get(modelId);
  return {
    ...base,
    model: {
      id: modelId, code: modelName?.entity_code || modelId,
      name: text(mv(modelId, MODEL_ATTR.model.name)) || modelName?.entity_name || modelId,
      status: models[0].status, targetPar: numeric(mv(modelId, MODEL_ATTR.model.targetPar)),
      opened: models[0].opened, note: text(mv(modelId, MODEL_ATTR.model.note)) || null,
    },
    baselines, baseline: baseline?.knownAt ? baseline : null,
    warehouseFunds: warehouseIds.map((id) => ({ id, name: nameOf.get(id) || id })),
    securities: [...facts.values()],
    rows: built.rows,
    totals: built.totals,
    sets: {
      filled: { key: 'filled', tests: testsOf.filled, figures: figures.filled, legs: built.legs.filled.length, error: errorOf.filled, positions: bucketedPositions(built.positions.filled, facts) },
      blended: { key: 'blended', tests: testsOf.blended, figures: figures.blended, legs: built.legs.blended.length, error: errorOf.blended, positions: bucketedPositions(built.positions.blended, facts) },
      model: { key: 'model', tests: testsOf.model, figures: figures.model, legs: built.legs.model.length, error: errorOf.model, positions: bucketedPositions(built.positions.model, facts) },
    },
    tests: across,
    kpis: kpisAcross(across),
    drift: splitDrift(figures.model, figures.blended, figures.filled),
    errors,
  };
}

// ---------------------------------------------------------------------------
// Reshaping (public.clo_reshape_model, public.clo_save_model_baseline)
// ---------------------------------------------------------------------------

export interface TargetChange {
  /** An existing target; leave out to add the security as a new target. */
  targetId?: string | null;
  securityId?: string | null;
  /** The security's name, for a new target's record. */
  name?: string | null;
  par?: number | null;
  price?: number | null;
  maxPrice?: number | null;
  status?: 'ACTIVE' | 'DROPPED' | null;
}

export interface ReshapeResult { modelId: string; effective: string; reason: string; reasonCode: string; changed: number; added: number; targets: Array<{ targetId: string; added: boolean }> }

/** Applies target changes from a date with a reason, as new values; the model as it was stays readable at an earlier Known date. */
export async function reshapeCloModel(
  supabase: SupabaseClient,
  args: { fundId: string; changes: TargetChange[]; effectiveDate: string; reason: string; reasonCode?: string | null },
): Promise<ReshapeResult> {
  const reason = args.reason?.trim();
  if (!reason) throw new Error('Say why the model changes');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.effectiveDate || '')) throw new Error('Say from which date the change applies');
  if (!args.changes?.length) throw new Error('No change to make');
  const { data, error } = await supabase.rpc('clo_reshape_model', {
    p_fund_id: args.fundId, p_changes: args.changes, p_effective: args.effectiveDate, p_reason: reason, p_reason_code: args.reasonCode || 'OTHER',
  });
  if (error) throw new Error(error.message);
  return data as ReshapeResult;
}

/** Labels the model as known now, so its targets can be read later as they stand today. */
export async function saveCloModelBaseline(
  supabase: SupabaseClient,
  args: { fundId: string; label: string; asOfDate: string },
): Promise<{ baselineId: string; modelId: string; label: string; knownAt: string; asOf: string }> {
  const label = args.label?.trim();
  if (!label) throw new Error('Name the baseline');
  const { data, error } = await supabase.rpc('clo_save_model_baseline', { p_fund_id: args.fundId, p_label: label, p_as_of: args.asOfDate });
  if (error) throw new Error(error.message);
  return data as { baselineId: string; modelId: string; label: string; knownAt: string; asOf: string };
}
