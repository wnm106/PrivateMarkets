/**
 * The records the cashflow engine projects a deal from: the deal, its tranches and their
 * securities, each security's interest contracts and principal rows, and the forward curves.
 * The Servicing and Performance tabs, and the assistant's surface reader, load them here.
 * Server-safe.
 */
import type { ChildRecord, DealCashflowRecords, TermRecord } from '@tapestrai/graphql/src/lib/cashflow-engine';
import { outcome, type DealDates, type Loaded, type Run } from './common';

export const CASHFLOW_RECORDS = `
  query CashflowRecords(
    $dealId: ID!, $trancheIds: [ID!], $securityIds: [ID!], $hasTranches: Boolean!, $hasSecurities: Boolean!,
    $asOfDate: Date, $knowledgeDate: DateTime
  ) {
    deal: entity(id: $dealId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) { id entityName attributes }
    tranches: entities(filter: { domainCode: "DEAL_TRANCHE", isActive: true, hasChild: { entityId: $dealId, relationshipCode: "TRANCHE_DEAL" } }, pagination: { first: 100 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes } }
    }
    securities: entities(filter: { domainCode: "SECURITY", isActive: true, hasParent: { entityIds: $trancheIds, relationshipCode: "TRANCHE_SECURITY" } }, pagination: { first: 100 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) @include(if: $hasTranches) {
      edges { node { id entityName attributes } }
    }
    contracts: entities(filter: { domainCode: "INTEREST_CONTRACT", isActive: true, hasParent: { entityIds: $securityIds, relationshipCode: "SECURITY_CONTRACT" } }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) @include(if: $hasSecurities) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
    }
    schedule: entities(filter: { domainCode: "AMORTIZATION", isActive: true, hasParent: { entityIds: $securityIds, relationshipCode: "SECURITY_AMORTIZATION" } }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) @include(if: $hasSecurities) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
    }
    curves: entities(filter: { domainCode: "FORWARD_CURVE", isActive: true }, pagination: { first: 50 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes } }
    }
    forwardRates: entities(filter: { domainCode: "FORWARD_RATE", isActive: true }, pagination: { first: 1000 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
    }
  }
`;

interface Node {
  id: string;
  entityName?: string | null;
  attributes: Record<string, unknown>;
  parentRelationships?: Array<{ parentEntityId?: string | null; relationshipCode: string }>;
}

type Edges = { edges: Array<{ node: Node }> } | null | undefined;

function records(list: Edges): TermRecord[] {
  return (list?.edges || []).map(({ node }) => ({ id: node.id, name: node.entityName ?? null, attributes: node.attributes || {} }));
}

function children(list: Edges, relationshipCode: string): ChildRecord[] {
  return (list?.edges || []).map(({ node }) => ({
    id: node.id,
    name: node.entityName ?? null,
    attributes: node.attributes || {},
    parentId: (node.parentRelationships || []).find((rel) => rel.relationshipCode === relationshipCode)?.parentEntityId || null,
  }));
}

/** Load what the engine reads for these tranches. Ids are sorted so the same tranches make the same request. */
export async function loadCashflowRecords(
  run: Run,
  input: { dealId: string; tranches: Array<{ id: string; securityId?: string | null }> } & DealDates,
): Promise<Loaded<DealCashflowRecords>> {
  const trancheIds = [...new Set(input.tranches.map((tranche) => tranche.id))].sort();
  const securityIds = [...new Set(input.tranches.map((tranche) => tranche.securityId).filter((id): id is string => Boolean(id)))].sort();
  const result = await run<{
    deal: Node | null;
    tranches: Edges;
    securities?: Edges;
    contracts?: Edges;
    schedule?: Edges;
    curves: Edges;
    forwardRates: Edges;
  }>(CASHFLOW_RECORDS, {
    dealId: input.dealId,
    trancheIds,
    securityIds,
    hasTranches: trancheIds.length > 0,
    hasSecurities: securityIds.length > 0,
    asOfDate: input.asOfDate,
    knowledgeDate: input.knowledgeDate,
  });
  return outcome(result, () => {
    const deal = result.data?.deal;
    return {
      deal: deal ? { id: deal.id, name: deal.entityName ?? null, attributes: deal.attributes || {} } : null,
      tranches: records(result.data?.tranches),
      securities: records(result.data?.securities),
      contracts: children(result.data?.contracts, 'SECURITY_CONTRACT'),
      schedule: children(result.data?.schedule, 'SECURITY_AMORTIZATION'),
      curves: records(result.data?.curves),
      forwardRates: children(result.data?.forwardRates, 'CURVE_FORWARD_RATE'),
    };
  });
}

/** A stable key for the tranches a load depends on, for effect dependencies. */
export function trancheKey(tranches: Array<{ id: string; securityId?: string | null }>): string {
  return tranches.map((tranche) => `${tranche.id}:${tranche.securityId || ''}`).sort().join('|');
}
