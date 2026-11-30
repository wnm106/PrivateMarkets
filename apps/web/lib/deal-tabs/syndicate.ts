/**
 * The deal's Syndicate tab: who holds the facility. Its query, load, book and story, shared by
 * the tab (components/allocation/DealSyndicate.tsx) and the assistant's surface reader.
 */
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
import { outcome, type DealDates, type Loaded, type Run, type SurfaceTab } from './common';

/** What the Syndicate tab is, for the assistant. The deal page publishes it before the tab has loaded. */
export const SYNDICATE_TAB = {
  label: 'Syndicate',
  purpose: 'Who holds the facility: our hold, outside lenders and orders, and how much is still to place.',
};

export const ROLE: Record<string, string> = {
  PARTICIPANT: 'Participant',
  ADMINISTRATIVE_AGENT: 'Administrative agent',
  LEAD_ARRANGER: 'Lead arranger',
  JOINT_LEAD: 'Joint lead',
};

const LENDER_TYPE: Record<string, string> = {
  BANK: 'Bank',
  INSURANCE: 'Insurance',
  CREDIT_FUND: 'Credit fund',
};

const ASSIGNMENT: Record<string, string> = {
  NOT_ISSUED: 'Not issued',
  ISSUED: 'Issued',
  PARTIALLY_SIGNED: 'Partially signed',
  EXECUTED: 'Executed',
};

const STATUS: Record<string, string> = {
  NOT_LAUNCHED: 'Not launched',
  LAUNCHED: 'Launched',
  ALLOCATED: 'Allocated',
  CLOSED: 'Closed',
};

interface Rel {
  childEntityId: string;
  childEntityName: string;
  relationshipCode: string;
}

interface Node {
  id: string;
  entityName: string;
  attributes: Record<string, unknown>;
  childRelationships: Rel[];
}

/** A tranche of the deal, as the allocation preview gives it. */
export interface SyndicateTranche {
  id: string;
  name: string;
  label?: string | null;
  size: number;
  instrumentType: string;
  equityLinked?: boolean | null;
  securityId?: string | null;
  rank?: number | null;
}

/** One fund's row of the allocation grid. */
export interface SyndicateBookRow {
  fundId: string;
  fundName: string;
  level: string;
  cells: Array<{ trancheId: string; amount: number }>;
}

export interface Seat {
  id: string;
  name: string;
  house: boolean;
  role: string;
  order: number;
  documents: string;
  lenderId?: string;
  lenderType: string;
  funds: Array<{ id: string; name: string }>;
}

export interface Order {
  id: string;
  seatId: string;
  trancheId: string;
  ordered: number;
  allocated: number;
}

const BOOK = `
  query SyndicateBook($dealId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    seats: entities(filter: { domainCode: "SYNDICATE_SEAT", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "SEAT_DEAL" } }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    orders: entities(filter: { domainCode: "SYNDICATE_ORDER", isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    lenders: entities(filter: { domainCode: "LENDER", isActive: true }, pagination: { first: 200 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes childRelationships { childEntityId childEntityName relationshipCode } } }
    }
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { attributes }
  }
`;

function named(raw: unknown, labels: Record<string, string>): string {
  const text = attributeText(raw).trim();
  return labels[text] || text;
}

function amountOf(raw: unknown): number {
  const value = Number(attributeText(raw).replace(/[$,]/g, ''));
  return Number.isFinite(value) ? value : 0;
}

function isHouse(raw: unknown): boolean {
  const text = attributeText(raw).trim().toLowerCase();
  return text === 'true' || text === 't' || text === '1' || text === 'yes';
}

function child(node: Node, code: string): Rel | undefined {
  return node.childRelationships.find((rel) => rel.relationshipCode === code);
}

function children(node: Node, code: string): Rel[] {
  return node.childRelationships.filter((rel) => rel.relationshipCode === code);
}

export interface SyndicateLoad {
  seats: Seat[];
  orders: Order[];
  /** The deal's syndicate status, as labelled. */
  status: string;
}

