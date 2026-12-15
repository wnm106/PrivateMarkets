import type { Context } from '../context';
import { loadFundSurface, type FundSurface } from '../lib/fund-surface';
import { loadFundSummaries, type FundScopeCheck } from '../lib/fund-summaries';
import { callerViewScope, idsInViewScope } from '../lib/view-scope';
import { surfaceHandoffs } from './surface';

function empty(fundId: string, message: string): FundSurface & { errors: Array<{ field: string; message: string; code: string }> } {
  const blank = {
    fundId,
    fundCode: '',
    fundName: 'Fund',
    strategyCode: '',
    strategyLabel: '',
    vintage: '',
    reportingDate: '',
    commitmentsClosed: '',
    investmentPeriodEnd: '',
    monthsRemaining: null,
    nav: 0,
    commitments: 0,
    called: 0,
    distributed: 0,
    unfunded: 0,
    netPaidIn: 0,
    grossIrr: null,
    feeDrag: null,
    expenseDrag: null,
    carryDrag: null,
    netIrr: null,
    tvpi: null,
    dpi: null,
    rvpi: null,
    cash: 0,
    unfundedBorrower: 0,
    liquidityMin: 0,
    targetCalledPct: 0,
    facilityAvailability: 0,
    availableLiquidity: 0,
    liquidityCoverage: null,
    investmentsFairValue: 0,
    activePositions: 0,
    sectorCount: 0,
    floatingRatePct: null,
    weightedLeverage: null,
    weightedMark: null,
    marksBelow: 0,
    reviewOpen: 0,
    reviewFlagged: 0,
    certified: false,
    tolerancePct: 0.5,
    statementId: null,
    periodLabel: '',
    facility: null,
    navChart: { labels: [], values: [] },
    pacingChart: { labels: [], plan: [], actual: [], projected: [] },
    activityChart: { labels: [], calls: [], distributions: [] },
    rollforward: [],
    composition: [],
    plans: [],
    activities: [],
    statements: [],
    marks: [],
    positions: [],
    forecastLabels: [],
    forecastRows: [],
    investors: [],
    investorTypes: [],
    exposure: { strategy: [], sector: [], issuer: [] },
    pacing: { calledPct: null, planPct: null, planLabel: '', behindPts: null, behindAmount: null, requiredCall: null, trailingCall: null, quartersRemaining: 0, callToTarget: null },
    nextCall: null,
    largestInvestor: null,
    pastDue: null,
    investorCount: 0,
  };
  return { ...blank, errors: [{ field: 'fundId', message, code: 'FUND_SURFACE' }] };
}

export const fundSurfaceResolvers = {
  Query: {
    fundSurface: async (
      _: unknown,
      args: { fundId: string; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => {
      try {
        return { ...(await loadFundSurface(context.supabase, args.fundId, args.asOfDate, args.knowledgeDate)), errors: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not load the fund surface';
        return empty(args.fundId, message);
      }
    },
    fundSummaries: async (
      _: unknown,
      args: { asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => {
      // The fund surface's handoffs group funds that have no Structure (a CLO fund, say).
      // Read while the funds are read, not before.
      const handoffs = surfaceHandoffs(context, 'FUND_SURFACE').catch(() => []);
      // The caller's view scope narrows the funds listed, and so the totals (docs/VIEW_SCOPES.md).
      const inScope: FundScopeCheck = async (fundIds, dates) => {
        const kept = await idsInViewScope(context, 'FUND', fundIds, dates);
        if (!kept) return null;
        const { scopes } = await callerViewScope(context);
        return { name: scopes.map((s) => s.scopeName).join(' + ') || 'Your scope', kept };
      };
      return loadFundSummaries(context.supabase, { ...args, handoffs, inScope });
    },
  },
};
