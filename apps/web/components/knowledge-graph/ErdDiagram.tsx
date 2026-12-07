'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import type { SchemaModel } from '@tapestrai/graphql/src/lib/knowledge-graph-model';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import { HEADER_HEIGHT, ROW_HEIGHT, erdLayout, markerPath, type ErdBox, type ErdLine } from '@/lib/erd-layout';

export type ErdSelection = { kind: 'table' | 'line'; id: string } | null;

const LINE = '#64748b';
const ACTIVE = '#0e7490';
const MAX_TEXT = 30;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2.5;
/** Fitting never shrinks the drawing below this, so type stays readable; pan to see the rest. */
const MIN_FIT = 0.5;

function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

function n(value: number): string {
  return value.toLocaleString('en-US');
}

interface View { k: number; x: number; y: number }

/**
 * The entity relationship diagram of the table schema: a box for each record type with its key,
 * foreign keys and busiest attributes, and a line for each relationship type with a bar at the
 * "one" end and a crow's foot at the "many" end.
 *
 * It is a surface to move around in, not a fixed picture: drag to pan, scroll or use + and - to
 * zoom about the pointer, Fit to see it all. It lays out as a flow, parent on the left and child on
 * the right, so lines run one way and between boxes (lib/erd-layout.ts). Redrawn from the model it
 * is given, so a filter to some entity types redraws as only those, fitted to the view. The SVG is
 * the size of the view in pixels; only the drawing inside it is scaled, by the person's own zoom.
 */
