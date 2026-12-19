'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  ENTITY_SCOPE_ALL,
  entityScopeCodes,
  entityScopeOptions,
  linkLiveAt,
  linkShape,
  linkShapes,
  linkShapeSentence,
  longDate,
  pointLabel,
  previousPoint,
  sliceGraph,
  timePoints,
  type KgNode,
  type DataFabric,
} from '@tapestrai/graphql/src/lib/data-fabric-model';
import { useAttributeInspect, type DerivedInspectTarget } from '@/components/detail/AttributeInspect';
import { entityHref } from '@/components/detail/EntityGraphPanel';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import type { EngineOptions, GraphEngine, GraphPick } from './graph-engine';
import { legendFor, nodeColor, relationshipColor, SHAPE_NAMES, type ColorBy, type SizeBy, type ViewMode } from './palette';
import { TypeEdgeDetail, TypeNodeDetail, typeEdgeDerivation, typeNodeDerivation } from './TypeDetail';

export interface GraphView {
  mode: ViewMode;
  colorBy: ColorBy;
  sizeBy: SizeBy;
  hiddenLinkTypes: ReadonlySet<string>;
  showLabels: boolean;
  showGroupLabels: boolean;
  showPulses: boolean;
  showGrid: boolean;
  autoRotate: boolean;
  physics: boolean;
  layerGap: number;
  diff: boolean;
  /** Which entity types the graph shows on the types level: busiest, one category, or all. */
  scope: string;
  query: string;
  isolate: { id: string; hops: 1 | 2; incident?: boolean } | null;
  selected: GraphPick | null;
}

export const INITIAL_VIEW: GraphView = {
  mode: 'network',
  colorBy: 'group',
  sizeBy: 'links',
  hiddenLinkTypes: new Set(),
  showLabels: true,
  showGroupLabels: true,
  showPulses: true,
  showGrid: true,
  autoRotate: true,
  physics: true,
  layerGap: 140,
  diff: false,
  scope: ENTITY_SCOPE_ALL,
  query: '',
  isolate: null,
  selected: null,
};

/** The view a graph opens in: entity types are sized by how many records they hold and start on all entity types. */
export function initialView(level: DataFabric['level']): GraphView {
  return level === 'types' ? { ...INITIAL_VIEW, sizeBy: 'records', scope: ENTITY_SCOPE_ALL } : INITIAL_VIEW;
}

function modesFor(types: boolean): Array<{ key: ViewMode; label: string; hint: string }> {
  const what = types ? 'an entity type' : 'a record';
  const things = types ? 'Entity types and the relationship types between them' : 'Records and the links between them';
  return [
    { key: 'network', label: 'Relationships', hint: `${things}, in 3D` },
    { key: 'strata', label: 'Sources', hint: `One plane per source: ${what} stands on the plane of the source behind most of its values` },
    { key: 'timeline', label: 'Time', hint: `Height is the date ${what === 'a record' ? 'a record\'s' : 'an entity type\'s'} first link began; the blue plane is the slider date` },
  ];
}

const PRESETS: Array<{ key: 'iso' | 'top' | 'front' | 'side'; label: string }> = [
  { key: 'iso', label: '3D' }, { key: 'top', label: 'Top' }, { key: 'front', label: 'Front' }, { key: 'side', label: 'Side' },
];

interface Hover extends GraphPick { x: number; y: number }

/** A small picture of a line end, as the graph draws it, for the legend. */
function LineEnd({ kind }: { kind: 'arrow' | 'fork' | 'both' }) {
  return (
    <svg className="kg-end" width="34" height="14" viewBox="0 0 34 14" aria-hidden="true">
      <line x1={kind === 'both' ? 7 : 2} y1="7" x2={kind === 'fork' ? 22 : 27} y2="7" stroke="currentColor" strokeWidth="1.4" />
      {kind === 'fork' && <path d="M20 7 L32 1 M20 7 L32 13" stroke="currentColor" strokeWidth="1.4" fill="none" />}
      {kind !== 'fork' && <path d="M26 3 L33 7 L26 11 Z" fill="currentColor" />}
      {kind === 'both' && <path d="M8 3 L1 7 L8 11 Z" fill="currentColor" />}
      {kind === 'both' && <><circle cx="13" cy="7" r="1.8" fill="currentColor" /><circle cx="21" cy="7" r="1.8" fill="currentColor" /></>}
    </svg>
  );
}

function Count({ name, value, how }: { name: string; value: number | string; how: () => Derivation }) {
  return <Derived name={name} how={how}>{typeof value === 'number' ? value.toLocaleString('en-US') : value}</Derived>;
}

