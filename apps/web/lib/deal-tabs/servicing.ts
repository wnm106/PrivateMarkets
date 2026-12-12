/**
 * The deal's servicing tab: its query, load and story, shared by the tab
 * (DealServicing.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import {
  addMonths, EMPTY_RECORDS, positionSchedule, projectDealTranches, shownRate,
  TRUE_UP_LABELS, type DealCashflowRecords, type RateBuild, type RecordedFlow, type TrancheProjection,
} from '@tapestrai/graphql/src/lib/cashflow-engine';
import { loadCashflowRecords, loadRecordedFlows } from './cashflow';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Servicing tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const SERVICING_TAB = {
  label: 'Servicing',
  purpose: 'How the facility runs after close: terms and coupon, our position\'s cash flows month by month (actual months from the cash flows on file, set against what was due, then the forecast), draws on the unfunded commitments, covenants and reporting due.',
};

export const COVENANT_TESTS = `
  query DealCovenantTests($dealId: ID!, $asOfDate: Date) {
    dealCovenantTests(dealId: $dealId, asOfDate: $asOfDate) {
      covenantId value house houseName stale manualOverride
      reported { sourceCode value }
    }
  }
`;

export interface CovenantReading {
  covenantId: string;
  value: number | null;
  house: number | null;
  houseName: string | null;
  stale: boolean;
  manualOverride: boolean;
  reported: Array<{ sourceCode: string; value: number | null }>;
}

export const RATING: Record<string, string> = {
  R1: '1 Exceptional',
  R2: '2 Performing',
  R3: '3 Watch',
  R4: '4 Special mention',
  R5: '5 Default',
};

export const DRAW_TYPES = new Set(['DELAYED_DRAW', 'REVOLVER_DRAW']);

export const DRAW_STATUS: Record<string, string> = {
  PROJECTED: 'Projected',
  SCHEDULED: 'Scheduled',
  PAID: 'Actual',
};

export interface Rel {
  parentEntityId?: string | null;
  childEntityId?: string | null;
  childEntityName?: string | null;
  relationshipCode: string;
}

export interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  parentRelationships?: Rel[];
  childRelationships: Rel[];
}

export interface Tranche {
  id: string;
  name: string;
  size: number;
  holdPct: number;
  securityId?: string | null;
  pricing?: string | null;
  unfunded: boolean;
  equityLinked?: boolean | null;
}

export interface BookRow {
  fundId: string;
  fundName: string;
  level: string;
  cells: Array<{ trancheId: string; amount: number }>;
}

export interface DrawRow {
  id: string;
  date: string;
  purpose: string;
  amount: number;
  share: number;
  status: string;
  trancheId?: string;
  trancheName: string;
}

export interface Covenant {
  id: string;
  name: string;
  direction: string;
  level: number;
  current: number;
  unit: string;
  firstTest: string;
}

export interface Report {
  id: string;
  name: string;
  due: string;
}

/** The deal's servicing status. Rate and principal terms are read by the cashflow engine from the tranche records. */
export interface Terms {
  rating: string;
  mark: number;
  markDate: string;
}

export const BOOK = `
  query ServicingBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    covenants: entities(filter: { domainCode: "DEAL_COVENANT", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "COVENANT_DEAL" } }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    reports: entities(filter: { domainCode: "REPORTING_OBLIGATION", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "REPORT_DEAL" } }, pagination: { first: 400 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
  }
`;

export function text(raw: unknown): string {
  return attributeText(raw).trim();
}

export function amountOf(raw: unknown): number {
  const value = Number(text(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

export function rateOf(raw: unknown): number {
  return amountOf(raw) / 100;
}

export function child(node: Node, code: string): Rel | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code);
}

export function dayStamp(iso: string): number {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(year || 1970, (month || 1) - 1, day || 1);
}

export function formatDay(iso: string, withYear = false): string {
  const stamp = dayStamp(iso);
  return new Date(stamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  });
}

export function millions(amount: number, digits = 1): string {
  const value = amount / 1_000_000;
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}M`;
}

export function plainMillions(amount: number): string {
  return (amount / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function thousands(amount: number | null, blankZero = false): string {
  if (amount == null) return '—';
  const rounded = Math.round(amount / 1000);
  if (blankZero && rounded === 0) return '—';
  const body = Math.abs(rounded).toLocaleString('en-US');
  return rounded < 0 ? `(${body})` : body;
}

export function percent(rate: number): string {
  return `${(rate * 100).toFixed(2)}%`;
}

export function multiple(value: number): string {
  const textValue = value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${textValue}x`;
}

