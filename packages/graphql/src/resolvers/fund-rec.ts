import type { Context } from '../context';
import { loadCashRec } from '../lib/cash-rec-store';
import { loadFundRecClose } from '../lib/fund-rec-close';
import { loadFundRec, loadFundRecBoard } from '../lib/fund-rec-store';
import { recordRecDecision, today } from '../lib/rec-actions';
import { STAGES } from '../lib/rec-stages';

export const fundRecResolvers = {
  Query: {
    fundRecBoard: async (_: unknown, args: { asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) => ({
      ...(await loadFundRecBoard(context.supabase, args.asOfDate, args.knowledgeDate)),
      // The stages every close runs through, for the board's "how a close runs" strip.
      process: STAGES.map(({ key, label, question }) => ({ key, label, question })),
    }),
    fundRecClose: async (
      _: unknown,
      args: { fundId: string; periodEnd?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; driftThresholdPct?: number | null },
      context: Context,
    ) => loadFundRecClose(context.supabase, args.fundId, args.periodEnd, args.asOfDate, args.knowledgeDate, args.driftThresholdPct ?? 10),
    fundRec: async (
      _: unknown,
      args: { fundId: string; periodEnd?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; driftThresholdPct?: number | null },
      context: Context,
    ) => loadFundRec(context.supabase, args.fundId, args.periodEnd, args.asOfDate, args.knowledgeDate, args.driftThresholdPct ?? 10),
    cashRec: async (
      _: unknown,
      args: { fundId: string; periodEnd?: string | null; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => loadCashRec(context.supabase, args.fundId, args.periodEnd, args.asOfDate, args.knowledgeDate),
  },
  Mutation: {
    // The page records through the same action as the assistant, as the signed-in person.
    recordRecDecision: async (
      _: unknown,
      args: { fundId: string; periodEnd: string; itemId: string; decision: string; note?: string | null; asOfDate?: string | null },
      context: Context,
    ) => recordRecDecision(
      context.supabase,
      { fundId: args.fundId, periodEnd: args.periodEnd, itemId: args.itemId, decision: args.decision.toUpperCase() as never, note: args.note ?? '' },
      args.asOfDate || today(),
    ),
  },
};
