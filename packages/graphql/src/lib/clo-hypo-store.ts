/**
 * Loads a CLO hypo for `cloHypo`: trades typed as a name and a signed par ("@BrightwaterTLB 5M",
 * "@CedarHealthTLA -3M") or as a max buy, turned into buys and sells and scored together as one
 * pro forma by the compliance engine, against the book scored with the same dates.
 *
 * Nothing is written. The engine adds the legs as ephemeral positions, scores every rule the CLO is
 * enrolled in, and removes them (compliance-engine.ts evaluateProforma). A max buy is the engine's
 * capacity solver run with the other trades already in the package (investmentCapacity).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { asOfDate, knowledgeInstant, loadEntities, numeric, read, text, type Def } from './fund-surface';
import { defsFor, inChunks, neighbours, values } from './performance-store';
import { ComplianceEngine } from './compliance-engine';
import { fetchEntitySearchHits } from './entity-search';
import { industryLabel, industryLabels } from './industry';
import { loadFundOverrides, overrideKey } from './portfolio-overrides';
import type { SnapshotRow } from './compliance-capacity';
import { ATTR, bookAt, day, first, ruleShapes, truthy, type Vehicle } from './clo-book-store';
import {
  expectedInterest, scoreOpportunity, yearsBetween,
  type MetricChange, type ProformaLineLite,
} from './clo-book';
import { matchRank, maxBuyPar, nameTokens, splitChange, type BookLine, type SplitRow } from './clo-hypo';

export interface HypoTradeInput {
  /** The caller's own id for the trade, echoed back so the screen can line results up. */
  key?: string | null;
  securityId?: string | null;
  /** What was typed after the @, when no security is chosen yet. */
  query?: string | null;
  /** Signed par: positive buys, negative sells. Ignored for a max buy. */
  par?: number | null;
  /** Buy as much as the tests allow, given the other trades. */
  max?: boolean | null;
  price?: number | null;
}

export interface HypoCandidate { securityId: string; name: string; issuer: string; held: boolean }

export interface HypoLeg {
  key: string | null; query: string | null; securityId: string | null; issuerId: string | null;
  name: string | null; issuer: string | null; industry: string | null;
  ratingMoodys: string | null; spreadBps: number | null; fixedRate: boolean; maturity: string | null; lifeYears: number | null;
  side: 'BUY' | 'SELL' | null;
  /** Signed par as scored: positive buys, negative sells. Null until a max buy is sized. */
  par: number | null;
  max: boolean;
  /** What a max buy is held by: the test that binds it. */
  binding: string | null;
  price: number | null; priceSource: 'QUOTED' | 'HELD' | 'OFFER' | 'DEFAULT' | null;
  /** Cash for the leg at its price: positive pays out (a buy), negative comes in (a sale). */
  cash: number | null;
  heldPar: number;
  candidates: HypoCandidate[];
  /** Why the leg is not in the pro forma, when it is not. */
  error: string | null;
  scored: boolean;
}

export interface CloHypo {
  fundId: string; asOfDate: string; knowledgeDate: string;
  legs: HypoLeg[];
  /** False when no leg could be scored: nothing below is then filled. */
  scored: boolean;
  approved: boolean | null;
  cures: number; newBreaches: number; worsensFailing: number; improvesFailing: number;
  /** The tracked measures before and after, signed so a gain is better. */
  measures: MetricChange[];
  cash: { before: number; net: number; after: number; interestChange: number } | null;
  collateral: { parBefore: number; parAfter: number; countBefore: number; countAfter: number } | null;
  /** Every test that moves or is not passing, then the ungrouped tests. */
  tests: Array<ProformaLineLite & { category: string | null; softLimitValue: number | null }>;
  testsTotal: number;
  industry: SplitRow[];
  rating: SplitRow[];
  errors: string[];
}

const LEG_DEFAULT_PRICE = 100;

async function pool<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await run(items[i]); }
  }));
  return out;
}

