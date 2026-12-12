/**
 * The records the cashflow engine projects a deal from: the deal, its tranches and their
 * securities, each security's interest contracts and principal rows, and the forward curves.
 * The Servicing and Performance tabs, and the assistant's surface reader, load them here.
 * Server-safe.
 */
import type { ChildRecord, DealCashflowRecords, RecordedFlow, TermRecord } from '@tapestrai/graphql/src/lib/cashflow-engine';
import { attributeText } from '@tapestrai/graphql/src/lib/attribute-text';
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

export const RECORDED_POSITIONS = `
  query RecordedPositions($trancheIds: [ID!], $asOfDate: Date, $knowledgeDate: DateTime) {
    positions: entities(filter: { domainCode: "POSITION", isActive: true, hasChild: { entityIds: $trancheIds, relationshipCode: "POSITION_TRANCHE" } }, pagination: { first: 500 }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id attributes childRelationships { childEntityId relationshipCode } } }
    }
  }
`;

export const RECORDED_FLOWS = `
  query RecordedFlows($positionIds: [ID!], $after: String, $asOfDate: Date, $knowledgeDate: DateTime) {
    flows: entities(filter: { domainCode: "CASH_FLOW", isActive: true, hasParent: { entityIds: $positionIds, relationshipCode: "POSITION_CASHFLOW" } }, pagination: { first: 1000, after: $after }, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      edges { node { id entityName attributes parentRelationships { parentEntityId relationshipCode } } }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

type FlowPage = { flows: { edges: Array<{ node: Node }>; pageInfo: { hasNextPage: boolean; endCursor?: string | null } } };

function numberOf(raw: unknown): number | null {
  const textValue = attributeText(raw).trim().replace(/[$,]/g, '');
  if (!textValue) return null;
  const value = Number(textValue);
  return Number.isFinite(value) ? value : null;
}

/**
 * The cash flows on file for our positions in these tranches (POSITION_CASHFLOW), as of As Of and
 * Known: a flow recorded after Known has no values then, and is left out. Dated after As Of, too.
 */
export async function loadRecordedFlows(
  run: Run,
  input: { tranches: Array<{ id: string }> } & DealDates,
): Promise<Loaded<RecordedFlow[]>> {
  const trancheIds = [...new Set(input.tranches.map((tranche) => tranche.id))].sort();
  if (!trancheIds.length) return { value: [] };
  const dates = { asOfDate: input.asOfDate, knowledgeDate: input.knowledgeDate };
  const positions = await run<{ positions: { edges: Array<{ node: { id: string; attributes?: Record<string, unknown>; childRelationships?: Array<{ childEntityId?: string | null; relationshipCode: string }> } }> } }>(
    RECORDED_POSITIONS, { trancheIds, ...dates },
  );
  if (positions.aborted || positions.error) return outcome(positions, () => []);
  const trancheOf = new Map<string, string>();
  for (const { node } of positions.data?.positions.edges || []) {
    // A hypothetical position (a what-if) holds nothing.
    if (attributeText(node.attributes?.POSITION_IS_HYPOTHETICAL).trim().toLowerCase() === 'true') continue;
    const tranche = (node.childRelationships || []).find((rel) => rel.relationshipCode === 'POSITION_TRANCHE' && rel.childEntityId && trancheIds.includes(rel.childEntityId));
    if (tranche?.childEntityId) trancheOf.set(node.id, tranche.childEntityId);
  }
  const positionIds = [...trancheOf.keys()].sort();
  if (!positionIds.length) return { value: [] };
  const flows: RecordedFlow[] = [];
  let after: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const result: Awaited<ReturnType<Run>> & { data?: FlowPage } = await run<FlowPage>(RECORDED_FLOWS, { positionIds, after, ...dates });
    if (result.aborted || result.error) return outcome(result, () => []);
    for (const { node } of result.data?.flows.edges || []) {
      const positionId = (node.parentRelationships || []).find((rel) => rel.relationshipCode === 'POSITION_CASHFLOW' && rel.parentEntityId && trancheOf.has(rel.parentEntityId))?.parentEntityId;
      const date = attributeText(node.attributes.CASHFLOW_DATE).slice(0, 10);
      const amount = numberOf(node.attributes.AMOUNT);
      if (!positionId || !date || amount == null) continue;
      if (input.asOfDate && date > input.asOfDate.slice(0, 10)) continue;
      flows.push({
        id: node.id,
        name: node.entityName || node.id,
        partKey: trancheOf.get(positionId) as string,
        positionId,
        date,
        type: attributeText(node.attributes.CASHFLOW_TYPE).trim(),
        amount,
        face: numberOf(node.attributes.CASHFLOW_FACE_AMOUNT),
      });
    }
    const info: FlowPage['flows']['pageInfo'] | undefined = result.data?.flows.pageInfo;
    if (!info?.hasNextPage || !info.endCursor) break;
    after = info.endCursor;
  }
  return { value: flows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) };
}
