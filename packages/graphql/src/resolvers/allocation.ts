import type { Context } from '../context';
import {
  commitAllocation,
  loadAllocationDraft,
  previewFromDraft,
  type AllocationHold,
  type AllocationPreview,
} from '../lib/allocation-store';
import type { AllocationAdjustment } from '../lib/allocation-engine';
import { storeDealPerformance } from '../lib/deal-performance-store';
import { loadPerformanceBook } from '../lib/performance-store';
import { loadPerformanceIncome } from '../lib/performance-income';
import { loadPeriodReturns } from '../lib/period-returns';
import { activeCertification, noteCertifiedChange, proceedRefusal } from '../lib/certification-store';
import { ALLOCATION_STAGE, CONFIRMED_STAGE, bookingSummary, isBookedStage, syncDealPositions } from '../lib/deal-bookings';
import { writeManualOverride } from '../lib/source-write';
import { DealStageError, loadDealStage, setDealStage } from '../lib/deal-stage';
import { loadEntities, valuesFor } from '../lib/fund-surface';

import { ALLOCATION_PROCESS, allocationFigures } from '../lib/allocation-figures';

export { ALLOCATION_PROCESS };

/** GraphQL adjustment inputs as engine adjustments. `saved` is kept so a saved amount is not read as an override. */
export function adjustments(input: any[] | null | undefined): AllocationAdjustment[] | null {
  if (!input) return null;
  return input.map((item) => ({
    fundId: item.fundId,
    trancheId: item.trancheId,
    type: item.type === 'exclude' ? 'exclude' : 'override',
    amount: item.amount == null ? undefined : Number(item.amount),
    reason: item.reasonCode || undefined,
    note: item.note || undefined,
    saved: item.saved === true ? true : undefined,
  }));
}

export function holds(input: any[] | null | undefined): AllocationHold[] | null {
  if (!input) return null;
  return input.map((item) => ({ trancheId: item.trancheId, holdPct: Number(item.holdPct) }));
}

async function build(
  context: Context,
  dealId: string,
  asOfDate: string | null | undefined,
  holdInput: any[] | null | undefined,
  adjustmentInput: any[] | null | undefined,
  knowledgeDate?: string | null,
): Promise<AllocationPreview> {
  // Always read the compliance capacities. Without them the engine falls back
  // to the fund's own issuer, sponsor and unfunded limits, and the first view
  // of the saved book shows allocations no compliance rule capped.
  const draft = await loadAllocationDraft(
    context.supabase, dealId, asOfDate, holds(holdInput), adjustments(adjustmentInput), knowledgeDate, context.user?.id ?? null,
  );
  return previewFromDraft(draft);
}