/** Securities whose name, or whose issuer's name, fits what was typed; the CLO's own holdings first. */
async function findSecurities(supabase: SupabaseClient, query: string, held: Map<string, { name: string; issuer: string }>, asOf: string, knowledge: string): Promise<HypoCandidate[]> {
  // Search by the longest word typed, split as it is matched: "healthTLA" is health, TLA.
  const anchor = [...nameTokens(query)].filter((w) => w.length >= 3).sort((a, b) => b.length - a.length)[0] ?? (query.replace(/[^A-Za-z0-9]/g, '').length >= 3 ? query.replace(/[^A-Za-z0-9]/g, '') : null);
  const found = new Map<string, { name: string; issuer: string }>();
  for (const [id, h] of held) found.set(id, h);
  if (anchor) {
    // The platform's own name search, by the longest word typed: "BrightwaterTLB" is read as Brightwater, TLB.
    const [bySecurity, byIssuer] = await Promise.all([
      fetchEntitySearchHits(supabase, anchor, 48, 'SECURITY'),
      fetchEntitySearchHits(supabase, anchor, 24, 'ISSUER'),
    ]);
    const secs = bySecurity.filter((h) => h.domainCode === 'SECURITY').map((h) => ({ id: h.id, entity_name: h.entityName }));
    const issuers = byIssuer.filter((h) => h.domainCode === 'ISSUER').map((h) => ({ id: h.id, entity_name: h.entityName }));
    const tie = [asOf, knowledge] as const;
    const issuerSecurities = issuers.length ? await neighbours(supabase, ['SECURITY_ISSUER', 'ISSUER_SECURITY'], issuers.map((i) => i.id), ...tie) : [];
    const secIds = [...new Set([...secs.map((s) => s.id), ...issuerSecurities.map((p) => p.to)])];
    const issuerOf = first(secIds.length ? await neighbours(supabase, ['SECURITY_ISSUER', 'ISSUER_SECURITY'], secIds, ...tie) : []);
    const names = new Map((await inChunks([...secIds, ...new Set(issuerOf.values())], 500, (chunk) => loadEntities(supabase, chunk))).map((r) => [r.id, r.entity_name]));
    for (const id of secIds) if (!found.has(id)) found.set(id, { name: names.get(id) || id, issuer: issuerOf.get(id) ? names.get(issuerOf.get(id)!) || '' : '' });
  }
  const ranked: Array<HypoCandidate & { rank: number }> = [];
  for (const [securityId, f] of found) {
    const rank = [matchRank(query, `${f.issuer} ${f.name}`), matchRank(query, f.name)].filter((r): r is number => r != null).sort((a, b) => a - b)[0];
    if (rank == null) continue;
    ranked.push({ securityId, name: f.name, issuer: f.issuer, held: held.has(securityId), rank: rank - (held.has(securityId) ? 0.5 : 0) });
  }
  return ranked.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)).slice(0, 8).map(({ rank: _r, ...c }) => c);
}

/**
 * The securities whose name, or whose issuer's name, fits what is typed after an @: the "like" search behind
 * the Hypo chat's drop-down. The CLO's own holdings come first. Reads the same names the trade is resolved from.
 */
export async function searchCloSecurities(supabase: SupabaseClient, args: { fundId: string; query: string; asOfDate?: string | null; knowledgeDate?: string | null }): Promise<HypoCandidate[]> {
  const query = (args.query || '').trim();
  if (query.replace(/[^A-Za-z0-9]/g, '').length < 2) return [];
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const { vehicles } = await bookAt(supabase, [args.fundId], asOf, knowledge);
  const held = new Map<string, { name: string; issuer: string }>();
  for (const h of vehicles[0]?.holdings ?? []) if (h.securityId) held.set(h.securityId, { name: h.name, issuer: h.issuer });
  return findSecurities(supabase, query, held, asOf, knowledge);
}