/** The deal's seats, their orders and the syndicate status. */
export async function loadSyndicate(run: Run, input: { dealId: string } & DealDates): Promise<Loaded<SyndicateLoad>> {
  const { dealId } = input;
  const result = await run<{
    seats: { edges: Array<{ node: Node }> };
    orders: { edges: Array<{ node: Node }> };
    lenders: { edges: Array<{ node: Node }> };
    deal: { attributes: Record<string, unknown> } | null;
  }>(BOOK, { dealId, asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate });
  return outcome(result, () => {
    const lenders = new Map((result.data?.lenders.edges || []).map((edge) => [edge.node.id, edge.node]));
    const seatNodes = (result.data?.seats.edges || [])
      .map((edge) => edge.node)
      .filter((node) => child(node, 'SEAT_DEAL')?.childEntityId === dealId);
    const seats = seatNodes.map((node) => {
      const lenderId = child(node, 'SEAT_LENDER')?.childEntityId;
      const lender = lenderId ? lenders.get(lenderId) : undefined;
      return {
        id: node.id,
        name: lender?.entityName || node.entityName,
        house: isHouse(node.attributes?.SEAT_IS_HOUSE),
        role: named(node.attributes?.SEAT_ROLE, ROLE) || 'Participant',
        order: amountOf(node.attributes?.SEAT_DISPLAY_ORDER),
        documents: named(node.attributes?.ASSIGNMENT_STATUS, ASSIGNMENT) || 'Not issued',
        lenderId,
        lenderType: named(lender?.attributes?.LENDER_TYPE, LENDER_TYPE),
        funds: children(node, 'SEAT_FUND').map((rel) => ({ id: rel.childEntityId, name: rel.childEntityName })),
      };
    });
    const seatIds = new Set(seatNodes.map((node) => node.id));
    const orders = (result.data?.orders.edges || []).map((edge) => edge.node).flatMap((node) => {
      const seatId = child(node, 'ORDER_SEAT')?.childEntityId;
      const trancheId = child(node, 'ORDER_TRANCHE')?.childEntityId;
      if (!seatId || !trancheId || !seatIds.has(seatId)) return [];
      return [{
        id: node.id,
        seatId,
        trancheId,
        ordered: amountOf(node.attributes?.ORDER_AMOUNT),
        allocated: amountOf(node.attributes?.ORDER_ALLOCATED_AMOUNT),
      }];
    });
    const stored = attributeText(result.data?.deal?.attributes?.SYNDICATE_STATUS);
    return { seats, orders, status: STATUS[stored] || stored };
  });
}

/** The book the tab draws: per tranche ours, outside and ordered, the totals and the lenders listed. */
export function syndicateBook(input: { tranches: SyndicateTranche[]; rows: SyndicateBookRow[]; seats: Seat[]; orders: Order[] }) {
  const { tranches, rows, seats, orders } = input;
  const debt = tranches.filter((tranche) => !tranche.equityLinked);
  const shown = debt.length ? debt : tranches;
  const portfolios = rows.filter((row) => row.level === 'PORTFOLIO');
  const ours = (trancheId: string) => portfolios.reduce((total, row) => (
    total + (row.cells.find((cell) => cell.trancheId === trancheId)?.amount || 0)
  ), 0);
  const outside = (trancheId: string) => orders
    .filter((order) => order.trancheId === trancheId && !seats.find((seat) => seat.id === order.seatId)?.house)
    .reduce((total, order) => total + order.allocated, 0);
  const ordered = (trancheId: string) => {
    const house = ours(trancheId);
    const external = orders
      .filter((order) => order.trancheId === trancheId)
      .reduce((total, order) => total + order.ordered, 0);
    return house + external;
  };
  const facility = shown.reduce((total, tranche) => total + tranche.size, 0);
  const ourTotal = shown.reduce((total, tranche) => total + ours(tranche.id), 0);
  const otherTotal = shown.reduce((total, tranche) => total + outside(tranche.id), 0);
  const orderTotal = shown.reduce((total, tranche) => total + ordered(tranche.id), 0);
  const gap = facility - ourTotal - otherTotal;
  const lenders = seats.filter((seat) => !seat.house);
  const house = seats.find((seat) => seat.house);
  const liveFunds = rows
    .filter((row) => row.level === 'PORTFOLIO' && shown.some((tranche) => (row.cells.find((cell) => cell.trancheId === tranche.id)?.amount || 0) > 1000))
    .map((row) => ({ id: row.fundId, name: row.fundName }));
  const funds = liveFunds.length ? liveFunds : (house?.funds || []);
  const listed = [
    ...(ourTotal > 0 || house ? [{
      id: house?.id || 'house',
      house: true,
      name: 'Our funds',
      role: house?.role || 'Participant',
      documents: house?.documents || 'Not issued',
      lenderId: undefined as string | undefined,
      lenderType: '',
      funds,
    }] : []),
    ...lenders.slice().sort((left, right) => left.order - right.order || left.name.localeCompare(right.name)),
  ];
  return { shown, ours, outside, ordered, facility, ourTotal, otherTotal, orderTotal, gap, lenders, house, funds, listed };
}

export type SyndicateBook = ReturnType<typeof syndicateBook>;

/** The tab as the assistant reads it. */
export function syndicateTab(book: SyndicateBook, status: string): SurfaceTab {
  return {
    ...SYNDICATE_TAB,
    howToRead: 'gap is the facility not yet placed: positive means still to place, negative means placed above the facility. ours, outside and ordered are per tranche.',
    data: {
      status: status || null,
      facility: book.facility,
      ourHold: book.ourTotal,
      outside: book.otherTotal,
      ordered: book.orderTotal,
      gap: book.gap,
      tranches: book.shown.map((tranche) => ({
        name: tranche.name,
        size: tranche.size,
        ours: book.ours(tranche.id),
        outside: book.outside(tranche.id),
        ordered: book.ordered(tranche.id),
      })),
      lenders: book.listed.map((seat) => ({
        name: seat.name,
        house: seat.house,
        role: seat.role,
        type: seat.lenderType,
      })),
    },
  };
}
