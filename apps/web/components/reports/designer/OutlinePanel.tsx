'use client';

/**
 * The Outline: the template's settings (page and theme, header and footer, named
 * formulas, checks) and its bands as a tree, the tree beside the canvas the
 * navigation rules ask for. Drag a band by its row to move it, into a "Only when"
 * or "For each row" band too; drag a block from Insert to add one where it drops,
 * or click it to add it after the selected band.
 */
import { useState } from 'react';
import { BLOCK_PALETTE, KIND_LABEL, outline } from '@tapestrai/graphql/src/lib/report-engine/edit';
import type { CanvasDrop } from '../ReportCanvas';
import { dragged, endDrag, SETTINGS, startDrag, useDesigner, type DragPayload } from './context';
import { DragChip } from './inputs';

export function OutlinePanel({
  selection,
  onDrop,
  onInsert,
  palette = BLOCK_PALETTE,
}: {
  selection: string | null;
  onDrop: (drop: CanvasDrop, payload: DragPayload) => void;
  onInsert: (kind: string, chart?: string) => void;
  /** What Insert offers: a document's blocks, or a deck's slides and blocks. */
  palette?: Array<{ kind: string; chart?: string; label: string; hint: string }>;
}) {
  const api = useDesigner();
  const deck = api.def.canvas === 'deck';
  const workbook = api.def.canvas === 'workbook';
  const nodes = outline(api.def);
  const [over, setOver] = useState<CanvasDrop | null>(null);
  const settings = [
    { key: SETTINGS.page, label: deck ? 'Slides and theme' : workbook ? 'Workbook and theme' : 'Page and theme', sub: `${api.def.theme?.family ?? 'Inter'}, ${Math.round(api.def.page.width)} × ${Math.round(api.def.page.height)} pt` },
    { key: SETTINGS.header, label: deck || workbook ? 'Footer' : 'Header and footer', sub: deck ? 'On every slide but a title slide' : workbook ? 'On every printed page' : 'On every page' },
    { key: SETTINGS.names, label: 'Named formulas', sub: `${api.def.names?.length ?? 0} formulas` },
    { key: SETTINGS.checks, label: 'Checks', sub: `${api.def.checks?.length ?? 0} tie-outs` },
  ];
  const dropProps = (pointer: string, into: boolean) => ({
    onDragOver: (e: React.DragEvent) => {
      const p = dragged(e);
      if (!p || api.readOnly) return;
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const field = p.type === 'field' || p.type === 'tree';
      if (field && !into) return;
      e.preventDefault();
      e.stopPropagation();
      setOver({ pointer, where: field ? 'into' : into ? 'into' : e.clientY < r.top + r.height / 2 ? 'before' : 'after' });
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      const p = dragged(e);
      const at = over;
      setOver(null);
      endDrag();
      if (!p || !at) return;
      e.preventDefault();
      e.stopPropagation();
      onDrop(at, p);
    },
  });
  const cls = (pointer: string) => (over?.pointer === pointer ? ` rd-drop-${over.where}` : '');

  return (
    <div className="rd-outline">
      <div className="rd-group">Insert</div>
      <div className="rd-chips rd-palette">
        {palette.map((b) => (
          <DragChip
            key={`${b.kind}${b.chart ?? ''}`}
            payload={{ type: 'block', kind: b.kind, chart: b.chart }}
            title={deck ? `${b.hint} Drag onto a slide, or click to add it to the selected slide.` : `${b.hint} Drag onto the page or the outline, or click to add it after the selected block.`}
            onClick={() => onInsert(b.kind, b.chart)}
          >
            {b.label}
          </DragChip>
        ))}
      </div>
      <div className="rd-group">Template</div>
      <ul className="rd-nodes" role="tree" aria-label="Template settings">
        {settings.map((s) => (
          <li key={s.key} role="treeitem" aria-selected={selection === s.key}>
            <button type="button" className="rd-node" aria-current={selection === s.key} onClick={() => api.select(s.key)}>
              {s.label}
              <small>{s.sub}</small>
            </button>
          </li>
        ))}
      </ul>
      <div className="rd-group">Body</div>
      <ul className="rd-nodes" role="tree" aria-label="Report body">
        {nodes.map((n) => (
          <li key={n.pointer} role="treeitem" aria-selected={selection === n.pointer} style={{ paddingLeft: n.depth * 14 }}>
            <button
              type="button"
              className={`rd-node${cls(n.pointer)}`}
              aria-current={selection === n.pointer}
              draggable={!api.readOnly}
              onDragStart={(e) => startDrag(e, { type: 'move', pointer: n.pointer })}
              onDragEnd={endDrag}
              onClick={() => api.select(n.pointer)}
              {...dropProps(n.pointer, false)}
              onDragOverCapture={(e) => {
                // A field dragged onto a band row goes into the band.
                const p = dragged(e);
                if (p && (p.type === 'field' || p.type === 'tree') && !api.readOnly) {
                  e.preventDefault();
                  setOver({ pointer: n.pointer, where: 'into' });
                }
              }}
            >
              <span className="rd-kind">{n.frame ? `Frame · ${KIND_LABEL[n.kind]}` : KIND_LABEL[n.kind]}</span>
              {n.label}
            </button>
            {n.containers.map((c) => (
              <div key={c.pointer} className={`rd-container${cls(c.pointer)}`} style={{ marginLeft: 14 }} {...dropProps(c.pointer, true)}>
                {c.label}
                {c.count ? '' : ': empty, drop blocks here'}
              </div>
            ))}
          </li>
        ))}
        <li className={`rd-container rd-end${cls('/body')}`} {...dropProps('/body', true)}>
          {nodes.length ? 'Drop here to add at the end' : deck ? 'The deck is empty. Drag a slide here.' : 'The report is empty. Drag a block here or onto the page.'}
        </li>
      </ul>
    </div>
  );
}
