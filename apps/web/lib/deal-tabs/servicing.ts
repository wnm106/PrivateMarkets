/**
 * The deal's servicing tab: its query, load and story, shared by the tab
 * (DealServicing.tsx) and the assistant's surface reader. Server-safe.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import { addMonths, heldShare, projectSchedule, spreadFromPricing, type ScheduleDraw } from '@tapestrai/graphql/src/lib/servicing-schedule';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Servicing tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const SERVICING_TAB = {
  label: 'Servicing',
  purpose: 'How the facility runs after close: terms and coupon, draws on the unfunded commitments, covenants and reporting due.',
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

export interface Terms {
  indexRate: number;
  undrawnFeeRate: number;
  pikRate: number;
  amortizationRate: number;
  rating: string;
  mark: number;
  markDate: string;
}

export const BOOK = `
  query ServicingBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    draws: entities(filter: { domainCode: "AMORTIZATION", isActive: true }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
    }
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
  drawNodes: Node[];
  covenants: Covenant[];
  reports: Report[];
}

/** The deal's servicing terms, scheduled draws, covenants and reporting dates. */
export async function loadServicing(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<ServicingLoad>> {
  const { dealId } = input;
  const result = await run<{
    draws: { edges: Array<{ node: Node }> };
    covenants: { edges: Array<{ node: Node }> };
    reports: { edges: Array<{ node: Node }> };
    deal: { attributes: Record<string, unknown> } | null;
  }>(BOOK, { dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate });
  return outcome(result, () => {
    const attributes = result.data?.deal?.attributes || {};
    const terms: Terms = {
      indexRate: rateOf(attributes.SERVICING_INDEX_RATE),
      undrawnFeeRate: rateOf(attributes.SERVICING_UNDRAWN_FEE_PCT),
      pikRate: rateOf(attributes.SERVICING_PIK_RATE),
      amortizationRate: rateOf(attributes.SERVICING_AMORTIZATION_PCT),
      rating: text(attributes.SERVICING_RATING),
      mark: amountOf(attributes.SERVICING_MARK),
      markDate: text(attributes.SERVICING_MARK_DATE).slice(0, 10),
    };
    const drawNodes = (result.data?.draws.edges || []).map((edge) => edge.node);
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
    return { terms, drawNodes, covenants, reports };
  });
}

/** Each covenant's test: the value under the deal's own definition, the certificate and the house figure, by covenant. */
export async function loadCovenantReadings(run: Run, input: { dealId: string; asOfDate?: string | null }): Promise<Record<string, CovenantReading>> {
  const result = await run<{ dealCovenantTests: CovenantReading[] }>(COVENANT_TESTS, { dealId: input.dealId, asOfDate: input.asOfDate || undefined });
  const next: Record<string, CovenantReading> = {};
  for (const reading of result.data?.dealCovenantTests || []) next[reading.covenantId] = reading;
  return next;
}

/** What the tab draws: our draws, the payment schedule and each fund's funded and unfunded hold, for the tranches picked. */
export function servicingView(input: {
  drawNodes: Node[]; terms: Terms | null; tranches: Tranche[]; rows: BookRow[];
  closeDate?: string | null; asOfDate: string; stage?: string | null; trancheId: string;
}) {
  const { drawNodes, terms, tranches, rows, closeDate, asOfDate, stage, trancheId } = input;
  // Our share of each draw comes from the grid, so an allocation edit reworks
  // it here without reading the records again.
  const draws = (() => {
    const trancheBySecurity = new Map(tranches.filter((tranche) => tranche.securityId).map((tranche) => [tranche.securityId as string, tranche]));
    return drawNodes
      .filter((node) => DRAW_TYPES.has(text(node.attributes.AMORT_TYPE)))
      .map((node): DrawRow | null => {
        const securityId = (node.parentRelationships || []).find((rel) => rel.relationshipCode === 'SECURITY_AMORTIZATION')?.parentEntityId;
        const tranche = securityId ? trancheBySecurity.get(securityId) : undefined;
        if (!tranche) return null;
        const facility = amountOf(node.attributes.AMORT_PRINCIPAL_AMOUNT);
        return {
          id: node.id,
          date: text(node.attributes.AMORT_DATE).slice(0, 10),
          purpose: node.entityName,
          amount: facility,
          share: heldShare(facility, tranche.holdPct, tranche.size, held(rows, tranche.id)),
          status: text(node.attributes.AMORT_STATUS) || 'PROJECTED',
          trancheId: tranche.id,
          trancheName: tranche.name,
        };
      })
      .filter((row): row is DrawRow => Boolean(row))
      .sort((a, b) => a.date.localeCompare(b.date));
  })();


  const debt = tranches.filter((tranche) => !tranche.equityLinked);
  const selected = trancheId === 'ALL' ? debt : debt.filter((tranche) => tranche.id === trancheId);
  const fundedTranches = selected.filter((tranche) => !tranche.unfunded);
  const unfundedTranches = selected.filter((tranche) => tranche.unfunded);
  const initialFunded = fundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const initialUnfunded = unfundedTranches.reduce((sum, tranche) => sum + held(rows, tranche.id), 0);
  const spread = spreadFromPricing((fundedTranches[0] || selected[0])?.pricing);
  const sizedDraws = draws.map((draw) => ({
    ...draw,
    our: draw.share,
  }));
  const viewDraws: ScheduleDraw[] = sizedDraws
    .filter((draw) => !draw.trancheId || selected.some((tranche) => tranche.id === draw.trancheId))
    .map((draw) => ({ date: draw.date, amount: draw.our, trancheId: draw.trancheId || '' }));

  const schedule = (() => {
    if (!closeDate || !terms) return null;
    return projectSchedule({
      closeDate,
      asOfDate,
      funded: stage === 'CLOSED',
      indexRate: terms.indexRate,
      spread,
      undrawnFeeRate: terms.undrawnFeeRate,
      pikRate: terms.pikRate,
      amortizationRate: terms.amortizationRate,
      initialFunded,
      initialUnfunded,
      amortizeDraws: fundedTranches.length === 0 && unfundedTranches.length > 0,
      draws: viewDraws,
    });
  })();

  const live = stage === 'CLOSED';
  const fundCount = rows.filter((row) => row.level === 'PORTFOLIO' && debt.some((tranche) => !tranche.unfunded && (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 0)).length;
  const drawnToDate = sizedDraws.filter((draw) => draw.date && draw.date <= asOfDate).reduce((sum, draw) => sum + draw.our, 0);
  const nextPayment = schedule?.payments.find((payment) => payment.date >= asOfDate) || schedule?.payments[0];
  const coupon = (terms?.indexRate || 0) + spread;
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
  return { draws, debt, selected, fundedTranches, unfundedTranches, initialFunded, initialUnfunded, spread, sizedDraws, viewDraws, schedule, live, fundCount, drawnToDate, nextPayment, coupon, horizon, drawsInView, usage };
}

export type ServicingView = ReturnType<typeof servicingView>;

/** The tab as the assistant reads it. */
export function servicingTab(input: {
  view: ServicingView; terms: Terms | null; covenants: Covenant[]; readings: Record<string, CovenantReading>; reports: Report[];
}): SurfaceTab {
  const { terms, covenants, readings, reports } = input;
  const { coupon, drawnToDate, nextPayment, usage, sizedDraws } = input.view;
  return {
  ...SERVICING_TAB,
  howToRead: "Pro forma until the deal funds. funds shows funded and unfunded commitments per fund. draws are scheduled or actual, by status. covenants: calculated is the value under the deal's own definition, certificate is the borrower's reported figure, house is the same borrower under the house standard; status is Pass, Watch (inside a 10% cushion) or Breach.",
  data: {
    terms,
    coupon,
    drawnToDate,
    nextPayment: nextPayment ? { date: nextPayment.date, total: nextPayment.total, interest: nextPayment.interest } : null,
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
