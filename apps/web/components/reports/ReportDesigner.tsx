'use client';

/**
 * The Design tab: the visual designer for a report template. Outline and Fields on
 * the left, the page in the middle exactly as it prints (laid out on the server after
 * every change), and the selected block's properties on the right. Drag blocks from
 * Insert and fields from Fields onto the page, the outline or a builder; drag bands in
 * the outline to move them. Every change is a change to the draft; Save draft and
 * Publish are in the bar above the tabs.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { atPointer, type Preview, type ReportDefinition } from '@/lib/report-builder';
import {
  addFrame,
  addTreeField,
  bandAt,
  BLOCK_PALETTE,
  cardFor,
  DECK_PALETTE,
  WORKBOOK_PALETTE,
  fieldChoices,
  fieldFormula,
  insertBand,
  isFramePointer,
  moveBand,
  newBand,
  newFrame,
  removeBand,
  slideOf,
  snapFrame,
  splitPointer,
  textField,
  type BandKind,
  type FieldChoice,
} from '@tapestrai/graphql/src/lib/report-engine/edit';
import type { BandDef, ChartType, FrameDef, SlideDef } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { ReportCanvas, type CanvasDrop } from './ReportCanvas';
import { useAttributeInspect } from '@/components/detail/AttributeInspect';
import { DesignerContext, dragged, endDrag, SETTINGS, type DesignerApi, type DragPayload, type InsertTarget } from './designer/context';
import { FieldsPanel } from './designer/FieldsPanel';
import { OutlinePanel } from './designer/OutlinePanel';
import { Properties, rowsInScope } from './designer/Properties';
import { columnFor } from './designer/TableBuilder';
import { withPointerValue } from './designer/inputs';

const isContainer = (p: string) => p === '/body' || /\/(then|otherwise|body|blocks)$/.test(p);

export function ReportDesigner({
  definition,
  preview,
  loading,
  readOnly,
  selection,
  onSelect,
  onChange,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  probe,
  zoom,
}: {
  definition: ReportDefinition;
  preview: Preview | null;
  loading: boolean;
  readOnly: boolean;
  selection: string | null;
  onSelect: (s: string | null) => void;
  onChange: (next: ReportDefinition, key?: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  probe: DesignerApi['probe'];
  zoom: number;
}) {
  const [left, setLeft] = useState<'outline' | 'fields'>('outline');
  const { openDerived } = useAttributeInspect();
  /**
   * Every value in the side panels answers right-click: a setting says what it is and that it
   * belongs to the template, not to any record; a field says what it reads.
   */
  const explain = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    const control = el.closest('input, select, textarea') as HTMLInputElement | null;
    const chip = el.closest('.rd-chip') as HTMLElement | null;
    const label = (el.closest('.rd-field')?.querySelector('.rd-label') as HTMLElement | null)?.innerText ?? control?.getAttribute('aria-label') ?? chip?.innerText ?? el.innerText?.slice(0, 60);
    const value = control ? (control instanceof HTMLSelectElement ? control.selectedOptions[0]?.text ?? control.value : control.value) : (chip?.innerText ?? el.innerText ?? '').slice(0, 80);
    if (!value && !label) return;
    e.preventDefault();
    if (chip)
      openDerived({
        title: chip.innerText,
        value: chip.title,
        formula: chip.title.includes('(') ? `An attribute on the entity tree (${chip.title}). Dropped into the report, it is added to the query that reads that path, or to a new one.` : `A field this template's formulas can name: ${chip.title}. Drag it onto the page, a formula or a list; right-click it on the page for its sources.`,
      });
    else
      openDerived({
        title: label || 'Setting',
        value: value || '(blank)',
        formula: `A setting of this template's ${selection ? 'selected block or setting' : 'definition'}, stored in the template itself. It changes how the report is built and laid out, not any record's data. Changes are a draft until published.`,
      });
  };
  const [target, setTarget] = useState<InsertTarget | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [rail, setRail] = useState(true);
  // Fit to width: the page's width in CSS pixels (points × 4/3) to the width the canvas has.
  const center = useRef<HTMLElement>(null);
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const el = center.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setRoom(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const pageWidth = preview?.report?.pages[0]?.width ?? definition.page.width;
  const fit = room ? Math.max(0.2, Math.min(1.25, Math.floor(((room - 34) / (pageWidth * (4 / 3))) * 100) / 100)) : 0.75;
  const shownZoom = zoom || fit;

  const attributeNames = useMemo(() => {
    const out: Record<string, string> = {};
    // A related record's attribute is labelled "Investor · Investor type" in a binding; the list adds the lookup's own label.
    for (const b of Object.values(preview?.bindings ?? {})) if (b.kind === 'attr' && b.attributeName) out[b.attribute] = b.attributeName.split(' · ').pop()!;
    return out;
  }, [preview]);
  const choices = useMemo(() => fieldChoices(definition, attributeNames), [definition, attributeNames]);

  const change = useCallback<DesignerApi['change']>(
    (next, opts) => {
      if (readOnly) return;
      onChange(next, opts?.key);
      if (opts && 'select' in opts) onSelect(opts.select ?? null);
    },
    [readOnly, onChange, onSelect],
  );

  const resolve = useCallback(
    (p: DragPayload, def: ReportDefinition): { def: ReportDefinition; choice: FieldChoice } | null => {
      if (p.type === 'field') return { def, choice: p.choice };
      if (p.type === 'tree') return addTreeField(def, definition.domainCode, p.hops, p.attribute);
      return null;
    },
    [definition.domainCode],
  );

  const withField = useCallback<DesignerApi['withField']>(
    (p, apply) => {
      const r = resolve(p, definition);
      if (!r) return;
      change(apply(r.choice, r.def));
      if (p.type === 'tree') setNote(`Added ${r.choice.label} to the ${r.choice.query} query.`);
    },
    [resolve, definition, change],
  );

  const api: DesignerApi = {
    def: definition,
    readOnly,
    change,
    set: (pointer, value) => change(withPointerValue(definition, pointer, value), { key: pointer }),
    choices,
    attributeNames,
    withField,
    probe,
    subjectDomain: definition.domainCode,
    contentWidth: definition.page.width - definition.page.margin.left - definition.page.margin.right,
    target,
    setTarget,
    select: onSelect,
  };

  /** Where a drop between bands lands. */
  const position = (drop: CanvasDrop, def: ReportDefinition): { container: string; index: number } => {
    if (isContainer(drop.pointer)) return { container: drop.pointer, index: bandListAt(def, drop.pointer)?.length ?? 0 };
    const { container, index } = splitPointer(drop.pointer);
    return { container, index: drop.where === 'before' ? index : index + 1 };
  };

  /** A field dropped into a band: a table gets a column, a chart a series, cards a card, text a field. */
  const intoBand = (target: string, c: FieldChoice, def: ReportDefinition): ReportDefinition | null => {
    // A frame's block is the band a field goes into.
    const pointer = isFramePointer(target) ? `${target}/block` : target;
    const band = bandAt(def, pointer);
    if (!band) return null;
    const scope = rowsInScope(def, pointer);
    const label = c.label.replace(/^.*: /, '');
    switch (band.kind) {
      case 'table':
        return withPointerValue(def, `${pointer}/columns`, [...band.columns, columnFor(c, band.from)]);
      case 'chart':
        if (band.type === 'waterfall') return withPointerValue(def, `${pointer}/steps`, [...(band.steps ?? []), { label, value: fieldFormula(c, scope), format: band.axisFormat ?? 'usd_m' }]);
        return withPointerValue(def, `${pointer}/series`, [...(band.series ?? []), { label, value: `SUM(${fieldFormula(c, band.from)})`, format: 'usd_m' }]);
      case 'kpis':
        return withPointerValue(def, `${pointer}/items`, [...band.items, cardFor(def, c, scope)]);
      case 'lines':
        return withPointerValue(def, `${pointer}/lines`, [...band.lines, { label, value: fieldFormula(c, scope), format: 'usd_m' }]);
      case 'heading':
      case 'paragraph':
        return withPointerValue(def, `${pointer}/text`, `${band.text.trimEnd()} ${textField(fieldFormula(c, scope))}`);
      default:
        return null;
    }
  };

  const deck = definition.canvas === 'deck';
  const workbook = definition.canvas === 'workbook';
  /** The sheet a pointer is on or in: /body/2/blocks/1 is on /body/2. */
  const sheetOf = (pointer: string): string | null => {
    const parts = pointer.split('/').filter(Boolean);
    for (let i = parts.length; i >= 2; i--) {
      const p = `/${parts.slice(0, i).join('/')}`;
      if (bandAt(definition, p)?.kind === 'sheet') return p;
    }
    return null;
  };
  /**
   * A workbook: a sheet goes between sheets; anything else goes on a sheet, at the drop
   * when it lands among the sheet's blocks, or at the end when it lands on the sheet itself.
   */
  const workbookDrop = (drop: CanvasDrop, p: DragPayload): CanvasDrop | null => {
    const sheet = sheetOf(drop.pointer);
    const isSheetKind = p.type === 'block' && (p.kind === 'sheet' || p.kind === 'repeat');
    if (isSheetKind) return sheet ? { pointer: sheet, where: drop.where === 'before' ? 'before' : 'after' } : drop;
    if (!sheet) return null;
    if (drop.pointer === sheet) return { pointer: `${sheet}/blocks`, where: 'into' };
    return drop;
  };
  /** The slides in body order, for a deck's palette clicks: after the selection's slide, or last. */
  const lastSlide = (): string | null => {
    const body = definition.body ?? [];
    for (let i = body.length - 1; i >= 0; i--) if (body[i].kind === 'slide') return `/body/${i}`;
    return null;
  };

  /** A deck: blocks land in frames on slides, slides between slides. */
  const applyDeckDrop = (drop: CanvasDrop, p: DragPayload): boolean => {
    const slide = slideOf(definition, drop.pointer);
    if (p.type === 'block' && p.kind === 'slide') {
      const band: SlideDef = { kind: 'slide', title: p.chart === 'title' ? '{{ SUBJECT_NAME }}' : 'New slide', master: (['title', 'section', 'blank'].includes(p.chart ?? '') ? p.chart : 'content') as SlideDef['master'], frames: [] };
      const anchor = slide ?? (isContainer(drop.pointer) ? null : drop.pointer);
      const at = anchor ? position({ pointer: anchor, where: drop.where === 'before' ? 'before' : 'after' }, definition) : position({ pointer: drop.pointer, where: 'into' }, definition);
      change(insertBand(definition, at.container, at.index, band), { select: `${at.container}/${at.index}` });
      return true;
    }
    if (p.type === 'block') {
      if (!slide) return false;
      const frame = newFrame(p.kind as BandKind, definition, drop.where === 'slide' ? drop.point : undefined, (p.chart as ChartType) ?? 'column');
      const added = addFrame(definition, slide, frame);
      change(added.def, { select: added.pointer });
      setNote('Added a frame. Drag it on the slide to move it, or its handles to size it.');
      return true;
    }
    if (p.type === 'move' && isFramePointer(p.pointer)) {
      // A frame dragged onto another slide moves there, keeping its place on the slide.
      if (!slide || slideOf(definition, p.pointer) === slide) return true;
      const f = atPointer(definition, p.pointer) as FrameDef | undefined;
      if (!f) return true;
      // Frames sit inside their slide, so taking one out moves no slide's pointer.
      const added = addFrame(removeBand(definition, p.pointer), slide, f);
      change(added.def, { select: added.pointer });
      return true;
    }
    if (p.type === 'field' || p.type === 'tree') {
      const r = resolve(p, definition);
      if (!r) return true;
      if (drop.where === 'into' && isFramePointer(drop.pointer)) {
        const next = intoBand(drop.pointer, r.choice, r.def);
        if (next) {
          change(next, { select: drop.pointer });
          setNote(`Added ${r.choice.label} to the frame${p.type === 'tree' ? `, and to the ${r.choice.query} query` : ''}.`);
          return true;
        }
      }
      if (!slide) return false;
      const frame = newFrame('kpis', r.def, drop.point);
      frame.block = { kind: 'kpis', items: [cardFor(r.def, r.choice, rowsInScope(r.def, `${slide}/frames/0/block`))] };
      frame.w = Math.min(frame.w, 220);
      const added = addFrame(r.def, slide, { ...frame, ...snapFrame(frame, definition.page.width, definition.page.height) });
      change(added.def, { select: added.pointer });
      setNote(`Added ${r.choice.label} as a figure card in a new frame.`);
      return true;
    }
    return false;
  };

  const applyDrop = (drop: CanvasDrop, p: DragPayload) => {
    if (readOnly) return;
    setNote(null);
    if (deck && applyDeckDrop(drop, p)) return;
    if (workbook && (p.type === 'block' || p.type === 'move')) {
      const moved = workbookDrop(drop, p.type === 'move' ? { type: 'block', kind: bandAt(definition, p.pointer)?.kind ?? 'heading' } : p);
      if (!moved) return setNote('In a workbook, drop blocks onto a sheet.');
      drop = moved;
    }
    if (deck && p.type === 'block' && !['when', 'repeat'].includes(p.kind)) return setNote('In a deck, drop blocks onto a slide: each goes in a frame there.');
    if (p.type === 'block') {
      const at = position(drop.where === 'into' && !isContainer(drop.pointer) ? { ...drop, where: 'after' } : drop, definition);
      const band = newBand(p.kind as BandKind, definition, (p.chart as ChartType) ?? 'column');
      change(insertBand(definition, at.container, at.index, band), { select: `${at.container}/${at.index}` });
      return;
    }
    if (p.type === 'move') {
      const at = position(drop.where === 'into' && !isContainer(drop.pointer) ? { ...drop, where: 'after' } : drop, definition);
      const moved = moveBand(definition, p.pointer, at.container, at.index);
      if (moved.def === definition) return setNote('A block cannot be moved into itself.');
      change(moved.def, { select: moved.pointer });
      return;
    }
    const r = resolve(p, definition);
    if (!r) return;
    if (drop.where === 'into' && !isContainer(drop.pointer)) {
      const next = intoBand(drop.pointer, r.choice, r.def);
      if (next) {
        change(next, { select: drop.pointer });
        setNote(`Added ${r.choice.label} to the block${p.type === 'tree' ? `, and to the ${r.choice.query} query` : ''}.`);
        return;
      }
    }
    // Between blocks: a card with the figure.
    const at = position(drop.where === 'into' ? { ...drop, where: 'after' } : drop, r.def);
    const scope = rowsInScope(r.def, `${at.container}/0`);
    const card: BandDef = { kind: 'kpis', items: [cardFor(r.def, r.choice, scope)] };
    change(insertBand(r.def, at.container, at.index, card), { select: `${at.container}/${at.index}` });
    setNote(p.type === 'tree' ? `Added ${r.choice.label} to the ${r.choice.query} query, as a figure card.` : `Added ${r.choice.label} as a figure card.`);
  };

  const insertAfterSelection = (kind: string, chart?: string) => {
    if (deck) {
      const slide = (selection && slideOf(definition, selection)) || lastSlide();
      if (kind === 'slide' || kind === 'when' || kind === 'repeat') {
        if (kind !== 'slide') return applyDrop(slide ? { pointer: slide, where: 'after' } : { pointer: '/body', where: 'into' }, { type: 'block', kind, chart });
        return applyDrop(slide ? { pointer: slide, where: 'after' } : { pointer: '/body', where: 'into' }, { type: 'block', kind: 'slide', chart });
      }
      if (!slide) return setNote('Add a slide first, then blocks onto it.');
      return applyDrop({ pointer: slide, where: 'slide' }, { type: 'block', kind, chart });
    }
    const sel = selection && bandAt(definition, selection) ? selection : null;
    const drop: CanvasDrop = sel ? { pointer: sel, where: 'after' } : { pointer: '/body', where: 'into' };
    applyDrop(drop, { type: 'block', kind, chart });
  };

  const canvasSelect = (pointer: string) => onSelect(pointer === '/header' || pointer === '/footer' ? SETTINGS.header : pointer);

  return (
    <DesignerContext.Provider value={api}>
      <div className={`rd-designer${rail ? '' : ' rd-no-rail'}`}>
        <aside className="rd-left" aria-label="Outline and fields" data-derived="" onContextMenu={explain}>
          <div className="rd-seg" role="tablist" aria-label="Designer side panel">
            <button type="button" role="tab" aria-selected={left === 'outline'} onClick={() => setLeft('outline')}>
              Outline
            </button>
            <button type="button" role="tab" aria-selected={left === 'fields'} onClick={() => setLeft('fields')}>
              Fields
            </button>
          </div>
          {left === 'outline' ? (
            <OutlinePanel
              selection={selection}
              onDrop={applyDrop}
              onInsert={insertAfterSelection}
              // A deck's slide chips carry their master in `chart`, the palette's spare field.
              palette={deck ? DECK_PALETTE.map((b) => ({ ...b, chart: b.kind === 'slide' ? b.master : b.chart })) : workbook ? WORKBOOK_PALETTE : BLOCK_PALETTE}
            />
          ) : (
            <FieldsPanel />
          )}
        </aside>
        <section className="rd-center" aria-label="Page" ref={center}>
          <div className="rd-canvas-bar">
            <button type="button" className="btn" onClick={onUndo} disabled={!canUndo || readOnly}>
              Undo
            </button>
            <button type="button" className="btn" onClick={onRedo} disabled={!canRedo || readOnly}>
              Redo
            </button>
            <span className="rd-hint">{note ?? (readOnly ? 'Only report designers can change a template. You can look at how it is built.' : 'Click a block to select it. Drag blocks and fields onto the page. Right-click a figure for its sources.')}</span>
            {loading ? <span className="rd-hint">Laying out…</span> : null}
            <span className="rd-spacer" />
            <button type="button" className="btn" aria-pressed={!rail} onClick={() => setRail(!rail)}>
              {rail ? 'Hide properties' : 'Show properties'}
            </button>
          </div>
          {preview?.report && preview.dates ? (
            <div className={loading ? 'rpt-stale' : undefined}>
              <ReportCanvas
                report={preview.report as any}
                bindings={preview.bindings}
                zoom={shownZoom}
                dates={preview.dates}
                selectedBlock={selection}
                onSelectBlock={canvasSelect}
                onDrop={readOnly ? undefined : (drop, e) => {
                  const p = dragged(e);
                  endDrag();
                  if (p) applyDrop(drop, p);
                }}
                canDrop={() => {
                  const p = dragged();
                  if (!p || readOnly) return null;
                  return p.type === 'field' || p.type === 'tree' ? 'into' : 'between';
                }}
                onFrameChange={
                  readOnly
                    ? undefined
                    : (pointer, r) => {
                        const snapped = snapFrame(r, definition.page.width, definition.page.height);
                        let next = definition;
                        for (const k of ['x', 'y', 'w', 'h'] as const) next = withPointerValue(next, `${pointer}/${k}`, snapped[k]);
                        change(next, { select: pointer });
                        setNote(`Frame at ${snapped.x}, ${snapped.y}, ${snapped.w} × ${snapped.h} pt (snapped to 4 pt).`);
                      }
                }
              />
            </div>
          ) : loading ? (
            <p className="rpt-quiet">Laying out the report…</p>
          ) : (
            <p className="rpt-quiet">The page cannot be drawn until the problems above are fixed.</p>
          )}
        </section>
        {rail ? (
          <aside className="rd-right" aria-label="Properties" data-derived="" onContextMenu={explain}>
            <fieldset className="rd-fieldset" disabled={readOnly}>
              <Properties selection={selection} />
            </fieldset>
          </aside>
        ) : null}
      </div>
    </DesignerContext.Provider>
  );
}

function bandListAt(def: ReportDefinition, container: string): BandDef[] | undefined {
  let node: any = def;
  for (const part of container.split('/').filter(Boolean)) node = node?.[part];
  return Array.isArray(node) ? node : undefined;
}
