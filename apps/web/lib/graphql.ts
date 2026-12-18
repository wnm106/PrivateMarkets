import { Client, cacheExchange, fetchExchange } from '@urql/core';
import { readBrowserAccessToken } from '@/lib/auth-token';
import { viewScopeHeaders } from '@/lib/view-scope-pick';
import { FRAME_READ_HEADER, forgetFrameReads, frameRead, trackedFetch } from '@/lib/frame-reads';
import { stableJson, throughKeptCopy } from '@/lib/kept-copies';

const graphqlEndpoint = process.env.NEXT_PUBLIC_GRAPHQL_ENDPOINT || '/api/graphql';

function makeClient(): Client {
  return new Client({
    url: graphqlEndpoint,
    exchanges: [cacheExchange, fetchExchange],
    fetch: trackedFetch,
    fetchOptions: () => {
      const token = readBrowserAccessToken();
      return {
        headers: {
          authorization: token ? `Bearer ${token}` : '',
          ...viewScopeHeaders(),
        },
      };
    },
  });
}

let currentClient = makeClient();

/**
 * The app's GraphQL client. Calls go to the current client, so its cache can be
 * dropped (clearGraphqlCache) when what it holds stops being true for the
 * person, such as lists read under another view scope.
 */
export const graphqlClient: Client = new Proxy({} as Client, {
  get: (_, property) => {
    const value = (currentClient as any)[property];
    return typeof value === 'function' ? value.bind(currentClient) : value;
  },
});

/** Forget every cached answer; the next read of each goes to the server. */
export function clearGraphqlCache(): void {
  currentClient = makeClient();
}

function unwrapGraphqlError(error: any) {
  if (!error) return error;
  const original = error?.graphQLErrors?.[0]?.extensions?.originalError?.message;
  if (typeof original === 'string' && original.length > 0) {
    return Object.assign(error, { message: original });
  }
  return error;
}

export async function graphqlQuery<TData, TVariables extends Record<string, any> = Record<string, any>>(
  query: string,
  variables?: TVariables,
  requestPolicy?: 'cache-first' | 'cache-and-network' | 'network-only' | 'cache-only',
  signal?: AbortSignal,
  /**
   * A view scope for this read alone (a scope id, ALL or MY_FOLLOWS), in place of the top bar's pick:
   * a home widget pinned to a scope. The cache does not key on it, so such a read is always network-only.
   */
  viewScope?: string | null,
): Promise<{ data?: TData; error?: any; aborted?: boolean }> {
  // A read started on hover (prefetchQuery) a moment ago answers this one.
  const early = viewScope ? null : takePrefetched(query, variables);
  if (early) return early as Promise<{ data?: TData; error?: any; aborted?: boolean }>;
  // A page with a kept answer uses its browser copy while the answer's token stands (lib/kept-copies.ts).
  if (!viewScope && requestPolicy !== 'cache-only') {
    return throughKeptCopy(query, variables, () => sendQuery<TData, TVariables>(query, variables, requestPolicy, signal, viewScope), readKeptTokens, readKeptOperations);
  }
  return sendQuery<TData, TVariables>(query, variables, requestPolicy, signal, viewScope);
}

async function sendQuery<TData, TVariables extends Record<string, any> = Record<string, any>>(
  query: string,
  variables: TVariables | undefined,
  requestPolicy: 'cache-first' | 'cache-and-network' | 'network-only' | 'cache-only' | undefined,
  signal: AbortSignal | undefined,
  viewScope: string | null | undefined,
): Promise<{ data?: TData; error?: any; aborted?: boolean }> {
  try {
    const result = await graphqlClient.query(query, variables, {
      requestPolicy: viewScope ? 'network-only' : requestPolicy || 'cache-first',
      fetchOptions: () => {
        const token = readBrowserAccessToken();
        return {
          headers: { authorization: token ? `Bearer ${token}` : '', ...(viewScope ? { 'X-View-Scope': viewScope } : viewScopeHeaders()) },
          ...(signal ? { signal } : {}),
        };
      },
    }).toPromise();
    if (signal?.aborted) return { aborted: true };
    return { data: result.data as TData, error: unwrapGraphqlError(result.error) };
  } catch (error) {
    if (signal?.aborted) return { aborted: true };
    const message = error instanceof Error ? error.message : 'The request failed.';
    return { error: { message } };
  }
}

const KEPT_TOKENS_QUERY = `query KeptTokens($questions: [String!]!) { keptTokens(questions: $questions) }`;
const KEPT_OPERATIONS_QUERY = `query KeptOperations { keptOperations }`;

/** Which GraphQL operations have browser copies, and the question each is (kept.questions.operation). */
async function readKeptOperations(): Promise<Record<string, string> | null> {
  const result = await sendQuery<{ keptOperations: Record<string, string> }>(KEPT_OPERATIONS_QUERY, {}, 'network-only', undefined, null);
  return result.error ? null : result.data?.keptOperations ?? null;
}

/** The caller's token for each kept question (lib/kept-copies.ts). */
async function readKeptTokens(questions: string[]): Promise<Record<string, string>> {
  const result = await sendQuery<{ keptTokens: Record<string, string> }>(KEPT_TOKENS_QUERY, { questions }, 'network-only', undefined, null);
  return result.data?.keptTokens ?? {};
}

// ---------------------------------------------------------------------------
// Reads started on intent: hovering a link to a record starts the record's reads, and the
// page, when it opens within a few seconds, takes them instead of asking again.
// ---------------------------------------------------------------------------

/** A prefetched read is used once, and only this soon after it started. */
export const PREFETCH_KEEP_MS = 15_000;
const prefetched = new Map<string, { at: number; result: Promise<{ data?: unknown; error?: any }> }>();

function prefetchKey(query: string, variables: unknown): string {
  return `${query}\u0000${stableJson(variables ?? {})}`;
}

function takePrefetched(query: string, variables: unknown): Promise<{ data?: unknown; error?: any }> | null {
  if (!prefetched.size) return null;
  const key = prefetchKey(query, variables);
  const held = prefetched.get(key);
  if (!held) return null;
  prefetched.delete(key);
  return Date.now() - held.at < PREFETCH_KEEP_MS ? held.result : null;
}

/** Starts a read the page is likely to make next, so it is under way before the click. */
export function prefetchQuery(query: string, variables?: Record<string, any>): void {
  const key = prefetchKey(query, variables);
  const held = prefetched.get(key);
  if (held && Date.now() - held.at < PREFETCH_KEEP_MS) return;
  for (const [other, entry] of prefetched) if (Date.now() - entry.at >= PREFETCH_KEEP_MS) prefetched.delete(other);
  prefetched.set(key, { at: Date.now(), result: sendQuery(query, variables, 'network-only', undefined, null) });
}

/**
 * A read the app frame makes (sidebar counts, tasks, support replies): sent after the
 * page's own reads and kept for ttlMs under key, so it neither holds up the page
 * nor repeats on every navigation. See lib/frame-reads.ts.
 */
export async function frameQuery<TData, TVariables extends Record<string, any> = Record<string, any>>(
  key: string,
  ttlMs: number,
  query: string,
  variables?: TVariables,
  options?: { fresh?: boolean },
): Promise<{ data?: TData; error?: any }> {
  return frameRead(key, ttlMs, async () => {
    try {
      const result = await graphqlClient.query(query, variables ?? {}, {
        requestPolicy: 'network-only',
        fetchOptions: () => {
          const token = readBrowserAccessToken();
          return { headers: { authorization: token ? `Bearer ${token}` : '', ...viewScopeHeaders(), [FRAME_READ_HEADER]: '1' } };
        },
      }).toPromise();
      return { data: result.data as TData, error: unwrapGraphqlError(result.error) };
    } catch (error) {
      return { error: { message: error instanceof Error ? error.message : 'The request failed.' } };
    }
  }, { fresh: options?.fresh, keep: (result) => !result.error && result.data != null });
}

export async function graphqlMutation<TData, TVariables extends Record<string, any> = Record<string, any>>(
  mutation: string,
  variables?: TVariables
): Promise<{ data?: TData; error?: any }> {
  const result = await graphqlClient.mutation(mutation, variables).toPromise();
  // A read started before the change may not show it.
  prefetched.clear();
  // A change can move the sidebar's counts: the next page reads them again.
  if (!result.error) forgetFrameReads('sidebar:');
  return { data: result.data as TData, error: unwrapGraphqlError(result.error) };
}

// Strips the display-only fields (entityCode/entityName/domainCode/relationshipName)
// that EntityForm's relationship picker keeps for UI purposes, down to exactly what
// EntityRelationshipInput accepts on createEntity/updateEntity.
export function toRelationshipInputs(
  entries: Array<{ entityId: string; relationshipType?: string; relationshipCode: string; isPrimary: boolean; validFrom: string }> | undefined,
  role: 'parent' | 'child'
) {
  if (!entries || entries.length === 0) return undefined;
  return entries.map(entry => ({
    ...(role === 'parent' ? { parentEntityId: entry.entityId } : { childEntityId: entry.entityId }),
    relationshipType: entry.relationshipType || entry.relationshipCode,
    relationshipCode: entry.relationshipCode,
    isPrimary: entry.isPrimary,
    validFrom: entry.validFrom,
  }));
}

// ============== GENERIC ENTITY QUERIES ==============

export const ENTITIES_QUERY = `
  query Entities($filter: EntityFilter, $pagination: PaginationInput) {
    entities(filter: $filter, pagination: $pagination) {
      edges {
        node {
          id
          entityCode
          entityName
          domainCode
          domainName
          templateName
          description
          isActive
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            parentDomainCode
            relationshipType
            relationshipCode
            isPrimary
          }
          childRelationships {
            childEntityCode
            childEntityName
            childDomainCode
            relationshipType
            relationshipCode
            isPrimary
          }
          metadata
          createdAt
          updatedAt
        }
        cursor
      }
      totalCount
      pageInfo {
        hasNextPage
        hasPreviousPage
        startCursor
        endCursor
      }
    }
  }
`;