export const allocationResolvers = {
  Query: {
    previewAllocation: async (
      _: unknown,
      args: { dealId: string; asOfDate?: string | null; knowledgeDate?: string | null; holds?: any[] | null; adjustments?: any[] | null },
      context: Context,
    ) => {
      try {
        return { ...(await build(context, args.dealId, args.asOfDate, args.holds, args.adjustments, args.knowledgeDate)), errors: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not preview the allocation';
        return emptyPreview(args.dealId, message);
      }
    },
    periodReturns: async (
      _: unknown,
      args: { entityIds: string[]; attributeCodes: string[]; startDate?: string | null; endDate?: string | null },
      context: Context,
    ) => {
      const day = (value: string | null | undefined) => (value && /^\d{4}-\d{2}-\d{2}/.test(String(value)) ? String(value).slice(0, 10) : null);
      const end = day(args.endDate) || new Date().toISOString().slice(0, 10);
      return loadPeriodReturns(context.supabase, {
        entityIds: args.entityIds, attributeCodes: args.attributeCodes, startDate: day(args.startDate), endDate: end,
      });
    },
    performanceBook: async (
      _: unknown,
      args: { fundIds: string[]; windows?: any[] | null; filter?: any | null; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => loadPerformanceBook(context.supabase, args),
    performanceIncome: async (
      _: unknown,
      args: { fundIds: string[]; from?: string | null; to?: string | null; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => loadPerformanceIncome(context.supabase, {
      fundIds: args.fundIds,
      from: args.from || null,
      to: args.to || args.asOfDate || new Date().toISOString().slice(0, 10),
      knowledgeDate: args.knowledgeDate || null,
    }),
    dealStage: async (
      _: unknown,
      args: { dealId: string; asOfDate?: string | null; knowledgeDate?: string | null },
      context: Context,
    ) => loadDealStage(context.supabase, args.dealId, args.asOfDate, args.knowledgeDate),
  },
  PerformanceWindowResult: {
    legs: (window: { legs: Array<{ id: string }> }, args: { ids?: string[] | null }) => {
      if (!args.ids) return window.legs;
      const wanted = new Set(args.ids);
      return window.legs.filter((leg) => wanted.has(leg.id));
    },
  },
  Mutation: {
    commitAllocation: async (
      _: unknown,
      args: { dealId: string; asOfDate?: string | null; holds?: any[] | null; adjustments?: any[] | null },
      context: Context,
    ) => {
      try {
        // A certified allocation is pinned to what was known when it was certified. Reopen it first.
        if (await activeCertification(context.supabase, ALLOCATION_PROCESS, args.dealId)) {
          return emptyPreview(args.dealId, 'This allocation is certified. Reopen it before changing it.');
        }
        // The capacity the page read for this user is reused: it leaves out this
        // deal's own proposals, so the book being replaced does not change it.
        const draft = await loadAllocationDraft(
          context.supabase,
          args.dealId,
          args.asOfDate,
          holds(args.holds),
          adjustments(args.adjustments) ?? [],
          null,
          context.user?.id ?? null,
        );
        const committed = await commitAllocation(context.supabase, draft, context.user?.id ?? null);
        // Each commit is kept as a saved version with its key figures, and says who made the last
        // change: a client that asks for a second person does not let that person certify it.
        await noteCertifiedChange(context.supabase, ALLOCATION_PROCESS, args.dealId, allocationFigures(committed));
        // The stored performance figures follow the committed allocation, refreshed after the
        // save has answered: nothing on the page waits for them. A failure does not undo the commit.
        const refresh = () => storeDealPerformance(context.supabase, args.dealId, args.asOfDate, context.user?.id ?? null)
          .catch((error) => { console.error('Deal performance was not refreshed after commit', error); });
        if (context.runAfter) context.runAfter(refresh);
        else await refresh();
        return { ...committed, errors: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not commit the allocation';
        return emptyPreview(args.dealId, message);
      }
    },
    confirmDealAllocation: async (
      _: unknown,
      args: { dealId: string; confirm: boolean; asOfDate?: string | null },
      context: Context,
    ) => {
      const asOf = /^\d{4}-\d{2}-\d{2}$/.test(String(args.asOfDate || '')) ? String(args.asOfDate) : new Date().toISOString().slice(0, 10);
      const failed = (message: string) => ({ dealId: args.dealId, stage: null, confirmed: false, asOfDate: asOf, summary: null, changes: [], notes: [], errors: [{ field: 'dealId', message, code: 'BOOKING_FAILED' }] });
      try {
        const [deal] = await loadEntities(context.supabase, [args.dealId]);
        if (!deal || deal.domain_code !== 'DEAL') return failed('Deal not found');
        const { data: attribute, error } = await context.supabase.from('attribute_register').select('id, data_type').eq('attribute_code', 'DEAL_STAGE').maybeSingle();
        if (error || !attribute) return failed(error?.message || 'DEAL_STAGE is not registered');
        const current = await valuesFor(context.supabase, [deal.id], new Map([['DEAL_STAGE', { id: attribute.id, code: 'DEAL_STAGE' }]]), asOf, new Date().toISOString());
        const stage = String(current.get(`${deal.id}|${attribute.id}`)?.golden_value || '').toUpperCase();
        // Confirm moves a deal not yet at Closing to Closing; Step back moves a confirmed one to
        // Allocation. A deal already where it is asked to be only has its positions brought in line.
        if (args.confirm && !isBookedStage(stage)) {
          const refusal = await proceedRefusal(context.supabase, ALLOCATION_PROCESS, deal.id, 'The allocation');
          if (refusal) return failed(`${refusal} Certify the allocation, then confirm it.`);
        }
        if (args.confirm !== isBookedStage(stage)) {
          await writeManualOverride(context.supabase, {
            entityId: deal.id,
            attribute,
            value: args.confirm ? CONFIRMED_STAGE : ALLOCATION_STAGE,
            validFrom: asOf,
            reason: args.confirm ? 'Allocation confirmed on the deal page' : 'Allocation stepped back on the deal page',
            userId: context.user?.id,
          });
        }
        const result = await syncDealPositions(context.supabase, { dealId: deal.id, asOf, userId: context.user?.id ?? null });
        return { ...result, asOfDate: result.asOf, summary: bookingSummary(result) || null, errors: [] };
      } catch (error) {
        return failed(error instanceof Error ? error.message : 'The positions could not be booked');
      }
    },
    setDealStage: async (
      _: unknown,
      args: { dealId: string; stage: string; asOfDate?: string | null; reason?: string | null },
      context: Context,
    ) => {
      try {
        const result = await setDealStage(context.supabase, { ...args, userId: context.user?.id ?? null });
        return {
          dealId: args.dealId,
          stage: result.stage,
          asOfDate: result.asOfDate,
          summary: result.summary,
          errors: result.bookingError ? [{ field: 'stage', message: result.bookingError, code: 'BOOKING_FAILED' }] : [],
        };
      } catch (error) {
        const code = error instanceof DealStageError ? error.code : (error as { code?: string })?.code || 'STAGE_NOT_SAVED';
        const message = error instanceof Error ? error.message : 'The stage was not saved';
        return { dealId: args.dealId, stage: null, asOfDate: args.asOfDate ?? null, summary: null, errors: [{ field: code === 'IC_NOT_APPROVED' ? 'reason' : 'stage', message, code }] };
      }
    },
    refreshDealPerformance: async (
      _: unknown,
      args: { dealId: string; asOfDate?: string | null },
      context: Context,
    ) => {
      try {
        const result = await storeDealPerformance(context.supabase, args.dealId, args.asOfDate, context.user?.id ?? null);
        return { dealId: args.dealId, asOfDate: result.asOf, written: result.written, closed: result.closed, unchanged: result.unchanged, errors: [] };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Could not refresh deal performance';
        return { dealId: args.dealId, asOfDate: null, written: 0, closed: 0, unchanged: 0, errors: [{ field: 'dealId', message, code: 'PERFORMANCE_REFRESH_FAILED' }] };
      }
    },
  },
};

function emptyPreview(dealId: string, message: string): AllocationPreview & { errors: Array<{ field: string; message: string; code: string }> } {
  return {
    dealId,
    dealCode: '',
    dealName: '',
    description: '',
    stage: '',
    strategy: '',
    borrower: '',
    sponsor: '',
    pricing: '',
    oid: '',
    leverage: '',
    maturity: '',
    closeDate: '',
    facts: { description: '', stage: '', strategy: '', borrower: '', borrowerId: '', sponsor: '', sponsorId: '', pricing: '', oid: '', leverage: '', maturity: '', closeDate: '' },
    facilitySize: 0,
    targetHold: 0,
    allocated: 0,
    unallocated: 0,
    tranches: [],
    rows: [],
    adjustments: [],
    capacities: [],
    confirmed: false,
    bookings: [],
    errors: [{ field: '', message, code: 'ALLOCATION' }],
  } as AllocationPreview & { errors: Array<{ field: string; message: string; code: string }> };
}
