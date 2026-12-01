'use client';

/**
 * What every part of the report designer shares: the definition being edited, how
 * to change it, the fields a formula can name, and what is being dragged. Edits go
 * through `change`, which keeps undo and re-lays the page out on the server.
 */
import { createContext, useContext } from 'react';
import type { FieldChoice, ProbeResult, ReportDefinition, TreeHop } from '@/lib/report-builder';

/** What can be dragged in the designer. */
export type DragPayload =
  | { type: 'block'; kind: string; chart?: string }
  | { type: 'move'; pointer: string }
  | { type: 'field'; choice: FieldChoice }
  /** An attribute from the entity tree that no query reads yet. */
  | { type: 'tree'; hops: TreeHop[]; attribute: { code: string; label: string; dataType?: string } };

/** The payload of the drag in progress. Browsers hide drag data until the drop, so it is kept here as well. */
let current: DragPayload | null = null;
export const DRAG_MIME = 'application/x-tapestry-report';
export function startDrag(e: React.DragEvent, payload: DragPayload) {
  current = payload;
  e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
  e.dataTransfer.setData('text/plain', payload.type === 'field' ? payload.choice.ref : payload.type === 'tree' ? payload.attribute.code : '');
  e.dataTransfer.effectAllowed = payload.type === 'move' ? 'move' : 'copy';
}
export const endDrag = () => {
  current = null;
};
export function dragged(e?: React.DragEvent): DragPayload | null {
  if (current) return current;
  try {
    const raw = e?.dataTransfer.getData(DRAG_MIME);
    return raw ? (JSON.parse(raw) as DragPayload) : null;
  } catch {
    return null;
  }
}
export const isFieldDrag = (p: DragPayload | null) => p?.type === 'field' || p?.type === 'tree';

/** Something that takes a field when one is clicked in the Fields list: the formula or text being edited. */
export interface InsertTarget {
  label: string;
  insert: (choice: FieldChoice, def: ReportDefinition) => ReportDefinition;
}

/** The selection in the designer: a band's pointer, or one of the template's own settings. */
export type DesignSelection = string;
export const SETTINGS = { page: 'page', header: 'header', names: 'names', checks: 'checks' } as const;

export interface DesignerApi {
  def: ReportDefinition;
  readOnly: boolean;
  /** Replace the definition. `key` groups quick edits of one input into one undo step. */
  change: (next: ReportDefinition, opts?: { select?: DesignSelection | null; key?: string }) => void;
  /** Set the value at a pointer. */
  set: (pointer: string, value: unknown) => void;
  choices: FieldChoice[];
  attributeNames: Record<string, string>;
  /** A dragged or clicked field, resolved (added to a query when it came from the entity tree), then applied. */
  withField: (payload: DragPayload, apply: (choice: FieldChoice, def: ReportDefinition) => ReportDefinition) => void;
  /** Work a formula out for the previewed record. */
  probe: (formula: string, from?: string, format?: string) => Promise<ProbeResult | null>;
  subjectDomain: string;
  contentWidth: number;
  target: InsertTarget | null;
  setTarget: (t: InsertTarget | null) => void;
  select: (s: DesignSelection | null) => void;
}

export const DesignerContext = createContext<DesignerApi | null>(null);

export function useDesigner(): DesignerApi {
  const api = useContext(DesignerContext);
  if (!api) throw new Error('useDesigner is used outside the report designer');
  return api;
}
