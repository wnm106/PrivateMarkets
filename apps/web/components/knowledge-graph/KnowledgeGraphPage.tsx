'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { KNOWLEDGE_GRAPH_TAB_INFO, knowledgeGraphTabs, longDate, timePoints, type KnowledgeTabKey } from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { useTemporalStore } from '@/lib/store';
import { usePublishTabs } from '@/lib/view-context';
import { GraphTab, initialView, type GraphView } from './GraphTab';
import { SchemaTab } from './SchemaTab';
import { useKnowledgeGraph } from './use-knowledge-graph';

type PageTab = 'schema' | 'graph';

/** Table schema first: the plain picture the graph is then read against. */
const TABS: Array<{ key: PageTab; info: (typeof KNOWLEDGE_GRAPH_TAB_INFO)[KnowledgeTabKey] }> = [
  { key: 'schema', info: KNOWLEDGE_GRAPH_TAB_INFO.tableSchema },
  { key: 'graph', info: KNOWLEDGE_GRAPH_TAB_INFO.knowledgeGraph },
];

/**
 * The Knowledge graph page, under Tools > Domains in the sidebar: the client's entity model as a diagram
 * and tables (Table schema) and as a 3D graph of entity types, sources and time (Knowledge graph).
 * Both tabs read the one entity-type graph load, so they cannot disagree, and both are published to
 * the assistant whether or not they are open.
 */
export function KnowledgeGraphPage() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const asked = searchParams.get('tab');
  const [tab, setOpenTab] = useState<PageTab>(asked === 'graph' ? 'graph' : 'schema');
  const asOfDate = useTemporalStore((state) => state.asOfDate);
  const knowledgeDate = useTemporalStore((state) => state.knowledgeDate);
  const [reload, setReload] = useState(0);
  const { graph, loading, error } = useKnowledgeGraph({ level: 'types' }, true, reload);
  const [view, setViewState] = useState<GraphView>(() => initialView('types'));
  const [pointIndex, setPointIndex] = useState(7);
  const setView = useCallback((patch: Partial<GraphView>) => setViewState((current) => ({ ...current, ...patch })), []);

  // The open tab is in the URL (?tab=graph), so a reload or a shared link opens it.
  const setTab = useCallback((next: PageTab) => {
    setOpenTab(next);
    const params = new URLSearchParams(window.location.search);
    if (next === 'schema') params.delete('tab'); else params.set('tab', next);
    const text = params.toString();
    // History API, not router.replace: Next keeps useSearchParams in sync without re-rendering the page on the server.
    window.history.replaceState(window.history.state, '', text ? `${pathname}?${text}` : pathname);
  }, [pathname]);

  // A new read starts at the As Of date, with nothing selected from the one before.
  useEffect(() => {
    if (!graph) return;
    setPointIndex(timePoints(graph.asOfDate).length - 1);
    setViewState((current) => ({ ...current, selected: null, isolate: null }));
  }, [graph]);

  const points = useMemo(() => (graph ? timePoints(graph.asOfDate) : null), [graph]);
  const at = graph && points ? points[Math.min(pointIndex, points.length - 1)] : null;

  // Every tab is published, open or not, from the one builder the assistant also reads off the page.
  const tabs = useMemo(() => knowledgeGraphTabs(graph, at), [graph, at]);
  usePublishTabs(tabs);

  const knownLabel = knowledgeDate && knowledgeDate.slice(0, 10) < new Date().toISOString().slice(0, 10) ? longDate(knowledgeDate.slice(0, 10)) : 'now';

  const body = (() => {
    if (error) {
      return (
        <div className="kg-state" role="alert">
          <b>The graph could not be read.</b>
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setReload((count) => count + 1)}>Try again</button>
        </div>
      );
    }
    if (loading || !graph || !at) {
      return <div className="kg-state" role="status">Reading this client&rsquo;s entity types, relationships and sources…</div>;
    }
    if (graph.nodes.length === 0) {
      return <div className="kg-state"><b>No relationships are recorded for this client at these dates.</b><span>Change As Of or Known at the top to read another date.</span></div>;
    }
    return tab === 'graph' ? (
      <GraphTab graph={graph} view={view} setView={setView} pointIndex={pointIndex} setPointIndex={setPointIndex} />
    ) : (
      <SchemaTab graph={graph} at={at} />
    );
  })();

  return (
    <div className="view-fade kg-page">
      <div className="page-header">
        <div className="page-title-block">
          <div style={{ width: '4px', height: '48px', background: '#1b3a4b' }} />
          <div>
            <div className="page-title">Knowledge graph</div>
            <div className="page-meta">
              {graph
                ? `${graph.nodes.length.toLocaleString('en-US')} entity types · ${graph.edges.length.toLocaleString('en-US')} relationship types · As Of ${longDate(asOfDate)} · Known ${knownLabel}`
                : `As Of ${longDate(asOfDate)} · Known ${knownLabel}`}
            </div>
          </div>
        </div>
      </div>

      <div className="da-tabs" role="tablist" aria-label="Views of the client's entity model">
        {TABS.map(({ key, info }) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} title={info.purpose} onClick={() => setTab(key)}>
            {info.label}
          </button>
        ))}
      </div>

      <div className="kg-body" role="tabpanel">{body}</div>
    </div>
  );
}
