'use client';

import type { Measure, PositionRow, SecurityBook } from '../lib/data';
import { onSecurity, recordPath, type BindTarget } from '../lib/binds';
import { measureHow, totalHow } from '../lib/how';
import { fmtMoney, fmtShares, fmtUsd } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink } from './common';

/** A bind to one attribute of the security, when the record carries it. */
export function secBind(book: SecurityBook, code: string, name: string): BindTarget | null {
  if (!book.security || !book.attributes.some((a) => a.code === code)) return null;
  return onSecurity(book.security, code, name);
}

/** One attribute of the security as stored, bound to its sources. */
export function SecValue({ book, code, name, shown }: { book: SecurityBook; code: string; name: string; shown?: string }) {
  const a = book.attributes.find((x) => x.code === code);
  return <BoundOr bind={secBind(book, code, name)} value={a?.value} shown={shown ?? a?.value ?? '—'} />;
}

/** A risk measure: bound to the record when kept there, worked out otherwise, a dash when neither. */
export function MeasureValue({ book, m, k, name, shown }: { book: SecurityBook; m: Measure; k: Parameters<typeof measureHow>[1]; name: string; shown: string }) {
  if (m.basis === 'ON_FILE' && m.code) return <BoundOr bind={secBind(book, m.code, name)} value={m.value} shown={shown} />;
  return <DerivedOr name={name} value={m.value} shown={shown} how={() => measureHow(book, k, name, m, shown)} />;
}

export function basisWord(m: Measure): string {
  return m.basis === 'ON_FILE' ? 'on file' : m.basis === 'WORKED_OUT' ? 'worked out' : 'not on file';
}

/** A total across every fund's position, opening each fund's own value. */
export function Total({ book, field, compact }: { book: SecurityBook; field: 'fairValue' | 'cost' | 'par' | 'unfunded' | 'commitment' | 'shares' | 'income'; compact?: boolean }) {
  const v = book.totals[field];
  const shown = field === 'shares' ? fmtShares(v) : compact ? fmtUsd(v) : fmtMoney(v);
  return <DerivedOr name={`${field} across funds`} value={book.positions.some((p) => !p.hypothetical && p[field] != null) ? v : null} shown={shown} how={() => totalHow(book, field, v)} />;
}

/** A position's name, linked to its record, with its fund under it. */
export function PositionName({ p }: { p: PositionRow }) {
  return (
    <span className="x-namebox">
      <RecordLink path={p.fundId ? recordPath.fund(p.fundId) : recordPath.position(p.id)}>{p.fundName}</RecordLink>
      <small><RecordLink path={recordPath.position(p.id)}>{p.name}</RecordLink></small>
    </span>
  );
}
