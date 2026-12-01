'use client';

/**
 * The expression builder: a formula with the fields it can name and the functions it
 * can call beside it. Click or drag a field or function to put it at the caret. The
 * formula is checked as it is typed with the report's own parser, and "Try it" works
 * it out for the previewed record with the report's own evaluator, so what it shows
 * is what the report will print.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fieldFormula, functionChoices, type FieldChoice, type FunctionChoice } from '@tapestrai/graphql/src/lib/report-engine/edit';
import type { ProbeResult } from '@/lib/report-builder';
import { dragged, endDrag, isFieldDrag, useDesigner } from './context';
import { FormatPicker, formulaProblem } from './inputs';

const FUNCTIONS = functionChoices();

export function ExpressionBuilder({
  title,
  initial,
  rowsOf,
  format: initialFormat,
  withFormat,
  onApply,
  onClose,
}: {
  title: string;
  initial: string;
  rowsOf?: string;
  format?: string;
  withFormat?: boolean;
  onApply: (formula: string, format?: string) => void;
  onClose: () => void;
}) {
  const api = useDesigner();
  const [text, setText] = useState(initial);
  const [format, setFormat] = useState<string | undefined>(initialFormat);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [trying, setTrying] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number>(initial.length);
  const problem = formulaProblem(text);

  useEffect(() => {
    area.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const put = (piece: string, back = 0) => {
    const c = Math.min(caret.current, text.length);
    const next = text.slice(0, c) + piece + text.slice(c);
    setText(next);
    setResult(null);
    const at = c + piece.length - back;
    caret.current = at;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  };
  const putField = (choice: FieldChoice) => put(fieldFormula(choice, rowsOf));
  const putFunction = (f: FunctionChoice) => {
    const open = f.insert.indexOf('(');
    put(f.insert, open >= 0 ? f.insert.length - open - 1 : 0);
  };

  const q = search.trim().toLowerCase();
  const fields = useMemo(() => {
    const own = rowsOf ? api.choices.filter((c) => c.query === rowsOf) : [];
    const rest = api.choices.filter((c) => !rowsOf || c.query !== rowsOf);
    const all = [...own.map((c) => ({ ...c, group: `Each row of ${c.group}` })), ...rest];
    return q ? all.filter((c) => `${c.label} ${c.ref}`.toLowerCase().includes(q)) : all;
  }, [api.choices, rowsOf, q]);
  const fns = useMemo(() => (q ? FUNCTIONS.filter((f) => `${f.code} ${f.description}`.toLowerCase().includes(q)) : FUNCTIONS), [q]);
  const group = <T extends { group: string }>(items: T[]) => {
    const m = new Map<string, T[]>();
    for (const it of items) m.set(it.group, [...(m.get(it.group) ?? []), it]);
    return [...m.entries()];
  };

  const tryIt = async () => {
    if (problem || !text.trim()) return;
    setTrying(true);
    setResult(await api.probe(text, rowsOf, format));
    setTrying(false);
  };

  return createPortal(
    <div className="rd-modal-back" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rd-modal" role="dialog" aria-modal="true" aria-label={`Expression builder: ${title}`}>
        <div className="rd-modal-head">
          <h3>Expression builder: {title}</h3>
          <button type="button" className="rd-icon" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        {rowsOf ? <p className="rd-hint">Worked out for each row of {rowsOf}. A field of the row is named by itself (MARKET_VALUE); totals over the rows in scope are SUM(MARKET_VALUE).</p> : <p className="rd-hint">Worked out once for the report. A query&apos;s field reads its first row (statement.NAV); totals are SUM(positions.MARKET_VALUE).</p>}
        <textarea
          ref={area}
          className={`rd-expr${problem ? ' rd-invalid' : ''}`}
          rows={4}
          value={text}
          spellCheck={false}
          aria-label="Formula"
          onChange={(e) => {
            setText(e.target.value);
            caret.current = e.target.selectionStart;
            setResult(null);
          }}
          onSelect={(e) => (caret.current = (e.target as HTMLTextAreaElement).selectionStart)}
          onDragOver={(e) => isFieldDrag(dragged(e)) && e.preventDefault()}
          onDrop={(e) => {
            const p = dragged(e);
            endDrag();
            if (!p || !isFieldDrag(p)) return;
            e.preventDefault();
            if (p.type === 'field') putField(p.choice);
            else api.withField(p, (c, d) => (putField(c), d));
          }}
        />
        <div className="rd-expr-status">
          {problem ? <span className="rd-problem">It does not read: {problem}</span> : text.trim() ? <span className="rpt-ok">It reads.</span> : <span className="rd-hint">Type a formula, or pick fields and functions below.</span>}
          {result ? (
            result.error ? (
              <span className="rd-problem">{result.error}</span>
            ) : (
              <span className="rd-result">
                For this record: <strong>{result.display}</strong>
                {result.rows ? ` (over ${result.rows} row${result.rows === 1 ? '' : 's'})` : ''}
              </span>
            )
          ) : null}
        </div>
        <div className="rd-expr-tools">
          <input className="rd-search" placeholder="Search fields and functions" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search fields and functions" />
          <span className="rd-ops" aria-label="Operators">
            {['+', '-', '*', '/', '(', ')', '=', '<>', '>', '<', 'AND', 'OR'].map((op) => (
              <button key={op} type="button" className="rd-op" onClick={() => put(op === '(' || op === ')' ? op : ` ${op} `)}>
                {op}
              </button>
            ))}
          </span>
        </div>
        <div className="rd-expr-lists">
          <div className="rd-expr-list" aria-label="Fields">
            <div className="rd-label">Fields</div>
            {group(fields).map(([g, items]) => (
              <div key={g}>
                <div className="rd-group">{g}</div>
                {items.map((c) => (
                  <button key={`${g}|${c.ref}`} type="button" className="rd-pick" title={c.ref} onClick={() => putField(c)}>
                    {c.label}
                    <code>{fieldFormula(c, rowsOf)}</code>
                  </button>
                ))}
              </div>
            ))}
            {!fields.length ? <p className="rd-hint">No field matches. Add one from the entity tree in the Fields list.</p> : null}
          </div>
          <div className="rd-expr-list" aria-label="Functions">
            <div className="rd-label">Functions</div>
            {group(fns).map(([g, items]) => (
              <div key={g}>
                <div className="rd-group">{g}</div>
                {items.map((f) => (
                  <button key={f.code} type="button" className="rd-pick" title={f.description} onClick={() => putFunction(f)}>
                    {f.code}
                    <code>{f.signature}</code>
                    <small>{f.description}</small>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
        <div className="rd-modal-foot">
          {withFormat ? <FormatPicker value={format} onChange={(v) => (setFormat(v), setResult(null))} /> : null}
          <span className="rd-spacer" />
          <button type="button" className="btn" onClick={tryIt} disabled={!!problem || !text.trim() || trying}>
            {trying ? 'Working it out…' : 'Try it for this record'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onApply(text, format)} disabled={!!problem || api.readOnly}>
            Use this formula
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