export function GraphTab({
  graph, view, setView, pointIndex, setPointIndex, onCentre,
}: {
  graph: DataFabric;
  view: GraphView;
  setView: (patch: Partial<GraphView>) => void;
  pointIndex: number;
  setPointIndex: Dispatch<SetStateAction<number>>;
  /** Rebuilds a records graph around one record; absent on the entity types graph. */
  onCentre?: (id: string) => void;
}) {
  const { openDerived } = useAttributeInspect();
  const types = graph.level === 'types';
  const MODES = modesFor(types);
  const stage = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GraphEngine | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [stats, setStats] = useState({ entities: 0, links: 0 });
  const [camera, setCamera] = useState({ azimuth: 35, elevation: 28, distance: 680 });
  const [playing, setPlaying] = useState(false);
  const [rails, setRails] = useState({ left: true, right: true });
  const [searchOpen, setSearchOpen] = useState(false);

  const points = useMemo(() => timePoints(graph.asOfDate), [graph.asOfDate]);
  const last = points.length - 1;
  const at = points[Math.min(pointIndex, last)];
  const previous = previousPoint(points, Math.min(pointIndex, last));
  const slice = useMemo(() => sliceGraph(graph, at, previous, view.diff), [graph, at, previous, view.diff]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const domainOfNode = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node.domainCode])), [graph]);
  const scopeOptions = useMemo(() => (types ? entityScopeOptions(graph) : []), [graph, types]);
  const activeScope = types && scopeOptions.some((option) => option.value === view.scope) ? view.scope : ENTITY_SCOPE_ALL;
  const previousScope = useRef(activeScope);
  // A chosen entity type overrides the Show scope, as it does on Table schema, so its whole neighbourhood is visible.
  const scopedDomains = useMemo(
    () => (types && !view.isolate ? entityScopeCodes(graph, activeScope) : null),
    [graph, types, activeScope, view.isolate],
  );
  const shownSlice = useMemo(() => {
    if (!scopedDomains) return slice;
    const edges = slice.edges.filter((edge) =>
      scopedDomains.has(domainOfNode.get(edge.parentId) ?? '') && scopedDomains.has(domainOfNode.get(edge.childId) ?? ''));
    const ids = new Set(edges.flatMap((edge) => [edge.parentId, edge.childId]));
    return { ...slice, nodes: slice.nodes.filter((node) => ids.has(node.id)), edges };
  }, [slice, scopedDomains, domainOfNode]);
  const domainName = (code: string) => graph.domains.find((domain) => domain.code === code)?.name ?? code;
  const sourceName = (code: string) => graph.sources.find((source) => source.code === code)?.name ?? code;
  const linkName = (code: string) => graph.linkTypes.find((type) => type.code === code)?.name ?? code;
  const shapes = useMemo(() => linkShapes(graph.linkTypes), [graph.linkTypes]);
  /** How a line's ends read: split on the many side, arrows both ways when declared both ways. */
  const endsText = (edge: { code: string; parentId: string; childId: string }) => {
    const shape = linkShape(shapes, edge.code);
    const parent = types ? nodeById.get(edge.parentId)?.name ?? edge.parentId : domainName(nodeById.get(edge.parentId)?.domainCode ?? '');
    const child = types ? nodeById.get(edge.childId)?.name ?? edge.childId : domainName(nodeById.get(edge.childId)?.domainCode ?? '');
    return linkShapeSentence(shape, parent, child, shape.inverse ? linkName(shape.inverse) : undefined);
  };

  const options: EngineOptions = {
    mode: view.mode, at, previous, points, diff: view.diff, colorBy: view.colorBy, sizeBy: view.sizeBy,
    hiddenLinkTypes: view.hiddenLinkTypes, showLabels: view.showLabels, showGroupLabels: view.showGroupLabels, showPulses: view.showPulses, showGrid: view.showGrid,
    autoRotate: view.autoRotate, physics: view.physics, query: view.query, isolate: view.isolate, selected: view.selected, layerGap: view.layerGap,
    visibleDomains: scopedDomains,
  };
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const stop = Math.min(pointIndex, last);
  /**
   * Picking an entity type shows only it and what it relates to, until the choice is cleared:
   * clicking the empty canvas, Close, or Clear selection. Picking a relationship type leaves that as it is.
   */
  const choose = (pick: GraphPick | null) => {
    if (!types) setView({ selected: pick });
    else if (!pick) setView({ selected: null, isolate: null });
    else if (pick.kind === 'node') setView({ selected: pick, isolate: { id: pick.id, hops: 1, incident: true } });
    else setView({ selected: pick });
  };
  const clearChoice = () => setView({ selected: null, ...(types ? { isolate: null } : {}) });
  const handlers = useRef({ setView, openDerived, graph, at, linkName, sourceName, stop, choose });
  handlers.current = { setView, openDerived, graph, at, linkName, sourceName, stop, choose };

  // The scene is made once per visit and fed the graph and the options as they change.
  useEffect(() => {
    let cancelled = false;
    let engine: GraphEngine | null = null;
    import('./graph-engine').then(({ GraphEngine: Engine }) => {
      if (cancelled || !stage.current || !labels.current) return;
      try {
        engine = new Engine(stage.current, labels.current, optionsRef.current, {
          select: (pick) => handlers.current.choose(pick),
          context: (pick) => {
            const h = handlers.current;
            if (h.graph.level === 'types') h.openDerived(pick.kind === 'node' ? typeNodeDerivation(h.graph, pick.id) : typeEdgeDerivation(h.graph, pick.id, h.stop));
            else h.openDerived(pick.kind === 'node' ? nodeDerivation(h.graph, pick.id, h.sourceName) : edgeDerivation(h.graph, pick.id, h.linkName));
          },
          hover: (pick) => setHover(pick),
          stats: setStats,
          camera: setCamera,
        });
        engineRef.current = engine;
        setReady(true);
      } catch (error) {
        setFailed(error instanceof Error ? error.message : 'WebGL is not available.');
      }
    }).catch(() => setFailed('The 3D engine could not be loaded.'));
    return () => {
      cancelled = true;
      engine?.dispose();
      engineRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    if (ready) engineRef.current?.setGraph(graph);
  }, [ready, graph]);

  useEffect(() => {
    if (ready) engineRef.current?.setOptions(optionsRef.current);
  }, [
    ready, view.mode, at, previous, view.diff, view.colorBy, view.sizeBy, view.hiddenLinkTypes, view.showLabels, view.showGroupLabels, view.showPulses,
    view.showGrid, view.autoRotate, view.physics, view.query, view.isolate, view.selected, view.layerGap, scopedDomains,
  ]);

  // A new Show scope frames the types it draws, instead of leaving the camera where the old scope fitted.
  useEffect(() => {
    if (!ready || previousScope.current === activeScope) return;
    previousScope.current = activeScope;
    engineRef.current?.frameAll();
  }, [ready, activeScope]);

  useEffect(() => {
    if (!playing) return undefined;
    const timer = window.setInterval(() => {
      setPointIndex((index) => {
        if (index >= last) {
          setPlaying(false);
          return index;
        }
        return index + 1;
      });
    }, 1350);
    return () => window.clearInterval(timer);
  }, [playing, last, setPointIndex]);

  const play = () => {
    if (playing) { setPlaying(false); return; }
    if (pointIndex >= last) setPointIndex(0);
    setPlaying(true);
  };

  const liveLinks = (code: string) => graph.edges.filter((edge) => edge.code === code && linkLiveAt(edge, at));
  /** Links of a relationship type on the slider date: counted per stop for a type, listed for a record's. */
  const linkCount = (code: string) => (types ? graph.edges.find((edge) => edge.code === code)?.counts?.[stop] ?? 0 : liveLinks(code).length);
  const thing = types ? 'entity type' : 'record';
  const relName = types ? 'relationship type' : 'link';
  const selectedNode = view.selected?.kind === 'node' ? nodeById.get(view.selected.id) ?? null : null;
  const selectedEdge = view.selected?.kind === 'edge' ? graph.edges.find((edge) => edge.id === view.selected?.id) ?? null : null;
  const hubs = useMemo(() => [...shownSlice.nodes].sort((a, b) => b.linksNow - a.linksNow).slice(0, 6), [shownSlice]);
  const legend = useMemo(() => legendFor(graph, view.colorBy), [graph, view.colorBy]);
  const searchHits = useMemo(() => {
    const q = view.query.trim().toLowerCase();
    if (q.length < 2) return [];
    return graph.nodes
      .filter((node) => node.name.toLowerCase().includes(q) || node.code.toLowerCase().includes(q))
      .slice(0, 8);
  }, [view.query, graph.nodes]);

  const select = (id: string, fly = true) => {
    choose({ kind: 'node', id });
    if (fly) engineRef.current?.flyToNode(id);
  };

  // Clearing the search by hand puts the camera back on the whole graph, not left zoomed on the last match.
  const hadQuery = useRef(false);
  const skipFrameAll = useRef(false);
  useEffect(() => {
    const has = view.query.trim().length > 0;
    if (hadQuery.current && !has && !skipFrameAll.current) engineRef.current?.frameAll();
    skipFrameAll.current = false;
    hadQuery.current = has;
  }, [view.query]);

  const clearSearch = () => {
    setSearchOpen(false);
    setView({ query: '' });
  };
  const pickSearch = (id: string) => {
    setSearchOpen(false);
    select(id);
    // Choosing a result clears the search too, but the camera stays on the chosen entity type.
    skipFrameAll.current = true;
    setView({ query: '' });
  };

  const hoverText = hover ? (hover.kind === 'node' ? nodeById.get(hover.id) : null) : null;
  const hoverEdge = hover?.kind === 'edge' ? graph.edges.find((edge) => edge.id === hover.id) ?? null : null;

  return (
    <div className={`kg-graph${rails.left ? '' : ' no-left'}${rails.right ? '' : ' no-right'}`}>
      {rails.left && (
        <aside className="kg-rail kg-left" aria-label="Graph controls">
          <section>
            <h4>View</h4>
            <div className="kg-seg" role="group" aria-label="What the graph is laid out by">
              {MODES.map((mode) => (
                <button key={mode.key} type="button" className={view.mode === mode.key ? 'on' : ''} aria-pressed={view.mode === mode.key} title={mode.hint} onClick={() => setView({ mode: mode.key })}>
                  {mode.label}
                </button>
              ))}
            </div>
            <p className="kg-hint">{MODES.find((mode) => mode.key === view.mode)?.hint}.</p>
            <label className="kg-field">Colour by
              <select value={view.colorBy} onChange={(event) => setView({ colorBy: event.target.value as ColorBy })}>
                <option value="group">{types ? 'Entity type group' : 'Record group'}</option>
                {!types && <option value="type">Record type</option>}
                <option value="source">Main source</option>
              </select>
            </label>
            <label className="kg-field">Size by
              <select value={view.sizeBy} onChange={(event) => setView({ sizeBy: event.target.value as SizeBy })}>
                {types && <option value="records">Records held</option>}
                <option value="links">{types ? 'Relationship types on this date' : 'Links on this date'}</option>
                <option value="clientLinks">{types ? 'Links touching it' : 'Links across the client'}</option>
                <option value="values">{types ? 'Sampled values' : 'Values held'}</option>
              </select>
            </label>
            {view.mode === 'network' && (
              <button type="button" className="btn btn-sm" onClick={() => setView({ physics: !view.physics })} aria-pressed={view.physics}>
                {view.physics ? 'Layout running: pause' : 'Layout paused: resume'}
              </button>
            )}
            {view.mode === 'strata' && (
              <label className="kg-field">Space between sources: {view.layerGap}
                <input type="range" min={80} max={240} value={view.layerGap} onChange={(event) => setView({ layerGap: Number(event.target.value) })} />
              </label>
            )}
          </section>

          <section>
            <h4>{types ? 'Relationship types' : 'Relationships'}</h4>
            <div className="kg-types">
              {graph.linkTypes.map((type) => {
                const on = !view.hiddenLinkTypes.has(type.code);
                const live = liveLinks(type.code);
                const countNow = linkCount(type.code);
                return (
                  <div key={type.code} className="kg-type" title={type.name}>
                    <label className="kg-type-label">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const next = new Set(view.hiddenLinkTypes);
                          if (on) next.add(type.code); else next.delete(type.code);
                          setView({ hiddenLinkTypes: next });
                        }}
                      />
                      <span className="kg-swatch" style={{ background: relationshipColor(graph, type.code) }} />
                      <span className="kg-type-name">{type.name}</span>
                    </label>
                    <Count
                      name={`${type.name} links`}
                      value={countNow}
                      how={() => types
                        ? (() => {
                          const edge = graph.edges.find((item) => item.code === type.code);
                          return edge ? typeEdgeDerivation(graph, edge.id, stop) : { title: type.name, formula: 'This relationship type is not in the graph.' };
                        })()
                        : {
                          title: `${type.name}: links on ${longDate(at)}`,
                          value: String(live.length),
                          formula: 'Links of this type in the graph shown whose valid dates include the slider date, among those recorded by the Known date.',
                          rows: live.slice(0, 8).map((edge) => ({ label: nodeById.get(edge.parentId)?.name ?? edge.parentId, sub: `to ${nodeById.get(edge.childId)?.name ?? edge.childId}`, value: `from ${longDate(edge.validFrom)}` })),
                          more: Math.max(0, live.length - 8),
                        }}
                    />
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setView({ hiddenLinkTypes: view.hiddenLinkTypes.size ? new Set() : new Set(graph.linkTypes.map((type) => type.code)) })}
            >
              {view.hiddenLinkTypes.size ? `Show every ${types ? 'relationship type' : 'relationship'}` : `Hide every ${types ? 'relationship type' : 'relationship'}`}
            </button>
          </section>

          <section>
            <h4>Show</h4>
            {types && (
              <label className="kg-field">Show entity types
                <select
                  value={activeScope}
                  onChange={(event) => setView({ scope: event.target.value, isolate: null, selected: null })}
                >
                  {scopeOptions.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            )}
            {([
              ['showLabels', types ? 'Names on entity types' : 'Names on records'],
              ['showGroupLabels', 'Group labels'],
              ['showPulses', types ? 'Moving dots on relationships' : 'Moving dots on links'],
              ['showGrid', 'Floor grid'],
              ['autoRotate', 'Turn slowly'],
            ] as const).map(([key, label]) => (
              <label key={key} className="kg-check">
                <input type="checkbox" checked={view[key]} onChange={(event) => setView({ [key]: event.target.checked } as Partial<GraphView>)} />
                {label}
              </label>
            ))}
          </section>

          <section>
            <h4>Legend</h4>
            <ul className="kg-legend">
              {legend.map((entry) => (
                <li key={entry.key || entry.label}><span className="kg-swatch" style={{ background: entry.color }} />{entry.label}</li>
              ))}
            </ul>
            <ul className="kg-legend kg-ends" aria-label="Line ends">
              <li><LineEnd kind="arrow" />Arrow: the way it runs, into the one side</li>
              <li><LineEnd kind="fork" />Split end: the many side</li>
              <li><LineEnd kind="both" />Arrows at both ends, dots both ways: declared both ways</li>
            </ul>
            <p className="kg-hint">Shape follows the {types ? 'entity type group' : 'record group'}: {SHAPE_NAMES.slice(0, Math.min(SHAPE_NAMES.length, new Set(graph.domains.map((domain) => domain.groupName)).size)).join(', ').toLowerCase()}.</p>
            <p className="kg-hint">Each sphere is a parent {types ? 'entity type' : 'record type'} with the types listed under it in the same category, or the rest of that category, so a busy category splits into smaller groups.</p>
          </section>
        </aside>
      )}

      <div className="kg-centre">
        <div className="kg-toolbar">
          <button type="button" className="btn btn-sm" onClick={() => setRails((r) => ({ ...r, left: !r.left }))} aria-pressed={rails.left}>Controls</button>
          <div className="kg-search">
            <input
              type="search"
              placeholder={`Find ${types ? 'an entity type' : 'a record'} in the graph`}
              aria-label={`Find ${types ? 'an entity type' : 'a record'} in the graph`}
              value={view.query}
              onChange={(event) => { setSearchOpen(true); setView({ query: event.target.value }); }}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setSearchOpen(false)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setSearchOpen(false);
                else if (event.key === 'Enter' && searchHits[0]) pickSearch(searchHits[0].id);
              }}
            />
            {view.query && (
              <button type="button" className="kg-search-clear" aria-label="Clear the search" title="Clear the search" onClick={clearSearch}>&times;</button>
            )}
            {searchOpen && searchHits.length > 0 && (
              <div className="kg-search-results" role="listbox" aria-label={`Matching ${types ? 'entity types' : 'records'}`}>
                {searchHits.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    role="option"
                    aria-selected={view.selected?.kind === 'node' && view.selected.id === node.id}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => pickSearch(node.id)}
                  >
                    <span className="kg-swatch" style={{ background: nodeColor(graph, node, view.colorBy) }} />
                    <span className="kg-result-name">{node.name}</span>
                    <small>{types ? graph.domains.find((domain) => domain.code === node.domainCode)?.groupName : domainName(node.domainCode)}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="kg-stats">
            <Count name={`${types ? 'Entity types' : 'Records'} on this date`} value={stats.entities} how={() => countRecords(stats.entities, view, at, types)} /> {types ? 'entity types' : 'records'} ·{' '}
            <Count
              name={`${types ? 'Relationship types' : 'Links'} on this date`}
              value={stats.links}
              how={() => ({
                title: `${types ? 'Relationship types' : 'Links'} on this date`,
                value: String(stats.links),
                formula: types
                  ? 'Relationship types live on the slider date among those ticked: from the date their first link began to the date their last ends.'
                  : 'Links live on the slider date among the relationship types ticked, within the graph shown.',
                rows: graph.linkTypes.filter((type) => !view.hiddenLinkTypes.has(type.code)).map((type) => ({ label: type.name, sub: types ? 'links on this date' : undefined, value: String(linkCount(type.code)) })),
              })}
            /> {types ? 'relationship types' : 'links'}
          </span>
          {view.isolate && (
            <span className="kg-pill">
              {types && view.isolate.incident
                ? `${nodeById.get(view.isolate.id)?.name ?? 'Entity type'} and the ${Math.max(0, stats.entities - 1).toLocaleString('en-US')} entity types it relates to`
                : `${nodeById.get(view.isolate.id)?.name ?? (types ? 'Entity type' : 'Record')}: ${view.isolate.hops}-hop neighbourhood`}
              <button type="button" onClick={() => setView({ isolate: null, ...(types ? { selected: null } : {}) })}>{types ? 'Clear selection' : 'Show all'}</button>
            </span>
          )}
          <span className="kg-spacer" />
          <div className="kg-seg kg-presets" role="group" aria-label="Camera">
            {PRESETS.map((preset) => (
              <button key={preset.key} type="button" onClick={() => engineRef.current?.preset(preset.key)}>{preset.label}</button>
            ))}
            <button type="button" aria-label="Zoom in" onClick={() => engineRef.current?.dolly(0.8)}>+</button>
            <button type="button" aria-label="Zoom out" onClick={() => engineRef.current?.dolly(1.25)}>&minus;</button>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => setRails((r) => ({ ...r, right: !r.right }))} aria-pressed={rails.right}>Details</button>
        </div>

        <div className="kg-stage" ref={stage}>
          <div className="kg-labels" ref={labels} />
          {failed && (
            <div className="kg-fail" role="alert">
              <b>The 3D view could not start.</b>
              <span>{failed} The Table schema tab shows the same model without it.</span>
            </div>
          )}
          {!failed && !ready && <div className="kg-fail">Starting the 3D view…</div>}
          {ready && shownSlice.nodes.length === 0 && (
            <div className="kg-fail">
              {slice.nodes.length === 0
                ? `No ${relName === 'link' ? 'links are' : 'relationship types are'} live on ${longDate(at)}. Move the slider to a later date.`
                : `No ${types ? 'entity types' : 'records'} in this Show scope are live on ${longDate(at)}. Choose another Show entity types option or move the slider.`}
            </div>
          )}
          <div className="kg-hud" aria-hidden>
            Azimuth {camera.azimuth}° · Elevation {camera.elevation}° · Distance {camera.distance}
          </div>
          <div className="kg-tip-hint">Drag to orbit · right-drag to pan · scroll to zoom · drag {types ? 'an entity type' : 'a record'} to move it · right-click {types ? 'an entity type or relationship type' : 'a record or link'} for how it is worked out</div>
          {hover && (hoverText || hoverEdge) && (
            <div className="kg-tip" style={{ left: Math.min(hover.x + 14, (stage.current?.clientWidth ?? 600) - 280), top: Math.min(hover.y + 14, (stage.current?.clientHeight ?? 400) - 110) }}>
              {hoverText ? (
                <>
                  <b>{hoverText.name}</b>
                  {types ? (
                    <>
                      <span>{graph.domains.find((domain) => domain.code === hoverText.domainCode)?.groupName} · {(hoverText.records ?? 0).toLocaleString('en-US')} records</span>
                      <span>{hoverText.degree.toLocaleString('en-US')} links touch it · {hoverText.sources.length} {hoverText.sources.length === 1 ? 'source' : 'sources'} in the sample</span>
                    </>
                  ) : (
                    <>
                      <span>{domainName(hoverText.domainCode)} · {hoverText.code}</span>
                      <span>{hoverText.degree.toLocaleString('en-US')} links across the client · {hoverText.valueCount.toLocaleString('en-US')} values from {hoverText.sources.length} {hoverText.sources.length === 1 ? 'source' : 'sources'}</span>
                    </>
                  )}
                </>
              ) : hoverEdge ? (
                <>
                  <b>{linkName(hoverEdge.code)}</b>
                  <span>{nodeById.get(hoverEdge.parentId)?.name} {linkShape(shapes, hoverEdge.code).twoWay ? <>&harr;</> : <>&rarr;</>} {nodeById.get(hoverEdge.childId)?.name}</span>
                  <span>{types ? `${(hoverEdge.counts?.[stop] ?? 0).toLocaleString('en-US')} links on this date · first began ${longDate(hoverEdge.validFrom)}` : `Valid ${longDate(hoverEdge.validFrom)} to ${longDate(hoverEdge.validTo)}`}</span>
                </>
              ) : null}
            </div>
          )}
        </div>

        <div className="kg-time">
          <button type="button" className="btn btn-sm kg-play" onClick={play} aria-label={playing ? 'Pause' : 'Play through time'}>{playing ? 'Pause' : 'Play'}</button>
          <div className="kg-slider">
            <input
              type="range"
              min={0}
              max={last}
              step={1}
              value={Math.min(pointIndex, last)}
              aria-label="Date on the graph"
              onChange={(event) => { setPlaying(false); setPointIndex(Number(event.target.value)); }}
            />
            <div className="kg-ticks">
              {points.map((point, index) => (
                <button key={point} type="button" className={index === pointIndex ? 'on' : ''} title={longDate(point)} onClick={() => { setPlaying(false); setPointIndex(index); }}>
                  {pointLabel(point, index === last)}
                </button>
              ))}
            </div>
          </div>
          <div className="kg-seg" role="group" aria-label="What the date shows">
            <button type="button" className={!view.diff ? 'on' : ''} aria-pressed={!view.diff} onClick={() => setView({ diff: false })}>As of</button>
            <button type="button" className={view.diff ? 'on' : ''} aria-pressed={view.diff} title={`${types ? 'Relationship types' : 'Links'} that began (green) or ended (amber) since the stop before`} onClick={() => setView({ diff: true })}>What changed</button>
          </div>
          <div className="kg-when">
            <b>{longDate(at)}</b>
            <span>
              <Count name={`New ${types ? 'relationship types' : 'links'}`} value={shownSlice.edges.filter((edge) => edge.status === 'new').length} how={() => ({
                title: `${types ? 'Relationship types' : 'Links'} new since ${longDate(previous)}`,
                formula: `${types ? 'Relationship types whose first link' : 'Links that'} began after ${longDate(previous)}, the stop before, and are live on ${longDate(at)}${types && !view.isolate && activeScope !== ENTITY_SCOPE_ALL ? ', within the Show scope' : ''}.`,
                rows: shownSlice.edges.filter((edge) => edge.status === 'new').slice(0, 8).map((edge) => ({ label: linkName(edge.code), sub: `${nodeById.get(edge.parentId)?.name} to ${nodeById.get(edge.childId)?.name}`, value: longDate(edge.validFrom) })),
              })} /> new
              {view.diff && <> · <Count name={`Ended ${types ? 'relationship types' : 'links'}`} value={shownSlice.edges.filter((edge) => edge.status === 'ended').length} how={() => ({
                title: `${types ? 'Relationship types' : 'Links'} ended since ${longDate(previous)}`,
                formula: `${types ? 'Relationship types' : 'Links'} live on ${longDate(previous)} whose valid dates ended before ${longDate(at)}${types && !view.isolate && activeScope !== ENTITY_SCOPE_ALL ? ', within the Show scope' : ''}.`,
                rows: shownSlice.edges.filter((edge) => edge.status === 'ended').slice(0, 8).map((edge) => ({ label: linkName(edge.code), sub: `${nodeById.get(edge.parentId)?.name} to ${nodeById.get(edge.childId)?.name}`, value: `to ${longDate(edge.validTo)}` })),
              })} /> ended</>}
            </span>
          </div>
        </div>
      </div>

      {rails.right && (
        <aside className="kg-rail kg-right" aria-label="Details">
          {types && selectedNode ? (
            <TypeNodeDetail
              graph={graph}
              node={selectedNode}
              index={stop}
              previous={previous}
              edges={shownSlice.edges.filter((edge) => edge.status !== 'ended')}
              onClose={clearChoice}
              onJump={(id) => select(id)}
              onPickEdge={(id) => setView({ selected: { kind: 'edge', id } })}
              onFly={() => engineRef.current?.flyToNode(selectedNode.id)}
            />
          ) : types && selectedEdge ? (
            <TypeEdgeDetail graph={graph} edge={selectedEdge} index={stop} points={points} onClose={() => setView({ selected: null })} onJump={(id) => select(id)} />
          ) : selectedNode ? (
            <NodeDetail
              graph={graph}
              node={selectedNode}
              at={at}
              previous={previous}
              slice={slice.edges.filter((edge) => edge.status !== 'ended')}
              nodeById={nodeById}
              isolate={view.isolate}
              onClose={clearChoice}
              onJump={(id) => select(id)}
              onFly={() => engineRef.current?.flyToNode(selectedNode.id)}
              onIsolate={graph.focusId ? undefined : (hops) => setView({ isolate: { id: selectedNode.id, hops } })}
              onShowAll={() => setView({ isolate: null })}
              onCentre={onCentre ? () => onCentre(selectedNode.id) : undefined}
              linkName={linkName}
              sourceName={sourceName}
              domainName={domainName}
            />
          ) : selectedEdge ? (
            <section>
              <h4>{linkName(selectedEdge.code)}</h4>
              <button type="button" className="btn btn-sm kg-close" onClick={() => setView({ selected: null })}>Close</button>
              <dl className="kg-facts">
                <dt>From</dt><dd><button type="button" className="kg-link" onClick={() => select(selectedEdge.parentId)}>{nodeById.get(selectedEdge.parentId)?.name}</button></dd>
                <dt>To</dt><dd><button type="button" className="kg-link" onClick={() => select(selectedEdge.childId)}>{nodeById.get(selectedEdge.childId)?.name}</button></dd>
                <dt>Valid from</dt><dd>{longDate(selectedEdge.validFrom)}</dd>
                <dt>Valid to</dt><dd>{longDate(selectedEdge.validTo)}</dd>
                <dt>Recorded</dt><dd>{selectedEdge.knownFrom.slice(0, 10)}</dd>
                <dt>Ends</dt><dd>{endsText(selectedEdge)}</dd>
              </dl>
              <p className="kg-hint">Valid dates say when the link was true. The recorded date says when the system learned of it: set Known at the top to see the graph as it was understood then.</p>
            </section>
          ) : (
            <>
              <section>
                <h4>How to read the graph</h4>
                {types ? (
                  <ul className="kg-reading">
                    <li><b>Relationships.</b> Each shape is an entity type, not a single record, and each line a relationship type between two of them. Each sphere is a parent entity type with the types listed under it in the same category; the rest of a category stays together. Shape follows the category, size the records held. A line splits in two at its many end and has an arrow at the one end it runs into; a relationship declared both ways has arrows at both ends and dots going both ways.</li>
                    <li><b>Sources.</b> The Sources view stands each entity type on the plane of the source that supplied most of the values sampled for it, with a pillar to the other sources behind it.</li>
                    <li><b>Time.</b> The Time view puts each type at the height of the date its first link began. The slider shows the model on any stop; What changed marks relationship types that began or ended since the stop before.</li>
                  </ul>
                ) : (
                  <ul className="kg-reading">
                    <li><b>Relationships.</b> Each shape is a record and each line a link to another record, coloured by what the link means. Each sphere groups records whose entity types share a parent type in the same category; the rest of a category stays together. A line splits in two at its many end and has an arrow at the one end it runs into; a relationship declared both ways has arrows at both ends and dots going both ways.</li>
                    <li><b>Sources.</b> Each record&rsquo;s values come from one or more sources; the Sources view stands each record on the plane of its main source, with a pillar to the others.</li>
                    <li><b>Time.</b> Every link has valid dates. The slider shows the graph on any stop; What changed marks links that began or ended since the stop before.</li>
                  </ul>
                )}
              </section>
              <section>
                <h4>{types ? 'Busiest entity types on this date' : 'Busiest records on this date'}</h4>
                <ul className="kg-hubs">
                  {hubs.map((node) => (
                    <li key={node.id}>
                      <button type="button" onClick={() => select(node.id)}>
                        <span className="kg-swatch" style={{ background: nodeColor(graph, node, view.colorBy) }} />
                        <span className="kg-hub-name">{node.name}<small>{types ? graph.domains.find((domain) => domain.code === node.domainCode)?.groupName : domainName(node.domainCode)}</small></span>
                        <span className="kg-hub-n">{node.linksNow}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </aside>
      )}
    </div>
  );
}

function countRecords(count: number, view: GraphView, at: string, types: boolean): Derivation {
  return {
    title: `${types ? 'Entity types' : 'Records'} on this date`,
    value: String(count),
    formula: `${types ? 'Entity types' : 'Records'} with at least one ${types ? 'relationship type' : 'link'} live on ${longDate(at)}, within the graph shown${view.isolate ? ', narrowed to the isolated neighbourhood' : types && view.scope !== ENTITY_SCOPE_ALL ? ', within the Show scope' : ''}.`,
  };
}

function nodeDerivation(graph: DataFabric, id: string, sourceName: (code: string) => string): DerivedInspectTarget {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node) return { title: 'Record', formula: 'This record is not in the graph shown.' };
  return {
    title: `${node.name}: values by source`,
    value: `${node.valueCount.toLocaleString('en-US')} values`,
    formula: `Each attribute of the record has one winning value on ${graph.asOfDate}, taken from one source: where sources disagree the best-ranked wins. This counts the winning values each source supplied, among those recorded by the Known date.`,
    rows: node.sources.length
      ? node.sources.map((use) => ({ label: sourceName(use.sourceCode), sub: `rank ${graph.sources.find((source) => source.code === use.sourceCode)?.rank ?? 'none'}`, value: use.values.toLocaleString('en-US') }))
      : [{ label: 'No source has supplied a value', value: '0' }],
  };
}

function edgeDerivation(graph: DataFabric, id: string, linkName: (code: string) => string): DerivedInspectTarget {
  const edge = graph.edges.find((item) => item.id === id);
  if (!edge) return { title: 'Link', formula: 'This link is not in the graph shown.' };
  const name = (record: string) => graph.nodes.find((node) => node.id === record)?.name ?? record;
  return {
    title: linkName(edge.code),
    formula: 'A link is one relationship row between two records. It counts on a date when its valid dates include that date, and is read only if it had been recorded by the Known date.',
    rows: [
      { label: 'From', value: name(edge.parentId) },
      { label: 'To', value: name(edge.childId) },
      { label: 'Valid from', value: longDate(edge.validFrom) },
      { label: 'Valid to', value: longDate(edge.validTo) },
      { label: 'Recorded', value: edge.knownFrom.slice(0, 10) },
    ],
  };
}

function NodeDetail({
  graph, node, at, previous, slice, nodeById, isolate, onClose, onJump, onFly, onIsolate, onShowAll, onCentre, linkName, sourceName, domainName,
}: {
  graph: DataFabric;
  node: KgNode;
  at: string;
  previous: string;
  slice: Array<{ id: string; parentId: string; childId: string; code: string; validFrom: string; validTo: string; status: string }>;
  nodeById: Map<string, KgNode>;
  isolate: GraphView['isolate'];
  onClose: () => void;
  onJump: (id: string) => void;
  onFly: () => void;
  /** Absent around one record, which already shows only its own links. */
  onIsolate?: (hops: 1 | 2) => void;
  onShowAll: () => void;
  onCentre?: () => void;
  linkName: (code: string) => string;
  sourceName: (code: string) => string;
  domainName: (code: string) => string;
}) {
  const mine = slice.filter((edge) => edge.parentId === node.id || edge.childId === node.id);
  const grouped = new Map<string, typeof mine>();
  for (const edge of mine) grouped.set(edge.code, [...(grouped.get(edge.code) ?? []), edge]);
  const newLinks = mine.filter((edge) => edge.status === 'new').length;
  const total = Math.max(1, node.valueCount);
  const domain = graph.domains.find((item) => item.code === node.domainCode);
  const here = isolate?.id === node.id;
  return (
    <>
      <section className="kg-node-head">
        <h4>{node.name}</h4>
        <button type="button" className="btn btn-sm kg-close" onClick={onClose}>Close</button>
        <p className="kg-sub">
          <span className="kg-swatch" style={{ background: domain?.color ?? '#6b7280' }} />
          {domainName(node.domainCode)} · {node.code}
        </p>
        <div className="kg-actions">
          <button type="button" className="btn btn-sm" onClick={onFly}>Fly to</button>
          {onIsolate && <button type="button" className={`btn btn-sm${here && isolate?.hops === 1 ? ' on' : ''}`} onClick={() => onIsolate(1)}>1 hop</button>}
          {onIsolate && <button type="button" className={`btn btn-sm${here && isolate?.hops === 2 ? ' on' : ''}`} onClick={() => onIsolate(2)}>2 hops</button>}
          {onIsolate && isolate && <button type="button" className="btn btn-sm" onClick={onShowAll}>Show all</button>}
          {onCentre && <button type="button" className="btn btn-sm" onClick={onCentre} title="Read the graph again, built around this record">Centre graph here</button>}
          <Link className="btn btn-sm" href={entityHref(node.domainCode, node.id)}>Open record</Link>
        </div>
      </section>

      <section>
        <h4>Sources behind its values</h4>
        {node.sources.length === 0 ? (
          <p className="kg-hint">No source has supplied a value for this record at the As Of date.</p>
        ) : (
          <>
            <p className="kg-lead">
              <Derived name="Values held" how={() => ({
                title: `${node.name}: values by source`,
                value: node.valueCount.toLocaleString('en-US'),
                formula: `Each attribute of the record has one winning value on ${graph.asOfDate}, taken from one source: where sources disagree the best-ranked wins.`,
                rows: node.sources.map((use) => ({ label: sourceName(use.sourceCode), value: use.values.toLocaleString('en-US') })),
              })}>{node.valueCount.toLocaleString('en-US')} values</Derived>
              {' '}from {node.sources.length} {node.sources.length === 1 ? 'source' : 'sources'}
            </p>
            <ul className="kg-bars">
              {node.sources.map((use) => (
                <li key={use.sourceCode}>
                  <span className="kg-bar-label">{sourceName(use.sourceCode)}</span>
                  <span className="kg-bar"><i style={{ width: `${Math.max(4, (use.values / total) * 100)}%`, background: nodeColor(graph, { sources: [use] } as KgNode, 'source') }} /></span>
                  <Derived name={`${sourceName(use.sourceCode)} values`} how={() => ({
                    title: `${sourceName(use.sourceCode)}: values for ${node.name}`,
                    value: String(use.values),
                    formula: `Winning values this source supplied for the record, as a share of the ${node.valueCount} it holds: ${Math.round((use.values / total) * 100)}%.`,
                  })}>{use.values}</Derived>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section>
        <h4>Links on {longDate(at)}</h4>
        <p className="kg-lead">
          <Derived name="Links on this date" how={() => ({
            title: `${node.name}: links on ${longDate(at)}`,
            value: String(mine.length),
            formula: `Links of this record live on the slider date within the graph shown. Across the client it has ${node.degree.toLocaleString('en-US')} links in all.`,
            rows: [...grouped].map(([code, edges]) => ({ label: linkName(code), value: String(edges.length) })),
          })}>{mine.length}</Derived> shown of{' '}
          <Derived name="Links across the client" how={() => ({
            title: `${node.name}: links across the client`,
            value: node.degree.toLocaleString('en-US'),
            formula: 'Every link of this record read for the client at the dates chosen, not only those in the graph shown.',
          })}>{node.degree.toLocaleString('en-US')}</Derived> across the client
        </p>
        {[...grouped].map(([code, edges]) => (
          <div key={code} className="kg-group">
            <div className="kg-group-head"><span className="kg-swatch" style={{ background: relationshipColor(graph, code) }} />{linkName(code)}<span>{edges.length}</span></div>
            {edges.map((edge) => {
              const otherId = edge.parentId === node.id ? edge.childId : edge.parentId;
              const other = nodeById.get(otherId);
              return (
                <button key={edge.id} type="button" className="kg-neighbour" onClick={() => onJump(otherId)}>
                  <span className="kg-arrow">{edge.parentId === node.id ? '→' : '←'}</span>
                  <span>{other?.name ?? otherId}<small>{other ? domainName(other.domainCode) : ''}{edge.status === 'new' ? ' · new' : ''}</small></span>
                </button>
              );
            })}
          </div>
        ))}
      </section>

      <section>
        <h4>Time</h4>
        <dl className="kg-facts">
          <dt>First link began</dt>
          <dd><Derived name="First link began" how={() => ({ title: `${node.name}: first link`, value: longDate(node.since), formula: 'The earliest valid-from date among the record\'s links read for the client. The Time view stands the record at this height.' })}>{longDate(node.since)}</Derived></dd>
          <dt>New since {pointLabel(previous, false)}</dt>
          <dd><Derived name="New links" how={() => ({ title: `${node.name}: links new since ${longDate(previous)}`, value: String(newLinks), formula: `Links of this record that began after ${longDate(previous)} and are live on ${longDate(at)}.` })}>{newLinks}</Derived></dd>
        </dl>
      </section>
    </>
  );
}
