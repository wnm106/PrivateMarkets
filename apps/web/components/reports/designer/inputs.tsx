'use client';

/**
 * The designer's inputs. A formula input takes a field dragged onto it or clicked in
 * the Fields list, checks the formula as it is typed with the report's own parser, and
 * opens the expression builder. A text input takes fields as {{ formula | format }}.
 * Lists reorder by dragging their handle.
 */
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { atPointer } from '@/lib/report-builder';
import { compileFormula } from '@tapestrai/graphql/src/lib/report-engine/definition';
import { FORMATS } from '@tapestrai/graphql/src/lib/report-engine/format';
import { fieldFormula, textField, type FieldChoice } from '@tapestrai/graphql/src/lib/report-engine/edit';
import { dragged, endDrag, isFieldDrag, startDrag, useDesigner } from './context';
import { ExpressionBuilder } from './ExpressionBuilder';

export const FORMAT_LABELS: Record<string, string> = {
  text: 'As stored',
  usd_m: '$12.3M',
  m: '12.3 (millions)',
  k: '4,175 (thousands)',
  usd: '$1,234,567',
  num: '1,234.5',
  int: '1,235',
  pct: '21.4% (from percent)',
  ratio_pct: '21.4% (from a ratio)',
  x: '4.80x',
  bps: '575 bps',
  spread: 'S + 5.75%',
  date: '30 Sep 2026',
  month: 'Sep 2026',
  quarter: 'Q3 2026',
  words: 'Code as words',
};

export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return (
    <label className={`rd-field${wide ? ' rd-wide' : ''}`}>
      <span className="rd-label">{label}</span>
      {children}
      {hint ? <span className="rd-hint">{hint}</span> : null}
    </label>
  );
}

/** A format name with optional decimals: usd_m, usd_m:2. */
export function FormatPicker({ value, onChange, label = 'Format' }: { value: string | undefined; onChange: (v: string | undefined) => void; label?: string }) {
  const [name, d] = (value ?? '').split(':');
  const set = (n: string, dec: string) => onChange(n ? (dec !== '' ? `${n}:${dec}` : n) : undefined);
  const numeric = name && !['text', 'date', 'month', 'quarter', 'words', 'int'].includes(name);
  return (
    <div className="rd-format">
      <Field label={label}>
        <select value={name ?? ''} onChange={(e) => set(e.target.value, d ?? '')}>
          <option value="">From the value</option>
          {FORMATS.map((f) => (
            <option key={f} value={f}>
              {FORMAT_LABELS[f] ?? f}
            </option>
          ))}
        </select>
      </Field>
      {numeric ? (
        <Field label="Decimals">
          <input type="number" min={0} max={4} value={d ?? ''} placeholder="Default" onChange={(e) => set(name, e.target.value)} />
        </Field>
      ) : null}
    </div>
  );
}