export const ENTITY_QUERY = `
  query Entity($id: ID, $entityCode: String, $asOfDate: Date, $knowledgeDate: DateTime) {
    entity(id: $id, entityCode: $entityCode, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      id
      entityCode
      entityName
      domainCode
      domainName
      templateName
      description
      isActive
      attributes
      parentRelationships {
        parentEntityId
        parentEntityCode
        parentEntityName
        parentDomainCode
        relationshipType
        relationshipCode
        isPrimary
        cardinality
        members { entityId entityCode entityName domainCode }
      }
      childRelationships {
        childEntityId
        childEntityCode
        childEntityName
        childDomainCode
        relationshipType
        relationshipCode
        isPrimary
        cardinality
        members { entityId entityCode entityName domainCode }
      }
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const CREATE_ENTITY_MUTATION = `
  mutation CreateEntity($input: CreateEntityInput!) {
    createEntity(input: $input) {
      entity {
        id
        entityCode
        entityName
        domainCode
        attributes
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_ENTITY_MUTATION = `
  mutation UpdateEntity($input: UpdateEntityInput!) {
    updateEntity(input: $input) {
      entity {
        id
        entityCode
        entityName
        attributes
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_ATTRIBUTE_VALUE_MUTATION = `
  mutation UpdateAttribute($input: UpdateAttributeInput!) {
    updateAttribute(input: $input) {
      success
      goldenValueId
      errors {
        field
        message
        code
      }
    }
  }
`;

export const SUBMIT_MANUAL_OVERRIDE_MUTATION = `
  mutation SubmitManualOverride($input: ManualOverrideInput!) {
    submitManualOverride(input: $input) {
      success
      goldenValueId
      errors { field message code }
    }
  }
`;

export const RESOLVE_CONSENSUS_MUTATION = `
  mutation ResolveConsensus($input: ResolveConsensusInput!) {
    resolveConsensus(input: $input) {
      success
      resolutionId
      acceptedCount
      errors { field message code }
    }
  }
`;

export const REOPEN_CONSENSUS_MUTATION = `
  mutation ReopenConsensus($input: ReopenConsensusInput!) {
    reopenConsensus(input: $input) {
      success
      reopenedCount
      errors { field message code }
    }
  }
`;

export const CLEAR_MANUAL_OVERRIDE_MUTATION = `
  mutation ClearManualOverride($input: ClearManualOverrideInput!) {
    clearManualOverride(input: $input) {
      success
      errors { field message code }
    }
  }
`;

export const DELETE_ATTRIBUTE_VERSION_MUTATION = `
  mutation DeleteAttributeVersion($input: DeleteAttributeVersionInput!) {
    deleteAttributeVersion(input: $input) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_COMPETING_SOURCE_MUTATION = `
  mutation DeleteCompetingSource($input: DeleteCompetingSourceInput!) {
    deleteCompetingSource(input: $input) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const ADD_COMPETING_SOURCE_MUTATION = `
  mutation AddCompetingSource($input: AddCompetingSourceInput!) {
    addCompetingSource(input: $input) {
      success
      attributeValueId
      errors {
        field
        message
        code
      }
    }
  }
`;

// ============== METADATA QUERIES ==============

export const ATTRIBUTE_REGISTER_QUERY = `
  query AttributeRegister($domainCode: String) {
    attributeRegister(domainCode: $domainCode) {
      id
      attributeCode
      attributeName
      dataType
      description
      unitOfMeasure
      isRequired
      isMultiValued
      referenceDomainCode
      domainCode
      defaultPrecedenceRank
      displayFormat
      listValues
      validationRules
      defaultValue
      displaySection
      displayGroup
      displaySpanColumns
      displaySpanRows
      isEditable
      isVisible
      catalogIsVisible
      hiddenForClient
      catalogName
      isDerived
      derivationFormula
      isTimeVarying
      timeDimension
      aggregationType
      weightAttributeCode
      numericPrecision
      referenceListCode
      referenceListLevel
      controllingAttributeCode
      defaultPrecedenceChain
      clientId
      clientName
    }
  }
`;

export const ATTRIBUTE_SECTIONS_QUERY = `
  query AttributeSections($domainCode: String!) {
    attributeSections(domainCode: $domainCode) {
      id
      domainCode
      sectionName
      displayOrder
      columnCount
    }
  }
`;

export const CREATE_ATTRIBUTE_SECTION_MUTATION = `
  mutation CreateAttributeSection($domainCode: String!, $sectionName: String!) {
    createAttributeSection(domainCode: $domainCode, sectionName: $sectionName) {
      success
      section { id domainCode sectionName displayOrder columnCount }
      errors { field message code }
    }
  }
`;

export const RENAME_ATTRIBUTE_SECTION_MUTATION = `
  mutation RenameAttributeSection($id: ID!, $sectionName: String!) {
    renameAttributeSection(id: $id, sectionName: $sectionName) {
      success
      section { id domainCode sectionName displayOrder columnCount }
      errors { field message code }
    }
  }
`;

export const REORDER_ATTRIBUTE_SECTIONS_MUTATION = `
  mutation ReorderAttributeSections($domainCode: String!, $orderedIds: [ID!]!) {
    reorderAttributeSections(domainCode: $domainCode, orderedIds: $orderedIds) {
      success
      sections { id domainCode sectionName displayOrder columnCount }
      errors { field message code }
    }
  }
`;

export const UPDATE_ATTRIBUTE_SECTION_MUTATION = `
  mutation UpdateAttributeSection($id: ID!, $columnCount: Int!) {
    updateAttributeSection(id: $id, columnCount: $columnCount) {
      success
      section { id domainCode sectionName displayOrder columnCount }
      errors { field message code }
    }
  }
`;

export const DELETE_ATTRIBUTE_SECTION_MUTATION = `
  mutation DeleteAttributeSection($id: ID!) {
    deleteAttributeSection(id: $id) {
      success
      errors { field message code }
    }
  }
`;

export const REORDER_SECTION_ATTRIBUTES_MUTATION = `
  mutation ReorderSectionAttributes($domainCode: String!, $sectionName: String!, $attributeIds: [ID!]!) {
    reorderSectionAttributes(domainCode: $domainCode, sectionName: $sectionName, attributeIds: $attributeIds) {
      success
      errors { field message code }
    }
  }
`;

export const ENTITY_CREATE_TEMPLATES_QUERY = `
  query EntityCreateTemplates($domainCode: String!) {
    domainTemplates(domainCode: $domainCode) {
      id
      templateCode
      templateName
      description
      isActive
      sections {
        sectionCode
        sectionName
        displayOrder
      }
      attributes {
        attributeId
        isRequired
        displayOrder
        displayLabel
        sectionName
        attribute {
          attributeCode
          attributeName
          dataType
          displaySection
          displayGroup
          displaySpanColumns
          displaySpanRows
          isVisible
        }
      }
    }
    attributeSections(domainCode: $domainCode) {
      sectionName
      displayOrder
      columnCount
    }
  }
`;

export const DOMAIN_TEMPLATES_QUERY = `
  query DomainTemplates($domainCode: String) {
    domainTemplates(domainCode: $domainCode) {
      id
      templateCode
      domainCode
      templateName
      description
      isActive
      applicabilityRules
      clientId
      clientName
      attributes {
        attributeId
        attribute {
          attributeCode
          attributeName
          dataType
        }
        isRequired
        precedenceRank
        displayOrder
        displayLabel
        sectionCode
        sectionName
        defaultPrecedenceChain
        chainVersion
      }
    }
  }
`;

export const ENTITY_ACTIVITY_QUERY = `
  query EntityActivity($entityId: ID!, $knowledgeDate: DateTime, $attributeCode: String, $limit: Int) {
    entityActivity(entityId: $entityId, knowledgeDate: $knowledgeDate, attributeCode: $attributeCode, limit: $limit) {
      id
      attributeCode
      attributeName
      value
      updatedAt
      updatedBy
      sourceName
      sourceCode
      validFrom
      validTo
      current
    }
  }
`;

export const ENTITY_TIMELINE_QUERY = `
  query EntityTimeline($entityId: ID!, $knowledgeDate: DateTime, $limit: Int) {
    entityTimeline(entityId: $entityId, knowledgeDate: $knowledgeDate, limit: $limit) {
      attributes { attributeCode attributeName }
      versions {
        effectiveFrom
        effectiveTo
        changed
        values { attributeCode value sourceName }
      }
      truncated
    }
  }
`;

export const FIELD_LINEAGE_QUERY = `
  query FieldLineage($entityId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) {
    fieldLineage(entityId: $entityId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      attributeCode
      attributeName
      currentValue
      competingValues {
        source
        sourceName
        value
        precedenceRank
        validFrom
        validTo
        confidenceScore
        receivedAt
        document { instanceId fileName tableId row column page x y w h precision }
        heldBy { ruleCode ruleName message status heldAt }
      }
      resolutionRule
      lastUpdated
      pinnedSource { sourceCode reason pinnedBy pinnedAt inForce heldBy }
    }
  }
`;

// ============== GOLDEN SOURCE QUERIES ==============

export const PIN_GOLDEN_SOURCE_MUTATION = `
  mutation PinGoldenSource($entityId: ID!, $attributeCode: String!, $sourceCode: String!, $reason: String!) {
    pinGoldenSource(entityId: $entityId, attributeCode: $attributeCode, sourceCode: $sourceCode, reason: $reason) {
      success
      winningSource
      tier
      errors { message }
    }
  }
`;

export const UNPIN_GOLDEN_SOURCE_MUTATION = `
  mutation UnpinGoldenSource($entityId: ID!, $attributeCode: String!, $reason: String) {
    unpinGoldenSource(entityId: $entityId, attributeCode: $attributeCode, reason: $reason) {
      success
      winningSource
      tier
      errors { message }
    }
  }
`;

export const GOLDEN_SOURCES_FOR_ENTITY_QUERY = `
  query GoldenSourcesForEntity($entityId: ID!) {
    goldenSourcesForEntity(entityId: $entityId) {
      entityId
      attributeCode
      attributeName
      goldenValue
      goldenSourceCode
      goldenSourceName
      goldenSourceId
      precedenceRank
      isManualOverride
      resolutionRuleApplied
      resolutionVersion
      resolvedAt
      competingValues
      isStale
    }
  }
`;

export const TEMPLATE_PRECEDENCE_CHAIN_QUERY = `
  query TemplatePrecedenceChain($templateId: ID!, $attributeCode: String!) {
    templatePrecedenceChain(templateId: $templateId, attributeCode: $attributeCode) {
      templateId
      attributeCode
      chain
      chainVersion
    }
  }
`;

export const EVALUATE_GOLDEN_SOURCE_QUERY = `
  query EvaluateGoldenSource($entityId: ID!, $attributeCode: String!, $domainCode: String!, $templateId: ID) {
    evaluateGoldenSource(entityId: $entityId, attributeCode: $attributeCode, domainCode: $domainCode, templateId: $templateId) {
      winningSource
      winningSourceId
      tierUsed
      isDefault
      resolutionVersion
      appliedRuleCode
      appliedRuleName
      allCandidates
    }
  }
`;

export const UPDATE_TEMPLATE_PRECEDENCE_CHAIN_MUTATION = `
  mutation UpdateTemplatePrecedenceChain($templateId: ID!, $attributeCode: String!, $chain: [String!]!) {
    updateTemplatePrecedenceChain(templateId: $templateId, attributeCode: $attributeCode, chain: $chain) {
      success
      chainVersion
      entitiesResolved
      errors { field message code }
    }
  }
`;

export const BATCH_RESOLVE_GOLDEN_SOURCES_MUTATION = `
  mutation BatchResolveGoldenSources($domainCode: String!, $attributeCode: String!, $templateCode: String) {
    batchResolveGoldenSources(domainCode: $domainCode, attributeCode: $attributeCode, templateCode: $templateCode) {
      success
      entitiesResolved
      errors { field message code }
    }
  }
`;

export const QUALIFY_ENTITY_TEMPLATE_QUERY = `
  query QualifyEntityTemplate($entityId: ID!, $domainCode: String!) {
    qualifyEntityTemplate(entityId: $entityId, domainCode: $domainCode) {
      templateId
      templateCode
      matched
    }
  }
`;

export const RELATIONSHIP_TYPES_QUERY = `
  query RelationshipTypes {
    relationshipTypes {
      id
      relationshipCode
      relationshipName
      parentDomainCode
      childDomainCode
      cardinality
      isRequired
      compositeKey
      description
      isActive
      templateFromSide
      clientId
      clientName
    }
  }
`;

// ============== DOMAIN-SPECIFIC CONVENIENCE QUERIES ==============

export const FUNDS_QUERY = `
  query Funds($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    funds(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

export const ISSUERS_QUERY = `
  query Issuers($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    issuers(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

export const SECURITIES_QUERY = `
  query Securities($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    securities(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

export const DEALS_QUERY = `
  query Deals($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    deals(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

export const INVESTORS_QUERY = `
  query Investors($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    investors(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

export const POSITIONS_QUERY = `
  query Positions($filter: EntityFilter, $pagination: PaginationInput, $asOfDate: Date) {
    positions(filter: $filter, pagination: $pagination, asOfDate: $asOfDate) {
      edges {
        node {
          id
          entityCode
          entityName
          attributes
          parentRelationships {
            parentEntityCode
            parentEntityName
            parentDomainCode
            relationshipType
          }
          childRelationships {
            childEntityCode
            childEntityName
            childDomainCode
            relationshipType
          }
        }
      }
      totalCount
    }
  }
`;

// ============== ENTITY MANAGEMENT QUERIES/MUTATIONS ==============

export const ENTITY_IDENTIFIER_DEFINITIONS_QUERY = `
  query EntityIdentifierDefinitions($domainCode: String) {
    entityIdentifierDefinitions(domainCode: $domainCode) {
      id
      identifierCode
      identifierName
      domainCode
      domainName
      attributeCodes
      parentDomainCodes
      isPrimary
      isRequired
      description
      isActive
      createdAt
      updatedAt
    }
  }
`;

export const DOMAIN_TYPES_QUERY = `
  query DomainTypes {
    domainTypes {
      id
      domainCode
      domainName
      description
      isActive
      createdAt
      updatedAt
      clientId
      clientName
    }
  }
`;

export const DOMAIN_CATALOG_QUERY = `
  query DomainCatalog {
    domainGroups {
      id
      groupCode
      groupName
      description
      color
      displayOrder
    }
    domainTypes {
      id
      domainCode
      domainName
      catalogName
      description
      isActive
      catalogIsActive
      hiddenForClient
      clientId
      clientName
      isCore
      displayOrder
      enabledForSearch
      parentDomainCode
      ownedAttributeCount
      sharedAttributeCount
      templateCount
      group {
        id
        groupCode
        groupName
        description
        color
        displayOrder
      }
    }
  }
`;

export const CREATE_ENTITY_IDENTIFIER_MUTATION = `
  mutation CreateEntityIdentifier($input: CreateEntityIdentifierInput!) {
    createEntityIdentifier(input: $input) {
      identifier {
        id
        identifierCode
        identifierName
        domainCode
        domainName
        attributeCodes
        isPrimary
        description
        isActive
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_ENTITY_IDENTIFIER_MUTATION = `
  mutation UpdateEntityIdentifier($input: UpdateEntityIdentifierInput!) {
    updateEntityIdentifier(input: $input) {
      identifier {
        id
        identifierCode
        identifierName
        domainCode
        domainName
        attributeCodes
        isPrimary
        description
        isActive
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_ENTITY_IDENTIFIER_MUTATION = `
  mutation DeleteEntityIdentifier($id: ID!) {
    deleteEntityIdentifier(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const CREATE_RELATIONSHIP_TYPE_MUTATION = `
  mutation CreateRelationshipType($input: CreateRelationshipTypeInput!) {
    createRelationshipType(input: $input) {
      relationshipType {
        id
        relationshipCode
        relationshipName
        parentDomainCode
        childDomainCode
        description
        isActive
        clientId
        clientName
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_RELATIONSHIP_TYPE_MUTATION = `
  mutation UpdateRelationshipType($input: UpdateRelationshipTypeInput!) {
    updateRelationshipType(input: $input) {
      relationshipType {
        id
        relationshipCode
        relationshipName
        parentDomainCode
        childDomainCode
        description
        isActive
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_RELATIONSHIP_TYPE_MUTATION = `
  mutation DeleteRelationshipType($id: ID!) {
    deleteRelationshipType(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_ATTRIBUTE_MUTATION = `
  mutation DeleteAttribute($id: ID!) {
    deleteAttribute(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const CREATE_DOMAIN_GROUP_MUTATION = `
  mutation CreateDomainGroup($input: CreateDomainGroupInput!) {
    createDomainGroup(input: $input) {
      group {
        id
        groupCode
        groupName
        description
        color
        displayOrder
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const CREATE_DOMAIN_TYPE_MUTATION = `
  mutation CreateDomainType($input: CreateDomainTypeInput!) {
    createDomainType(input: $input) {
      domainType {
        id
        domainCode
        domainName
        description
        isActive
        createdAt
        updatedAt
        clientId
        clientName
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_DOMAIN_TYPE_MUTATION = `
  mutation UpdateDomainType($input: UpdateDomainTypeInput!) {
    updateDomainType(input: $input) {
      domainType {
        id
        domainCode
        domainName
        description
        isActive
        createdAt
        updatedAt
        clientId
        clientName
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_DOMAIN_TYPE_MUTATION = `
  mutation DeleteDomainType($id: ID!) {
    deleteDomainType(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

// ============== ATTRIBUTE MUTATIONS ==============

export const CREATE_ATTRIBUTE_MUTATION = `
  mutation CreateAttribute($input: CreateAttributeInput!) {
    createAttribute(input: $input) {
      attribute {
        id
        attributeCode
        attributeName
        dataType
        description
        unitOfMeasure
        isRequired
        isMultiValued
        referenceDomainCode
        defaultPrecedenceRank
        clientId
        clientName
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_ATTRIBUTE_PRECEDENCE_MUTATION = `
  mutation UpdateAttributePrecedence($attributeCode: String!, $chain: [String!]!) {
    updateAttributeDefaultPrecedence(attributeCode: $attributeCode, chain: $chain) {
      success
      errors { field message code }
    }
  }
`;

export const UPDATE_ATTRIBUTE_MUTATION = `
  mutation UpdateAttributeDefinition($input: UpdateAttributeDefinitionInput!) {
    updateAttributeDefinition(input: $input) {
      success
      attribute {
        id
        attributeCode
        attributeName
        dataType
        description
        unitOfMeasure
        isRequired
        isMultiValued
        referenceDomainCode
        defaultPrecedenceRank
        aggregationType
        weightAttributeCode
        numericPrecision
        referenceListCode
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_TEMPLATE_SOURCE_PREFERENCE_MUTATION = `
  mutation UpdateTemplateSourcePreference($input: UpdateTemplateSourcePreferenceInput!) {
    updateTemplateSourcePreference(input: $input) {
      assignment {
        attributeId
        defaultPrecedenceChain
        chainVersion
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const CREATE_TEMPLATE_MUTATION = `
  mutation CreateTemplate($input: CreateTemplateInput!) {
    createTemplate(input: $input) {
      template {
        id
        templateCode
        templateName
        domainCode
        description
        isActive
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_TEMPLATE_MUTATION = `
  mutation UpdateTemplate($id: ID!, $input: UpdateTemplateInput!) {
    updateTemplate(id: $id, input: $input) {
      template {
        id
        templateCode
        templateName
        domainCode
        description
        isActive
        applicabilityRules
        attributes {
          attributeId
          attribute {
            attributeCode
            attributeName
            dataType
          }
          isRequired
          precedenceRank
          displayOrder
          displayLabel
        }
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const ASSIGN_ATTRIBUTE_TO_TEMPLATE_MUTATION = `
  mutation AssignAttributeToTemplate($input: AssignAttributeInput!) {
    assignAttributeToTemplate(input: $input) {
      assignment {
        attributeId
        attribute {
          attributeCode
          attributeName
          dataType
        }
        isRequired
        precedenceRank
        displayOrder
        displayLabel
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_TEMPLATE_ATTRIBUTE_MUTATION = `
  mutation UpdateTemplateAttribute($input: UpdateTemplateAttributeInput!) {
    updateTemplateAttribute(input: $input) {
      assignment {
        attributeId
        attribute {
          attributeCode
          attributeName
          dataType
        }
        isRequired
        precedenceRank
        displayOrder
        displayLabel
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const REORDER_TEMPLATE_ATTRIBUTES_MUTATION = `
  mutation ReorderTemplateAttributes($input: ReorderTemplateAttributesInput!) {
    reorderTemplateAttributes(input: $input) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UNASSIGN_ATTRIBUTE_FROM_TEMPLATE_MUTATION = `
  mutation UnassignAttributeFromTemplate($templateId: ID!, $attributeId: ID!) {
    unassignAttributeFromTemplate(templateId: $templateId, attributeId: $attributeId) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

// ============== DATA SOURCE QUERIES AND MUTATIONS ==============

export const DATA_SOURCES_QUERY = `
  query DataSources($type: String, $isActive: Boolean) {
    dataSources(type: $type, isActive: $isActive) {
      id
      sourceCode
      sourceName
      sourceType
      vendorName
      feedFormat
      feedFrequency
      connectionConfig
      precedenceRank
      isActive
      isProtected
      color
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const DATA_SOURCE_QUERY = `
  query DataSource($id: ID, $code: String) {
    dataSource(id: $id, code: $code) {
      id
      sourceCode
      sourceName
      sourceType
      vendorName
      feedFormat
      feedFrequency
      connectionConfig
      precedenceRank
      isActive
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const DATA_SOURCE_STATS_QUERY = `
  query DataSourceStats($sourceId: ID) {
    dataSourceStats(sourceId: $sourceId) {
      totalSources
      sourceBreakdown {
        sourceId
        recordCount
      }
    }
  }
`;

export const CREATE_DATA_SOURCE_MUTATION = `
  mutation CreateDataSource($input: CreateDataSourceInput!) {
    createDataSource(input: $input) {
      dataSource {
        id
        sourceCode
        sourceName
        sourceType
        vendorName
        feedFormat
        feedFrequency
        connectionConfig
        precedenceRank
        isActive
        isProtected
        color
        metadata
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_DATA_SOURCE_MUTATION = `
  mutation UpdateDataSource($input: UpdateDataSourceInput!) {
    updateDataSource(input: $input) {
      dataSource {
        id
        sourceCode
        sourceName
        sourceType
        vendorName
        feedFormat
        feedFrequency
        connectionConfig
        precedenceRank
        isActive
        isProtected
        color
        metadata
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_DATA_SOURCE_MUTATION = `
  mutation DeleteDataSource($id: ID!) {
    deleteDataSource(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const TEST_DATA_SOURCE_CONNECTION_MUTATION = `
  mutation TestDataSourceConnection($id: ID!) {
    testDataSourceConnection(id: $id) {
      testResult {
        success
        message
        latency
        timestamp
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const TOGGLE_DATA_SOURCE_ACTIVE_MUTATION = `
  mutation ToggleDataSourceActive($id: ID!, $active: Boolean!) {
    toggleDataSourceActive(id: $id, active: $active) {
      dataSource {
        id
        sourceCode
        sourceName
        sourceType
        vendorName
        feedFormat
        feedFrequency
        connectionConfig
        precedenceRank
        isActive
        metadata
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

// ============== DATA CONNECTION QUERIES AND MUTATIONS ==============

export const DATA_CONNECTIONS_QUERY = `
  query DataConnections($type: String, $isActive: Boolean) {
    dataConnections(type: $type, isActive: $isActive) {
      id
      connectionCode
      connectionName
      sourceType
      vendorName
      endpointUrl
      endpointMethod
      endpointHeaders
      requestTimeout
      authType
      authConfig
      connectionStatus
      lastTestedAt
      lastTestResult
      precedenceRank
      isActive
      metadata
      createdAt
      updatedAt
      loaders {
        id
        loaderCode
        loaderName
      }
    }
  }
`;

export const DATA_CONNECTION_QUERY = `
  query DataConnection($id: ID, $code: String) {
    dataConnection(id: $id, code: $code) {
      id
      connectionCode
      connectionName
      sourceType
      vendorName
      endpointUrl
      endpointMethod
      endpointHeaders
      requestTimeout
      authType
      authConfig
      connectionStatus
      lastTestedAt
      lastTestResult
      precedenceRank
      isActive
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const CREATE_DATA_CONNECTION_MUTATION = `
  mutation CreateDataConnection($input: CreateDataConnectionInput!) {
    createDataConnection(input: $input) {
      connection {
        id
        connectionCode
        connectionName
        sourceType
        vendorName
        endpointUrl
        endpointMethod
        requestTimeout
        authType
        authConfig
        connectionStatus
        precedenceRank
        isActive
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_DATA_CONNECTION_MUTATION = `
  mutation UpdateDataConnection($id: ID!, $input: UpdateDataConnectionInput!) {
    updateDataConnection(id: $id, input: $input) {
      connection {
        id
        connectionCode
        connectionName
        sourceType
        vendorName
        endpointUrl
        endpointMethod
        requestTimeout
        authType
        authConfig
        connectionStatus
        precedenceRank
        isActive
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_DATA_CONNECTION_MUTATION = `
  mutation DeleteDataConnection($id: ID!) {
    deleteDataConnection(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const TEST_DATA_CONNECTION_MUTATION = `
  mutation TestDataConnection($id: ID!) {
    testDataConnection(id: $id) {
      testResult {
        success
        message
        latency
        timestamp
        details
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

// ============== DATA LOADER QUERIES AND MUTATIONS ==============

export const DATA_LOADERS_QUERY = `
  query DataLoaders($connectionId: ID, $isActive: Boolean) {
    dataLoaders(connectionId: $connectionId, isActive: $isActive) {
      id
      loaderCode
      loaderName
      connectionId
      connection {
        id
        connectionCode
        connectionName
      }
      domainCode
      attributeCodes
      loadFrequency
      cronExpression
      loadWindow
      batchSize
      transformMapping
      fieldMapping
      loaderStatus
      lastRunAt
      lastRunResult
      nextRunAt
      isActive
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const DATA_LOADER_QUERY = `
  query DataLoader($id: ID, $code: String) {
    dataLoader(id: $id, code: $code) {
      id
      loaderCode
      loaderName
      connectionId
      connection {
        id
        connectionCode
        connectionName
      }
      domainCode
      attributeCodes
      loadFrequency
      cronExpression
      loadWindow
      batchSize
      transformMapping
      fieldMapping
      loaderStatus
      lastRunAt
      lastRunResult
      nextRunAt
      isActive
      metadata
      createdAt
      updatedAt
    }
  }
`;

export const CREATE_DATA_LOADER_MUTATION = `
  mutation CreateDataLoader($input: CreateDataLoaderInput!) {
    createDataLoader(input: $input) {
      loader {
        id
        loaderCode
        loaderName
        connectionId
        connection {
          id
          connectionCode
          connectionName
        }
        domainCode
        attributeCodes
        loadFrequency
        cronExpression
        loadWindow
        batchSize
        loaderStatus
        isActive
        createdAt
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_DATA_LOADER_MUTATION = `
  mutation UpdateDataLoader($id: ID!, $input: UpdateDataLoaderInput!) {
    updateDataLoader(id: $id, input: $input) {
      loader {
        id
        loaderCode
        loaderName
        connectionId
        connection {
          id
          connectionCode
          connectionName
        }
        domainCode
        attributeCodes
        loadFrequency
        cronExpression
        loadWindow
        batchSize
        loaderStatus
        isActive
        updatedAt
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_DATA_LOADER_MUTATION = `
  mutation DeleteDataLoader($id: ID!) {
    deleteDataLoader(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const TRIGGER_DATA_LOADER_MUTATION = `
  mutation TriggerDataLoader($id: ID!) {
    triggerDataLoader(id: $id) {
      success
      runId
      errors {
        field
        message
        code
      }
    }
  }
`;

export const STALE_ATTRIBUTES_QUERY = `
  query StaleAttributes($domainCode: String, $olderThanDays: Int, $asOfDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean) {
    staleAttributes(domainCode: $domainCode, olderThanDays: $olderThanDays, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine) {
      olderThanDays
      asOfDate
      count
      attributes {
        entityId
        entityCode
        entityName
        domainCode
        attributeCode
        attributeName
        sourceCode
        sourceName
        value
        receivedAt
        ageDays
      }
    }
  }
`;

/** One record's data-quality score weights, the same score the record's Data quality tab shows. */
export const DQ_RECORD_SCORE_QUERY = `
  query DQRecordScore($fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID) {
    dataQualityDashboard(fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId) {
      scores {
        availabilityPassing
        availabilityApplicable
        qualityPassing
        qualityApplicable
        freshnessPassing
        freshnessApplicable
        consensusPassing
        consensusApplicable
        waivedChecks
      }
    }
  }
`;

// Counts and failing records load first. The per-record list is added only when the Entity view asks for it,
// and the records behind a required attribute are fetched when its row is opened.
const dataQualityDashboardQuery = (entityRows: string) => `
  query DataQualityDashboard($domainCode: String, $fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean) {
    dataQualityDashboard(domainCode: $domainCode, fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine) {
      fromDate
      toDate
      domains
      scores {
        availabilityPassing
        availabilityApplicable
        qualityPassing
        qualityApplicable
        freshnessPassing
        freshnessApplicable
        consensusPassing
        consensusApplicable
        waivedChecks
      }
      entityTypeScores {
        domainCode
        entityCount
        availabilityPassing
        availabilityApplicable
        qualityPassing
        qualityApplicable
        freshnessPassing
        freshnessApplicable
        consensusPassing
        consensusApplicable
        waivedChecks
      }
      consensusConflicts {
        id
        entityCode
        entityName
        domainCode
        attributeCode
        attributeName
        goldenSourceCode
        goldenSourceName
        goldenValue
        sourceCode
        sourceName
        value
        resolvedAt
        resolvedValue
        resolutionNote
        newSinceResolved
      }
      summary {
        entityCount
        requiredSlots
        populatedSlots
        missingSlots
        entitiesMissingRequired
        availabilityPercent
        rulesEvaluated
        passingChecks
        failingChecks
        entitiesFailingRules
        qualityPercent
        changedAttributeCount
        changedEntityCount
        attributeChangeCount
        clearEntityCount
        availabilityResolvedCount
        availabilityIntroducedCount
        qualityResolvedCount
        qualityIntroducedCount
        overrideMatchCount
      }
      availability {
        attributeCode
        attributeName
        domainCode
        requiredCount
        missingCount
        availabilityPercent
        resolvedCount
        introducedCount
      }
      quality {
        ruleId
        ruleCode
        ruleName
        ruleType
        severity
        domainCode
        ruleExpression
        ruleDescription
        attributeCode
        attributeName
        evaluated
        evaluationMessage
        entityCount
        failingCount
        passingCount
        acceptedCount
        failingEntities { id entityCode entityName domainCode attributeCode attributeName message actualValue }
        acceptedEntities { id entityCode entityName domainCode status notes }
        resolvedCount
        introducedCount
        resolvedEntities { id entityCode entityName domainCode previousValue currentValue }
        introducedEntities { id entityCode entityName domainCode previousValue currentValue }
      }
      trajectory {
        attributeCode
        attributeName
        domainCode
        changeCount
        changes { id entityCode entityName domainCode previousValue currentValue }
      }
      overrideMatches {
        id
        entityCode
        entityName
        domainCode
        attributeCode
        attributeName
        overrideValue
        overrideReason
        prioritySourceCode
        prioritySourceName
        priorityValue
        ready
      }
${entityRows}    }
  }
`;

const DATA_QUALITY_ENTITY_ROWS = `      entities {
        id
        entityCode
        entityName
        domainCode
        requiredCount
        missingCount
        availabilityPercent
        missingAttributes { attributeCode attributeName }
        ruleCount
        failingRuleCount
        qualityPercent
        failingRules { ruleId ruleCode ruleName severity attributeCode attributeName message actualValue }
        acceptedRules { ruleId ruleCode ruleName severity attributeCode attributeName status notes }
        changeCount
        changes { attributeCode attributeName previousValue currentValue }
        availabilityResolvedCount
        availabilityIntroducedCount
        qualityResolvedCount
        qualityIntroducedCount
        overrideMatchCount
        overrideCount
        availabilityPassing
        availabilityApplicable
        qualityPassing
        qualityApplicable
        freshnessPassing
        freshnessApplicable
        consensusPassing
        consensusApplicable
        waivedChecks
      }
`;

export const DATA_QUALITY_DASHBOARD_QUERY = dataQualityDashboardQuery('');
export const DATA_QUALITY_DASHBOARD_WITH_ENTITIES_QUERY = dataQualityDashboardQuery(DATA_QUALITY_ENTITY_ROWS);

/** Every manual override in effect: the dashboard itself carries only the ones ready to clear. */
export const DQ_OVERRIDE_MATCHES_QUERY = `
  query DQOverrideMatches($domainCode: String, $fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean) {
    dqOverrideMatches(domainCode: $domainCode, fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine) {
      id
      entityCode
      entityName
      domainCode
      attributeCode
      attributeName
      overrideValue
      overrideReason
      prioritySourceCode
      prioritySourceName
      priorityValue
      ready
    }
  }
`;

export const DQ_AVAILABILITY_DETAIL_QUERY = `
  query DQAvailabilityDetail($attributeCode: String!, $domainCode: String, $fromDate: Date, $toDate: Date, $knowledgeDate: DateTime, $entityId: ID, $mine: Boolean) {
    dqAvailabilityDetail(attributeCode: $attributeCode, domainCode: $domainCode, fromDate: $fromDate, toDate: $toDate, knowledgeDate: $knowledgeDate, entityId: $entityId, mine: $mine) {
      missingEntities { id entityCode entityName domainCode }
      resolvedEntities { id entityCode entityName domainCode previousValue currentValue }
      introducedEntities { id entityCode entityName domainCode previousValue currentValue }
    }
  }
`;

export const DQ_RULES_QUERY = `
  query DQRules($filter: DQRuleFilter) {
    dqRules(filter: $filter) {
      id
      ruleCode
      ruleName
      domainCode
      attributeCode
      ruleType
      severity
      ruleExpression
      ruleDescription
      thresholdValue
      isActive
      autoRemediate
      createdAt
      updatedAt
      scope
      clientId
      offForClient
      canChange
      canSwitch
      offReason
      canFork
      ownCopyCode
      forkedFromCode
      forkedFromName
      forkedAt
      sharedChangedSinceFork
      gatesGolden
    }
  }
`;

export const DQ_RULE_WRITE_ACCESS_QUERY = `query DQRuleWriteAccess { dqRuleWriteAccess { client shared clientId } }`;

export const SET_DQ_RULE_FOR_CLIENT_MUTATION = `
  mutation SetDQRuleForClient($ruleId: ID!, $active: Boolean!, $reason: String) {
    setDQRuleForClient(ruleId: $ruleId, active: $active, reason: $reason) {
      rule { id ruleCode offForClient offReason canSwitch }
      errors { field message code }
    }
  }
`;

export const FORK_DQ_RULE_MUTATION = `
  mutation ForkDQRule($ruleId: ID!, $reason: String!) {
    forkDQRule(ruleId: $ruleId, reason: $reason) {
      rule { id ruleCode ruleName }
      errors { field message code }
    }
  }
`;

// ============== INTERSECTION TYPE QUERIES AND MUTATIONS ==============

export const INTERSECTION_TYPES_QUERY = `
  query IntersectionTypes {
    intersectionTypes {
      id
      intersectionCode
      intersectionName
      description
      isActive
      members {
        id
        domainCode
        memberRole
        isRequired
        displayOrder
      }
      createdAt
      updatedAt
    }
  }
`;

export const CREATE_INTERSECTION_TYPE_MUTATION = `
  mutation CreateIntersectionType($input: CreateIntersectionTypeInput!) {
    createIntersectionType(input: $input) {
      intersectionType {
        id
        intersectionCode
        intersectionName
        description
        isActive
        members {
          id
          domainCode
          memberRole
          isRequired
          displayOrder
        }
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const UPDATE_INTERSECTION_TYPE_MUTATION = `
  mutation UpdateIntersectionType($input: UpdateIntersectionTypeInput!) {
    updateIntersectionType(input: $input) {
      intersectionType {
        id
        intersectionCode
        intersectionName
        description
        isActive
        members {
          id
          domainCode
          memberRole
          isRequired
          displayOrder
        }
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const DELETE_INTERSECTION_TYPE_MUTATION = `
  mutation DeleteIntersectionType($id: ID!) {
    deleteIntersectionType(id: $id) {
      success
      errors {
        field
        message
        code
      }
    }
  }
`;

export const CREATE_INTERSECTION_MUTATION = `
  mutation CreateIntersection($input: CreateIntersectionInput!) {
    createIntersection(input: $input) {
      intersection {
        id
        intersectionCode
        intersectionTypeCode
        intersectionTypeName
        members {
          memberRole
          entityId
          entityCode
          entityName
          domainCode
        }
        attributes
        validFrom
        validTo
      }
      errors {
        field
        message
        code
      }
    }
  }
`;

export const INTERSECTION_TYPE_QUERY = `
  query IntersectionType($intersectionCode: String!) {
    intersectionType(intersectionCode: $intersectionCode) {
      id
      intersectionCode
      intersectionName
      description
      isActive
      members {
        id
        domainCode
        memberRole
        isRequired
        displayOrder
      }
    }
  }
`;

export const INTERSECTION_QUERY = `
  query Intersection($intersectionCode: String!, $asOfDate: Date) {
    intersection(intersectionCode: $intersectionCode, asOfDate: $asOfDate) {
      id
      intersectionCode
      intersectionTypeCode
      intersectionTypeName
      members {
        memberRole
        entityId
        entityCode
        entityName
        domainCode
      }
      attributes
      validFrom
      validTo
      metadata
      createdAt
      updatedAt
    }
  }
`;

const DQ_RULE_FIELDS = `
  id
  gatesGolden
  ruleCode
  ruleName
  domainCode
  attributeCode
  ruleType
  severity
  ruleExpression
  ruleDescription
  thresholdValue
  isActive
  autoRemediate
  createdAt
  updatedAt
  scope
  clientId
  offForClient
  canChange
  canSwitch
  offReason
`;

export const CREATE_DQ_RULE_MUTATION = `
  mutation CreateDQRule($input: CreateDQRuleInput!) {
    createDQRule(input: $input) {
      rule { ${DQ_RULE_FIELDS} }
      errors { field message code }
    }
  }
`;

export const UPDATE_DQ_RULE_MUTATION = `
  mutation UpdateDQRule($input: UpdateDQRuleInput!) {
    updateDQRule(input: $input) {
      rule { ${DQ_RULE_FIELDS} }
      errors { field message code }
    }
  }
`;

// ============== COMPLIANCE RULES ENGINE ==============

const COMPLIANCE_ROLLUP_HOP_FIELDS = `
  relationshipCode
  direction
  recursive
`;

const COMPLIANCE_DIMENSION_FIELDS = `
  sourceScope
  offsetUnit
  offsetAmount
  snapTo
  knowledgeMode
  relationshipPath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
`;

const COMPLIANCE_CONDITION_FIELDS = `
  id
  ruleVersionId
  appliesTo
  conditionGroup
  conditionOrder
  attributeCode
  attributeDimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  operator
  value
  compareAttributeCode
  compareDimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  leftExpression
  rightExpression
  logicOperator
`;

const COMPLIANCE_MEASURE_LINE_FIELDS = `
  id
  side
  lineOrder
  label
  kind
  sign
  attributeCode
  expression
  dimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  path { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  weightAttributeCode
  valuePath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  transform
  priceAttributeCode
  pct
  pctAttributeCode
  pctPath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  totalPath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  required
  conditions { ${COMPLIANCE_CONDITION_FIELDS} }
  totalConditions { ${COMPLIANCE_CONDITION_FIELDS} }
`;

const COMPLIANCE_VERSION_FIELDS = `
  id
  ruleId
  versionNumber
  validFrom
  validTo
  systemFrom
  systemTo
  ruleName
  description
  changeReason
  baseDomainCode
  baseRollupPath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  groupByPath { ${COMPLIANCE_ROLLUP_HOP_FIELDS} }
  groupByAttributeCode
  numeratorAttributeCode
  numeratorAggregation
  numeratorDimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  denominatorDimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  groupByDimension { ${COMPLIANCE_DIMENSION_FIELDS} }
  resultTransform
  denominatorAttributeCode
  denominatorAggregation
  denominatorScope
  denominatorSource
  denominatorConstantValue
  resultUnit
  limitDirection
  softLimitValue
  hardLimitValue
  hardLimitAttributeCode
  softLimitFactor
  defaultSourceScope
  isActive
  conditions { ${COMPLIANCE_CONDITION_FIELDS} }
  measureLines { ${COMPLIANCE_MEASURE_LINE_FIELDS} }
  metadata
  createdAt
  createdBy
`;

const COMPLIANCE_SCOPE_ASSIGNMENT_FIELDS = `
  id
  ruleId
  scopeType
  entityId
  entityCode
  entityName
  includeChildren
  notes
  createdAt
  createdBy
`;

export const COMPLIANCE_RULES_QUERY = `
  query ComplianceRules($filter: ComplianceRuleFilter) {
    complianceRules(filter: $filter) {
      id
      ruleCode
      ruleName
      ruleCategory
      anchorDomainCode
      appliesToAll
      isActive
      description
      createdAt
      updatedAt
      currentVersion {
        ${COMPLIANCE_VERSION_FIELDS}
      }
    }
  }
`;

export const COMPLIANCE_RULE_QUERY = `
  query ComplianceRule($id: ID, $ruleCode: String) {
    complianceRule(id: $id, ruleCode: $ruleCode) {
      id
      ruleCode
      ruleName
      ruleCategory
      anchorDomainCode
      appliesToAll
      isActive
      description
      metadata
      createdAt
      updatedAt
      createdBy
      versions {
        ${COMPLIANCE_VERSION_FIELDS}
      }
      currentVersion {
        ${COMPLIANCE_VERSION_FIELDS}
      }
      scopeAssignments {
        ${COMPLIANCE_SCOPE_ASSIGNMENT_FIELDS}
      }
    }
  }
`;

export const CREATE_COMPLIANCE_RULE_MUTATION = `
  mutation CreateComplianceRule($input: CreateComplianceRuleInput!) {
    createComplianceRule(input: $input) {
      rule {
        id
        ruleCode
        ruleName
        ruleCategory
        anchorDomainCode
        appliesToAll
        isActive
        description
      }
      errors { field message code }
    }
  }
`;

export const UPDATE_COMPLIANCE_RULE_MUTATION = `
  mutation UpdateComplianceRule($id: ID!, $input: UpdateComplianceRuleInput!) {
    updateComplianceRule(id: $id, input: $input) {
      rule {
        id
        ruleCode
        ruleName
        ruleCategory
        appliesToAll
        isActive
        description
      }
      errors { field message code }
    }
  }
`;

export const DELETE_COMPLIANCE_RULE_MUTATION = `
  mutation DeleteComplianceRule($id: ID!) {
    deleteComplianceRule(id: $id) {
      success
      errors { field message code }
    }
  }
`;

export const CREATE_COMPLIANCE_RULE_VERSION_MUTATION = `
  mutation CreateComplianceRuleVersion($input: CreateComplianceRuleVersionInput!) {
    createComplianceRuleVersion(input: $input) {
      version {
        ${COMPLIANCE_VERSION_FIELDS}
      }
      errors { field message code }
    }
  }
`;

export const CREATE_COMPLIANCE_SCOPE_ASSIGNMENT_MUTATION = `
  mutation CreateComplianceScopeAssignment($input: CreateComplianceScopeAssignmentInput!) {
    createComplianceScopeAssignment(input: $input) {
      scopeAssignment {
        ${COMPLIANCE_SCOPE_ASSIGNMENT_FIELDS}
      }
      errors { field message code }
    }
  }
`;

export const DELETE_COMPLIANCE_SCOPE_ASSIGNMENT_MUTATION = `
  mutation DeleteComplianceScopeAssignment($id: ID!) {
    deleteComplianceScopeAssignment(id: $id) {
      success
      errors { field message code }
    }
  }
`;

// The Compliance page's queries live with its tab builder, so read_surface runs the same ones.
export { COMPLIANCE_RESULTS_QUERY, COMPLIANCE_RULE_BOOK_QUERY, COMPLIANCE_TARGET_BOARD_QUERY } from '@tapestrai/graphql/src/lib/compliance-tabs';

export const UPSERT_COMPLIANCE_THRESHOLD_MUTATION = `
  mutation UpsertComplianceThreshold($input: UpsertComplianceThresholdInput!) {
    upsertComplianceThreshold(input: $input) {
      threshold { id }
      errors { field message code }
    }
  }
`;

export const DELETE_COMPLIANCE_THRESHOLD_MUTATION = `
  mutation DeleteComplianceThreshold($id: ID!) {
    deleteComplianceThreshold(id: $id) {
      success
      errors { field message code }
    }
  }
`;

export const EVALUATE_COMPLIANCE_RULE_MUTATION = `
  mutation EvaluateComplianceRule($input: EvaluateComplianceRuleInput!) {
    evaluateComplianceRule(input: $input) {
      run {
        id
        ruleId
        ruleVersionId
        asOfDate
        knowledgeDate
        sourceScope
        runStatus
        errorMessage
        resultCount
        breachCount
        startedAt
        completedAt
      }
      errors { field message code }
    }
  }
`;

export const ENQUEUE_COMPLIANCE_RUN_MUTATION = `
  mutation EnqueueComplianceRun($input: EnqueueComplianceRunInput!) {
    enqueueComplianceRun(input: $input) {
      runId
      errors { field message code }
    }
  }
`;

export const COMPLIANCE_EVALUATION_RUN_QUERY = `
  query ComplianceEvaluationRun($id: ID!) {
    complianceEvaluationRun(id: $id) {
      id
      ruleId
      ruleVersionId
      asOfDate
      knowledgeDate
      sourceScope
      runStatus
      errorMessage
      resultCount
      breachCount
      triggeredBy
      startedAt
      completedAt
      results {
        id
        anchorEntityId
        anchorEntityCode
        anchorEntityName
        groupByValue
        numeratorValue
        denominatorValue
        computedValue
        limitDirection
        softLimitValue
        hardLimitValue
        status
        breachAmount
        contributingCount
      }
    }
  }
`;

export const COMPLIANCE_RESULT_CONTRIBUTORS_QUERY = `
  query ComplianceResultContributors($resultId: ID!) {
    complianceResultContributors(resultId: $resultId) {
      resultId
      baseDomainCode
      numeratorAggregation
      total
      columns { code label role }
      rows { entityId entityCode entityName numeratorValue sharePercent values amountLabel amountSide }
    }
  }
`;

export const COMPLIANCE_RESULT_EXPLANATION_QUERY = `
  query ComplianceResultExplanation($resultId: ID!) {
    complianceResultExplanation(resultId: $resultId)
  }
`;

export const COMPLIANCE_RESULT_LINE_RECORDS_QUERY = `
  query ComplianceResultLineRecords($resultId: ID!, $side: String!, $lineOrder: Int!) {
    complianceResultLineRecords(resultId: $resultId, side: $side, lineOrder: $lineOrder) {
      total
      contributionTotal
      rows {
        entityId entityCode entityName domainCode
        subjectId subjectCode subjectName subjectDomainCode
        attributeCode value weight contribution sharePercent
      }
    }
  }
`;

export const COMPLIANCE_EVALUATION_RUNS_QUERY = `
  query ComplianceEvaluationRuns($ruleId: ID, $first: Int) {
    complianceEvaluationRuns(ruleId: $ruleId, first: $first) {
      id
      ruleId
      ruleVersionId
      asOfDate
      knowledgeDate
      sourceScope
      runStatus
      errorMessage
      resultCount
      breachCount
      startedAt
      completedAt
    }
  }
`;

// ============== TENANCY (multi-tenant client/user management) ==============

export const ME_QUERY = `
  query Me {
    me {
      id
      email
      displayName
      chatVoice
      chatInstructions
      isTenantAdmin
      canAccessAdmin
      canManageEntityAccess
      clients {
        id
        clientCode
        clientName
        isActive
        isInternal
      }
      memberships {
        clientId
        clientCode
        clientName
        isCurrent
        lastEnteredAt
      }
      workingClient {
        clientId
        clientCode
        clientName
      }
    }
  }
`;

export const CLIENTS_QUERY = `
  query Clients {
    clients {
      id
      clientCode
      clientName
      isActive
      isInternal
      createdAt
      curatedModules
      moduleCodes
    }
  }
`;

export const CLIENT_MODULE_CATALOG_QUERY = `
  query ClientModuleCatalog {
    clientModuleCatalog {
      code
      name
      description
      domainCodes
      surfaceCodes
      workflowCodes
      toolHrefs
    }
  }
`;

const CLIENT_CATALOG_TYPE_FIELDS = `
  domainCode
  catalogName
  displayName
  hidden
  catalogIsActive
  clientOwned
  inModules
  groupCode
  groupName
  groupOrder
  displayOrder
  parentDomainCode
  fieldCount
  hiddenFieldCount
  renamedFieldCount
  fieldsLoaded
  aliases { id label shared }
  sections { sectionName displayOrder }
  fields {
    attributeId
    attributeCode
    catalogName
    displayName
    sectionName
    sortOrder
    isRequired
    isDerived
    catalogIsVisible
    hidden
  }
`;

// One client's entity types, without each type's fields. Open a type with CLIENT_CATALOG_TYPE_QUERY.
export const CLIENT_CATALOG_TREE_QUERY = `
  query ClientCatalogTree($clientId: ID!) {
    clientCatalogTree(clientId: $clientId) {
      clientId
      clientName
      canEdit
      sessionClient
      types { ${CLIENT_CATALOG_TYPE_FIELDS} }
    }
  }
`;

export const CLIENT_CATALOG_TYPE_QUERY = `
  query ClientCatalogType($clientId: ID!, $domainCode: String!) {
    clientCatalogType(clientId: $clientId, domainCode: $domainCode) { ${CLIENT_CATALOG_TYPE_FIELDS} }
  }
`;

// How many records of one entity type hold a value in each field, for the client the session is working in.
export const CLIENT_FIELD_USAGE_QUERY = `
  query ClientFieldUsage($domainCode: String!) {
    clientCatalogSettings(domainCode: $domainCode) {
      recordCount
      fields { attributeId recordsWithValue }
    }
  }
`;

export const SESSION_CATALOG_CLIENT_QUERY = `
  query SessionCatalogClient {
    sessionCatalogClient { clientId clientName canEdit }
  }
`;

const CLIENT_CATALOG_TYPE_RESULT = `
  success
  errors { field message code }
  type { ${CLIENT_CATALOG_TYPE_FIELDS} }
`;

export const SET_CLIENT_TYPE_HIDDEN_MUTATION = `
  mutation SetClientTypeHidden($clientId: ID!, $domainCode: String!, $hidden: Boolean!) {
    setClientTypeHidden(clientId: $clientId, domainCode: $domainCode, hidden: $hidden) { ${CLIENT_CATALOG_TYPE_RESULT} }
  }
`;

export const SET_CLIENT_FIELDS_HIDDEN_MUTATION = `
  mutation SetClientFieldsHidden($clientId: ID!, $domainCode: String!, $attributeIds: [ID!]!, $hidden: Boolean!) {
    setClientFieldsHidden(clientId: $clientId, domainCode: $domainCode, attributeIds: $attributeIds, hidden: $hidden) { ${CLIENT_CATALOG_TYPE_RESULT} }
  }
`;

export const SET_CLIENT_TYPE_NAME_MUTATION = `
  mutation SetClientTypeName($clientId: ID!, $domainCode: String!, $displayName: String) {
    setClientTypeName(clientId: $clientId, domainCode: $domainCode, displayName: $displayName) { ${CLIENT_CATALOG_TYPE_RESULT} }
  }
`;

export const ADD_CLIENT_TYPE_WORD_MUTATION = `
  mutation AddClientTypeWord($clientId: ID!, $domainCode: String!, $label: String!) {
    addClientTypeWord(clientId: $clientId, domainCode: $domainCode, label: $label) { ${CLIENT_CATALOG_TYPE_RESULT} }
  }
`;

export const REMOVE_CLIENT_TYPE_WORD_MUTATION = `
  mutation RemoveClientTypeWord($clientId: ID!, $domainCode: String!, $aliasId: ID!) {
    removeClientTypeWord(clientId: $clientId, domainCode: $domainCode, aliasId: $aliasId) { ${CLIENT_CATALOG_TYPE_RESULT} }
  }
`;

// What the client the session is working in calls one field. A blank name clears it.
export const SET_CLIENT_FIELD_NAME_MUTATION = `
  mutation SetClientFieldName($attributeId: ID!, $displayName: String) {
    setClientFieldName(attributeId: $attributeId, displayName: $displayName) {
      success
      errors { field message code }
    }
  }
`;

export const SET_CLIENT_MODULES_MUTATION = `
  mutation SetClientModules($clientId: ID!, $curated: Boolean!, $moduleCodes: [String!]!) {
    setClientModules(clientId: $clientId, curated: $curated, moduleCodes: $moduleCodes) {
      success
      errors { field message code }
    }
  }
`;

export const CLIENT_FEATURES_QUERY = `
  query ClientFeatures($clientId: ID!) {
    clientFeatures(clientId: $clientId) {
      clientId
      curated
      canEdit
      grants { kind code }
      choices { kind code on }
      workflows { code name }
    }
  }
`;

export const SET_CLIENT_FEATURE_MUTATION = `
  mutation SetClientFeature($clientId: ID!, $kind: String!, $code: String!, $on: Boolean!) {
    setClientFeature(clientId: $clientId, kind: $kind, code: $code, on: $on) {
      success
      errors { field message code }
    }
  }
`;

export const CLIENT_USERS_QUERY = `
  query ClientUsers($clientId: ID!) {
    clientUsers(clientId: $clientId) {
      id
      userId
      isActive
      profile {
        id
        email
        displayName
        isActive
      }
      roles {
        id
        roleCode
        roleName
      }
    }
  }
`;

export const ROLES_QUERY = `
  query Roles($clientId: ID) {
    roles(clientId: $clientId) {
      id
      clientId
      roleCode
      roleName
      description
      isSystemRole
      permissionCodes
      profileKind
      sortOrder
    }
  }
`;

export const RIGHTS_QUERY = `
  query Rights {
    rights {
      code
      label
      area
      description
      sortOrder
    }
  }
`;

export const PERMISSIONS_CATALOG_QUERY = `
  query PermissionsCatalog {
    permissionsCatalog
  }
`;

export const ENTITY_GRANTS_QUERY = `
  query EntityGrants($entityId: ID!) {
    entityGrants(entityId: $entityId) {
      id
      clientId
      entityId
      granteeType
      userId
      roleId
      granteeLabel
      accessLevel
      includeChildren
      createdAt
    }
  }
`;

export const CREATE_CLIENT_MUTATION = `
  mutation CreateClient($input: CreateClientInput!) {
    createClient(input: $input) { success errors { field message code } }
  }
`;

export const CREATE_ROLE_MUTATION = `
  mutation CreateRole($input: CreateRoleInput!) {
    createRole(input: $input) { success errors { field message code } }
  }
`;

export const INVITE_USER_MUTATION = `
  mutation InviteUser($input: InviteUserInput!) {
    inviteUser(input: $input) { success errors { field message code } }
  }
`;

export const ASSIGN_ROLE_MUTATION = `
  mutation AssignRole($input: AssignRoleInput!) {
    assignRole(input: $input) { success errors { field message code } }
  }
`;

export const REVOKE_ROLE_MUTATION = `
  mutation RevokeRole($clientId: ID!, $userId: ID!, $roleId: ID!) {
    revokeRole(clientId: $clientId, userId: $userId, roleId: $roleId) { success errors { field message code } }
  }
`;

export const DEACTIVATE_CLIENT_USER_MUTATION = `
  mutation DeactivateClientUser($clientId: ID!, $userId: ID!) {
    deactivateClientUser(clientId: $clientId, userId: $userId) { success errors { field message code } }
  }
`;

export const CLIENT_AUTH_REQUIREMENTS_QUERY = `
  query ClientAuthRequirements($clientId: ID!) {
    clientAuthRequirements(clientId: $clientId) {
      clientId
      passwordEnabled
      mfaRequired
      emailDomains
    }
    clientIdentityProviders(clientId: $clientId) {
      id
      clientId
      provider
      displayName
      emailDomain
      azureTenantId
      samlMetadataUrl
      oidcIssuer
      oidcClientId
      oidcIdentifier
      ssoProviderId
      registrationStatus
      registrationError
      isEnabled
    }
  }
`;

export const UPDATE_CLIENT_AUTH_REQUIREMENTS_MUTATION = `
  mutation UpdateClientAuthRequirements($input: UpdateClientAuthRequirementsInput!) {
    updateClientAuthRequirements(input: $input) { success errors { field message code } }
  }
`;

export const UPSERT_CLIENT_IDENTITY_PROVIDER_MUTATION = `
  mutation UpsertClientIdentityProvider($input: UpsertClientIdentityProviderInput!) {
    upsertClientIdentityProvider(input: $input) { success errors { field message code } }
  }
`;

export const DELETE_CLIENT_IDENTITY_PROVIDER_MUTATION = `
  mutation DeleteClientIdentityProvider($id: ID!) {
    deleteClientIdentityProvider(id: $id) { success errors { field message code } }
  }
`;

export const GRANT_ENTITY_ACCESS_MUTATION = `
  mutation GrantEntityAccess($input: GrantEntityAccessInput!) {
    grantEntityAccess(input: $input) { success errors { field message code } }
  }
`;

export const REVOKE_ENTITY_ACCESS_MUTATION = `
  mutation RevokeEntityAccess($id: ID!) {
    revokeEntityAccess(id: $id) { success errors { field message code } }
  }
`;

export const ENTITY_ACCESS_QUERY = `
  query EntityAccess($entityId: ID!) {
    entityAccess(entityId: $entityId) {
      entityId
      clientId
      entityCode
      entityName
      domainCode
      restricted
      grants {
        id
        granteeType
        roleId
        userId
        granteeLabel
        accessLevel
        includeChildren
      }
    }
  }
`;

export const ENTITY_ACCESS_ROSTER_QUERY = `
  query EntityAccessRoster($clientId: ID!, $search: String) {
    entityAccessRoster(clientId: $clientId, search: $search) {
      entityId
      clientId
      entityCode
      entityName
      domainCode
      restricted
      grants {
        id
        granteeType
        roleId
        userId
        granteeLabel
        accessLevel
        includeChildren
      }
    }
  }
`;

export const SET_ENTITY_ROLE_ACCESS_MUTATION = `
  mutation SetEntityRoleAccess($clientId: ID!, $entityId: ID!, $roles: [EntityRoleGrantInput!]!) {
    setEntityRoleAccess(clientId: $clientId, entityId: $entityId, roles: $roles) {
      success
      errors { field message code }
    }
  }
`;

export const ENTER_CLIENT_MUTATION = `
  mutation EnterClient($clientId: ID!) {
    enterClient(clientId: $clientId) { success clientId errors { field message code } }
  }
`;

export const UPDATE_PROFILE_MUTATION = `
  mutation UpdateProfile($input: UpdateProfileInput!) {
    updateProfile(input: $input) {
      success
      profile {
        id
        email
        displayName
        chatVoice
        chatInstructions
        isTenantAdmin
      }
      errors { field message code }
    }
  }
`;

// ============== REFERENCE LIST QUERIES ==============

export const REFERENCE_LISTS_QUERY = `
  query ReferenceLists($domainCode: String, $isActive: Boolean) {
    referenceLists(domainCode: $domainCode, isActive: $isActive) {
      id
      listCode
      listName
      domainCode
      description
      isActive
      activeValueCount
      totalValueCount
      totalSynonymCount
      linkedAttributeCount
      createdAt
      updatedAt
    }
  }
`;

export const REFERENCE_LIST_DETAIL_QUERY = `
  query ReferenceListDetail($listCode: String) {
    referenceList(listCode: $listCode) {
      id
      listCode
      listName
      domainCode
      description
      isActive
      activeValueCount
      totalValueCount
      totalSynonymCount
      linkedAttributeCount
      values {
        id
        valueCode
        valueLabel
        displayOrder
        isActive
        synonyms
        parentValueCode
        level
      }
      createdAt
      updatedAt
    }
  }
`;

export const NORMALIZE_VALUE_QUERY = `
  query NormalizeValue($listCode: String!, $values: [String!]!) {
    normalizeValue(listCode: $listCode, values: $values) {
      normalized
      input
      canonicalCode
      canonicalLabel
      matchType
      confidence
      message
    }
  }
`;

export const CREATE_REFERENCE_LIST_MUTATION = `
  mutation CreateReferenceList($input: CreateReferenceListInput!) {
    createReferenceList(input: $input) {
      referenceList { id listCode listName }
      errors { field message code }
    }
  }
`;

export const ADD_REFERENCE_LIST_VALUE_MUTATION = `
  mutation AddReferenceListValue($input: AddReferenceListValueInput!) {
    addReferenceListValue(input: $input) {
      value { id valueCode valueLabel synonyms }
      errors { field message code }
    }
  }
`;

export const UPDATE_REFERENCE_LIST_MUTATION = `
  mutation UpdateReferenceList($input: UpdateReferenceListInput!) {
    updateReferenceList(input: $input) {
      referenceList { id listCode listName description isActive }
      errors { field message code }
    }
  }
`;

export const DELETE_REFERENCE_LIST_MUTATION = `
  mutation DeleteReferenceList($id: ID!) {
    deleteReferenceList(id: $id) {
      success
      errors { field message code }
    }
  }
`;

export const UPDATE_REFERENCE_LIST_VALUE_MUTATION = `
  mutation UpdateReferenceListValue($input: UpdateReferenceListValueInput!) {
    updateReferenceListValue(input: $input) {
      value { id valueCode valueLabel synonyms isActive displayOrder }
      errors { field message code }
    }
  }
`;

export const DELETE_REFERENCE_LIST_VALUE_MUTATION = `
  mutation DeleteReferenceListValue($id: ID!) {
    deleteReferenceListValue(id: $id) {
      success
      errors { field message code }
    }
  }
`;

export const ADD_VALUE_SYNONYMS_MUTATION = `
  mutation AddValueSynonyms($input: AddSynonymsInput!) {
    addValueSynonyms(input: $input) {
      value { id valueCode valueLabel synonyms }
      errors { field message code }
    }
  }
`;

export const REMOVE_VALUE_SYNONYMS_MUTATION = `
  mutation RemoveValueSynonyms($input: AddSynonymsInput!) {
    removeValueSynonyms(input: $input) {
      value { id valueCode valueLabel synonyms }
      errors { field message code }
    }
  }
`;

const RECONCILIATION_RUN_FIELDS = `
  id
  anchorEntityId
  anchorEntityCode
  anchorEntityName
  domainCode
  asOfDate
  compareAsOfDate
  status
  stageIndex
  assignedTo
  openBreakCount
  decidedAt
  decisionNotes
  createdAt
  definition {
    id
    definitionCode
    definitionName
    description
    domainCode
    compareMode
    grain
    stages
  }
  identities { code name calculated compareValue variance passed message }
`;

const RECONCILIATION_LINE_FIELDS = `
  lines {
    id
    lineEntityId
    lineCode
    lineName
    attributeCode
    attributeName
    breakKind
    cells { key label value numeric }
    goldenValue
    variance
    isBreak
    status
    resolutionSourceCode
    resolutionValue
    resolutionNotes
  }
`;

export const RECONCILIATION_DEFINITIONS_QUERY = `
  query ReconciliationDefinitions {
    reconciliationDefinitions {
      id
      definitionCode
      definitionName
      description
      domainCode
      compareMode
      grain
      stages
    }
  }
`;

export const RECONCILIATION_RUNS_QUERY = `
  query ReconciliationRuns {
    reconciliationRuns(first: 40) {
      ${RECONCILIATION_RUN_FIELDS}
    }
  }
`;

export const RECONCILIATION_RUN_QUERY = `
  query ReconciliationRun($id: ID!) {
    reconciliationRun(id: $id) {
      ${RECONCILIATION_RUN_FIELDS}
      ${RECONCILIATION_LINE_FIELDS}
    }
  }
`;

export const OPEN_RECONCILIATION_RUN_MUTATION = `
  mutation OpenReconciliationRun($input: OpenReconciliationRunInput!) {
    openReconciliationRun(input: $input) {
      run {
        ${RECONCILIATION_RUN_FIELDS}
      }
      errors { field message code }
    }
  }
`;

export const RESOLVE_RECONCILIATION_LINE_MUTATION = `
  mutation ResolveReconciliationLine($input: ResolveReconciliationLineInput!) {
    resolveReconciliationLine(input: $input) {
      run {
        ${RECONCILIATION_RUN_FIELDS}
        ${RECONCILIATION_LINE_FIELDS}
      }
      errors { field message code }
    }
  }
`;

export const DECIDE_RECONCILIATION_RUN_MUTATION = `
  mutation DecideReconciliationRun($input: DecideReconciliationRunInput!) {
    decideReconciliationRun(input: $input) {
      run {
        ${RECONCILIATION_RUN_FIELDS}
        ${RECONCILIATION_LINE_FIELDS}
      }
      errors { field message code }
    }
  }
`;


export const MATCH_RULES_QUERY = `
  query MatchRules {
    matchRules {
      id
      ruleCode
      ruleName
      description
      minScore
      autoScore
      domainCodes
      isActive
      clauses {
        id
        clauseCode
        attributeCodes
        useEntityName
        algorithm
        threshold
        weight
        deterministic
        isActive
      }
    }
  }
`;

export const MERGE_CANDIDATES_QUERY = `
  query MergeCandidates($filter: MergeCandidateFilter) {
    mergeCandidates(filter: $filter) {
      scannedCount
      truncated
      candidates {
        score
        ruleCode
        ruleName
        reasons { clauseCode algorithm label leftValue rightValue leftAttribute rightAttribute similarity deterministic }
        fields { attributeCode attributeName survivorValue retiredValue status }
        left { id entityCode entityName domainCode createdAt relationshipCount children { id entityCode entityName domainCode createdAt descendantCount } context { parentDomainCode path { id entityCode entityName domainCode } otherParents key { attributeCode attributeName value } } }
        right { id entityCode entityName domainCode createdAt relationshipCount children { id entityCode entityName domainCode createdAt descendantCount } context { parentDomainCode path { id entityCode entityName domainCode } otherParents key { attributeCode attributeName value } } }
      }
    }
  }
`;

/** Just the pairs, to tell whether a record has possible duplicates. */
export const MERGE_CANDIDATE_PAIRS_QUERY = `
  query MergeCandidatePairs($filter: MergeCandidateFilter) {
    mergeCandidates(filter: $filter) {
      candidates {
        left { id }
        right { id }
      }
    }
  }
`;

export const MERGE_PREVIEW_QUERY = `
  query MergePreview($survivorId: ID!, $retiredId: ID!, $ruleCode: String) {
    mergePreview(survivorId: $survivorId, retiredId: $retiredId, ruleCode: $ruleCode) {
      score
      ruleName
      relationshipsToMove
      reasons { label leftValue rightValue similarity deterministic }
      survivor { id entityCode entityName domainCode }
      retired { id entityCode entityName domainCode }
      fields { attributeCode attributeName survivorValue retiredValue status }
    }
  }
`;

export const MERGE_ENTITIES_MUTATION = `
  mutation MergeEntities($survivorId: ID!, $retiredId: ID!, $fieldChoices: [MergeFieldChoiceInput!], $matchScore: Int, $matchReasons: JSON) {
    mergeEntities(survivorId: $survivorId, retiredId: $retiredId, fieldChoices: $fieldChoices, matchScore: $matchScore, matchReasons: $matchReasons) {
      success
      survivorId
      retiredId
      attributesCopied
      relationshipsMoved
      intersectionsMoved
      positionsMoved
      errors { field message code }
    }
  }
`;

export const UPDATE_MATCH_RULE_MUTATION = `
  mutation UpdateMatchRule($input: UpdateMatchRuleInput!) {
    updateMatchRule(input: $input) {
      rule { id ruleCode }
      errors { field message code }
    }
  }
`;

export const ENTITY_GRAPH_QUERY = `
  query EntityGraph($entityId: ID!, $depth: Int, $relationshipCodes: [String!]) {
    entityGraph(entityId: $entityId, depth: $depth, relationshipCodes: $relationshipCodes) {
      rootId
      nodes { id entityCode entityName domainCode depth direction }
      edges { id parentEntityId childEntityId relationshipCode relationshipType isPrimary metadata }
    }
  }
`;

export const LINK_ATTRIBUTE_TO_LIST_MUTATION = `
  mutation LinkAttributeToList($attributeId: ID!, $listCode: String!) {
    linkAttributeToList(attributeId: $attributeId, listCode: $listCode) {
      success
      attribute { id attributeCode referenceListCode dataType }
      errors { field message code }
    }
  }
`;

/** Data patterns: the latest data profile and its findings (docs/DATA_PATTERNS.md). */
export const DATA_PATTERNS_QUERY = `
  query DataPatterns($status: String) {
    dataPatterns(status: $status) {
      available
      run {
        id asOf knowledge compareTo finishedAt recordTypes attributes records valuesRead findings notes
        coverage { domainCode records attributes measured unmeasured findings unmeasuredAttributes { code name populated usedBy } }
      }
      job { id status createdAt startedAt finishedAt error }
      findings {
        id key kind domainCode attributeCode otherAttributeCode label summary evidence expression
        records population strength status decidedReason decidedAt firstSeenAt lastSeenAt
        members { id code name value with }
      }
    }
  }
`;

export const REQUEST_DATA_PROFILE_MUTATION = `
  mutation RequestDataProfile($asOfDate: Date, $knowledgeDate: String) {
    requestDataProfile(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {
      status
      jobRunId
      errors { field message code }
    }
  }
`;

export const SET_DATA_PATTERN_STATUS_MUTATION = `
  mutation SetDataPatternStatus($key: String!, $status: String!, $reason: String) {
    setDataPatternStatus(key: $key, status: $status, reason: $reason) {
      key
      status
      errors { field message code }
    }
  }
`;

/** The kept answers and whether a client keeps each ready in the background (Client Management > Kept ready). */
export const CLIENT_WARM_LIST_QUERY = `
  query ClientWarmList($clientId: ID!) {
    clientWarmList(clientId: $clientId) {
      question label shownOn note canWarm sharedWarm clientWarm warm chosenAt askedLastWeek
    }
  }
`;

export const SET_CLIENT_WARM_MUTATION = `
  mutation SetClientWarm($clientId: ID!, $question: String!, $warm: Boolean) {
    setClientWarm(clientId: $clientId, question: $question, warm: $warm) { success errors { message } }
  }
`;
