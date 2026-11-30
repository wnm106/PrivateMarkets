'use client';

/**
 * A laid-out report drawn as SVG: every line of text at the baseline the server's
 * layout gave it, so the page on screen is the page the PDF prints. One SVG unit is
 * one point. Right-click a figure for its sources (a value read from a record) or
 * how it is worked out (a figure from others), in the app's own sources panel.
 * A designer selects a figure with a click to edit its formula.
 */
import { useMemo } from 'react';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import type { Binding } from '@/lib/report-builder';

interface TextBoxLike {
  kind: 'text';
  x: number;
  y: number;
  w: number;
  h: number;
  style: { font: 'regular' | 'bold' | 'italic'; size: number; color: string };
  lines: Array<{ text: string; x: number; baseline: number }>;
  bind?: string;
  origin?: string;
}
interface RectLike {
  kind: 'rect';
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}
export interface LaidReportLike {
  pages: Array<{ width: number; height: number; boxes: Array<TextBoxLike | RectLike> }>;
}

const MAX_ROWS = 40;

export function ReportCanvas({
  report,
  bindings,
  zoom,
  dates,
  selectedOrigin,
  marked,
  onSelect,
}: {
  report: LaidReportLike;
  bindings: Record<string, Binding>;
  zoom: number;
  dates: { asOfDate: string; knowledgeDate: string };
  selectedOrigin?: string | null;
  /** Binding keys to mark on the page: the inputs of the figure in the formula bar. */
  marked?: ReadonlySet<string>;
  onSelect?: (box: { bind?: string; origin?: string }) => void;
}) {
  const { open, openDerived } = useAttributeInspect();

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

  return (
    <div className="rpt-pages">
      {pages.map((page, pi) => (
        <figure key={pi} className="rpt-page-wrap">
          <figcaption className="rpt-page-label">
            Page {pi + 1} of {pages.length}
          </figcaption>
          <svg
            className="rpt-page"
            width={`${(page.width * zoom).toFixed(2)}pt`}
            height={`${(page.height * zoom).toFixed(2)}pt`}
            viewBox={`0 0 ${page.width} ${page.height}`}
            role="img"
            aria-label={`Page ${pi + 1}`}
            // Its figures are SVG text; the acceptance script checks them like HTML (surface-builder/acceptance.ts).
            data-figures=""
          >
            {page.boxes.map((box, bi) => {
              if (box.kind === 'rect') return <rect key={bi} x={box.x} y={box.y} width={box.w} height={box.h} fill={`#${box.fill}`} />;
              const bound = box.bind && bindings[box.bind] ? box.bind : undefined;
              const selected = !!selectedOrigin && box.origin === selectedOrigin;
              const isMarked = !!bound && !!marked?.has(bound);
              return (
                <g key={bi}>
                  {(selected || isMarked) && <rect x={box.x - 2} y={box.y - 1} width={box.w + 4} height={box.h + 2} className={selected ? 'rpt-selected' : 'rpt-marked'} />}
                  {box.lines.map((line, li) =>
                    line.text ? (
                      <text
                        key={li}
                        x={line.x}
                        y={line.baseline}
                        fontSize={box.style.size}
                        fontWeight={box.style.font === 'bold' ? 700 : 400}
                        fontStyle={box.style.font === 'italic' ? 'italic' : 'normal'}
                        fill={`#${box.style.color}`}
                        data-attr={bound && bindings[bound].kind === 'attr' ? (bindings[bound] as { attribute: string }).attribute : undefined}
                        data-derived={bound && bindings[bound].kind === 'derived' ? '' : undefined}
                        className={bound ? 'rpt-bound' : undefined}
                        onContextMenu={
                          bound
                            ? (e) => {
                                e.preventDefault();
                                inspect(bound);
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
          </svg>
        </figure>
      ))}
    </div>
  );
}
