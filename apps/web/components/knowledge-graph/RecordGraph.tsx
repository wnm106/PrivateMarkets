'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { KNOWN_ON_OPEN, RECORD_GRAPH_TAB_INFO, recordGraphTab, timePoints, type KgTab } from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { GraphTab, initialView, type GraphView } from './GraphTab';
import { useKnowledgeGraph } from './use-knowledge-graph';

/**
 * The Knowledge graph tab on a record: the record's own links to other records, the sources behind
 * their values and the dates the links were true, as one graph centred on the record.
 *
 * Read only when the tab is first opened, as a costly tab is (docs/SURFACE_TABS.md): until then the
 * record page publishes the tab with a note saying so. The load, the slider and the view live here,
 * not in the drawing, so they survive moving to another tab and back, and the assistant keeps the
 * figures after the tab is left.
 */
export function useRecordGraph(entityId: string, active: boolean) {
  const [opened, setOpened] = useState(false);
  const [openedFor, setOpenedFor] = useState(entityId);
  if (openedFor !== entityId) {
    setOpenedFor(entityId);
    setOpened(false);
  }
  useEffect(() => {
    if (active) setOpened(true);
  }, [active, entityId]);

  const { graph, loading, error } = useKnowledgeGraph({ level: 'records', focusEntityId: entityId }, opened);
  const [view, setViewState] = useState<GraphView>(() => initialView('records'));
  const [pointIndex, setPointIndex] = useState(7);
  const setView = useCallback((patch: Partial<GraphView>) => setViewState((current) => ({ ...current, ...patch })), []);

  useEffect(() => {
    if (!graph) return;
    setPointIndex(timePoints(graph.asOfDate).length - 1);
    // The record the graph is built around starts selected, so its sources and links are in view.
    setViewState((current) => ({ ...current, selected: graph.focusId ? { kind: 'node', id: graph.focusId } : null, isolate: null }));
  }, [graph]);

  const at = graph ? timePoints(graph.asOfDate)[Math.min(pointIndex, 7)] : null;
  const payload: KgTab = useMemo(
    () => (opened ? recordGraphTab(graph, at) : { ...RECORD_GRAPH_TAB_INFO, data: { note: KNOWN_ON_OPEN } }),
    [opened, graph, at],
  );

  return { graph, loading, error, view, setView, pointIndex, setPointIndex, payload };
}

export type RecordGraphState = ReturnType<typeof useRecordGraph>;

export function RecordGraphPanel({ state, entityName }: { state: RecordGraphState; entityName: string }) {
  const { graph, loading, error, view, setView, pointIndex, setPointIndex } = state;
  if (error) {
    return (
      <div className="kg-state" role="alert">
        <b>The graph could not be read.</b>
        <span>{error}</span>
      </div>
    );
  }
  if (loading || !graph) return <div className="kg-state" role="status">Reading {entityName}&rsquo;s links and sources…</div>;
  if (graph.nodes.length === 0) {
    return <div className="kg-state"><b>{entityName} has no links at these dates.</b><span>Change As Of or Known at the top to read another date.</span></div>;
  }
  const focus = graph.nodes.find((node) => node.id === graph.focusId);
  const shown = graph.edges.length;
  const all = focus?.degree ?? shown;
  return (
    <div className="kg-record">
      <p className="kg-hint">
        Only {entityName}&rsquo;s own relationships are drawn: the records it links to, and the links between them and it.
        {' '}{all > shown ? `${shown.toLocaleString('en-US')} of its ${all.toLocaleString('en-US')} links are shown.` : `All ${shown.toLocaleString('en-US')} of its links are shown.`}
      </p>
      <GraphTab graph={graph} view={view} setView={setView} pointIndex={pointIndex} setPointIndex={setPointIndex} />
    </div>
  );
}