export function cushion(direction: string, level: number, current: number): number {
  if (direction === 'MAX') return level ? (level - current) / level : 0;
  return current ? (current - level) / current : 0;
}

export function covenantStatus(direction: string, level: number, current: number): 'Pass' | 'Watch' | 'Breach' {
  const breached = direction === 'MAX' ? current > level : current < level;
  if (breached) return 'Breach';
  return cushion(direction, level, current) < 0.1 ? 'Watch' : 'Pass';
}

export function held(rows: BookRow[], trancheId: string): number {
  return rows
    .filter((row) => row.level === 'PORTFOLIO')
    .reduce((sum, row) => sum + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0), 0);
}

export interface ServicingLoad {
  terms: Terms;
  /** What the cashflow engine projects the tranches from. */
  records: DealCashflowRecords;
  /** Our positions' cash flows on file, as of As Of and Known: the actual months. */
  recorded: RecordedFlow[];
  covenants: Covenant[];
  reports: Report[];
}

/** The deal's servicing status, the tranches' cashflow records, covenants and reporting dates. */
export async function loadServicing(run: Run, input: { dealId: string; tranches: Array<{ id: string; securityId?: string | null }> } & DealDates): Promise<Loaded<ServicingLoad>> {
  const { dealId } = input;
  const [result, records, recorded] = await Promise.all([
    run<{
      covenants: { edges: Array<{ node: Node }> };
      reports: { edges: Array<{ node: Node }> };
      deal: { attributes: Record<string, unknown> } | null;
    }>(BOOK, { dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
    loadCashflowRecords(run, { dealId, tranches: input.tranches, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
    loadRecordedFlows(run, { tranches: input.tranches, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate }),
  ]);
  if (!('value' in records)) return records;
  if (!('value' in recorded)) return recorded;
  return outcome(result, () => {
    const attributes = result.data?.deal?.attributes || {};
    const terms: Terms = {
      rating: text(attributes.SERVICING_RATING),
      mark: amountOf(attributes.SERVICING_MARK),
      markDate: text(attributes.SERVICING_MARK_DATE).slice(0, 10),
    };
    // Only this deal's covenants and reports: the query reads the ones linked to it.
    const covenants = (result.data?.covenants.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'COVENANT_DEAL')?.childEntityId === dealId)
      .map((node): Covenant => ({
        id: node.id,
        name: node.entityName,
        direction: text(node.attributes.COVENANT_DIRECTION),
        level: amountOf(node.attributes.COVENANT_LEVEL),
        current: amountOf(node.attributes.COVENANT_CURRENT),
        unit: text(node.attributes.COVENANT_UNIT),
        firstTest: text(node.attributes.COVENANT_FIRST_TEST).slice(0, 10),
      }));
    const reports = (result.data?.reports.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'REPORT_DEAL')?.childEntityId === dealId)
      .map((node): Report => ({
        id: node.id,
        name: node.entityName,
        due: text(node.attributes.REPORT_DUE_DATE).slice(0, 10),
      }))
      .sort((a, b) => a.due.localeCompare(b.due));
    return { terms, records: records.value, recorded: recorded.value, covenants, reports };
  });
}

/** Each covenant's test: the value under the deal's own definition, the certificate and the house figure, by covenant. */
export async function loadCovenantReadings(run: Run, input: { dealId: string; asOfDate?: string | null }): Promise<Record<string, CovenantReading>> {
  const result = await run<{ dealCovenantTests: CovenantReading[] }>(COVENANT_TESTS, { dealId: input.dealId, asOfDate: input.asOfDate || undefined });
  const next: Record<string, CovenantReading> = {};
  for (const reading of result.data?.dealCovenantTests || []) next[reading.covenantId] = reading;
  return next;
}

/** One tranche's rate on a date: the projected period that date falls in, or the first. */
export function rateOn(projection: TrancheProjection, date: string): RateBuild | null {
  const periods = projection.projection?.periods || [];
  return (periods.find((period) => period.start <= date && date < period.end) || periods[0])?.rate ?? null;
}

/** Months after As Of the roll-forward shows, and actual months before it. */
export const FORECAST_MONTHS = 24;
export const ACTUAL_MONTHS = 12;

/**
 * The months the roll-forward shows. Before close (or with no close), 25 months from close. Once
 * closed, the last year of actual months and two years of forecast from As Of; balances still roll
 * from close.
 */
export function scheduleWindow(input: { closeDate?: string | null; asOfDate: string; live: boolean }): { months?: number; showFrom?: string } {
  if (!input.live || !input.closeDate) return {};
  const close = input.closeDate.slice(0, 7);
  const asOf = input.asOfDate.slice(0, 7);
  if (asOf <= close) return {};
  const index = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;
  const elapsed = index(asOf) - index(close);
  const first = addMonths(`${asOf}-01`, -ACTUAL_MONTHS).slice(0, 7);
  return { months: elapsed + FORECAST_MONTHS + 1, showFrom: first > close ? first : close };
}

/** What the tab draws: our draws, the projected schedule and each fund's funded and unfunded hold, for the tranches picked. */
export function servicingView(input: {
  records: DealCashflowRecords | null; recorded?: RecordedFlow[] | null; terms: Terms | null; tranches: Tranche[]; rows: BookRow[];
  closeDate?: string | null; asOfDate: string; stage?: string | null; trancheId: string;
}) {
  const { terms, tranches, rows, closeDate, asOfDate, stage, trancheId } = input;
  const records = input.records || EMPTY_RECORDS;
  const debt = tranches.filter((tranche) => !tranche.equityLinked);
  // The engine projects each facility; our share comes from the grid, so an allocation edit
  // reworks it here without reading the records again.
  const projections = projectDealTranches({ closeDate, tranches: debt, held: (id) => held(rows, id), records });
  const shareOf = new Map(projections.map((row) => [row.tranche.id, row.share]));

  const draws = (() => {
    const trancheBySecurity = new Map(debt.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche]));
    return records.schedule
      .filter((node) => DRAW_TYPES.has(text(node.attributes.AMORT_TYPE)))
      .map((node): DrawRow | null => {
        const tranche = node.parentId ? trancheBySecurity.get(node.parentId) : undefined;
        if (!tranche) return null;
        const facility = amountOf(node.attributes.AMORT_PRINCIPAL_AMOUNT);
        return {
          id: node.id,
          date: text(node.attributes.AMORT_DATE).slice(0, 10),
          purpose: node.name || 'Draw',
          amount: facility,
          share: facility * (shareOf.get(tranche.id) || 0),
          status: text(node.attributes.AMORT_STATUS) || 'PROJECTED',
          trancheId: tranche.id,
          trancheName: tranche.name,
        };
      })
      .filter((row): row is DrawRow => Boolean(row))
      .sort((a, b) => a.date.localeCompare(b.date));
  })();

  const selected = trancheId === 'ALL' ? debt : debt.filter((tranche) => tranche.id === trancheId);
  const picked = projections.filter((row) => selected.some((tranche) => tranche.id === row.tranche.id));
  const fundedTranches = selected.filter((tranche) => !tranche.unfunded);
  const unfundedTranches = selected.filter((tranche) => tranche.unfunded);
  const initialFunded = fundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const initialUnfunded = unfundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const sizedDraws = draws.map((draw) => ({ ...draw, our: draw.share }));

  const live = stage === 'CLOSED';
  const schedule = positionSchedule(picked, { closeDate, asOfDate, funded: live, ...scheduleWindow({ closeDate, asOfDate, live }), recorded: live ? input.recorded || [] : undefined });

  // Today's rate on the funded debt, weighted by our hold: index (after floor or cap) plus spread.
  const rateDate = closeDate && closeDate > asOfDate ? closeDate : asOfDate;
  const fundedRates = projections
    .filter((row) => !row.tranche.unfunded && row.held > 0)
    .map((row) => ({ name: row.tranche.name, held: row.held, build: rateOn(row, rateDate) }))
    .filter((row): row is { name: string; held: number; build: RateBuild } => Boolean(row.build));
  const fundedWeight = fundedRates.reduce((sum, row) => sum + row.held, 0);
  const weighted = (pick: (build: RateBuild) => number) => (fundedWeight ? fundedRates.reduce((sum, row) => sum + pick(row.build) * row.held, 0) / fundedWeight : 0);
  const coupon = weighted((build) => build.allIn);
  const indexRate = weighted((build) => shownRate(build).index);
  const spread = weighted((build) => shownRate(build).spread);
  // Each assumption once, with the tranches it applies to; "all tranches" when it applies to every one.
  const byLine = new Map<string, string[]>();
  for (const row of picked) {
    for (const line of row.projection?.assumptions || []) byLine.set(line, [...(byLine.get(line) || []), row.tranche.name]);
  }
  const assumptions = [...byLine].map(([line, names]) => (picked.length > 1 && names.length < picked.length ? `${names.join(', ')}: ${line}` : line));
  const failedChecks = picked.flatMap((row) => (row.projection?.checks || []).filter((check) => !check.ok).map((check) => `${row.tranche.name}: ${check.name}. ${check.detail}`));
  const showPik = Boolean(schedule?.months.some((month) => month.pikRate > 0));

  const fundCount = rows.filter((row) => row.level === 'PORTFOLIO' && debt.some((tranche) => !tranche.unfunded && (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 0)).length;
  const drawnToDate = sizedDraws.filter((draw) => draw.date && draw.date <= asOfDate).reduce((sum, draw) => sum + draw.our, 0);
  const nextPayment = schedule?.payments.find((payment) => payment.date >= asOfDate) || schedule?.payments[0];
  const horizon = closeDate ? addMonths(closeDate, 12) : '';
  const drawsInView = sizedDraws.filter((draw) => draw.date && horizon && draw.date <= horizon);
  const usage = rows
    .filter((row) => row.level === 'PORTFOLIO')
    .map((row) => {
      const funded = debt.filter((tranche) => !tranche.unfunded).reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
      const unfunded = debt.filter((tranche) => tranche.unfunded).reduce((sum, tranche) => sum + (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0), 0);
      const share = initialUnfunded > 0 ? unfunded / initialUnfunded : 0;
      const upcoming = drawsInView.reduce((sum, draw) => sum + draw.our, 0) * share;
      return { id: row.fundId, name: row.fundName, funded, unfunded, upcoming, remaining: Math.max(0, unfunded - upcoming) };
    })
    .filter((row) => row.funded > 0 || row.unfunded > 0);
  return {
    draws, debt, selected, fundedTranches, unfundedTranches, initialFunded, initialUnfunded, spread, indexRate, sizedDraws,
    projections, picked, schedule, live, fundCount, drawnToDate, nextPayment, coupon, fundedRates, rateDate, horizon, drawsInView,
    usage, assumptions, failedChecks, showPik, terms,
  };
}

/** The rate build in words, for right-click and the assistant. */
export function rateWords(build: RateBuild): string {
  if (build.kind === 'FIXED') return `Fixed ${percent(build.allIn)}`;
  const from = build.indexFrom === 'CURVE' ? 'forward curve' : build.indexFrom === 'FIXING' ? 'contract fixing' : build.indexFrom === 'FLAT' ? 'flat index rate' : 'no index';
  const floor = build.floor != null ? `, floor ${percent(build.floor)}${build.floorBound ? ' (binding)' : ''}` : '';
  const cap = build.cap != null ? `, cap ${percent(build.cap)}${build.capBound ? ' (binding)' : ''}` : '';
  const adjustment = build.adjustment ? ` + adjustment ${percent(build.adjustment)}` : '';
  return `Index ${percent(build.index ?? 0)} (${from})${floor}${cap}${adjustment} + spread ${percent(build.spread)} = ${percent(build.allIn)}`;
}

export type ServicingView = ReturnType<typeof servicingView>;

/** The tab as the assistant reads it. */
export function servicingTab(input: {
  view: ServicingView; terms: Terms | null; covenants: Covenant[]; readings: Record<string, CovenantReading>; reports: Report[];
}): SurfaceTab {
  const { terms, covenants, readings, reports } = input;
  const { coupon, indexRate, spread, fundedRates, drawnToDate, nextPayment, usage, sizedDraws, schedule, assumptions, failedChecks, picked } = input.view;
  return {
  ...SERVICING_TAB,
  howToRead: "Pro forma until the deal funds. Cash flows are projected by the cashflow engine from each tranche's own terms: interest contracts first, then the security, then the tranche pricing, then the deal's servicing fields. Once the deal is closed, a month before the As Of month is actual: its drawdowns, repayments, paid cash, capitalised PIK and cash flow are the cash flows on file for our positions in the tranches (POSITION_CASHFLOW), read as of As Of and Known, not the ledger; its index rate, coupon, cash interest and undrawn fee are still what the terms accrued, so accrued cash carries any interest not received. expected is the interest and fees due on payments dated in the month at our share, received is what was received for them (a receipt pays the payment period that ended before it came in, and an excess first pays an earlier payment still short), difference is received less expected (below zero is still owed), and status is Settled, Short, Unpaid or Owed back. Forecast months run the projection at the balance our positions actually hold at the cut. Once closed, rollForward shows the last 12 actual months and 24 forecast months; before, 25 months from close. fromRecords is false when the past months are projection only; recordedCount is how many cash flows on file were read. coupon is the funded debt's cash rate today, weighted by our hold: the index (forward curve, a contract fixing, or the deal's flat index rate) after any floor or cap, plus the spread; a fixed coupon shows as spread over a zero index. assumptions lists every term the projection had to assume. payments are our share by payment date; a past one carries received, difference and status. funds shows funded and unfunded commitments per fund. draws are scheduled or actual, by status. covenants: calculated is the value under the deal's own definition, certificate is the borrower's reported figure, house is the same borrower under the house standard; status is Pass, Watch (inside a 10% cushion) or Breach.",
  data: {
    terms,
    coupon,
    indexRate,
    spread,
    rates: fundedRates.map((row) => ({ tranche: row.name, held: row.held, rate: rateWords(row.build) })),
    tranches: picked.map((row) => ({
      tranche: row.tranche.name,
      share: row.share,
      maturity: row.terms?.maturityDate ?? null,
      frequency: row.terms?.frequency ?? null,
      dayCount: row.terms?.dayCount ?? null,
      amortization: row.terms?.amortization.method ?? null,
    })),
    assumptions,
    failedChecks,
    drawnToDate,
    nextPayment: nextPayment ? { date: nextPayment.date, total: nextPayment.total, interest: nextPayment.interest } : null,
    fromRecords: schedule?.fromRecords ?? false,
    recordedCount: schedule?.recordedCount ?? 0,
    rollForward: (schedule?.months || []).map((month) => ({
      month: month.label,
      actual: month.actual,
      opening: month.opening,
      drawdown: month.drawdown,
      repayment: month.repayment,
      coupon: month.coupon,
      cashInterest: month.cashInterest,
      undrawnFee: month.undrawnFee,
      accruedCash: month.accruedCash,
      paidCash: month.paidCash,
      expected: month.expected,
      received: month.received,
      difference: month.difference,
      status: month.status ? TRUE_UP_LABELS[month.status] : null,
      capitalisedPik: month.capitalisedPik,
      closing: month.closing,
      cashFlow: month.cashFlow,
    })),
    payments: (schedule?.payments || []).slice(0, 24).map((payment) => ({
      date: payment.date, interest: payment.interest, fees: payment.fees, amortization: payment.amortization, pik: payment.pik, projected: payment.projected,
      ...(payment.status ? { received: payment.received, difference: payment.difference, status: TRUE_UP_LABELS[payment.status] } : {}),
    })),
    funds: usage,
    draws: sizedDraws.slice(0, 24).map((draw) => ({
      date: draw.date,
      purpose: draw.purpose,
      amount: draw.amount,
      status: draw.status,
      tranche: draw.trancheName,
    })),
    covenants: covenants.map((row) => {
      const reading = readings[row.id];
      const certificate = reading?.reported.find((item) => item.sourceCode !== 'MANUAL');
      return {
        name: row.name,
        direction: row.direction,
        level: row.level,
        calculated: row.current,
        unit: row.unit,
        firstTest: row.firstTest || null,
        status: covenantStatus(row.direction, row.level, row.current),
        cushion: Math.round(cushion(row.direction, row.level, row.current) * 100) / 100,
        certificate: certificate?.value ?? null,
        house: reading?.house ?? null,
        houseDefinition: reading?.houseName ?? null,
        needsRecalculating: Boolean(reading?.stale),
        manualOverride: Boolean(reading?.manualOverride),
      };
    }),
    reports: reports.map((row) => ({ name: row.name, due: row.due })),
  },
};
}