/** Problems with a formula as typed, from the report's own parser. */
export function formulaProblem(text: string): string | null {
  if (!text.trim()) return null;
  try {
    compileFormula(text);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/**
 * A formula at a pointer in the definition. `rowsOf` is the query whose rows the formula
 * is worked out on (a table column, a chart series), so a dropped field is named bare.
 */
export function FormulaInput({
  pointer,
  label,
  rowsOf,
  hint,
  total,
  formatPointer,
  placeholder,
}: {
  pointer: string;
  label: string;
  rowsOf?: string;
  hint?: string;
  /** Dropped amounts become totals over the rows: SUM(MARKET_VALUE). */
  total?: boolean;
  /** Where this formula's format is, so the builder can set it too. */
  formatPointer?: string;
  placeholder?: string;
}) {
  const api = useDesigner();
  const value = (atPointer(api.def, pointer) as string | undefined) ?? '';
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const problem = formulaProblem(value);
  const id = useId();
  const insert = (choice: FieldChoice, def: typeof api.def, at?: number) => {
    const current = (atPointer(def, pointer) as string | undefined) ?? '';
    const piece = fieldFormula(choice, rowsOf, { total });
    const el = ref.current;
    const caret = at ?? (el && document.activeElement === el ? el.selectionStart ?? current.length : null);
    const next = caret === null || !current ? piece : current.slice(0, caret) + piece + current.slice(caret);
    return withPointerValue(def, pointer, next);
  };
  return (
    <div className={`rd-field rd-formula${over ? ' rd-over' : ''}`}>
      <label className="rd-label" htmlFor={id}>
        {label}
      </label>
      <div className="rd-formula-row">
        <textarea
          id={id}
          ref={ref}
          // Grows with the formula, so a long one is never cut off.
          rows={Math.min(5, Math.max(1, Math.ceil(value.length / 30)))}
          className={problem ? 'rd-invalid' : undefined}
          value={value}
          placeholder={placeholder ?? 'Type a formula, or drop a field here'}
          spellCheck={false}
          aria-invalid={!!problem}
          onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.value), { key: pointer })}
          onFocus={() => api.setTarget({ label, insert: (c, d) => insert(c, d) })}
          onDragOver={(e) => {
            if (!isFieldDrag(dragged(e))) return;
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            const p = dragged(e);
            setOver(false);
            endDrag();
            if (!p || !isFieldDrag(p)) return;
            e.preventDefault();
            api.withField(p, (c, d) => insert(c, d, value ? value.length : 0));
          }}
        />
        <button type="button" className="rd-fx" title="Open the expression builder" aria-label={`Build the formula for ${label}`} onClick={() => setOpen(true)}>
          ƒx
        </button>
      </div>
      {problem ? <span className="rd-problem">{problem}</span> : hint ? <span className="rd-hint">{hint}</span> : null}
      {open ? (
        <ExpressionBuilder
          title={label}
          initial={value}
          rowsOf={rowsOf}
          format={formatPointer ? ((atPointer(api.def, formatPointer) as string | undefined) ?? undefined) : undefined}
          withFormat={!!formatPointer}
          onClose={() => setOpen(false)}
          onApply={(formula, format) => {
            let next = withPointerValue(api.def, pointer, formula);
            if (formatPointer) next = withPointerValue(next, formatPointer, format);
            api.change(next);
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Text with fields in it at a pointer: a heading, a paragraph, a caption, the header. */
export function TextInput({ pointer, label, rows = 2, hint, rowsOf }: { pointer: string; label: string; rows?: number; hint?: string; rowsOf?: string }) {
  const api = useDesigner();
  const value = (atPointer(api.def, pointer) as string | undefined) ?? '';
  const ref = useRef<HTMLTextAreaElement>(null);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  const id = useId();
  const caret = useRef<number | null>(null);
  const insertText = (def: typeof api.def, piece: string, at?: number | null) => {
    const current = (atPointer(def, pointer) as string | undefined) ?? '';
    const c = at ?? current.length;
    const pad = c > 0 && !/\s$/.test(current.slice(0, c)) ? ' ' : '';
    return withPointerValue(def, pointer, current.slice(0, c) + pad + piece + current.slice(c));
  };
  const fieldText = (choice: FieldChoice) => textField(fieldFormula(choice, rowsOf));
  const problems = useMemo(() => [...value.matchAll(/\{\{\s*([^}|]+?)\s*(?:\|[^}]*)?\}\}/g)].map((m) => formulaProblem(m[1])).filter(Boolean), [value]);
  return (
    <div className={`rd-field rd-wide${over ? ' rd-over' : ''}`}>
      <label className="rd-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        ref={ref}
        rows={rows}
        value={value}
        spellCheck
        onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.value), { key: pointer })}
        onSelect={(e) => (caret.current = (e.target as HTMLTextAreaElement).selectionStart)}
        onFocus={() => api.setTarget({ label, insert: (c, d) => insertText(d, fieldText(c), caret.current) })}
        onDragOver={(e) => {
          if (!isFieldDrag(dragged(e))) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          const p = dragged(e);
          setOver(false);
          endDrag();
          if (!p || !isFieldDrag(p)) return;
          e.preventDefault();
          api.withField(p, (c, d) => insertText(d, fieldText(c), caret.current));
        }}
      />
      <span className="rd-text-actions">
        <button type="button" className="rd-link" onClick={() => setOpen(true)}>
          Insert a worked-out figure…
        </button>
        {problems.length ? <span className="rd-problem">A field does not read: {problems[0]}</span> : hint ? <span className="rd-hint">{hint}</span> : null}
      </span>
      {open ? (
        <ExpressionBuilder
          title={`A figure in ${label.toLowerCase()}`}
          initial=""
          rowsOf={rowsOf}
          withFormat
          onClose={() => setOpen(false)}
          onApply={(formula, format) => {
            api.change(insertText(api.def, textField(formula, format), caret.current));
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

export function TextValue({ pointer, label, placeholder }: { pointer: string; label: string; placeholder?: string }) {
  const api = useDesigner();
  return (
    <Field label={label}>
      {/* One line that grows with the text, so a long label is never cut off; Enter does not add a line. */}
      <textarea
        className="rd-grow"
        rows={1}
        value={(atPointer(api.def, pointer) as string | undefined) ?? ''}
        placeholder={placeholder}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.value.replace(/\n/g, ' ') || undefined), { key: pointer })}
      />
    </Field>
  );
}

export function NumberValue({ pointer, label, min, max, step, placeholder, hint }: { pointer: string; label: string; min?: number; max?: number; step?: number; placeholder?: string; hint?: string }) {
  const api = useDesigner();
  const v = atPointer(api.def, pointer) as number | undefined;
  return (
    <Field label={label} hint={hint}>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={v ?? ''}
        placeholder={placeholder}
        onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.value === '' ? undefined : Number(e.target.value)), { key: pointer })}
      />
    </Field>
  );
}

