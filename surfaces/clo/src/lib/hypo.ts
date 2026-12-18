/**
 * A CLO hypo: trades entered as a name and a signed par, scored together as one pro forma by the
 * compliance engine (`cloHypo`: packages/graphql/src/lib/clo-hypo-store.ts). The surface holds the
 * list of trades and arranges what comes back; every test is the engine's.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg, type MetricChange, type ProformaLine } from './data';

/** One trade in the list. Exactly one of par or max says how big. */
export interface HypoTrade {
  key: string;
  /** What was typed after the @, or the security's name when it was promoted from an idea. */
  query: string;
  securityId: string | null;
  /** Signed par: positive buys, negative sells. Null for a max buy. */
  par: number | null;
  max: boolean;
  price: number | null;
  /** Where the trade came from, shown in the list. */
  from: 'chat' | 'idea';
}

export interface HypoCandidate { securityId: string; name: string; issuer: string; held: boolean }

export interface HypoLeg {
  key: string | null; query: string | null; securityId: string | null; issuerId: string | null;
  name: string | null; issuer: string | null; industry: string | null;
  ratingMoodys: string | null; spreadBps: number | null; fixedRate: boolean; maturity: string | null; lifeYears: number | null;
  side: 'BUY' | 'SELL' | null; par: number | null; max: boolean; binding: string | null;
  price: number | null; priceSource: 'QUOTED' | 'HELD' | 'OFFER' | 'DEFAULT' | null;
  cash: number | null; heldPar: number; candidates: HypoCandidate[]; error: string | null; scored: boolean;
}

export interface SplitRow { label: string; beforePct: number; afterPct: number; changePts: number; beforePar: number; afterPar: number }

export interface HypoTest extends ProformaLine { category: string | null }

export interface Hypo {
  fundId: string; asOfDate: string; knowledgeDate: string;
  legs: HypoLeg[]; scored: boolean; approved: boolean | null;
  cures: number; newBreaches: number; worsensFailing: number; improvesFailing: number;
  measures: MetricChange[];
  cash: { before: number; net: number; after: number; interestChange: number } | null;
  collateral: { parBefore: number; parAfter: number; countBefore: number; countAfter: number } | null;
  tests: HypoTest[]; testsTotal: number;
  industry: SplitRow[]; rating: SplitRow[];
  errors: string[];
}

const HYPO = `query CloHypo($fundId: ID!, $trades: JSON!, $asOfDate: Date, $knowledgeDate: DateTime) { cloHypo(fundId: $fundId, trades: $trades, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

/** The trades as the platform reads them. A resolved security id skips the name search. */
export const toRequest = (trades: readonly HypoTrade[], resolved: Readonly<Record<string, string>> = {}) =>
  trades.map((t) => ({ key: t.key, query: t.query, securityId: t.securityId ?? resolved[t.key] ?? null, par: t.par, max: t.max, price: t.price }));

export async function loadHypo(host: SurfaceHost, fundId: string, trades: readonly HypoTrade[], resolved: Readonly<Record<string, string>> = {}): Promise<{ hypo: Hypo | null; error: string | null }> {
  const r = await host.query<{ cloHypo: Hypo }>(HYPO, { fundId, trades: toRequest(trades, resolved), asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  if (r.error) return { hypo: null, error: r.error.message };
  return r.data?.cloHypo ? { hypo: r.data.cloHypo, error: null } : { hypo: null, error: 'Nothing came back.' };
}

const SEARCH = `query CloHypoSecurities($fundId: ID!, $query: String!, $asOfDate: Date, $knowledgeDate: DateTime) { cloHypoSecurities(fundId: $fundId, query: $query, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

/** The securities whose name, or whose issuer's name, fits what is typed after an @. The CLO's holdings come first. */
export async function searchSecurities(host: SurfaceHost, fundId: string, query: string): Promise<{ list: HypoCandidate[]; error: string | null }> {
  const r = await host.query<{ cloHypoSecurities: HypoCandidate[] }>(SEARCH, { fundId, query, asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) }, 'network-only');
  return r.error ? { list: [], error: r.error.message } : { list: r.data?.cloHypoSecurities ?? [], error: null };
}

/** A hypo kept for the CLO (public.clo_hypos): a name and its trades as typed. The pro forma is scored again when it is opened. */
export interface SavedHypo {
  id: string; fundId: string; name: string; trades: HypoTrade[];
  createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string;
}

const HYPOS = `query CloHypos($fundId: ID!) { cloHypos(fundId: $fundId) }`;
const SAVE = `mutation CloSaveHypo($fundId: ID!, $hypoId: ID, $name: String, $trades: JSON) { cloSaveHypo(fundId: $fundId, hypoId: $hypoId, name: $name, trades: $trades) }`;
const DELETE = `mutation CloDeleteHypo($hypoId: ID!) { cloDeleteHypo(hypoId: $hypoId) }`;

export async function loadHypos(host: SurfaceHost, fundId: string): Promise<{ hypos: SavedHypo[]; error: string | null }> {
  const r = await host.query<{ cloHypos: SavedHypo[] }>(HYPOS, { fundId }, 'network-only');
  return r.error ? { hypos: [], error: r.error.message } : { hypos: r.data?.cloHypos ?? [], error: null };
}

/** Keep a hypo: new when no id is given. Only what changed need be sent: name, trades or both. */
export async function saveHypo(host: SurfaceHost, args: { fundId: string; hypoId?: string | null; name?: string; trades?: readonly HypoTrade[] }): Promise<{ hypo: SavedHypo | null; error: string | null }> {
  const r = await host.mutate<{ cloSaveHypo: SavedHypo }>(SAVE, { fundId: args.fundId, hypoId: args.hypoId ?? null, name: args.name ?? null, trades: args.trades ?? (args.hypoId ? undefined : []) });
  return r.error ? { hypo: null, error: r.error.message } : { hypo: r.data?.cloSaveHypo ?? null, error: r.data?.cloSaveHypo ? null : 'Nothing came back.' };
}

export async function deleteHypo(host: SurfaceHost, hypoId: string): Promise<{ error: string | null }> {
  const r = await host.mutate<{ cloDeleteHypo: boolean }>(DELETE, { hypoId });
  return { error: r.error ? r.error.message : null };
}

/** What identifies a list of trades, so a change can be told from a reload. */
export const tradesSig = (trades: readonly HypoTrade[]) => JSON.stringify(trades.map((t) => [t.key, t.query, t.securityId, t.par, t.max, t.price, t.from]));
