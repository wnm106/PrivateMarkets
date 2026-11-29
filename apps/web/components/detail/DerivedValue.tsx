'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { entityRefHref, useEntityRef } from '@/lib/entity-reference';
import { InspectValue, attrBind } from './InspectValue';

/**
 * A figure worked out from other values: a count, a total, a share, a status.
 * Right-click (or the context-menu key, or Shift+F10) opens a panel that says
 * how it is worked out and lists the records behind it. Each record's value is
 * bound to its attribute, so right-clicking it there opens its sources. A value
 * that comes straight from an attribute uses InspectValue instead.
 */

export interface DerivedRecord {
  /** The record, when the figure is about records. Its name and page are looked up from the id when not given. */
  entityId?: string | null;
  label?: string;
  href?: string;
  domainCode?: string | null;
  /** A value on the record that the figure reads, bound to its attribute when attributeCode is given. */
  value?: string | null;
  attributeCode?: string | null;
  attributeName?: string | null;
  /** A short note beside the record, such as why it is counted. */
  note?: string | null;
}

export interface DerivedExplanation {
  /** What the figure is, in a few words: "Fixes proposed". */
  title: string;
  /** How it is worked out, in a sentence: "The changes this run proposed to records, not to rules." */
  formula: string;
  records?: DerivedRecord[];
  /** How many records there are in all, when the list is cut short. */
  total?: number;
  note?: string;
}

const LIST_LIMIT = 50;

export function DerivedValue({ explain, children, className, focusable = true }: {
  explain: DerivedExplanation;
  children: ReactNode;
  className?: string;
  /** False inside a button or link, which is the keyboard target already: the value answers right-click only. */
  focusable?: boolean;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const anchor = useRef<HTMLSpanElement | null>(null);
  const panelId = useId();

  const openAt = (x: number, y: number) => setAt({ x: Math.min(x, window.innerWidth - 380), y: Math.min(y, window.innerHeight - 120) });
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    openAt(event.clientX, event.clientY);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey) || event.key === 'Enter') {
      event.preventDefault();
      const box = anchor.current?.getBoundingClientRect();
      openAt(box ? box.left : 40, box ? box.bottom + 4 : 40);
    }
  };

  return (
    <>
      <span
        ref={anchor}
        className={`derived-value${className ? ` ${className}` : ''}`}
        data-derived={explain.title}
        {...(focusable
          ? { tabIndex: 0, role: 'button', 'aria-haspopup': 'dialog' as const, 'aria-expanded': Boolean(at), 'aria-controls': at ? panelId : undefined, onKeyDown }
          : {})}
        title="Right-click to see how this is worked out"
        onContextMenu={onContextMenu}
      >
        {children}
      </span>
      {at && <DerivedPanel id={panelId} explain={explain} at={at} onClose={() => { setAt(null); anchor.current?.focus(); }} />}
    </>
  );
}

function DerivedPanel({ id, explain, at, onClose }: { id: string; explain: DerivedExplanation; at: { x: number; y: number }; onClose: () => void }) {
  const panel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    panel.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    const onDown = (event: globalThis.MouseEvent) => {
      // A right-click inside the panel opens a record's sources; only a click outside closes it.
      if (panel.current && !panel.current.contains(event.target as Node) && !(event.target as HTMLElement)?.closest?.('.attr-inspect-panel, [data-inspect-panel]')) onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [onClose]);
  const records = explain.records || [];
  const shown = records.slice(0, LIST_LIMIT);
  const total = explain.total ?? records.length;
  return (
    <div
      ref={panel}
      id={id}
      className="derived-panel"
      role="dialog"
      aria-label={`How ${explain.title} is worked out`}
      tabIndex={-1}
      style={{ left: Math.max(8, at.x), top: Math.max(8, at.y) }}
    >
      <div className="derived-panel-head">
        <strong>{explain.title}</strong>
        <button type="button" className="derived-panel-close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <p className="derived-panel-formula">{explain.formula}</p>
      {shown.length > 0 && (
        <ul className="derived-panel-records">
          {shown.map((record, index) => (
            <DerivedRecordRow key={`${record.entityId || record.label || ''}:${index}`} record={record} />
          ))}
        </ul>
      )}
      {total > shown.length && <p className="derived-panel-note">Showing {shown.length} of {total}.</p>}
      {explain.note && <p className="derived-panel-note">{explain.note}</p>}
      {shown.length === 0 && !explain.note && <p className="derived-panel-note">No records are behind this figure.</p>}
    </div>
  );
}

function DerivedRecordRow({ record }: { record: DerivedRecord }) {
  // A record named by id only is looked up for its name, type and page.
  const ref = useEntityRef(record.entityId && (!record.label || !record.domainCode) ? record.entityId : null);
  const label = record.label || ref?.entityName || ref?.entityCode || (ref === undefined && record.entityId ? 'Loading…' : record.entityId || '');
  const domainCode = record.domainCode || ref?.domainCode || '';
  const href = record.href || (record.entityId && domainCode ? entityRefHref({ id: record.entityId, entityName: label, entityCode: ref?.entityCode || '', domainCode }) : undefined);
  const bind = record.entityId && record.attributeCode ? attrBind(record.entityId, domainCode, record.attributeCode, record.attributeName || record.attributeCode, label) : null;
  return (
    <li>
      {href ? <Link href={href}>{label}</Link> : <span>{label}</span>}
      {record.value != null && record.value !== '' && (
        <>
          {' '}
          <InspectValue bind={bind} value={record.value}>
            <span className="derived-panel-value">
              {record.attributeName || record.attributeCode ? `${record.attributeName || record.attributeCode}: ` : ''}
              {record.value}
            </span>
          </InspectValue>
        </>
      )}
      {record.note && <span className="derived-panel-record-note"> · {record.note}</span>}
    </li>
  );
}
