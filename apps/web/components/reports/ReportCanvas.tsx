'use client';

/**
 * A laid-out report drawn as SVG: every line of text at the baseline the server's
 * layout gave it, so the page on screen is the page the PDF prints. One SVG unit is
 * one point. Right-click a figure (or a chart's bar) for its sources (a value read
 * from a record) or how it is worked out (a figure from others), in the app's own
 * sources panel. A designer selects a figure with a click to edit its formula.
 *
 * In the Design tab the canvas also selects whole blocks (every box carries the
 * pointer of its band) and takes drops: a block or a field dragged onto the page
 * lands before or after the block under the pointer, or into it.
 */
import { useMemo, useState } from 'react';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import type { Binding } from '@/lib/report-builder';
import { fontFamily } from '@tapestrai/graphql/src/lib/report-engine/fonts';

interface TextBoxLike {
  kind: 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  style: { font: 'regular' | 'bold' | 'italic'; size: number; color: string; family?: string };
  lines: Array<{ text: string; x: number; baseline: number }>;
  bind?: string;
  origin?: string;
  block?: string;
  axis?: boolean;
  explain?: { title: string; text: string };
}
interface RectLike {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
  bind?: string;
  block?: string;
}
interface PathLike {
  kind: 'path';
  points: Array<[number, number]>;
  stroke: string;
  width: number;
  dash?: number;
  block?: string;
}
export interface FrameLike {
  at: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface LaidReportLike {
  pages: Array<{ width: number; height: number; boxes: Array<TextBoxLike | RectLike | PathLike>; slide?: string; frames?: FrameLike[] }>;
}

/**
 * Where a drop lands. On a document page: before or after a block, or into it. On a
 * slide: into the frame under the pointer (a field), or onto the slide at a point (a
 * block, which gets a new frame there).
 */
export interface CanvasDrop {
  pointer: string;
  where: 'before' | 'after' | 'into' | 'slide';
  point?: { x: number; y: number };
}

type Rect = { x: number; y: number; w: number; h: number };
type DragMode = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: DragMode[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** A frame's box after dragging its body or a handle by (dx, dy) points. */
function dragged(r: Rect, mode: DragMode, dx: number, dy: number): Rect {
  if (mode === 'move') return { ...r, x: r.x + dx, y: r.y + dy };
  let { x, y, w, h } = r;
  if (mode.includes('e')) w = Math.max(24, w + dx);
  if (mode.includes('s')) h = Math.max(16, h + dy);
  if (mode.includes('w')) {
    const nw = Math.max(24, w - dx);
    x += w - nw;
    w = nw;
  }
  if (mode.includes('n')) {
    const nh = Math.max(16, h - dy);
    y += h - nh;
    h = nh;
  }
  return { x, y, w, h };
}
const handleAt = (r: Rect, m: DragMode): [number, number] => [m.includes('w') ? r.x : m.includes('e') ? r.x + r.w : r.x + r.w / 2, m.includes('n') ? r.y : m.includes('s') ? r.y + r.h : r.y + r.h / 2];

const MAX_ROWS = 40;

/** Each block's extent on a page, from the boxes it drew (header and footer left out). */
function extents(page: LaidReportLike['pages'][number]) {
  const out = new Map<string, { y0: number; y1: number }>();
  for (const b of page.boxes) {
    if (!b.block || b.block === '/header' || b.block === '/footer') continue;
    const [y0, y1] = b.kind === 'path' ? [Math.min(...b.points.map((p) => p[1])), Math.max(...b.points.map((p) => p[1]))] : [b.y, b.y + b.h];
    const e = out.get(b.block);
    if (e) {
      e.y0 = Math.min(e.y0, y0);
      e.y1 = Math.max(e.y1, y1);
    } else out.set(b.block, { y0, y1 });
  }
  return [...out.entries()].map(([pointer, e]) => ({ pointer, ...e })).sort((a, b) => a.y0 - b.y0);
}

export function ReportCanvas({
  report,
  bindings,
  zoom,
  dates,
  selectedOrigin,
  marked,
  onSelect,
  selectedBlock,
  onSelectBlock,
  onDrop,
  canDrop,
  onFrameChange,
}: {
  report: LaidReportLike;
  bindings: Record<string, Binding>;
  zoom: number;
  dates: { asOfDate: string; knowledgeDate: string };
  selectedOrigin?: string | null;
  /** Binding keys to mark on the page: the inputs of the figure in the formula bar. */
  marked?: ReadonlySet<string>;
  onSelect?: (box: { bind?: string; origin?: string }) => void;
  /** Design tab: the selected band, outlined on the page. */
  selectedBlock?: string | null;
  onSelectBlock?: (pointer: string) => void;
  /** Design tab: something dragged onto the page. */
  onDrop?: (drop: CanvasDrop, e: React.DragEvent) => void;
  /** Whether what is being dragged can land on the page, and whether it goes into blocks (a field) or between them (a block). */
  canDrop?: () => 'between' | 'into' | null;
  /** Design tab, decks: a frame moved or resized on the slide, in points. */
  onFrameChange?: (pointer: string, rect: Rect) => void;
}) {
  const { open, openDerived } = useAttributeInspect();
  const [hover, setHover] = useState<{ page: number; drop: CanvasDrop; y: number } | null>(null);
  const [drag, setDrag] = useState<{ page: number; at: string; mode: DragMode; start: { x: number; y: number }; orig: Rect; cur: Rect } | null>(null);

  const sourceOf = (b: Binding) =>
    b.kind === 'attr' && b.entityId && !b.attribute.startsWith('entity_')
      ? { entityId: b.entityId, entityName: b.entityName, attributeCode: b.attribute, attributeName: b.attributeName, value: b.display, asOfDate: dates.asOfDate, knowledgeDate: dates.knowledgeDate }
      : undefined;

  const inspect = (key: string) => {
    const b = bindings[key];
    if (!b) return;
    if (b.kind === 'attr') {
      const target = sourceOf(b);
      if (target) open(target);
      else
        openDerived({
          title: b.attributeName,
          value: b.display,
          formula: b.attribute.startsWith('entity_')
            ? `The record's ${b.attribute === 'entity_name' ? 'name' : 'code'}, kept on the record itself rather than as a sourced value.`
            : 'No value is on file at the dates the report read, so it prints as n/a.',
          rows: b.entityName ? [{ label: b.entityName, value: b.display }] : [],
        });
      return;
    }
    const inputs = b.inputs.map((k) => bindings[k]).filter(Boolean);
    openDerived({
      title: b.label,
      value: b.display,
      formula: b.rows ? `${b.formula} — over ${b.rows} record${b.rows === 1 ? '' : 's'}.` : b.formula,
      rows: inputs.slice(0, MAX_ROWS).map((x) => ({
        label: x.kind === 'attr' ? x.entityName || x.attributeName : x.label,
        sub: x.kind === 'attr' ? x.attributeName : x.formula,
        value: x.display,
        source: sourceOf(x),
      })),
      more: inputs.length > MAX_ROWS ? inputs.length - MAX_ROWS : undefined,
    });
  };

  const pages = useMemo(() => report.pages, [report]);
  const pageExtents = useMemo(() => (onDrop || onSelectBlock ? pages.map(extents) : []), [pages, onDrop, onSelectBlock]);

  /** The drop under the pointer: into the block it is over (fields), or before or after the nearest block; on a slide, at the point. */
  const dropAt = (pi: number, y: number, x = 0): { drop: CanvasDrop; y: number } | null => {
    const mode = canDrop?.();
    const blocks = pageExtents[pi] ?? [];
    if (!mode) return null;
    const page = pages[pi];
    if (page.slide) {
      const point = { x, y };
      const over = [...(page.frames ?? [])].reverse().find((f) => x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h);
      if (over && mode === 'into') return { drop: { pointer: over.at, where: 'into', point }, y: over.y };
      return { drop: { pointer: page.slide, where: 'slide', point }, y };
    }
    if (!blocks.length) return pi === 0 ? { drop: { pointer: '/body/0', where: 'before' }, y } : null;
    const over = blocks.find((b) => y >= b.y0 - 3 && y <= b.y1 + 3);
    if (over && mode === 'into') return { drop: { pointer: over.pointer, where: 'into' }, y: over.y0 };
    let near = blocks[0];
    for (const b of blocks) if (Math.abs((b.y0 + b.y1) / 2 - y) < Math.abs((near.y0 + near.y1) / 2 - y)) near = b;
    const before = y < (near.y0 + near.y1) / 2;
    return { drop: { pointer: near.pointer, where: before ? 'before' : 'after' }, y: before ? near.y0 - 4 : near.y1 + 4 };
  };
  const svgPoint = (e: { clientX: number; clientY: number; currentTarget: EventTarget | null }, page: { width: number; height: number }) => {
    const svg = (e.currentTarget as Element).closest('svg') as SVGSVGElement;
    const r = svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * page.width, y: ((e.clientY - r.top) / r.height) * page.height };
  };
  const startDrag = (e: React.PointerEvent, pi: number, f: FrameLike, mode: DragMode) => {
    if (!onFrameChange) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).closest('svg')?.setPointerCapture(e.pointerId);
    const r = { x: f.x, y: f.y, w: f.w, h: f.h };
    setDrag({ page: pi, at: f.at, mode, start: svgPoint(e, pages[pi]), orig: r, cur: r });
  };

