/**
 * The deal's Funding tab: its load and story, shared by the tab (DealFunding.tsx) and the
 * assistant's surface reader. Server-safe.
 *
 * It reads the operations book for the deal's funds and runs the Operations hub's own view
 * functions on it (surfaces/operations/src/lib/view.ts), so a fund's funding split, readiness,
 * lead-time steps and cash ladder read the same here as on the hub.
 */
import type { OperationsBook } from '../../../../surfaces/operations/src/lib/data';
import { Ctx, dealFundingView, type DealFundingView } from '../../../../surfaces/operations/src/lib/view';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

export type { DealFundingView };

/** What the Funding tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const FUNDING_TAB = {
  label: 'Funding',
  purpose: 'How each fund pays for its share of the deal (cash, leverage line, capital call), whether each is ready, the steps and their last days counted back from the close, and what the funding does to each fund\'s free cash.',
};

export const FUNDING_HOW_TO_READ = 'Amounts are dollars at the As Of date. funds: one row per fund funding plan (and per fund share of a projected delayed draw), split into cash, leverage line and capital call; ready means every check passes (approved, free cash covers the cash part after the fund\'s earlier fundings, notice dates for the line and call parts, a payment instructed within two business days of the date). steps are counted back from the close in business days (weekdays; holidays are not taken out): a capital call notice by the fund\'s Capital Call Notice (days), a line draw notice by its Line Draw Notice (days) (a vehicle with none uses its parent fund\'s), the plan approved by the first notice, the payment two business days before. status unset means the fund has no notice term, so the step has no date. ladders: each fund\'s free cash (unrestricted bank cash plus every dated flow, as the Operations hub\'s Cash ladder) just before the close and just after it, and the lowest point from the close to eight weeks after, with the deal and without it. pushesBelow: the deal takes the fund below its minimum buffer where it would otherwise stay above it.';

const BOOK = `query DealFundingBook($fundIds: [ID!], $asOfDate: Date, $knowledgeDate: DateTime) {
  operationsBook(fundIds: $fundIds, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate)
}`;

/** The As Of date and Knowledge date as the book reads them: a bare Knowledge day means the end of that day. */
function knowledgeArg(knowledgeDate: string | null | undefined): string | null {
  const text = (knowledgeDate || '').trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const today = new Date().toISOString().slice(0, 10);
    return text >= today ? null : `${text}T23:59:59.999Z`;
  }
  return text;
}

/**
 * The operations book for the funds the deal is allocated across (and their parent funds, whose
 * notice terms a vehicle falls back to), worked into the deal's funding view.
 */
export async function loadFunding(run: Run, input: { dealId: string; fundIds: string[] } & DealDates): Promise<Loaded<DealFundingView>> {
  const fundIds = [...new Set(input.fundIds.filter(Boolean))];
  if (!fundIds.length) return { value: emptyView() };
  const result = await run<{ operationsBook: OperationsBook }>(BOOK, { fundIds, asOfDate: input.asOfDate || null, knowledgeDate: knowledgeArg(input.knowledgeDate) });
  return outcome(result, () => (result.data?.operationsBook ? dealFundingView(new Ctx(result.data.operationsBook), input.dealId) : emptyView()));
}

function emptyView(): DealFundingView {
  return { rows: [], total: 0, cash: 0, line: 0, call: 0, notReady: 0, calendar: { events: [], steps: [], overdue: 0, dueSoon: 0, unset: 0, next30: 0 }, ladders: [] };
}

const r0 = (v: number | null | undefined) => (v == null ? null : Math.round(v));

/** The tab as the assistant reads it. */
export function fundingTab(view: DealFundingView | null, closeDate?: string | null): SurfaceTab {
  if (!view) return { ...FUNDING_TAB, howToRead: FUNDING_HOW_TO_READ, data: null };
  const open = view.calendar.steps.filter((x) => !x.step.done);
  return {
    ...FUNDING_TAB,
    howToRead: FUNDING_HOW_TO_READ,
    data: {
      closeDate: closeDate || null,
      total: r0(view.total), fromCash: r0(view.cash), fromLine: r0(view.line), fromCall: r0(view.call), notReady: view.notReady,
      stepsOverdue: view.calendar.overdue, stepsDueIn5BusinessDays: view.calendar.dueSoon, noticeTermsNotSet: view.calendar.unset,
      funds: view.rows.map((r) => ({
        fund: r.fund, kind: r.kind === 'NEW_DEAL' ? 'Deal funding' : 'Delayed draw', date: r.date || null, amount: r0(r.amount), cash: r0(r.cash), line: r0(r.line), call: r0(r.call),
        status: r.status, ready: r.ready, stale: r.stale, failing: r.checks.filter((c) => !c.ok).map((c) => c.note),
      })),
      steps: view.calendar.steps.map(({ event, step }) => ({ doBy: step.dueBy, step: step.label, status: step.status, leadBusinessDays: step.lead, fund: event.fund, eventDate: event.date, note: step.note })),
      openSteps: open.length,
      ladders: view.ladders.map((l) => ({
        fund: l.fund, close: l.close, dealCash: r0(l.dealCash), buffer: r0(l.buffer), before: r0(l.before), after: r0(l.after),
        lowestWithDeal: r0(l.lowestWith), lowestWithoutDeal: r0(l.lowestWithout), lowestFrom: l.lowestWeek, pushesBelow: l.pushesBelow, belowAnyway: l.belowAnyway,
      })),
    },
  };
}
