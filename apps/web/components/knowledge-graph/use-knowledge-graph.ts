'use client';

import { useEffect, useState } from 'react';
import { graphqlQuery } from '@/lib/graphql';
import { useTemporalStore } from '@/lib/store';
import type { KnowledgeGraph } from '@tapestrai/graphql/src/lib/knowledge-graph-model';

const FIELDS = `
    level
    asOfDate
    knowledgeDate
    focusId
    nodes { id code name domainCode since degree valueCount records sources { sourceCode values } }
    edges { id parentId childId code validFrom validTo knownFrom knownTo links counts }
    sources { code name type rank values entities }
    domains { code name groupName color entities attributeCount timeVaryingCount referenceCount attributes { code name dataType timeVarying refDomain values } }
    linkTypes { code name parentDomain childDomain cardinality declared links }
    totals { linksRead entitiesLinked truncated valuesRead sampledRecords }`;

/** The client's entity types and the relationship types between them: the Knowledge graph page. */
const ENTITY_TYPE_GRAPH_QUERY = `query EntityTypeGraph($asOfDate: Date, $knowledgeDate: DateTime) {
  graph: entityTypeGraph(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) {${FIELDS}
  }
}`;

/** A neighbourhood of actual records around one: the Knowledge graph tab on a record. */
const RECORD_GRAPH_QUERY = `query RecordGraph($asOfDate: Date, $knowledgeDate: DateTime, $focusEntityId: ID) {
  graph: knowledgeGraph(asOfDate: $asOfDate, knowledgeDate: $knowledgeDate, focusEntityId: $focusEntityId) {${FIELDS}
  }
}`;

export interface KnowledgeGraphLoad {
  graph: KnowledgeGraph | null;
  loading: boolean;
  error: string | null;
}

/**
 * The knowledge graph, read with the person's As Of and Known dates and view scope. A new date,
 * scope or focus record reads again; until it arrives the graph is null, so nothing is drawn or
 * published for dates it was not read at. `types` reads the entity types of the whole client;
 * `records` reads the records around `focusEntityId`.
 */
export function useKnowledgeGraph(
  options: { level: 'types' } | { level: 'records'; focusEntityId: string },
  enabled = true,
  reloadKey = 0,
): KnowledgeGraphLoad {
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const viewScopeVersion = useTemporalStore((state) => state.viewScopeVersion);
  const [load, setLoad] = useState<KnowledgeGraphLoad>({ graph: null, loading: true, error: null });
  const focusEntityId = options.level === 'records' ? options.focusEntityId : null;
  const level = options.level;

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    setLoad({ graph: null, loading: true, error: null });
    graphqlQuery<{ graph: KnowledgeGraph }>(
      level === 'types' ? ENTITY_TYPE_GRAPH_QUERY : RECORD_GRAPH_QUERY,
      { asOfDate, knowledgeDate: knowledgeDate || null, ...(level === 'records' ? { focusEntityId } : {}) },
      'network-only',
      controller.signal,
    ).then((result) => {
      if (result.aborted) return;
      if (result.error || !result.data) {
        setLoad({ graph: null, loading: false, error: result.error?.message || 'The graph could not be read.' });
        return;
      }
      setLoad({ graph: result.data.graph, loading: false, error: null });
    });
    return () => controller.abort();
  }, [asOfDate, knowledgeDate, viewScopeVersion, level, focusEntityId, enabled, reloadKey]);

  return load;
}