  return (
    <div className="rpt-pages">
      {pages.map((page, pi) => {
        const selectedExtent = selectedBlock && !page.slide ? (pageExtents[pi] ?? []).filter((b) => b.pointer === selectedBlock || b.pointer.startsWith(`${selectedBlock}/`)) : [];
        const sel = selectedExtent.length ? { y0: Math.min(...selectedExtent.map((b) => b.y0)), y1: Math.max(...selectedExtent.map((b) => b.y1)) } : null;
        const design = !!onSelectBlock && !!page.slide;
        const selFrame = design ? (page.frames ?? []).find((f) => f.at === selectedBlock || (selectedBlock ?? '').startsWith(`${f.at}/`)) : undefined;
        const selRect = selFrame ? (drag && drag.page === pi && drag.at === selFrame.at ? drag.cur : selFrame) : null;
        return (
          <figure key={pi} className="rpt-page-wrap">
            <figcaption className="rpt-page-label">
              {page.slide ? 'Slide' : 'Page'} {pi + 1} of {pages.length}
              {drag && drag.page === pi ? ` · ${Math.round(drag.cur.x)}, ${Math.round(drag.cur.y)} · ${Math.round(drag.cur.w)} × ${Math.round(drag.cur.h)} pt` : ''}
            </figcaption>
            <svg
              className={`rpt-page${onSelectBlock ? ' rpt-page-design' : ''}`}
              width={`${(page.width * zoom).toFixed(2)}pt`}
              height={`${(page.height * zoom).toFixed(2)}pt`}
              viewBox={`0 0 ${page.width} ${page.height}`}
              role="img"
              aria-label={`${page.slide ? 'Slide' : 'Page'} ${pi + 1}`}
              onPointerMove={
                drag && drag.page === pi
                  ? (e) => {
                      const p = svgPoint(e, page);
                      setDrag({ ...drag, cur: dragged(drag.orig, drag.mode, p.x - drag.start.x, p.y - drag.start.y) });
                    }
                  : undefined
              }
              onPointerUp={
                drag && drag.page === pi
                  ? () => {
                      const d = drag;
                      setDrag(null);
                      if (d.cur.x !== d.orig.x || d.cur.y !== d.orig.y || d.cur.w !== d.orig.w || d.cur.h !== d.orig.h) onFrameChange?.(d.at, d.cur);
                    }
                  : undefined
              }
              // Its figures are SVG text; the acceptance script checks them like HTML (surface-builder/acceptance.ts).
              data-figures=""
              onClick={
                onSelectBlock
                  ? (e) => {
                      const target = (e.target as Element).closest('[data-block]');
                      const p = target?.getAttribute('data-block');
                      if (p) onSelectBlock(p);
                    }
                  : undefined
              }
              onDragOver={
                onDrop
                  ? (e) => {
                      const pt = svgPoint(e, page);
                      const at = dropAt(pi, pt.y, pt.x);
                      if (!at) return;
                      e.preventDefault();
                      setHover({ page: pi, ...at });
                    }
                  : undefined
              }
              onDragLeave={onDrop ? () => setHover(null) : undefined}
              onDrop={
                onDrop
                  ? (e) => {
                      const pt = svgPoint(e, page);
                      const at = dropAt(pi, pt.y, pt.x);
                      setHover(null);
                      if (!at) return;
                      e.preventDefault();
                      onDrop(at.drop, e);
                    }
                  : undefined
              }
            >
              {sel && <rect x={8} y={sel.y0 - 4} width={page.width - 16} height={sel.y1 - sel.y0 + 8} className="rpt-block-selected" />}
              {design && selectedBlock === page.slide ? <rect x={2} y={2} width={page.width - 4} height={page.height - 4} className="rpt-block-selected" /> : null}
              {/* Every frame's outline, so an empty one can be seen and clicked; content draws over it. */}
              {design ? (page.frames ?? []).map((f) => <rect key={f.at} x={f.x} y={f.y} width={f.w} height={f.h} className="rpt-frame" data-block={f.at} />) : null}
              {page.boxes.map((box, bi) => {
                const blockAttr = onSelectBlock ? box.block : undefined;
                if (box.kind === 'path')
                  return (
                    <polyline
                      key={bi}
                      points={box.points.map((p) => p.join(',')).join(' ')}
                      fill="none"
                      stroke={`#${box.stroke}`}
                      strokeWidth={box.width}
                      strokeDasharray={box.dash ? `${box.dash} ${box.dash}` : undefined}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      data-block={blockAttr}
                    />
                  );
                if (box.kind === 'rect') {
                  const bound = box.bind && bindings[box.bind] ? box.bind : undefined;
                  return (
                    <rect
                      key={bi}
                      x={box.x}
                      y={box.y}
                      width={box.w}
                      height={box.h}
                      fill={`#${box.fill}`}
                      data-block={blockAttr}
                      className={bound ? 'rpt-bound' : undefined}
                      data-derived={bound && bindings[bound].kind === 'derived' ? '' : undefined}
                      onContextMenu={
                        bound
                          ? (e) => {
                              e.preventDefault();
                              inspect(bound);
                            }
                          : undefined
                      }
                    >
                      {bound ? <title>{`${bindings[bound].kind === 'derived' ? (bindings[bound] as { label: string }).label : (bindings[bound] as { attributeName: string }).attributeName}: ${bindings[bound].display}`}</title> : null}
                    </rect>
                  );
                }
                const bound = box.bind && bindings[box.bind] ? box.bind : undefined;
                const selected = !!selectedOrigin && box.origin === selectedOrigin;
                const isMarked = !!bound && !!marked?.has(bound);
                const family = fontFamily(box.style.family).css;
                return (
                  <g key={bi} data-block={blockAttr}>
                    {(selected || isMarked) && <rect x={box.x - 2} y={box.y - 1} width={box.w + 4} height={box.h + 2} className={selected ? 'rpt-selected' : 'rpt-marked'} />}
                    {box.lines.map((line, li) =>
                      line.text ? (
                        <text
                          key={li}
                          x={line.x}
                          y={line.baseline}
                          fontSize={box.style.size}
                          // A style, not an attribute: the stylesheet's family for report text would win over an attribute.
                          style={family === 'Report Inter' ? undefined : { fontFamily: `'${family}'` }}
                          fontWeight={box.style.font === 'bold' ? 700 : 400}
                          fontStyle={box.style.font === 'italic' ? 'italic' : 'normal'}
                          fill={`#${box.style.color}`}
                          data-attr={bound && bindings[bound].kind === 'attr' ? (bindings[bound] as { attribute: string }).attribute : undefined}
                          data-derived={(bound && bindings[bound].kind === 'derived') || box.axis || box.explain ? '' : undefined}
                          className={bound || box.axis || box.explain ? 'rpt-bound' : undefined}
                          onContextMenu={
                            bound
                              ? (e) => {
                                  e.preventDefault();
                                  inspect(bound);
                                }
                              : box.explain
                                ? (e) => {
                                    e.preventDefault();
                                    openDerived({ title: box.explain!.title, value: line.text, formula: box.explain!.text });
                                  }
                              : box.axis
                                ? (e) => {
                                    e.preventDefault();
                                    openDerived({
                                      title: 'Chart axis',
                                      value: line.text,
                                      formula: "A step on the chart's scale, not a figure of the record. The scale runs from zero to past the largest figure drawn, in round steps; right-click a bar, point or value for its figure.",
                                    });
                                  }
                                : undefined
                          }
                          onClick={onSelect && (bound || box.origin) ? () => onSelect({ bind: bound, origin: box.origin }) : undefined}
                        >
                          {line.text}
                        </text>
                      ) : null,
                    )}
                  </g>
                );
              })}
              {selRect && selFrame ? (
                <g className="rpt-frame-edit">
                  <rect x={selRect.x} y={selRect.y} width={selRect.w} height={selRect.h} className="rpt-frame-selected" onPointerDown={onFrameChange ? (e) => startDrag(e, pi, selFrame, 'move') : undefined} />
                  {onFrameChange
                    ? HANDLES.map((m) => {
                        const [hx, hy] = handleAt(selRect, m);
                        return <rect key={m} x={hx - 4} y={hy - 4} width={8} height={8} className={`rpt-handle rpt-handle-${m}`} onPointerDown={(e) => startDrag(e, pi, selFrame, m)} />;
                      })
                    : null}
                </g>
              ) : null}
              {hover?.page === pi && hover.drop.where === 'slide' && hover.drop.point ? (
                <rect x={hover.drop.point.x - 60} y={hover.drop.point.y - 12} width={120} height={60} className="rpt-drop-into" />
              ) : null}
              {hover?.page === pi &&
                hover.drop.where !== 'slide' &&
                (hover.drop.where === 'into' ? (
                  (() => {
                    const f = page.frames?.find((x) => x.at === hover.drop.pointer);
                    if (f) return <rect x={f.x - 2} y={f.y - 2} width={f.w + 4} height={f.h + 4} className="rpt-drop-into" />;
                    const e = (pageExtents[pi] ?? []).find((b) => b.pointer === hover.drop.pointer);
                    return e ? <rect x={6} y={e.y0 - 4} width={page.width - 12} height={e.y1 - e.y0 + 8} className="rpt-drop-into" /> : null;
                  })()
                ) : (
                  <rect x={20} y={hover.y - 1} width={page.width - 40} height={2} className="rpt-drop-line" />
                ))}
            </svg>
          </figure>
        );
      })}
    </div>
  );
}