export function SelectValue<T extends string>({ pointer, label, options, blank }: { pointer: string; label: string; options: Array<{ value: T; label: string }>; blank?: string }) {
  const api = useDesigner();
  const v = (atPointer(api.def, pointer) as string | undefined) ?? '';
  return (
    <Field label={label}>
      <select value={v} onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.value || undefined))}>
        {blank !== undefined ? <option value="">{blank}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function CheckValue({ pointer, label }: { pointer: string; label: string }) {
  const api = useDesigner();
  const v = atPointer(api.def, pointer) as boolean | undefined;
  return (
    <label className="rd-check">
      <input type="checkbox" checked={!!v} onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.checked || undefined))} />
      {label}
    </label>
  );
}

export function FormatValue({ pointer, label }: { pointer: string; label?: string }) {
  const api = useDesigner();
  return <FormatPicker label={label} value={atPointer(api.def, pointer) as string | undefined} onChange={(v) => api.change(withPointerValue(api.def, pointer, v))} />;
}

/**
 * A list of items at a pointer, each a card that reorders by dragging its handle and
 * can be removed. A field dropped on the list adds an item made from it.
 */
export function ListEditor<T>({
  pointer,
  label,
  render,
  make,
  fromField,
  addLabel,
  itemLabel,
  minItems = 0,
}: {
  pointer: string;
  label: string;
  render: (itemPointer: string, item: T, index: number) => ReactNode;
  make: () => T;
  fromField?: (choice: FieldChoice) => T;
  addLabel: string;
  itemLabel: (item: T, index: number) => string;
  minItems?: number;
}) {
  const api = useDesigner();
  const items = ((atPointer(api.def, pointer) as T[] | undefined) ?? []) as T[];
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [listOver, setListOver] = useState(false);
  const put = (next: T[], key?: string) => api.change(withPointerValue(api.def, pointer, next), { key });
  const move = (from: number, to: number) => {
    const next = [...items];
    const [it] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, it);
    put(next);
  };
  return (
    <div
      className={`rd-list${listOver ? ' rd-over' : ''}`}
      onDragOver={(e) => {
        if (!fromField || !isFieldDrag(dragged(e))) return;
        e.preventDefault();
        setListOver(true);
      }}
      onDragLeave={(e) => {
        if (!(e.currentTarget as Element).contains(e.relatedTarget as Node)) setListOver(false);
      }}
      onDrop={(e) => {
        setListOver(false);
        const p = dragged(e);
        if (!fromField || !p || !isFieldDrag(p) || (e.target as Element).closest('input,textarea')) return;
        e.preventDefault();
        endDrag();
        api.withField(p, (c, d) => withPointerValue(d, pointer, [...(((atPointer(d, pointer) as T[] | undefined) ?? []) as T[]), fromField(c)]));
      }}
    >
      <div className="rd-list-head">
        <span className="rd-label">{label}</span>
        {fromField ? <span className="rd-hint">Drop a field here to add one.</span> : null}
      </div>
      {items.map((item, i) => (
        <div
          key={i}
          className={`rd-item${over === i && dragFrom !== null ? ' rd-item-over' : ''}`}
          onDragOver={(e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            setOver(i);
          }}
          onDrop={(e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            e.stopPropagation();
            move(dragFrom, i);
            setDragFrom(null);
            setOver(null);
          }}
        >
          <div className="rd-item-head">
            <span
              className="rd-handle"
              draggable={!api.readOnly}
              title="Drag to reorder"
              aria-label={`Drag to reorder ${itemLabel(item, i)}`}
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.setData('text/plain', String(i));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setOver(null);
              }}
            >
              ⋮⋮
            </span>
            <span className="rd-item-title">{itemLabel(item, i)}</span>
            <span className="rd-item-actions">
              <button type="button" className="rd-icon" disabled={i === 0} aria-label="Move up" onClick={() => move(i, i - 1)}>
                ↑
              </button>
              <button type="button" className="rd-icon" disabled={i === items.length - 1} aria-label="Move down" onClick={() => move(i, i + 2)}>
                ↓
              </button>
              <button type="button" className="rd-icon" disabled={items.length <= minItems} aria-label={`Remove ${itemLabel(item, i)}`} onClick={() => put(items.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          </div>
          <div className="rd-item-body">{render(`${pointer}/${i}`, item, i)}</div>
        </div>
      ))}
      <div
        className={`rd-item-end${over === items.length && dragFrom !== null ? ' rd-item-over' : ''}`}
        onDragOver={(e) => {
          if (dragFrom === null) return;
          e.preventDefault();
          setOver(items.length);
        }}
        onDrop={(e) => {
          if (dragFrom === null) return;
          e.preventDefault();
          e.stopPropagation();
          move(dragFrom, items.length);
          setDragFrom(null);
          setOver(null);
        }}
      >
        <button type="button" className="btn" onClick={() => put([...items, make()])}>
          {addLabel}
        </button>
      </div>
    </div>
  );
}