export function ErdDiagram({
  model, selection, onSelect,
}: {
  model: SchemaModel;
  selection: ErdSelection;
  onSelect: (selection: ErdSelection) => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ k: 1, x: 0, y: 0 });
  const [easing, setEasing] = useState(false);
  const [hover, setHover] = useState<ErdSelection>(null);
  const [showLinks, setShowLinks] = useState(true);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const moved = useRef(false);
  const { openDerived } = useAttributeInspect();

  useLayoutEffect(() => {
    const node = holder.current;
    if (!node) return undefined;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      setSize({ w: Math.floor(rect.width), h: Math.floor(rect.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const layout = useMemo(() => erdLayout(model), [model]);

  const fitted = useCallback((): View => {
    if (!size.w || !size.h) return { k: 1, x: 0, y: 0 };
    const k = Math.max(MIN_FIT, Math.min(1, size.w / layout.width, size.h / layout.height));
    // Centred when it fits; from the top left when it is larger than the view at the smallest fit.
    const x = layout.width * k <= size.w ? (size.w - layout.width * k) / 2 : 0;
    const y = layout.height * k <= size.h ? (size.h - layout.height * k) / 2 : 0;
    return { k, x, y };
  }, [layout, size.w, size.h]);

  // A new diagram (a filter, a new date) is fitted to the view, without easing.
  useEffect(() => {
    setEasing(false);
    setView(fitted());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refit when the drawing changes, not on every resize
  }, [layout, size.w > 0]);

  const zoomAbout = useCallback((factor: number, cx: number, cy: number, ease: boolean) => {
    setEasing(ease);
    setView((current) => {
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.k * factor));
      const real = k / current.k;
      return { k, x: cx - (cx - current.x) * real, y: cy - (cy - current.y) * real };
    });
  }, []);

  // Wheel zoom needs a listener that may stop the page scrolling.
  useEffect(() => {
    const node = holder.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      zoomAbout(Math.exp(-event.deltaY * 0.0016), event.clientX - rect.left, event.clientY - rect.top, false);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [zoomAbout]);

  const startDrag = (event: PointerEvent) => {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
    moved.current = false;
  };
  const moveDrag = (event: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    // Only a drag takes the pointer, so a plain click still reaches the box or line under it.
    if (!d.moved) (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    d.moved = true;
    moved.current = true;
    setEasing(false);
    setView((current) => ({ ...current, x: d.vx + dx, y: d.vy + dy }));
  };
  const endDrag = (event: PointerEvent) => {
    drag.current = null;
    const node = event.currentTarget as HTMLElement;
    if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
  };
  /** A click that ended a drag is not a choice. */
  const pick = (run: () => void) => () => {
    if (moved.current) { moved.current = false; return; }
    run();
  };

  const centre = () => ({ x: size.w / 2, y: size.h / 2 });
  const refit = () => { setEasing(true); setView(fitted()); };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === '+' || event.key === '=') zoomAbout(1.25, centre().x, centre().y, true);
    else if (event.key === '-' || event.key === '_') zoomAbout(0.8, centre().x, centre().y, true);
    else if (event.key === '0') refit();
  };

  const focus = hover ?? selection;
  const touches = (line: ErdLine) => {
    if (!focus) return true;
    return focus.kind === 'table' ? line.from === focus.id || line.to === focus.id : line.code === focus.id;
  };
  const near = new Set<string>();
  if (focus) {
    for (const line of layout.lines) {
      if (!touches(line)) continue;
      near.add(line.from);
      near.add(line.to);
    }
    if (focus.kind === 'table') near.add(focus.id);
  }

  const explainTable = (event: MouseEvent, box: ErdBox) => {
    event.preventDefault();
    event.stopPropagation();
    const mine = model.links.filter((link) => link.parentTable === box.name || link.childTable === box.name);
    openDerived({
      title: `${box.title}: table`,
      value: `${n(box.rows.length + box.more)} columns`,
      formula: `The table a two-dimensional design would use for ${box.title} records: one row for each record and one column for each attribute, plus a column for each relationship stored as a foreign key.${box.hasHistory ? ' Its attributes that change over time move to a history table.' : ''}`,
      rows: [
        { label: 'Records', sub: 'across the client', value: box.records == null ? 'not read' : n(box.records) },
        ...mine.slice(0, 10).map((link) => ({ label: link.name, sub: link.sentence, value: link.shape })),
      ],
      more: Math.max(0, mine.length - 10),
    });
  };

  const explainLine = (event: MouseEvent, line: ErdLine) => {
    event.preventDefault();
    event.stopPropagation();
    openDerived({
      title: `${line.name}: relationship`,
      value: line.link.cardinality.replace(/_/g, ' ').toLowerCase(),
      formula: `${line.link.sentence} A table design stores it as ${line.bridge ? 'a table of its own, one row for each link, because it can be many on both sides or names no record types' : 'a foreign key column on the many side'}.`,
      rows: [
        { label: 'From', value: line.link.parentName },
        { label: 'To', value: line.link.childName },
        { label: 'Stored as', sub: line.link.where, value: line.link.shape },
        { label: 'Links', sub: 'live at the As Of date', value: n(line.link.links) },
      ],
    });
  };

  const key = (event: KeyboardEvent, run: () => void) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      run();
    }
  };

  return (
    <div className="kg-erd-viewport">
      <div
        ref={holder}
        className="kg-erd-holder"
        tabIndex={0}
        role="application"
        aria-label="Entity relationship diagram. Drag to move it, scroll or press plus and minus to zoom, zero to fit."
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={onKey}
      >
        {size.w > 0 && (
          <svg width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} role="img" aria-label="Entity relationship diagram of the client's record types" style={{ display: 'block' }}>
            <g
              style={{
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
                transformOrigin: '0 0',
                transition: easing ? 'transform 0.28s ease' : 'none',
              }}
            >
              {/* A click on the empty diagram clears the choice. */}
              <rect x={-4000} y={-4000} width={layout.width + 8000} height={layout.height + 8000} fill="transparent" onClick={pick(() => onSelect(null))} />
              {showLinks && (
              <g className="kg-erd-lines">
                {layout.lines.map((line) => {
                  const live = touches(line);
                  const chosen = focus?.kind === 'line' ? focus.id === line.code : Boolean(focus) && live;
                  const colour = chosen ? ACTIVE : LINE;
                  return (
                    <g
                      key={line.code}
                      data-derived={line.name}
                      opacity={live ? 1 : 0.14}
                      onMouseEnter={() => setHover({ kind: 'line', id: line.code })}
                      onMouseLeave={() => setHover(null)}
                      onClick={pick(() => onSelect({ kind: 'line', id: line.code }))}
                      onContextMenu={(event) => explainLine(event, line)}
                      style={{ cursor: 'pointer' }}
                    >
                      <title>{`${line.name}: ${line.link.sentence} Right-click for how it is stored.`}</title>
                      <path d={line.path} fill="none" stroke="transparent" strokeWidth={12} />
                      <path d={line.path} fill="none" stroke={colour} strokeWidth={chosen ? 2.2 : 1.4} strokeDasharray={line.bridge ? '6 4' : undefined} />
                      <path d={markerPath(line.parentMarker, line.start)} fill="none" stroke={colour} strokeWidth={chosen ? 2.2 : 1.6} />
                      <path d={markerPath(line.childMarker, line.end)} fill="none" stroke={colour} strokeWidth={chosen ? 2.2 : 1.6} />
                      {line.bridge && (
                        <g>
                          <rect x={line.mid.x - 28} y={line.mid.y - 10} width={56} height={20} rx={10} fill="#fff" stroke={colour} />
                          <text x={line.mid.x} y={line.mid.y + 4} textAnchor="middle" fontSize={12} fill="#334155">bridge</text>
                        </g>
                      )}
                      {chosen && focus && (
                        <text
                          x={line.mid.x}
                          y={line.mid.y - (line.bridge ? 16 : 6)}
                          textAnchor="middle"
                          fontSize={12}
                          fontWeight={600}
                          fill="#0f172a"
                          stroke="#fff"
                          strokeWidth={4}
                          paintOrder="stroke"
                        >
                          {clip(line.name, 36)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
              )}
              <g className="kg-erd-boxes">
                {layout.boxes.map((box) => {
                  const dim = Boolean(focus) && !near.has(box.name);
                  const chosen = selection?.kind === 'table' && selection.id === box.name;
                  return (
                    <g
                      key={box.name}
                      data-derived={box.title}
                      role="button"
                      tabIndex={0}
                      aria-label={`${box.title} table, ${box.rows.length + box.more} columns`}
                      opacity={dim ? 0.3 : 1}
                      onMouseEnter={() => setHover({ kind: 'table', id: box.name })}
                      onMouseLeave={() => setHover(null)}
                      onClick={pick(() => onSelect(chosen ? null : { kind: 'table', id: box.name }))}
                      onKeyDown={(event) => key(event, () => onSelect(chosen ? null : { kind: 'table', id: box.name }))}
                      onContextMenu={(event) => explainTable(event, box)}
                      style={{ cursor: 'pointer' }}
                    >
                      <title>{`${box.title} (${box.groupName}). Click to show only it and what it relates to; right-click for how it is built.`}</title>
                      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={8} fill="#fff" stroke={chosen ? ACTIVE : '#cbd5e1'} strokeWidth={chosen ? 2.4 : 1} />
                      <path d={`M${box.x} ${box.y + HEADER_HEIGHT}V${box.y + 8}a8 8 0 0 1 8 -8H${box.x + box.w - 8}a8 8 0 0 1 8 8V${box.y + HEADER_HEIGHT}Z`} fill={box.color} fillOpacity={0.14} />
                      <rect x={box.x} y={box.y} width={box.w} height={4} rx={2} fill={box.color} />
                      <text x={box.x + 10} y={box.y + 20} fontSize={14} fontWeight={700} fill="#0f172a">{clip(box.title, 24)}</text>
                      {box.hasHistory && <text x={box.x + box.w - 10} y={box.y + 20} textAnchor="end" fontSize={12} fill="#b45309">history</text>}
                      <text x={box.x + 10} y={box.y + 35} fontSize={12} fill="#475569" fontFamily="var(--font-ibm-plex-mono), monospace">{clip(box.name, 18)}</text>
                      <text x={box.x + box.w - 10} y={box.y + 35} textAnchor="end" fontSize={12} fill="#475569">{box.records == null ? '' : `${n(box.records)} records`}</text>
                      {box.rows.map((row, index) => {
                        const y = box.y + HEADER_HEIGHT + index * ROW_HEIGHT;
                        return (
                          <g key={row.name}>
                            <line x1={box.x} x2={box.x + box.w} y1={y} y2={y} stroke="#e2e8f0" />
                            {row.key && (
                              <g>
                                <rect x={box.x + 8} y={y + 3} width={24} height={14} rx={3} fill={row.key === 'PK' ? '#fef3c7' : '#dbeafe'} />
                                <text x={box.x + 20} y={y + 14} textAnchor="middle" fontSize={12} fontWeight={700} fill={row.key === 'PK' ? '#92400e' : '#1e40af'}>{row.key}</text>
                              </g>
                            )}
                            <text x={box.x + 38} y={y + 14} fontSize={12} fill="#1e293b" fontFamily="var(--font-ibm-plex-mono), monospace">
                              <title>{`${row.name} ${row.type}`}</title>
                              {clip(row.name, 28)}
                            </text>
                          </g>
                        );
                      })}
                      {box.more > 0 && (
                        <text x={box.x + 10} y={box.y + HEADER_HEIGHT + box.rows.length * ROW_HEIGHT + 15} fontSize={12} fill="#64748b">and {n(box.more)} more columns</text>
                      )}
                    </g>
                  );
                })}
              </g>
            </g>
          </svg>
        )}
      </div>
      <div className="kg-erd-tools" role="group" aria-label="Diagram controls">
        <button type="button" className="btn btn-sm" aria-label="Zoom in" onClick={() => zoomAbout(1.25, centre().x, centre().y, true)}>+</button>
        <button type="button" className="btn btn-sm" aria-label="Zoom out" onClick={() => zoomAbout(0.8, centre().x, centre().y, true)}>&minus;</button>
        <button type="button" className="btn btn-sm" onClick={refit} title="Fit the whole diagram in the view">Fit</button>
        <button type="button" className="btn btn-sm" aria-pressed={showLinks} onClick={() => setShowLinks((shown) => !shown)} title={showLinks ? 'Hide the relationship lines' : 'Show the relationship lines'}>
          {showLinks ? 'Hide lines' : 'Show lines'}
        </button>
        <span className="kg-erd-zoom" aria-live="polite">{Math.round(view.k * 100)}%</span>
      </div>
      <div className="kg-erd-hint">Drag to move · scroll to zoom · click a box to show only what it relates to</div>
    </div>
  );
}
