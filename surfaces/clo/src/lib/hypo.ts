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