/** A copy of a definition with the value at a pointer replaced; `undefined` removes the key. */
export function withPointerValue<T>(def: T, pointer: string, value: unknown): T {
  const parts = pointer.split('/').filter(Boolean);
  const put = (node: any, i: number): any => {
    const key = parts[i];
    const copy = Array.isArray(node) ? [...node] : { ...(node ?? {}) };
    if (i === parts.length - 1) {
      if (value === undefined && !Array.isArray(copy)) delete copy[key];
      else copy[key] = value;
      return copy;
    }
    copy[key] = put(copy[key] ?? (/^\d+$/.test(parts[i + 1]) ? [] : {}), i + 1);
    return copy;
  };
  return parts.length ? (put(def, 0) as T) : (value as T);
}

/** A checkbox whose unset value has a default. */
export function CheckValueDefault({ pointer, label, def }: { pointer: string; label: string; def: boolean }) {
  const api = useDesigner();
  const v = atPointer(api.def, pointer) as boolean | undefined;
  if (v === undefined && !def) return <CheckValue pointer={pointer} label={label} />;
  return (
    <label className="rd-check">
      <input type="checkbox" checked={v ?? def} onChange={(e) => api.change(withPointerValue(api.def, pointer, e.target.checked === def ? undefined : e.target.checked))} />
      {label}
    </label>
  );
}

/** A draggable chip: a block from the palette or a field. */
export function DragChip({ payload, children, title, onClick }: { payload: Parameters<typeof startDrag>[1]; children: ReactNode; title?: string; onClick?: () => void }) {
  const api = useDesigner();
  return (
    <button type="button" className="rd-chip" draggable={!api.readOnly} title={title} onDragStart={(e) => startDrag(e, payload)} onDragEnd={endDrag} onClick={onClick}>
      {children}
    </button>
  );
}