export async function loadCloHypo(supabase: SupabaseClient, args: { fundId: string; trades: HypoTradeInput[]; asOfDate?: string | null; knowledgeDate?: string | null }): Promise<CloHypo> {
  const asOf = asOfDate(args.asOfDate);
  const knowledge = knowledgeInstant(args.knowledgeDate);
  const tie = [asOf, knowledge] as const;
  const errors: string[] = [];
  const empty = (legs: HypoLeg[] = []): CloHypo => ({
    fundId: args.fundId, asOfDate: asOf, knowledgeDate: knowledge, legs, scored: false, approved: null,
    cures: 0, newBreaches: 0, worsensFailing: 0, improvesFailing: 0, measures: [], cash: null, collateral: null, tests: [], testsTotal: 0, industry: [], rating: [], errors,
  });

  const { vehicles, linesOf } = await bookAt(supabase, [args.fundId], asOf, knowledge);
  const vehicle: Vehicle | undefined = vehicles[0];
  if (!vehicle) { errors.push('This fund has no CLO transaction.'); return empty(); }
  const baseline = linesOf.get(args.fundId) ?? null;

  // What the CLO holds, by security.
  const held = new Map<string, { name: string; issuer: string; par: number; price: number | null }>();
  for (const h of vehicle.holdings) {
    if (!h.securityId) continue;
    const prior = held.get(h.securityId);
    held.set(h.securityId, { name: h.name, issuer: h.issuer, par: (prior?.par ?? 0) + h.par, price: prior?.price ?? h.price });
  }

  // 1. Each trade's security: chosen, or found from what was typed.
  const trades = (args.trades || []).slice(0, 40);
  const resolved = await pool(trades, 4, async (t) => {
    if (t.securityId) return { id: t.securityId, candidates: [] as HypoCandidate[], error: null as string | null };
    const query = (t.query || '').trim();
    if (!query) return { id: null, candidates: [], error: 'Name a security after the @.' };
    const candidates = await findSecurities(supabase, query, held, asOf, knowledge);
    if (!candidates.length) return { id: null, candidates, error: `No security matches “${query}”.` };
    if (candidates.length === 1) return { id: candidates[0].securityId, candidates, error: null };
    // Several fit: take the best only when it is clearly the best (its name is the typed name), else ask.
    const exact = candidates.filter((c) => matchRank(query, c.name) === 0 || matchRank(query, `${c.issuer} ${c.name}`) === 0);
    if (exact.length === 1) return { id: exact[0].securityId, candidates, error: null };
    return { id: null, candidates, error: `“${query}” fits ${candidates.length} securities. Choose one.` };
  });

  // 2. Their facts, read the way the offered loans are.
  const ids = [...new Set(resolved.map((r) => r.id).filter((x): x is string => Boolean(x)))];
  const defs = await defsFor(supabase, [...Object.values(ATTR.security), ...Object.values(ATTR.issuer)]);
  const pick = (codes: readonly string[]) => new Map(codes.map((c) => [c, defs.get(c)]).filter((e): e is [string, Def] => Boolean(e[1])));
  const issuerOf = first(ids.length ? await neighbours(supabase, ['SECURITY_ISSUER', 'ISSUER_SECURITY'], ids, ...tie) : []);
  const issuerIds = [...new Set(issuerOf.values())];
  const [secValues, issValues, nameRows, industries, overridden] = await Promise.all([
    values(supabase, ids, pick(Object.values(ATTR.security)), ...tie),
    values(supabase, issuerIds, pick(Object.values(ATTR.issuer)), ...tie),
    inChunks([...ids, ...issuerIds], 500, (chunk) => loadEntities(supabase, chunk)),
    industryLabels(supabase),
    loadFundOverrides(supabase, [args.fundId], asOf, knowledge),
  ]);
  // An issuer this CLO's manager has reclassified is read as they classed it, as the tests read it.
  const mine = overridden.get(args.fundId);
  const names = new Map(nameRows.map((r) => [r.id, r.entity_name]));
  const sv = (id: string, code: string) => read(secValues, id, defs.get(code));
  const iv = (id: string | null, code: string) => (id ? read(issValues, id, defs.get(code)) : undefined);

  // 3. Each trade as a leg.
  const legs: HypoLeg[] = trades.map((t, i) => {
    const r = resolved[i];
    const sid = r.id;
    const base: HypoLeg = {
      key: t.key ?? null, query: t.query ?? null, securityId: sid, issuerId: null, name: null, issuer: null, industry: null, ratingMoodys: null, spreadBps: null,
      fixedRate: false, maturity: null, lifeYears: null, side: null, par: null, max: Boolean(t.max), binding: null, price: null, priceSource: null,
      cash: null, heldPar: 0, candidates: r.candidates, error: r.error, scored: false,
    };
    if (!sid) return base;
    const own = held.get(sid);
    const iid = issuerOf.get(sid) ?? null;
    const offerPrice = numeric(sv(sid, ATTR.security.offerPrice));
    const maturity = day(text(sv(sid, ATTR.security.maturity)));
    const [price, priceSource] = t.price != null && t.price > 0 ? [t.price, 'QUOTED' as const]
      : own?.price != null ? [own.price, 'HELD' as const]
      : offerPrice != null ? [offerPrice, 'OFFER' as const] : [LEG_DEFAULT_PRICE, 'DEFAULT' as const];
    const leg: HypoLeg = {
      ...base,
      issuerId: iid, name: own?.name ?? names.get(sid) ?? sid, issuer: own?.issuer ?? (iid ? names.get(iid) || '' : ''),
      industry: industryLabel(industries, (iid ? mine?.get(overrideKey(iid, ATTR.issuer.industry))?.value : undefined) ?? text(iv(iid, ATTR.issuer.industry))), ratingMoodys: text(sv(sid, ATTR.security.moodys)) || null,
      spreadBps: numeric(sv(sid, ATTR.security.spread)), fixedRate: truthy(sv(sid, ATTR.security.fixedRate)), maturity, lifeYears: maturity ? yearsBetween(asOf, maturity) : null,
      price, priceSource, heldPar: own?.par ?? 0,
    };
    if (t.max) { leg.side = 'BUY'; return leg; }
    const par = Number(t.par);
    if (!Number.isFinite(par) || par === 0) return { ...leg, error: 'Give a par: 5M buys, -3M sells, or max.' };
    leg.par = par;
    leg.side = par > 0 ? 'BUY' : 'SELL';
    if (par < 0 && !own) return { ...leg, error: 'The CLO does not hold this security, so there is nothing to sell.' };
    return leg;
  });

  // One trade per security: the later one replaces the earlier.
  const lastOf = new Map<string, number>();
  legs.forEach((l, i) => { if (l.securityId) lastOf.set(l.securityId, i); });
  legs.forEach((l, i) => { if (l.securityId && lastOf.get(l.securityId) !== i) l.error = l.error ?? 'Replaced by a later trade in the same security.'; });
  // Sales beyond what is held.
  for (const l of legs) {
    if (l.error || !l.securityId || l.par == null || l.par >= 0) continue;
    if (-l.par > l.heldPar + 0.5) l.error = `Sells more than the CLO holds (${Math.round(l.heldPar).toLocaleString('en-US')}).`;
  }

  const legAttributes = (l: HypoLeg, par: number) => ({
    FAIR_MARKET_PRICE: l.price ?? LEG_DEFAULT_PRICE,
    CLO_EXPECTED_INTEREST: Math.round(expectedInterest(par, vehicle.benchmarkPct, l.spreadBps, l.fixedRate, vehicle.periodsPerYear) * 100) / 100,
    CLO_IS_DISCOUNT_OBLIGATION: 'false', CLO_DEFAULT_CARRY_VALUE: 0, CLO_DISCOUNT_HAIRCUT: 0,
  });
  const asInput = (l: HypoLeg) => ({ securityId: l.securityId!, par: l.par!, attributes: legAttributes(l, l.par!) });
  const engine = new ComplianceEngine(supabase);
  const retry = async <T,>(run: () => Promise<T>): Promise<T> => run().catch((error: any) => (/statement timeout/i.test(String(error?.message)) ? run() : Promise.reject(error)));

  // 4. Max buys, one after another, each with every other trade already in the package.
  for (const l of legs) {
    if (!l.max || l.error || !l.securityId) continue;
    const fixed = legs.filter((x) => x !== l && !x.error && x.par != null && x.securityId).map(asInput);
    const offerSize = numeric(sv(l.securityId, ATTR.security.offerSize));
    try {
      const quote = await retry(() => engine.investmentCapacity({
        anchorEntityId: args.fundId, securityId: l.securityId, asOfDate: asOf, knowledgeDate: knowledge, legs: fixed,
        probeAttributes: { FAIR_MARKET_PRICE: l.price ?? LEG_DEFAULT_PRICE, CLO_IS_DISCOUNT_OBLIGATION: 'false' }, probeParAttributes: [],
      }));
      const par = maxBuyPar(quote.capacityPar, offerSize);
      if (par == null) l.error = 'No test caps this buy and no size is on offer. Give an amount.';
      else if (par <= 0) { l.error = `A test blocks any buy of this security${quote.bindingRuleCode ? ` (${quote.bindingRuleCode})` : ''}.`; l.binding = quote.bindingRuleCode; }
      else { l.par = par; l.binding = quote.bindingRuleCode ? `${quote.bindingRuleCode}${quote.bindingGroup ? ` · ${quote.bindingGroup}` : ''}` : offerSize != null && par >= offerSize ? 'Size offered' : null; }
    } catch (error: any) {
      l.error = `Could not size the max buy: ${error?.message || error}`;
    }
  }

  for (const l of legs) {
    if (l.par != null && l.price != null) l.cash = Math.round((l.par * l.price) / 100);
    if (l.error) errors.push(`${l.name || (l.query ? `@${l.query}` : 'A trade')}: ${l.error}`);
  }
  const live = legs.filter((l) => !l.error && l.securityId && l.par != null);
  for (const l of live) l.scored = true;
  if (!live.length) return empty(legs);

  // 5. One pro forma for every trade together, against the book scored with the same dates.
  const shapes = await ruleShapes(supabase, vehicle.tests.map((t) => t.ruleCode), asOf);
  const classLabel = (rank: number) => vehicle.kpis.find((k) => k.rank === rank)?.label.replace(/ (OC|IC)$/, '') ?? `Rank ${rank}`;
  let lines: ProformaLineLite[] = [];
  let softOf = new Map<string, number | null>();
  try {
    const score = await retry(() => engine.evaluateProforma({ anchorEntityId: args.fundId, asOfDate: asOf, knowledgeDate: knowledge, legs: live.map(asInput), baseline: baseline as SnapshotRow[] | null }));
    lines = score.lines as unknown as ProformaLineLite[];
    softOf = new Map(score.lines.map((x) => [`${x.ruleCode}|${x.groupByValue ?? ''}`, x.softLimitValue]));
  } catch (error: any) {
    errors.push(`The pro forma could not be scored: ${error?.message || error}`);
    for (const l of live) l.scored = false;
    return empty(legs);
  }
  const score = scoreOpportunity(lines, shapes, classLabel);

  const moved = new Set(['NEW_BREACH', 'DETERIORATES', 'CURED', 'IMPROVES']);
  const severity: Record<string, number> = { NEW_BREACH: 0, DETERIORATES: 1, CURED: 2, IMPROVES: 3 };
  const interesting = (x: ProformaLineLite) => !x.groupByValue || moved.has(x.verdict) || (x.scenarioStatus != null && x.scenarioStatus !== 'PASS');
  const tests = lines.filter(interesting)
    .sort((a, b) => (severity[a.verdict] ?? 4) - (severity[b.verdict] ?? 4) || Number(Boolean(a.groupByValue)) - Number(Boolean(b.groupByValue)))
    .slice(0, 200)
    .map((x) => ({ ...x, category: shapes.get(x.ruleCode)?.category ?? null, softLimitValue: softOf.get(`${x.ruleCode}|${x.groupByValue ?? ''}`) ?? null }));

  // 6. Cash, collateral and the split of the book.
  const net = live.reduce((s, l) => s + (l.cash ?? 0), 0);
  const interestChange = live.reduce((s, l) => s + expectedInterest(l.par!, vehicle.benchmarkPct, l.spreadBps, l.fixedRate, vehicle.periodsPerYear), 0);
  const parChange = live.reduce((s, l) => s + l.par!, 0);
  const newNames = live.filter((l) => l.par! > 0 && !held.has(l.securityId!)).length;
  const soldOut = live.filter((l) => l.par! < 0 && -l.par! >= l.heldPar - 0.5).length;
  const lineOf = (label: string | null, par: number, nil: string): BookLine => ({ key: label || nil, label: label || nil, par });
  const industryBefore = vehicle.holdings.map((h) => lineOf(h.industry, h.par, 'No Moody’s industry'));
  const ratingBefore = vehicle.holdings.map((h) => lineOf(h.ratingMoodys, h.par, 'Unrated'));

  return {
    fundId: args.fundId, asOfDate: asOf, knowledgeDate: knowledge, legs, scored: true,
    approved: score.approved, cures: score.cures, newBreaches: score.newBreaches, worsensFailing: score.worsensFailing, improvesFailing: score.improvesFailing,
    measures: score.changes,
    cash: { before: vehicle.collateral.principalCash, net, after: vehicle.collateral.principalCash - net, interestChange: Math.round(interestChange) },
    collateral: { parBefore: vehicle.collateral.par, parAfter: vehicle.collateral.par + parChange, countBefore: vehicle.collateral.count, countAfter: vehicle.collateral.count + newNames - soldOut },
    tests, testsTotal: lines.length,
    industry: splitChange(industryBefore, live.map((l) => lineOf(l.industry, l.par!, 'No Moody’s industry'))),
    rating: splitChange(ratingBefore, live.map((l) => lineOf(l.ratingMoodys, l.par!, 'Unrated'))),
    errors,
  };
}
