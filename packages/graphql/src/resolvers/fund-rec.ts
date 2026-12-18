import { keptAppAnswer } from '../lib/kept-app';
import type { Context } from '../context';
import { loadCashRec } from '../lib/cash-rec-store';
import { loadFundRecClose } from '../lib/fund-rec-close';
import { loadFundRec, loadFundRecBoard } from '../lib/fund-rec-store';
import {
  approveCashMatch, certifyRecClose, postCashAdjustment, recordRecDecision, saveCashRules, submitRecReview, today, unmatchCash, withdrawRecReview,
} from '../lib/rec-actions';
import { loadPackIntake, submitNavPack } from '../lib/rec-pack-intake';
import { fillRecInput, withdrawRecFill } from '../lib/rec-fills';
import { STAGES } from '../lib/rec-stages';
import { callerClientId } from './jobs';

export const fundRecResolvers = {
  Query: {
    fundRecBoard: async (_: unknown, args: { asOfDate?: string | null; knowledgeDate?: string | null }, context: Context) => ({
      // Kept per person (it names the reader) until anything it reads changes (FUND_REC_BOARD in kept.questions).
      ...(await keptAppAnswer(context, 'FUND_REC_BOARD', { asOfDate: args.asOfDate ?? null, knowledgeDate: args.knowledgeDate ?? null },
        () => loadFundRecBoard(context.supabase, args.asOfDate, args.knowledgeDate, context.user?.email ?? null))),
      // The four sign-off points every close goes through, for the queue's column heads.
      process: STAGES.map(({ key, label, question, who }) => ({ key, label, question, who })),
    }),
    fundRecClose: async (
      _: unknown,
      args: { fundId: string; periodEnd?: string | null; asOfDate?: string | null; knowledgeDate?: string | null; driftThresholdPct?: number | null },
      context: Context,
    ) => ({
      ...(await loadFundRecClose(context.supabase, args.fundId, args.periodEnd, args.asOfDate, args.knowledgeDate, args.driftThresholdPct ?? 10)),
      // Who is reading, so the page can say when the second-person rule keeps them from certifying.
      viewer: context.user?.email?.toLowerCase() ?? null,
    }),
    fundRecPackIntake: (_: unknown, args: { fundId: string; fileIds?: string[] | null }, context: Context) =>
      loadPackIntake(context.supabase, args.fundId, args.fileIds ?? []),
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
    // The reviewer's sign-off: who submitted the review for certification, and when. A person's act, never an agent's.
    submitRecReview: async (_: unknown, args: { fundId: string; periodEnd: string; asOfDate?: string | null }, context: Context) =>
      submitRecReview(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd, by: context.user?.email ?? '' }, args.asOfDate || today()),
    withdrawRecReview: async (_: unknown, args: { fundId: string; periodEnd: string; asOfDate?: string | null }, context: Context) =>
      withdrawRecReview(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd }, args.asOfDate || today()),
    // Reads the reconciliation again and refuses unless the gate is met and, where the fund asks, a second person certifies.
    certifyRecClose: async (_: unknown, args: { fundId: string; periodEnd: string; asOfDate?: string | null }, context: Context) =>
      certifyRecClose(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd, by: context.user?.email ?? '' }, args.asOfDate || today()),
    // Starts the client's own report workflow on the stored pack, as the signed-in person: the run start checks their right to run it.
    submitNavPack: async (_: unknown, args: { fundId: string; fileId: string; periodEnd?: string | null; fileName?: string | null; startNow?: boolean | null }, context: Context) => {
      const clientId = await callerClientId(context);
      if (!clientId) throw new Error('Choose a client before submitting a pack.');
      return submitNavPack(context.supabase, { clientId, fundId: args.fundId, fileId: args.fileId, periodEnd: args.periodEnd, fileName: args.fileName, startNow: args.startNow });
    },
    // A value the pack left out, entered by hand on the close: a Manual Entry value with who, when and why.
    fillRecInput: (
      _: unknown,
      args: { fundId: string; periodEnd: string; inputKey: string; entityId: string; attributeCode: string; value: string; reason: string },
      context: Context,
    ) => fillRecInput(context.supabase, args),
    withdrawRecFill: (_: unknown, args: { valueId: string }, context: Context) => withdrawRecFill(context.supabase, args.valueId),
    // The Operations hub's cash reconciliation writes through the same actions as the assistant.
    approveCashMatch: async (
      _: unknown,
      args: { fundId: string; periodEnd: string; bankTxnId: string; flowIds: string[]; bankTxnIds?: string[] | null; asOfDate?: string | null },
      context: Context,
    ) => approveCashMatch(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd, bankTxnId: args.bankTxnId, flowIds: args.flowIds, bankTxnIds: args.bankTxnIds ?? [] }, args.asOfDate || today()),
    unmatchCash: async (
      _: unknown,
      args: { fundId: string; periodEnd: string; matchId: string; asOfDate?: string | null },
      context: Context,
    ) => unmatchCash(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd, matchId: args.matchId }, args.asOfDate || today()),
    postCashAdjustment: async (
      _: unknown,
      args: { fundId: string; periodEnd: string; amount: number; side: string; reason: string; asOfDate?: string | null },
      context: Context,
    ) => postCashAdjustment(
      context.supabase,
      { fundId: args.fundId, periodEnd: args.periodEnd, amount: args.amount, side: args.side.toUpperCase() as never, reason: args.reason },
      args.asOfDate || today(),
    ),
    saveCashRules: async (
      _: unknown,
      args: { fundId: string; periodEnd: string; rules: Array<{ id: string; enabled: boolean }>; asOfDate?: string | null },
      context: Context,
    ) => saveCashRules(context.supabase, { fundId: args.fundId, periodEnd: args.periodEnd, rules: Array.isArray(args.rules) ? args.rules : [] }, args.asOfDate || today()),
  },
};
